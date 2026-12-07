import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  createConversation,
  createUser,
  initDatabase,
  upsertConversationMember,
  upsertProjectMember,
} from '../db.js';
import { insertActiveRun } from '../db/active-runs.js';
import { drizzleDbRef } from '../db/drizzle-client.js';
import { CARAPA_BOX_API_TOKEN, CARAPA_BOX_URL, DATA_DIR } from '../config.js';
import { chatTranscriptPath, getGroupDir } from '../group-dir.js';
import { logger } from '../logger.js';
import { loadState } from '../state-manager.js';
import { runFixture } from '../test-helpers.js';
import {
  resetMcpAppViewCaches,
  resolveMcpToolTarget,
  setMcpAppViewDeps,
} from '../lib/mcp-app-view.js';
import conversationsRouter from './conversations.js';
import { enforceProjectAccess } from './projects.js';

const suffix = `${process.pid}`;
const projectId = `mcpapp-route-${suffix}`;
const otherProjectId = `mcpapp-other-${suffix}`;
const ownerId = `mcpapp-owner-${suffix}`;
const outsiderId = `mcpapp-outsider-${suffix}`;
const sharerId = `mcpapp-sharer-${suffix}`;

const VIEW_HTML = '<!doctype html><html><body>notes board</body></html>';
const APP_VIEW_PATH = '/api/admin/mcp-connections/app-view';
const APP_TOOL_CALL_PATH = '/api/admin/mcp-connections/app-tool-call';

interface BoxCall {
  path: string;
  method: string;
  authorization: string | null;
  body: any;
}

let boxCalls: BoxCall[] = [];
let servicesResponse: unknown = {
  services: [
    {
      service: 'notes',
      projects: [{ project: projectId, state: 'connected' }],
    },
    {
      service: 'login-svc',
      projects: [{ project: projectId, state: 'loginRequired' }],
    },
  ],
};
let servicesFail = false;
let toolCallStatus = 200;
let toolCallBody: unknown = { result: { content: [] } };
let appViewStatus = 200;
let appViewRejectArguments = false;
let appViewBody: unknown = {
  view: {
    resourceUri: 'ui://notes/board',
    mimeType: 'text/html;profile=mcp-app',
    html: VIEW_HTML,
    csp: {
      connectDomains: [
        'https://notes.example.com',
        'wss://relay.example.com:8443',
        'not an origin',
        ...Array.from({ length: 30 }, (_, i) => `https://cdn-${i}.example.com`),
      ],
      frameDomains: ['http://frames.example.com'],
    },
    prefersBorder: true,
  },
};

const boxStub = (async (url: any, init: any) => {
  const parsed = new URL(String(url));
  const call: BoxCall = {
    path: parsed.pathname,
    method: init?.method ?? 'GET',
    authorization: new Headers(init?.headers).get('authorization'),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  };
  boxCalls.push(call);
  if (parsed.pathname === '/api/admin/mcp-connections') {
    if (servicesFail) throw new Error('connect ECONNREFUSED box.internal');
    return Response.json(servicesResponse);
  }
  if (parsed.pathname === APP_TOOL_CALL_PATH) {
    return toolCallBody === undefined
      ? new Response('Not Found', { status: toolCallStatus })
      : Response.json(toolCallBody, { status: toolCallStatus });
  }
  if (parsed.pathname === APP_VIEW_PATH) {
    if (appViewRejectArguments && call.body && 'arguments' in call.body)
      return Response.json({ error: 'invalid_request' }, { status: 400 });
    if (appViewStatus !== 200)
      return Response.json(appViewBody, { status: appViewStatus });
    return Response.json(appViewBody);
  }
  return new Response('unexpected path', { status: 404 });
}) as typeof fetch;

let server: Server;
let baseUrl = '';

