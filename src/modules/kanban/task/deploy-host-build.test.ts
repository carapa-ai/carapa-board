import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  spyOn,
} from 'bun:test';
import fs from 'fs';
import {
  createTask,
  getTask,
  initDatabase,
  setDeployBuildCommit,
} from '../../../db.js';
import { getSandboxClient } from '../../../lib/mcp-client.js';
import { getGroupDir } from '../../../group-dir.js';
import { taskFixture, truncateTestDb } from '../../../test-helpers.js';
import type { RegisteredGroup } from '../../../types.js';
import { readTaskMessages } from '../../transcripts/transcript-store.js';
import { countActiveServiceBuilds } from '../../../sandbox/service-builds.js';
import { isPipelineOwnedValueKey } from '../pipeline-owned-values.js';
import {
  buildManagedService,
  DEPLOY_HOST_BUILD_KEY,
  isHeldByBootDeployDispatch,
  recoverPendingHostBuilds,
  triggerDeploy,
} from './deploy.js';

const project = 'deploy-host-build-test';
const group: RegisteredGroup = {
  name: 'Deploy host build test',
  folder: project,
  trigger: '!deploy',
  added_at: new Date().toISOString(),
  settings: {
    enabledModes: ['kanban'],
    deployService: 'carapa-board',
    stages: [
      { id: 'backlog', title: 'Backlog', type: 'queue', color: '#888' },
      { id: 'deploy', title: 'Deploy', type: 'done', color: '#888' },
      { id: 'failed', title: 'Failed', type: 'queue', color: '#f00' },
    ],
  },
};

const HOUR = 60 * 60_000;
const request = { service: 'carapa-board', requestedAt: 'req-1' };
const succeeded = JSON.stringify({ state: 'succeeded', exitCode: 0 });

beforeAll(async () => {
  await initDatabase(':memory:');
});
beforeEach(async () => {
  await truncateTestDb();
  spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue({
    isError: true,
    stdout: '',
  } as any);
});
afterEach(() => {
  (getSandboxClient().sandboxGit as any).mockRestore?.();
});
afterAll(() => {
  fs.rmSync(getGroupDir(project), { recursive: true, force: true });
});

function queuedCall(
  statusReply: () => Promise<{ isError: boolean; stdout: string }>,
) {
  return async (name: string) =>
    name === 'build_service'
      ? {
          isError: false,
          stdout: JSON.stringify({ status: 'queued', requestedAt: 'req-1' }),
        }
      : statusReply();
}

async function pendingTask(queuedAt: number) {
  return createTask(
    taskFixture({
      project_id: project,
      status: 'deploy',
      custom_values: {
        [DEPLOY_HOST_BUILD_KEY]: JSON.stringify({ ...request, queuedAt }),
      },
    }),
  );
}

describe('host build polling', () => {
  test('a status call that never resolves cannot block the pickup timeout', async () => {
    let clock = 0;
    const result = await buildManagedService(
      'carapa-board',
      queuedCall(() => new Promise(() => {})),
      undefined,
      async (ms) => {
        clock += ms + 1;
      },
      () => clock,
      1,
    );
    expect(result.isError).toBe(true);
    expect(result.stdout).toContain('did not pick up the request');
  });

  test('queuing stores deploy_host_build on every batch task and the outcome clears it', async () => {
    const tasks = [
      await createTask(taskFixture({ project_id: project, status: 'deploy' })),
      await createTask(taskFixture({ project_id: project, status: 'deploy' })),
    ];
    let whileWaiting: unknown[] = [];
    await triggerDeploy(tasks[0]!, group, {
      skipMerge: true,
      batchTasks: tasks,
      notifyLifecycle: async () => {},
      hostBuild: {
        sleep: async () => {},
        callTool: queuedCall(async () => {
          whileWaiting = await Promise.all(
            tasks.map(
              async (t) =>
                (await getTask(t.id))?.custom_values?.[DEPLOY_HOST_BUILD_KEY],
            ),
          );
          return { isError: false, stdout: succeeded };
        }),
      },
    });
    for (const stored of whileWaiting) {
      expect(JSON.parse(stored as string)).toMatchObject(request);
    }
    expect(whileWaiting).toHaveLength(2);
    for (const t of tasks) {
      expect(
        (await getTask(t.id))?.custom_values?.[DEPLOY_HOST_BUILD_KEY],
      ).toBe(undefined);
    }
  });
});

