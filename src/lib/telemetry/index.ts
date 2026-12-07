/**
 * Memory-recall telemetry (docs/TELEMETRY.md).
 *
 * Two sinks, fed by one allowlist filter (schema.ts) that runs once per event:
 *
 * - Local sink (on by default): one JSON line per event appended to
 *   `data/telemetry/recall-metrics.jsonl` (rotates at 10 MB, keeps one
 *   rotated file). `CARAPA_TELEMETRY_LOCAL=off` disables it. Each line holds
 *   the event name, an ISO timestamp, the board version and the allowlisted
 *   attributes — never the install ID.
 * - OTLP export (off by default): enabled only by
 *   `CARAPA_TELEMETRY_EXPORT=otlp` plus a configured endpoint
 *   (`CARAPA_TELEMETRY_OTLP_ENDPOINT`, else `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`,
 *   else `OTEL_EXPORTER_OTLP_ENDPOINT` with `/v1/metrics` appended).
 *   Standard OTEL variables alone never start an export. The OTel packages are
 *   imported lazily, only when export starts, so default installs never load
 *   the SDK. `OTEL_EXPORTER_OTLP_HEADERS` is honoured for auth.
 *
 * The install ID (a random UUIDv4) exists only while export is enabled: it is
 * created on the first export start, stored in `install-id` next to the local
 * JSONL, reused across restarts and reset by deleting the file. It is sent only
 * as the `service.instance.id` resource attribute.
 *
 * Everything here fails open: no sink error ever throws to the caller, so a
 * chat turn or a tool call is never failed or delayed by telemetry.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { createRotatingFileStream, logger } from '../../logger.js';
// Type-only imports are erased at runtime, so the OTel SDK still loads lazily
// (only inside startOtlp) — default installs never start it.
import type {
  IMetricReader,
  PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import {
  DROPPED_ATTRIBUTES_COUNTER,
  TELEMETRY_EVENTS,
  filterTelemetryEvent,
  histogramMetricName,
  type FilteredTelemetryEvent,
  type TelemetryEventName,
} from './schema.js';

const SERVICE_NAME = 'carapa-board';
const INSTALL_ID_FILE = 'install-id';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_MAX_BYTES = 10 * 1024 * 1024;
const LOCAL_MAX_FILES = 1;
const OTLP_EXPORT_INTERVAL_MS = 60_000;
const EXPORT_ERROR_LOG_INTERVAL_MS = 60_000;
/** Events buffered while the OTLP SDK loads; beyond this they are dropped. */
const PENDING_LIMIT = 1000;
/** ExportResultCode.SUCCESS is 0 in the stable OTel API. */
const EXPORT_SUCCESS = 0;

const REPO_ROOT = path.dirname(path.dirname(path.dirname(import.meta.dir)));

function readBoardVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

const BOARD_VERSION = readBoardVersion();

export interface TelemetryConfig {
  localEnabled: boolean;
  localPath: string;
  exportMode: 'off' | 'otlp';
  /** Resolved OTLP/HTTP metrics endpoint; empty when none is configured. */
  endpoint: string;
  headers: Record<string, string>;
  /** Test seam: a pre-built metric reader (e.g. InMemoryMetricExporter's). */
  metricReader?: unknown;
}

function parseOtelHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) return headers;
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value when it is not percent-encoded.
    }
    headers[key] = value;
  }
  return headers;
}

/**
 * Resolves the metrics endpoint: `CARAPA_TELEMETRY_OTLP_ENDPOINT` wins, then the
 * metrics-specific standard variable, then the base `OTEL_EXPORTER_OTLP_ENDPOINT`
 * with `/v1/metrics` appended. Standard variables alone never enable export —
 * that still requires `CARAPA_TELEMETRY_EXPORT=otlp`.
 */
