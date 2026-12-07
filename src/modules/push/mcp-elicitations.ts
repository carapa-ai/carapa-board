import { EventEmitter } from 'node:events';
import {
  answerMcpElicitation,
  expireMcpElicitation,
  getMcpElicitation,
  getPendingMcpElicitations,
} from '../../db.js';
import { logger } from '../../logger.js';
import { broadcast } from '../../ws-events.js';
import { cancelPending } from './pending-responses.js';
import { dispatchDismissPing } from '../../routes/push.js';

const changes = new EventEmitter();
changes.setMaxListeners(0);
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleMcpElicitationExpiry(id: string, expiresAt: string) {
  if (expiryTimers.has(id)) return;
  const timer = setTimeout(
    () => {
      expiryTimers.delete(id);
      void expireMcpElicitation(id)
        .then((row) => {
          if (!row) return;
          changes.emit(id);
        })
        .catch((err: unknown) =>
          logger.warn({ err, id }, '[mcp-elicitation] expiry failed'),
        );
    },
    Math.max(0, Date.parse(expiresAt) - Date.now()),
  );
  timer.unref?.();
  expiryTimers.set(id, timer);
}

export async function recoverMcpElicitationExpiries() {
  for (const row of await getPendingMcpElicitations()) {
    scheduleMcpElicitationExpiry(row.id, row.expires_at);
  }
}

export async function finishMcpElicitation(
  id: string,
  userId: string,
  answer: {
    status: 'accepted' | 'declined' | 'cancelled';
    content?: Record<string, unknown>;
    source?: 'relay';
  },
) {
  const result = await answerMcpElicitation(id, userId, answer);
  if (result === 'stored') {
    const timer = expiryTimers.get(id);
    if (timer) clearTimeout(timer);
    expiryTimers.delete(id);
    const row = await getMcpElicitation(id);
    if (row) {
      const { instance, service, tool } = JSON.parse(row.content);
      logger.info(
        { id, instance, service, tool, status: answer.status },
        '[mcp-elicitation] outcome',
      );
    }
    changes.emit(id);
    cancelPending(id, 'cancelled');
    broadcast({
      type: 'notification_acked',
      payload: { user_id: userId, payload_id: id },
    });
    void dispatchDismissPing(userId, id);
  }
  return result;
}

export async function waitMcpElicitation(id: string, waitMs: number) {
  // Subscribe before reading, so an answer cannot be missed between the read and wait.
  let wake: (() => void) | undefined;
  const notified = new Promise<void>((resolve) => {
    wake = resolve;
    changes.once(id, resolve);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const row = await getMcpElicitation(id);
    if (
      !row ||
      row.form_response ||
      Date.parse(row.expires_at) <= Date.now() ||
      waitMs <= 0
    )
      return row;
    await Promise.race([
      notified,
      new Promise<void>((resolve) => {
        timer = setTimeout(
          resolve,
          Math.min(
            waitMs,
            Math.max(0, Date.parse(row.expires_at) - Date.now()),
          ),
        );
      }),
    ]);
    return await getMcpElicitation(id);
  } finally {
    if (timer) clearTimeout(timer);
    if (wake) changes.off(id, wake);
  }
}
