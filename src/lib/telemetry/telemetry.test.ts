import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
  type MetricData,
} from '@opentelemetry/sdk-metrics';
import { parseJsonl } from '../jsonl.js';
import {
  flushTelemetryForTests,
  initTelemetryForTests,
  recordMemoryCapsuleEvent,
  recordRecallToolEvent,
  shutdownTelemetryForTests,
  waitForTelemetryStartForTests,
} from './index.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..', '..');

interface JsonlLine {
  event: string;
  time: string;
  version: string;
  attributes: Record<string, unknown>;
}

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'CARAPA_TELEMETRY_EXPORT',
  'CARAPA_TELEMETRY_OTLP_ENDPOINT',
  'CARAPA_TELEMETRY_LOCAL',
  'CARAPA_TELEMETRY_LOCAL_PATH',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
  'OTEL_EXPORTER_OTLP_HEADERS',
];

function saveEnv(): void {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
}

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

let tmpRoot = '';

async function makeDataDir(): Promise<{
  dir: string;
  localPath: string;
  installIdPath: string;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'carapa-telemetry-'));
  return {
    dir,
    localPath: path.join(dir, 'telemetry', 'recall-metrics.jsonl'),
    installIdPath: path.join(dir, 'telemetry', 'install-id'),
  };
}

function makeReader(): {
  exporter: InMemoryMetricExporter;
  reader: PeriodicExportingMetricReader;
} {
  const exporter = new InMemoryMetricExporter(
    AggregationTemporality.CUMULATIVE,
  );
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: 60_000,
  });
  return { exporter, reader };
}

function collectMetrics(exporter: InMemoryMetricExporter): MetricData[] {
  return exporter
    .getMetrics()
    .flatMap((resourceMetrics) =>
      resourceMetrics.scopeMetrics.flatMap(
        (scopeMetrics) => scopeMetrics.metrics,
      ),
    );
}

function counterValue(metrics: MetricData[], name: string): number {
  const metric = metrics.find((m) => m.descriptor.name === name);
  if (!metric) return 0;
  return metric.dataPoints.reduce(
    (total, dp) => total + (dp.value as number),
    0,
  );
}

function histogramSums(metrics: MetricData[], name: string): number[] {
  const metric = metrics.find((m) => m.descriptor.name === name);
  if (!metric) return [];
  return metric.dataPoints
    .map((dp) => (dp.value as { sum: number }).sum)
    .sort((a, b) => a - b);
}

async function readLocalLines(localPath: string): Promise<JsonlLine[]> {
  return parseJsonl<JsonlLine>(await fs.readFile(localPath, 'utf8'));
}

afterEach(async () => {
  await shutdownTelemetryForTests();
  restoreEnv();
  if (tmpRoot) {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    tmpRoot = '';
  }
});

saveEnv();

