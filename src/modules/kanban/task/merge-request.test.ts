import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import fs from 'node:fs';
import {
  createImportedIssueTask,
  createTask,
  initDatabase,
} from '../../../db.js';
import { getGroupDir } from '../../../group-dir.js';
import { getSandboxClient } from '../../../lib/mcp-client.js';
import {
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../../state-manager.js';
import { taskFixture, truncateTestDb } from '../../../test-helpers.js';
import type { ProjectSettings, RegisteredGroup } from '../../../types.js';
import {
  commitProjectStageMigration,
  updateProjectSettingsWithAdmissionLock,
} from '../../../db.js';
import { getTaskMergeRequest } from '../db-kanban.js';
import { callIssueBoxTool } from '../issue-import.js';
import type { Task } from '../types.js';
import { pickAbWinner } from './ab-winner.js';
import { mergeBranchForDeploy } from './deploy.js';
import { mergeTaskForManualCompletion } from './manual-completion.js';
import { mergeTaskBranchWithResolution } from './merge-conflict-resolution.js';
import { MERGE_REQUEST_FAILED_PREFIX } from './merge-request-notices.js';
import { validateTaskMergeModeWrite } from '../merge-mode-settings.js';
import {
  entryEventParkedForMergeRequest,
  type MergeRequestDependencies,
} from './merge-request.js';

const folder = 'merge-request-test';
const jid = `${folder}@test`;
const REPOSITORY = 'https://gitlab.example.com/group/project';
const BRANCH = 'add-login-abc123';
const MR_URL = `${REPOSITORY}/-/merge_requests/7`;

let callTool: ReturnType<
  typeof spyOn<ReturnType<typeof getSandboxClient>, 'callTool'>
>;
const runGit = mock(async (..._args: unknown[]) => ({
  ok: true,
  output: '',
}));
const deps = {
  runGit: runGit as unknown as MergeRequestDependencies['runGit'],
  callCodeHost: callIssueBoxTool,
};
const mergeToDefault = mock(async () => ({ mergeOk: true, output: '' }));

type ToolResult = Awaited<
  ReturnType<ReturnType<typeof getSandboxClient>['callTool']>
>;
const toolResult = (stdout: string, isError = false) =>
  ({ stdout, stderr: '', exitCode: isError ? 1 : 0, isError }) as ToolResult;

let group: RegisteredGroup;

async function register(settings: ProjectSettings = {}) {
  await unregisterGroup(jid);
  group = {
    jid,
    name: 'Merge request test',
    folder,
    trigger: '@mr',
    added_at: new Date().toISOString(),
    settings: {
      repositoryUrl: REPOSITORY,
      defaultBranch: 'main',
      taskCheckoutMode: 'worktree',
      taskMergeMode: 'pull_request',
      ...settings,
    },
  };
  await registerGroup(jid, group);
}

async function branchTask(overrides: Partial<Task> = {}): Promise<Task> {
  return createTask(
    taskFixture({
      project_id: folder,
      title: 'Add login',
      description: 'Users can sign in.',
      status: 'in_progress',
      branch_name: BRANCH,
      ...overrides,
    }),
  );
}

const complete = (task: Task) =>
  mergeTaskBranchWithResolution(task, group, 'completion', {
    mergeTaskBranchToDefault: mergeToDefault as never,
    withProjectGitLock: ((_project: string, fn: () => unknown) =>
      fn()) as never,
    mergeRequest: deps,
  });

/** The `mr_create` calls, in order. */
const created = () =>
  callTool.mock.calls
    .map(([, args]) => args as Record<string, unknown>)
    .filter((args) => args.action === 'mr_create');

/** Web URL the code host reports for any issue it is asked about. */
let issueWeb = REPOSITORY;
/** Web URL the code host reports for a merge request it opens. */
let mergeRequestUrl = MR_URL;

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
});

beforeEach(async () => {
  await truncateTestDb();
  await register();
  runGit.mockClear();
  mergeToDefault.mockClear();
  issueWeb = REPOSITORY;
  mergeRequestUrl = MR_URL;
  callTool = spyOn(getSandboxClient(), 'callTool').mockImplementation((async (
    name: string,
    args: Record<string, unknown>,
  ) =>
    toolResult(
      name === 'sandbox_issues'
        ? JSON.stringify({
            iid: args.issue_number,
            web_url: `${issueWeb}/-/issues/${args.issue_number}`,
          })
        : JSON.stringify({ iid: 7, web_url: mergeRequestUrl, state: 'opened' }),
    )) as never);
});

