/**
 * MCP Apps (io.modelcontextprotocol/ui) session gating, exercised through the
 * real HTTP handler (`mountMcpRoutes` on an ephemeral port) with the SDK
 * Client + StreamableHTTPClientTransport, the same in-process pattern as
 * mcp-server.session-scope.test.ts.
 *
 * Covered: the gate reads client capabilities after initialize; only hosts
 * declaring the extension with the app mime type get `_meta.ui` on
 * list_tasks and a readable ui:// resource, on both MCP routes; malformed
 * declarations are off and never throw; non-UI clients get a byte-identical
 * tools/list, no ui:// resource and an error on read; one adoption info log
 * per initialize with the truncated client info and mcpAppsUi flag.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Server } from 'node:http';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { logger } from '../../logger.js';
import { initDatabase, createTask, updateTask, deleteTask } from '../../db.js';
import { drizzleDbRef } from '../../db/drizzle-client.js';
import { users } from '../../db/schema.js';
import {
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../state-manager.js';
import { taskFixture } from '../../test-helpers.js';
import type { TokenScope } from '../auth-tokens.js';
import type { McpServerDeps } from '../auth.js';
import { mountMcpRoutes } from '../mcp-server.js';
import { MCP_APPS_EXTENSION_ID } from './index.js';
import {
  LANES_RESOURCE_URI,
  LANES_STAGES_META_KEY,
  LANES_STAGE_ORDER_META_KEY,
  LANES_TASK_PROJECTS_META_KEY,
  LANES_PROJECT_STAGES_META_KEY,
  LANES_ARCHIVED_TASK_IDS_META_KEY,
  LANES_STAGE_TOTALS_META_KEY,
  LANES_VIEW_MODEL_HINT,
  MCP_APP_MIME_TYPE,
} from './lanes-view.js';
import type { StageDefinition } from '../../modules/kanban/types.js';

// 'carapa' is in the default MCP_ALWAYS_LOAD_PROJECTS, so list_tasks carries
// an existing `_meta` ('anthropic/alwaysLoad') that UI mode must merge into.
const scope: TokenScope = {
  kind: 'oauth',
  group_folder: 'carapa',
  oauth_user_id: 'apps-protocol-test',
  oauth_user_is_admin: false,
  oauth_access: 'write',
  permissions: {
    carapa: ['tasks:read', 'tasks:write'],
    'apps-other': ['tasks:read'],
    'apps-third': ['tasks:read'],
  },
};

// Custom stages for the seeded projects: one deliberately invalid color
// ('not-a-color') that the UI-only stage list must drop. Each entry also
// carries the stage type, which the lanes view needs for its done-lane rule.
const STAGES: StageDefinition[] = [
  { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
  { id: 'in_progress', title: 'In Progress', type: 'active', color: '#3B82F6' },
  { id: 'review', title: 'Review', type: 'review', color: 'not-a-color' },
  { id: 'completed', title: 'Completed', type: 'done', color: '#22C55E' },
];

const EXPECTED_STAGES_META = [
  { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
  { id: 'in_progress', title: 'In Progress', type: 'active', color: '#3B82F6' },
  { id: 'review', title: 'Review', type: 'review' },
  { id: 'completed', title: 'Completed', type: 'done', color: '#22C55E' },
];

// A third project with its own stage list: a unique 'released' stage, and
// 'review' redefined as a done stage — the same id with a different type than
// in the other projects, which the lanes view must resolve per project.
const THIRD_STAGES: StageDefinition[] = [
  { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
  { id: 'review', title: 'Review', type: 'done', color: '#F59E02' },
  { id: 'released', title: 'Released', type: 'done', color: '#22C55E' },
];

let seeded: Record<string, string> = {};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  await initDatabase(':memory:');
  await drizzleDbRef.current.insert(users).values({
    id: 'apps-protocol-test',
    username: 'apps-protocol-test',
    password_hash: 'unused',
    role: 'user',
    created_at: new Date().toISOString(),
    disabled: 0,
  });
  await loadState();
  for (const [folder, stages] of [
    ['carapa', STAGES],
    ['apps-other', STAGES],
    ['apps-third', THIRD_STAGES],
  ] as const) {
    await registerGroup(`${folder}@apps-protocol-test`, {
      id: folder,
      jid: `${folder}@apps-protocol-test`,
      name: folder,
      folder,
      trigger: '',
      added_at: new Date().toISOString(),
      is_main: folder === 'carapa',
      user_id: 'apps-protocol-test',
      settings: { status: 'paused', stages },
    } as any);
  }
  const taskA = await createTask(
    taskFixture({
      project_id: 'carapa',
      title: 'Alpha task',
      status: 'backlog',
    }),
  );
  const taskB = await createTask(
    taskFixture({
      project_id: 'apps-other',
      title: 'Beta task',
      status: 'in_progress',
    }),
  );
  seeded = { [taskA.id]: 'carapa', [taskB.id]: 'apps-other' };

  const app = express();
  app.use(express.json());
  // Stand-in for the auth middleware: the scope arrives as a JSON header.
  app.use((req, _res, next) => {
    const raw = req.headers['x-test-scope'];
    if (typeof raw === 'string') req.tokenScope = JSON.parse(raw);
    next();
  });
  mountMcpRoutes(app, { getRegisteredGroups: () => ({}) } as McpServerDeps);
  server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const folder of ['carapa', 'apps-other', 'apps-third']) {
    await unregisterGroup(`${folder}@apps-protocol-test`);
  }
});

const AGENT_ROUTE = '/mcp/carapa-board';
const ORCHESTRATOR_ROUTE = '/mcp/carapa-orchestrator';

async function connectClient(
  path: string,
  options: {
    name?: string;
    version?: string;
    extensions?: Record<string, object>;
  } = {},
): Promise<Client> {
  const client = new Client(
    {
      name: options.name ?? 'apps-test-client',
      version: options.version ?? '1.2.3',
    },
    {
      capabilities: options.extensions
        ? { extensions: options.extensions }
        : {},
    },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}${path}`), {
      requestInit: { headers: { 'x-test-scope': JSON.stringify(scope) } },
    }),
  );
  return client;
}

const UI_EXTENSION = {
  [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
};

/** Raw JSON-RPC over HTTP, returning the wire body of a tools/list call. */
async function rawToolsListBody(path: string): Promise<string> {
  const post = async (body: unknown, session?: string | null) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'x-test-scope': JSON.stringify(scope),
    };
    if (session) {
      headers['mcp-session-id'] = session;
      headers['mcp-protocol-version'] = '2025-06-18';
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    return { res, text: await res.text() };
  };
  const init = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'raw', version: '1' },
    },
  });
  const session = init.res.headers.get('mcp-session-id');
  expect(session).toBeTruthy();
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session);
  const list = await post(
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    session,
  );
  expect(list.res.status).toBe(200);
  return list.text;
}

