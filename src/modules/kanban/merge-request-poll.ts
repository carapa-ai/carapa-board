/**
 * PR/MR mode: notice that the host merged (or closed) the request a parked card
 * waits for, and move the card on. Polls `sandbox_code_host` `mr_get` for every
 * recorded request whose card is idle in the initial stage; webhooks are not used.
 */
import { MERGE_REQUEST_POLL_INTERVAL_MS } from '../../config.js';
import { COMMIT_SHA_PATTERN } from '../../lib/git-commit.js';
import { discardTaskWorktreeCheckout } from '../../lib/git-ops.js';
import { logger } from '../../logger.js';
import { getGroupByFolder } from '../../state-manager.js';
import type { RegisteredGroup } from '../../types.js';
import { broadcast } from '../../ws-events.js';
import {
  publishEvent,
  resolveBrainContainer,
  resolveBrainUrl,
} from '../objectives/brain-client.js';
import { notifyUserSystem } from '../tools/push-tools.js';
import { appendTaskMessage } from '../transcripts/transcript-store.js';
import {
  getTask,
  listPollableTaskMergeRequests,
  setTaskMergeRequestState,
  updateTask,
  type TaskMergeRequest,
} from './db-kanban.js';
import {
  authBackoffMs,
  callIssueBoxTool,
  startPollLoop,
} from './issue-import.js';
import { processMergeRequestComments } from './merge-request-comments.js';
import { dismissMergedTaskApprovalsFromNow } from '../proposals/merge-approval-now.js';
import { findStage, getDoneStage, getGroupStages } from './stages.js';
import { completeAbExperimentParent } from './task/ab-winner.js';
import {
  completeParkedCard,
  currentIdleParkedTask,
} from './task/merge-retry.js';
import { reusesOpenRequest } from './task/merge-request.js';
import {
  claimTaskReset,
  drainProjectQueue,
  releaseTaskExecutionClaim,
} from './task/pipeline.js';
import type { ApprovedMergeCompletionDependencies } from './task/review.js';
import type { Task } from './types.js';

/** Distinguishes this process start for notifications deduplicated per start. */
const processStartId = crypto.randomUUID();
const authFailures = new Map<
  string,
  { consecutiveAuthFailures: number; nextAttemptAt: number }
>();
const boxNotifiedProjects = new Set<string>();
const localModeLoggedProjects = new Set<string>();

type HostOutcome = 'merged' | 'closed' | 'open';

/** GitLab: `state` opened|merged|closed. GitHub: `state` open|closed plus `merged`. */
function hostOutcome(
  provider: TaskMergeRequest['provider'],
  value: Record<string, unknown>,
): HostOutcome {
  if (provider === 'github') {
    if (value.merged === true) return 'merged';
    return value.state === 'closed' ? 'closed' : 'open';
  }
  if (value.state === 'merged') return 'merged';
  return value.state === 'closed' ? 'closed' : 'open';
}

function mergeCommitOf(value: Record<string, unknown>): string | null {
  for (const key of ['merge_commit_sha', 'squash_commit_sha']) {
    const sha = value[key];
    if (typeof sha === 'string' && COMMIT_SHA_PATTERN.test(sha)) return sha;
  }
  return null;
}

function postNotice(task: Task, content: string): void {
  const message = appendTaskMessage(task.project_id, {
    task_id: task.id,
    role: 'system',
    entry_type: 'system_notice',
    content,
    created_at: new Date().toISOString(),
  });
  broadcast({
    type: 'task_message',
    payload: { task_id: task.id, project_id: task.project_id, message },
  });
}

/** Remove the local worktree and branch; the remote branch is left to the host. */
async function removeLocalCheckout(
  task: Task,
  group: RegisteredGroup,
): Promise<void> {
  if (!task.branch_name) return;
  try {
    await discardTaskWorktreeCheckout(
      { ...task, branch_name: task.branch_name },
      group,
    );
  } catch (error) {
    // The merge already landed on the host; a leftover checkout must not keep
    // the card out of done.
    logger.warn(
      { task_id: task.id, error: String(error) },
      'Merged card kept its local worktree or branch',
    );
  }
}

/**
 * When the merged card is the experiment's claimed winner, complete the
 * parent in the same tick — done stage, `ab_winner` event, issue write-back,
 * queue drain — exactly like a local-merge pick, with no re-publication. A
 * merged request of a non-winner variant leaves the parent alone. A failure
 * here must not undo the variant's completion, so it is only logged.
 */
