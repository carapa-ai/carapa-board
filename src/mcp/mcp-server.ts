/**
 * MCP Server for CarapaBoard agent tools.
 *
 * Exposes two distinct servers over HTTP SSE:
 *
 *   carapa-agent       (/mcp/carapa-board)
 *     Safe tools for coding agents working within a task.  Includes
 *     create_task (scope-limited: agent can only create tasks in its own
 *     project or, for parent projects, in child projects).
 *
 *   carapa-orchestrator (/mcp/carapa-orchestrator)
 *     Everything in carapa-agent plus structural tools: register_group,
 *     and project/stage configuration tools.
 *     Intended for the main coordinator agent.
 *
 * Both endpoints serve two protocol lanes, routed with `isLegacyRequest()`:
 * the 2025 sessionful lane (one McpServer + StreamableHTTPServerTransport per
 * session per server) and the 2026-07-28 stateless lane (one fresh v2 server
 * per request, no state kept between requests, token scope resolved per
 * request).
 */

import { randomUUID } from 'crypto';
import { Readable } from 'node:stream';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler as createV2McpHandler,
  isLegacyRequest,
  McpServer as McpServerV2,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import express from 'express';

import { logger } from '../logger.js';
import { startSseKeepAlive } from '../lib/sse-keepalive.js';
import { mainFolderFor } from '../lib/oauth/service.js';

import type { McpServerDeps } from './auth.js';

// Tool registrars — each adds its tool set to a given McpServer
import { registerToolsToMcp } from '../modules/tools/index.js';
import { prepareModuleTools, registerModuleTools } from '../modules/loader.js';

import { TokenScope } from './auth-tokens.js';
import { getAgentPermissionsResolved } from './auth.js';
import {
  clientSupportsMcpApps,
  getLanesViewHandle,
  registerLanesView,
  type LanesViewHandle,
} from './apps/index.js';
import { getGroupByFolder, registeredGroups } from '../state-manager.js';

import type { AuthUser } from '../db.js';

// ─────────────────────────────────────────────────────────────────────────────
// Server factories
// ─────────────────────────────────────────────────────────────────────────────

function serverNameFor(scope?: TokenScope): string {
  return scope?.permissions?.['*']?.includes('*:*')
    ? 'carapa-orchestrator'
    : 'carapa-agent';
}

/**
 * Register the board's tools, module tools and the (disabled) MCP Apps lanes
 * view on a fresh server instance. Shared by both protocol lanes: the v1 and
 * v2 SDK `McpServer` classes expose the same `registerTool`/`registerResource`
 * surface the registrars use.
 */
async function registerCarapaTools(
  server: McpServer,
  deps: McpServerDeps,
  scope?: TokenScope,
): Promise<LanesViewHandle | undefined> {
  if (scope) await prepareModuleTools(scope, 'mcp');
  const toolHandles = registerToolsToMcp(server, deps, scope);
  registerModuleTools(server, deps, scope);
  // MCP Apps view: registered disabled before connect; the per-session gate
  // in the 2025 lane (createMcpHandler) enables it only for hosts declaring
  // the extension.
  return registerLanesView(server, toolHandles.get('list_tasks'));
}

async function createCarapaMcpServer(
  deps: McpServerDeps,
  scope?: TokenScope,
): Promise<McpServer> {
  const server = new McpServer(
    { name: serverNameFor(scope), version: '1.0.0' },
    { capabilities: { logging: {}, resources: {} } },
  );
  await registerCarapaTools(server, deps, scope);
  return server;
}

/**
 * Factory for the 2026-07-28 stateless lane: one fresh v2 server per request,
 * built with that request's token scope. Logging is deprecated in 2026-07-28
 * and is not advertised here (the 2025 lane keeps its capabilities). The MCP
 * Apps gate is decided per request from the request envelope's
 * clientCapabilities — nothing carries over to the next request.
 */
async function createCarapaMcpServer2026(
  deps: McpServerDeps,
  scope?: TokenScope,
  clientCapabilities?: unknown,
): Promise<McpServerV2> {
  const server = new McpServerV2(
    { name: serverNameFor(scope), version: '1.0.0' },
    { capabilities: { resources: {} } },
  );
  // The v1 and v2 McpServer types are not mutually assignable (private
  // members), but the registrars only use the shared register* surface, so
  // this cast is runtime-safe and keeps one registration path for both lanes.
  const lanesView = await registerCarapaTools(
    server as unknown as McpServer,
    deps,
    scope,
  );
  lanesView?.setUiMode(clientSupportsMcpApps(clientCapabilities));
  return server;
}

