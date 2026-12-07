/**
 * MCP App views (extension `io.modelcontextprotocol/ui`) for completed tool
 * calls in conversation chats.
 *
 * Serving a view never calls the tool again: the agent already made the call,
 * and the view plus the full tool input/result are served from the stored
 * transcript, the result preferring the one CarapaBox's relay kept for the
 * call. CarapaBox owns the OAuth session, so the view itself is fetched from
 * its admin API (`POST /api/admin/mcp-connections/app-view`) with the board API
 * token. The browser only ever receives `{ title, html, csp,
 * prefersBorder, toolInput, toolResult }` through the conversation route. Tool
 * calls the open view makes itself go through `callMcpAppTool` below
 * (`POST /api/admin/mcp-connections/app-tool-call`).
 *
 * Nothing about the upstream leaks: responses and logs carry only the fixed
 * error codes below plus service/tool/project identifiers — never the
 * CarapaBox URL, its token, or upstream response text.
 */
import { CARAPA_BOX_API_TOKEN, CARAPA_BOX_URL } from '../config.js';
import { logger } from '../logger.js';
import { isRecord } from './type-guards.js';

/** The only mime type an MCP App view may be served as. */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** Largest view document passed to the browser. */
export const MAX_APP_VIEW_HTML_BYTES = 512 * 1024;

/** Largest stored tool output (serialized) the route passes to the browser. */
export const MAX_TOOL_RESULT_BYTES = 4 * 1024 * 1024;

/** Connected-services cache TTL, per sandbox instance. */
const SERVICES_CACHE_TTL_MS = 60_000;
/** Timeout of one services-list fetch. */
const SERVICES_FETCH_TIMEOUT_MS = 10_000;
/** How long the transcript route waits for the service list before rendering markers without the attribute. */
export const SERVICE_LIST_MARKER_WAIT_MS = 2_000;
/** View cache TTL, per (service, project, tool, canonical arguments). */
const VIEW_CACHE_TTL_MS = 5 * 60_000;
/** View cache capacity; the oldest entry is dropped first. */
const MAX_VIEW_CACHE_ENTRIES = 200;
/** CarapaBox app-view timeout; the route answers `view_timeout` at 30 s. */
const APP_VIEW_TIMEOUT_MS = 30_000;
/** CarapaBox app-tool-call timeout: its own upstream limit (60 s) plus a margin. */
const APP_TOOL_CALL_TIMEOUT_MS = 65_000;
/** View-initiated tool calls allowed per user and tool call in one window. */
export const MAX_APP_TOOL_CALLS_PER_WINDOW = 30;
const APP_TOOL_CALL_WINDOW_MS = 60_000;

/** Origin pattern accepted in a csp domain list. */
const CSP_DOMAIN_PATTERN =
  /^(https?|wss?):\/\/[A-Za-z0-9.*-]{1,253}(:[0-9]{1,5})?$/;
const MAX_CSP_LIST_ENTRIES = 20;
const CSP_LIST_KEYS = [
  'connectDomains',
  'resourceDomains',
  'frameDomains',
  'baseUriDomains',
] as const;

/** Validated MCP App view handed to the browser. */
export interface McpAppView {
  html: string;
  csp: McpAppCsp | null;
  prefersBorder: boolean | null;
}

export interface McpAppCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

/** Fixed error codes the routes answer with; nothing else is disclosed. */
export type McpAppViewError =
  | 'not_connected'
  | 'view_unavailable'
  | 'view_timeout';

/**
 * Fixed error codes of a view-initiated tool call, with the HTTP status the
 * route answers with. The first group is passed through from CarapaBox
 * (`app-tool-call`), the second is the board's own.
 */
const APP_TOOL_CALL_ERROR_STATUS = {
  invalid_request: 400,
  tool_not_allowed: 403,
  no_view: 404,
  unknown_service: 404,
  not_connected: 409,
  busy: 429,
  upstream_failed: 502,
  result_too_large: 502,
  timeout: 504,
  tool_unavailable: 502,
  rate_limited: 429,
} as const;