function resolveOtlpEndpoint(env: NodeJS.ProcessEnv = process.env): string {
  const carapa = (env.CARAPA_TELEMETRY_OTLP_ENDPOINT || '').trim();
  if (carapa) return carapa;
  const metrics = (env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || '').trim();
  if (metrics) return metrics;
  const base = (env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim();
  if (base) {
    return base.endsWith('/v1/metrics')
      ? base
      : `${base.replace(/\/+$/, '')}/v1/metrics`;
  }
  return '';
}

function resolveConfig(env: NodeJS.ProcessEnv = process.env): TelemetryConfig {
  return {
    localEnabled: env.CARAPA_TELEMETRY_LOCAL !== 'off',
    localPath:
      (env.CARAPA_TELEMETRY_LOCAL_PATH || '').trim() ||
      path.resolve(DATA_DIR, 'telemetry', 'recall-metrics.jsonl'),
    exportMode: env.CARAPA_TELEMETRY_EXPORT === 'otlp' ? 'otlp' : 'off',
    endpoint: resolveOtlpEndpoint(env),
    headers: parseOtelHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
  };
}

interface OtlpCounter {
  add(
    value: number,
    attributes?: Record<string, string | number | boolean>,
  ): void;
}
interface OtlpHistogram {
  record(
    value: number,
    attributes?: Record<string, string | number | boolean>,
  ): void;
}
interface OtlpMeter {
  createCounter(name: string): OtlpCounter;
  createHistogram(name: string): OtlpHistogram;
}
interface OtlpProvider {
  getMeter(name: string, version?: string): OtlpMeter;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

interface OtlpState {
  provider: OtlpProvider;
  counters: Record<string, OtlpCounter>;
  histograms: Record<string, OtlpHistogram>;
  droppedCounter: OtlpCounter;
}

interface TelemetryState {
  config: TelemetryConfig;
  local?: { write(line: string): void };
  otlp?: OtlpState;
  /** True when export was requested and an endpoint exists, until OTLP is up. */
  exportWanted: boolean;
  pending: { name: TelemetryEventName; filtered: FilteredTelemetryEvent }[];
  installId?: string;
}

let state: TelemetryState | undefined;
const warnedOnce = new Set<string>();
let lastExportErrorLogAt = 0;

function warnOnce(key: string, message: string, error?: unknown): void {
  if (warnedOnce.has(key)) return;
  warnedOnce.add(key);
  logger.warn(error !== undefined ? { err: error } : {}, message);
}

function logExportError(error: unknown): void {
  const now = Date.now();
  if (now - lastExportErrorLogAt < EXPORT_ERROR_LOG_INTERVAL_MS) return;
  lastExportErrorLogAt = now;
  logger.warn(
    { err: error },
    'Telemetry OTLP export failed; retrying on the next interval',
  );
}

function installIdPath(config: TelemetryConfig): string {
  return path.join(path.dirname(config.localPath), INSTALL_ID_FILE);
}

/**
 * Reads or creates the install ID. Only called when export is enabled. An
 * unreadable or unwritable file falls back to an in-memory random UUID with one
 * warning; anything other than a valid UUID in the file is replaced.
 */
function readOrCreateInstallId(filePath: string): string {
  try {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8').trim();
      if (UUID_PATTERN.test(content)) return content;
    }
  } catch (error) {
    warnOnce(
      'install-id-read',
      'Telemetry install-id file unreadable; using an in-memory install ID',
      error,
    );
    return randomUUID();
  }
  const id = randomUUID();
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${id}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    warnOnce(
      'install-id-write',
      'Telemetry install-id file not writable; using an in-memory install ID',
      error,
    );
  }
  return id;
}