describe('client without the MCP Apps extension', () => {
  test('tools/list has no _meta.ui and is byte-identical across sessions; no ui:// resource; read errors', async () => {
    const client = await connectClient(AGENT_ROUTE);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
      const listTasks = tools.find((t) => t.name === 'list_tasks');
      expect(listTasks).toBeDefined();
      // Existing _meta is untouched, no ui key added anywhere.
      expect(listTasks!._meta).toEqual({ 'anthropic/alwaysLoad': true });
      for (const tool of tools) expect(tool._meta?.ui).toBeUndefined();

      const { resources } = await client.listResources();
      expect(resources.some((r) => r.uri.startsWith('ui://'))).toBe(false);
      await expect(
        client.readResource({ uri: LANES_RESOURCE_URI }),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }

    // Same wire bytes for two independent non-UI sessions on the same route.
    const first = await rawToolsListBody(AGENT_ROUTE);
    const second = await rawToolsListBody(AGENT_ROUTE);
    expect(second).toBe(first);
    expect(first).not.toContain('ui://');
  });
});

describe('client declaring the MCP Apps extension', () => {
  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    'list_tasks gains merged _meta.ui and the lanes resource is served (%s)',
    async (path) => {
      const client = await connectClient(path, { extensions: UI_EXTENSION });
      try {
        const { tools } = await client.listTools();
        const listTasks = tools.find((t) => t.name === 'list_tasks');
        expect(listTasks).toBeDefined();
        expect(listTasks!._meta?.ui).toEqual({
          resourceUri: LANES_RESOURCE_URI,
        });
        // Merged, not replaced: the pre-existing key survives.
        expect(listTasks!._meta?.['anthropic/alwaysLoad']).toBe(true);
        for (const tool of tools) {
          if (tool.name !== 'list_tasks')
            expect(tool._meta?.ui).toBeUndefined();
        }

        const { resources } = await client.listResources();
        const lanes = resources.find((r) => r.uri === LANES_RESOURCE_URI);
        expect(lanes).toBeDefined();
        expect(lanes!.mimeType).toBe(MCP_APP_MIME_TYPE);

        const read = await client.readResource({ uri: LANES_RESOURCE_URI });
        expect(read.contents).toHaveLength(1);
        const content = read.contents[0]!;
        expect(content.mimeType).toBe(MCP_APP_MIME_TYPE);
        expect(
          'text' in content && content.text.startsWith('<!DOCTYPE html>'),
        ).toBe(true);
      } finally {
        await client.close();
      }
    },
  );
});