async function completeAbWinnerParent(
  task: Task,
  group: RegisteredGroup,
  completion?: ApprovedMergeCompletionDependencies,
): Promise<void> {
  try {
    const parentId = task.ab_parent_task_id ?? task.abParentTaskId;
    if (!parentId) return;
    const parent = await getTask(parentId);
    if (!parent || parent.archived || parent.project_id !== group.folder) {
      return;
    }
    if ((parent.abWinnerTaskId ?? parent.ab_winner_task_id) !== task.id) return;
    // An earlier tick (or a local-merge pick) already completed the parent.
    if (findStage(getGroupStages(group), parent.status)?.type === 'done')
      return;
    await completeAbExperimentParent(group, parent, task, {
      getTask,
      updateTask,
      broadcast: completion?.broadcast ?? broadcast,
      publishEvent: completion?.publishEvent ?? publishEvent,
      resolveBrainUrl: completion?.resolveBrainUrl ?? resolveBrainUrl,
      resolveBrainContainer:
        completion?.resolveBrainContainer ?? resolveBrainContainer,
      drainQueue: (projectId, g) => {
        void Promise.resolve(drainProjectQueue(projectId, g)).catch((error) =>
          logger.warn(
            { project: projectId, error: String(error) },
            'Queue drain after experiment parent completion failed',
          ),
        );
      },
    });
  } catch (error) {
    logger.warn(
      { task_id: task.id, error: String(error) },
      'Experiment parent completion after host merge failed',
    );
  }
}

/** Clean up the local checkout and move the parked card to done with its completion events. */
async function completeMergedCard(
  task: Task,
  group: RegisteredGroup,
  completion?: ApprovedMergeCompletionDependencies,
): Promise<void> {
  // Reserve the card first, as start-over does: a user starting the parked
  // worktree card during the checkout removal would otherwise lose its checkout.
  // A card that is running or being reset is retried on the next tick (the row
  // is already merged by then).
  const claim = claimTaskReset(task.id, task.project_id);
  if (!claim) return;
  try {
    const fresh = await currentIdleParkedTask(task, group);
    if (!fresh) return;
    const doneStage = getDoneStage(getGroupStages(group));
    if (!doneStage) {
      logger.warn(
        { task_id: task.id },
        'Merged card has no done stage to move to',
      );
      return;
    }
    await removeLocalCheckout(fresh, group);
    // Writes `task_completed` (websocket, Brain, notification) and the issue write-back.
    if (!(await completeParkedCard(fresh, group, doneStage.id, completion))) {
      return;
    }
    await completeAbWinnerParent(fresh, group, completion);
  } finally {
    releaseTaskExecutionClaim(task.id, claim);
  }
  void Promise.resolve(drainProjectQueue(task.project_id, group)).catch(
    (error) =>
      logger.warn(
        { task_id: task.id, error: String(error) },
        'Queue drain after merge request merge failed',
      ),
  );
}

async function reportPollError(
  group: RegisteredGroup,
  request: TaskMergeRequest,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(
    { project: group.folder, task_id: request.taskId, error: message },
    'Merge request poll failed',
  );
  if (/API error \(HTTP (401|403)\)/.test(message)) {
    const previous = authFailures.get(group.folder);
    const consecutiveAuthFailures =
      (previous?.consecutiveAuthFailures ?? 0) + 1;
    authFailures.set(group.folder, {
      consecutiveAuthFailures,
      nextAttemptAt: Date.now() + authBackoffMs(consecutiveAuthFailures),
    });
    if (!previous && group.user_id) {
      void notifyUserSystem(group.user_id, group.folder, {
        summary: `Merge request check stopped: token rejected for ${group.folder}`,
        content: `The repository server rejected the token used to check merge requests for project ${group.folder}. Save a new token for the account named below in Provider accounts (account menu) → Code hosting; checks resume on the next attempt.\n\n${message.slice(0, 500)}`,
        // Each failure streak needs its own ID, or deduplication would hide a later revocation.
        source_id: `merge-request-auth:${group.folder}:${crypto.randomUUID()}`,
      });
    }
  } else if (
    /unknown tool|tool \S+ not found|tool not found|no such tool|not registered/i.test(
      message,
    ) &&
    group.user_id &&
    !boxNotifiedProjects.has(group.folder)
  ) {
    boxNotifiedProjects.add(group.folder);
    void notifyUserSystem(group.user_id, group.folder, {
      summary: `Merge request check unavailable for ${group.folder}`,
      content:
        'CarapaBox needs `ENABLE_GIT_HOST_WRITE` and a version with `sandbox_code_host`.',
      source_id: `merge-request-box:${group.folder}:${processStartId}`,
    });
  }
}

