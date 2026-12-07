import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { generateKeyPairSync } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// config.ts reads these at import time. This file runs in its own Bun process
// (see scripts/test-file-groups.sh) because it mocks modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcm-sender-web-test-'));
const saPath = path.join(tmpDir, 'sa.json');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
fs.writeFileSync(
  saPath,
  JSON.stringify({
    client_email: 'test@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://token.test/token',
  }),
);
process.env.FCM_PROJECT_ID = 'test-project';
process.env.FCM_SERVICE_ACCOUNT_PATH = saPath;
process.env.WEB_PUSH_SUBJECT = 'mailto:ops@example.com';

type PayloadRow = {
  kind: string;
  summary: string;
  content: string;
  action_url: string | null;
};
let payloadRow: PayloadRow | undefined;
const payloadLookups: [string, string][] = [];
const webSends: { token: string; payload: unknown }[] = [];
const webOutcomes = new Map<string, 'delivered' | 'stale' | 'failed'>();

mock.module('../../db.js', () => ({
  getPayloadById: async (id: string, userId: string) => {
    payloadLookups.push([id, userId]);
    return payloadRow;
  },
}));
mock.module('./web-push-sender.js', () => ({
  sendWebPush: async (token: string, payload: unknown) => {
    webSends.push({ token, payload });
    return webOutcomes.get(token) ?? 'delivered';
  },
}));

const { sendPing } = await import('./fcm-sender.js');
const { buildWebPushMessage } = await import('./web-push-dispatch.js');

const realFetch = globalThis.fetch;
const fcmUrls: string[] = [];
function stubFcmFetch(): void {
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    fcmUrls.push(u);
    return u.includes('token.test')
      ? new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }))
      : new Response('{}', { status: 200 });
  }) as typeof fetch;
}

const ROWS = [
  { device_id: 'android1', token: 'tok-a', platform: 'android' },
  { device_id: 'web1', token: 'sub-1', platform: 'web' },
  { device_id: 'web2', token: 'sub-2', platform: 'web' },
  { device_id: 'web3', token: 'sub-3', platform: 'web' },
];
const CTX = { user_id: 'u1', group_folder: 'g' };

afterEach(() => {
  globalThis.fetch = realFetch;
  payloadRow = {
    kind: 'text',
    summary: 'Hello',
    content: 'World',
    action_url: null,
  };
  payloadLookups.length = 0;
  webSends.length = 0;
  fcmUrls.length = 0;
  webOutcomes.clear();
});
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

payloadRow = {
  kind: 'text',
  summary: 'Hello',
  content: 'World',
  action_url: null,
};

describe('sendPing platform split', () => {
  test('ping sends web rows through Web Push, others through Firebase, and merges results', async () => {
    stubFcmFetch();
    webOutcomes.set('sub-2', 'stale');
    webOutcomes.set('sub-3', 'failed');
    const result = await sendPing(ROWS, 'ref1', 'ping', CTX);
    expect(result.delivered.sort()).toEqual(['android1', 'web1']);
    expect(result.stale).toEqual(['web2']);
    expect(result.failed).toEqual(['web3']);
    expect(webSends.map((s) => s.token)).toEqual(['sub-1', 'sub-2', 'sub-3']);
    expect(webSends[0].payload).toEqual({
      v: 1,
      ref: 'ref1',
      title: 'Hello',
      body: 'World',
      url: '/',
    });
    expect(payloadLookups).toEqual([['ref1', 'u1']]);
    expect(fcmUrls.filter((u) => u.includes('messages:send'))).toHaveLength(1);
  });

  test.each(['ack_dismiss', 'live_tts', 'live_tts_stop'] as const)(
    '%s skips web rows entirely',
    async (kind) => {
      stubFcmFetch();
      const result = await sendPing(ROWS, 'ref1', kind, CTX);
      expect(result).toEqual({
        delivered: ['android1'],
        stale: [],
        failed: [],
      });
      expect(webSends).toEqual([]);
      expect(payloadLookups).toEqual([]);
    },
  );

  test('web rows fail without a user id or a notification row', async () => {
    stubFcmFetch();
    const noUser = await sendPing(ROWS, 'ref1', 'ping', {});
    expect(noUser.failed).toEqual(['web1', 'web2', 'web3']);
    payloadRow = undefined;
    const noRow = await sendPing(ROWS, 'ref1', 'ping', CTX);
    expect(noRow.failed).toEqual(['web1', 'web2', 'web3']);
    expect(noRow.delivered).toEqual(['android1']);
    expect(webSends).toEqual([]);
  });
});

describe('buildWebPushMessage', () => {
  const base = { kind: 'text', summary: 's', content: 'c', action_url: null };

  test('title is trimmed and limited to 120 characters', () => {
    expect(
      buildWebPushMessage('r', { ...base, summary: `  ${'t'.repeat(200)} ` })
        .title,
    ).toBe('t'.repeat(120));
  });

  test('text body is cut at 300 characters with an ellipsis', () => {
    expect(
      buildWebPushMessage('r', { ...base, content: 'b'.repeat(300) }).body,
    ).toBe('b'.repeat(300));
    expect(
      buildWebPushMessage('r', { ...base, content: 'b'.repeat(301) }).body,
    ).toBe(`${'b'.repeat(300)}…`);
  });

  test('cuts never split a surrogate pair', () => {
    const emoji = '😀';
    const message = buildWebPushMessage('r', {
      ...base,
      summary: `${'t'.repeat(119)}${emoji}${emoji}`,
      content: `${'b'.repeat(299)}${emoji}${emoji}`,
    });
    expect(message.title).toBe(`${'t'.repeat(119)}${emoji}`);
    expect(message.body).toBe(`${'b'.repeat(299)}${emoji}…`);
  });

  test('non-text kinds use the fixed body', () => {
    expect(
      buildWebPushMessage('r', {
        ...base,
        kind: 'interactive',
        content: 'secret',
      }).body,
    ).toBe('Open CarapaBoard to respond.');
  });

  test.each([
    ['/objective/x', '/objective/x'],
    ['//evil.test', '/'],
    ['https://evil.test', '/'],
    [null, '/'],
  ])('action_url %s becomes %s', (actionUrl, expected) => {
    expect(
      buildWebPushMessage('r', { ...base, action_url: actionUrl }).url,
    ).toBe(expected);
  });
});