describe('host build recovery after restart', () => {
  test('a succeeded build writes the live SUCCESS outcome once per task and clears the key', async () => {
    const task = await pendingTask(1_000);
    const notifications: any[] = [];
    const resumed = await recoverPendingHostBuilds({
      groups: () => [group],
      now: () => 2_000,
      sleep: async () => {},
      callTool: async () => ({ isError: false, stdout: succeeded }),
      notifyLifecycle: async (args) => {
        notifications.push(args);
      },
    });
    expect(countActiveServiceBuilds()).toBe(1);
    await Promise.all(resumed);

    const saved = await getTask(task.id);
    expect(saved?.completed_at).toBeTruthy();
    expect(saved?.custom_values?.[DEPLOY_HOST_BUILD_KEY]).toBeUndefined();
    expect(notifications).toEqual([
      expect.objectContaining({ task_id: task.id, event: 'completed' }),
    ]);
    expect(
      readTaskMessages(project, task.id).some((m) =>
        m.content.startsWith('**Deploy carapa-board:** SUCCESS'),
      ),
    ).toBe(true);
    expect(countActiveServiceBuilds()).toBe(0);
  });

  test('a resumed build holds a card in an active deploy stage from the queue, also after the build', async () => {
    const activeGroup: RegisteredGroup = {
      ...group,
      settings: {
        ...group.settings!,
        deployStage: 'deploy',
        stages: [
          ...group.settings!.stages!.map((stage) =>
            stage.id === 'deploy'
              ? { ...stage, type: 'active' as const }
              : stage,
          ),
          { id: 'done', title: 'Done', type: 'done', color: '#0f0' },
        ],
      },
    };
    const task = await pendingTask(1_000);
    const resumed = await recoverPendingHostBuilds({
      groups: () => [activeGroup],
      now: () => 2_000,
      sleep: async () => {},
      callTool: async () => ({ isError: false, stdout: succeeded }),
      notifyLifecycle: async () => {},
    });
    expect(isHeldByBootDeployDispatch(task)).toBe(true);
    await Promise.all(resumed);
    const saved = (await getTask(task.id))!;
    expect(saved.status).toBe('deploy');
    expect(isHeldByBootDeployDispatch(saved)).toBe(true);
  });

  test('a failed build writes the failure outcome', async () => {
    const task = await pendingTask(1_000);
    await Promise.all(
      await recoverPendingHostBuilds({
        groups: () => [group],
        now: () => 2_000,
        sleep: async () => {},
        callTool: async () => ({
          isError: false,
          stdout: JSON.stringify({ state: 'failed', exitCode: 2 }),
        }),
        notifyLifecycle: async () => {},
      }),
    );
    expect((await getTask(task.id))?.status).toBe('failed');
    expect(
      readTaskMessages(project, task.id).some((m) =>
        m.content.startsWith('**Deploy carapa-board:** FAILED'),
      ),
    ).toBe(true);
  });

  test('a request older than 3 hours times out without polling', async () => {
    const task = await pendingTask(0);
    let polled = false;
    await Promise.all(
      await recoverPendingHostBuilds({
        groups: () => [group],
        now: () => 4 * HOUR,
        sleep: async () => {},
        callTool: async () => {
          polled = true;
          return { isError: false, stdout: succeeded };
        },
        notifyLifecycle: async () => {},
      }),
    );
    expect(polled).toBe(false);
    const saved = await getTask(task.id);
    expect(saved?.status).toBe('failed');
    expect(saved?.error).toContain('3 hours');
    expect(saved?.custom_values?.[DEPLOY_HOST_BUILD_KEY]).toBeUndefined();
  });
});

test('deploy_host_build is pipeline-owned', () => {
  expect(isPipelineOwnedValueKey(DEPLOY_HOST_BUILD_KEY)).toBe(true);
});