async function pollRequest(
  request: TaskMergeRequest,
  openUrlsInLocalMode: Map<string, string[]>,
  completion?: ApprovedMergeCompletionDependencies,
): Promise<void> {
  const task = await getTask(request.taskId);
  const group = task ? getGroupByFolder(task.project_id) : undefined;
  if (!task || task.archived || !group) return;
  if (group.settings?.taskMergeMode !== 'pull_request') {
    if (request.state === 'open') {
      openUrlsInLocalMode.set(group.folder, [
        ...(openUrlsInLocalMode.get(group.folder) ?? []),
        request.url,
      ]);
    }
    return;
  }
  // Only a card parked for its request is touched; one the user moved is skipped.
  const parked = await currentIdleParkedTask(task, group);
  if (!parked) {
    // A merged row still finalizes an unfinished experiment parent, whatever
    // the card's stage now is: a crash between the variant's and the parent's
    // transition (or a restart) is repaired on a later tick.
    if (request.state === 'merged') {
      await completeAbWinnerParent(task, group, completion);
    }
    return;
  }

  try {
    // A crash after the row update but before the card transition: finish it.
    if (request.state === 'merged') {
      await completeMergedCard(task, group, completion);
      return;
    }
    const backoff = authFailures.get(group.folder);
    if (backoff && Date.now() < backoff.nextAttemptAt) return;
    const repositoryUrl = group.settings?.repositoryUrl?.trim() ?? '';
    // Request numbers only mean something in the repository they were opened in.
    if (!repositoryUrl || !reusesOpenRequest(request, repositoryUrl)) {
      logger.warn(
        { task_id: task.id, url: request.url },
        'Merge request belongs to another repository than the configured one; not polled',
      );
      return;
    }
    const stdout = await callIssueBoxTool(group, 'sandbox_code_host', {
      action: 'mr_get',
      mr_number: request.mrNumber,
    });
    authFailures.delete(group.folder);
    const value: unknown = JSON.parse(stdout);
    if (!value || typeof value !== 'object') {
      throw new Error('CarapaBox returned an unrecognised merge request');
    }
    const host = value as Record<string, unknown>;
    const outcome = hostOutcome(request.provider, host);
    if (outcome === 'merged') {
      // The commit and the row are written before the card moves, so a crash in
      // between leaves a merged row the next tick completes.
      const mergeCommit = mergeCommitOf(host);
      await updateTask(task.id, { merge_commit: mergeCommit });
      if (mergeCommit) await dismissMergedTaskApprovalsFromNow(task.id);
      await setTaskMergeRequestState(task.id, 'merged');
      await completeMergedCard(task, group, completion);
    } else if (outcome === 'closed') {
      await setTaskMergeRequestState(task.id, 'closed');
      postNotice(
        task,
        `Merge request ${request.url} was closed without merging`,
      );
    } else {
      await processMergeRequestComments(task, group, request, postNotice);
    }
  } catch (error) {
    // A poll error never changes a card.
    await reportPollError(group, request, error);
  }
}

export async function runMergeRequestPoll(
  completion?: ApprovedMergeCompletionDependencies,
): Promise<void> {
  const openUrlsInLocalMode = new Map<string, string[]>();
  for (const request of await listPollableTaskMergeRequests()) {
    await pollRequest(request, openUrlsInLocalMode, completion);
  }
  for (const [project, urls] of openUrlsInLocalMode) {
    if (localModeLoggedProjects.has(project)) continue;
    localModeLoggedProjects.add(project);
    logger.info(
      { project, requests: urls },
      'Open merge requests are not polled: the project is no longer in pull_request mode',
    );
  }
}

export function startMergeRequestPoller(
  intervalMs = MERGE_REQUEST_POLL_INTERVAL_MS,
): () => void {
  return startPollLoop(
    () =>
      runMergeRequestPoll().catch((error) =>
        logger.error({ error }, 'Merge request poll failed'),
      ),
    intervalMs,
  );
}
