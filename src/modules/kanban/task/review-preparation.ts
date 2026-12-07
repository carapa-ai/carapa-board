/**
 * Repository preparation and content identity checks shared by Testing and
 * Review before their agents run.
 */
import type { RegisteredGroup } from '../../../types.js';
import type { Task } from '../types.js';
import { logger } from '../../../logger.js';
import {
  commitTaskBranch,
  commitWorkingTree,
  runGitInRepo,
  taskBranchNeedsReviewPreparation,
  taskUsesBranch,
  taskUsesWorktree,
  validatedInstance,
} from '../../../lib/git-ops.js';
import { getSandboxClient } from '../../../lib/mcp-client.js';
import {
  effectiveOperationInstance,
  effectiveRemoteUrl,
  resolveEffectiveSandbox,
} from '../../../sandbox/effective-settings.js';

export interface TaskGitContentIdentity {
  headSha: string;
  treeSha: string;
}

function parseTaskGitContentIdentity(
  output: string,
): TaskGitContentIdentity | undefined {
  const [headSha, treeSha, ...extra] = output.trim().split('\n');
  return headSha && treeSha && extra.length === 0
    ? { headSha, treeSha }
    : undefined;
}

/**
 * Whether the task's checked-out working tree has no tracked or untracked
 * changes. In branch mode the task branch is checked out at the repository
 * root, so the root's status is the task's status.
 */
export async function isTaskCheckoutClean(
  task: Task,
  group: RegisteredGroup,
  runGit: typeof runGitInRepo = runGitInRepo,
): Promise<boolean> {
  const usesWorktree =
    !!task.branch_name && (taskUsesWorktree(group) || !!task.worktree_path);
  const wtPrefix = usesWorktree ? `-C .worktrees/${task.branch_name} ` : '';
  const status = await runGit(
    group,
    `${wtPrefix}status --porcelain=v1 --untracked-files=all`,
    validatedInstance(task, group),
  );
  return status.ok && status.output.length === 0;
}

export async function readTaskGitContentIdentity(
  task: Task,
  group: RegisteredGroup,
  runGit: typeof runGitInRepo = runGitInRepo,
): Promise<TaskGitContentIdentity | undefined> {
  const instance = validatedInstance(task, group);
  const usesWorktree =
    !!task.branch_name && (taskUsesWorktree(group) || !!task.worktree_path);
  if (
    task.branch_name &&
    !usesWorktree &&
    group.settings?.taskCheckoutMode === 'branch'
  ) {
    const result = await runGit(
      group,
      `rev-parse ${task.branch_name}^{commit} ${task.branch_name}^{tree}`,
      instance,
    );
    if (!result.ok) return undefined;
    return parseTaskGitContentIdentity(result.output);
  }
  if (!(await isTaskCheckoutClean(task, group, runGit))) return undefined;
  const wtPrefix = usesWorktree ? `-C .worktrees/${task.branch_name} ` : '';
  const result = await runGit(
    group,
    `${wtPrefix}rev-parse HEAD HEAD^{tree}`,
    instance,
  );
  if (!result.ok) return undefined;
  return parseTaskGitContentIdentity(result.output);
}

const GIT_OBJECT_ID = /^[0-9a-f]{40,64}$/;
const DEFAULT_BRANCH_REF = /^[\w.][\w./-]*$/;

/**
 * Whether the content tree Testing inspected differs from the final prepared
 * tree only because the default branch moved forward. Returns the paths that
 * advance changed (all of them untouched by the task) or undefined when any
 * check, or any Git call, fails: the caller then retests as before.
 */
