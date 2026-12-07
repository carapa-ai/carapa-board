import { describe, expect, test } from 'bun:test';
// Load the tool registry first: importing tools.js directly hits a registry <-> tools
// import cycle (TDZ on SANDBOX_RESTART_COOLDOWN_MS) when this file runs alone.
import '../tools/registry.js';
import { WebSocket } from 'ws';

import type { RegisteredGroup } from '../../types.js';
import type { AppTabUrl } from '../../sandbox/app-publication.js';
import type { McpServerDeps } from '../../mcp/auth.js';
import type { WsEvent } from '../../ws-events.js';
import { queueClientEvent, type UserAccess } from '../../ws-events.js';
import type { Conversation } from '../chat/db-chats.js';
import type { ActiveRun } from '../kanban/execution/types.js';
import {
  createShowInAppTool,
  resolveShowInAppUrl,
  SHOW_IN_APP_MAX_URL_CHARS,
  type ShowInAppToolDeps,
} from './tools.js';

const folder = 'show-in-app-test';
const group: RegisteredGroup = {
  name: 'Show in app test',
  folder,
  trigger: '@test',
  added_at: new Date().toISOString(),
  settings: {},
};
const groups = { 'test-jid': group };
const mcpDeps: McpServerDeps = {
  sendMessage: async () => {},
  getRegisteredGroups: () => groups,
  registerGroup: () => {},
  updateGroup: () => {},
};

const publication = {
  enabled: true,
  ready: true,
  url: 'https://app.example.test/',
};
// The server derives the App tab URL from the publication status: the
// publication URL only when the publication is enabled and ready with a URL.
function appTabForPublication(status: {
  enabled: boolean;
  ready: boolean;
  url?: string;
}): AppTabUrl {
  return status.enabled && status.ready && status.url
    ? { url: status.url, source: 'publication' }
    : {};
}
const appTab = appTabForPublication(publication);
const conversation: Conversation = {
  id: 'conv-1',
  group_folder: folder,
  preview: null,
  created_at: new Date().toISOString(),
  objective_id: null,
  ownerUserId: 'owner-1',
  lastTriggeredByUserId: null,
};
const run = {
  triggeredByUserId: 'user-9' as string | null,
  triggerSource: 'user' as 'user',
};

const activeRun = {
  group_folder: folder,
  conversation_id: 'conv-1',
  ...run,
} as ActiveRun;

interface Harness {
  call: (
    args: { url: string; conversation_id?: string },
    context?: Record<string, unknown>,
  ) => Promise<string>;
  events: WsEvent[];
}

function makeTool(overrides: Partial<ShowInAppToolDeps> = {}): Harness {
  const events: WsEvent[] = [];
  const deps: ShowInAppToolDeps = {
    getAppTabUrl: async () => appTab,
    getRun: async () => run,
    getActiveRunForConversation: async () => activeRun,
    getConversation: async () => conversation,
    getProjectOwnerUserId: async () => 'owner-1',
    broadcast: (event) => events.push(event),
    ...overrides,
  };
  const tool = createShowInAppTool(deps);
  const context = {
    group_folder: folder,
    conversation_id: 'conv-1',
    run_id: 'run-1',
    permissions: { [folder]: ['project_setup:read'] },
  };
  return {
    events,
    call: (args, overrideContext) =>
      tool.handler(args, mcpDeps, {
        ...context,
        ...overrideContext,
      }) as Promise<string>,
  };
}

