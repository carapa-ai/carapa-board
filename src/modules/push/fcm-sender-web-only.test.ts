import { describe, expect, mock, test } from 'bun:test';

// config.ts reads these at import time. This file runs in its own Bun process
// (see scripts/test-file-groups.sh) because it mocks modules.
process.env.FCM_PROJECT_ID = '';
process.env.FCM_SERVICE_ACCOUNT_PATH = '';
process.env.WEB_PUSH_SUBJECT = 'mailto:ops@example.com';

mock.module('../../db.js', () => ({
  getPayloadById: async () => ({
    kind: 'text',
    summary: 'Hello',
    content: 'World',
    action_url: null,
  }),
}));
mock.module('./web-push-sender.js', () => ({
  sendWebPush: async () => 'delivered',
}));

const { sendPing } = await import('./fcm-sender.js');

describe('sendPing with Firebase off and Web Push on', () => {
  test('does not throw; non-web rows are failed and kept, web rows delivered', async () => {
    const result = await sendPing(
      [
        { device_id: 'android1', token: 'tok-a', platform: 'android' },
        { device_id: 'web1', token: 'sub-1', platform: 'web' },
      ],
      'ref1',
      'ping',
      { user_id: 'u1' },
    );
    expect(result).toEqual({
      delivered: ['web1'],
      stale: [],
      failed: ['android1'],
    });
  });
});
