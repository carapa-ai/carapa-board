import { configuredPublicOrigins } from '../../lib/oauth/origins.js';
import { logger } from '../../logger.js';
import { getGroupByFolder } from '../../state-manager.js';
import { notifyUserSystem } from '../tools/push-tools.js';
import {
  getExternalIssueImportByTaskId,
  getTask,
  getTaskMergeRequest,
  markExternalIssueWrittenBack,
} from './db-kanban.js';
import { callIssueBoxTool } from './issue-import.js';
import { findStage, getGroupStages } from './stages.js';

/** Distinguishes this process start for notifications deduplicated per start. */
const processStartId = crypto.randomUUID();
const boxNotifiedProjects = new Set<string>();
const inFlight = new Set<string>();

function doneComment(
  sha: string | null | undefined,
  branch: string,
  projectId: string,
  taskId: string,
  mergeRequestUrl?: string,
): string {
  const origin = configuredPublicOrigins()[0];
  const link = origin
    ? ` [Open the card](${origin}/board/${encodeURIComponent(projectId)}?taskId=${encodeURIComponent(taskId)}).`
    : '';
  if (mergeRequestUrl) {
    return `Done in Carapa: merge request ${mergeRequestUrl} merged.${link}`;
  }
  return `Done in Carapa: merged as \`${(sha ?? '').slice(0, 7)}\` into \`${branch}\`.${link}`;
}

/**
 * Post the merge result to the issue a done card was imported from, and close
 * the issue when the project asks for it. Safe to call from every completion
 * path: it does nothing for cards without an import link or `merge_commit`,
 * projects with write-back off, and cards already written back. It never
 * throws; failures are logged and not retried. `mergedTaskId` names the card
 * that carries `merge_commit` when it is not `taskId` (A/B winner).
 */
export async function writeBackImportedIssue(
  taskId: string,
  mergedTaskId: string = taskId,
): Promise<void> {
  if (inFlight.has(taskId)) return;
  inFlight.add(taskId);
  try {
    await postWriteBack(taskId, mergedTaskId);
  } catch (error) {
    logger.warn({ task_id: taskId, error }, 'Issue write-back failed');
  } finally {
    inFlight.delete(taskId);
  }
}

async function postWriteBack(
  taskId: string,
  mergedTaskId: string,
): Promise<void> {
  const externalIssue = await getExternalIssueImportByTaskId(taskId);
  if (!externalIssue || externalIssue.writtenBackAt) return;
  const sourceGroup = getGroupByFolder(externalIssue.projectId);
  const mode = sourceGroup?.settings?.issueWriteBack ?? 'off';
  if (
    !sourceGroup ||
    mode === 'off' ||
    !sourceGroup.settings?.issueImportEnabled
  )
    return;

  const task = await getTask(taskId);
  const mergedTask =
    mergedTaskId === taskId ? task : await getTask(mergedTaskId);
  const mergeCommit = mergedTask?.merge_commit;
  if (!task) return;
  const group = getGroupByFolder(task.project_id) ?? sourceGroup;
  if (findStage(getGroupStages(group), task.status)?.type !== 'done') return;

  // PR/MR mode: the host merged a request, so name it instead of the commit.
  // The host may report no commit, so the merged request is evidence by itself,
  // but only while the project is in that mode (a stale row means nothing in local mode).
  const request = await getTaskMergeRequest(mergedTaskId);
  const hostMerged =
    request?.state === 'merged' &&
    group.settings?.taskMergeMode === 'pull_request';
  if (!mergeCommit && !hostMerged) return;
  const issueNumber = externalIssue.issueNumber;
  try {
    await callIssueBoxTool(sourceGroup, 'sandbox_code_host', {
      action: 'issue_comment',
      issue_number: issueNumber,
      body: doneComment(
        mergeCommit,
        group.settings?.defaultBranch || 'develop',
        task.project_id,
        task.id,
        hostMerged ? request?.url : undefined,
      ),
    });
  } catch (error) {
    await reportFailure(sourceGroup.folder, sourceGroup.user_id, taskId, error);
    return;
  }
  await markExternalIssueWrittenBack(taskId);
  if (mode !== 'comment_and_close') return;
  try {
    await callIssueBoxTool(sourceGroup, 'sandbox_code_host', {
      action: 'issue_close',
      issue_number: issueNumber,
    });
  } catch (error) {
    await reportFailure(sourceGroup.folder, sourceGroup.user_id, taskId, error);
  }
}

async function reportFailure(
  project: string,
  ownerUserId: string | null | undefined,
  taskId: string,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(
    { project, task_id: taskId, error: message },
    'Issue write-back failed',
  );
  if (!ownerUserId) return;
  if (/API error \(HTTP (401|403)\)/.test(message)) {
    await notifyUserSystem(ownerUserId, project, {
      summary: `Issue write-back rejected for ${project}`,
      content: `The repository server rejected writing to the imported issue of task ${taskId}. The token needs write scope: GitLab \`api\`, GitHub Issues: read & write.`,
      source_id: `issue-write-back-auth:${taskId}`,
    });
  } else if (
    /unknown tool|tool \S+ not found|tool not found|no such tool|not registered/i.test(
      message,
    ) &&
    !boxNotifiedProjects.has(project)
  ) {
    boxNotifiedProjects.add(project);
    await notifyUserSystem(ownerUserId, project, {
      summary: `Issue write-back unavailable for ${project}`,
      content:
        'CarapaBox needs `ENABLE_GIT_HOST_WRITE` and a version with `sandbox_code_host`.',
      source_id: `issue-write-back-box:${project}:${processStartId}`,
    });
  }
}
