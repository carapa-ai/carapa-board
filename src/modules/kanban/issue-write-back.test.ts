import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import fs from 'node:fs';
import {
  createImportedIssueTask,
  createTask,
  initDatabase,
  updateTask,
} from '../../db.js';
import { getGroupDir } from '../../group-dir.js';
import { getSandboxClient } from '../../lib/mcp-client.js';
import {
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../state-manager.js';
import { taskFixture, truncateTestDb } from '../../test-helpers.js';
import type { ProjectSettings } from '../../types.js';
import {
  getExternalIssueImportByTaskId,
  recordOpenTaskMergeRequest,
  setTaskMergeRequestState,
} from './db-kanban.js';
import { writeBackImportedIssue } from './issue-write-back.js';

const folder = 'issue-write-back-test';
const jid = `${folder}@test`;
const MERGE_SHA = 'abcdef1234567890abcdef1234567890abcdef12';

let callTool: ReturnType<
  typeof spyOn<ReturnType<typeof getSandboxClient>, 'callTool'>
>;

async function registerProject(settings: ProjectSettings = {}) {
  await unregisterGroup(jid);
  await registerGroup(jid, {
    jid,
    name: 'Issue write-back test',
    folder,
    trigger: '@write-back',
    added_at: new Date().toISOString(),
    settings: {
      repositoryUrl: 'https://gitlab.example.com/group/project',
      issueImportEnabled: true,
      issueWriteBack: 'comment',
      defaultBranch: 'main',
      ...settings,
    },
  });
}

async function importedTask(
  { status = 'completed', mergeCommit = MERGE_SHA as string | null } = {},
  issueNumber = 42,
): Promise<string> {
  const task = await createImportedIssueTask(
    taskFixture({ project_id: folder, status }),
    {
      provider: 'gitlab',
      repository: 'https://gitlab.example.com/group/project',
      issueNumber,
      issueUrl: `https://gitlab.example.com/group/project/-/issues/${issueNumber}`,
    },
  );
  // Import creation does not take a merge commit; a merge records it later.
  if (mergeCommit) await updateTask(task!.id, { merge_commit: mergeCommit });
  return task!.id;
}

const calls = () =>
  callTool.mock.calls.map(([name, args]) => [name, args] as const);

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
});

beforeEach(async () => {
  await truncateTestDb();
  await registerProject();
  callTool = spyOn(getSandboxClient(), 'callTool').mockResolvedValue({
    stdout: '{}',
    stderr: '',
    exitCode: 0,
    isError: false,
  } as Awaited<ReturnType<ReturnType<typeof getSandboxClient>['callTool']>>);
});

afterEach(() => {
  callTool.mockRestore();
  delete process.env.CARAPA_BOARD_PUBLIC_ORIGINS;
});

afterAll(async () => {
  await unregisterGroup(jid);
  fs.rmSync(getGroupDir(folder), { recursive: true, force: true });
});

describe('writeBackImportedIssue', () => {
  test('posts one comment, then does nothing once written back', async () => {
    const id = await importedTask();
    await writeBackImportedIssue(id);
    await writeBackImportedIssue(id);

    expect(calls()).toHaveLength(1);
    const [name, args] = calls()[0];
    expect(name).toBe('sandbox_code_host');
    expect(args).toMatchObject({
      action: 'issue_comment',
      issue_number: 42,
      git_repo: 'https://gitlab.example.com/group/project',
    });
    expect(args.body).toBe('Done in Carapa: merged as `abcdef1` into `main`.');
    expect(
      (await getExternalIssueImportByTaskId(id))?.writtenBackAt,
    ).toBeTruthy();
  });

  test('names the merged merge request in PR/MR mode, even without a commit', async () => {
    await registerProject({ taskMergeMode: 'pull_request' });
    const id = await importedTask({ mergeCommit: null });
    const url = 'https://gitlab.example.com/group/project/-/merge_requests/7';
    await recordOpenTaskMergeRequest({
      taskId: id,
      provider: 'gitlab',
      repository: 'https://gitlab.example.com/group/project',
      remote: 'https://gitlab.example.com/group/project',
      mrNumber: 7,
      url,
      createdAt: new Date().toISOString(),
    });
    await setTaskMergeRequestState(id, 'merged');

    await writeBackImportedIssue(id);

    expect(calls()[0][1].body).toBe(
      `Done in Carapa: merge request ${url} merged.`,
    );
  });

  test('links the card when a public origin is configured', async () => {
    process.env.CARAPA_BOARD_PUBLIC_ORIGINS = 'https://board.example.com/';
    const id = await importedTask();
    await writeBackImportedIssue(id);
    expect(calls()[0][1].body).toContain(
      `https://board.example.com/board/${folder}?taskId=${id}`,
    );
  });

  test('closes the issue only in comment_and_close mode', async () => {
    await writeBackImportedIssue(await importedTask({}, 1));
    expect(calls().map(([, args]) => args.action)).toEqual(['issue_comment']);

    callTool.mockClear();
    await registerProject({ issueWriteBack: 'comment_and_close' });
    await writeBackImportedIssue(await importedTask({}, 2));
    expect(calls().map(([, args]) => args.action)).toEqual([
      'issue_comment',
      'issue_close',
    ]);
  });

  test('makes no call for non-imported cards, unmerged cards or write-back off', async () => {
    const plain = await createTask(
      taskFixture({
        project_id: folder,
        status: 'completed',
        merge_commit: MERGE_SHA,
      }),
    );
    await writeBackImportedIssue(plain.id);
    await writeBackImportedIssue(await importedTask({ mergeCommit: null }, 3));

    await registerProject({ issueWriteBack: 'off' });
    await writeBackImportedIssue(await importedTask({}, 4));
    await registerProject({ issueWriteBack: 'comment' });
    await writeBackImportedIssue(await importedTask({ status: 'backlog' }, 5));

    expect(callTool).not.toHaveBeenCalled();
  });

  test('a thrown or failed call neither throws nor marks the card written back', async () => {
    const id = await importedTask();
    callTool.mockResolvedValueOnce({
      stdout: 'API error (HTTP 403): forbidden',
      stderr: '',
      exitCode: 1,
      isError: true,
    } as Awaited<ReturnType<ReturnType<typeof getSandboxClient>['callTool']>>);
    await writeBackImportedIssue(id);
    callTool.mockRejectedValueOnce(
      new Error('Unknown tool: sandbox_code_host'),
    );
    await writeBackImportedIssue(id);

    expect(callTool).toHaveBeenCalledTimes(2);
    expect(
      (await getExternalIssueImportByTaskId(id))?.writtenBackAt,
    ).toBeNull();
  });
});
