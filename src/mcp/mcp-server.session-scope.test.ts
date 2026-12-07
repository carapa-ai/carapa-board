/**
 * An MCP session keeps the token scope it was initialized with. A resumed
 * request must present an equivalent scope or be rejected before it reaches
 * any tool handler.
 *
 * The same endpoints also serve the 2026-07-28 stateless lane: a v2 SDK
 * client calls server/discover, tools/list and tools without initialize, sees
 * the tools of its per-request token scope, gets no Mcp-Session-Id, and the
 * MCP Apps gate is decided per request from the envelope's clientCapabilities.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpServer as McpServerV2 } from '@modelcontextprotocol/server';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as StreamableHTTPClientTransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client as ClientV2 } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport as StreamableHTTPClientTransportV2 } from '@modelcontextprotocol/client';
import type { TokenScope } from './auth-tokens.js';
import { createMcpHandler, sameTokenScope } from './mcp-server.js';
import type { McpServerDeps } from './auth.js';
import {
  clientSupportsMcpApps,
  registerLanesView,
  MCP_APPS_EXTENSION_ID,
} from './apps/index.js';
import { LANES_RESOURCE_URI, MCP_APP_MIME_TYPE } from './apps/lanes-view.js';

const base: TokenScope = {
  kind: 'oauth',
  group_folder: 'proj-a',
  oauth_user_id: 'alice',
  oauth_user_is_admin: false,
  oauth_access: 'write',
  permissions: { 'proj-a': ['tasks:write', 'tasks:read'] },
};

describe('sameTokenScope', () => {
  test('treats reordered permissions as equal and two missing scopes as equal', () => {
    const reordered: TokenScope = {
      ...base,
      permissions: { 'proj-a': ['tasks:read', 'tasks:write'] },
    };
    expect(sameTokenScope(base, reordered)).toBe(true);
    expect(sameTokenScope(base, { ...base })).toBe(true);
    expect(sameTokenScope(undefined, undefined)).toBe(true);
    expect(sameTokenScope(base, undefined)).toBe(false);
    expect(sameTokenScope(undefined, base)).toBe(false);
  });

  test('rejects any change in the authority a scope grants', () => {
    const changes: Array<Partial<TokenScope>> = [
      { oauth_access: 'read' },
      { group_folder: 'proj-b' },
      { kind: 'agent' },
      { oauth_user_id: 'bob' },
      { oauth_user_is_admin: true },
      { run_id: 'run-1' },
      { permissions: { 'proj-a': ['tasks:read'] } },
      { permissions: { 'proj-a': ['tasks:write', 'tasks:read', 'x:y'] } },
      { permissions: { 'proj-b': ['tasks:write', 'tasks:read'] } },
      { permissions: undefined },
    ];
    for (const change of changes) {
      expect(sameTokenScope(base, { ...base, ...change })).toBe(false);
    }
  });
});

describe('MCP session scope on resume', () => {
  const initializeMessage = {
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    },
  };
  let probeCalls = 0;
  let server: Server;
  let baseUrl: string;
  let nextId = 0;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    // Stand-in for the auth middleware: the scope arrives as a JSON header.
    app.use((req, _res, next) => {
      const raw = req.headers['x-test-scope'];
      if (typeof raw === 'string') req.tokenScope = JSON.parse(raw);
      next();
    });
    const factory = () => {
      const mcp = new McpServer(
        { name: 'session-scope-test', version: '1.0.0' },
        { capabilities: {} },
      );
      mcp.registerTool(
        'probe',
        { description: 'counts handler invocations', inputSchema: {} },
        async () => {
          probeCalls++;
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      );
      return mcp;
    };
    app.post(
      '/mcp',
      createMcpHandler(
        {} as McpServerDeps,
        () => factory(),
        'session-scope-test',
      ),
    );
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  async function rpc(
    scope: TokenScope | undefined,
    message: Record<string, unknown>,
    session?: string,
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (scope) headers['x-test-scope'] = JSON.stringify(scope);
    if (session) {
      headers['mcp-session-id'] = session;
      headers['mcp-protocol-version'] = '2025-06-18';
    }
    const isNotification = String(message.method).startsWith('notifications/');
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(isNotification ? {} : { id: ++nextId }),
        ...message,
      }),
    });
    await res.text();
    return {
      status: res.status,
      session: res.headers.get('mcp-session-id') ?? session,
    };
  }

  test('a resumed session serves only requests with the initialize-time scope', async () => {
    const init = await rpc(base, initializeMessage);
    expect(init.status).toBe(200);
    const session = init.session!;
    await rpc(base, { method: 'notifications/initialized' }, session);

    const callProbe = (scope: TokenScope | undefined) =>
      rpc(
        scope,
        { method: 'tools/call', params: { name: 'probe', arguments: {} } },
        session,
      );

    expect((await callProbe(base)).status).toBe(200);
    expect(probeCalls).toBe(1);

    // Revoked or narrowed grant, or a token for another scope: rejected, and
    // the tool handler is never reached.
    const rejected: Array<TokenScope | undefined> = [
      { ...base, oauth_access: 'read' },
      { ...base, permissions: { 'proj-a': ['tasks:read'] } },
      { ...base, group_folder: 'proj-b' },
      undefined,
    ];
    for (const scope of rejected) {
      const fresh = await rpc(base, initializeMessage);
      const res = await rpc(scope, { method: 'tools/list' }, fresh.session!);
      expect(res.status).toBe(404);
      expect(
        (await rpc(base, { method: 'tools/list' }, fresh.session!)).status,
      ).toBe(404);
    }
    expect(probeCalls).toBe(1);

    // Equivalent scope with reordered permissions still resumes the session.
    const reordered: TokenScope = {
      ...base,
      permissions: { 'proj-a': ['tasks:read', 'tasks:write'] },
    };
    expect((await callProbe(reordered)).status).toBe(200);
    expect(probeCalls).toBe(2);
  });
});

describe('MCP 2026-07-28 stateless lane', () => {
  const agentScope: TokenScope = {
    kind: 'agent',
    group_folder: 'proj-a',
    task_id: 'task-1',
    permissions: { 'proj-a': ['tasks:read'] },
  };
  const wideScope: TokenScope = {
    kind: 'oauth',
    group_folder: 'proj-a',
    oauth_user_id: 'alice',
    oauth_user_is_admin: true,
    oauth_access: 'write',
    permissions: { '*': ['*:*'] },
  };

  let probeCalls = 0;
  let server: Server;
  let baseUrl: string;

  const registerProbeTools = (server: any) => {
    const handles = new Map();
    const probe = server.registerTool(
      'probe',
      { description: 'counts handler invocations', inputSchema: z.object({}) },
      async () => {
        probeCalls++;
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      },
    );
    handles.set('probe', probe);
    const listTasks = server.registerTool(
      'list_tasks',
      { description: 'lists tasks', inputSchema: z.object({}) },
      async () => ({ content: [{ type: 'text' as const, text: '[]' }] }),
    );
    handles.set('list_tasks', listTasks);
    return handles;
  };

  const factoryV1 = (_deps: McpServerDeps, scope?: TokenScope) => {
    const mcp = new McpServer(
      { name: 'stateless-2026-test', version: '1.0.0' },
      { capabilities: {} },
    );
    const handles = registerProbeTools(mcp);
    if (scope?.permissions?.['*']?.includes('*:*')) {
      mcp.registerTool(
        'structural_tool',
        { description: 'orchestrator tier only', inputSchema: z.object({}) },
        async () => ({ content: [{ type: 'text' as const, text: 'struct' }] }),
      );
    }
    registerLanesView(mcp, handles.get('list_tasks') as never);
    return mcp;
  };

  // Mirrors the production 2026 factory: a fresh v2 server per request, tier
  // from the request's scope, MCP Apps gate from the request's capabilities.
  const factory2026 = async (
    _deps: McpServerDeps,
    scope?: TokenScope,
    clientCapabilities?: unknown,
  ) => {
    const mcp = new McpServerV2(
      {
        name: scope?.permissions?.['*']?.includes('*:*')
          ? 'test-orchestrator'
          : 'test-agent',
        version: '1.0.0',
      },
      { capabilities: { resources: {} } },
    );
    const handles = registerProbeTools(mcp);
    if (scope?.task_id?.startsWith('cancel-test'))
      mcp.registerTool(
        'wait_for_abort',
        { inputSchema: z.object({}) },
        async (_args, context) => {
          if (scope?.task_id === 'cancel-test-stream') {
            await context.mcpReq.notify({
              method: 'notifications/progress',
              params: { progressToken: 'progress', progress: 1 },
            });
          }
          toolStarted?.();
          await new Promise<void>((resolve) => {
            if (context.mcpReq.signal.aborted) return resolve();
            context.mcpReq.signal.addEventListener(
              'abort',
              () => {
                toolAborted?.();
                resolve();
              },
              { once: true },
            );
          });
          return { content: [{ type: 'text' as const, text: 'cancelled' }] };
        },
      );
    if (scope?.permissions?.['*']?.includes('*:*')) {
      mcp.registerTool(
        'structural_tool',
        { description: 'orchestrator tier only', inputSchema: z.object({}) },
        async () => ({ content: [{ type: 'text' as const, text: 'struct' }] }),
      );
    }
    const lanesView = registerLanesView(
      mcp as unknown as McpServer,
      handles.get('list_tasks') as never,
    );
    lanesView?.setUiMode(clientSupportsMcpApps(clientCapabilities));
    return mcp;
  };

  let toolStarted: (() => void) | undefined;
  let toolAborted: (() => void) | undefined;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    // Stand-in for the auth middleware: the scope arrives as a JSON header.
    app.use((req, _res, next) => {
      const raw = req.headers['x-test-scope'];
      if (typeof raw === 'string') req.tokenScope = JSON.parse(raw);
      next();
    });
    const handler = createMcpHandler(
      {} as McpServerDeps,
      factoryV1,
      'stateless-2026-test',
      factory2026,
    );
    app.post('/mcp/agent', handler);
    app.post('/mcp/orchestrator', handler);
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  async function v2Client(
    path: string,
    scope: TokenScope | undefined,
    capabilities: Record<string, unknown> = {},
  ) {
    const client = new ClientV2(
      { name: 'v2-test-client', version: '1.0.0' },
      {
        capabilities: capabilities as never,
        versionNegotiation: { mode: { pin: '2026-07-28' } },
      },
    );
    const transport = new StreamableHTTPClientTransportV2(
      new URL(`${baseUrl}${path}`),
      {
        authProvider: { token: async () => 'test-token' },
        requestInit: {
          headers: { 'x-test-scope': JSON.stringify(scope ?? null) },
        },
      },
    );
    await client.connect(transport);
    return { client, transport };
  }

  async function legacyClient(path: string, scope: TokenScope | undefined) {
    const client = new ClientV1(
      { name: 'v1-test-client', version: '1.0.0' },
      { capabilities: {} },
    );
    const transport = new StreamableHTTPClientTransportV1(
      new URL(`${baseUrl}${path}`),
      {
        requestInit: {
          headers: { 'x-test-scope': JSON.stringify(scope ?? null) },
        },
      },
    );
    await client.connect(transport);
    return { client, transport };
  }

  const toolNames = (tools: { tools: Array<{ name: string }> }) =>
    tools.tools.map((t) => t.name);

  test('a v2 client discovers, lists and calls tools without initialize on both endpoints, with no session id', async () => {
    for (const path of ['/mcp/agent', '/mcp/orchestrator']) {
      const { client, transport } = await v2Client(path, agentScope);
      expect(client.getProtocolEra()).toBe('modern');
      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');

      const discover = await client.discover();
      expect(discover.supportedVersions).toContain('2026-07-28');
      // The 2026 lane does not advertise the deprecated logging capability.
      expect(
        (discover.capabilities as Record<string, unknown>).logging,
      ).toBeUndefined();
      expect(client.getServerVersion()?.name).toBe('test-agent');

      const tools = await client.listTools();
      expect(toolNames(tools)).toEqual(['probe', 'list_tasks']);

      const result = await client.callTool({ name: 'probe', arguments: {} });
      expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);

      // Stateless: no Mcp-Session-Id is ever issued.
      expect(
        (transport as unknown as { sessionId?: string }).sessionId,
      ).toBeUndefined();
      await client.close();
    }
    expect(probeCalls).toBe(2);

    // A raw 2026 request also gets no Mcp-Session-Id response header.
    const res = await fetch(`${baseUrl}/mcp/agent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'server/discover',
        'x-test-scope': JSON.stringify(agentScope),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' },
          },
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('mcp-session-id')).toBeNull();
    await res.text();
  });

  test('a disconnected tool call aborts while pending or streaming on both endpoints', async () => {
    for (const [path, streaming] of [
      ['/mcp/agent', false],
      ['/mcp/agent', true],
      ['/mcp/orchestrator', false],
      ['/mcp/orchestrator', true],
    ] as const) {
      const started = new Promise<void>((resolve) => {
        toolStarted = resolve;
      });
      const aborted = new Promise<void>((resolve) => {
        toolAborted = resolve;
      });
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'wait_for_abort',
          arguments: {},
          _meta: {
            progressToken: 'progress',
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });
      const controller = new AbortController();
      const request = fetch(`${baseUrl}${path}`, {
        signal: controller.signal,
        body,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-method': 'tools/call',
          'mcp-name': 'wait_for_abort',
          'mcp-protocol-version': '2026-07-28',
          'x-test-scope': JSON.stringify({
            ...agentScope,
            task_id: streaming ? 'cancel-test-stream' : 'cancel-test',
          }),
        },
      });
      void request.catch(() => {});
      await started;
      if (streaming) {
        const response = await request;
        expect(response.headers.get('content-type')).toContain(
          'text/event-stream',
        );
      }
      controller.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          aborted,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('tool was not aborted')),
              2000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    toolStarted = undefined;
    toolAborted = undefined;
  });

  test('the orchestrator-tier token sees the wider tool list on the 2026 lane', async () => {
    const { client } = await v2Client('/mcp/orchestrator', wideScope);
    expect(client.getServerVersion()?.name).toBe('test-orchestrator');
    const tools = await client.listTools();
    expect(toolNames(tools)).toEqual([
      'probe',
      'list_tasks',
      'structural_tool',
    ]);
    await client.close();
  });

  test('scope is resolved per request on the 2026 lane and never reused', async () => {
    const narrow = await v2Client('/mcp/agent', agentScope);
    const narrowNames = toolNames(await narrow.client.listTools());
    expect(narrowNames).not.toContain('structural_tool');
    await expect(
      narrow.client.callTool({ name: 'structural_tool', arguments: {} }),
    ).rejects.toThrow();

    // A second request with a wider token gets the wider list...
    const wide = await v2Client('/mcp/agent', wideScope);
    expect(toolNames(await wide.client.listTools())).toContain(
      'structural_tool',
    );

    // ...and a later request with the narrow token again gets the narrow
    // list: no scope from an earlier request leaks into it.
    const narrowAgain = await v2Client('/mcp/agent', agentScope);
    expect(toolNames(await narrowAgain.client.listTools())).toEqual(
      narrowNames,
    );

    await narrow.client.close();
    await wide.client.close();
    await narrowAgain.client.close();
  });

  test('tools/list on the 2026 lane is in a deterministic order', async () => {
    const { client } = await v2Client('/mcp/agent', wideScope);
    const first = await client.listTools();
    const second = await client.listTools();
    expect(toolNames(first)).toEqual(toolNames(second));
    expect(toolNames(first)).toEqual([
      'probe',
      'list_tasks',
      'structural_tool',
    ]);
    await client.close();
  });

  test('MCP Apps on the 2026 lane: the extension in clientCapabilities enables UI mode per request', async () => {
    const appsCapabilities = {
      extensions: {
        [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
      },
    };
    const withApps = await v2Client('/mcp/agent', agentScope, appsCapabilities);
    const resources = await withApps.client.listResources();
    expect(resources.resources.map((r) => r.uri)).toContain(LANES_RESOURCE_URI);
    const appsTools = await withApps.client.listTools();
    const listTasks = appsTools.tools.find((t) => t.name === 'list_tasks');
    expect(
      (listTasks as { _meta?: { ui?: { resourceUri?: string } } })?._meta?.ui
        ?.resourceUri,
    ).toBe(LANES_RESOURCE_URI);
    await withApps.client.close();

    // Without the extension: no ui:// resource, no ui _meta — and the tool
    // list matches a legacy (2025) client without the extension.
    const withoutApps = await v2Client('/mcp/agent', agentScope);
    const plainResources = await withoutApps.client.listResources();
    expect(plainResources.resources.map((r) => r.uri)).not.toContain(
      LANES_RESOURCE_URI,
    );
    const plainTools = await withoutApps.client.listTools();
    const plainListTasks = plainTools.tools.find(
      (t) => t.name === 'list_tasks',
    );
    expect((plainListTasks as { _meta?: unknown })?._meta).toBeUndefined();

    // The gate adds only the UI metadata to the same tool definitions.
    const stripUiMeta = (tools: typeof appsTools.tools) =>
      tools.map((tool) =>
        tool.name === 'list_tasks' ? { ...tool, _meta: undefined } : tool,
      );
    expect(stripUiMeta(appsTools.tools)).toEqual(plainTools.tools);

    const legacy = await legacyClient('/mcp/agent', agentScope);
    expect(
      (legacy.transport as unknown as { sessionId?: string }).sessionId,
    ).toBeDefined();
    // Compare the wire definitions: the v2 client removes the 2025
    // execution field while parsing its 2026 result.
    const rawList = async (modern: boolean) => {
      const response = await fetch(`${baseUrl}/mcp/agent`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-test-scope': JSON.stringify(agentScope),
          ...(modern
            ? {
                'mcp-method': 'tools/list',
                'mcp-protocol-version': '2026-07-28',
              }
            : {
                'mcp-session-id': (
                  legacy.transport as unknown as { sessionId: string }
                ).sessionId,
              }),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/list',
          ...(modern
            ? {
                params: {
                  _meta: {
                    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                    'io.modelcontextprotocol/clientCapabilities': {},
                  },
                },
              }
            : {}),
        }),
      });
      const body = await response.text();
      const data = response.headers
        .get('content-type')
        ?.includes('text/event-stream')
        ? body
            .split('\n')
            .find((line) => line.startsWith('data: '))!
            .slice(6)
        : body;
      const parsed = JSON.parse(data);
      if (!parsed.result) throw new Error(data);
      return parsed.result.tools;
    };
    expect(JSON.stringify(await rawList(true))).toBe(
      JSON.stringify(await rawList(false)),
    );
    await withoutApps.client.close();
    await legacy.client.close();
  });
});