function writeTranscript() {
  const file = chatTranscriptPath(projectId, undefined, conversationId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const events: unknown[] = [
    {
      type: 'message',
      id: 'u1',
      role: 'user',
      content: 'show the board',
      status: 'completed',
    },
    {
      type: 'tool_call',
      id: 'tc-claude',
      status: 'started',
      name: 'mcp__notes__show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
    },
    {
      type: 'tool_call',
      id: 'tc-claude',
      status: 'completed',
      name: 'mcp__notes__show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
      output: {
        content: [{ type: 'text', text: 'board rendered' }],
        structuredContent: { columns: 3 },
        _meta: { 'io.modelcontextprotocol/ui': { visibility: 'model' } },
      },
    },
    {
      type: 'tool_call',
      id: 'tc-codex',
      status: 'started',
      name: 'notes/show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
    },
    {
      type: 'tool_call',
      id: 'tc-codex',
      status: 'completed',
      name: 'notes/show_board',
      output: [{ type: 'text', text: 'codex board text' }],
    },
    {
      type: 'tool_call',
      id: 'tc-string',
      status: 'completed',
      name: 'mcp__notes__plain',
      output: 'plain string output',
    },
    {
      type: 'tool_call',
      id: 'tc-content-string',
      status: 'completed',
      name: 'mcp__notes__str_content',
      output: { content: 'string content', structuredContent: { a: 1 } },
    },
    {
      type: 'tool_call',
      id: 'tc-running',
      status: 'started',
      name: 'mcp__notes__show_board',
      input: {},
    },
    {
      type: 'tool_call',
      id: 'tc-failed',
      status: 'started',
      name: 'mcp__notes__show_board',
      input: {},
    },
    {
      type: 'tool_call',
      id: 'tc-failed',
      status: 'failed',
      name: 'mcp__notes__show_board',
      error: { message: 'boom' },
    },
    {
      type: 'tool_call',
      id: 'tc-board',
      status: 'completed',
      name: 'mcp__carapa-board__list_tasks',
      output: [{ type: 'text', text: 'tasks' }],
    },
    {
      type: 'tool_call',
      id: 'tc-unknown',
      status: 'completed',
      name: 'mcp__ghost__thing',
      output: [{ type: 'text', text: 'ghost' }],
    },
    {
      type: 'tool_call',
      id: 'tc-login',
      status: 'completed',
      name: 'mcp__login-svc__do',
      output: [{ type: 'text', text: 'login' }],
    },
    {
      type: 'tool_call',
      id: 'tc-huge',
      status: 'completed',
      name: 'mcp__notes__huge',
      output: 'x'.repeat(4 * 1024 * 1024 + 1),
    },
  ];
  fs.writeFileSync(
    file,
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
}

function toolCallEvents(): unknown[] {
  return [
    {
      type: 'message',
      id: 'u1',
      role: 'user',
      content: 'show the board',
      status: 'completed',
    },
    {
      type: 'tool_call',
      id: 'tc-claude',
      status: 'started',
      name: 'mcp__notes__show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
    },
    {
      type: 'tool_call',
      id: 'tc-claude',
      status: 'completed',
      name: 'mcp__notes__show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
      output: {
        content: [{ type: 'text', text: 'board rendered' }],
        structuredContent: { columns: 3 },
        _meta: { 'io.modelcontextprotocol/ui': { visibility: 'model' } },
      },
    },
    {
      type: 'tool_call',
      id: 'tc-codex',
      status: 'started',
      name: 'notes/show_board',
      category: 'mcp',
      input: { board: 'roadmap' },
    },
    {
      type: 'tool_call',
      id: 'tc-codex',
      status: 'completed',
      name: 'notes/show_board',
      output: [{ type: 'text', text: 'codex board text' }],
    },
    {
      type: 'tool_call',
      id: 'tc-ag-lookup',
      status: 'started',
      name: 'MCP Tool show_board',
      category: 'mcp',
      input: {
        ServerName: 'my-notes',
        ToolName: 'show_board',
        Arguments: { board: 'roadmap' },
      },
    },
    {
      type: 'tool_call',
      id: 'tc-ag-lookup',
      status: 'completed',
      name: 'MCP Tool show_board',
      output:
        'file:///workspace/ipc/antigravity-home/antigravity-cli/brain/x/.system_generated/steps/7/output.txt',
    },
    {
      type: 'tool_call',
      id: 'tc-ag-lookup-text',
      status: 'completed',
      name: 'MCP Tool show_board',
      input: { ServerName: 'notes', ToolName: 'show_board' },
      output: 'lookup text',
    },
    {
      type: 'tool_call',
      id: 'tc-ag-lookup-board',
      status: 'completed',
      name: 'MCP Tool list_tasks',
      input: { ServerName: 'carapa-board', ToolName: 'list_tasks' },
      output: 'tasks',
    },
    {
      type: 'tool_call',
      id: 'tc-ag-direct',
      status: 'started',
      name: 'Run mcp_my-notes_show_board',
      category: 'mcp',
      input: { board: 'roadmap', toolSummary: 'Show board' },
    },
    {
      type: 'tool_call',
      id: 'tc-ag-direct',
      status: 'completed',
      name: 'Run mcp_my-notes_show_board',
    },
    {
      type: 'tool_call',
      id: 'tc-string',
      status: 'completed',
      name: 'mcp__notes__plain',
      output: 'plain string output',
    },
    {
      type: 'tool_call',
      id: 'tc-content-string',
      status: 'completed',
      name: 'mcp__notes__str_content',
      output: { content: 'string content', structuredContent: { a: 1 } },
    },
    {
      type: 'tool_call',
      id: 'tc-empty',
      status: 'completed',
      name: 'mcp__notes__show_board',
      input: { board: 'roadmap', b: 2, a: 1 },
    },
    {
      type: 'tool_call',
      id: 'tc-running',
      status: 'started',
      name: 'mcp__notes__show_board',
      input: {},
    },
    {
      type: 'tool_call',
      id: 'tc-failed',
      status: 'started',
      name: 'mcp__notes__show_board',
      input: {},
    },
    {
      type: 'tool_call',
      id: 'tc-failed',
      status: 'failed',
      name: 'mcp__notes__show_board',
      error: { message: 'boom' },
    },
    {
      type: 'tool_call',
      id: 'tc-board',
      status: 'completed',
      name: 'mcp__carapa-board__list_tasks',
      output: [{ type: 'text', text: 'tasks' }],
    },
    {
      type: 'tool_call',
      id: 'tc-unknown',
      status: 'completed',
      name: 'mcp__ghost__thing',
      output: [{ type: 'text', text: 'ghost' }],
    },
    {
      type: 'tool_call',
      id: 'tc-login',
      status: 'completed',
      name: 'mcp__login-svc__do',
      output: [{ type: 'text', text: 'login' }],
    },
    {
      type: 'tool_call',
      id: 'tc-huge',
      status: 'completed',
      name: 'mcp__notes__huge',
      output: 'x'.repeat(4 * 1024 * 1024 + 1),
    },
  ];
}

let conversationId = '';
let liveConversationId = '';

beforeAll(async () => {
  await initDatabase(':memory:');
  const handle = drizzleDbRef.current as any;
  const client =
    handle?.$client ?? handle?._?.client ?? handle?.session?.client;
  const now = new Date().toISOString();
  await client.exec(
    `INSERT INTO users (id, username, password_hash, role, created_at)
     VALUES ('${ownerId}', '${ownerId}', 'test', 'user', '${now}'),
            ('${outsiderId}', '${outsiderId}', 'test', 'user', '${now}'),
            ('${sharerId}', '${sharerId}', 'test', 'user', '${now}')
     ON CONFLICT (id) DO NOTHING`,
  );
  await client.exec(
    `INSERT INTO projects
       (id, jid, name, folder, trigger, added_at, settings, is_main, user_id)
     VALUES ('${projectId}', '${projectId}@web', 'MCP app route', '${projectId}', '!', '${now}', '{}', 0, '${ownerId}'),
            ('${otherProjectId}', '${otherProjectId}@web', 'MCP app other', '${otherProjectId}', '!', '${now}', '{}', 0, '${ownerId}')
     ON CONFLICT (id) DO NOTHING`,
  );
  await loadState();
  await upsertProjectMember(outsiderId, projectId, 'viewer');
  const conversation = await createConversation(projectId, {
    ownerUserId: ownerId,
  });
  conversationId = conversation.id;
  await upsertConversationMember(ownerId, conversationId, 'owner');
  // A chat-shared user: implicit access to the project through another
  // conversation, but no access to `conversationId`.
  const otherConversation = await createConversation(projectId, {
    ownerUserId: ownerId,
  });
  await upsertConversationMember(sharerId, otherConversation.id, 'viewer');
  const file = chatTranscriptPath(projectId, undefined, conversationId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    toolCallEvents()
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n',
  );

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const uid = req.headers['x-test-user-id'];
    const id = typeof uid === 'string' ? uid : ownerId;
    req.authUser = { id, username: id, role: 'user' };
    next();
  });
  const api = express.Router();
  api.use('/projects/:pid', enforceProjectAccess);
  api.use(conversationsRouter);
  app.use('/api', api);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  setMcpAppViewDeps({
    request: fetch,
    url: CARAPA_BOX_URL,
    token: CARAPA_BOX_API_TOKEN,
  });
  resetMcpAppViewCaches();
  fs.rmSync(getGroupDir(projectId), { recursive: true, force: true });
});