describe('malformed extension declarations are treated as off', () => {
  test.each([
    ['empty object', { [MCP_APPS_EXTENSION_ID]: {} }],
    [
      'mimeTypes not an array',
      { [MCP_APPS_EXTENSION_ID]: { mimeTypes: MCP_APP_MIME_TYPE } },
    ],
    [
      'mime type not declared',
      { [MCP_APPS_EXTENSION_ID]: { mimeTypes: ['text/html'] } },
    ],
  ])('%s', async (_label, extensions) => {
    const client = await connectClient(AGENT_ROUTE, { extensions });
    try {
      const { tools } = await client.listTools();
      const listTasks = tools.find((t) => t.name === 'list_tasks');
      expect(listTasks!._meta).toEqual({ 'anthropic/alwaysLoad': true });
      for (const tool of tools) expect(tool._meta?.ui).toBeUndefined();
      const { resources } = await client.listResources();
      expect(resources.some((r) => r.uri.startsWith('ui://'))).toBe(false);
      await expect(
        client.readResource({ uri: LANES_RESOURCE_URI }),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });
});

describe('list_tasks result in UI vs non-UI sessions', () => {
  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    'UI session gets two content items plus stages/stageOrder/taskProjects meta; non-UI gets one byte-identical item and no _meta (%s)',
    async (path) => {
      const ui = await connectClient(path, { extensions: UI_EXTENSION });
      let uiText = '';
      try {
        const uiResult = await ui.callTool({
          name: 'list_tasks',
          arguments: {},
        });
        expect(uiResult.isError).toBeUndefined();
        const uiContent = uiResult.content as Array<{
          type: string;
          text: string;
        }>;
        // The unchanged JSON first, then the model hint as a second item.
        expect(uiContent).toHaveLength(2);
        expect(uiContent[0].type).toBe('text');
        uiText = uiContent[0].text;
        expect(JSON.parse(uiText)).toHaveLength(2);
        expect(uiContent[1]).toEqual({
          type: 'text',
          text: LANES_VIEW_MODEL_HINT,
        });
        const meta = (uiResult as any)._meta;
        expect(meta[LANES_STAGE_ORDER_META_KEY]).toEqual([
          'backlog',
          'in_progress',
          'review',
          'completed',
        ]);
        expect(meta[LANES_STAGES_META_KEY]).toEqual(EXPECTED_STAGES_META);
        // Real per-stage counts, taken before the limit: one backlog task in
        // carapa, one in_progress task in apps-other.
        expect(meta[LANES_STAGE_TOTALS_META_KEY]).toEqual({
          backlog: 1,
          in_progress: 1,
        });
        // The listing spans two projects, so each task maps to its project
        // and each project carries its own stage list (for the per-project
        // done-lane drop rule).
        expect(meta[LANES_TASK_PROJECTS_META_KEY]).toEqual(seeded);
        expect(meta[LANES_PROJECT_STAGES_META_KEY]).toEqual({
          carapa: EXPECTED_STAGES_META,
          'apps-other': EXPECTED_STAGES_META,
        });
      } finally {
        await ui.close();
      }

      const plain = await connectClient(path);
      try {
        const result = await plain.callTool({
          name: 'list_tasks',
          arguments: {},
        });
        expect(result.isError).toBeUndefined();
        expect(result.content).toHaveLength(1);
        // Byte-identical text, no _meta at all.
        expect((result.content as Array<{ text: string }>)[0].text).toBe(
          uiText,
        );
        expect((result as any)._meta).toBeUndefined();
      } finally {
        await plain.close();
      }
    },
  );

  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    'a single-project UI listing has stages meta but no taskProjects (%s)',
    async (path) => {
      const ui = await connectClient(path, { extensions: UI_EXTENSION });
      try {
        const result = await ui.callTool({
          name: 'list_tasks',
          arguments: { project_id: 'carapa' },
        });
        expect(result.isError).toBeUndefined();
        const content = result.content as Array<{ type: string; text: string }>;
        expect(content).toHaveLength(2);
        const meta = (result as any)._meta;
        expect(meta[LANES_STAGES_META_KEY]).toEqual(EXPECTED_STAGES_META);
        expect(meta[LANES_STAGE_TOTALS_META_KEY]).toEqual({ backlog: 1 });
        expect(meta[LANES_TASK_PROJECTS_META_KEY]).toBeUndefined();
        expect(meta[LANES_PROJECT_STAGES_META_KEY]).toBeUndefined();
        expect(JSON.parse(content[0].text)).toHaveLength(1);
      } finally {
        await ui.close();
      }
    },
  );
});