describe('telemetry allowlist and sinks', () => {
  test('only allowlisted keys with valid values reach the local sink and the OTLP exporter; dropped keys are counted', async () => {
    const { dir, localPath } = await makeDataDir();
    tmpRoot = dir;
    const { exporter, reader } = makeReader();
    await initTelemetryForTests({
      localPath,
      localEnabled: true,
      exportMode: 'otlp',
      endpoint: 'http://127.0.0.1:4318/v1/metrics',
      metricReader: reader,
    });

    recordMemoryCapsuleEvent({
      engine: 'llm',
      selection_mode: 'llm',
      gate_score: 1.234,
      planned_queries: 2,
      candidates: 5,
      injected: 3,
      injected_chars: 12345,
      duration_ms: 42,
      // Not in the schema: must be dropped, never reach a sink.
      prompt_text: 'a private user prompt',
      memory_content: 'a private memory',
    });
    recordMemoryCapsuleEvent({
      // Wrong type for an enum key: dropped.
      engine: 7,
      // String value for a numeric key: dropped.
      candidates: 'many',
      // Out-of-range number: dropped.
      injected: 99999,
      selection_mode: 'no_candidates',
      // String value for a numeric key: dropped.
      duration_ms: 'fast',
    });
    recordMemoryCapsuleEvent({
      engine: 'llm',
      duration_ms: 7,
      // Out of range before rounding (2.04 would round down to 2): dropped.
      gate_score: 2.04,
      // Out of range before bucketing (100049 would bucket down to 100000): dropped.
      injected_chars: 100049,
      // Non-integer value for an int key: dropped.
      planned_queries: 2.5,
    });
    recordMemoryCapsuleEvent({
      // Inclusive bounds pass: 2 and 100000 are kept as-is.
      engine: 'jev',
      gate_score: 2,
      injected_chars: 100000,
      duration_ms: 0,
    });
    await flushTelemetryForTests();

    // Local sink: one JSON line per event, holding only event name, ISO
    // timestamp, board version and the allowlisted attributes (no install ID).
    const lines = await readLocalLines(localPath);
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual([
        'attributes',
        'event',
        'time',
        'version',
      ]);
      expect(line.event).toBe('memory_capsule');
      expect(Number.isNaN(Date.parse(line.time))).toBe(false);
      const pkg = JSON.parse(
        await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'),
      ) as { version: string };
      expect(line.version).toBe(pkg.version);
      expect(JSON.stringify(line)).not.toMatch(UUID_PATTERN);
    }
    expect(lines[0].attributes).toEqual({
      engine: 'llm',
      selection_mode: 'llm',
      gate_score: 1.2,
      planned_queries: 2,
      candidates: 5,
      injected: 3,
      injected_chars: 12300,
      duration_ms: 42,
    });
    expect(lines[1].attributes).toEqual({ selection_mode: 'no_candidates' });
    expect(lines[2].attributes).toEqual({ engine: 'llm', duration_ms: 7 });
    expect(lines[3].attributes).toEqual({
      engine: 'jev',
      gate_score: 2,
      injected_chars: 100000,
      duration_ms: 0,
    });

    // OTLP sink: counters for event counts, histograms for numeric
    // attributes, enum/boolean attributes as metric attributes.
    const metrics = collectMetrics(exporter);
    const names = metrics.map((m) => m.descriptor.name);
    for (const name of names) {
      expect(
        name === 'carapa.telemetry.dropped_attributes' ||
          name.startsWith('carapa.telemetry.memory_capsule'),
      ).toBe(true);
    }
    expect(counterValue(metrics, 'carapa.telemetry.memory_capsule')).toBe(4);
    expect(counterValue(metrics, 'carapa.telemetry.dropped_attributes')).toBe(
      9,
    );
    expect(
      histogramSums(metrics, 'carapa.telemetry.memory_capsule.duration_ms'),
    ).toEqual([0, 7, 42]);
    expect(
      histogramSums(metrics, 'carapa.telemetry.memory_capsule.gate_score'),
    ).toEqual([1.2, 2]);
    expect(
      histogramSums(metrics, 'carapa.telemetry.memory_capsule.injected_chars'),
    ).toEqual([12300, 100000]);
    const counter = metrics.find(
      (m) => m.descriptor.name === 'carapa.telemetry.memory_capsule',
    );
    const counterAttributeKeys = counter!.dataPoints.flatMap((dp) =>
      Object.keys(dp.attributes ?? {}),
    );
    expect([...new Set(counterAttributeKeys)].sort()).toEqual([
      'engine',
      'selection_mode',
    ]);

    // Resource attributes: exactly the three service.* keys (plus anything the
    // SDK itself adds about the telemetry SDK).
    const resourceAttributes = exporter.getMetrics()[0].resource.attributes;
    const nonSdkKeys = Object.keys(resourceAttributes).filter(
      (key) => !key.startsWith('telemetry.sdk.'),
    );
    expect(nonSdkKeys.sort()).toEqual([
      'service.instance.id',
      'service.name',
      'service.version',
    ]);
    expect(resourceAttributes['service.name']).toBe('carapa-board');
    expect(resourceAttributes['service.instance.id']).toMatch(UUID_PATTERN);
  });

  test('standard OTEL endpoint alone never starts an export', async () => {
    const { dir, localPath, installIdPath } = await makeDataDir();
    tmpRoot = dir;
    delete process.env.CARAPA_TELEMETRY_EXPORT;
    delete process.env.CARAPA_TELEMETRY_OTLP_ENDPOINT;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:4318';
    const { exporter, reader } = makeReader();
    await initTelemetryForTests({
      localPath,
      localEnabled: false,
      metricReader: reader,
    });

    recordRecallToolEvent({
      caller_kind: 'chat',
      results: 3,
      objective_scoped: false,
      duration_ms: 7,
      outcome: 'ok',
    });
    await flushTelemetryForTests();

    // No export: nothing in the exporter, no install-id file, no local file.
    expect(collectMetrics(exporter)).toHaveLength(0);
    expect(existsSync(installIdPath)).toBe(false);
    await expect(fs.stat(localPath)).rejects.toThrow();
  });

  test('install ID is stable across export starts, changes after the file is deleted, and is not created when export is off', async () => {
    const { dir, localPath, installIdPath } = await makeDataDir();
    tmpRoot = dir;
    const startExport = async (): Promise<string> => {
      const { exporter, reader } = makeReader();
      await initTelemetryForTests({
        localPath,
        localEnabled: false,
        exportMode: 'otlp',
        endpoint: 'http://127.0.0.1:4318/v1/metrics',
        metricReader: reader,
      });
      recordRecallToolEvent({
        caller_kind: 'chat',
        results: 1,
        objective_scoped: false,
        duration_ms: 2,
        outcome: 'ok',
      });
      await flushTelemetryForTests();
      const attributes = exporter.getMetrics()[0].resource.attributes;
      const installId = attributes['service.instance.id'] as string;
      await shutdownTelemetryForTests();
      return installId;
    };

    const first = await startExport();
    expect(first).toMatch(UUID_PATTERN);
    expect(existsSync(installIdPath)).toBe(true);
    expect((await fs.readFile(installIdPath, 'utf8')).trim()).toBe(first);

    const second = await startExport();
    expect(second).toBe(first);

    await fs.rm(installIdPath);
    const third = await startExport();
    expect(third).toMatch(UUID_PATTERN);
    expect(third).not.toBe(first);

    // Export off: the install-id file is never created, the local sink works.
    const other = await makeDataDir();
    try {
      await initTelemetryForTests({
        localPath: other.localPath,
        localEnabled: true,
        exportMode: 'off',
        endpoint: '',
      });
      recordRecallToolEvent({
        caller_kind: 'unknown',
        results: 0,
        objective_scoped: false,
        duration_ms: 1,
        outcome: 'error',
      });
      expect(existsSync(other.installIdPath)).toBe(false);
      const lines = await readLocalLines(other.localPath);
      expect(lines).toHaveLength(1);
      expect(lines[0].attributes).toEqual({
        caller_kind: 'unknown',
        results: 0,
        objective_scoped: false,
        duration_ms: 1,
        outcome: 'error',
      });
    } finally {
      await fs.rm(other.dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('a throwing or unavailable sink never throws to the caller', async () => {
    const { dir, localPath } = await makeDataDir();
    tmpRoot = dir;
    // Open failure: the parent of the local path is a regular file.
    const blocker = path.join(dir, 'blocker');
    await fs.writeFile(blocker, 'x');
    await initTelemetryForTests({
      localPath: path.join(blocker, 'recall-metrics.jsonl'),
      localEnabled: true,
      exportMode: 'off',
      endpoint: '',
    });
    expect(() =>
      recordMemoryCapsuleEvent({
        engine: 'jev',
        selection_mode: 'jev',
        duration_ms: 3,
      }),
    ).not.toThrow();

    // Write failure: /dev/full accepts the open and fails every write.
    if (existsSync('/dev/full')) {
      await initTelemetryForTests({
        localPath: '/dev/full',
        localEnabled: true,
        exportMode: 'off',
        endpoint: '',
      });
      expect(() =>
        recordRecallToolEvent({
          caller_kind: 'task',
          results: 2,
          objective_scoped: true,
          duration_ms: 5,
          outcome: 'ok',
        }),
      ).not.toThrow();
    }
    expect(localPath).toBeTruthy();
  });

  test('events buffered while the OTLP SDK loads are written to the local sink exactly once', async () => {
    const { dir, localPath } = await makeDataDir();
    tmpRoot = dir;
    // Drive the production lazy-start path: no initTelemetryForTests, just
    // env vars, so the first record lands while startOtlp is still loading.
    await shutdownTelemetryForTests();
    delete process.env.CARAPA_TELEMETRY_EXPORT;
    delete process.env.CARAPA_TELEMETRY_OTLP_ENDPOINT;
    delete process.env.CARAPA_TELEMETRY_LOCAL;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT;
    process.env.CARAPA_TELEMETRY_LOCAL_PATH = localPath;
    process.env.CARAPA_TELEMETRY_EXPORT = 'otlp';
    // Unsupported scheme: export attempts fail immediately without network,
    // which must not matter here.
    process.env.CARAPA_TELEMETRY_OTLP_ENDPOINT = 'ftp://127.0.0.1:9/v1/metrics';

    recordMemoryCapsuleEvent({
      engine: 'llm',
      selection_mode: 'llm',
      duration_ms: 5,
      prompt_text: 'must never be written',
    });
    // The local line is written synchronously at record time; the event is
    // buffered for OTLP. Once the SDK is up, replaying the buffer must not
    // write a second local line.
    await waitForTelemetryStartForTests();
    await flushTelemetryForTests();

    const lines = await readLocalLines(localPath);
    expect(lines).toHaveLength(1);
    expect(lines[0].attributes).toEqual({
      engine: 'llm',
      selection_mode: 'llm',
      duration_ms: 5,
    });
  });
});
