import { logger } from '../../logger.js';
import {
  buildVapidAuthorization,
  encryptWebPushPayload,
} from './web-push-crypto.js';

const MAX_RAW_LENGTH = 2048;
const SEND_TIMEOUT_MS = 10_000;
const MAX_LOGGED_HOST_LENGTH = 100;

export type WebPushSubscription = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type WebPushParseResult =
  | ({ ok: true } & WebPushSubscription)
  | { ok: false; reason: string; endpointHost?: string };

export type WebPushSendResult = 'delivered' | 'stale' | 'failed';

export interface WebPushSendDeps {
  fetch: typeof fetch;
  now: () => Date;
}

/**
 * Only the push services of the supported browsers: the board sends requests to
 * the endpoint, so a client-chosen URL must never reach an arbitrary address.
 */
function isAllowedPushHost(host: string): boolean {
  return (
    host === 'fcm.googleapis.com' ||
    host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.notify.windows.com')
  );
}

function normalizedHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, '');
}

function decodedLength(value: string, first?: number): number {
  const bytes = Buffer.from(value, 'base64url');
  return first !== undefined && bytes[0] !== first ? -1 : bytes.length;
}

/** Validates a stored or submitted browser push subscription (JSON text). */
export function parseWebPushSubscription(raw: string): WebPushParseResult {
  const fail = (reason: string, endpointHost?: string): WebPushParseResult => ({
    ok: false,
    reason,
    ...(endpointHost ? { endpointHost } : {}),
  });
  if (raw.length > MAX_RAW_LENGTH) return fail('subscription too large');
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail('not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('not an object');
  }
  const endpoint = parsed.endpoint;
  const p256dh = parsed.keys?.p256dh;
  const auth = parsed.keys?.auth;
  if (
    typeof endpoint !== 'string' ||
    typeof p256dh !== 'string' ||
    typeof auth !== 'string'
  ) {
    return fail('missing endpoint or keys');
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return fail('endpoint is not a URL');
  }
  const host = normalizedHost(url);
  const loggedHost = host.slice(0, MAX_LOGGED_HOST_LENGTH);
  if (url.protocol !== 'https:')
    return fail('endpoint is not https', loggedHost);
  if (url.username || url.password) {
    return fail('endpoint has credentials', loggedHost);
  }
  if (url.port !== '' && url.port !== '443') {
    return fail('endpoint port not allowed', loggedHost);
  }
  if (!isAllowedPushHost(host)) {
    return fail('endpoint host not allowed', loggedHost);
  }
  if (decodedLength(p256dh, 0x04) !== 65) {
    return fail('invalid p256dh key', loggedHost);
  }
  if (decodedLength(auth) !== 16)
    return fail('invalid auth secret', loggedHost);
  return { ok: true, endpoint, p256dh, auth };
}

/**
 * Sends one encrypted message to a stored subscription. `'stale'` means the
 * caller should delete the stored row; `'failed'` is not retried.
 */
export async function sendWebPush(
  rawSubscription: string,
  payload: unknown,
  deps: WebPushSendDeps,
): Promise<WebPushSendResult> {
  const subscription = parseWebPushSubscription(rawSubscription);
  if (!subscription.ok) {
    logger.warn(
      { host: subscription.endpointHost, reason: subscription.reason },
      '[push:web] stored subscription invalid',
    );
    return 'stale';
  }
  const url = new URL(subscription.endpoint);
  const host = normalizedHost(url);
  try {
    const body = encryptWebPushPayload({
      plaintext: Buffer.from(JSON.stringify(payload)),
      uaPublic: Buffer.from(subscription.p256dh, 'base64url'),
      authSecret: Buffer.from(subscription.auth, 'base64url'),
    });
    const response = await deps.fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'high',
        Authorization: buildVapidAuthorization({
          audience: url.origin,
          now: deps.now(),
        }),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) return 'delivered';
    const stale = response.status === 404 || response.status === 410;
    logger.warn(
      { host, status: response.status },
      '[push:web] send not delivered',
    );
    return stale ? 'stale' : 'failed';
  } catch (err) {
    // The error kind only: messages can contain the endpoint URL.
    logger.warn(
      { host, error: err instanceof Error ? err.name : 'unknown' },
      '[push:web] send failed',
    );
    return 'failed';
  }
}