export type McpAppToolCallError = keyof typeof APP_TOOL_CALL_ERROR_STATUS;

export type McpAppToolCallOutcome =
  | { result: Record<string, unknown> }
  | { error: McpAppToolCallError };

export type McpAppViewOutcome =
  | { view: McpAppView | null; toolResult?: McpAppToolResult }
  | { error: McpAppViewError };

/** CallToolResult-shaped payload built from the stored tool output. */
export interface McpAppToolResult {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
  _meta?: unknown;
}

/** Injectable transport/configuration (tests stub the CarapaBox client here). */
export interface McpAppViewDeps {
  request: typeof fetch;
  url: string;
  token: string;
}

let deps: McpAppViewDeps = {
  request: fetch,
  url: CARAPA_BOX_URL,
  token: CARAPA_BOX_API_TOKEN,
};

/** Replace the CarapaBox transport/configuration (tests only). */
export function setMcpAppViewDeps(next: Partial<McpAppViewDeps>): void {
  deps = { ...deps, ...next };
}

/** Drop every cache and in-flight fetch (tests only). */
export function resetMcpAppViewCaches(): void {
  servicesCache.clear();
  servicesInFlight.clear();
  viewCache.clear();
  toolCallWindows.clear();
}

// ---------------------------------------------------------------------------
// Tool-name resolution
// ---------------------------------------------------------------------------

export interface McpToolTarget {
  service: string;
  tool: string;
  /** Arguments the view receives as the tool input. */
  toolInput: Record<string, unknown>;
}

const ANTIGRAVITY_LOOKUP_PREFIX = 'MCP Tool ';
const ANTIGRAVITY_DIRECT_PREFIX = 'Run mcp_';
const PI_GATEWAY_NAME = 'mcp';
const PI_NAMESPACE_PATTERN = /^[A-Za-z0-9_]+$/;

