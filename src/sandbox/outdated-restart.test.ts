import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { logger } from '../logger.js';
import { createOutdatedRestarter } from './outdated-restart.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

function sandbox(instance: string) {
  return {
    stack: `stack-${instance}`,
    instance,
    target: { stack: `stack-${instance}` } as never,
  };
}

function harness(instances: string[]) {
  let now = 1_000_000;
  const pending = new Set<string>();
  const restarted = new Map<string, number>();
  const requests: string[] = [];
  const restarter = createOutdatedRestarter({
    listSandboxes: () => instances.map(sandbox),
    outdatedImages: async () => ['img'],
    countHolds: async () => 0,
    isRestartPending: (instance) => pending.has(instance),
    requestRestart: async (s) => {
      requests.push(s.instance);
      pending.add(s.instance);
    },
    lastRestartAt: (instance) => {
      const at = restarted.get(instance);
      return at === undefined ? undefined : new Date(at).toISOString();
    },
    now: () => now,
  });
  return {
    check: restarter.check,
    requests,
    advance: (ms: number) => {
      now += ms;
    },
    /** The pending restart ends; `ok` records a completed restart. */
    finish: (instance: string, ok: boolean) => {
      pending.delete(instance);
      if (ok) restarted.set(instance, now);
    },
  };
}

describe('outdated-image restart sweep', () => {
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    warn = spyOn(logger, 'warn').mockImplementation((() => {}) as never);
  });
  afterEach(() => warn.mockRestore());

  test('requests one restart at a time and nothing while one is pending', async () => {
    const h = harness(['a', 'b']);
    await h.check();
    await h.check();
    expect(h.requests).toEqual(['a']);
    h.advance(MIN);
    h.finish('a', true);
    await h.check();
    expect(h.requests).toEqual(['a', 'b']);
    h.advance(MIN);
    h.finish('b', true);
    await h.check(); // both already requested for these images
    expect(h.requests).toEqual(['a', 'b']);
    expect(warn).not.toHaveBeenCalled();
  });

  test('a failed restart pauses the whole sweep, then the sandbox is retried', async () => {
    const h = harness(['a', 'b']);
    await h.check();
    h.advance(MIN);
    h.finish('a', false);
    await h.check();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toBe(
      'Outdated-image restart failed; pausing sweep',
    );
    h.advance(29 * MIN);
    await h.check();
    await h.check();
    expect(h.requests).toEqual(['a']);
    expect(warn).toHaveBeenCalledTimes(1);

    h.advance(MIN);
    await h.check();
    expect(h.requests).toEqual(['a', 'a']); // failed sandbox retried first
  });

  test('consecutive failures double the pause up to 4 h', async () => {
    const h = harness(['a']);
    const expectedPauses = [30 * MIN, 60 * MIN, 2 * HOUR, 4 * HOUR, 4 * HOUR];
    let expectedRequests = 0;
    for (const pause of expectedPauses) {
      await h.check();
      expect(h.requests.length).toBe(++expectedRequests);
      h.advance(MIN);
      h.finish('a', false);
      await h.check();
      h.advance(pause - MIN);
      await h.check();
      expect(h.requests.length).toBe(expectedRequests); // still paused
      h.advance(MIN);
    }
    await h.check();
    expect(h.requests.length).toBe(expectedRequests + 1);
  });

  test('a successful restart resets the pause', async () => {
    const h = harness(['a', 'b']);
    await h.check();
    h.advance(MIN);
    h.finish('a', false);
    await h.check();
    h.advance(30 * MIN);
    await h.check(); // retry a
    h.advance(MIN);
    h.finish('a', true);
    await h.check();
    expect(h.requests).toEqual(['a', 'a', 'b']); // next tick, no pause
    h.advance(MIN);
    h.finish('b', false);
    await h.check();
    h.advance(30 * MIN); // first failure again: 30 min, not 60
    await h.check();
    expect(h.requests).toEqual(['a', 'a', 'b', 'b']);
  });
});
