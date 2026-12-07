import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import express from 'express';
import { eq } from 'drizzle-orm';
import {
  createUser,
  createNotificationPayload,
  initDatabase,
  purgeExpiredNotificationPayloads,
} from '../db.js';
import { drizzleDbRef } from '../db/drizzle-client.js';
import {
  activeRuns,
  conversations,
  notificationPayloads,
  projects,
  tasks,
} from '../db/schema.js';
import { CARAPA_BOX_API_TOKEN, CARAPA_BOX_URL } from '../config.js';
import {
  resetMcpAppViewCaches,
  setMcpAppViewDeps,
} from '../lib/mcp-app-view.js';
import { resolveEffectiveSandbox } from '../sandbox/effective-settings.js';
import { registeredGroups } from '../state-manager.js';
import { logger } from '../logger.js';
import {
  recoverMcpElicitationExpiries,
  scheduleMcpElicitationExpiry,
} from '../modules/push/mcp-elicitations.js';
import router from './relay-elicitations.js';
import {
  handleAckPayloadSession,
  handlePayloadByIdSession,
  handleAckUnreadNotifications,
} from './push.js';

const secret = '0123456789abcdef0123456789abcdef';
const previousSecret = process.env.CARAPA_RELAY_HUB_SECRET;
let base = '';
let server: ReturnType<ReturnType<typeof express>['listen']>;
let userId = '';
let instance = '';
let orphanInstance = '';
const schema = {
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value'],
};
const request = (path: string, options: RequestInit = {}) =>
  fetch(base + path, options);
const relay = (path: string, method = 'GET', body?: unknown, token = secret) =>
  request('/relay' + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const create = (changes: object = {}) =>
  relay('/', 'POST', {
    instance,
    service: 'invoices',
    tool: 'send',
    message: 'Proceed?',
    requestedSchema: schema,
    ttlMs: 10000,
    ...changes,
  });
const ack = (id: string, body?: object, identity = 'user') =>
  request('/payload/' + id + '/ack', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-identity': identity },
    body: JSON.stringify(body ?? {}),
  });

beforeAll(async () => {
  process.env.CARAPA_RELAY_HUB_SECRET = secret;
  await initDatabase(':memory:');
  userId = (await createUser('elicitation-owner', 'password')).id;
  for (const [folder, owner] of [
    ['elicitation-project', userId],
    ['elicitation-orphan', null],
  ] as const) {
    const group = {
      name: folder,
      folder,
      trigger: '@Capa',
      added_at: new Date().toISOString(),
      settings: {},
    } as any;
    registeredGroups[folder] = group;
    await drizzleDbRef.current.insert(projects).values({
      id: folder,
      jid: folder + '@test',
      name: folder,
      folder,
      trigger: '@Capa',
      added_at: group.added_at,
      user_id: owner,
    });
  }
  instance = resolveEffectiveSandbox(
    registeredGroups['elicitation-project'],
  ).instance;
  orphanInstance = resolveEffectiveSandbox(
    registeredGroups['elicitation-orphan'],
  ).instance;
  setMcpAppViewDeps({
    token: 'test',
    url: 'http://box.test',
    request: (async () =>
      Response.json({
        services: [
          {
            service: 'invoices',
            projects: [instance, orphanInstance].map((project) => ({
              project,
              state: 'connected',
            })),
          },
        ],
      })) as unknown as typeof fetch,
  });
  resetMcpAppViewCaches();
  const app = express();
  app.use(express.json());
  app.use('/relay', router);
  app.use((req: any, _res, next) => {
    if (req.header('x-identity') === 'agent') req.authCredentialKind = 'agent';
    else {
      req.authCredentialKind = 'user';
      req.authUser = { id: userId };
    }
    next();
  });
  app.get('/payload/:id', handlePayloadByIdSession);
  app.post('/payload/:id/ack', handleAckPayloadSession);
  app.post('/unread/ack', handleAckUnreadNotifications);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete registeredGroups['elicitation-project'];
  delete registeredGroups['elicitation-orphan'];
  setMcpAppViewDeps({
    token: CARAPA_BOX_API_TOKEN,
    url: CARAPA_BOX_URL,
    request: fetch,
  });
  resetMcpAppViewCaches();
  if (previousSecret === undefined) delete process.env.CARAPA_RELAY_HUB_SECRET;
  else process.env.CARAPA_RELAY_HUB_SECRET = previousSecret;
});

test('relay authentication and creation errors', async () => {
  expect((await relay('/', 'POST', {}, 'wrong')).status).toBe(401);
  delete process.env.CARAPA_RELAY_HUB_SECRET;
  expect((await relay('/')).status).toBe(503);
  process.env.CARAPA_RELAY_HUB_SECRET = secret;
  expect((await create({ ttlMs: 1 })).status).toBe(400);
  for (const [changes, status, error] of [
    [{ instance: 'missing' }, 404, 'unknown_instance'],
    [{ service: 'missing' }, 404, 'unknown_service'],
    [{ instance: orphanInstance }, 409, 'no_recipient'],
    [
      {
        requestedSchema: {
          type: 'object',
          properties: { x: { type: 'array' } },
        },
      },
      422,
      'unsupported_schema',
    ],
  ] as const) {
    const result = await create(changes);
    expect(result.status).toBe(status);
    expect(((await result.json()) as { error: string }).error).toBe(error);
  }
  for (const requestedSchema of [
    null,
    {
      type: 'object',
      properties: { x: { type: 'string', format: 'date-time' } },
    },
    {
      type: 'object',
      properties: { x: { type: 'string', oneOf: [{ const: 'x' }] } },
    },
  ]) {
    const result = await create({ requestedSchema });
    expect(result.status).toBe(422);
    expect(((await result.json()) as { error: string }).error).toBe(
      'unsupported_schema',
    );
  }
  expect((await relay('/missing')).status).toBe(404);
});