function createState(config: TelemetryConfig): TelemetryState {
  const next: TelemetryState = {
    config,
    exportWanted: config.exportMode === 'otlp' && config.endpoint !== '',
    pending: [],
  };
  if (config.localEnabled) {
    next.local = createRotatingFileStream(
      {
        path: config.localPath,
        maxBytes: LOCAL_MAX_BYTES,
        maxFiles: LOCAL_MAX_FILES,
      },
      (error) =>
        warnOnce(
          'local-sink',
          'Telemetry local sink unavailable; continuing without it',
          error,
        ),
    );
  }
  if (config.exportMode === 'otlp' && !next.exportWanted) {
    warnOnce(
      'otlp-no-endpoint',
      'CARAPA_TELEMETRY_EXPORT=otlp but no OTLP endpoint is configured; export stays off',
    );
  }
  return next;
}

/** Wraps a push exporter so export failures are logged at most once a minute. */
function guardedExporter(exporter: {
  export(
    metrics: unknown,
    resultCallback: (result: { code: number; error?: unknown }) => void,
  ): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}): {
  export(
    metrics: unknown,
    resultCallback: (result: { code: number; error?: unknown }) => void,
  ): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
} {
  return {
    export(metrics, resultCallback) {
      exporter.export(metrics, (result) => {
        if (result.code !== EXPORT_SUCCESS) {
          logExportError(result.error ?? new Error('OTLP export failed'));
        }
        resultCallback(result);
      });
    },
    forceFlush: () => exporter.forceFlush(),
    shutdown: () => exporter.shutdown(),
  };
}

/**
 * Starts the OTLP sink. Loads the official OTel packages lazily — this is the
 * only place they are imported — so default installs never start the SDK.
 */
async function startOtlp(current: TelemetryState): Promise<void> {
  const sdk = await import('@opentelemetry/sdk-metrics');
  const resources = await import('@opentelemetry/resources');
  const installId = readOrCreateInstallId(installIdPath(current.config));
  const resource = resources.resourceFromAttributes({
    'service.name': SERVICE_NAME,
    'service.version': BOARD_VERSION,
    'service.instance.id': installId,
  });
  let reader = current.config.metricReader as IMetricReader | undefined;
  if (!reader) {
    const { OTLPMetricExporter } =
      await import('@opentelemetry/exporter-metrics-otlp-http');
    reader = new sdk.PeriodicExportingMetricReader({
      exporter: guardedExporter(
        new OTLPMetricExporter({
          url: current.config.endpoint,
          headers: current.config.headers,
        }),
      ) as unknown as PushMetricExporter,
      exportIntervalMillis: OTLP_EXPORT_INTERVAL_MS,
    });
  }
  const provider = new sdk.MeterProvider({
    resource,
    readers: [reader],
  }) as unknown as OtlpProvider;
  const meter = provider.getMeter(SERVICE_NAME, BOARD_VERSION);
  const counters: Record<string, OtlpCounter> = {};
  const histograms: Record<string, OtlpHistogram> = {};
  for (const [name, spec] of Object.entries(TELEMETRY_EVENTS)) {
    counters[name] = meter.createCounter(spec.counter);
    for (const [attribute, attrSpec] of Object.entries(spec.attributes)) {
      if (attrSpec.kind === 'int' || attrSpec.kind === 'decimal1') {
        histograms[`${name}.${attribute}`] = meter.createHistogram(
          histogramMetricName(name as TelemetryEventName, attribute),
        );
      }
    }
  }
  current.otlp = {
    provider,
    counters,
    histograms,
    droppedCounter: meter.createCounter(DROPPED_ATTRIBUTES_COUNTER),
  };
  current.installId = installId;
  // Replay buffered events only into the OTLP sink: the local sink already
  // wrote each of them when it was first recorded (one line per event), so
  // dispatching again here would duplicate the JSONL lines.
  const pending = current.pending;
  current.pending = [];
  for (const entry of pending) {
    recordOtlpWithDropped(current.otlp, entry.name, entry.filtered);
  }
}

function recordOtlp(
  otlp: OtlpState,
  name: TelemetryEventName,
  filtered: FilteredTelemetryEvent,
): void {
  otlp.counters[name].add(1, filtered.categorical);
  for (const [attribute, value] of Object.entries(filtered.numeric)) {
    otlp.histograms[`${name}.${attribute}`]?.record(
      value,
      filtered.categorical,
    );
  }
}