/** Per-request server factory for the 2026-07-28 stateless lane. */
export type McpServer2026Factory = (
  deps: McpServerDeps,
  scope?: TokenScope,
  clientCapabilities?: unknown,
) => McpServerV2 | Promise<McpServerV2>;

/** Order-insensitive comparison of permission keys and their value arrays. */
function samePermissions(
  a?: Record<string, string[]>,
  b?: Record<string, string[]>,
): boolean {
  if (!a || !b) return a === b;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const left = [...a[key]].sort();
    const right = [...b[key]].sort();
    return left.length === right.length && left.every((v, i) => v === right[i]);
  });
}

/**
 * True when two token scopes grant the same authority. A session resumed with
 * a token whose scope differs from the one it was initialized with must not
 * reuse the initialize-time scope.
 */
export function sameTokenScope(a?: TokenScope, b?: TokenScope): boolean {
  if (!a || !b) return a === b;
  return (
    a.kind === b.kind &&
    a.group_folder === b.group_folder &&
    a.task_id === b.task_id &&
    a.conversation_id === b.conversation_id &&
    a.run_id === b.run_id &&
    a.oauth_user_id === b.oauth_user_id &&
    a.oauth_user_is_admin === b.oauth_user_is_admin &&
    a.oauth_access === b.oauth_access &&
    samePermissions(a.permissions, b.permissions)
  );
}

/**
 * Logged-in humans (browser session, user JWT) reach MCP with the same scope
 * as their per-user main agent: their own main plus owned and member projects
 * (viewers read-only). Nobody gets the `'*'` wildcard over MCP. A missing main
 * group fails closed to no permissions.
 */