test('answers, cancellation, expiry and long polling are persisted', async () => {
  const before = await Promise.all([
    drizzleDbRef.current.select().from(conversations),
    drizzleDbRef.current.select().from(tasks),
    drizzleDbRef.current.select().from(activeRuns),
  ]);
  const response = await create();
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect(await (await relay('/' + id)).json()).toEqual({ status: 'pending' });
  expect(
    (await request('/payload/' + id, { headers: { 'x-identity': 'agent' } }))
      .status,
  ).toBe(403);
  expect(
    (await ack(id, { form_response: { value: 'yes' } }, 'agent')).status,
  ).toBe(403);
  await request('/unread/ack', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(await (await relay('/' + id)).json()).toEqual({ status: 'pending' });
  const waiting = relay('/' + id + '?waitMs=10000');
  expect((await ack(id, { form_response: { value: 'yes' } })).status).toBe(200);
  expect(await (await waiting).json()).toEqual({
    status: 'accepted',
    content: { value: 'yes' },
  });
  const [stored] = await drizzleDbRef.current
    .select()
    .from(notificationPayloads)
    .where(eq(notificationPayloads.id, id));
  expect(stored.respond_to_kind).toBeNull();
  expect(
    await Promise.all([
      drizzleDbRef.current.select().from(conversations),
      drizzleDbRef.current.select().from(tasks),
      drizzleDbRef.current.select().from(activeRuns),
    ]),
  ).toEqual(before);
  expect((await ack(id)).status).toBe(409);
  for (const [body, status] of [
    [{ action: 'declined' }, 'declined'],
    [{}, 'cancelled'],
  ] as const) {
    const { id: next } = (await (await create()).json()) as { id: string };
    expect((await ack(next, body)).status).toBe(200);
    expect(await (await relay('/' + next)).json()).toEqual({ status });
  }
  const { id: cancelled } = (await (await create()).json()) as { id: string };
  expect((await relay('/' + cancelled, 'DELETE')).status).toBe(204);
  expect((await relay('/' + cancelled, 'DELETE')).status).toBe(204);
  expect(await (await relay('/' + cancelled)).json()).toEqual({
    status: 'cancelled',
  });
  expect((await ack(cancelled)).status).toBe(410);
  const { id: expired } = (await (await create()).json()) as { id: string };
  await drizzleDbRef.current
    .update(notificationPayloads)
    .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .where(eq(notificationPayloads.id, expired));
  expect(await (await relay('/' + expired)).json()).toEqual({
    status: 'expired',
  });
  expect((await ack(expired)).status).toBe(410);
  await drizzleDbRef.current
    .update(notificationPayloads)
    .set({ expires_at: new Date(Date.now() - 2 * 86400000).toISOString() })
    .where(eq(notificationPayloads.id, expired));
  await purgeExpiredNotificationPayloads();
  expect(await (await relay('/' + expired)).json()).toEqual({
    status: 'expired',
  });
});

test('expiry is logged without polling and recovered after restart', async () => {
  const log = spyOn(logger, 'info');
  let resolveLogs!: () => void;
  const logged = new Promise<void>((resolve) => {
    resolveLogs = resolve;
  });
  const services = new Set<string>();
  log.mockImplementation(((fields: { service?: string }, message?: string) => {
    if (
      message === '[mcp-elicitation] expired' &&
      (fields.service === 'scheduled' || fields.service === 'recovered')
    ) {
      services.add(fields.service);
      if (services.size === 2) resolveLogs();
    }
  }) as typeof logger.info);
  try {
    const ids: string[] = [];
    for (const service of ['scheduled', 'recovered']) {
      const { id } = await createNotificationPayload({
        user_id: userId,
        kind: 'mcp_elicitation',
        summary: 'Confirmation requested',
        content: JSON.stringify({ instance, service, tool: 'send' }),
        ttl_ms: 100,
      });
      ids.push(id);
      if (service === 'scheduled') {
        const [row] = await drizzleDbRef.current
          .select()
          .from(notificationPayloads)
          .where(eq(notificationPayloads.id, id));
        scheduleMcpElicitationExpiry(id, row.expires_at);
      }
    }
    await recoverMcpElicitationExpiries();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        logged,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('expiry logs not emitted')),
            5000,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    for (const [index, id] of ids.entries()) {
      expect((await ack(id)).status).toBe(410);
      expect((await relay('/' + id, 'DELETE')).status).toBe(204);
      expect(await (await relay('/' + id)).json()).toEqual({
        status: 'expired',
      });
      const entries = log.mock.calls.filter(
        ([fields, message]) =>
          message === '[mcp-elicitation] expired' &&
          (fields as { id?: string }).id === id,
      );
      expect(entries).toHaveLength(1);
      expect(entries[0][0]).toEqual({
        id,
        instance,
        service: index === 0 ? 'scheduled' : 'recovered',
        tool: 'send',
        status: 'expired',
      });
    }
  } finally {
    log.mockRestore();
  }
});
