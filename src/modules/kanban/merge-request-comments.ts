/**
 * PR/MR mode: read the review comments of the open request a card is parked
 * for, store them on the card, and send the card back to coding when a
 * reviewer asks for changes (a GitHub `CHANGES_REQUESTED` review, a line
 * comment, or a comment that starts with `/rework`).
 */
import { logger } from '../../logger.js';
import { resolveEffectiveSandbox } from '../../sandbox/effective-settings.js';
import type { RegisteredGroup } from '../../types.js';
import { broadcast } from '../../ws-events.js';
import {
  appendTaskMessage,
  appendTaskMessageOnceAsync,
} from '../transcripts/transcript-store.js';
import {
  getTask,
  incrementTaskMergeRequestReworkRounds,
  setTaskMergeRequestCommentCursor,
  updateTask,
  type TaskMergeRequest,
} from './db-kanban.js';
import { callIssueBoxTool } from './issue-import.js';
import {
  getTokenOwner,
  setTokenOwner,
  tokenOwnerGeneration,
} from './merge-request-token-owners.js';
import { getFirstExecutableStage, getGroupStages } from './stages.js';
import { clipBytes } from './task/merge-request.js';
import { currentIdleParkedTask } from './task/merge-retry.js';
import {
  claimTaskReset,
  drainProjectQueue,
  releaseTaskExecutionClaim,
} from './task/pipeline.js';
import type { Task, TaskMessage } from './types.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_REWORK_ROUNDS = 5;
const BODY_MAX_BYTES = 4 * 1024;
const PROMPT_LIST_MAX_BYTES = 32 * 1024;
const REWORK_COMMAND = /^\/rework/i;

interface HostComment {
  /** The list of the host response the item came from (the cursor key). */
  list: string;
  id: string;
  messageId: string;
  authorId: string;
  author: string;
  bot: boolean;
  body: string;
  url: string;
  location?: string;
  /** Moves the card by itself: change-request review or open line comment. */
  /** When the host created the item (epoch ms); NaN when it did not say. */
  postedAt: number;
  requestsChanges: boolean;
  /** Review verdict such as `approved`; reviews only. */
  verdict?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const listOf = (value: unknown, name: string): Record<string, unknown>[] => {
  const items = isRecord(value) ? value[name] : undefined;
  if (!Array.isArray(items)) {
    throw new Error(`CarapaBox returned no ${name} list for the merge request`);
  }
  return items.filter(isRecord);
};

const location = (path: unknown, line: unknown): string | undefined =>
  typeof path === 'string' && path
    ? `${path}${typeof line === 'number' ? `:${line}` : ''}`
    : undefined;

/** One page of items; `full` is true while any list may continue on the next page. */
function parsePage(
  provider: TaskMergeRequest['provider'],
  value: unknown,
  requestUrl: string,
): { items: HostComment[]; full: boolean } {
  const items: HostComment[] = [];
  if (provider === 'gitlab') {
    const discussions = listOf(value, 'discussions');
    for (const discussion of discussions) {
      for (const note of Array.isArray(discussion.notes)
        ? discussion.notes.filter(isRecord)
        : []) {
        if (note.system === true) continue;
        const author = isRecord(note.author) ? note.author : {};
        const position = isRecord(note.position) ? note.position : {};
        items.push({
          list: 'notes',
          id: String(note.id),
          messageId: `gitlab-mr-note-${note.id}`,
          authorId: String(author.id),
          author: text(author.username) || text(author.name) || 'unknown user',
          bot:
            author.bot === true ||
            author.type === 'Bot' ||
            /\[bot\]$/i.test(text(author.username)) ||
            /^(?:project|group)_\d+_bot_.+$/i.test(text(author.username)),
          body: text(note.body),
          postedAt: Date.parse(text(note.created_at)),
          url: `${requestUrl}#note_${note.id}`,
          location: location(position.new_path, position.new_line),
          requestsChanges:
            note.type === 'DiffNote' &&
            note.resolvable === true &&
            note.resolved !== true,
        });
      }
    }
    return { items, full: discussions.length >= PAGE_SIZE };
  }
  const lists = [
    ['issue_comments', 'github-pr-comment', 'issuecomment-'],
    ['review_comments', 'github-pr-review-comment', 'discussion_r'],
    ['reviews', 'github-pr-review', 'pullrequestreview-'],
  ] as const;
  let full = false;
  for (const [list, idPrefix, anchor] of lists) {
    const entries = listOf(value, list);
    full ||= entries.length >= PAGE_SIZE;
    for (const entry of entries) {
      const user = isRecord(entry.user) ? entry.user : {};
      const changesRequested =
        list === 'reviews' && entry.state === 'CHANGES_REQUESTED';
      items.push({
        list,
        id: String(entry.id),
        messageId: `${idPrefix}-${entry.id}`,
        authorId: String(user.id),
        author: text(user.login) || 'unknown user',
        bot:
          user.bot === true ||
          user.type === 'Bot' ||
          /\[bot\]$/i.test(text(user.login)),
        body: text(entry.body),
        postedAt: Date.parse(text(entry.created_at ?? entry.submitted_at)),
        url: text(entry.html_url) || `${requestUrl}#${anchor}${entry.id}`,
        location: location(entry.path, entry.line ?? entry.original_line),
        requestsChanges: list === 'review_comments' || changesRequested,
        verdict:
          list === 'reviews' && typeof entry.state === 'string'
            ? entry.state.toLowerCase().replace(/_/g, ' ')
            : undefined,
      });
    }
  }
  return { items, full };
}

async function loadComments(
  group: RegisteredGroup,
  request: TaskMergeRequest,
): Promise<HostComment[]> {
  const comments: HostComment[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const stdout = await callIssueBoxTool(group, 'sandbox_code_host', {
      action: 'mr_comments',
      mr_number: request.mrNumber,
      page,
    });
    const parsed = parsePage(request.provider, JSON.parse(stdout), request.url);
    comments.push(...parsed.items);
    if (!parsed.full) break;
  }
  return comments;
}

/**
 * The id of the account the token belongs to. `whoami` is asked once per
 * box, sandbox binding and server for the process; Board edits of provider accounts
 * and project integrations drop the answers (`forgetTokenOwners`).
 */
async function tokenOwnerId(
  group: RegisteredGroup,
  request: TaskMergeRequest,
  startedIn: number,
): Promise<string> {
  const { boxId, stack, instance, service } = resolveEffectiveSandbox(group);
  const server = request.repository.match(/^[^/]*\/\/[^/]*/)?.[0] ?? '';
  const key = [boxId ?? '', stack, instance, service, server].join('|');
  const known = getTokenOwner(key);
  if (known) return known;
  const owner: unknown = JSON.parse(
    await callIssueBoxTool(group, 'sandbox_code_host', { action: 'whoami' }),
  );
  const id = isRecord(owner) ? owner.id : undefined;
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new Error('CarapaBox returned an unrecognised token owner');
  }
  setTokenOwner(key, String(id), startedIn);
  return String(id);
}