beforeEach(() => {
  resetMcpAppViewCaches();
  setMcpAppViewDeps({
    request: boxStub,
    url: 'http://box.test',
    token: 'box-token',
  });
  boxCalls = [];
  appViewRejectArguments = false;
  servicesFail = false;
  toolCallStatus = 200;
  toolCallBody = { result: { content: [] } };
  servicesResponse = {
    services: [
      {
        service: 'notes',
        projects: [{ project: projectId, state: 'connected' }],
      },
      {
        service: 'my-notes',
        projects: [{ project: projectId, state: 'connected' }],
      },
      {
        service: 'login-svc',
        projects: [{ project: projectId, state: 'loginRequired' }],
      },
    ],
  };
  appViewStatus = 200;
  appViewBody = {
    view: {
      resourceUri: 'ui://notes/board',
      mimeType: 'text/html;profile=mcp-app',
      html: VIEW_HTML,
      csp: {
        connectDomains: [
          'https://notes.example.com',
          'wss://relay.example.com:8443',
          'not an origin',
          ...Array.from(
            { length: 30 },
            (_, i) => `https://cdn-${i}.example.com`,
          ),
        ],
        frameDomains: ['http://frames.example.com'],
      },
      prefersBorder: true,
    },
  };
});

afterEach(() => {
  resetMcpAppViewCaches();
});

const cid = () => conversationId;
const viewUrl = (toolId: string) =>
  `${baseUrl}/api/projects/${projectId}/conversations/${cid()}/tool-calls/${toolId}/mcp-app`;
const appViewCalls = () => boxCalls.filter((c) => c.path === APP_VIEW_PATH);
const getJson = async (
  url: string,
  user = ownerId,
): Promise<{ status: number; body: any }> => {
  const res = await fetch(url, { headers: { 'x-test-user-id': user } });
  return { status: res.status, body: await res.json() };
};

