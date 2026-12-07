import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import {
  createNotificationPayload,
  createUser,
  deferNotificationPayloadPush,
  getPayloadById,
  getUnreadPayloads,
  initDatabase,
  registerDeviceKey,
  upsertDevicePushToken,
  upsertProjectMember,
  setMemberPushEnabled,
} from '../../db.js';
import { drizzleDbRef } from '../../db/drizzle-client.js';
import { eq } from 'drizzle-orm';
import { notificationPayloads, projects } from '../../db/schema.js';
import { logger } from '../../logger.js';
import { truncateTestDb } from '../../test-helpers.js';
import { setUserQuietHours } from '../knowledge/db-kb.js';
import {
  applyGroupUpdateInMemory,
  registeredGroups,
} from '../../state-manager.js';
import {
  notifyUserTool,
  pushToUsersIfAllowed,
  type PushDispatchDependencies,
} from '../tools/push-tools.js';
import { flushDeferredPushes } from './quiet-hours-flush.js';
import {
  parseQuietHours,
  quietWindowEnd,
  type QuietHours,
} from './quiet-hours.js';

beforeAll(() => initDatabase(':memory:'));
beforeEach(() => truncateTestDb());

const berlinNight: QuietHours = {
  start: '22:00',
  end: '07:00',
  timeZone: 'Europe/Berlin',
  allowUrgent: true,
};

describe('quiet window', () => {
  test('a window crossing midnight ends at the next local end, in the user zone', () => {
    // January: Berlin is UTC+1.
    const endOf = (iso: string) =>
      quietWindowEnd(berlinNight, new Date(iso))?.toISOString() ?? null;
    expect(endOf('2026-01-15T22:30:00Z')).toBe('2026-01-16T06:00:00.000Z');
    expect(endOf('2026-01-16T01:00:00Z')).toBe('2026-01-16T06:00:00.000Z');
    expect(endOf('2026-01-16T11:00:00Z')).toBeNull();
    expect(endOf('2026-01-16T06:00:00Z')).toBeNull();
    expect(endOf('2026-01-15T21:00:00Z')).toBe('2026-01-16T06:00:00.000Z');
  });

  test('summer time shifts the end instant', () => {
    expect(
      quietWindowEnd(
        berlinNight,
        new Date('2026-07-15T23:00:00Z'),
      )?.toISOString(),
    ).toBe('2026-07-16T05:00:00.000Z');
  });

  test('validation rejects a bad zone, equal times and malformed clocks', () => {
    expect(parseQuietHours(berlinNight)).toEqual({ value: berlinNight });
    for (const bad of [
      { ...berlinNight, timeZone: 'Mars/Base' },
      { ...berlinNight, end: '22:00' },
      { ...berlinNight, start: '24:00' },
      { ...berlinNight, end: '7:00' },
      'always',
    ])
      expect(parseQuietHours(bad)).toHaveProperty('error');
  });
});

async function getRow(id: string) {
  return (
    await drizzleDbRef.current
      .select()
      .from(notificationPayloads)
      .where(eq(notificationPayloads.id, id))
  )[0];
}

const token = { device_id: 'device-1', platform: 'android', token: 'tok' };

