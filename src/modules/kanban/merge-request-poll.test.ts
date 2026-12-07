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
import { createTask, getTask, initDatabase } from '../../db.js';
import { getGroupDir } from '../../group-dir.js';
import { getSandboxClient } from '../../lib/mcp-client.js';
import { deleteProjectKeyIds } from '../projects/integration-keys.js';
import {
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../state-manager.js';
import { taskFixture, truncateTestDb } from '../../test-helpers.js';
import type { RegisteredGroup } from '../../types.js';
import { getUnmetDependencies } from '../../routes/_helpers.js';
import { readTaskMessages } from '../transcripts/transcript-store.js';
import {
  claimAbWinner,
  getTaskMergeRequest,
  incrementTaskMergeRequestReworkRounds,
  recordOpenTaskMergeRequest,
  setTaskMergeRequestState,
  updateTask,
} from './db-kanban.js';
import { runMergeRequestPoll } from './merge-request-poll.js';
import { forgetTokenOwners } from './merge-request-token-owners.js';
import { taskOutcomeEventData } from './task/objective-events.js';
import {
  claimTaskReset,
  releaseTaskExecutionClaim,
  splitFollowUpsFromHistory,
} from './task/pipeline.js';
import {
  getDoneStage,
  getFirstExecutableStage,
  getGroupStages,
  getInitialStage,
} from './stages.js';
import type { ApprovedMergeCompletionDependencies } from './task/review.js';

const folder = 'merge-request-poll-test';
const jid = `${folder}@test`;
const SHA = 'a'.repeat(40);
const SQUASH_SHA = 'b'.repeat(40);

const hosts = {
  gitlab: {
    repository: 'https://gitlab.example.com/group/project',
    url: 'https://gitlab.example.com/group/project/-/merge_requests/7',
  },
  github: {
    repository: 'https://github.com/owner/repo',
    url: 'https://github.com/owner/repo/pull/7',
  },
} as const;

type ToolResult = Awaited<
  ReturnType<ReturnType<typeof getSandboxClient>['callTool']>
>;
const toolResult = (stdout: string, isError = false) =>
  ({ stdout, stderr: '', exitCode: isError ? 1 : 0, isError }) as ToolResult;

let callTool: ReturnType<
  typeof spyOn<ReturnType<typeof getSandboxClient>, 'callTool'>
>;
let sandboxGit: ReturnType<
  typeof spyOn<ReturnType<typeof getSandboxClient>, 'sandboxGit'>
>;
/** What the code host answers to `mr_get`, or a thrown error text. */
let hostAnswer: Record<string, unknown> | string = {};
/** Pages `mr_comments` answers, in order; later pages are empty. */
let commentPages: Record<string, unknown>[] = [];
const BOT_ID = 900;
/** What `whoami` answers: the token owner. */
let tokenOwnerId = BOT_ID;
/** When set, `whoami` answers only after this promise resolves. */
let whoamiGate: Promise<void> | undefined;
let permissionAnswer: Record<string, unknown> | string | Error;

const broadcast = mock((..._args: unknown[]) => {});
const publishEvent = mock((..._args: unknown[]) => Promise.resolve(undefined));
const notifyEntityLifecycle = mock((..._args: unknown[]) =>
  Promise.resolve(undefined),
);
const completion = {
  broadcast,
  publishEvent,
  notifyEntityLifecycle,
  triggerDeploy: mock(async () => {}),
  resolveBrainUrl: () => 'http://brain.test',
  resolveBrainContainer: () => 'brain',
} as unknown as ApprovedMergeCompletionDependencies;

let group: RegisteredGroup;

async function register(provider: keyof typeof hosts, mode = 'pull_request') {
  await unregisterGroup(jid);
  group = {
    jid,
    name: 'Merge request poll test',
    folder,
    trigger: '@mr',
    added_at: new Date().toISOString(),
    settings: {
      repositoryUrl: hosts[provider].repository,
      defaultBranch: 'main',
      taskCheckoutMode: 'worktree',
      taskMergeMode: mode as 'pull_request',
    },
  };
  await registerGroup(jid, group);
}

/** A card parked in the initial stage with an open request of `provider`. */
async function parkedCard(provider: keyof typeof hosts, status?: string) {
  await register(provider);
  const task = await createTask(
    taskFixture({
      project_id: folder,
      status: status ?? getInitialStage(getGroupStages(group))!.id,
      branch_name: 'add-login-abc123',
    }),
  );
  await recordOpenTaskMergeRequest({
    taskId: task.id,
    provider,
    repository: hosts[provider].repository,
    remote: hosts[provider].repository,
    mrNumber: 7,
    url: hosts[provider].url,
    createdAt: new Date().toISOString(),
  });
  return task;
}

const doneStageId = () => getDoneStage(getGroupStages(group))!.id;
const completedEvents = () =>
  broadcast.mock.calls.filter(
    ([event]) => (event as { type?: string }).type === 'task_completed',
  );
const mrGets = () =>
  callTool.mock.calls.filter(
    ([, args]) => (args as Record<string, unknown>).action === 'mr_get',
  );

const mrCommentCalls = () =>
  callTool.mock.calls.filter(
    ([, args]) => (args as Record<string, unknown>).action === 'mr_comments',
  );
const reworkStageId = () => getFirstExecutableStage(getGroupStages(group))!.id;
const taskMessages = (taskId: string, type: string) =>
  readTaskMessages(folder, taskId).filter(
    (message) => message.entry_type === type,
  );

/** A GitLab discussion holding one note. */
const gitlabNote = (id: number, note: Record<string, unknown> = {}) => ({
  notes: [
    {
      id,
      author: { id: 5, username: 'reviewer' },
      body: `note ${id}`,
      type: null,
      system: false,
      ...note,
    },
  ],
});
const diffNote = (id: number, note: Record<string, unknown> = {}) =>
  gitlabNote(id, {
    type: 'DiffNote',
    resolvable: true,
    resolved: false,
    position: { new_path: 'src/app.ts', new_line: 12 },
    ...note,
  });
const githubComment = (id: number, comment: Record<string, unknown> = {}) => ({
  id,
  user: { id: 5, login: 'reviewer' },
  body: `comment ${id}`,
  ...comment,
});

const noGithub = { issue_comments: [], review_comments: [], reviews: [] };

/** Poll once so the cursor holds `before`, then once more with `after`. */
async function pollWith(
  task: { id: string },
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  commentPages = [before];
  await runMergeRequestPoll(completion);
  commentPages = [after];
  await runMergeRequestPoll(completion);
  return getTask(task.id);
}

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
});