afterEach(() => {
  callTool.mockRestore();
  delete process.env.CARAPA_BOARD_PUBLIC_ORIGINS;
});

afterAll(async () => {
  await unregisterGroup(jid);
  fs.rmSync(getGroupDir(folder), { recursive: true, force: true });
});

describe('PR/MR mode completion', () => {
  test('pushes the branch, opens the request once and records it', async () => {
    process.env.CARAPA_BOARD_PUBLIC_ORIGINS = 'https://board.example.com';
    const imported = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        title: 'Add login',
        description: 'Users can sign in. token=abc123',
        status: 'in_progress',
        branch_name: BRANCH,
      }),
      {
        provider: 'gitlab',
        repository: REPOSITORY,
        issueNumber: 42,
        issueUrl: `${REPOSITORY}/-/issues/42`,
      },
    ))!;

    const result = await complete(imported);

    expect(result).toMatchObject({
      mergeOk: false,
      failureKind: 'merge_request',
    });
    expect(result.output).toContain(
      `Waiting for merge request ${MR_URL} to be merged`,
    );
    expect(runGit).toHaveBeenCalledTimes(1);
    expect(runGit.mock.calls[0][1]).toBe(`push origin '${BRANCH}'`);
    expect(created()).toHaveLength(1);
    expect(created()[0]).toMatchObject({
      action: 'mr_create',
      source_branch: BRANCH,
      target_branch: 'main',
      title: 'Add login',
      git_repo: REPOSITORY,
    });
    const description = String(created()[0].description);
    expect(description).toContain('Users can sign in.');
    expect(description).not.toContain('abc123');
    expect(description).toContain(
      `Opened by Carapa for card https://board.example.com/board/${folder}?taskId=${imported.id}`,
    );
    expect(description).toContain('Closes #42');
    expect(await getTaskMergeRequest(imported.id)).toMatchObject({
      provider: 'gitlab',
      repository: REPOSITORY,
      mrNumber: 7,
      url: MR_URL,
      state: 'open',
      reworkRounds: 0,
    });
    expect(mergeToDefault).not.toHaveBeenCalled();
  });

  test('an ssh repository URL still matches the issue repository and a PAT in prose is redacted', async () => {
    await register({
      repositoryUrl: 'git@gitlab.example.com:group/project.git',
    });
    const imported = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        description: `Use ghp_${'a1B2'.repeat(6)} to log in`,
        status: 'in_progress',
        branch_name: BRANCH,
      }),
      {
        provider: 'gitlab',
        repository: REPOSITORY,
        issueNumber: 9,
        issueUrl: `${REPOSITORY}/-/issues/9`,
      },
    ))!;
    await complete(imported);
    const description = String(created()[0].description);
    expect(description).toContain('Closes #9');
    expect(description).not.toContain('ghp_');
  });

  test('refuses an open request that belongs to another repository, before pushing', async () => {
    const task = await branchTask();
    await complete(task);
    runGit.mockClear();
    await register({ repositoryUrl: 'https://gitlab.example.com/other/repo' });

    const result = await complete(task);

    expect(runGit).not.toHaveBeenCalled();
    expect(result.output).toContain('belongs to another repository');
  });

  test('manual completion publishes instead of merging', async () => {
    const task = await branchTask();
    const result = await mergeTaskForManualCompletion(task, group, {
      commitTaskBranch: (async () => true) as never,
      mergeTaskBranchToDefault: mergeToDefault as never,
      withProjectGitLock: ((_p: string, fn: () => unknown) => fn()) as never,
      acquireSharedCheckoutLease: (async () => ({
        release: async () => {},
      })) as never,
      mergeRequest: deps,
    });
    expect(result).toMatchObject({
      mergeOk: false,
      failureKind: 'merge_request',
    });
    expect(result.output).toContain(`Waiting for merge request ${MR_URL}`);
    expect(mergeToDefault).not.toHaveBeenCalled();
  });

  test('an A/B winner published as a request keeps its claim and is not restored', async () => {
    const task = await branchTask({ ab_parent_task_id: 'parent' });
    // The picked variant is merged with the experiment gate bypassed.
    await mergeTaskBranchWithResolution(
      task,
      group,
      'deploy',
      { mergeRequest: deps } as never,
      { bypassAbExperimentGate: true },
    );
    const parent = {
      id: 'parent',
      project_id: folder,
      ab_fork_commit: 'abc',
    } as Task;
    const winner = { ...task, status: 'completed' } as Task;
    const clearAbWinner = mock(async () => {});
    const updateTask = mock(async () => undefined);
    const result = await pickAbWinner(group, 'parent', winner.id, {
      drainQueue: () => {},
      getTask: (async (id: string) =>
        id === 'parent' ? parent : winner) as never,
      claimAbWinner: (async () => true) as never,
      clearAbWinner: clearAbWinner as never,
      updateTask: updateTask as never,
      mergeBranchForDeploy: (async (
        _t: unknown,
        _g: unknown,
        _s: unknown,
        _d: unknown,
        options: { onMergeRequest?: () => void },
      ) => {
        options.onMergeRequest?.();
        return false;
      }) as never,
    });
    expect(result.id).toBe('parent');
    expect(clearAbWinner).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  test('a failed publication keeps the A/B winner claimed and parked', async () => {
    runGit.mockResolvedValueOnce({ ok: false, output: 'rejected' });
    const task = await branchTask({ ab_parent_task_id: 'parent' });
    const parent = { id: 'parent', project_id: folder, ab_fork_commit: 'a' };
    const winner = { ...task, status: 'completed' } as Task;
    const clearAbWinner = mock(async () => {});
    const updateTask = mock(async () => undefined);
    await expect(
      pickAbWinner(group, 'parent', winner.id, {
        drainQueue: () => {},
        getTask: (async (id: string) =>
          id === 'parent' ? parent : winner) as never,
        claimAbWinner: (async () => true) as never,
        clearAbWinner: clearAbWinner as never,
        updateTask: updateTask as never,
        mergeBranchForDeploy: (async (
          _t: unknown,
          _g: unknown,
          _s: unknown,
          _d: unknown,
          options: { onMergeRequest?: () => void },
        ) => {
          options.onMergeRequest?.();
          return false;
        }) as never,
      }),
    ).rejects.toThrow('stays parked');
    expect(clearAbWinner).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  test('the A/B pick follows the merge outcome, not the mode it saw before the checkpoint', async () => {
    const task = await branchTask({ ab_parent_task_id: 'parent' });
    const parent = { id: 'parent', project_id: folder, ab_fork_commit: 'a' };
    const winner = { ...task, status: 'completed' } as Task;
    const local = {
      ...group,
      settings: { ...group.settings, taskMergeMode: 'local' as const },
    };
    const pick = async (route: 'published' | 'failed') => {
      const clearAbWinner = mock(async () => {});
      const outcome = pickAbWinner(local, 'parent', winner.id, {
        drainQueue: () => {},
        getTask: (async (id: string) =>
          id === 'parent' ? parent : winner) as never,
        claimAbWinner: (async () => true) as never,
        clearAbWinner: clearAbWinner as never,
        updateTask: (async () => undefined) as never,
        mergeBranchForDeploy: (async (
          _t: unknown,
          _g: unknown,
          _s: unknown,
          _d: unknown,
          options: { onMergeRequest?: () => void },
        ) => {
          if (route === 'published') options.onMergeRequest?.();
          return false;
        }) as never,
      });
      await expect(outcome).rejects.toThrow();
      return clearAbWinner;
    };
    expect(await pick('published')).not.toHaveBeenCalled();
    expect(await pick('failed')).toHaveBeenCalledTimes(1);
  });

  test('the picked A/B winner publishes on completion, an unpicked variant does not', async () => {
    const winner = await branchTask({ ab_parent_task_id: 'parent' });
    const other = await branchTask({
      ab_parent_task_id: 'parent',
      branch_name: 'other-variant',
    });
    const parent = await createTask(
      taskFixture({
        project_id: folder,
        status: 'backlog',
        ab_fork_commit: 'abc',
      }),
    );
    const { claimAbWinner } = await import('../db-kanban.js');
    await claimAbWinner(parent.id, winner.id);
    const asVariant = (t: Task) => ({ ...t, ab_parent_task_id: parent.id });

    const skipped = await complete(asVariant(other));
    expect(skipped).toMatchObject({ mergeOk: true, skipped: 'ab_variant' });
    expect(runGit).not.toHaveBeenCalled();

    const published = await complete(asVariant(winner));
    expect(published.failureKind).toBe('merge_request');
    expect(runGit).toHaveBeenCalledTimes(1);
  });

  test('manual completion parks, without pushing, when the checkout is unsafe or the commit fails', async () => {
    const task = await branchTask();
    const manual = (
      overrides: Partial<Parameters<typeof mergeTaskForManualCompletion>[2]>,
    ) =>
      mergeTaskForManualCompletion(task, group, {
        commitTaskBranch: (async () => true) as never,
        mergeTaskBranchToDefault: mergeToDefault as never,
        withProjectGitLock: ((_p: string, fn: () => unknown) => fn()) as never,
        acquireSharedCheckoutLease: (async () => ({
          release: async () => {},
        })) as never,
        mergeRequest: deps,
        ...overrides,
      });

    await register({ taskCheckoutMode: 'branch' });
    const unsafe = await manual({
      sharedCheckoutIsSafe: (async () => false) as never,
    });
    expect(unsafe.failureKind).toBe('merge_request');
    expect(unsafe.output.startsWith(MERGE_REQUEST_FAILED_PREFIX)).toBe(true);

    await register({ taskCheckoutMode: 'worktree' });
    const uncommitted = await manual({
      commitTaskBranch: (async () => false) as never,
    });
    expect(uncommitted.failureKind).toBe('merge_request');
    expect(runGit).not.toHaveBeenCalled();
    expect(mergeToDefault).not.toHaveBeenCalled();
  });

  test('the push and the request use the repository read at the start, and a path suffix is another repository', async () => {
    const seen: unknown[] = [];
    runGit.mockImplementationOnce(async (g: unknown) => {
      seen.push((g as RegisteredGroup).settings?.repositoryUrl);
      await register({
        repositoryUrl: 'https://gitlab.example.com/other/repo',
      });
      return { ok: true, output: '' };
    });
    const task = await branchTask();
    await complete(task);
    expect(seen).toEqual([REPOSITORY]);
    expect(created()[0].git_repo).toBe(REPOSITORY);
    expect((await getTaskMergeRequest(task.id))?.repository).toBe(
      'https://gitlab.example.com/group/project',
    );

    runGit.mockClear();
    await register({
      repositoryUrl: 'https://gitlab.example.com/division/group/project',
    });
    const refused = await complete(task);
    expect(runGit).not.toHaveBeenCalled();
    expect(refused.output).toContain('belongs to another repository');
  });

  test('servers that share a hostname but not a port are different repositories', async () => {
    await register({ repositoryUrl: 'https://git.example.com:8443/team/repo' });
    mergeRequestUrl =
      'https://git.example.com:8443/team/repo/-/merge_requests/7';
    const task = await branchTask();
    await complete(task);
    expect((await getTaskMergeRequest(task.id))?.repository).toBe(
      'https://git.example.com:8443/team/repo',
    );
    runGit.mockClear();
    await register({ repositoryUrl: 'https://git.example.com:9443/team/repo' });
    const refused = await complete(task);
    expect(runGit).not.toHaveBeenCalled();
    expect(refused.output).toContain('belongs to another repository');
  });

  test('Closes #n follows the issue the code host serves for the remote, and reuse follows the recorded remote and the host-reported server', async () => {
    const WEB = 'https://git.example.com:8443/team/repo';
    await register({ repositoryUrl: 'git@git.example.com:team/repo.git' });
    issueWeb = WEB;
    mergeRequestUrl = `${WEB}/-/merge_requests/7`;
    const issue = (repository: string, number: number) => ({
      provider: 'gitlab' as const,
      repository,
      issueNumber: number,
      issueUrl: `${repository}/-/issues/${number}`,
    });
    const served = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        status: 'in_progress',
        branch_name: BRANCH,
      }),
      issue(WEB, 5),
    ))!;
    const elsewhere = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        status: 'in_progress',
        branch_name: 'b-two-abc123',
      }),
      issue('https://git.example.com/team/repo', 6),
    ))!;
    await complete(served);
    await complete(elsewhere);
    // An ssh remote with a web server on 8443: the host's answer decides.
    expect(String(created()[0].description)).toContain('Closes #5');
    expect(String(created()[1].description)).not.toContain('Closes');
    expect(await getTaskMergeRequest(served.id)).toMatchObject({
      remote: 'ssh://git.example.com/team/repo',
      repository: WEB,
    });

    // Reuse: the same remote, or the https remote of the host-reported server.
    runGit.mockClear();
    for (const url of ['git@git.example.com:team/repo.git', WEB]) {
      await register({ repositoryUrl: url });
      expect((await complete(served)).output).toContain(
        'Waiting for merge request',
      );
    }
    expect(runGit).toHaveBeenCalledTimes(2);
    // Another server on the same hostname and path, another ssh port and a
    // different scheme are refused, port 443 included.
    runGit.mockClear();
    for (const url of [
      'https://git.example.com/team/repo',
      'https://git.example.com:9443/team/repo',
      'http://git.example.com:8443/team/repo',
      'ssh://git@git.example.com:2222/team/repo',
    ]) {
      await register({ repositoryUrl: url });
      expect((await complete(served)).output).toContain(
        'belongs to another repository',
      );
    }
    expect(runGit).not.toHaveBeenCalled();
  });

  test('Closes #n needs no lookup when the saved import is the https remote, and survives a failed lookup', async () => {
    const issue = {
      provider: 'gitlab' as const,
      repository: REPOSITORY,
      issueNumber: 11,
      issueUrl: `${REPOSITORY}/-/issues/11`,
    };
    const imported = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        status: 'in_progress',
        branch_name: BRANCH,
      }),
      issue,
    ))!;
    callTool.mockImplementation((async (name: string) => {
      if (name === 'sandbox_issues') throw new Error('transient');
      return toolResult(JSON.stringify({ iid: 7, web_url: MR_URL }));
    }) as never);
    await complete(imported);
    expect(String(created()[0].description)).toContain('Closes #11');
    expect(callTool.mock.calls.map(([name]) => name)).toEqual([
      'sandbox_code_host',
    ]);
  });

  test('an ssh remote with a failed lookup still opens the request, without the keyword', async () => {
    await register({
      repositoryUrl: 'git@gitlab.example.com:group/project.git',
    });
    const imported = (await createImportedIssueTask(
      taskFixture({
        project_id: folder,
        status: 'in_progress',
        branch_name: BRANCH,
      }),
      {
        provider: 'gitlab',
        repository: REPOSITORY,
        issueNumber: 12,
        issueUrl: `${REPOSITORY}/-/issues/12`,
      },
    ))!;
    callTool.mockImplementation((async (name: string) => {
      if (name === 'sandbox_issues') throw new Error('transient');
      return toolResult(JSON.stringify({ iid: 7, web_url: MR_URL }));
    }) as never);
    const result = await complete(imported);
    expect(String(created()[0].description)).not.toContain('Closes');
    expect(result.output).toContain('Waiting for merge request');
  });

  test('a stage-entry receipt of the parked visit is dropped by the drain, a later visit is not', async () => {
    const task = await branchTask();
    await complete(task);
    const request = (await getTaskMergeRequest(task.id))!;
    const before = new Date(Date.parse(request.createdAt) - 1000).toISOString();
    const after = new Date(Date.parse(request.createdAt) + 1000).toISOString();
    expect(
      await entryEventParkedForMergeRequest({
        taskId: task.id,
        createdAt: before,
      }),
    ).toBe(true);
    expect(
      await entryEventParkedForMergeRequest({
        taskId: task.id,
        createdAt: after,
      }),
    ).toBe(false);
    expect(
      await entryEventParkedForMergeRequest({
        taskId: 'nobody',
        createdAt: before,
      }),
    ).toBe(false);
  });

  test('overlapping completions of one card open a single request', async () => {
    const task = await branchTask();
    const results = await Promise.all([complete(task), complete(task)]);
    expect(created()).toHaveLength(1);
    for (const result of results) {
      expect(result.output).toContain(`Waiting for merge request ${MR_URL}`);
    }
  });

  test('redacts a GitLab token and bounds the title after redaction', async () => {
    process.env.PRMR_TEST_SECRET = 'abcdefgh';
    try {
      const task = await branchTask({
        title: `${'x'.repeat(247)}abcdefgh`,
        description: `token glpat-${'aB3dE6gH9jK2mN5pQ8sT'} here`,
      });
      await complete(task);
      expect(String(created()[0].description)).not.toContain('glpat-');
      const title = String(created()[0].title);
      expect(title).not.toContain('abcdefgh');
      expect([...title].length).toBeLessThanOrEqual(255);
    } finally {
      delete process.env.PRMR_TEST_SECRET;
    }
  });

  test('with an open request only pushes', async () => {
    const task = await branchTask();
    await complete(task);
    callTool.mockClear();
    runGit.mockClear();

    const again = await complete(task);

    expect(runGit).toHaveBeenCalledTimes(1);
    expect(callTool).not.toHaveBeenCalled();
    expect(again.output).toContain(`Waiting for merge request ${MR_URL}`);
  });

  test('a GitHub pull request is recorded from number and html_url', async () => {
    const task = await branchTask();
    callTool.mockResolvedValue(
      toolResult(
        JSON.stringify({
          number: 12,
          html_url: 'https://github.com/acme/app/pull/12',
          state: 'open',
        }),
      ),
    );
    await complete(task);
    expect(await getTaskMergeRequest(task.id)).toMatchObject({
      provider: 'github',
      // The identity is the one the host reported in its own URL.
      repository: 'https://github.com/acme/app',
      remote: 'https://gitlab.example.com/group/project',
      mrNumber: 12,
    });
  });

  test.each([
    [
      'push rejected',
      () =>
        runGit.mockResolvedValueOnce({
          ok: false,
          output: '! [rejected] (non-fast-forward)',
        }),
      'non-fast-forward',
    ],
    [
      'mr_create error',
      () => callTool.mockResolvedValueOnce(toolResult('boom', true)),
      'boom',
    ],
    [
      'token rejected',
      () =>
        callTool.mockResolvedValueOnce(
          toolResult('API error (HTTP 403): forbidden', true),
        ),
      'GitLab `api` / GitHub Pull requests: read & write',
    ],
    [
      'unknown tool',
      () =>
        callTool.mockRejectedValueOnce(
          new Error('Unknown tool: sandbox_code_host'),
        ),
      'ENABLE_GIT_HOST_WRITE',
    ],
    [
      'host validation failure',
      () =>
        callTool.mockResolvedValueOnce(
          toolResult(
            'API error (HTTP 422): No commits between main and x',
            true,
          ),
        ),
      'rejected the merge request as invalid',
    ],
    [
      'already exists',
      () =>
        callTool.mockResolvedValueOnce(
          toolResult('API error (HTTP 409): already exists', true),
        ),
      'link it by hand',
    ],
  ])(
    '%s parks with a notice and never merges locally',
    async (_n, arm, text) => {
      arm();
      const task = await branchTask();
      const result = await complete(task);

      expect(result).toMatchObject({
        mergeOk: false,
        failureKind: 'merge_request',
      });
      expect(result.output.startsWith(MERGE_REQUEST_FAILED_PREFIX)).toBe(true);
      expect(result.output).toContain(text);
      expect(mergeToDefault).not.toHaveBeenCalled();
      expect(await getTaskMergeRequest(task.id)).toBeUndefined();
    },
  );

  test('a checkpoint that cannot commit parks a PR/MR card without a stage-entry receipt', async () => {
    const task = await branchTask();
    const updateTask = mock(async () => undefined);
    const ready = await mergeBranchForDeploy(task, group, 'completion', {
      getTask: async () => task,
      updateTask: updateTask as never,
      commitTaskBranch: (async () => false) as never,
      appendTaskMessage: (() => undefined) as never,
      broadcast: () => {},
      mergeTaskBranchWithResolution: (async () => {
        throw new Error('must not merge');
      }) as never,
    });
    expect(ready).toBe(false);
    expect(updateTask).toHaveBeenCalledWith(
      task.id,
      {
        status: 'backlog',
        completed_at: null,
        merge_pending_at: expect.any(String),
      },
      { suppressStageEntryEvent: true },
    );
  });

  test('a PR/MR checkpoint failure is reported as the PR/MR park, so an A/B pick keeps the winner parked', async () => {
    const task = await branchTask({ ab_parent_task_id: 'parent' });
    const parent = { id: 'parent', project_id: folder, ab_fork_commit: 'a' };
    const winner = { ...task, status: 'completed' } as Task;
    const clearAbWinner = mock(async () => {});
    const updateTask = mock(async () => undefined);
    await expect(
      pickAbWinner(group, 'parent', winner.id, {
        drainQueue: () => {},
        getTask: (async (id: string) =>
          id === 'parent' ? parent : winner) as never,
        claimAbWinner: (async () => true) as never,
        clearAbWinner: clearAbWinner as never,
        updateTask: updateTask as never,
        mergeBranchForDeploy: ((
          t: Task,
          g: RegisteredGroup,
          src: never,
          _d: never,
          options: never,
        ) =>
          mergeBranchForDeploy(
            t,
            g,
            src,
            {
              getTask: async () => t,
              updateTask: (async () => undefined) as never,
              commitTaskBranch: (async () => false) as never,
              appendTaskMessage: (() => undefined) as never,
              broadcast: () => {},
              mergeTaskBranchWithResolution: (async () => {
                throw new Error('must not merge');
              }) as never,
            },
            options,
          )) as never,
      }),
    ).rejects.toThrow('stays parked');
    expect(clearAbWinner).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  test('mergeBranchForDeploy commits, parks the card in the initial stage and returns false', async () => {
    const task = await branchTask();
    const updateTask = mock(async () => undefined);
    const appendTaskMessage = mock((_project: string, message: unknown) => ({
      id: 'm1',
      ...(message as object),
    }));
    const commitTaskBranch = mock(async () => true);

    const ready = await mergeBranchForDeploy(task, group, 'completion', {
      getTask: async () => task,
      updateTask: updateTask as never,
      commitTaskBranch: commitTaskBranch as never,
      appendTaskMessage: appendTaskMessage as never,
      broadcast: () => {},
      mergeTaskBranchWithResolution: (t, g, source, _deps, options) =>
        mergeTaskBranchWithResolution(
          t,
          g,
          source,
          {
            mergeTaskBranchToDefault: mergeToDefault as never,
            withProjectGitLock: ((_p: string, fn: () => unknown) =>
              fn()) as never,
            mergeRequest: deps,
          },
          options,
        ),
    });

    expect(ready).toBe(false);
    expect(commitTaskBranch).toHaveBeenCalledTimes(1);
    // Parked without a stage-entry receipt, so a runOnEntry hook cannot start.
    expect(updateTask).toHaveBeenCalledWith(
      task.id,
      { status: 'backlog', completed_at: null },
      { suppressStageEntryEvent: true },
    );
    expect(appendTaskMessage.mock.calls[0][1]).toMatchObject({
      entry_type: 'system_notice',
      content: expect.stringContaining(
        `Waiting for merge request ${MR_URL} to be merged`,
      ),
    });
    expect(mergeToDefault).not.toHaveBeenCalled();
  });
});