async function writerComments(
  group: RegisteredGroup,
  provider: TaskMergeRequest['provider'],
  comments: HostComment[],
): Promise<HostComment[]> {
  const permissions = new Map<string, 'writer' | 'denied' | 'error'>();
  const skipped = { bot: 0, missing_identity: 0, denied: 0, error: 0 };
  const writers: HostComment[] = [];
  for (const comment of comments) {
    if (comment.bot) {
      skipped.bot++;
      continue;
    }
    const id = Number(comment.authorId);
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      (provider === 'github' && comment.author === 'unknown user')
    ) {
      skipped.missing_identity++;
      continue;
    }
    let result = permissions.get(comment.authorId);
    if (!result) {
      try {
        const answer: unknown = JSON.parse(
          await callIssueBoxTool(group, 'sandbox_code_host', {
            action: 'author_permission',
            ...(provider === 'github'
              ? { username: comment.author }
              : { user_id: id }),
          }),
        );
        const writer =
          isRecord(answer) &&
          (provider === 'github'
            ? ['admin', 'maintain', 'write'].includes(text(answer.permission))
            : typeof answer.access_level === 'number' &&
              answer.access_level >= 30 &&
              answer.state === 'active');
        result = writer ? 'writer' : 'denied';
      } catch {
        result = 'error';
      }
      permissions.set(comment.authorId, result);
    }
    if (result === 'writer') writers.push(comment);
    else skipped[result]++;
  }
  logger.info(
    { count: comments.length - writers.length, reasons: skipped },
    'Merge request comments skipped by author permission',
  );
  return writers;
}

function isRework(comment: HostComment): boolean {
  return comment.requestsChanges || REWORK_COMMAND.test(comment.body.trim());
}