describe('show_in_app', () => {
  test('resolves a fragment-only reference against the publication URL and sends one user-scoped event', async () => {
    const { call, events } = makeTool();
    const result = JSON.parse(await call({ url: '#model=a&select=b' }));
    expect(result.status).toBe('sent');
    expect(result.url).toBe('https://app.example.test/#model=a&select=b');
    expect(result.note).toBe(
      'The App tab shows it only if the user has this conversation open in the board; this result does not confirm that the user saw it.',
    );
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('app_navigate');
    expect(events[0].payload).toEqual({
      project_id: folder,
      conversation_id: 'conv-1',
      url: 'https://app.example.test/#model=a&select=b',
      request_id: expect.any(String),
      user_id: 'user-9',
    });
  });

  test.each([
    ['/path?x=1#y', 'https://app.example.test/path?x=1#y'],
    [
      'https://app.example.test/invoice/42',
      'https://app.example.test/invoice/42',
    ],
    ['', 'https://app.example.test/'],
  ])('resolves %s to %s', async (input, expected) => {
    const { call, events } = makeTool();
    const result = JSON.parse(await call({ url: input }));
    expect(result.url).toBe(expected);
    expect(events[0].payload).toMatchObject({ url: expected });
  });

  test.each([
    'https://other.example.test/x',
    'javascript:alert(1)',
    '//other.example.test/x',
    'https://user:pw@app.example.test/',
    'data:text/html,<b>',
    'x'.repeat(SHOW_IN_APP_MAX_URL_CHARS + 1),
  ])('refuses %s with url_not_allowed and sends no event', async (url) => {
    const { call, events } = makeTool();
    await expect(call({ url })).rejects.toThrow('url_not_allowed');
    expect(events).toHaveLength(0);
  });

  test('refuses a call without a conversation', async () => {
    const { call, events } = makeTool();
    await expect(
      call({ url: '#a' }, { conversation_id: undefined, run_id: undefined }),
    ).rejects.toThrow('no_conversation');
    expect(events).toHaveLength(0);
  });

  test('uses the input conversation_id when the context has none and the conversation has an active run in this project', async () => {
    const { call, events } = makeTool({
      getConversation: async (id) =>
        id === 'conv-2' ? { ...conversation, id: 'conv-2' } : conversation,
      getActiveRunForConversation: async (id) =>
        id === 'conv-2'
          ? ({ ...activeRun, conversation_id: 'conv-2' } as ActiveRun)
          : undefined,
    });
    const result = JSON.parse(
      await call(
        { url: '/admin', conversation_id: 'conv-2' },
        { conversation_id: undefined, run_id: undefined },
      ),
    );
    expect(result.status).toBe('sent');
    expect(result.url).toBe('https://app.example.test/admin');
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({
      project_id: folder,
      conversation_id: 'conv-2',
      url: 'https://app.example.test/admin',
      request_id: expect.any(String),
      user_id: 'user-9',
    });
  });

  test('refuses an input conversation_id of a conversation in another project', async () => {
    const { call, events } = makeTool({
      getConversation: async (id) =>
        id === 'conv-other'
          ? { ...conversation, id: 'conv-other', group_folder: 'other-project' }
          : conversation,
    });
    await expect(
      call(
        { url: '#a', conversation_id: 'conv-other' },
        { conversation_id: undefined, run_id: undefined },
      ),
    ).rejects.toThrow('no_conversation');
    expect(events).toHaveLength(0);
  });

  test('refuses an input conversation_id with no active run in this project', async () => {
    for (const activeRunForConv of [
      undefined,
      { ...activeRun, group_folder: 'other-project' } as ActiveRun,
    ]) {
      const { call, events } = makeTool({
        getConversation: async (id) =>
          id === 'conv-2' ? { ...conversation, id: 'conv-2' } : conversation,
        getActiveRunForConversation: async () => activeRunForConv,
      });
      await expect(
        call(
          { url: '#a', conversation_id: 'conv-2' },
          { conversation_id: undefined, run_id: undefined },
        ),
      ).rejects.toThrow(
        'no_conversation: conversation conv-2 has no running agent in this project',
      );
      expect(events).toHaveLength(0);
    }
  });

  test('refuses an input conversation_id whose active run is a cronjob run', async () => {
    const { call, events } = makeTool({
      getConversation: async (id) =>
        id === 'conv-2' ? { ...conversation, id: 'conv-2' } : conversation,
      getActiveRunForConversation: async () =>
        ({
          ...activeRun,
          conversation_id: 'conv-2',
          triggerSource: 'schedule',
          triggeredByUserId: null,
        }) as ActiveRun,
    });
    await expect(
      call(
        { url: '#a', conversation_id: 'conv-2' },
        { conversation_id: undefined, run_id: undefined },
      ),
    ).rejects.toThrow('no_conversation');
    expect(events).toHaveLength(0);
  });

  test('prefers the context conversation_id over a different input conversation_id', async () => {
    const { call, events } = makeTool();
    await call({ url: '#a', conversation_id: 'conv-other' });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ conversation_id: 'conv-1' });
  });

  test('refuses an objective conversation and a cronjob run', async () => {
    const objective = makeTool({
      getConversation: async () => ({ ...conversation, objective_id: 'obj-1' }),
    });
    await expect(objective.call({ url: '#a' })).rejects.toThrow(
      'no_conversation',
    );
    expect(objective.events).toHaveLength(0);

    const cron = makeTool({
      getRun: async () => ({
        triggeredByUserId: null,
        triggerSource: 'schedule',
      }),
    });
    await expect(cron.call({ url: '#a' })).rejects.toThrow('no_conversation');
    expect(cron.events).toHaveLength(0);
  });

  test.each([
    { enabled: false, ready: true, url: 'https://app.example.test/' },
    { enabled: true, ready: false, url: 'https://app.example.test/' },
    { enabled: true, ready: true },
    { enabled: false, ready: false },
  ])(
    'refuses without an App tab URL for a publication that is not enabled and ready with a URL: %j',
    async (status) => {
      const { call, events } = makeTool({
        getAppTabUrl: async () => appTabForPublication(status),
      });
      await expect(call({ url: '#a' })).rejects.toThrow('app_not_published');
      expect(events).toHaveLength(0);
    },
  );

  test('falls back to the conversation owner, then the project owner, for user_id', async () => {
    // A system- or public-triggered run has no triggering user; the event goes
    // to the conversation's owner, not to whoever last triggered it.
    const lastTrigger = makeTool({
      getRun: async () => ({ triggeredByUserId: null, triggerSource: 'user' }),
      getConversation: async () => ({
        ...conversation,
        lastTriggeredByUserId: 'user-5',
      }),
    });
    await lastTrigger.call({ url: '#a' });
    expect(lastTrigger.events[0].payload).toMatchObject({ user_id: 'owner-1' });

    const projectOwner = makeTool({
      getRun: async () => undefined,
      getConversation: async () => ({ ...conversation, ownerUserId: null }),
      getProjectOwnerUserId: async () => 'project-owner-7',
    });
    await projectOwner.call({ url: '#a' });
    expect(projectOwner.events[0].payload).toMatchObject({
      user_id: 'project-owner-7',
    });
  });

  test('requires project_setup:read on the caller project', async () => {
    const { call, events } = makeTool();
    await expect(
      call({ url: '#a' }, { permissions: { [folder]: [] } }),
    ).rejects.toThrow('project_setup:read');
    expect(events).toHaveLength(0);
  });

  test('resolveShowInAppUrl bounds and origin rules', () => {
    expect(
      resolveShowInAppUrl(
        'https://app.example.test/',
        'https://app.example.test:443/a',
      ),
    ).toBe('https://app.example.test/a');
    expect(
      resolveShowInAppUrl(
        'https://app.example.test/',
        'https://app.example.test@other.test/',
      ),
    ).toBeUndefined();
    expect(
      resolveShowInAppUrl(
        'https://app.example.test/',
        'https://app.example.test./x',
      ),
    ).toBeUndefined();
    expect(
      resolveShowInAppUrl(
        'https://app.example.test/',
        'x'.repeat(SHOW_IN_APP_MAX_URL_CHARS),
      ),
    ).toBe('https://app.example.test/' + 'x'.repeat(SHOW_IN_APP_MAX_URL_CHARS));
    expect(resolveShowInAppUrl('not a url', '#a')).toBeUndefined();
    expect(
      resolveShowInAppUrl('https://app.example.test/', 42),
    ).toBeUndefined();
  });

  test('the event reaches only the triggering user socket, not another project member', async () => {
    const { call, events } = makeTool();
    await call({ url: '#a' });
    const event = events[0];

    const accessFor = async (userId: string): Promise<UserAccess> => ({
      disabled: false,
      isAdmin: false,
      explicitProjects: new Set([folder]),
      implicitProjectConvIds: new Map(),
      expires: Date.now() + 30_000,
    });
    const triggerer = {
      readyState: WebSocket.OPEN,
      __userId: 'user-9',
      sent: [] as string[],
      send(data: string) {
        this.sent.push(data);
      },
    };
    const other = {
      readyState: WebSocket.OPEN,
      __userId: 'user-2',
      sent: [] as string[],
      send(data: string) {
        this.sent.push(data);
      },
    };
    await queueClientEvent(triggerer as never, event, accessFor);
    await queueClientEvent(other as never, event, accessFor);
    expect(triggerer.sent).toEqual([JSON.stringify(event)]);
    expect(other.sent).toEqual([]);
  });
});
