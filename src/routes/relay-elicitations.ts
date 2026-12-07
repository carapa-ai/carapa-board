import { Router } from 'express';
import { authorizeRelay } from './boxes.js';
import { isRecord } from '../lib/type-guards.js';
import { registeredGroups } from '../state-manager.js';
import { resolveEffectiveSandbox } from '../sandbox/effective-settings.js';
import { getConnectedMcpServices } from '../lib/mcp-app-view.js';
import {
  getProjectMembersDetailed,
  getProjectOwnerUserId,
} from '../modules/knowledge/db-kb.js';
import { createNotificationPayload, getMcpElicitation } from '../db.js';
import { validateFormSchemaShape } from '../modules/push/payload-store.js';
import {
  finishMcpElicitation,
  scheduleMcpElicitationExpiry,
  waitMcpElicitation,
} from '../modules/push/mcp-elicitations.js';
import { pushToUsersIfAllowed } from '../modules/tools/push-tools.js';
import { broadcast } from '../ws-events.js';
import { logger } from '../logger.js';

const router = Router();
router.use((req, res, next) => {
  if (!authorizeRelay(req, res)) return;
  return next();
});
router.post('/', async (req, res) => {
  const { instance, service, tool, message, requestedSchema, ttlMs } =
    req.body || {};
  if (
    typeof instance !== 'string' ||
    !instance ||
    typeof service !== 'string' ||
    !service ||
    typeof tool !== 'string' ||
    !tool ||
    typeof message !== 'string' ||
    message.length > 2000 ||
    !Number.isInteger(ttlMs) ||
    ttlMs < 10000 ||
    ttlMs > 900000
  )
    return res.status(400).json({ error: 'invalid_request' });
  const owner = Object.values(registeredGroups).flatMap((group) => {
    try {
      const effective = resolveEffectiveSandbox(group);
      return effective.instance === instance ? [effective.owner] : [];
    } catch {
      return [];
    }
  })[0];
  if (!owner) return res.status(404).json({ error: 'unknown_instance' });
  if (!(await getConnectedMcpServices(instance))?.has(service))
    return res.status(404).json({ error: 'unknown_service' });
  const userId =
    (await getProjectOwnerUserId(owner.folder)) ?? owner.user_id ?? null;
  if (
    !userId ||
    !(await getProjectMembersDetailed(owner.folder)).some(
      (member) => member.user_id === userId,
    )
  )
    return res.status(409).json({ error: 'no_recipient' });
  try {
    const schema = JSON.stringify(requestedSchema);
    if (!schema || schema.length > 64 * 1024) throw new Error('unsupported');
    // The form renderer cannot represent combinators, even where AJV accepts them.
    const containsCombinator = (value: unknown): boolean =>
      Array.isArray(value)
        ? value.some(containsCombinator)
        : isRecord(value) &&
          Object.entries(value).some(
            ([key, child]) =>
              ['oneOf', 'anyOf', 'allOf', 'not'].includes(key) ||
              containsCombinator(child),
          );
    if (containsCombinator(requestedSchema)) throw new Error('unsupported');
    validateFormSchemaShape(schema);
  } catch {
    return res.status(422).json({ error: 'unsupported_schema' });
  }
  const { id } = await createNotificationPayload({
    user_id: userId,
    kind: 'mcp_elicitation',
    summary: 'Confirmation requested',
    content: JSON.stringify({
      instance,
      service,
      tool,
      message,
      requestedSchema,
    }),
    ttl_ms: ttlMs,
  });
  const row = await getMcpElicitation(id);
  if (!row) throw new Error('confirmation was not stored');
  logger.info(
    { id, instance, service, tool, status: 'pending' },
    '[mcp-elicitation] created',
  );
  scheduleMcpElicitationExpiry(id, row.expires_at);
  broadcast({ type: 'notification_created', payload: { user_id: userId } });
  void pushToUsersIfAllowed(owner.folder, userId, id).catch(() => {});
  return res.status(201).json({ id, expiresAt: row.expires_at });
});
router.get('/:id', async (req, res) => {
  const raw = req.query.waitMs;
  if (
    raw !== undefined &&
    (typeof raw !== 'string' || !/^\d+$/.test(raw) || Number(raw) > 25000)
  )
    return res.status(400).json({ error: 'invalid_request' });
  const row = await waitMcpElicitation(req.params.id, Number(raw ?? 0));
  if (!row) return res.sendStatus(404);
  const answer = row.form_response as {
    status: string;
    content?: Record<string, unknown>;
  } | null;
  const status =
    answer?.status ??
    (Date.parse(row.expires_at) <= Date.now() ? 'expired' : 'pending');
  return res.json(
    status === 'accepted' ? { status, content: answer?.content } : { status },
  );
});
router.delete('/:id', async (req, res) => {
  const row = await getMcpElicitation(req.params.id);
  if (row)
    await finishMcpElicitation(row.id, row.user_id, {
      status: 'cancelled',
      source: 'relay',
    });
  return res.sendStatus(204);
});
export default router;
