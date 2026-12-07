import { logger } from '../../logger.js';
import { getPayloadById } from '../../db.js';
import { sendWebPush } from './web-push-sender.js';
import type { SendPingLogContext, SendPingResult } from './fcm-sender.js';

const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 300;
const FIXED_BODY = 'Open CarapaBoard to respond.';

export interface WebPushMessage {
  v: 1;
  ref: string;
  title: string;
  body: string;
  url: string;
}

interface WebPushPayloadFields {
  kind: string;
  summary: string;
  content: string;
  action_url?: string | null;
}

/** Cuts at a code point boundary so an emoji is never split in half. */
function cutCodePoints(
  text: string,
  max: number,
): { text: string; cut: boolean } {
  const points = Array.from(text);
  return points.length > max
    ? { text: points.slice(0, max).join(''), cut: true }
    : { text, cut: false };
}

export function buildWebPushMessage(
  ref: string,
  payload: WebPushPayloadFields,
): WebPushMessage {
  const content = cutCodePoints(payload.content, MAX_BODY_LENGTH);
  const body =
    payload.kind !== 'text'
      ? FIXED_BODY
      : content.cut
        ? `${content.text}…`
        : content.text;
  const actionUrl = payload.action_url;
  const url =
    typeof actionUrl === 'string' &&
    actionUrl.startsWith('/') &&
    !actionUrl.startsWith('//')
      ? actionUrl
      : '/';
  return {
    v: 1,
    ref,
    title: cutCodePoints(payload.summary.trim(), MAX_TITLE_LENGTH).text,
    body,
    url,
  };
}

/**
 * Sends the notification `ref` to browser subscriptions, each independently.
 * Without a user id or a stored notification nothing can be sent: all rows
 * are `failed` (kept).
 */
export async function sendWebPushRows(
  rows: { device_id: string; token: string }[],
  ref: string,
  logContext: SendPingLogContext,
): Promise<SendPingResult> {
  const result: SendPingResult = { delivered: [], stale: [], failed: [] };
  if (rows.length === 0) return result;
  let message: WebPushMessage | null = null;
  try {
    const payload = logContext.user_id
      ? await getPayloadById(ref, logContext.user_id)
      : undefined;
    if (payload) message = buildWebPushMessage(ref, payload);
  } catch (err) {
    logger.warn({ ref, err: String(err) }, '[push:web] payload lookup failed');
  }
  if (!message) {
    logger.warn(
      { ...logContext, ref, count: rows.length },
      '[push:web] notification not found; web subscriptions not sent',
    );
    result.failed.push(...rows.map((row) => row.device_id));
    return result;
  }
  const outcomes = await Promise.all(
    rows.map((row) =>
      sendWebPush(row.token, message, {
        fetch: globalThis.fetch,
        now: () => new Date(),
      }).catch(() => 'failed' as const),
    ),
  );
  outcomes.forEach((outcome, i) => {
    result[outcome].push(rows[i].device_id);
  });
  return result;
}
