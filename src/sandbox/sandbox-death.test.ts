import { describe, expect, test } from 'bun:test';

import { classifyTaskFailure } from '../modules/kanban/failure-class.js';
import { describeSandboxDeath } from './sandbox-death.js';

const RUN_START = Date.parse('2026-11-25T09:00:00Z');
const target = {
  stack: 'carapa',
  service: 'agent',
  instance: 'proj',
  runStartedAt: RUN_START,
};

function psWith(lastExit?: Record<string, unknown>) {
  return {
    stdout: JSON.stringify([
      {
        stack: 'carapa',
        instance: 'proj',
        services: [{ service: 'agent', status: 'running', lastExit }],
      },
    ]),
    isError: false,
  };
}

const clientReturning = (result: { stdout: string; isError: boolean }) => ({
  sandboxPs: async () => result,
});

describe('describeSandboxDeath', () => {
  test('names an OOM kill inside the run window and classifies it', async () => {
    const message = await describeSandboxDeath(
      clientReturning(
        psWith({
          at: '2026-11-25T09:18:34Z',
          exitCode: 137,
          oomKilled: true,
        }),
      ),
      target,
    );
    expect(message).toBe(
      'Sandbox was killed for running out of memory at 09:18:34 UTC; the run directory was lost when it restarted. A command in this run probably used too much memory.',
    );
    expect(classifyTaskFailure(message).failure_class).toBe('sandbox_oom');
  });

  test('names a non-OOM container stop with its exit code', async () => {
    const message = await describeSandboxDeath(
      clientReturning(
        psWith({ at: '2026-11-25T09:18:34Z', exitCode: 1, oomKilled: false }),
      ),
      target,
    );
    expect(message).toBe(
      'Sandbox container stopped (exit code 1) at 09:18:34 UTC and restarted; the run directory was lost.',
    );
    expect(classifyTaskFailure(message).failure_class).toBe('agent_error');
  });

  test.each([
    [
      'a death before the run started',
      clientReturning(
        psWith({ at: '2026-11-25T08:59:59Z', exitCode: 137, oomKilled: true }),
      ),
    ],
    ['no lastExit record', clientReturning(psWith())],
    ['a Box error result', clientReturning({ stdout: 'boom', isError: true })],
    [
      'unparseable output',
      clientReturning({
        stdout: 'No running sandboxes found.',
        isError: false,
      }),
    ],
    [
      'a throwing Box client',
      {
        sandboxPs: async () => {
          throw new Error('box unreachable');
        },
      },
    ],
  ])('returns null for %s', async (_name, client) => {
    expect(await describeSandboxDeath(client, target)).toBeNull();
  });

  test('ignores another stack or service of the instance', async () => {
    const lastExit = {
      at: '2026-11-25T09:18:34Z',
      exitCode: 137,
      oomKilled: true,
    };
    const client = clientReturning(psWith(lastExit));
    expect(
      await describeSandboxDeath(client, { ...target, service: 'db' }),
    ).toBeNull();
    expect(
      await describeSandboxDeath(client, { ...target, stack: 'other' }),
    ).toBeNull();
  });
});