describe('quiet hours deferral and flush', () => {
  const info = spyOn(logger, 'info');
  beforeEach(() => info.mockClear());
  afterAll(() => info.mockRestore());
  const dispatchLogs = () =>
    info.mock.calls
      .filter(([, msg]) => msg === '[push] dispatch')
      .map(([fields]) => fields as Record<string, unknown>);

  const pings: string[] = [];
  beforeEach(() => {
    pings.length = 0;
  });
  function deps(
    over: Partial<PushDispatchDependencies> = {},
  ): PushDispatchDependencies {
    return {
      resolveEligibility: async () => ({ allowed: true, user_id: 'x' }),
      loadTokens: async () => [token],
      sendPing: async (_tokens, ref) => {
        pings.push(ref!);
        return { delivered: ['device-1'], stale: [], failed: [] };
      },
      deleteStaleTokens: async () => {},
      loadQuietHours: async () => null,
      isUserActive: () => false,
      deferPush: deferNotificationPayloadPush,
      now: () => new Date('2026-01-15T23:00:00Z'),
      ...over,
    } as PushDispatchDependencies;
  }
  async function payload(userId: string, summary: string) {
    return (
      await createNotificationPayload({
        user_id: userId,
        kind: 'text',
        summary,
        content: summary,
      })
    ).id;
  }

  test('inside the window an inactive user is deferred; active and outside are sent', async () => {
    const user = await createUser('qh-user', 'pw', 'user');
    const inWindow = deps({ loadQuietHours: async () => berlinNight });

    const held = await payload(user.id, 'held');
    await pushToUsersIfAllowed('proj', user.id, held, inWindow);
    expect(pings).toEqual([]);
    const row = await getRow(held);
    expect(row).toMatchObject({
      push_deferred_until: '2026-01-16T06:00:00.000Z',
      push_group_folder: 'proj',
    });
    expect(dispatchLogs()).toMatchObject([
      { outcome: 'deferred', deferred_until: '2026-01-16T06:00:00.000Z' },
    ]);

    const live = await payload(user.id, 'live');
    await pushToUsersIfAllowed(
      'proj',
      user.id,
      live,
      deps({ ...inWindow, isUserActive: () => true }),
    );
    expect(pings).toEqual([live]);
    expect(dispatchLogs().at(-1)).toMatchObject({
      outcome: 'sent',
      quiet_hours_bypass: 'active',
    });

    const day = await payload(user.id, 'day');
    await pushToUsersIfAllowed(
      'proj',
      user.id,
      day,
      deps({ ...inWindow, now: () => new Date('2026-01-16T11:00:00Z') }),
    );
    expect(pings).toEqual([live, day]);
    expect(dispatchLogs().at(-1)).not.toHaveProperty('quiet_hours_bypass');
  });

  test('an urgent push breaks through the window only for a user who allows it', async () => {
    const user = await createUser('qh-urgent', 'pw', 'user');
    const inWindow = deps({ loadQuietHours: async () => berlinNight });
    const urgent = await payload(user.id, 'urgent');
    await pushToUsersIfAllowed('proj', user.id, urgent, inWindow, new Set(), {
      urgent: true,
    });
    expect(pings).toEqual([urgent]);
    expect(dispatchLogs().at(-1)).toMatchObject({
      outcome: 'sent',
      quiet_hours_bypass: 'urgent',
    });

    const refused = await payload(user.id, 'refused');
    await pushToUsersIfAllowed(
      'proj',
      user.id,
      refused,
      deps({
        loadQuietHours: async () => ({ ...berlinNight, allowUrgent: false }),
      }),
      new Set(),
      { urgent: true },
    );
    expect(pings).toEqual([urgent]);
    expect(dispatchLogs().at(-1)).toMatchObject({ outcome: 'deferred' });
  });

  async function deferDue(userId: string, ids: string[], folder = 'proj') {
    for (const id of ids)
      await deferNotificationPayloadPush({
        id,
        user_id: userId,
        until: '2026-01-15T06:00:00.000Z',
        group_folder: folder,
      });
  }

  test('one remaining payload pings its own ref; a second sweep sends nothing', async () => {
    const user = await createUser('flush-one', 'pw', 'user');
    const only = await payload(user.id, 'only');
    await deferDue(user.id, [only]);

    await flushDeferredPushes(deps());
    expect(pings).toEqual([only]);
    expect(dispatchLogs()).toMatchObject([
      { outcome: 'sent', deferred_count: 1 },
    ]);

    await flushDeferredPushes(deps());
    expect(pings).toEqual([only]);
  });

  test('several payloads become one digest hidden from the bell', async () => {
    const user = await createUser('flush-many', 'pw', 'user');
    const ids = [
      await payload(user.id, 'first'),
      await payload(user.id, 'second'),
      await payload(user.id, 'third'),
    ];
    await deferDue(user.id, ids);

    await flushDeferredPushes(deps());
    expect(pings).toHaveLength(1);
    expect(ids).not.toContain(pings[0]);
    const digest = await getPayloadById(pings[0], user.id);
    expect(digest).toMatchObject({
      summary: '3 notifications',
      content: 'first\nsecond\nthird',
    });
    expect(digest?.acked_at).not.toBeNull();
    expect((await getUnreadPayloads(user.id)).map((p) => p.id).sort()).toEqual(
      [...ids].sort(),
    );
    expect(dispatchLogs()).toMatchObject([
      { outcome: 'sent', deferred_count: 3 },
    ]);

    await flushDeferredPushes(deps());
    expect(pings).toHaveLength(1);
  });

  test('a digest lists 20 summaries and counts the rest', async () => {
    const user = await createUser('flush-long', 'pw', 'user');
    const ids: string[] = [];
    for (let i = 1; i <= 22; i++) ids.push(await payload(user.id, `n${i}`));
    await deferDue(user.id, ids);

    await flushDeferredPushes(deps());
    const digest = await getPayloadById(pings[0], user.id);
    expect(digest?.summary).toBe('22 notifications');
    expect(digest?.content.split('\n')).toHaveLength(21);
    expect(digest?.content.endsWith('\nand 2 more')).toBe(true);
  });

  test('acked payloads and payloads of a now disabled project are dropped', async () => {
    const user = await createUser('flush-drop', 'pw', 'user');
    const acked = await payload(user.id, 'acked');
    const live = await payload(user.id, 'live');
    const off = await payload(user.id, 'off');
    await deferDue(user.id, [acked, live]);
    await deferDue(user.id, [off], 'off-project');
    await drizzleDbRef.current
      .update(notificationPayloads)
      .set({ acked_at: new Date().toISOString() })
      .where(eq(notificationPayloads.id, acked));

    await flushDeferredPushes(
      deps({
        resolveEligibility: async (folder: string) =>
          folder === 'off-project'
            ? { allowed: false, reason: 'not_opted_in' }
            : { allowed: true, user_id: user.id },
      }),
    );
    expect(pings).toEqual([live]);

    const other = await createUser('flush-none', 'pw', 'user');
    const gone = await payload(other.id, 'gone');
    await deferDue(other.id, [gone], 'off-project');
    info.mockClear();
    await flushDeferredPushes(
      deps({
        resolveEligibility: async () => ({
          allowed: false,
          reason: 'not_opted_in',
        }),
      }),
    );
    expect(pings).toEqual([live]);
    expect(dispatchLogs()).toMatchObject([{ outcome: 'deferred_dropped' }]);
  });

  test('a user who moved their window is deferred again', async () => {
    const user = await createUser('flush-moved', 'pw', 'user');
    const id = await payload(user.id, 'moved');
    await deferDue(user.id, [id]);

    await flushDeferredPushes(
      deps({ loadQuietHours: async () => berlinNight }),
    );
    expect(pings).toEqual([]);
    expect((await getRow(id)).push_deferred_until).toBe(
      '2026-01-16T06:00:00.000Z',
    );
  });
});