describe('list_tasks archivedTaskIds meta in UI vs non-UI sessions', () => {
  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    'include_archived=true adds archivedTaskIds in UI sessions only; a listing without archived tasks has no such key; non-UI text is byte-identical and has no _meta (%s)',
    async (path) => {
      // Archived cards stay out of default listings, so seeding one here
      // does not disturb the other describes.
      const archived = await createTask(
        taskFixture({
          project_id: 'carapa',
          title: 'Archived task',
          status: 'completed',
        }),
      );
      await updateTask(archived.id, { archived: true });

      try {
        const ui = await connectClient(path, { extensions: UI_EXTENSION });
        let uiText = '';
        try {
          const withArchived = await ui.callTool({
            name: 'list_tasks',
            arguments: { project_id: 'carapa', include_archived: true },
          });
          expect(withArchived.isError).toBeUndefined();
          const meta = (withArchived as any)._meta;
          // The archived task is in the text output (unchanged) and its id
          // in the UI-only meta.
          uiText = (withArchived.content as Array<{ text: string }>)[0].text;
          expect(JSON.parse(uiText).map((t: { id: string }) => t.id)).toContain(
            archived.id,
          );
          expect(meta[LANES_ARCHIVED_TASK_IDS_META_KEY]).toEqual([archived.id]);
          // Totals count visible tasks only: the archived task is in the
          // text output but in no stage total, even with include_archived.
          // (The project holds fewer tasks than the default limit here, so
          // the listed tasks are the full set the totals are counted over.)
          const listed = JSON.parse(uiText) as Array<{
            id: string;
            status: string;
          }>;
          const archivedIds = new Set(
            meta[LANES_ARCHIVED_TASK_IDS_META_KEY] as string[],
          );
          const expectedTotals: Record<string, number> = {};
          for (const t of listed) {
            if (archivedIds.has(t.id)) continue;
            expectedTotals[t.status] = (expectedTotals[t.status] ?? 0) + 1;
          }
          expect(meta[LANES_STAGE_TOTALS_META_KEY]).toEqual(expectedTotals);
          // A limit that cuts tasks (archived or not) does not change the
          // totals: they are counted over all visible tasks before it.
          for (const limit of [1, 1000]) {
            const cut = await ui.callTool({
              name: 'list_tasks',
              arguments: {
                project_id: 'carapa',
                include_archived: true,
                limit,
              },
            });
            expect((cut as any)._meta[LANES_STAGE_TOTALS_META_KEY]).toEqual(
              meta[LANES_STAGE_TOTALS_META_KEY],
            );
          }

          // Without archived tasks in the result the key is left out.
          const withoutArchived = await ui.callTool({
            name: 'list_tasks',
            arguments: { project_id: 'carapa' },
          });
          expect(
            (withoutArchived as any)._meta[LANES_ARCHIVED_TASK_IDS_META_KEY],
          ).toBeUndefined();
          // Same totals with or without archived tasks in the result.
          expect(
            (withoutArchived as any)._meta[LANES_STAGE_TOTALS_META_KEY],
          ).toEqual(meta[LANES_STAGE_TOTALS_META_KEY]);
          expect(
            JSON.parse(
              (withoutArchived.content as Array<{ text: string }>)[0].text,
            ).map((t: { id: string }) => t.id),
          ).not.toContain(archived.id);
        } finally {
          await ui.close();
        }

        const plain = await connectClient(path);
        try {
          const result = await plain.callTool({
            name: 'list_tasks',
            arguments: { project_id: 'carapa', include_archived: true },
          });
          expect(result.isError).toBeUndefined();
          // Byte-identical text, no _meta at all.
          expect((result.content as Array<{ text: string }>)[0].text).toBe(
            uiText,
          );
          expect((result as any)._meta).toBeUndefined();
        } finally {
          await plain.close();
        }
      } finally {
        // Restore so the other route's iteration starts from a clean board.
        await updateTask(archived.id, { archived: false });
      }
    },
  );
});