describe('resolveMcpToolTarget', () => {
  test('matches both harness name shapes, longest service first', () => {
    const services = new Set(['note', 'notes']);
    expect(resolveMcpToolTarget('mcp__notes__show_board', services)).toEqual({
      service: 'notes',
      tool: 'show_board',
      toolInput: {},
    });
    expect(resolveMcpToolTarget('notes/show_board', services)).toEqual({
      service: 'notes',
      tool: 'show_board',
      toolInput: {},
    });
    expect(resolveMcpToolTarget('mcp__note__s__x', services)).toEqual({
      service: 'note',
      tool: 's__x',
      toolInput: {},
    });
    expect(
      resolveMcpToolTarget('mcp__carapa-board__list_tasks', services),
    ).toBeNull();
    expect(resolveMcpToolTarget('read_file', services)).toBeNull();
    expect(resolveMcpToolTarget('mcp__notes__', services)).toBeNull();
  });

  test('resolves Antigravity lookup and direct names, never splitting blindly', () => {
    const services = new Set(['my', 'my-notes', 'a_b']);
    expect(
      resolveMcpToolTarget('MCP Tool show', services, {
        ServerName: 'my-notes',
        ToolName: 'show',
        Arguments: { x: 1 },
      }),
    ).toEqual({ service: 'my-notes', tool: 'show', toolInput: { x: 1 } });
    expect(
      resolveMcpToolTarget('MCP Tool show', services, {
        ServerName: 'my-notes',
        ToolName: '',
      }),
    ).toBeNull();
    expect(
      resolveMcpToolTarget('MCP Tool other', services, {
        ServerName: 'my-notes',
        ToolName: 'show',
      }),
    ).toBeNull();
    expect(
      resolveMcpToolTarget('Run mcp_my-notes_show_it', services, {
        q: 1,
        toolSummary: 's',
      }),
    ).toEqual({ service: 'my-notes', tool: 'show_it', toolInput: { q: 1 } });
    expect(resolveMcpToolTarget('Run mcp_a_b_t_u', services, {})).toEqual({
      service: 'a_b',
      tool: 't_u',
      toolInput: {},
    });
    expect(resolveMcpToolTarget('Run mcp_ghost_t', services, {})).toBeNull();
  });

  test('resolves Pi gateway, per-server, direct and prefixed names', () => {
    const services = new Set(['regun-invoices-test', 'regun', 'a.b']);
    const args = { issuer_id: 1, invoice_id: 4 };
    const expected = {
      service: 'regun-invoices-test',
      tool: 'einvoiceGetInvoice',
      toolInput: args,
    };
    const tool = 'einvoiceGetInvoice';
    expect(
      resolveMcpToolTarget('mcp', services, {
        server: 'regun-invoices-test',
        tool,
        args,
      }),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget('mcp', services, {
        server: 'regun-invoices-test',
        tool,
        args: JSON.stringify(args),
      }),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget('mcp', services, {
        tool: `regun-invoices-test_${tool}`,
        args,
      }),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget('mcp__regun_invoices_test', services, {
        tool,
        args,
      }),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget(`mcp__regun_invoices_test__${tool}`, services, args),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget(`regun-invoices-test_${tool}`, services, args),
    ).toEqual(expected);
    expect(
      resolveMcpToolTarget('mcp', services, {
        server: 'regun',
        tool,
        args: 'not json',
      }),
    ).toEqual({ service: 'regun', tool, toolInput: {} });
  });

  test('does not resolve other Pi gateway uses or unknown services', () => {
    const services = new Set(['regun-invoices-test']);
    for (const input of [
      { search: 'invoice' },
      { connect: 'regun-invoices-test' },
      {},
      { server: 'regun-invoices-test' },
      { server: 'ghost', tool: 'x' },
      { tool: 'ghost_x' },
      { tool: 'regun-invoices-test_' },
    ])
      expect(resolveMcpToolTarget('mcp', services, input)).toBeNull();
    expect(
      resolveMcpToolTarget('mcp__ghost', services, { tool: 'x' }),
    ).toBeNull();
    expect(
      resolveMcpToolTarget('mcp__regun_invoices_test', services, {}),
    ).toBeNull();
    expect(
      resolveMcpToolTarget('mcp__regun_invoices_test__get-invoice', services),
    ).toBeNull();
    expect(resolveMcpToolTarget('ghost_x', services, {})).toBeNull();
  });
});