describe('notify_user with quiet hours', () => {
  test('lists a recipient whose push is held back under deferred', async () => {
    const owner = await createUser('qh-notify', 'pw', 'user');
    const project = 'qh-notify-project';
    await drizzleDbRef.current.insert(projects).values({
      id: project,
      jid: `${project}@test`,
      name: project,
      folder: project,
      trigger: 'ai',
      added_at: new Date().toISOString(),
      user_id: owner.id,
    });
    await upsertProjectMember(owner.id, project, 'owner');
    await setMemberPushEnabled(owner.id, project, true);
    await registerDeviceKey('qh-device', owner.id, 'pk', 'phone', true);
    await upsertDevicePushToken('qh-device', owner.id, 'android', 'tok');
    const hour = (offset: number) =>
      `${String((new Date().getUTCHours() + 24 + offset) % 24).padStart(2, '0')}:00`;
    await setUserQuietHours(owner.id, {
      start: hour(-1),
      end: hour(2),
      timeZone: 'UTC',
      allowUrgent: true,
    });

    const result = await notifyUserTool.handler(
      { kind: 'text', summary: 'Night note', content: 'Body' },
      {} as any,
      { group_folder: project },
    );

    expect(result.deferred).toEqual([
      { username: 'qh-notify', until: expect.any(String) },
    ]);
    expect(result).not.toHaveProperty('skipped');
    expect((await getRow(result.payload_ids[0])).push_deferred_until).toBe(
      result.deferred![0].until,
    );
  });

  test('urgent is ignored by a project that does not allow it, and honoured by one that does', async () => {
    const owner = await createUser('qh-urgent-notify', 'pw', 'user');
    const project = 'qh-urgent-project';
    await drizzleDbRef.current.insert(projects).values({
      id: project,
      jid: `${project}@test`,
      name: project,
      folder: project,
      trigger: 'ai',
      added_at: new Date().toISOString(),
      user_id: owner.id,
    });
    await upsertProjectMember(owner.id, project, 'owner');
    await setMemberPushEnabled(owner.id, project, true);
    await registerDeviceKey('qh-urgent-device', owner.id, 'pk', 'phone', true);
    await upsertDevicePushToken('qh-urgent-device', owner.id, 'android', 'tok');
    const hour = (offset: number) =>
      `${String((new Date().getUTCHours() + 24 + offset) % 24).padStart(2, '0')}:00`;
    await setUserQuietHours(owner.id, {
      start: hour(-1),
      end: hour(2),
      timeZone: 'UTC',
      allowUrgent: true,
    });
    const jid = `${project}@test`;
    const setProjectAllows = (allowUrgentPush: boolean) => {
      registeredGroups[jid] = {
        name: project,
        folder: project,
        trigger: 'ai',
        added_at: new Date().toISOString(),
        user_id: owner.id,
        settings: { allowUrgentPush },
      } as (typeof registeredGroups)[string];
      applyGroupUpdateInMemory(jid, {});
    };
    const notify = () =>
      notifyUserTool.handler(
        { kind: 'text', summary: 'Outage', content: 'Body', urgent: true },
        {} as any,
        { group_folder: project },
      );

    try {
      setProjectAllows(false);
      const ignored = await notify();
      expect(ignored.urgent_ignored).toBe(true);
      expect(ignored.deferred).toHaveLength(1);

      setProjectAllows(true);
      const honoured = await notify();
      expect(honoured).not.toHaveProperty('urgent_ignored');
      expect(honoured).not.toHaveProperty('deferred');
      expect(
        (await getRow(honoured.payload_ids[0])).push_deferred_until,
      ).toBeNull();
    } finally {
      delete registeredGroups[jid];
      applyGroupUpdateInMemory(jid, {});
    }
  });
});
