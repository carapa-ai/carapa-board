import { Router } from 'express';
import { CARAPA_BOX_URL, CARAPA_BOX_API_TOKEN } from '../config.js';
import { configuredPublicOrigins } from '../lib/oauth/origins.js';
import { isRecord } from '../lib/type-guards.js';
import { providerAccountAdmin } from './provider-accounts.js';

const BASE = '/admin/mcp-connections';
const NAME = /^[\w-]{1,128}$/;
const LOGIN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VALUE_LENGTH = 16 * 1024;
const SERVICE_KEYS = new Set([
  'url',
  'projects',
  'authHosts',
  'clientId',
  'scopes',
  'mediateElicitation',
  'login',
]);
const MAX_URL_LENGTH = 2048;
const MAX_PROJECTS = 200;
const MAX_AUTH_HOSTS = 20;
const MAX_CLIENT_ID_LENGTH = 512;
const MAX_SCOPES = 50;
const MAX_ITEM_LENGTH = 512;

const isName = (value: unknown): value is string =>
  typeof value === 'string' && NAME.test(value);

function parseServiceBody(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) return null;
  for (const key of Object.keys(body)) {
    if (!SERVICE_KEYS.has(key)) return null;
  }
  const {
    url,
    projects,
    authHosts,
    clientId,
    scopes,
    mediateElicitation,
    login,
  } = body;
  if (
    typeof url !== 'string' ||
    url.length === 0 ||
    url.length > MAX_URL_LENGTH
  )
    return null;
  if (
    !Array.isArray(projects) ||
    projects.length === 0 ||
    projects.length > MAX_PROJECTS ||
    !projects.every(isName)
  )
    return null;
  const out: Record<string, unknown> = { url, projects };
  if (mediateElicitation !== undefined) {
    if (typeof mediateElicitation !== 'boolean') return null;
    out.mediateElicitation = mediateElicitation;
  }
  if (login !== undefined) {
    if (login !== 'oauth' && login !== 'token') return null;
    if (
      login === 'token' &&
      (authHosts !== undefined ||
        clientId !== undefined ||
        scopes !== undefined)
    )
      return null;
    out.login = login;
  }
  if (authHosts !== undefined) {
    if (
      !Array.isArray(authHosts) ||
      authHosts.length > MAX_AUTH_HOSTS ||
      !authHosts.every(
        (h) =>
          typeof h === 'string' && h.length > 0 && h.length <= MAX_ITEM_LENGTH,
      )
    )
      return null;
    out.authHosts = authHosts;
  }
  if (clientId !== undefined) {
    if (typeof clientId !== 'string' || clientId.length > MAX_CLIENT_ID_LENGTH)
      return null;
    out.clientId = clientId;
  }
  if (scopes !== undefined) {
    if (
      !Array.isArray(scopes) ||
      scopes.length > MAX_SCOPES ||
      !scopes.every(
        (s) =>
          typeof s === 'string' &&
          s.length > 0 &&
          s.length <= MAX_ITEM_LENGTH &&
          !/\s/.test(s),
      )
    )
      return null;
    out.scopes = scopes;
  }
  return out;
}

/**
 * Field-whitelisting proxy to the CarapaBox api-relay's MCP OAuth connections
 * admin API. Admin + signed human device only; never a generic Box proxy.
 */
export function createMcpConnectionsRouter(
  request: typeof fetch = fetch,
  configuration = { url: CARAPA_BOX_URL, token: CARAPA_BOX_API_TOKEN },
) {
  const router = Router();
  router.use(BASE, providerAccountAdmin);
  const proxy = async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!configuration.token)
      return res.status(503).json({
        error: 'CarapaBox connection token is not configured',
      });
    const suffix: string = req.path.slice(BASE.length);
    const complete = /^\/login\/([^/]+)\/complete$/.exec(suffix);
    const loginId = complete?.[1] ?? /^\/login\/([^/]+)$/.exec(suffix)?.[1];
    const serviceName = /^\/services\/([^/]+)$/.exec(suffix)?.[1];
    const body = req.body;
    let forwarded: Record<string, unknown> | undefined;
    let createOnly = false;
    if (suffix === '' || suffix === '/') {
      if (req.method !== 'GET') return res.sendStatus(404);
    } else if (suffix === '/login' || suffix === '/revoke') {
      if (req.method !== 'POST') return res.sendStatus(404);
      if (!isName(body?.service) || !isName(body?.project))
        return res.status(400).json({ error: 'Invalid service or project' });
      forwarded = { service: body.service, project: body.project };
      // Only a configured public origin may become the provider's return
      // address; anything else silently falls back to the paste flow.
      if (
        suffix === '/login' &&
        typeof body.returnOrigin === 'string' &&
        configuredPublicOrigins().includes(body.returnOrigin)
      )
        forwarded.returnOrigin = body.returnOrigin;
    } else if (loginId !== undefined) {
      if (!LOGIN_ID.test(loginId)) return res.sendStatus(404);
      if (complete) {
        if (req.method !== 'POST') return res.sendStatus(404);
        if (typeof body?.value !== 'string' || !body.value)
          return res.status(400).json({ error: 'Invalid value' });
        if (body.value.length > MAX_VALUE_LENGTH) return res.sendStatus(413);
        forwarded = { value: body.value };
      } else if (req.method !== 'DELETE') return res.sendStatus(404);
    } else if (serviceName !== undefined) {
      if (req.method !== 'PUT' && req.method !== 'DELETE')
        return res.sendStatus(404);
      if (!isName(serviceName))
        return res.status(400).json({ error: 'Invalid service name' });
      if (req.method === 'PUT') {
        const parsed = parseServiceBody(body);
        if (!parsed)
          return res
            .status(400)
            .json({ error: 'Invalid MCP service configuration' });
        forwarded = parsed;
        createOnly = req.get('If-None-Match') === '*';
      }
    } else return res.sendStatus(404);
    try {
      const upstream = await request(
        new URL(
          '/api/admin/mcp-connections' + (suffix === '/' ? '' : suffix),
          configuration.url,
        ),
        {
          method: req.method,
          headers: {
            Authorization: `Bearer ${configuration.token}`,
            'Content-Type': 'application/json',
            ...(createOnly ? { 'If-None-Match': '*' } : {}),
          },
          body: forwarded ? JSON.stringify(forwarded) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!upstream.ok)
        return res.status(upstream.status).json({
          error:
            serviceName !== undefined
              ? upstream.status === 409
                ? 'MCP service conflict: this name may be configured on the host, used by a project integration, or the service limit was reached.'
                : upstream.status === 412 && createOnly
                  ? 'An MCP service with this name already exists.'
                  : 'MCP service operation failed. Check the service configuration and Box relay.'
              : 'MCP connection operation failed. Check the Box relay configuration or cancel and retry the login.',
        });
      const text = await upstream.text();
      return res.json(text ? JSON.parse(text) : { ok: true });
    } catch {
      return res
        .status(502)
        .json({ error: 'CarapaBox MCP connections are unavailable' });
    }
  };
  router.get(BASE, proxy);
  router.post(BASE + '/login', proxy);
  router.post(BASE + '/revoke', proxy);
  router.post(BASE + '/login/:id/complete', proxy);
  router.delete(BASE + '/login/:id', proxy);
  router.put(BASE + '/services/:name', proxy);
  router.delete(BASE + '/services/:name', proxy);
  return router;
}

export default createMcpConnectionsRouter();