/** Pi `args`: an object, or a JSON string that parses to one; otherwise `{}`. */
function parsePiToolArgs(args: unknown): Record<string, unknown> {
  if (isRecord(args)) return args;
  if (typeof args !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(args);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Pi (`pi-mcp-adapter`) names of one connected `service`, besides the direct
 * `<service>_<tool>` form handled by the caller: the gateway `mcp` with
 * `{ server?, tool, args? }`, the per-server `mcp__<namespace>` with
 * `{ tool, args? }` and the direct `mcp__<namespace>__<tool>`. The namespace is
 * the service name with `-` replaced by `_`; a service whose namespace holds
 * other characters is encoded or hashed by Pi and not resolved here.
 */
function resolvePiTarget(
  name: string,
  service: string,
  input: Record<string, unknown>,
): { tool: string; toolInput: Record<string, unknown> } | null {
  const piTool = typeof input.tool === 'string' ? input.tool : '';
  if (name === PI_GATEWAY_NAME) {
    const { server } = input;
    const named =
      server === undefined
        ? piTool.startsWith(`${service}_`)
          ? piTool.slice(service.length + 1)
          : ''
        : server === service
          ? piTool
          : '';
    return named
      ? { tool: named, toolInput: parsePiToolArgs(input.args) }
      : null;
  }
  const namespace = service.replaceAll('-', '_');
  if (!PI_NAMESPACE_PATTERN.test(namespace)) return null;
  if (name === `mcp__${namespace}`)
    return piTool
      ? { tool: piTool, toolInput: parsePiToolArgs(input.args) }
      : null;
  const direct = `mcp__${namespace}__`;
  if (name.startsWith(direct)) {
    // Pi turns every other character of the tool name into `_`, so a name
    // with one cannot be mapped back to the real tool.
    const tool = name.slice(direct.length);
    return PI_NAMESPACE_PATTERN.test(tool) ? { tool, toolInput: input } : null;
  }
  return null;
}

/**
 * Resolve a stored tool call to `{ service, tool, toolInput }` against the
 * connected OAuth services of one sandbox instance. Claude names look like
 * `mcp__<service>__<tool>`, Codex names like `<service>/<tool>`; the longest
 * matching service wins and the stored input is the view's input. Antigravity
 * stores either `MCP Tool <tool>` with `{ ServerName, ToolName, Arguments }`
 * as input, or `Run mcp_<service>_<tool>` with the tool arguments plus its own
 * `toolSummary` field. Pi stores the gateway `mcp`, `mcp__<namespace>`,
 * `mcp__<namespace>__<tool>` and `<service>_<tool>` (see `resolvePiTarget`).
 * Any other name never reaches CarapaBox.
 */
export function resolveMcpToolTarget(
  name: string,
  services: Iterable<string>,
  input: Record<string, unknown> = {},
): McpToolTarget | null {
  if (name.startsWith(ANTIGRAVITY_LOOKUP_PREFIX)) {
    const { ServerName: service, ToolName: tool, Arguments: args } = input;
    if (
      typeof service !== 'string' ||
      !service ||
      typeof tool !== 'string' ||
      !tool ||
      name !== `${ANTIGRAVITY_LOOKUP_PREFIX}${tool}`
    )
      return null;
    for (const connected of services) {
      if (connected === service)
        return { service, tool, toolInput: isRecord(args) ? args : {} };
    }
    return null;
  }
  let best: McpToolTarget | null = null;
  for (const service of services) {
    if (typeof service !== 'string' || !service) continue;
    let tool: string | undefined;
    let toolInput = input;
    const claudePrefix = `mcp__${service}__`;
    const directPrefix = `${ANTIGRAVITY_DIRECT_PREFIX}${service}_`;
    if (name.startsWith(claudePrefix)) tool = name.slice(claudePrefix.length);
    else if (name.startsWith(`${service}/`))
      tool = name.slice(service.length + 1);
    else if (name.startsWith(directPrefix)) {
      tool = name.slice(directPrefix.length);
      const { toolSummary: _summary, ...rest } = input;
      toolInput = rest;
    } else {
      const pi = resolvePiTarget(name, service, input);
      if (pi) ({ tool, toolInput } = pi);
      else if (name.startsWith(`${service}_`))
        tool = name.slice(service.length + 1);
    }
    if (!tool) continue;
    if (!best || service.length > best.service.length)
      best = { service, tool, toolInput };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Connected-services cache (per sandbox instance)
// ---------------------------------------------------------------------------

interface ServicesCacheEntry {
  expiresAt: number;
  value: Set<string>;
}

const servicesCache = new Map<string, ServicesCacheEntry>();
const servicesInFlight = new Map<string, Promise<Set<string>>>();

/** Fetch the services connected for `instance` from CarapaBox. */
async function fetchConnectedServices(instance: string): Promise<Set<string>> {
  if (!deps.token) throw new Error('CarapaBox API token is not configured');
  const resp = await deps.request(
    new URL('/api/admin/mcp-connections', deps.url),
    {
      headers: { Authorization: `Bearer ${deps.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(SERVICES_FETCH_TIMEOUT_MS),
    },
  );
  if (!resp.ok) throw new Error('mcp-connections list failed');
  const body: unknown = await resp.json();
  const services = new Set<string>();
  if (isRecord(body) && Array.isArray(body.services)) {
    for (const entry of body.services) {
      if (
        !isRecord(entry) ||
        typeof entry.service !== 'string' ||
        !entry.service
      )
        continue;
      if (!Array.isArray(entry.projects)) continue;
      const connected = entry.projects.some(
        (p) => isRecord(p) && p.project === instance && p.state === 'connected',
      );
      if (connected) services.add(entry.service);
    }
  }
  return services;
}

/**
 * Connected OAuth service names for one sandbox instance, cached for 60 s.
 * Returns `undefined` when the list is not available within `timeoutMs`
 * (callers then treat every name as unresolvable); failures are not cached.
 */
export async function getConnectedMcpServices(
  instance: string,
  options: { timeoutMs?: number } = {},
): Promise<Set<string> | undefined> {
  const cached = servicesCache.get(instance);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  let pending = servicesInFlight.get(instance);
  if (!pending) {
    pending = fetchConnectedServices(instance)
      .then((value) => {
        servicesCache.set(instance, {
          expiresAt: Date.now() + SERVICES_CACHE_TTL_MS,
          value,
        });
        return value;
      })
      .finally(() => {
        servicesInFlight.delete(instance);
      });
    servicesInFlight.set(instance, pending);
    // The race below observes the rejection; keep it handled regardless.
    pending.catch(() => {});
  }
  const timeoutMs = options.timeoutMs ?? SERVICES_FETCH_TIMEOUT_MS;
  const timeout = new Promise<never>((_resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('service list timeout')),
      timeoutMs,
    );
    (timer as unknown as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([pending, timeout]);
  } catch {
    return undefined;
  }
}

/**
 * Synchronous read of the connected-service list for the live stream, which
 * must not wait. Returns the cached list, even an expired one, and starts a
 * background refresh when it is missing or expired; `undefined` until the first
 * fetch has landed.
 */
export function peekConnectedMcpServices(
  instance: string,
): Set<string> | undefined {
  const cached = servicesCache.get(instance);
  if (!cached || cached.expiresAt <= Date.now()) {
    void getConnectedMcpServices(instance, { timeoutMs: 0 });
  }
  return cached?.value;
}

// ---------------------------------------------------------------------------
// View cache + CarapaBox app-view client
// ---------------------------------------------------------------------------

interface ViewCacheEntry {
  expiresAt: number;
  outcome: { view: McpAppView | null; toolResult?: McpAppToolResult };
}

const viewCache = new Map<string, ViewCacheEntry>();

/** Keep only well-formed origin entries, capped per list. */
function validateCspList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter(
      (entry): entry is string =>
        typeof entry === 'string' && CSP_DOMAIN_PATTERN.test(entry),
    )
    .slice(0, MAX_CSP_LIST_ENTRIES);
}

function validateCsp(raw: unknown): McpAppCsp | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return undefined;
  const out: McpAppCsp = {};
  for (const key of CSP_LIST_KEYS) {
    const list = raw[key];
    if (list === undefined) continue;
    const kept = validateCspList(list);
    if (kept === null) return undefined;
    out[key] = kept;
  }
  return out;
}

/**
 * Re-validate a view returned by CarapaBox before it is passed on: exact MCP
 * App mime type, html string within the size cap, csp domain lists filtered
 * and capped. Returns null when the view must be refused.
 */
export function validateMcpAppView(raw: unknown): McpAppView | null {
  if (!isRecord(raw)) return null;
  if (raw.mimeType !== MCP_APP_MIME_TYPE) return null;
  if (
    typeof raw.html !== 'string' ||
    Buffer.byteLength(raw.html, 'utf8') > MAX_APP_VIEW_HTML_BYTES
  )
    return null;
  const csp = validateCsp(raw.csp);
  if (csp === undefined) return null;
  const prefersBorder =
    typeof raw.prefersBorder === 'boolean' || raw.prefersBorder === null
      ? raw.prefersBorder
      : null;
  return { html: raw.html, csp, prefersBorder };
}

function classifyViewError(status: number, body: unknown): McpAppViewError {
  const code =
    isRecord(body) && typeof body.error === 'string' ? body.error : '';
  if (status === 409 || code === 'not_connected') return 'not_connected';
  if (status === 504 || code === 'timeout') return 'view_timeout';
  return 'view_unavailable';
}

/** JSON of `value` with object keys sorted, so equal arguments share a key. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    isRecord(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

/**
 * The tool result CarapaBox kept for this call (its relay keeps recent
 * results), when it is an object with a `content` array or a `structuredContent`
 * object within the 4 MiB cap; undefined otherwise.
 */
function validateKeptToolResult(raw: unknown): McpAppToolResult | undefined {
  if (
    !isRecord(raw) ||
    !(Array.isArray(raw.content) || isRecord(raw.structuredContent)) ||
    isOversizedToolResult(raw)
  )
    return undefined;
  return buildMcpAppToolResult(raw);
}

/**
 * One CarapaBox `app-view` call; the result is not cached here. The call's
 * arguments let CarapaBox answer with the result its relay kept for that call.
 * A CarapaBox that predates the `arguments` field rejects it with 400
 * `invalid_request`; the call is then repeated once without it.
 */
export async function fetchMcpAppView(
  service: string,
  project: string,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<McpAppViewOutcome> {
  let resp: Response;
  try {
    if (!deps.token) throw new Error('CarapaBox API token is not configured');
    const post = (payload: Record<string, unknown>) =>
      deps.request(new URL('/api/admin/mcp-connections/app-view', deps.url), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${deps.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(APP_VIEW_TIMEOUT_MS),
      });
    resp = await post({ service, project, tool, arguments: args });
    if (resp.status === 400) {
      const rejected: unknown = await resp
        .clone()
        .json()
        .catch(() => undefined);
      if (isRecord(rejected) && rejected.error === 'invalid_request')
        resp = await post({ service, project, tool });
    }
  } catch (err) {
    const name = (err as { name?: string }).name;
    const code =
      name === 'TimeoutError' || name === 'AbortError'
        ? 'view_timeout'
        : 'view_unavailable';
    logger.warn(
      { code, service, tool, project },
      'MCP app view request failed',
    );
    return { error: code };
  }
  let body: unknown;
  try {
    body = await resp.json();
  } catch {
    body = undefined;
  }
  if (resp.ok) {
    if (isRecord(body) && body.view === null) return { view: null };
    const view = isRecord(body) ? validateMcpAppView(body.view) : null;
    if (!isRecord(body) || !view) {
      logger.warn(
        {
          code: 'view_unavailable',
          service,
          tool,
          project,
          status: resp.status,
        },
        'MCP app view rejected',
      );
      return { error: 'view_unavailable' };
    }
    const toolResult = validateKeptToolResult(body.toolResult);
    return toolResult ? { view, toolResult } : { view };
  }
  const code = classifyViewError(resp.status, body);
  // Never log the response body: it can carry upstream detail.
  logger.warn(
    { code, service, tool, project, status: resp.status },
    'MCP app view upstream error',
  );
  return { error: code };
}

/**
 * Cached view (and the CarapaBox-kept result of that call, when present) for
 * one `(service, project, tool, arguments)`, held for 5 minutes (`view: null`
 * included; errors are not cached). The canonical arguments are part of the
 * key so one call's result is never served for another. At most 200 entries,
 * the oldest dropped first.
 */
export async function getMcpAppView(
  service: string,
  project: string,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<McpAppViewOutcome> {
  const key = `${service}\0${project}\0${tool}\0${canonicalJson(args)}`;
  const cached = viewCache.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      // Refresh recency; the TTL stays anchored at fetch time.
      viewCache.delete(key);
      viewCache.set(key, cached);
      return cached.outcome;
    }
    viewCache.delete(key);
  }
  const outcome = await fetchMcpAppView(service, project, tool, args);
  if (!('error' in outcome)) {
    if (viewCache.size >= MAX_VIEW_CACHE_ENTRIES) {
      const oldest = viewCache.keys().next();
      if (!oldest.done) viewCache.delete(oldest.value);
    }
    viewCache.set(key, {
      expiresAt: Date.now() + VIEW_CACHE_TTL_MS,
      outcome,
    });
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// View-initiated tool calls (CarapaBox app-tool-call)
// ---------------------------------------------------------------------------

/** HTTP status the route answers a fixed tool-call error code with. */
export function mcpAppToolCallErrorStatus(code: McpAppToolCallError): number {
  return APP_TOOL_CALL_ERROR_STATUS[code];
}

function isKnownToolCallError(code: unknown): code is McpAppToolCallError {
  return (
    typeof code === 'string' &&
    Object.prototype.hasOwnProperty.call(APP_TOOL_CALL_ERROR_STATUS, code)
  );
}

interface ToolCallWindow {
  resetAt: number;
  count: number;
}

const toolCallWindows = new Map<string, ToolCallWindow>();

/**
 * Count one view-initiated call against `key` (user + conversation + tool
 * call). False once more than 30 calls were made in the current 60 s window.
 */
export function takeMcpAppToolCallSlot(key: string): boolean {
  const now = Date.now();
  for (const [k, w] of toolCallWindows) {
    if (w.resetAt <= now) toolCallWindows.delete(k);
  }
  const window = toolCallWindows.get(key);
  if (!window) {
    toolCallWindows.set(key, {
      resetAt: now + APP_TOOL_CALL_WINDOW_MS,
      count: 1,
    });
    return true;
  }
  if (window.count >= MAX_APP_TOOL_CALLS_PER_WINDOW) return false;
  window.count += 1;
  return true;
}

/**
 * One CarapaBox `app-tool-call`: a tool of the view's own server, called on
 * behalf of the view (`viewTool` names the tool whose view is open). Only a
 * `200 { result }` or a CarapaBox error whose code AND status match the
 * documented pair is passed on; any other answer (an older CarapaBox without
 * the route, a malformed body) is `tool_unavailable`. Nothing the upstream
 * says, and no arguments or results, is logged.
 */
export async function callMcpAppTool(
  service: string,
  project: string,
  viewTool: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<McpAppToolCallOutcome> {
  let resp: Response;
  try {
    if (!deps.token) throw new Error('CarapaBox API token is not configured');
    resp = await deps.request(
      new URL('/api/admin/mcp-connections/app-tool-call', deps.url),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${deps.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          service,
          project,
          viewTool,
          tool,
          arguments: args,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(APP_TOOL_CALL_TIMEOUT_MS),
      },
    );
  } catch (err) {
    const name = (err as { name?: string }).name;
    const code: McpAppToolCallError =
      name === 'TimeoutError' || name === 'AbortError'
        ? 'timeout'
        : 'tool_unavailable';
    logger.warn(
      { code, service, tool, project },
      'MCP app tool call request failed',
    );
    return { error: code };
  }
  let body: unknown;
  try {
    body = await resp.json();
  } catch {
    body = undefined;
  }
  if (resp.ok) {
    if (isRecord(body) && isRecord(body.result)) return { result: body.result };
    logger.warn(
      { code: 'tool_unavailable', service, tool, project, status: resp.status },
      'MCP app tool call answer rejected',
    );
    return { error: 'tool_unavailable' };
  }
  const reported = isRecord(body) ? body.error : undefined;
  const code: McpAppToolCallError =
    isKnownToolCallError(reported) &&
    reported !== 'tool_unavailable' &&
    reported !== 'rate_limited' &&
    APP_TOOL_CALL_ERROR_STATUS[reported] === resp.status
      ? reported
      : 'tool_unavailable';
  // Never log the response body: it can carry upstream detail.
  logger.warn(
    { code, service, tool, project, status: resp.status },
    'MCP app tool call upstream error',
  );
  return { error: code };
}

// ---------------------------------------------------------------------------
// Stored tool output -> CallToolResult
// ---------------------------------------------------------------------------

/** True when the stored output serializes above the 4 MiB cap. */
export function isOversizedToolResult(output: unknown): boolean {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(output);
  } catch {
    serialized = undefined;
  }
  if (serialized === undefined) return false;
  return Buffer.byteLength(serialized, 'utf8') > MAX_TOOL_RESULT_BYTES;
}

/**
 * Build the CallToolResult the route answers with from the stored output:
 * an object with a `content` array or a `structuredContent` object keeps both
 * (plus `_meta`); a bare array becomes the content; a string becomes one text
 * block; anything else becomes empty content.
 */
export function buildMcpAppToolResult(output: unknown): McpAppToolResult {
  if (
    isRecord(output) &&
    (Array.isArray(output.content) || isRecord(output.structuredContent))
  ) {
    const content = Array.isArray(output.content)
      ? output.content
      : typeof output.content === 'string'
        ? [{ type: 'text', text: output.content }]
        : [];
    const result: McpAppToolResult = { content };
    if (isRecord(output.structuredContent))
      result.structuredContent = output.structuredContent;
    if (output._meta !== undefined) result._meta = output._meta;
    return result;
  }
  if (Array.isArray(output)) return { content: output };
  if (typeof output === 'string')
    return { content: [{ type: 'text', text: output }] };
  return { content: [] };
}