describe('settings write boundary', () => {
  const invalid = JSON.stringify({
    taskMergeMode: 'pull_request',
    taskCheckoutMode: 'worktree',
    repositoryUrl: REPOSITORY,
    deployStage: 'completed',
  });

  test('both write functions refuse final settings that break PR/MR mode', async () => {
    await expect(
      updateProjectSettingsWithAdmissionLock(folder, invalid),
    ).rejects.toThrow('deploy stage');
    await expect(
      commitProjectStageMigration(folder, invalid, []),
    ).rejects.toThrow('deploy stage');
  });
});

describe('validateTaskMergeModeWrite', () => {
  const ok: ProjectSettings = {
    taskCheckoutMode: 'branch',
    repositoryUrl: REPOSITORY,
  };

  test('accepts a complete configuration and local mode', () => {
    expect(
      validateTaskMergeModeWrite(ok, { taskMergeMode: 'pull_request' }),
    ).toBeUndefined();
    expect(validateTaskMergeModeWrite({}, { taskMergeMode: 'local' })).toBe(
      undefined,
    );
  });

  test.each([
    ['shared checkout', { taskCheckoutMode: 'shared' }, 'taskCheckoutMode'],
    ['no repository URL', { repositoryUrl: '  ' }, 'repository URL'],
    ['a deploy service', { deployService: 'app' }, 'deploy service'],
    ['a deploy stage', { deployStage: 'completed' }, 'deploy stage'],
    ['an unknown value', { taskMergeMode: 'rebase' }, 'must be'],
  ])('refuses %s', (_name, patch, text) => {
    const error = validateTaskMergeModeWrite(ok, {
      taskMergeMode: 'pull_request',
      ...patch,
    });
    expect(error).toContain(text);
  });

  test('refuses a write that breaks an enabled mode', () => {
    const current = { ...ok, taskMergeMode: 'pull_request' as const };
    expect(
      validateTaskMergeModeWrite(current, { taskCheckoutMode: 'shared' }),
    ).toContain('taskCheckoutMode');
    expect(
      validateTaskMergeModeWrite(current, { deployService: 'x' }),
    ).toContain('deploy service');
    expect(
      validateTaskMergeModeWrite({}, { taskMergeMode: 'pull_request' }),
    ).toContain('taskCheckoutMode');
  });
});
