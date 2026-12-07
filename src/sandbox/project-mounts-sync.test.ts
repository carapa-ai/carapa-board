import { afterEach, describe, expect, test } from 'bun:test';
import { projectChanges } from '../lib/project-changes.js';
import type { RegisteredGroup } from '../types.js';
import {
  startProjectMountsSync,
  type ProjectMountsSyncDeps,
} from './project-mounts-sync.js';

function main(folder: string): RegisteredGroup {
  return {
    name: folder,
    folder,
    trigger: '@Capa',
    added_at: new Date().toISOString(),
    is_main: true,
    user_id: `user-${folder}`,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Harness {
  deps: Partial<ProjectMountsSyncDeps>;
  restarts: Array<{ instance: string; requestedBy: string }>;
  statusCalls: string[];
}

function harness(
  options: {
    started?: string | undefined;
    pending?: boolean;
    running?: boolean;
    resolve?: ProjectMountsSyncDeps['resolveProjectMounts'];
  } = {},
): Harness {
  const restarts: Harness['restarts'] = [];
  const statusCalls: string[] = [];
  const deps: Partial<ProjectMountsSyncDeps> = {
    resolveEffectiveSandbox: ((group: RegisteredGroup) => ({
      group,
      owner: group,
      inherited: false,
      managed: true,
      stack: 'stack',
      instance: group.folder,
      service: 'svc',
    })) as unknown as ProjectMountsSyncDeps['resolveEffectiveSandbox'],
    lifecycleSandboxInstance: ((effective: { group: RegisteredGroup }) =>
      effective.group
        .folder) as ProjectMountsSyncDeps['lifecycleSandboxInstance'],
    startedProjectMountsDigest: () =>
      'started' in options ? options.started : 'old-digest',
    isIdleRestartPending: () => options.pending ?? false,
    resolveProjectMounts:
      options.resolve ?? (async () => [{ name: 'p1', path: '/h/p1' }]),
    sandboxStatus: async (_stack, instance) => {
      statusCalls.push(instance);
      return {
        stdout: options.running === false ? '[]' : '[{"State":"running"}]',
        stderr: '',
        isError: false,
      } as never;
    },
    requestIdleRestart: (async (input: {
      instance: string;
      requestedBy: string;
    }) => {
      restarts.push({
        instance: input.instance,
        requestedBy: input.requestedBy,
      });
      return {} as never;
    }) as ProjectMountsSyncDeps['requestIdleRestart'],
  };
  return { deps, restarts, statusCalls };
}

describe('project mounts sync', () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    stop = undefined;
  });

  const groups =
    (...folders: string[]) =>
    () =>
      Object.fromEntries(folders.map((f) => [f, main(f)]));

  test('initial pass requests one restart when the digest differs', async () => {
    const h = harness();
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts).toEqual([
      { instance: 'a', requestedBy: 'system:project-mounts' },
    ]);
  });

  test('equal digest requests nothing and never asks the box', async () => {
    const { projectMountsDigest } = await import('./mount-generation.js');
    const { serializeProjectMounts } = await import('./project-mounts.js');
    const mounts = [{ name: 'p1', path: '/h/p1' }];
    const h = harness({
      started: projectMountsDigest(serializeProjectMounts(mounts)),
      resolve: async () => mounts,
    });
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts).toEqual([]);
    expect(h.statusCalls).toEqual([]);
  });

  test('unknown start record requests nothing', async () => {
    const h = harness({ started: undefined });
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts).toEqual([]);
    expect(h.statusCalls).toEqual([]);
  });

  test('stopped sandbox or already pending restart requests nothing', async () => {
    const stopped = harness({ running: false });
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      deps: stopped.deps,
    });
    await flush();
    stop();
    expect(stopped.statusCalls).toEqual(['a']);
    expect(stopped.restarts).toEqual([]);

    const pending = harness({ pending: true });
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      deps: pending.deps,
    });
    await flush();
    expect(pending.statusCalls).toEqual([]);
    expect(pending.restarts).toEqual([]);
  });

  test('a failing main does not stop the next one', async () => {
    const h = harness({
      resolve: async (m) => {
        if (m.folder === 'a') throw new Error('boom');
        return [{ name: 'p1', path: '/h/p1' }];
      },
    });
    stop = startProjectMountsSync(groups('a', 'b'), {
      initialPass: true,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts.map((r) => r.instance)).toEqual(['b']);
  });

  test('a change during the initial pass owes exactly one more pass', async () => {
    let active = 0;
    let maxActive = 0;
    let passes = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness({
      resolve: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        passes++;
        if (passes === 1) await gate;
        active--;
        return [{ name: 'p1', path: '/h/p1' }];
      },
    });
    stop = startProjectMountsSync(groups('a'), {
      initialPass: true,
      debounceMs: 1,
      deps: h.deps,
    });
    await flush();
    projectChanges.emit('changed');
    projectChanges.emit('changed');
    await flush();
    expect(passes).toBe(1);
    release?.();
    await flush();
    await flush();
    expect(passes).toBe(2);
    expect(maxActive).toBe(1);
  });

  test('without initialPass nothing runs until a change is emitted', async () => {
    const h = harness();
    stop = startProjectMountsSync(groups('a'), {
      debounceMs: 1,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts).toEqual([]);
    projectChanges.emit('changed');
    await flush();
    expect(h.restarts.length).toBe(1);
  });

  test('no mains: the initial pass ends without requests', async () => {
    const h = harness();
    stop = startProjectMountsSync(() => ({}), {
      initialPass: true,
      deps: h.deps,
    });
    await flush();
    expect(h.restarts).toEqual([]);
  });
});
