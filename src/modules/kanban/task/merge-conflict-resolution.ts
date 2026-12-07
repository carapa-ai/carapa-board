import type { RegisteredGroup } from '../../../types.js';
import type { TaskBranchMergeResult } from '../../../lib/git-ops.js';
import {
  mergeTaskBranchToDefault,
  TaskStateError,
  withProjectGitLock,
} from '../../../lib/git-ops.js';
import type { Task, TaskMessage } from '../types.js';
import { appendTaskMessage } from '../../transcripts/transcript-store.js';
import { getActiveRunForTask } from '../../../db.js';
import { broadcast } from '../../../ws-events.js';
import { logger } from '../../../logger.js';
import { acquireSharedCheckoutLease } from '../../../concurrency/shared-checkout-lease.js';

import { isAbExperimentTask } from '../stages.js';
import {
  pushAndOpenMergeRequest,
  publishesMergeRequest,
  type MergeRequestDependencies,
} from './merge-request.js';
import {
  ensureBranchAtPinnedHead,
  evaluateMergeRisk,
  type MergeRiskDependencies,
} from './merge-risk-gate.js';

export interface MergeWithResolutionResult extends TaskBranchMergeResult {
  manualReason?: string;
}

export interface MergeDependencies {
  mergeTaskBranchToDefault: typeof mergeTaskBranchToDefault;
  withProjectGitLock: typeof withProjectGitLock;
  /** Merge risk gate collaborators; the real git and proposals store by default. */
  riskGate?: MergeRiskDependencies;
  /** PR/MR mode collaborators; the real git runner and CarapaBox by default. */
  mergeRequest?: MergeRequestDependencies;
}

const defaultMergeDependencies: MergeDependencies = {
  mergeTaskBranchToDefault,
  withProjectGitLock,
};

export interface MergeConflictPromptDependencies {
  appendTaskMessage: typeof appendTaskMessage;
  broadcast: typeof broadcast;
}

const defaultPromptDependencies: MergeConflictPromptDependencies = {
  appendTaskMessage,
  broadcast,
};

/**
 * Merge a task branch under the per-project git lock.
 *
 * Real content conflicts are intentionally returned to the lifecycle caller.
 * The task must re-enter implementation, merge the current default branch in
 * its existing worktree, and pass Testing and Review again before another
 * completion merge is attempted.
 */
export async function mergeTaskBranchWithResolution(
  task: Task,
  group: RegisteredGroup,
  source: 'review' | 'deploy' | 'deploy_batch' | 'completion' | 'recovery',
  dependencies: MergeDependencies = defaultMergeDependencies,
  options: {
    leaseAlreadyHeld?: boolean;
    bypassAbExperimentGate?: boolean;
    /** Throw SharedCheckoutBusyError instead of waiting for another owner's lease. */
    deferToOtherOwner?: boolean;
    /** Restart recovery: a failed task-state read is not a merge failure. */
    propagateStateErrors?: boolean;
    /** Extra check composed into the pre-merge hook: it runs under the
     * project git lock, after the lease wait and after the pinned-head
     * re-check, as the last await immediately before the sandbox merge call,
     * so a state change landing during that git round-trip is still seen.
     * A returned result aborts the merge and is returned as is. */
    beforeMergeCheck?: () => Promise<TaskBranchMergeResult | undefined>;
  } = {},
): Promise<MergeWithResolutionResult> {
  // PR/MR mode: a person merges on the host, so there is no local merge and
  // no merge risk gate. The outcome is returned as a failure that parks the
  // card; it must never fall through to the local merge below.
  if (await publishesMergeRequest(task, group, options)) {
    const outcome = await pushAndOpenMergeRequest(
      task,
      group,
      dependencies.mergeRequest,
    );
    logger.info(
      { task_id: task.id, source, opened: outcome.ok },
      '[merge] PR/MR mode: branch pushed instead of merged locally',
    );
    return {
      mergeOk: false,
      output: outcome.notice,
      failureKind: 'merge_request',
    };
  }
  if (isAbExperimentTask(task) && !options.bypassAbExperimentGate) {
    logger.info(
      { task_id: task.id, source },
      '[merge] A/B experiment task: merge skipped',
    );
    return {
      mergeOk: true,
      output: 'A/B experiment task: merge skipped',
      skipped: 'ab_variant',
    };
  }
  // Classify before waiting for the lease so a risky branch never queues for
  // it. The merge is classified again under the project git lock, and the
  // classified head is enforced right before the sandbox merge call.
  const riskDependencies = dependencies.riskGate;
  const early = await evaluateMergeRisk(task, group, source, riskDependencies);
  if (early.blocked) return early.blocked;
  // Restart recovery: a failed read is not a merge failure, it keeps its marker.
  const activeRun = options.propagateStateErrors
    ? await getActiveRunForTask(task.id).catch((error) => {
        throw new TaskStateError(error);
      })
    : await getActiveRunForTask(task.id);
  const lease =
    !options.leaseAlreadyHeld && (!activeRun || task.worktree_path)
      ? await acquireSharedCheckoutLease(
          task.project_id,
          { type: 'task', id: task.id },
          { deferToOtherOwner: options.deferToOtherOwner },
        )
      : undefined;
  let result: TaskBranchMergeResult;
  try {
    result = await dependencies.withProjectGitLock(
      task.project_id,
      async () => {
        const verdict = await evaluateMergeRisk(
          task,
          group,
          source,
          riskDependencies,
        );
        if (verdict.blocked) return verdict.blocked;
        return dependencies.mergeTaskBranchToDefault(task, group, {
          beforeMerge: async () => {
            // The pinned-head re-check may await a sandbox git call; run the
            // caller's extra check after it, so it is the last await before
            // the sandbox merge call and a move landing during that round-trip
            // cannot slip past it.
            const pinned = await ensureBranchAtPinnedHead(
              task,
              group,
              verdict.pinnedHead,
              riskDependencies,
            );
            if (pinned) return pinned;
            return options.beforeMergeCheck?.();
          },
        });
      },
    );
  } finally {
    await lease?.release();
  }
  logger.info(
    {
      task_id: task.id,
      source,
      mergeOk: result.mergeOk,
      failureKind: result.failureKind,
    },
    '[merge] Task completion merge finished',
  );
  return result;
}

function buildMergeConflictReworkPrompt(
  defaultBranch: string,
  mergeOutput: string,
): string {
  return [
    '## Merge conflict to resolve',
    '',
    `Merge \`${defaultBranch}\` into your existing task worktree and fix every conflict.`,
    'Preserve the intended task behavior, inspect the resolved diff for accidental loss, run the relevant focused checks and `bun verify`, then commit the conflict resolution.',
    'Do not modify, reset, stash, clean, or discard changes from the default checkout.',
    '',
    'Original merge output:',
    '```',
    mergeOutput.trim() || '(no merge output)',
    '```',
  ].join('\n');
}

/** Append a one-shot prompt for the implementation stage selected by caller. */
export function appendMergeConflictReworkPrompt(
  task: Task,
  targetStage: string,
  defaultBranch: string,
  mergeOutput: string,
  dependencies: MergeConflictPromptDependencies = defaultPromptDependencies,
): TaskMessage {
  const message = dependencies.appendTaskMessage(task.project_id, {
    task_id: task.id,
    role: 'system',
    entry_type: 'stage_prompt',
    target_stage: targetStage,
    content: buildMergeConflictReworkPrompt(defaultBranch, mergeOutput),
    created_at: new Date().toISOString(),
  });
  dependencies.broadcast({
    type: 'task_message',
    payload: { task_id: task.id, project_id: task.project_id, message },
  });
  return message;
}