beforeEach(async () => {
  await truncateTestDb();
  hostAnswer = {};
  commentPages = [];
  tokenOwnerId = BOT_ID;
  forgetTokenOwners();
  whoamiGate = undefined;
  permissionAnswer = { permission: 'write', access_level: 30, state: 'active' };
  broadcast.mockClear();
  publishEvent.mockClear();
  notifyEntityLifecycle.mockClear();
  callTool = spyOn(getSandboxClient(), 'callTool').mockImplementation((async (
    _name: string,
    args: Record<string, unknown>,
  ) => {
    if (args.action === 'whoami') {
      const owner = tokenOwnerId;
      await whoamiGate;
      return toolResult(JSON.stringify({ id: owner }));
    }
    if (args.action === 'mr_comments') {
      const empty = {
        discussions: [],
        issue_comments: [],
        review_comments: [],
        reviews: [],
      };
      return toolResult(
        JSON.stringify(commentPages[(args.page as number) - 1] ?? empty),
      );
    }
    if (args.action === 'author_permission') {
      if (permissionAnswer instanceof Error) throw permissionAnswer;
      if (typeof permissionAnswer === 'string')
        return toolResult(permissionAnswer, true);
      return toolResult(JSON.stringify(permissionAnswer));
    }
    if (args.action !== 'mr_get') return toolResult('');
    if (typeof hostAnswer === 'string') return toolResult(hostAnswer, true);
    return toolResult(JSON.stringify(hostAnswer));
  }) as never);
  sandboxGit = spyOn(getSandboxClient(), 'sandboxGit').mockResolvedValue(
    toolResult('') as never,
  );
});