describe('commit-aware task deployment', () => {
  const commit = '0123456789abcdef0123456789abcdef01234567';

  test('shares an in-flight build and skips the commit after success', async () => {
    const git = spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue({
      isError: false,
      stdout: commit,
    } as any);
    try {
      const tasks = await Promise.all(
        [0, 1, 2].map(() =>
          createTask(taskFixture({ project_id: project, status: 'deploy' })),
        ),
      );
      let calls = 0;
      let release!: () => void;
      let queued!: () => void;
      const ready = new Promise<void>((resolve) => {
        queued = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const callTool = async (name: string) => {
        if (name === 'build_service') {
          calls++;
          return {
            isError: false,
            stdout: JSON.stringify({ status: 'queued', requestedAt: 'shared' }),
          };
        }
        queued();
        await gate;
        return { isError: false, stdout: succeeded };
      };
      const options = {
        skipMerge: true,
        notifyLifecycle: async () => {},
        hostBuild: { callTool, sleep: async () => {} },
      };
      const first = triggerDeploy(tasks[0]!, group, options);
      await ready;
      const second = triggerDeploy(tasks[1]!, group, options);
      while (
        !(await getTask(tasks[1]!.id))?.custom_values?.[DEPLOY_HOST_BUILD_KEY]
      )
        await Bun.sleep(1);
      expect(calls).toBe(1);
      release();
      await Promise.all([first, second]);
      expect((await getTask(tasks[0]!.id))?.completed_at).toBeTruthy();
      expect((await getTask(tasks[1]!.id))?.completed_at).toBeTruthy();
      await triggerDeploy(tasks[2]!, group, options);
      expect(calls).toBe(1);
      expect((await getTask(tasks[2]!.id))?.completed_at).toBeTruthy();
      expect(
        readTaskMessages(project, tasks[2]!.id).some((m) =>
          m.content.includes('Already built at 0123456; no build needed'),
        ),
      ).toBe(true);
    } finally {
      git.mockRestore();
    }
  });

  test('a failed build is retried at the same commit', async () => {
    const git = spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue({
      isError: false,
      stdout: commit,
    } as any);
    try {
      let calls = 0;
      const callTool = async (name: string) => {
        if (name === 'build_service') {
          calls++;
          return {
            isError: false,
            stdout: JSON.stringify({
              status: 'queued',
              requestedAt: `req-${calls}`,
            }),
          };
        }
        return {
          isError: false,
          stdout: JSON.stringify({
            state: calls === 1 ? 'failed' : 'succeeded',
            exitCode: calls === 1 ? 1 : 0,
          }),
        };
      };
      const options = {
        skipMerge: true,
        notifyLifecycle: async () => {},
        hostBuild: { callTool, sleep: async () => {} },
      };
      const first = await createTask(
        taskFixture({ project_id: project, status: 'deploy' }),
      );
      const second = await createTask(
        taskFixture({ project_id: project, status: 'deploy' }),
      );
      await triggerDeploy(first, group, options);
      await triggerDeploy(second, group, options);
      expect(calls).toBe(2);
      expect((await getTask(first.id))?.status).toBe('failed');
      expect((await getTask(second.id))?.completed_at).toBeTruthy();
    } finally {
      git.mockRestore();
    }
  });

  test('a failed rebuild of the last successful commit is retried', async () => {
    const otherCommit = 'abcdefabcdefabcdefabcdefabcdefabcdefabcd';
    const git = spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue({
      isError: false,
      stdout: otherCommit,
    } as any);
    try {
      await setDeployBuildCommit('carapa-board', commit);
      let started!: () => void;
      let finish!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const tasks = await Promise.all(
        [0, 1, 2].map(() =>
          createTask(taskFixture({ project_id: project, status: 'deploy' })),
        ),
      );
      const other = triggerDeploy(tasks[0]!, group, {
        skipMerge: true,
        notifyLifecycle: async () => {},
        buildService: async () => {
          started();
          await gate;
          return { isError: true, stdout: 'failed' };
        },
      });
      await ready;
      git.mockResolvedValue({ isError: false, stdout: commit } as any);
      let calls = 0;
      const options = {
        skipMerge: true,
        notifyLifecycle: async () => {},
        buildService: async () => {
          calls++;
          return { isError: true, stdout: 'failed' };
        },
      };
      await triggerDeploy(tasks[1]!, group, options);
      finish();
      await other;
      await triggerDeploy(tasks[2]!, group, options);
      expect(calls).toBe(2);
    } finally {
      git.mockRestore();
    }
  });

  test('recovery settles every card carrying a shared host receipt', async () => {
    const tasks = await Promise.all(
      [0, 1].map(() =>
        createTask(
          taskFixture({
            project_id: project,
            status: 'deploy',
            custom_values: {
              [DEPLOY_HOST_BUILD_KEY]: JSON.stringify({
                ...request,
                queuedAt: 1000,
                commit,
              }),
            },
          }),
        ),
      ),
    );
    let calls = 0;
    await Promise.all(
      await recoverPendingHostBuilds({
        groups: () => [group],
        now: () => 2000,
        sleep: async () => {},
        callTool: async (name) => {
          expect(name).toBe('build_service_status');
          calls++;
          return { isError: false, stdout: succeeded };
        },
        notifyLifecycle: async () => {},
      }),
    );
    expect(calls).toBe(1);
    for (const task of tasks) {
      expect((await getTask(task.id))?.completed_at).toBeTruthy();
      expect(
        (await getTask(task.id))?.custom_values?.[DEPLOY_HOST_BUILD_KEY],
      ).toBeUndefined();
    }
  });

  test('a deploy joins a host build while recovery is polling it', async () => {
    const git = spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue({
      isError: false,
      stdout: commit,
    } as any);
    try {
      const first = await createTask(
        taskFixture({
          project_id: project,
          status: 'deploy',
          custom_values: {
            [DEPLOY_HOST_BUILD_KEY]: JSON.stringify({
              ...request,
              queuedAt: Date.now(),
              commit,
            }),
          },
        }),
      );
      const second = await createTask(
        taskFixture({ project_id: project, status: 'deploy' }),
      );
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      let builds = 0;
      const callTool = async (name: string) => {
        if (name === 'build_service') {
          builds++;
          throw new Error('unexpected build');
        }
        started();
        await gate;
        return { isError: false, stdout: succeeded };
      };
      const resumed = await recoverPendingHostBuilds({
        groups: () => [group],
        sleep: async () => {},
        callTool,
        notifyLifecycle: async () => {},
      });
      await ready;
      const joined = triggerDeploy(second, group, {
        skipMerge: true,
        hostBuild: { callTool, sleep: async () => {} },
        notifyLifecycle: async () => {},
      });
      while (
        !(await getTask(second.id))?.custom_values?.[DEPLOY_HOST_BUILD_KEY]
      )
        await Bun.sleep(1);
      release();
      await Promise.all([...resumed, joined]);
      expect(builds).toBe(0);
      expect((await getTask(first.id))?.completed_at).toBeTruthy();
      expect((await getTask(second.id))?.completed_at).toBeTruthy();
    } finally {
      git.mockRestore();
    }
  });
});