function buildReworkPrompt(url: string, triggers: HostComment[]): string {
  const entries = triggers.map((comment) =>
    [
      `### ${comment.author}${comment.location ? ` on \`${comment.location}\`` : ''}`,
      clipBytes(comment.body.trim(), BODY_MAX_BYTES) || '(no text)',
    ].join('\n'),
  );
  return [
    `The merge request ${url} received change requests:`,
    '',
    clipBytes(entries.join('\n\n'), PROMPT_LIST_MAX_BYTES),
    '',
    'Make the requested changes on the existing task branch and commit them. When the card finishes, the branch is pushed again and updates the open merge request.',
  ].join('\n');
}

/** Store the reviewers' comments on the card; comments seen before are skipped by id. */
async function storeComments(
  task: Task,
  provider: TaskMergeRequest['provider'],
  comments: HostComment[],
): Promise<void> {
  const name = provider === 'gitlab' ? 'GitLab' : 'GitHub';
  for (const comment of comments) {
    const message: TaskMessage = {
      id: comment.messageId,
      task_id: task.id,
      role: 'user',
      entry_type: 'external_comment',
      content: `**${name} merge request ${comment.verdict ? `review (${comment.verdict})` : 'comment'} by ${comment.author}${comment.location ? ` on \`${comment.location}\`` : ''}** ([open in ${name}](${comment.url}))\n\n${comment.body.trim() || '(no text)'}`,
      created_at: new Date().toISOString(),
    };
    if (await appendTaskMessageOnceAsync(task.project_id, message)) {
      broadcast({
        type: 'task_message',
        payload: { task_id: task.id, project_id: task.project_id, message },
      });
    }
  }
}

/**
 * Send the parked card back to the first executable stage with the reviewers'
 * requests. Resolves true when the card moved.
 */
async function reworkCard(
  task: Task,
  group: RegisteredGroup,
  request: TaskMergeRequest,
  triggers: HostComment[],
): Promise<boolean> {
  const stage = getFirstExecutableStage(getGroupStages(group));
  if (!stage) {
    logger.warn(
      { task_id: task.id },
      'Merge request change requests found but project has no rework stage',
    );
    return false;
  }
  // Reserved like the merged-card completion: a card that is running or being
  // reset is handled on the next tick.
  const claim = claimTaskReset(task.id, task.project_id);
  if (!claim) return false;
  try {
    const fresh = await currentIdleParkedTask(task, group);
    if (!fresh) return false;
    const message = appendTaskMessage(task.project_id, {
      task_id: task.id,
      role: 'system',
      entry_type: 'stage_prompt',
      target_stage: stage.id,
      content: buildReworkPrompt(request.url, triggers),
      created_at: new Date().toISOString(),
    });
    broadcast({
      type: 'task_message',
      payload: { task_id: task.id, project_id: task.project_id, message },
    });
    await incrementTaskMergeRequestReworkRounds(task.id);
    await updateTask(task.id, { status: stage.id, completed_at: null });
    // The live board must see the move immediately; a paused project or full
    // slots mean drainProjectQueue starts nothing, so no other event carries it.
    const updated = await getTask(task.id);
    if (updated) {
      broadcast({ type: 'task_updated', payload: updated });
    }
  } finally {
    releaseTaskExecutionClaim(task.id, claim);
  }
  void Promise.resolve(drainProjectQueue(task.project_id, group)).catch(
    (error) =>
      logger.warn(
        { task_id: task.id, error: String(error) },
        'Queue drain after merge request rework failed',
      ),
  );
  return true;
}

/**
 * Handle the comments of an open request whose card is idle in the initial
 * stage. The first poll only records what is already there; later polls store
 * new comments and may send the card back to coding.
 */
export async function processMergeRequestComments(
  task: Task,
  group: RegisteredGroup,
  request: TaskMergeRequest,
  postNotice: (task: Task, content: string) => void,
): Promise<void> {
  const startedIn = tokenOwnerGeneration();
  const ownerId = await tokenOwnerId(group, request, startedIn);
  const comments = await loadComments(group, request);
  // The account may have been replaced while the host was answering: the owner
  // and the comments could belong to different accounts. Nothing is written;
  // the next tick reads again.
  if (tokenOwnerGeneration() !== startedIn) return;
  const seen = new Map<string, Set<string>>(
    Object.entries(request.commentCursor ?? {}).map(([list, ids]) => [
      list,
      new Set(ids),
    ]),
  );
  // On the first poll only what the host posted after the request was opened
  // is new; an item without a timestamp counts as already there.
  const openedAt = Date.parse(request.createdAt);
  const fresh = comments.filter(
    (comment) =>
      !seen.get(comment.list)?.has(comment.id) &&
      (request.commentCursor || comment.postedAt > openedAt),
  );
  for (const comment of comments) {
    const ids = seen.get(comment.list) ?? new Set<string>();
    ids.add(comment.id);
    seen.set(comment.list, ids);
  }
  const cursor = Object.fromEntries(
    [...seen].map(([list, ids]) => [list, [...ids]]),
  );
  const incoming = await writerComments(
    group,
    request.provider,
    fresh.filter((comment) => comment.authorId !== ownerId),
  );
  if (tokenOwnerGeneration() !== startedIn) return;
  await storeComments(task, request.provider, incoming);
  const triggers = incoming.filter(isRework);
  if (triggers.length === 0) {
    await setTaskMergeRequestCommentCursor(task.id, cursor);
    return;
  }
  if (request.reworkRounds >= MAX_REWORK_ROUNDS) {
    postNotice(
      task,
      `Rework limit reached for ${request.url}; continue in chat or move the card yourself`,
    );
  } else if (!(await reworkCard(task, group, request, triggers))) {
    // Not saved, so the next tick sees the same comments as new.
    return;
  }
  await setTaskMergeRequestCommentCursor(task.id, cursor);
}