function recordOtlpWithDropped(
  otlp: OtlpState,
  name: TelemetryEventName,
  filtered: FilteredTelemetryEvent,
): void {
  if (filtered.dropped > 0) {
    otlp.droppedCounter.add(filtered.dropped);
  }
  recordOtlp(otlp, name, filtered);
}

function dispatch(
  current: TelemetryState,
  name: TelemetryEventName,
  filtered: FilteredTelemetryEvent,
): void {
  if (current.local) {
    const line = JSON.stringify({
      event: name,
      time: new Date().toISOString(),
      version: BOARD_VERSION,
      attributes: filtered.attributes,
    });
    current.local.write(`${line}\n`);
  }
  if (current.otlp) {
    recordOtlpWithDropped(current.otlp, name, filtered);
  } else if (current.exportWanted) {
    if (current.pending.length < PENDING_LIMIT) {
      current.pending.push({ name, filtered });
    }
  }
}

let startPromise: Promise<void> | undefined;

function beginOtlpStart(current: TelemetryState): Promise<void> {
  startPromise = startOtlp(current).catch((error) => {
    warnOnce(
      'otlp-start',
      'Telemetry OTLP export failed to start; continuing without it',
      error,
    );
    if (state) {
      state.otlp = undefined;
      state.exportWanted = false;
      state.pending = [];
    }
  });
  return startPromise;
}

function ensureStarted(): TelemetryState {
  if (!state) {
    state = createState(resolveConfig());
    if (state.exportWanted) {
      beginOtlpStart(state);
    }
  }
  return state;
}

function recordTelemetryEvent(
  name: TelemetryEventName,
  raw: Record<string, unknown>,
): void {
  try {
    const current = ensureStarted();
    // The allowlist filter runs once, before both sinks.
    const filtered = filterTelemetryEvent(name, raw);
    dispatch(current, name, filtered);
  } catch (error) {
    warnOnce('record', 'Telemetry record failed; dropping the event', error);
  }
}

/** Capsule event: once per chat turn whose memory-capsule build runs. */
export function recordMemoryCapsuleEvent(
  attributes: Record<string, unknown>,
): void {
  recordTelemetryEvent('memory_capsule', attributes);
}

/** Recall tool event: once per MCP `recall` call that is not a preview. */
export function recordRecallToolEvent(
  attributes: Record<string, unknown>,
): void {
  recordTelemetryEvent('recall_tool', attributes);
}

/** Test seam: (re)start telemetry with explicit configuration. */
export async function initTelemetryForTests(
  options: Partial<TelemetryConfig>,
): Promise<void> {
  await shutdownTelemetryForTests();
  const config: TelemetryConfig = { ...resolveConfig(), ...options };
  state = createState(config);
  if (state.exportWanted) {
    await beginOtlpStart(state);
  }
}

/** Test seam: flush and stop the current telemetry sinks. */
export async function shutdownTelemetryForTests(): Promise<void> {
  const current = state;
  state = undefined;
  startPromise = undefined;
  if (!current?.otlp) return;
  try {
    await current.otlp.provider.shutdown();
  } catch (error) {
    warnOnce('otlp-shutdown', 'Telemetry OTLP shutdown failed', error);
  }
}

/** Test seam: force a flush of the OTLP reader (e.g. into an in-memory exporter). */
export async function flushTelemetryForTests(): Promise<void> {
  if (!state?.otlp) return;
  try {
    await state.otlp.provider.forceFlush();
  } catch (error) {
    warnOnce('otlp-flush', 'Telemetry OTLP flush failed', error);
  }
}

/** Test seam: wait for an in-flight lazy OTLP start to settle. */
export async function waitForTelemetryStartForTests(): Promise<void> {
  await startPromise;
}