async function resolveHumanTokenScope(req: express.Request): Promise<void> {
  // Set by the auth middleware in http-service.ts (untyped there).
  const { authUser, authCredentialKind } = req as express.Request & {
    authUser?: AuthUser;
    authCredentialKind?: string;
  };
  if (authCredentialKind !== 'user' || !authUser) return;
  const group_folder = mainFolderFor(authUser.username);
  const main = getGroupByFolder(group_folder);
  req.tokenScope = {
    group_folder,
    // The folder name alone proves nothing: only the user's own main counts.
    permissions:
      main?.is_main && main.user_id === authUser.id
        ? await getAgentPermissionsResolved(main, registeredGroups)
        : {},
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// HTTP mount
// ─────────────────────────────────────────────────────────────────────────────

/** Run an MCP transport request while keeping its SSE stream alive. */
async function handleWithKeepAlive(
  transport: StreamableHTTPServerTransport,
  req: express.Request,
  res: express.Response,
): Promise<void> {
  const keepalive = startSseKeepAlive(res);
  const stop = () => clearInterval(keepalive);
  res.on('close', stop);
  res.on('finish', stop);
  try {
    await transport.handleRequest(req, res, req.body);
  } finally {
    stop();
  }
}

const MCP_SESSION_IDLE_TTL_MS = 30 * 60_000;
const MCP_SESSION_SWEEP_INTERVAL_MS = 60_000;

// ─────────────────────────────────────────────────────────────────────────────
// 2026-07-28 stateless lane: Express ⇄ web-standard conversion
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the web-standard `Request` the v2 handler expects from an Express
 * request. The body is deliberately not attached: when a JSON body parser
 * already consumed the stream, the parsed body is passed to `isLegacyRequest`
 * and to `fetch` as `parsedBody` instead of re-reading the stream.
 */
function toWebRequest(req: express.Request): Request {
  const host = req.headers.host ?? 'localhost';
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return new Request(`${req.protocol}://${host}${req.originalUrl}`, {
    method: req.method,
    headers,
  });
}

/** Copy a web-standard `Response` onto an Express response, streaming the body. */
async function sendWebResponse(
  res: express.Response,
  webResponse: Response,
): Promise<void> {
  res.status(webResponse.status);
  webResponse.headers.forEach((value, key) => res.setHeader(key, value));
  if (!webResponse.body) {
    res.end();
    return;
  }
  const stream = Readable.fromWeb(webResponse.body as never);
  stream.on('error', (error) => {
    if (res.destroyed) return;
    logger.warn({ error }, 'MCP 2026-07-28 response stream failed');
    res.destroy(error as Error);
  });
  stream.pipe(res);
  await new Promise<void>((resolve) => {
    res.once('finish', resolve);
    res.once('close', () => {
      if (!res.writableFinished) stream.destroy();
      resolve();
    });
  });
}

/** The client capabilities a 2026-07-28 request carries in its `_meta` envelope. */
function requestClientCapabilities(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return undefined;
  const params = (body as { params?: { _meta?: Record<string, unknown> } })
    .params;
  return params?._meta?.[CLIENT_CAPABILITIES_META_KEY];
}

/** Per-request context handed to the 2026 server factory via `authInfo.extra`. */
interface Mcp2026RequestExtra extends Record<string, unknown> {
  tokenScope?: TokenScope;
  clientCapabilities?: unknown;
}

/** Preserve the legacy tool definitions while retaining the 2026 result envelope. */
async function legacyToolDefinitions(
  response: Response,
  factory: (
    deps: McpServerDeps,
    scope?: TokenScope,
  ) => McpServer | Promise<McpServer>,
  deps: McpServerDeps,
  scope?: TokenScope,
  capabilities?: unknown,
): Promise<Response> {
  const body = await response.text();
  const isSse = response.headers
    .get('content-type')
    ?.includes('text/event-stream');
  const parts = isSse ? body.split('\n') : [body];
  let client: Client | undefined;
  try {
    for (let i = 0; i < parts.length; i++) {
      const prefix = isSse ? 'data: ' : '';
      if (!parts[i].startsWith(prefix)) continue;
      let message: any;
      try {
        message = JSON.parse(parts[i].slice(prefix.length));
      } catch {
        continue;
      }
      if (!Array.isArray(message.result?.tools)) continue;
      const server = await factory(deps, scope);
      getLanesViewHandle(server)?.setUiMode(
        clientSupportsMcpApps(capabilities),
      );
      client = new Client({ name: 'carapa-tool-list', version: '1.0.0' });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      let legacyTools: unknown;
      const onMessage = clientTransport.onmessage;
      clientTransport.onmessage = (response, extra) => {
        if ('result' in response && Array.isArray(response.result?.tools)) {
          legacyTools = response.result.tools;
        }
        onMessage?.(response, extra);
      };
      await client.listTools();
      message.result.tools = legacyTools;
      parts[i] = prefix + JSON.stringify(message);
    }
  } finally {
    await client?.close();
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(parts.join(isSse ? '\n' : ''), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Serve one 2026-07-28 request on the stateless v2 handler. The token scope
 * resolved for this request (and the envelope's client capabilities) travel
 * through `authInfo.extra`, which the v2 handler passes to the factory
 * untouched; no state is kept between requests.
 */
async function serve2026Request(
  handler: McpHttpHandler,
  req: express.Request,
  res: express.Response,
  webRequest: Request,
  legacyFactory: (
    deps: McpServerDeps,
    scope?: TokenScope,
  ) => McpServer | Promise<McpServer>,
  deps: McpServerDeps,
): Promise<void> {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.once('close', onClose);
  req.socket.once('close', onClose);
  if (res.destroyed) controller.abort();
  const authorization = req.headers.authorization;
  const extra: Mcp2026RequestExtra = {
    tokenScope: req.tokenScope,
    clientCapabilities: requestClientCapabilities(req.body),
  };
  let webResponse: Response;
  try {
    webResponse = await handler.fetch(
      new Request(webRequest, { signal: controller.signal }),
      {
        parsedBody: req.body,
        authInfo: {
          token: authorization?.startsWith('Bearer ')
            ? authorization.slice('Bearer '.length)
            : '',
          clientId: 'carapa-board',
          scopes: [],
          extra,
        },
      },
    );
    if (controller.signal.aborted) {
      await webResponse.body?.cancel();
      return;
    }
    if (req.body?.method === 'tools/list' && webResponse.ok) {
      webResponse = await legacyToolDefinitions(
        webResponse,
        legacyFactory,
        deps,
        req.tokenScope,
        extra.clientCapabilities,
      );
    }
    if (controller.signal.aborted) {
      await webResponse.body?.cancel();
      return;
    }
    await sendWebResponse(res, webResponse);
  } catch (error) {
    if (!controller.signal.aborted) {
      logger.error({ error }, 'MCP 2026-07-28 request failed');
      if (res.headersSent) res.destroy();
      else res.status(500).json({ error: 'MCP 2026-07-28 request failed' });
    }
  } finally {
    res.off('close', onClose);
    req.socket.off('close', onClose);
  }
}

/**
 * Create a Streamable HTTP session handler for a given server factory.
 * Each path gets its own session map so sessions are isolated per server tier.
 *
 * Requests are routed with `isLegacyRequest()`: 2025 sessionful traffic takes
 * the session path below (unchanged); 2026-07-28 stateless requests are served
 * by a v2 handler (`legacy: 'reject'`) that builds a fresh server per request
 * via `serverFactory2026` with that request's token scope.
 */
export function createMcpHandler(
  deps: McpServerDeps,
  serverFactory: (
    deps: McpServerDeps,
    scope?: TokenScope,
  ) => McpServer | Promise<McpServer>,
  label: string,
  serverFactory2026?: McpServer2026Factory,
): express.RequestHandler {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  // Token scope captured at initialize; later requests must present the same one.
  const sessionScopes = new Map<string, TokenScope | undefined>();
  const activity = new Map<string, { lastUsed: number; active: number }>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, state] of activity) {
      if (
        state.active === 0 &&
        now - state.lastUsed >= MCP_SESSION_IDLE_TTL_MS
      ) {
        const transport = sessions.get(id);
        sessions.delete(id);
        sessionScopes.delete(id);
        activity.delete(id);
        if (transport)
          void transport
            .close()
            .catch((error) =>
              logger.warn(
                { error, session_id: id },
                'MCP idle session close failed',
              ),
            );
      }
    }
  }, MCP_SESSION_SWEEP_INTERVAL_MS);
  sweep.unref();

  // 2026-07-28 stateless lane: a strict v2 handler (legacy: 'reject') whose
  // per-request factory builds a fresh server with the scope carried by that
  // request's authInfo.extra. No sessions, no scope pinning, no sweep.
  const stateless2026 = serverFactory2026
    ? createV2McpHandler(
        (ctx) => {
          const extra = (ctx.authInfo?.extra ?? {}) as Mcp2026RequestExtra;
          return serverFactory2026(
            deps,
            extra.tokenScope,
            extra.clientCapabilities,
          );
        },
        {
          legacy: 'reject',
          onerror: (error) =>
            logger.warn(
              { error, server: label },
              'MCP 2026-07-28 request error',
            ),
        },
      )
    : undefined;

  return async (req: express.Request, res: express.Response) => {
    const startedAt = Date.now();
    const session_id = req.headers['mcp-session-id'] as string | undefined;
    const rpc_method =
      typeof req.body?.method === 'string' ? req.body.method : undefined;
    const tool =
      typeof req.body?.params?.name === 'string'
        ? req.body.params.name
        : undefined;
    let completionLogged = false;
    const logCompletion = (event: string) => {
      if (completionLogged) return;
      completionLogged = true;
      const fields = {
        event,
        http_method: req.method,
        path: req.path,
        rpc_method,
        tool,
        session_id,
        status: res.statusCode,
        duration_ms: Date.now() - startedAt,
      };
      if (res.statusCode >= 500) {
        logger.error(fields, 'MCP request failed');
      } else if (res.statusCode >= 400) {
        logger.warn(fields, 'MCP request rejected');
      } else {
        logger.debug(fields, 'MCP request completed');
      }
    };
    logger.debug(
      {
        http_method: req.method,
        path: req.path,
        rpc_method,
        tool,
        session_id,
      },
      'MCP request started',
    );
    res.once('finish', () => logCompletion('finish'));
    res.once('close', () => logCompletion('close'));

    // Compat: inject text/event-stream if missing (some MCP clients omit it)
    if (
      req.method === 'GET' &&
      !req.headers.accept?.includes('text/event-stream')
    ) {
      req.headers.accept = 'text/event-stream';
    }

    await resolveHumanTokenScope(req);

    // Protocol routing: a 2026-07-28 request carries the per-request `_meta`
    // envelope and goes to the stateless v2 lane; everything else keeps the
    // 2025 sessionful path below.
    const webRequest = toWebRequest(req);
    if (!(await isLegacyRequest(webRequest, req.body))) {
      if (!stateless2026) {
        res.status(400).json({
          error: 'This endpoint serves the 2025 sessionful protocol only.',
        });
        return;
      }
      await serve2026Request(
        stateless2026,
        req,
        res,
        webRequest,
        serverFactory,
        deps,
      );
      return;
    }

    if (session_id && sessions.has(session_id)) {
      // A resumed session keeps its initialize-time scope, so a different
      // token (revoked, narrowed or another project's) must not reach it.
      if (!sameTokenScope(sessionScopes.get(session_id), req.tokenScope)) {
        logger.warn(
          { server: label, session_id },
          'MCP session rejected: token scope differs from initialize',
        );
        const transport = sessions.get(session_id)!;
        sessions.delete(session_id);
        sessionScopes.delete(session_id);
        activity.delete(session_id);
        await transport.close();
        res.status(404).json({ error: 'MCP session not found; reinitialize' });
        return;
      }
      const state = activity.get(session_id)!;
      state.active++;
      state.lastUsed = Date.now();
      let requestDone = false;
      let responseDone = res.writableFinished || res.destroyed;
      let released = false;
      const release = () => {
        if (!released && requestDone && responseDone) {
          released = true;
          state.active--;
          state.lastUsed = Date.now();
        }
      };
      const responseClosed = () => {
        responseDone = true;
        release();
      };
      res.once('finish', responseClosed);
      res.once('close', responseClosed);
      try {
        await handleWithKeepAlive(sessions.get(session_id)!, req, res);
      } finally {
        requestDone = true;
        release();
      }
      return;
    }

    // A board restart or transport close invalidates the in-memory session.
    // Do not treat a request carrying that stale ID as a new initialization:
    // the SDK can otherwise wait on an uninitialized transport indefinitely.
    if (session_id) {
      res.status(404).json({ error: 'MCP session not found; reinitialize' });
      return;
    }

    // New session — only POST initialize is valid here
    if (req.method !== 'POST') {
      res
        .status(400)
        .json({ error: 'Session not found. Send POST initialize first.' });
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });
    const server = await serverFactory(deps, req.tokenScope);

    let closed = false;
    transport.onclose = () => {
      closed = true;
      if (transport.sessionId) {
        sessions.delete(transport.sessionId);
        sessionScopes.delete(transport.sessionId);
        activity.delete(transport.sessionId);
        logger.debug(
          {
            server: label,
            session_id: transport.sessionId,
            activeTransportCount: sessions.size,
          },
          'MCP session closed',
        );
      }
    };

    await server.connect(transport);

    try {
      await handleWithKeepAlive(transport, req, res);
    } catch (error) {
      await transport.close();
      throw error;
    }

    if (transport.sessionId && !closed) {
      // MCP Apps gate: client capabilities are only known once the initialize
      // request has been handled, so UI mode is decided here, synchronously,
      // before the session is stored. Clients without the extension keep a
      // byte-identical tools/list, no ui:// resource and unchanged output.
      const lanesView = getLanesViewHandle(server);
      const mcpAppsUi = lanesView
        ? clientSupportsMcpApps(server.server.getClientCapabilities())
        : false;
      lanesView?.setUiMode(mcpAppsUi);
      if (rpc_method === 'initialize') {
        const clientInfo = server.server.getClientVersion();
        logger.info(
          {
            route: label,
            client_name: clientInfo?.name?.slice(0, 64),
            client_version: clientInfo?.version?.slice(0, 64),
            mcpAppsUi,
          },
          'MCP client initialized',
        );
      }
      sessions.set(transport.sessionId, transport);
      sessionScopes.set(transport.sessionId, req.tokenScope);
      activity.set(transport.sessionId, { lastUsed: Date.now(), active: 0 });
      logger.debug(
        {
          server: label,
          session_id: transport.sessionId,
          activeTransportCount: sessions.size,
        },
        'MCP session started',
      );
    } else if (!closed) {
      await transport.close();
    }
  };
}

/**
 * Mount MCP Streamable HTTP routes on the Express app.
 *
 * Agent server (safe tools only):
 *   GET/POST/DELETE /mcp/carapa-board
 *
 * Orchestrator server (all tools including structural):
 *   GET/POST/DELETE /mcp/carapa-orchestrator
 */
export function mountMcpRoutes(
  app: express.Application,
  deps: McpServerDeps,
): void {
  const agentHandler = createMcpHandler(
    deps,
    createCarapaMcpServer,
    'carapa-agent',
    createCarapaMcpServer2026,
  );
  const orchestratorHandler = createMcpHandler(
    deps,
    createCarapaMcpServer,
    'carapa-orchestrator',
    createCarapaMcpServer2026,
  );

  // Agent server — coding agents (safe tools only)
  app.get('/mcp/carapa-board', agentHandler);
  app.post('/mcp/carapa-board', agentHandler);
  app.delete('/mcp/carapa-board', agentHandler);

  // Orchestrator server — main coordinator (all tools)
  app.get('/mcp/carapa-orchestrator', orchestratorHandler);
  app.post('/mcp/carapa-orchestrator', orchestratorHandler);
  app.delete('/mcp/carapa-orchestrator', orchestratorHandler);

  logger.info(
    'MCP servers mounted: /mcp/carapa-board (agent), /mcp/carapa-orchestrator (orchestrator)',
  );
}
