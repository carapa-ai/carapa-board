import { afterAll, beforeAll, expect, test } from 'bun:test';
import express from 'express';
import { createMcpConnectionsRouter } from './mcp-connections.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const calls: Array<{
  url: string;
  method: string;
  authorization: string | null;
  ifNoneMatch?: string | null;
  body: unknown;
}> = [];
let upstreamStatus = 200;
let upstreamFails = false;
let auth: Record<string, unknown> = {};

const upstream = (async (url: any, init: any) => {
  calls.push({
    url: String(url),
    method: init.method,
    authorization: new Headers(init.headers).get('authorization'),
    ifNoneMatch: new Headers(init.headers).get('if-none-match') ?? undefined,
    body: init.body ? JSON.parse(init.body) : undefined,
  });
  if (upstreamFails) throw new Error('connect ECONNREFUSED secret-host');
  if (upstreamStatus !== 200)
    return new Response('upstream detail with secret', {
      status: upstreamStatus,
    });
  return Response.json({ services: [], logins: [] });
}) as typeof fetch;

const adminAuth = {
  authUser: { id: 'admin', role: 'admin' },
  authDeviceId: 'device',
  authCredentialKind: 'user',
};
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    Object.assign(req, auth);
    next();
  });
  app.use(
    '/api',
    createMcpConnectionsRouter(upstream, {
      url: 'http://box.test',
      token: 'box-token',
    }),
  );
  app.use(
    '/missing',
    createMcpConnectionsRouter(upstream, { url: 'http://box.test', token: '' }),
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function send(
  method: string,
  path: string,
  body?: unknown,
  prefix = '/api/admin/mcp-connections',
  extraHeaders: Record<string, string> = {},
) {
  return fetch(base + prefix + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-carapa-device-id': 'device',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('rejects non-admin and agent-token callers without an upstream call', async () => {
  calls.length = 0;
  for (const identity of [
    {},
    { ...adminAuth, authUser: { id: 'user', role: 'user' } },
    { ...adminAuth, authCredentialKind: 'agent' },
  ]) {
    auth = identity;
    expect([401, 403]).toContain((await send('GET', '')).status);
  }
  expect(calls).toHaveLength(0);
});

test('forwards only whitelisted operations and fields using the Box token', async () => {
  auth = adminAuth;
  upstreamStatus = 200;
  upstreamFails = false;
  calls.length = 0;
  const list = await send('GET', '');
  expect(list.status).toBe(200);
  expect(list.headers.get('cache-control')).toBe('no-store');
  expect(await list.json()).toEqual({ services: [], logins: [] });

  await send('POST', '/login', {
    service: 'cloudinary',
    project: 'carapa',
    extra: 'x',
    token: 'leak',
  });
  await send('POST', `/login/${ID}/complete`, {
    value: 'http://127.0.0.1:33418/callback?code=a&state=b',
    service: 'cloudinary',
  });
  await send('DELETE', `/login/${ID}`, { service: 'cloudinary' });
  await send('POST', '/revoke', {
    service: 'cloudinary',
    project: 'carapa',
    extra: 'x',
  });
  expect(calls).toEqual([
    {
      url: 'http://box.test/api/admin/mcp-connections',
      method: 'GET',
      authorization: 'Bearer box-token',
      body: undefined,
    },
    {
      url: 'http://box.test/api/admin/mcp-connections/login',
      method: 'POST',
      authorization: 'Bearer box-token',
      body: { service: 'cloudinary', project: 'carapa' },
    },
    {
      url: `http://box.test/api/admin/mcp-connections/login/${ID}/complete`,
      method: 'POST',
      authorization: 'Bearer box-token',
      body: { value: 'http://127.0.0.1:33418/callback?code=a&state=b' },
    },
    {
      url: `http://box.test/api/admin/mcp-connections/login/${ID}`,
      method: 'DELETE',
      authorization: 'Bearer box-token',
      body: undefined,
    },
    {
      url: 'http://box.test/api/admin/mcp-connections/revoke',
      method: 'POST',
      authorization: 'Bearer box-token',
      body: { service: 'cloudinary', project: 'carapa' },
    },
  ]);
});

test('unknown suffixes, invalid fields and non-UUID ids are rejected before Box is called', async () => {
  auth = adminAuth;
  calls.length = 0;
  expect((await send('GET', '/usage')).status).toBe(404);
  expect((await send('POST', '/other', {})).status).toBe(404);
  expect((await send('DELETE', '/revoke')).status).toBe(404);
  expect((await send('DELETE', '/login/not-a-uuid')).status).toBe(404);
  expect(
    (await send('POST', '/login/../revoke/complete', { value: 'x' })).status,
  ).toBe(404);
  expect(
    (await send('POST', '/login/not-a-uuid/complete', { value: 'x' })).status,
  ).toBe(404);
  for (const [path, body] of [
    ['/login', { service: 'bad service', project: 'carapa' }],
    ['/login', { service: 'cloudinary', project: ['carapa'] }],
    ['/login', { service: 'cloudinary' }],
    ['/revoke', { service: 'a'.repeat(129), project: 'carapa' }],
    ['/revoke', { service: 'cloudinary', project: '../x' }],
  ] as const)
    expect((await send('POST', path, body)).status).toBe(400);
  expect(
    (await send('POST', `/login/${ID}/complete`, { value: 42 })).status,
  ).toBe(400);
  expect(
    (await send('POST', `/login/${ID}/complete`, { value: 'x'.repeat(16385) }))
      .status,
  ).toBe(413);
  expect(calls).toHaveLength(0);
});

test('missing token is 503 and upstream failures map to generic errors', async () => {
  auth = adminAuth;
  calls.length = 0;
  expect(
    (await send('GET', '', undefined, '/missing/admin/mcp-connections')).status,
  ).toBe(503);
  expect(calls).toHaveLength(0);

  upstreamStatus = 409;
  const rejected = await send('POST', '/revoke', {
    service: 'cloudinary',
    project: 'carapa',
  });
  expect(rejected.status).toBe(409);
  expect(JSON.stringify(await rejected.json())).not.toContain('secret');

  upstreamStatus = 200;
  upstreamFails = true;
  const unreachable = await send('GET', '');
  expect(unreachable.status).toBe(502);
  expect(JSON.stringify(await unreachable.json())).not.toContain('secret');
});

test('PUT and DELETE /services/:name whitelist fields, reject unknown keys and pass 409 through', async () => {
  auth = adminAuth;
  upstreamStatus = 200;
  upstreamFails = false;
  calls.length = 0;

  // Unknown key → 400 without calling Box
  expect(
    (
      await send('PUT', '/services/linear', {
        url: 'https://mcp.linear.app/mcp',
        projects: ['carapa'],
        extra: 'nope',
      })
    ).status,
  ).toBe(400);
  // Invalid fields / bad service name → 400 without calling Box
  for (const [path, body] of [
    ['/services/bad%20name', { url: 'https://a.test', projects: ['carapa'] }],
    ['/services/linear', { url: 'https://a.test', projects: [] }],
    ['/services/linear', { url: '', projects: ['carapa'] }],
    ['/services/linear', { url: 'x'.repeat(2049), projects: ['carapa'] }],
    [
      '/services/linear',
      { url: 'https://a.test', projects: ['carapa'], scopes: ['has space'] },
    ],
    [
      '/services/linear',
      {
        url: 'https://a.test',
        projects: ['carapa'],
        clientId: 'c'.repeat(513),
      },
    ],
    [
      '/services/brain',
      { url: 'https://a.test', projects: ['x'], login: 'basic' },
    ],
    [
      '/services/brain',
      { url: 'https://a.test', projects: ['x'], login: 'token', clientId: 'c' },
    ],
    [
      '/services/brain',
      { url: 'https://a.test', projects: ['x'], login: 'token', scopes: [] },
    ],
    [
      '/services/brain',
      { url: 'https://a.test', projects: ['x'], login: 'token', authHosts: [] },
    ],
  ] as const) {
    expect((await send('PUT', path, body)).status).toBe(400);
  }
  expect((await send('DELETE', '/services/bad%20name')).status).toBe(400);
  expect(calls).toHaveLength(0);

  // Valid PUT → forwards only whitelisted fields
  const validBody = {
    url: 'https://mcp.linear.app/mcp',
    projects: ['carapa', 'other'],
    authHosts: ['auth.linear.app'],
    clientId: 'client-123',
    scopes: ['read', 'write'],
  };
  const saved = await send('PUT', '/services/linear', validBody);
  expect(saved.status).toBe(200);
  expect(calls).toEqual([
    {
      url: 'http://box.test/api/admin/mcp-connections/services/linear',
      method: 'PUT',
      authorization: 'Bearer box-token',
      body: validBody,
    },
  ]);

  // login is forwarded
  calls.length = 0;
  const tokenBody = {
    url: 'https://brain.test/mcp',
    projects: ['carapa'],
    login: 'token',
  };
  expect((await send('PUT', '/services/brain', tokenBody)).status).toBe(200);
  expect(calls.map((c) => c.body)).toEqual([tokenBody]);

  // DELETE 409 passes through without leaking upstream detail
  calls.length = 0;
  upstreamStatus = 409;
  const conflict = await send('DELETE', '/services/operator_svc');
  expect(conflict.status).toBe(409);
  expect(JSON.stringify(await conflict.json())).not.toContain('secret');
  expect(calls).toEqual([
    {
      url: 'http://box.test/api/admin/mcp-connections/services/operator_svc',
      method: 'DELETE',
      authorization: 'Bearer box-token',
      body: undefined,
    },
  ]);

  // Non-admin rejected on PUT and DELETE without calling Box
  calls.length = 0;
  upstreamStatus = 200;
  auth = { ...adminAuth, authUser: { id: 'user', role: 'user' } };
  expect((await send('PUT', '/services/linear', validBody)).status).toBe(403);
  expect((await send('DELETE', '/services/linear')).status).toBe(403);
  expect(calls).toHaveLength(0);
});

test('PUT /services/:name forwards only If-None-Match: * and maps an upstream 412 to a fixed text', async () => {
  auth = adminAuth;
  upstreamStatus = 200;
  upstreamFails = false;
  const body = { url: 'https://mcp.linear.app/mcp', projects: ['carapa'] };
  const prefix = '/api/admin/mcp-connections';

  calls.length = 0;
  expect(
    (
      await send('PUT', '/services/linear', body, prefix, {
        'If-None-Match': '*',
      })
    ).status,
  ).toBe(200);
  await send('PUT', '/services/linear', body, prefix, {
    'If-None-Match': '"etag"',
  });
  await send('PUT', '/services/linear', body);
  await send('DELETE', '/services/linear', undefined, prefix, {
    'If-None-Match': '*',
  });
  await send('GET', '', undefined, prefix, { 'If-None-Match': '*' });
  expect(calls.map((c) => c.ifNoneMatch)).toEqual([
    '*',
    undefined,
    undefined,
    undefined,
    undefined,
  ]);

  upstreamStatus = 412;
  const exists = await send('PUT', '/services/linear', body, prefix, {
    'If-None-Match': '*',
  });
  expect(exists.status).toBe(412);
  const text = JSON.stringify(await exists.json());
  expect(text).toContain('already exists');
  expect(text).not.toContain('secret');
  upstreamStatus = 200;
});
