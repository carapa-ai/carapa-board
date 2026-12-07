import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebPushSendResult } from './web-push-sender.js';

// config.ts reads this at import time. This file runs in its own Bun process
process.env.WEB_PUSH_SUBJECT = 'mailto:ops@example.com';

const { ensureWebPushVapidKey } = await import('./web-push-crypto.js');
const { parseWebPushSubscription, sendWebPush } =
  await import('./web-push-sender.js');

const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-push-sender-'));
beforeAll(() => {
  ensureWebPushVapidKey({
    storeDir,
    dockerSecretPath: path.join(storeDir, 'none'),
  });
});
afterAll(() => fs.rmSync(storeDir, { recursive: true, force: true }));

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const p256dh = ecdh.getPublicKey().toString('base64url');
const auth = randomBytes(16).toString('base64url');

function subscription(
  endpoint: string,
  keys: { p256dh?: string; auth?: string } = {},
): string {
  return JSON.stringify({
    endpoint,
    expirationTime: null,
    keys: { p256dh, auth, ...keys },
  });
}

const fcm = 'https://fcm.googleapis.com/fcm/send/abc';

describe('parseWebPushSubscription', () => {
  test.each([
    fcm,
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/abc',
  ])('accepts %s', (endpoint) => {
    expect(parseWebPushSubscription(subscription(endpoint))).toEqual({
      ok: true,
      endpoint,
      p256dh,
      auth,
    });
  });

  test.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://user:pw@fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://fcm.googleapis.com.evil.test/fcm/send/abc',
    'https://notpush.apple.com/abc',
    'https://127.0.0.1/abc',
    'https://[::1]/abc',
  ])('refuses %s', (endpoint) => {
    expect(parseWebPushSubscription(subscription(endpoint)).ok).toBe(false);
  });

  test('refuses malformed input', () => {
    expect(
      parseWebPushSubscription(subscription(fcm + 'a'.repeat(2048))).ok,
    ).toBe(false);
    expect(
      parseWebPushSubscription(subscription(fcm, { p256dh: p256dh.slice(4) }))
        .ok,
    ).toBe(false);
    expect(
      parseWebPushSubscription(subscription(fcm, { auth: auth.slice(4) })).ok,
    ).toBe(false);
    expect(parseWebPushSubscription('not json').ok).toBe(false);
  });
});

describe('sendWebPush', () => {
  const now = () => new Date('2026-11-24T10:00:00Z');
  const respond = (status: number) => async () =>
    new Response(null, { status });

  test('sends one encrypted request with the push headers', async () => {
    const calls: { url: string; init: any }[] = [];
    const stub = (async (url: any, init: any) => {
      calls.push({ url, init });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const payload = { title: 'Hello' };
    expect(
      await sendWebPush(subscription(fcm), payload, { fetch: stub, now }),
    ).toBe('delivered');
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(fcm);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.headers['Content-Encoding']).toBe('aes128gcm');
    expect(init.headers['Content-Type']).toBe('application/octet-stream');
    expect(init.headers.TTL).toBe('86400');
    expect(init.headers.Urgency).toBe('high');
    expect(init.headers.Authorization).toStartWith('vapid t=');
    const body = Buffer.from(init.body);
    expect(body.length).toBe(86 + JSON.stringify(payload).length + 17);
    expect(body.readUInt32BE(16)).toBe(4096);
  });

  test.each<[number, WebPushSendResult]>([
    [201, 'delivered'],
    [404, 'stale'],
    [410, 'stale'],
    [500, 'failed'],
    [302, 'failed'],
  ])('status %i is %s', async (status, expected) => {
    const result = await sendWebPush(
      subscription(fcm),
      {},
      {
        fetch: respond(status) as unknown as typeof fetch,
        now,
      },
    );
    expect(result).toBe(expected);
  });

  test('network error, oversized payload and invalid stored subscription', async () => {
    const throwing = (async () => {
      throw new Error('connect failed');
    }) as unknown as typeof fetch;
    expect(
      await sendWebPush(subscription(fcm), {}, { fetch: throwing, now }),
    ).toBe('failed');
    const stub = respond(201) as unknown as typeof fetch;
    expect(
      await sendWebPush(
        subscription(fcm),
        { text: 'x'.repeat(4000) },
        {
          fetch: stub,
          now,
        },
      ),
    ).toBe('failed');
    expect(
      await sendWebPush(
        subscription('https://127.0.0.1/abc'),
        {},
        {
          fetch: stub,
          now,
        },
      ),
    ).toBe('stale');
  });
});
