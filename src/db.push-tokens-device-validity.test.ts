import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import * as db from './db.js';
import { drizzleDbRef } from './db/drizzle-client.js';
import { deviceKeys, users } from './db/schema.js';

const suffix = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];

beforeAll(async () => {
  await db.initDatabase(':memory:');
});
afterAll(async () => {
  for (const id of userIds)
    await drizzleDbRef.current.delete(users).where(eq(users.id, id));
});

async function tokenDeviceIds(userId: string): Promise<string[]> {
  return (await db.getPushTokensForUser(userId)).map((t) => t.device_id).sort();
}

test('push tokens are returned only for valid devices of an enabled user', async () => {
  const user = await db.createUser(`${suffix}-u`, 'test', 'user');
  userIds.push(user.id);
  const id = (n: string) => `${suffix}-${n}`;
  const seed = async (n: string, approved: boolean) => {
    await db.registerDeviceKey(id(n), user.id, 'pk', n, approved);
    await db.upsertDevicePushToken(id(n), user.id, 'web', `tok-${n}`);
  };
  await seed('ok', true);
  await seed('deactivated', true);
  await seed('unapproved', false);
  await seed('expired', true);
  await seed('future', true);

  const setDevice = (n: string, v: Partial<typeof deviceKeys.$inferInsert>) =>
    drizzleDbRef.current
      .update(deviceKeys)
      .set(v)
      .where(eq(deviceKeys.device_id, id(n)));
  await setDevice('deactivated', { is_active: false });
  await setDevice('expired', {
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await setDevice('future', {
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });

  expect(await tokenDeviceIds(user.id)).toEqual([id('future'), id('ok')]);

  expect(await db.deactivateDeviceIfSafe(id('ok'), user.id)).toBe('ok');
  expect(await tokenDeviceIds(user.id)).toEqual([id('future')]);
  expect(await db.activateDeviceForUser(id('ok'), user.id)).toBe('ok');
  expect(await tokenDeviceIds(user.id)).toEqual([id('future'), id('ok')]);

  await drizzleDbRef.current
    .update(users)
    .set({ disabled: 1 })
    .where(eq(users.id, user.id));
  expect(await db.getPushTokensForUser(user.id)).toEqual([]);
});