describe('adoption log', () => {
  test('one info entry per initialize with route, truncated client info and mcpAppsUi', async () => {
    const infoSpy = spyOn(logger, 'info').mockImplementation(() => {});
    try {
      const ui = await connectClient(AGENT_ROUTE, {
        name: 'x'.repeat(100),
        version: '9'.repeat(80),
        extensions: UI_EXTENSION,
      });
      const plain = await connectClient(ORCHESTRATOR_ROUTE);
      await ui.close();
      await plain.close();

      const initLogs = infoSpy.mock.calls.filter(
        (c) => c[1] === 'MCP client initialized',
      );
      expect(initLogs).toHaveLength(2);
      const uiLog = initLogs.find((c) => (c[0] as any).mcpAppsUi === true);
      expect(uiLog).toBeDefined();
      expect(uiLog![0]).toMatchObject({
        route: 'carapa-agent',
        client_name: 'x'.repeat(64),
        client_version: '9'.repeat(64),
      });
      const offLog = initLogs.find((c) => (c[0] as any).mcpAppsUi === false);
      expect(offLog).toBeDefined();
      expect(offLog![0]).toMatchObject({
        route: 'carapa-orchestrator',
        client_name: 'apps-test-client',
        client_version: '1.2.3',
      });
    } finally {
      infoSpy.mockRestore();
    }
  });
});

describe('list_tasks stageTotals are counted before the limit, UI sessions only', () => {
  // Seeded once for both routes: 64 tasks in one done stage of a project the
  // scope may read. Seeded last so the earlier listings stay undisturbed.
  beforeAll(async () => {
    for (let i = 0; i < 64; i++) {
      await createTask(
        taskFixture({
          project_id: 'apps-other',
          title: `Bulk done ${i}`,
          status: 'completed',
        }),
      );
    }
  });

  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    '64 done tasks with limit 50: the result carries 50 but stageTotals says 64; non-UI text is byte-identical with no _meta (%s)',
    async (path) => {
      const args = { project_id: 'apps-other', stage: 'completed', limit: 50 };
      const ui = await connectClient(path, { extensions: UI_EXTENSION });
      let uiText = '';
      try {
        const result = await ui.callTool({
          name: 'list_tasks',
          arguments: args,
        });
        expect(result.isError).toBeUndefined();
        const content = result.content as Array<{ type: string; text: string }>;
        expect(content).toHaveLength(2);
        uiText = content[0].text;
        // The limit still applies to the payload itself.
        expect(JSON.parse(uiText)).toHaveLength(50);
        const meta = (result as any)._meta;
        // The total is counted before the limit, so the lane shows 64.
        expect(meta[LANES_STAGE_TOTALS_META_KEY]).toEqual({ completed: 64 });
        expect(meta[LANES_STAGES_META_KEY]).toEqual(EXPECTED_STAGES_META);
      } finally {
        await ui.close();
      }

      const plain = await connectClient(path);
      try {
        const result = await plain.callTool({
          name: 'list_tasks',
          arguments: args,
        });
        expect(result.isError).toBeUndefined();
        expect(result.content).toHaveLength(1);
        // Byte-identical text, no _meta at all.
        expect((result.content as Array<{ text: string }>)[0].text).toBe(
          uiText,
        );
        expect((result as any)._meta).toBeUndefined();
      } finally {
        await plain.close();
      }
    },
  );
});