afterEach(() => {
  callTool.mockRestore();
  sandboxGit.mockRestore();
});

afterAll(async () => {
  await unregisterGroup(jid);
  fs.rmSync(getGroupDir(folder), { recursive: true, force: true });
});

describe('merge request poll', () => {
  test('a merged GitLab request moves the parked card to done once', async () => {
    const task = await parkedCard('gitlab');
    hostAnswer = {
      state: 'merged',
      merge_commit_sha: SHA,
      squash_commit_sha: SQUASH_SHA,
    };

    await runMergeRequestPoll(completion);
    await runMergeRequestPoll(completion);

    const done = await getTask(task.id);
    expect(done).toMatchObject({ status: doneStageId(), merge_commit: SHA });
    expect(done?.branch_name).toBeNull();
    expect((await getTaskMergeRequest(task.id))?.state).toBe('merged');
    expect(completedEvents()).toHaveLength(1);
    expect(publishEvent).toHaveBeenCalledTimes(1);
    expect(publishEvent.mock.calls[0][1]).toMatchObject({
      type: 'task_completed',
      task_id: task.id,
    });
    expect(mrGets()).toHaveLength(1);
    expect(
      sandboxGit.mock.calls.some(([, args]) =>
        String(args).includes('branch -D add-login-abc123'),
      ),
    ).toBe(true);
  });

  test('a merged GitHub request falls back to the squash commit, then to none', async () => {
    const task = await parkedCard('github');
    hostAnswer = {
      state: 'closed',
      merged: true,
      squash_commit_sha: SQUASH_SHA,
    };

    await runMergeRequestPoll(completion);

    expect(await getTask(task.id)).toMatchObject({
      status: doneStageId(),
      merge_commit: SQUASH_SHA,
    });
    expect(completedEvents()).toHaveLength(1);

    const bare = await parkedCard('github');
    hostAnswer = { state: 'closed', merged: true };
    await runMergeRequestPoll(completion);
    expect(await getTask(bare.id)).toMatchObject({
      status: doneStageId(),
      merge_commit: null,
    });
    // The host's merge still counts as a merged outcome without a commit.
    expect((await taskOutcomeEventData(bare.id, 'task_completed')).merged).toBe(
      true,
    );
  });

  test('a request closed without merging posts a notice and leaves the card', async () => {
    const task = await parkedCard('github');
    const parked = task.status;
    hostAnswer = { state: 'closed', merged: false };

    await runMergeRequestPoll(completion);
    await runMergeRequestPoll(completion);

    expect((await getTask(task.id))?.status).toBe(parked);
    expect((await getTaskMergeRequest(task.id))?.state).toBe('closed');
    const notices = readTaskMessages(folder, task.id).filter((message) =>
      message.content.includes(
        `Merge request ${hosts.github.url} was closed without merging`,
      ),
    );
    expect(notices).toHaveLength(1);
    expect(completedEvents()).toHaveLength(0);
    expect(mrGets()).toHaveLength(1);
  });

  test('an open request changes nothing', async () => {
    const task = await parkedCard('gitlab');
    hostAnswer = { state: 'opened' };

    await runMergeRequestPoll(completion);

    expect((await getTask(task.id))?.status).toBe(task.status);
    expect((await getTaskMergeRequest(task.id))?.state).toBe('open');
    expect(completedEvents()).toHaveLength(0);
  });

  test('a card that is not parked is skipped', async () => {
    const task = await parkedCard('gitlab', 'in_progress');
    hostAnswer = { state: 'merged', merge_commit_sha: SHA };

    await runMergeRequestPoll(completion);

    expect(mrGets()).toHaveLength(0);
    expect((await getTask(task.id))?.status).toBe('in_progress');
    expect((await getTaskMergeRequest(task.id))?.state).toBe('open');
  });

  test('a merged row with a card that did not move is completed without asking the host', async () => {
    const task = await parkedCard('gitlab');
    await updateTask(task.id, { merge_commit: SHA });
    await setTaskMergeRequestState(task.id, 'merged');

    await runMergeRequestPoll(completion);

    expect(mrGets()).toHaveLength(0);
    expect(await getTask(task.id)).toMatchObject({
      status: doneStageId(),
      merge_commit: SHA,
    });
    expect(completedEvents()).toHaveLength(1);
  });

  test('a card claimed by a run or reset is not touched until released', async () => {
    const task = await parkedCard('gitlab');
    hostAnswer = { state: 'merged', merge_commit_sha: SHA };
    const claim = claimTaskReset(task.id, folder)!;

    await runMergeRequestPoll(completion);

    expect((await getTask(task.id))?.status).toBe(task.status);
    expect(sandboxGit).not.toHaveBeenCalled();
    releaseTaskExecutionClaim(task.id, claim);
    // The row is already merged, so the next tick finishes the card.
    await runMergeRequestPoll(completion);
    expect((await getTask(task.id))?.status).toBe(doneStageId());
  });

  test('a project back in local mode keeps its open request untouched', async () => {
    const task = await parkedCard('gitlab');
    await register('gitlab', 'local');
    hostAnswer = { state: 'merged', merge_commit_sha: SHA };

    await runMergeRequestPoll(completion);

    expect(mrGets()).toHaveLength(0);
    expect((await getTaskMergeRequest(task.id))?.state).toBe('open');
  });

  describe('A/B experiment winner', () => {
    /** An experiment parent plus a parked variant card with an open request. */
    async function parkedWinner() {
      await register('gitlab');
      const parent = await createTask(
        taskFixture({
          project_id: folder,
          status: 'in_progress',
          ab_variants: ['a', 'b'],
          abVariants: ['a', 'b'],
        } as never),
      );
      const variant = await createTask(
        taskFixture({
          project_id: folder,
          status: getInitialStage(getGroupStages(group))!.id,
          branch_name: 'winner-branch-abc123',
          ab_parent_task_id: parent.id,
          abParentTaskId: parent.id,
        } as never),
      );
      await recordOpenTaskMergeRequest({
        taskId: variant.id,
        provider: 'gitlab',
        repository: hosts.gitlab.repository,
        remote: hosts.gitlab.repository,
        mrNumber: 7,
        url: hosts.gitlab.url,
        createdAt: new Date().toISOString(),
      });
      return { parent, variant };
    }

    test('a merged winner request completes the experiment parent in the same tick', async () => {
      const { parent, variant } = await parkedWinner();
      await claimAbWinner(parent.id, variant.id);
      const dependent = await createTask(
        taskFixture({
          project_id: folder,
          status: 'backlog',
          depends_on_ids: [parent.id],
        }),
      );
      expect(await getUnmetDependencies(dependent)).toEqual([parent.id]);
      hostAnswer = { state: 'merged', merge_commit_sha: SHA };

      await runMergeRequestPoll(completion);

      expect(await getTask(variant.id)).toMatchObject({
        status: doneStageId(),
        merge_commit: SHA,
      });
      const doneParent = await getTask(parent.id);
      expect(doneParent?.status).toBe(doneStageId());
      expect(doneParent?.completed_at).toBeTruthy();
      expect(doneParent?.ab_winner_task_id).toBe(variant.id);
      // The parent's dependents are released.
      expect(await getUnmetDependencies(dependent)).toEqual([]);
      // Websocket `task_completed` for the variant and for the parent.
      expect(
        completedEvents().map(
          ([event]) =>
            (event as { payload: { task_id: string } }).payload.task_id,
        ),
      ).toEqual([variant.id, parent.id]);
      // The Brain `ab_winner` event names the winner and its parent.
      const abEvents = publishEvent.mock.calls.filter(
        ([, event]) =>
          (event as { data?: { ab_winner?: boolean } }).data?.ab_winner ===
          true,
      );
      expect(abEvents).toHaveLength(1);
      expect(abEvents[0][1]).toMatchObject({
        type: 'task_completed',
        task_id: variant.id,
        data: { ab_winner: true, ab_parent_task_id: parent.id },
      });
    });

    test('a merged request of a non-winner variant leaves the parent open', async () => {
      const { parent, variant } = await parkedWinner();
      const other = await createTask(
        taskFixture({
          project_id: folder,
          status: doneStageId(),
          ab_parent_task_id: parent.id,
          abParentTaskId: parent.id,
        } as never),
      );
      // The claim points at the other variant, not at the merged one.
      await claimAbWinner(parent.id, other.id);
      hostAnswer = { state: 'merged', merge_commit_sha: SHA };

      await runMergeRequestPoll(completion);

      expect((await getTask(variant.id))?.status).toBe(doneStageId());
      expect((await getTask(parent.id))?.status).toBe('in_progress');
      expect(completedEvents()).toHaveLength(1);
      expect(
        publishEvent.mock.calls.some(
          ([, event]) =>
            (event as { data?: { ab_winner?: boolean } }).data?.ab_winner ===
            true,
        ),
      ).toBe(false);
    });

    test('a merged row whose card already reached done still completes the parent on a later tick', async () => {
      const { parent, variant } = await parkedWinner();
      await claimAbWinner(parent.id, variant.id);
      // Crash state: the row is merged and the variant completed (an A/B
      // variant keeps its branch), but the parent transition never ran.
      await updateTask(variant.id, {
        status: doneStageId(),
        merge_commit: SHA,
        completed_at: new Date().toISOString(),
      });
      await setTaskMergeRequestState(variant.id, 'merged');
      hostAnswer = { state: 'merged', merge_commit_sha: SHA };

      await runMergeRequestPoll(completion);

      // The card is not parked, so the host is not asked again.
      expect(mrGets()).toHaveLength(0);
      expect((await getTask(parent.id))?.status).toBe(doneStageId());
      const abEvents = () =>
        publishEvent.mock.calls.filter(
          ([, event]) =>
            (event as { data?: { ab_winner?: boolean } }).data?.ab_winner ===
            true,
        );
      expect(abEvents()).toHaveLength(1);

      // Idempotent: the next tick neither moves the parent again nor repeats
      // the winner event.
      await runMergeRequestPoll(completion);
      expect((await getTask(parent.id))?.status).toBe(doneStageId());
      expect(abEvents()).toHaveLength(1);
    });
  });

  describe('review comments', () => {
    test('only writers can send comments to the next run or trigger rework', async () => {
      for (const answer of [
        { permission: 'read' },
        { permission: 'none' },
        '403',
        '404',
        new Error('lookup failed'),
      ]) {
        const task = await parkedCard('github');
        permissionAnswer = answer;
        await pollWith(task, noGithub, {
          ...noGithub,
          issue_comments: [
            githubComment(1, { body: '/rework reader secret' }),
            githubComment(2),
          ],
        });
        expect((await getTask(task.id))?.status).toBe(task.status);
        expect(taskMessages(task.id, 'external_comment')).toHaveLength(0);
        expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(0);
        expect(
          splitFollowUpsFromHistory(
            readTaskMessages(folder, task.id),
          ).newUserMessages.some((message) =>
            message.content.includes('reader secret'),
          ),
        ).toBe(false);
        expect(
          (await getTaskMergeRequest(task.id))?.commentCursor?.issue_comments,
        ).toEqual(['1', '2']);
      }
    });

    test('bots and missing identities are skipped, and author permissions are cached per poll', async () => {
      const task = await parkedCard('github');
      await pollWith(task, noGithub, {
        ...noGithub,
        issue_comments: [
          githubComment(1, {
            user: { id: 8, login: 'robot[bot]' },
            body: '/rework',
          }),
          githubComment(2, { user: { login: 'missing' }, body: '/rework' }),
          githubComment(3),
          githubComment(4),
        ],
      });
      expect((await getTask(task.id))?.status).toBe(task.status);
      expect(taskMessages(task.id, 'external_comment')).toHaveLength(2);
      expect(
        callTool.mock.calls.filter(
          ([, args]) =>
            (args as Record<string, unknown>).action === 'author_permission',
        ),
      ).toHaveLength(1);
    });

    test('GitLab access-token bots cannot store comments or trigger rework', async () => {
      const task = await parkedCard('gitlab');
      await pollWith(
        task,
        { discussions: [] },
        {
          discussions: [
            gitlabNote(1, {
              author: { id: 8, username: 'project_123_bot_abcdef' },
              body: '/rework bot request',
            }),
            diffNote(2, {
              author: { id: 9, username: 'group_456_bot_abcdef' },
              body: 'bot line comment',
            }),
          ],
        },
      );
      expect((await getTask(task.id))?.status).toBe(task.status);
      expect(taskMessages(task.id, 'external_comment')).toHaveLength(0);
      expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(0);
      expect(
        splitFollowUpsFromHistory(readTaskMessages(folder, task.id))
          .newUserMessages,
      ).toHaveLength(0);
      expect(
        (await getTaskMergeRequest(task.id))?.commentCursor?.notes,
      ).toEqual(['1', '2']);
      expect(
        callTool.mock.calls.filter(
          ([, args]) =>
            (args as Record<string, unknown>).action === 'author_permission',
        ),
      ).toHaveLength(0);
    });

    test('GitLab requires an active member with developer access', async () => {
      for (const answer of [
        { access_level: 20, state: 'active' },
        { access_level: 30, state: 'blocked' },
      ]) {
        const task = await parkedCard('gitlab');
        permissionAnswer = answer;
        await pollWith(
          task,
          { discussions: [] },
          { discussions: [diffNote(1)] },
        );
        expect((await getTask(task.id))?.status).toBe(task.status);
        expect(taskMessages(task.id, 'external_comment')).toHaveLength(0);
      }
    });
    test('the first poll only records what is already there', async () => {
      const task = await parkedCard('gitlab');
      commentPages = [{ discussions: [diffNote(1), gitlabNote(2)] }];

      await runMergeRequestPoll(completion);

      expect((await getTask(task.id))?.status).toBe(task.status);
      expect(taskMessages(task.id, 'external_comment')).toHaveLength(0);
      expect((await getTaskMergeRequest(task.id))?.commentCursor).toEqual({
        notes: ['1', '2'],
      });
    });

    test('a new GitLab line comment sends the card back to coding once', async () => {
      const task = await parkedCard('gitlab');
      const after = await pollWith(
        task,
        { discussions: [] },
        { discussions: [diffNote(3, { body: 'rename this' })] },
      );

      expect(after?.status).toBe(reworkStageId());
      const [prompt] = taskMessages(task.id, 'stage_prompt');
      expect(prompt.target_stage).toBe(reworkStageId());
      expect(prompt.content).toContain(
        `The merge request ${hosts.gitlab.url} received change requests:`,
      );
      expect(prompt.content).toContain('reviewer on `src/app.ts:12`');
      expect(prompt.content).toContain('rename this');
      expect(taskMessages(task.id, 'external_comment')[0].id).toBe(
        'gitlab-mr-note-3',
      );
      expect((await getTaskMergeRequest(task.id))?.reworkRounds).toBe(1);

      // Parked again, the same comment does not trigger a second round.
      await updateTask(task.id, { status: task.status });
      await runMergeRequestPoll(completion);
      expect((await getTask(task.id))?.status).toBe(task.status);
      expect((await getTaskMergeRequest(task.id))?.reworkRounds).toBe(1);
      expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(1);
    });

    test('GitHub change requests, line comments and /rework trigger', async () => {
      const triggers: Record<string, unknown>[] = [
        {
          reviews: [githubComment(1, { state: 'CHANGES_REQUESTED', body: '' })],
        },
        { review_comments: [githubComment(2, { path: 'a.ts', line: 3 })] },
        { issue_comments: [githubComment(3, { body: '  /ReWork please' })] },
      ];
      for (const trigger of triggers) {
        const task = await parkedCard('github');
        const after = await pollWith(task, noGithub, {
          ...noGithub,
          ...trigger,
        });
        expect(after?.status).toBe(reworkStageId());
        expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(1);
        expect(taskMessages(task.id, 'external_comment')).toHaveLength(1);
      }
    });

    test('a plain comment is stored but does not move the card', async () => {
      const task = await parkedCard('github');
      const after = await pollWith(task, noGithub, {
        ...noGithub,
        issue_comments: [githubComment(4, { body: 'looks fine' })],
        reviews: [
          githubComment(5, { state: 'COMMENTED', body: 'ok' }),
          githubComment(6, { state: 'APPROVED', body: '' }),
        ],
      });

      expect(after?.status).toBe(task.status);
      const stored = taskMessages(task.id, 'external_comment');
      expect(stored).toHaveLength(3);
      expect(stored[2].content).toContain('review (approved)');
      expect(stored[2].content).toContain('(no text)');
      expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(0);
    });

    test('the token owner, system notes and resolved diff notes do not trigger', async () => {
      const task = await parkedCard('gitlab');
      const after = await pollWith(
        task,
        { discussions: [] },
        {
          discussions: [
            diffNote(1, { author: { id: BOT_ID, username: 'bot' } }),
            diffNote(2, { system: true }),
            diffNote(3, { resolved: true }),
            gitlabNote(4, { body: '/rework', author: { id: BOT_ID } }),
          ],
        },
      );

      expect(after?.status).toBe(task.status);
      expect(
        taskMessages(task.id, 'external_comment').map((m) => m.id),
      ).toEqual(['gitlab-mr-note-3']);
    });

    test('the token owner is asked once until a Board edit drops it', async () => {
      const task = await parkedCard('gitlab');
      const whoamis = () =>
        callTool.mock.calls.filter(
          ([, args]) => (args as Record<string, unknown>).action === 'whoami',
        );
      commentPages = [{ discussions: [] }];
      await runMergeRequestPoll(completion);
      await runMergeRequestPoll(completion);
      expect(whoamis()).toHaveLength(1);

      tokenOwnerId = 5;
      forgetTokenOwners();
      commentPages = [
        {
          discussions: [
            gitlabNote(7, { body: '/rework', author: { id: BOT_ID } }),
          ],
        },
      ];
      await runMergeRequestPoll(completion);

      expect(whoamis()).toHaveLength(2);
      expect((await getTask(task.id))?.status).toBe(reworkStageId());
    });

    test('a box move or released keys make the owner be asked again', async () => {
      await parkedCard('gitlab');
      const whoamis = () =>
        callTool.mock.calls.filter(
          ([, args]) => (args as Record<string, unknown>).action === 'whoami',
        );
      await runMergeRequestPoll(completion);
      expect(whoamis()).toHaveLength(1);

      group.settings = { ...group.settings, boxId: 'other-box' };
      await registerGroup(jid, group);
      await runMergeRequestPoll(completion);
      expect(whoamis()).toHaveLength(2);

      await deleteProjectKeyIds([]);
      await runMergeRequestPoll(completion);
      expect(whoamis()).toHaveLength(3);
    });

    test('a lookup that overlaps an account change is discarded', async () => {
      const task = await parkedCard('gitlab');
      commentPages = [{ discussions: [] }];
      await runMergeRequestPoll(completion);
      forgetTokenOwners();
      const cursorBefore = (await getTaskMergeRequest(task.id))?.commentCursor;
      commentPages = [
        {
          discussions: [
            gitlabNote(8, { body: '/rework', author: { id: BOT_ID } }),
          ],
        },
      ];
      let release!: () => void;
      whoamiGate = new Promise<void>((resolve) => (release = resolve));

      // The old account answers while the account is being replaced.
      const inFlight = runMergeRequestPoll(completion);
      await Bun.sleep(20);
      forgetTokenOwners();
      tokenOwnerId = 5;
      release();
      await inFlight;
      whoamiGate = undefined;

      expect((await getTask(task.id))?.status).toBe(task.status);
      expect((await getTaskMergeRequest(task.id))?.commentCursor).toEqual(
        cursorBefore,
      );
      expect(taskMessages(task.id, 'external_comment')).toHaveLength(0);

      // The next tick asks the new account, whose reviewer is the old owner.
      await runMergeRequestPoll(completion);
      expect((await getTask(task.id))?.status).toBe(reworkStageId());
    });

    test('a comment posted after the request opened counts on the first poll', async () => {
      const task = await parkedCard('gitlab');
      const before = new Date(Date.now() - 60_000).toISOString();
      const after = new Date(Date.now() + 60_000).toISOString();
      commentPages = [
        {
          discussions: [
            gitlabNote(1, { body: '/rework', created_at: before }),
            gitlabNote(2, { body: '/rework', created_at: after }),
          ],
        },
      ];

      await runMergeRequestPoll(completion);

      expect((await getTask(task.id))?.status).toBe(reworkStageId());
      expect(
        taskMessages(task.id, 'external_comment').map((m) => m.id),
      ).toEqual(['gitlab-mr-note-2']);
    });

    test('after five rework rounds a notice replaces the move', async () => {
      const task = await parkedCard('gitlab');
      for (let round = 0; round < 5; round += 1) {
        await incrementTaskMergeRequestReworkRounds(task.id);
      }
      const after = await pollWith(
        task,
        { discussions: [] },
        { discussions: [gitlabNote(6, { body: '/rework' })] },
      );

      expect(after?.status).toBe(task.status);
      expect(taskMessages(task.id, 'stage_prompt')).toHaveLength(0);
      expect(taskMessages(task.id, 'external_comment')).toHaveLength(1);
      expect(
        readTaskMessages(folder, task.id).filter((message) =>
          message.content.includes(
            `Rework limit reached for ${hosts.gitlab.url}`,
          ),
        ),
      ).toHaveLength(1);
      expect((await getTaskMergeRequest(task.id))?.reworkRounds).toBe(5);
    });

    test('paging continues while a page is full and stops at a short one', async () => {
      const task = await parkedCard('gitlab');
      commentPages = [
        {
          discussions: Array.from({ length: 100 }, (_, i) => gitlabNote(i + 1)),
        },
        { discussions: [gitlabNote(101)] },
        { discussions: [gitlabNote(102)] },
      ];

      await runMergeRequestPoll(completion);

      expect(mrCommentCalls()).toHaveLength(2);
      expect(
        (await getTaskMergeRequest(task.id))?.commentCursor?.notes,
      ).toHaveLength(101);
    });
  });

  // Last: the back-off it leaves stays for the folder until the process ends.
  test('a 401 backs the project off and never changes the card', async () => {
    const task = await parkedCard('gitlab');
    hostAnswer = 'API error (HTTP 401): bad credentials';

    await runMergeRequestPoll(completion);
    await runMergeRequestPoll(completion);

    expect(mrGets()).toHaveLength(1);
    expect((await getTask(task.id))?.status).toBe(task.status);
    expect((await getTaskMergeRequest(task.id))?.state).toBe('open');
  });
});