describe('mcp-app view of a call of the active run', () => {
  const runId = `mcpapp-live-run-${suffix}`;
  const ipcDir = path.join(DATA_DIR, 'ipc', `mcpapp-live-${suffix}`);
  const runDir = path.join(ipcDir, 'runs', runId);
  const prefix = 'live-spool-id';

  beforeAll(async () => {
    const conversation = await createConversation(projectId, {
      ownerUserId: ownerId,
    });
    liveConversationId = conversation.id;
    await upsertConversationMember(ownerId, liveConversationId, 'owner');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'output.v1.jsonl.spool-identity.json'),
      JSON.stringify({ version: 1, id: prefix }),
    );
    const lines = [
      { type: 'run', status: 'started' },
      {
        type: 'tool_call',
        id: 'live-done',
        status: 'started',
        name: 'mcp__notes__show_board',
        input: { board: 'live' },
      },
      {
        type: 'tool_call',
        id: 'live-done',
        status: 'completed',
        output: 'board text',
      },
      {
        type: 'tool_call',
        id: 'live-running',
        status: 'started',
        name: 'mcp__notes__show_board',
        input: {},
      },
    ];
    // The last line is cut off mid-write and must be ignored.
    fs.writeFileSync(
      path.join(runDir, 'output.v1.jsonl'),
      lines.map((e) => JSON.stringify(e)).join('\n') + '\n{"type":"tool_c',
    );
    await insertActiveRun(
      runFixture({
        id: runId,
        group_folder: projectId,
        conversation_id: liveConversationId,
        sandbox_stack: `mcpapp-live-${suffix}`,
      }),
    );
  });

  afterAll(() => {
    fs.rmSync(ipcDir, { recursive: true, force: true });
  });

  const liveUrl = (toolId: string) =>
    `${baseUrl}/api/projects/${projectId}/conversations/${liveConversationId}/tool-calls/${toolId}/mcp-app`;

  test('serves a completed call from the run directory before the transcript has it', async () => {
    const { status, body } = await getJson(
      liveUrl(`${prefix}-v1-tool-live-done`),
    );
    expect(status).toBe(200);
    expect(body.title).toBe('notes · show_board');
    expect(body.toolInput).toEqual({ board: 'live' });
    expect(body.toolResult.content).toEqual([
      { type: 'text', text: 'board text' },
    ]);
  });

  test('answers no_view for a call still running or unknown', async () => {
    for (const id of [`${prefix}-v1-tool-live-running`, 'live-done']) {
      const { status, body } = await getJson(liveUrl(id));
      expect(status).toBe(404);
      expect(body.error).toBe('no_view');
    }
  });
});