export async function readDefaultBranchAdvanceOnly(
  task: Task,
  group: RegisteredGroup,
  inspected: TaskGitContentIdentity,
  final: TaskGitContentIdentity,
  runGit: typeof runGitInRepo = runGitInRepo,
): Promise<string[] | undefined> {
  const defaultBranch = group.settings?.defaultBranch || 'develop';
  if (!DEFAULT_BRANCH_REF.test(defaultBranch)) return undefined;
  const instance = validatedInstance(task, group);
  const read = async (args: string) => {
    const result = await runGit(group, args, instance);
    return result.ok ? result.output.trim() : undefined;
  };
  const oldBase = await read(
    `merge-base ${inspected.headSha} ${final.headSha}`,
  );
  const newBase = await read(`merge-base ${final.headSha} ${defaultBranch}`);
  if (
    !oldBase ||
    !newBase ||
    !GIT_OBJECT_ID.test(oldBase) ||
    !GIT_OBJECT_ID.test(newBase) ||
    oldBase === newBase
  ) {
    return undefined;
  }
  const forward = await runGit(
    group,
    `merge-base --is-ancestor ${oldBase} ${newBase}`,
    instance,
    { logFailure: false },
  );
  if (!forward.ok) return undefined;
  const [oldTaskDiff, newTaskDiff, advance] = await Promise.all([
    read(`diff --raw --no-abbrev --no-renames ${oldBase} ${inspected.headSha}`),
    read(`diff --raw --no-abbrev --no-renames ${newBase} ${final.headSha}`),
    read(`diff --name-only --no-renames ${oldBase} ${newBase}`),
  ]);
  if (oldTaskDiff === undefined || oldTaskDiff !== newTaskDiff) {
    return undefined;
  }
  if (!advance) return undefined;
  // Without rename detection a moved file is listed under both its paths.
  const taskPaths = new Set(
    oldTaskDiff
      .split('\n')
      .map((line) => line.slice(line.indexOf('\t') + 1))
      .filter(Boolean),
  );
  const advancePaths = advance.split('\n').filter(Boolean);
  return advancePaths.some((path) => taskPaths.has(path))
    ? undefined
    : advancePaths;
}

interface ReviewPreparationDependencies {
  checkpointTaskBranch: typeof commitTaskBranch;
  checkpointDefaultCheckout: typeof commitWorkingTree;
  needsReviewPreparation: typeof taskBranchNeedsReviewPreparation;
  prepareReview: (
    stack: string,
    options: {
      branch: string;
      base: string;
      instance?: string;
      localRepo?: string;
      repoPath?: string;
      remoteUrl?: string;
      service: string;
      worktree_path?: string;
      commitMessage: string;
    },
  ) => Promise<{ stdout: string; isError: boolean }>;
}

export class TaskReviewPreparationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskReviewPreparationError';
  }
}

export async function prepareTaskBranchForReview(
  task: Task,
  group: RegisteredGroup,
  dependencies: Partial<ReviewPreparationDependencies> = {},
): Promise<void> {
  if (!taskUsesBranch(group) && !task.branch_name) {
    const checkpointDefaultCheckout =
      dependencies.checkpointDefaultCheckout ?? commitWorkingTree;
    const result = await checkpointDefaultCheckout(
      group,
      `feat: ${task.title}`,
      validatedInstance(task, group),
    );
    if (!result.ok && !result.noChanges) {
      throw new TaskReviewPreparationError(
        `Unable to checkpoint shared checkout before review: ${result.output || 'unknown sandbox error'}`,
      );
    }
    return;
  }
  if (!group.settings || !task.branch_name) return;

  const effectiveSandbox = resolveEffectiveSandbox(group);
  const baseBranch = group.settings?.defaultBranch || 'develop';
  const checkpointTaskBranch =
    dependencies.checkpointTaskBranch ?? commitTaskBranch;
  const needsReviewPreparation =
    dependencies.needsReviewPreparation ?? taskBranchNeedsReviewPreparation;
  const prepareReview =
    dependencies.prepareReview ??
    ((stack, options) =>
      getSandboxClient().sandboxBranch(stack, 'prepare_review', options));
  const usesWorktree = taskUsesWorktree(group) || !!task.worktree_path;

  if (!(await checkpointTaskBranch(task, group))) {
    throw new TaskReviewPreparationError(
      'Unable to checkpoint task branch before review',
    );
  }
  if (await needsReviewPreparation(task, group, baseBranch)) {
    const result = await prepareReview(effectiveSandbox.stack, {
      branch: task.branch_name,
      base: baseBranch,
      instance: effectiveOperationInstance(
        effectiveSandbox,
        validatedInstance(task, group),
      ),
      localRepo: group.settings.repositoryLocation,
      repoPath: effectiveSandbox.inherited
        ? effectiveSandbox.workspaceRoot
        : undefined,
      remoteUrl: effectiveRemoteUrl(effectiveSandbox),
      service: effectiveSandbox.service,
      ...(usesWorktree
        ? { worktree_path: `.worktrees/${task.branch_name}` }
        : {}),
      commitMessage: `feat: ${task.title}`,
    });
    if (result.isError) {
      throw new TaskReviewPreparationError(
        `Unable to prepare task branch for review: ${result.stdout || 'unknown sandbox error'}`,
      );
    }
    return;
  }

  logger.info(
    { task_id: task.id, base_branch: baseBranch },
    '[review] Task HEAD already contains the review base; skipping prepare_review',
  );
}