describe('list_tasks lane meta when the limit cuts a whole project, UI sessions only', () => {
  // apps-third contributes only 'released' tasks, which sort after the
  // active/queue tasks of the other projects, so a small limit cuts them all.
  let thirdTasks: string[] = [];
  beforeAll(async () => {
    for (let i = 0; i < 3; i++) {
      const t = await createTask(
        taskFixture({
          project_id: 'apps-third',
          title: `Released ${i}`,
          status: 'released',
        }),
      );
      thirdTasks.push(t.id);
    }
  });
  afterAll(async () => {
    for (const id of thirdTasks) await deleteTask(id);
    thirdTasks = [];
  });

  test.each([AGENT_ROUTE, ORCHESTRATOR_ROUTE])(
    "limit 2 cuts all apps-third tasks, yet stageOrder/stages include released and stageTotals counts it; projectStages carries each project's own stage types; limit 0 keeps the meta with an empty payload; non-UI stays byte-identical without _meta (%s)",
    async (path) => {
      const ui = await connectClient(path, { extensions: UI_EXTENSION });
      let uiText = '';
      try {
        const args = { limit: 2 };
        const result = await ui.callTool({
          name: 'list_tasks',
          arguments: args,
        });
        expect(result.isError).toBeUndefined();
        const content = result.content as Array<{ type: string; text: string }>;
        expect(content).toHaveLength(2);
        uiText = content[0].text;
        // The payload is cut to the two non-done tasks...
        const listed = JSON.parse(uiText) as Array<{
          id: string;
          status: string;
        }>;
        expect(listed).toHaveLength(2);
        expect(listed.map((t) => t.status).sort()).toEqual([
          'backlog',
          'in_progress',
        ]);
        const meta = (result as any)._meta;
        // ...but the stage list is counted before the limit, so apps-third's
        // unique 'released' stage still gets its lane.
        expect(meta[LANES_STAGE_ORDER_META_KEY]).toEqual([
          'backlog',
          'in_progress',
          'review',
          'completed',
          'released',
        ]);
        expect(meta[LANES_STAGES_META_KEY]).toEqual([
          ...EXPECTED_STAGES_META,
          { id: 'released', title: 'Released', type: 'done', color: '#22C55E' },
        ]);
        // Totals count the cut tasks too.
        expect(meta[LANES_STAGE_TOTALS_META_KEY]['released']).toBe(3);
        expect(meta[LANES_STAGE_TOTALS_META_KEY]['backlog']).toBe(1);
        expect(meta[LANES_STAGE_TOTALS_META_KEY]['in_progress']).toBe(1);
        // Per-project stage lists: 'review' is done only in apps-third.
        const projectStages = meta[LANES_PROJECT_STAGES_META_KEY];
        expect(projectStages['apps-third']).toEqual([
          { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
          { id: 'review', title: 'Review', type: 'done', color: '#F59E02' },
          { id: 'released', title: 'Released', type: 'done', color: '#22C55E' },
        ]);
        expect(
          projectStages['carapa'].find(
            (s: { id: string }) => s.id === 'review',
          ),
        ).toMatchObject({ type: 'review' });

        // An explicit limit of 0 keeps the meta (empty payload, real totals).
        const zero = await ui.callTool({
          name: 'list_tasks',
          arguments: { limit: 0 },
        });
        expect(
          JSON.parse((zero.content as Array<{ text: string }>)[0].text),
        ).toEqual([]);
        const zeroMeta = (zero as any)._meta;
        expect(zeroMeta[LANES_STAGE_TOTALS_META_KEY]['released']).toBe(3);
        expect(zeroMeta[LANES_STAGE_ORDER_META_KEY]).toContain('released');
      } finally {
        await ui.close();
      }

      const plain = await connectClient(path);
      try {
        const result = await plain.callTool({
          name: 'list_tasks',
          arguments: { limit: 2 },
        });
        expect(result.isError).toBeUndefined();
        expect(result.content).toHaveLength(1);
        // Byte-identical text, no _meta at all.
        expect((result.content as Array<{ text: string }>)[0].text).toBe(
          uiText,
        );
        expect((result as any)._meta).toBeUndefined();
      } finally {
        await plain.close();
      }
    },
  );
});