describe('GET /projects/:pid/conversations/:cid/tool-calls/:toolId/mcp-app', () => {
  test('returns the view payload for a stored Claude-style call', async () => {
    const { status, body } = await getJson(viewUrl('tc-claude'));
    expect(status).toBe(200);
    expect(body.title).toBe('notes · show_board');
    expect(body.html).toBe(VIEW_HTML);
    expect(body.prefersBorder).toBe(true);
    // csp entries are filtered to valid origins and capped at 20 per list.
    expect(body.csp.connectDomains).toHaveLength(20);
    expect(body.csp.connectDomains[0]).toBe('https://notes.example.com');
    expect(body.csp.connectDomains[1]).toBe('wss://relay.example.com:8443');
    expect(body.csp.connectDomains).not.toContain('not an origin');
    expect(body.csp.frameDomains).toEqual(['http://frames.example.com']);
    expect(body.toolInput).toEqual({ board: 'roadmap' });
    expect(body.toolResult).toEqual({
      content: [{ type: 'text', text: 'board rendered' }],
      structuredContent: { columns: 3 },
      _meta: { 'io.modelcontextprotocol/ui': { visibility: 'model' } },
    });
    expect(appViewCalls()).toHaveLength(1);
    expect(appViewCalls()[0].method).toBe('POST');
    expect(appViewCalls()[0].authorization).toBe('Bearer box-token');
    expect(appViewCalls()[0].body).toEqual({
      service: 'notes',
      project: projectId,
      tool: 'show_board',
      arguments: { board: 'roadmap' },
    });
    // The services list was fetched from CarapaBox with the board token.
    const listCall = boxCalls.find(
      (c) => c.path === '/api/admin/mcp-connections',
    );
    expect(listCall?.authorization).toBe('Bearer box-token');
  });

  test('returns the view payload for a stored Codex-style call, array output as content', async () => {
    const { status, body } = await getJson(viewUrl('tc-codex'));
    expect(status).toBe(200);
    expect(body.title).toBe('notes · show_board');
    expect(body.toolResult).toEqual({
      content: [{ type: 'text', text: 'codex board text' }],
    });
  });

  test('returns the view for Antigravity lookup and direct calls', async () => {
    const lookup = await getJson(viewUrl('tc-ag-lookup'));
    expect(lookup.status).toBe(200);
    expect(lookup.body.title).toBe('my-notes · show_board');
    expect(lookup.body.toolInput).toEqual({ board: 'roadmap' });
    // A file:// path output is a sandbox location, not the tool's result.
    expect(lookup.body.toolResult).toEqual({ content: [] });
    expect(appViewCalls()[0].body).toEqual({
      service: 'my-notes',
      project: projectId,
      tool: 'show_board',
      arguments: { board: 'roadmap' },
    });

    const text = await getJson(viewUrl('tc-ag-lookup-text'));
    expect(text.status).toBe(200);
    expect(text.body.title).toBe('notes · show_board');
    expect(text.body.toolInput).toEqual({});
    expect(text.body.toolResult).toEqual({
      content: [{ type: 'text', text: 'lookup text' }],
    });

    const direct = await getJson(viewUrl('tc-ag-direct'));
    expect(direct.status).toBe(200);
    expect(direct.body.title).toBe('my-notes · show_board');
    expect(direct.body.toolInput).toEqual({ board: 'roadmap' });
    expect(direct.body.toolResult).toEqual({ content: [] });

    const board = await getJson(viewUrl('tc-ag-lookup-board'));
    expect(board.status).toBe(404);
  });

  test('uses the result CarapaBox kept for the call, else the transcript output', async () => {
    const kept = {
      content: [{ type: 'text', text: 'relay text' }],
      structuredContent: { columns: 7 },
    };
    appViewBody = { ...(appViewBody as object), toolResult: kept };
    const relayed = await getJson(viewUrl('tc-empty'));
    expect(relayed.status).toBe(200);
    expect(relayed.body.toolResult).toEqual(kept);
    expect(appViewCalls()[0].body.arguments).toEqual({
      board: 'roadmap',
      b: 2,
      a: 1,
    });
    // Other arguments of the same tool are a separate cache entry.
    await getJson(viewUrl('tc-claude'));
    expect(appViewCalls()).toHaveLength(2);

    // No usable kept result: the transcript output is used.
    resetMcpAppViewCaches();
    boxCalls = [];
    appViewBody = {
      ...(appViewBody as object),
      toolResult: { text: 'not a CallToolResult' },
    };
    const fallback = await getJson(viewUrl('tc-claude'));
    expect(fallback.body.toolResult.structuredContent).toEqual({ columns: 3 });
    const empty = await getJson(viewUrl('tc-empty'));
    expect(empty.body.toolResult).toEqual({ content: [] });
  });

  test('retries app-view without arguments when CarapaBox rejects the field', async () => {
    appViewRejectArguments = true;
    const res = await getJson(viewUrl('tc-claude'));
    expect(res.status).toBe(200);
    expect(res.body.toolResult.structuredContent).toEqual({ columns: 3 });
    expect(appViewCalls()).toHaveLength(2);
    expect(appViewCalls()[0].body.arguments).toEqual({ board: 'roadmap' });
    expect(appViewCalls()[1].body).toEqual({
      service: 'notes',
      project: projectId,
      tool: 'show_board',
    });
  });

  test('builds toolResult from a string output and from a string content field', async () => {
    const plain = await getJson(viewUrl('tc-string'));
    expect(plain.status).toBe(200);
    expect(plain.body.toolResult).toEqual({
      content: [{ type: 'text', text: 'plain string output' }],
    });
    const strContent = await getJson(viewUrl('tc-content-string'));
    expect(strContent.status).toBe(200);
    expect(strContent.body.toolResult).toEqual({
      content: [{ type: 'text', text: 'string content' }],
      structuredContent: { a: 1 },
    });
  });

  test('404 no_view without calling app-view for unknown id, running, failed, board tool, loginRequired', async () => {
    for (const toolId of [
      'tc-missing',
      'tc-running',
      'tc-failed',
      'tc-board',
      'tc-login',
      'tc-unknown',
    ]) {
      const { status, body } = await getJson(viewUrl(toolId));
      expect(status).toBe(404);
      expect(body).toEqual({ error: 'no_view' });
    }
    expect(appViewCalls()).toHaveLength(0);
  });

  test('404 no_view when CarapaBox answers view: null (and caches the null)', async () => {
    appViewBody = { view: null };
    const first = await getJson(viewUrl('tc-claude'));
    expect(first.status).toBe(404);
    expect(first.body).toEqual({ error: 'no_view' });
    expect(appViewCalls()).toHaveLength(1);
    const second = await getJson(viewUrl('tc-claude'));
    expect(second.status).toBe(404);
    expect(appViewCalls()).toHaveLength(1);
  });

  test('a second request within 5 minutes does not call app-view again', async () => {
    const first = await getJson(viewUrl('tc-claude'));
    expect(first.status).toBe(200);
    const second = await getJson(viewUrl('tc-claude'));
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(appViewCalls()).toHaveLength(1);
    // A different tool of the same service is a separate cache entry.
    const other = await getJson(viewUrl('tc-string'));
    expect(other.status).toBe(200);
    expect(appViewCalls()).toHaveLength(2);
  });

  test('refuses a caller without conversation read access without calling CarapaBox', async () => {
    const res = await fetch(viewUrl('tc-claude'), {
      headers: { 'x-test-user-id': sharerId },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'Access denied to this conversation',
    });
    // Same refusal as the transcript route.
    const transcript = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${cid()}/transcript`,
      { headers: { 'x-test-user-id': sharerId } },
    );
    expect(transcript.status).toBe(403);
    expect(await transcript.json()).toEqual({
      error: 'Access denied to this conversation',
    });
    expect(appViewCalls()).toHaveLength(0);
  });

  test('maps upstream errors to the fixed codes', async () => {
    appViewStatus = 409;
    appViewBody = { error: 'not_connected' };
    let res = await getJson(viewUrl('tc-claude'));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'not_connected' });

    resetMcpAppViewCaches();
    appViewStatus = 504;
    appViewBody = { error: 'timeout' };
    res = await getJson(viewUrl('tc-claude'));
    expect(res.status).toBe(504);
    expect(res.body).toEqual({ error: 'view_timeout' });

    for (const [status, body] of [
      [503, { error: 'unavailable' }],
      [429, { error: 'busy' }],
      [404, { error: 'unknown_target' }],
      [401, 'older box'],
    ] as const) {
      resetMcpAppViewCaches();
      appViewStatus = status;
      appViewBody = body;
      res = await getJson(viewUrl('tc-claude'));
      expect(res.status).toBe(502);
      expect(res.body).toEqual({ error: 'view_unavailable' });
    }
    // Errors are not cached: the next good answer still works.
    resetMcpAppViewCaches();
    appViewStatus = 200;
    appViewBody = { view: null };
    res = await getJson(viewUrl('tc-claude'));
    expect(res.status).toBe(404);
  });

  test('refuses a malformed view as view_unavailable', async () => {
    appViewBody = {
      view: {
        resourceUri: 'ui://notes/board',
        mimeType: 'text/html',
        html: VIEW_HTML,
      },
    };
    const res = await getJson(viewUrl('tc-claude'));
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'view_unavailable' });
  });

  test('413 result_too_large for a stored output above 4 MiB', async () => {
    const res = await getJson(viewUrl('tc-huge'));
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'result_too_large' });
  });

  test('responses never contain the CarapaBox URL or token', async () => {
    appViewStatus = 503;
    appViewBody = { error: 'upstream detail http://box.test secret' };
    const res = await fetch(viewUrl('tc-claude'), {
      headers: { 'x-test-user-id': ownerId },
    });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toContain('box.test');
    expect(text).not.toContain('box-token');
    expect(text).not.toContain('upstream detail');
  });
});

describe('POST /projects/:pid/conversations/:cid/tool-calls/:toolId/mcp-app/tool-call', () => {
  const callUrl = (toolId: string, convId = cid(), project = projectId) =>
    `${baseUrl}/api/projects/${project}/conversations/${convId}/tool-calls/${toolId}/mcp-app/tool-call`;
  const postCall = async (
    toolId: string,
    body: unknown = { name: 'update_page', arguments: { id: 'p1' } },
    user = ownerId,
    convId = cid(),
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(callUrl(toolId, convId), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': user },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const toolCalls = () => boxCalls.filter((c) => c.path === APP_TOOL_CALL_PATH);

  test('calls the view server through CarapaBox and returns the result', async () => {
    toolCallBody = {
      result: { content: [{ type: 'text', text: 'saved' }], isError: false },
    };
    const { status, body } = await postCall('tc-claude');
    expect(status).toBe(200);
    expect(body).toEqual({
      result: { content: [{ type: 'text', text: 'saved' }], isError: false },
    });
    expect(toolCalls()).toHaveLength(1);
    expect(toolCalls()[0].method).toBe('POST');
    expect(toolCalls()[0].authorization).toBe('Bearer box-token');
    // Service and view tool come from the stored tool call only.
    expect(toolCalls()[0].body).toEqual({
      service: 'notes',
      project: projectId,
      viewTool: 'show_board',
      tool: 'update_page',
      arguments: { id: 'p1' },
    });
    // Codex-style names resolve the same way.
    const codex = await postCall('tc-codex');
    expect(codex.status).toBe(200);
    expect(toolCalls()[1].body.service).toBe('notes');
    expect(toolCalls()[1].body.viewTool).toBe('show_board');
  });

  test('ignores a service named by the browser', async () => {
    const { status } = await postCall('tc-claude', {
      name: 'update_page',
      arguments: {},
      service: 'login-svc',
      viewTool: 'other',
    });
    expect(status).toBe(200);
    expect(toolCalls()[0].body.service).toBe('notes');
    expect(toolCalls()[0].body.viewTool).toBe('show_board');
  });

  test('refuses callers without write access to the conversation', async () => {
    for (const user of [outsiderId, sharerId]) {
      const res = await postCall('tc-claude', undefined, user);
      expect(res.status).toBe(403);
    }
    expect(toolCalls()).toHaveLength(0);
  });

  test('404 for a conversation that belongs to another project', async () => {
    const wrongProject = await fetch(
      callUrl('tc-claude', cid(), otherProjectId),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'x', arguments: {} }),
      },
    );
    expect(wrongProject.status).toBe(404);
    expect(toolCalls()).toHaveLength(0);
  });

  test('404 no_view for ids without a view, without calling CarapaBox', async () => {
    for (const toolId of [
      'tc-missing',
      'tc-running',
      'tc-failed',
      'tc-board',
      'tc-login',
      'tc-unknown',
    ]) {
      const { status, body } = await postCall(toolId);
      expect(status).toBe(404);
      expect(body).toEqual({ error: 'no_view' });
    }
    expect(toolCalls()).toHaveLength(0);
  });

  test('400 invalid_request for a bad name, arguments or a body above 96 KB', async () => {
    const bad: unknown[] = [
      {},
      { name: 'x' },
      { name: 'x', arguments: [] },
      { name: 'x', arguments: 'a' },
      { name: 'x', arguments: null },
      { name: '', arguments: {} },
      { name: 'a b', arguments: {} },
      { name: 'a'.repeat(129), arguments: {} },
      { name: 5, arguments: {} },
      { name: 'x', arguments: { big: 'y'.repeat(96 * 1024) } },
    ];
    for (const body of bad) {
      const res = await postCall('tc-claude', body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_request' });
    }
    expect(toolCalls()).toHaveLength(0);
    const ok = await postCall('tc-claude', {
      name: 'a-b_c.d/e',
      arguments: {},
    });
    expect(ok.status).toBe(200);
  });

  test('maps CarapaBox answers exactly', async () => {
    const cases: Array<[number, string, number]> = [
      [400, 'invalid_request', 400],
      [403, 'tool_not_allowed', 403],
      [404, 'no_view', 404],
      [404, 'unknown_service', 404],
      [409, 'not_connected', 409],
      [429, 'busy', 429],
      [502, 'upstream_failed', 502],
      [502, 'result_too_large', 502],
      [504, 'timeout', 504],
    ];
    for (const [boxStatus, code, expected] of cases) {
      toolCallStatus = boxStatus;
      toolCallBody = { error: code, detail: 'http://upstream.example secret' };
      const { status, body } = await postCall('tc-claude');
      expect(status).toBe(expected);
      expect(body).toEqual({ error: code });
    }
  });

  test('answers tool_unavailable for an older CarapaBox or an unexpected answer', async () => {
    const answers: Array<[number, unknown]> = [
      [404, undefined],
      [404, { error: 'Not found' }],
      [404, { error: 'tool_not_allowed' }],
      [500, { error: 'upstream_failed' }],
      [502, { error: 'rate_limited' }],
      [400, { error: 'tool_unavailable' }],
      [401, 'old'],
      [200, { result: 'not an object' }],
      [200, {}],
      [200, 'text'],
    ];
    for (const [boxStatus, body] of answers) {
      toolCallStatus = boxStatus;
      toolCallBody = body;
      const res = await postCall('tc-claude');
      expect(res.status).toBe(502);
      expect(res.body).toEqual({ error: 'tool_unavailable' });
    }
  });

  test('answers tool_unavailable when CarapaBox cannot be reached', async () => {
    setMcpAppViewDeps({
      request: (async (url: any, init: any) => {
        if (new URL(String(url)).pathname === APP_TOOL_CALL_PATH)
          throw new Error('connect ECONNREFUSED box.internal');
        return boxStub(url, init);
      }) as typeof fetch,
    });
    const res = await postCall('tc-claude');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'tool_unavailable' });
  });

  test('429 rate_limited from the 31st call in a minute, per tool call', async () => {
    for (let i = 0; i < 30; i++) {
      expect((await postCall('tc-claude')).status).toBe(200);
    }
    const limited = await postCall('tc-claude');
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });
    expect(toolCalls()).toHaveLength(30);
    // Another tool call of the same conversation has its own allowance.
    expect((await postCall('tc-codex')).status).toBe(200);
  });

  test('logs carry service, tool and project but no arguments, results, URL or token', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation((() => {}) as any);
    try {
      toolCallStatus = 502;
      toolCallBody = { error: 'upstream_failed', detail: 'upstream-secret' };
      await postCall('tc-claude', {
        name: 'update_page',
        arguments: { secret: 'argument-secret' },
      });
      toolCallStatus = 200;
      toolCallBody = { result: 'not an object' };
      await postCall('tc-claude');
      expect(warn).toHaveBeenCalled();
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('update_page');
      expect(logged).toContain('notes');
      expect(logged).toContain(projectId);
      for (const forbidden of [
        'argument-secret',
        'upstream-secret',
        'box.test',
        'box-token',
      ]) {
        expect(logged).not.toContain(forbidden);
      }
    } finally {
      warn.mockRestore();
    }
  });
});

describe('transcript route mcp-app markers', () => {
  const transcriptUrl = () =>
    `${baseUrl}/api/projects/${projectId}/conversations/${cid()}/transcript`;

  const assistantText = async () => {
    const res = await fetch(transcriptUrl(), {
      headers: { 'x-test-user-id': ownerId },
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    return (body.entries ?? [])
      .filter((e: any) => e.type === 'message' && e.role === 'assistant')
      .map((e: any) => String(e.content))
      .join('\n');
  };

  test('marks only result markers of calls resolving to a connected service', async () => {
    const text = await assistantText();
    expect(text).toContain(
      '<!-- carapa-tool:result tool-id="tc-claude" mcp-app="1" -->',
    );
    expect(text).toContain(
      '<!-- carapa-tool:result tool-id="tc-codex" mcp-app="1" -->',
    );
    // Board tool, unknown service, failed call and request markers stay plain.
    expect(text).toContain('<!-- carapa-tool:result tool-id="tc-board" -->');
    expect(text).toContain('<!-- carapa-tool:result tool-id="tc-unknown" -->');
    expect(text).toContain('<!-- carapa-tool:error tool-id="tc-failed" -->');
    expect(text).toContain('<!-- carapa-tool:request tool-id="tc-claude" -->');
    expect(text).not.toContain('mcp-app="1" -->\n> **Failed');
    const withAttr = text.match(/mcp-app="1"/g) ?? [];
    for (const id of ['tc-ag-lookup', 'tc-ag-lookup-text', 'tc-ag-direct']) {
      expect(text).toContain(
        `<!-- carapa-tool:result tool-id="${id}" mcp-app="1" -->`,
      );
    }
    expect(text).toContain(
      '<!-- carapa-tool:result tool-id="tc-ag-lookup-board" -->',
    );
    // tc-claude, tc-codex, tc-string, tc-content-string, tc-huge, 3 Antigravity.
    expect(withAttr).toHaveLength(8);
  });

  test('renders plain markers when the service list is unavailable', async () => {
    servicesFail = true;
    const text = await assistantText();
    expect(text).toContain('<!-- carapa-tool:result tool-id="tc-claude" -->');
    expect(text).not.toContain('mcp-app=');
  });
});
