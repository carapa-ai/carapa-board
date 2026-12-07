/**
 * PR/MR mode (`taskMergeMode: 'pull_request'`): a finished card's branch is
 * pushed and a merge request is opened instead of merging locally; a person
 * merges it on the host. A failure never falls back to a local merge.
 */
import { configuredPublicOrigins } from '../../../lib/oauth/origins.js';
import { runGitInRepo, validatedInstance } from '../../../lib/git-ops.js';
import { logger, scrubSecretText } from '../../../logger.js';
import { scrubPublicText } from '../../chat/public-content-safety.js';
import { shellQuote } from '../../../utils.js';
import type { RegisteredGroup } from '../../../types.js';
import {
  cancelPendingStageEntryEvents,
  getExternalIssueImportByTaskId,
  getTask,
  getTaskMergeRequest,
  recordOpenTaskMergeRequest,
  type TaskMergeRequest,
} from '../db-kanban.js';
import { callIssueBoxTool, issueRepositoryFromUrl } from '../issue-import.js';
import {
  getGroupStages,
  getInitialStage,
  isAbExperimentTask,
} from '../stages.js';
import type { Task } from '../types.js';
import {
  MERGE_REQUEST_FAILED_PREFIX,
  MERGE_REQUEST_WAITING_PREFIX,
} from './merge-request-notices.js';

const TITLE_MAX_CHARS = 255;
const DESCRIPTION_MAX_BYTES = 60 * 1024;
const OUTPUT_MAX_CHARS = 1_500;
const REF_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;

export interface MergeRequestDependencies {
  runGit: typeof runGitInRepo;
  callCodeHost: typeof callIssueBoxTool;
}

const defaultDependencies: MergeRequestDependencies = {
  runGit: runGitInRepo,
  callCodeHost: callIssueBoxTool,
};

export interface MergeRequestOutcome {
  /** The branch was pushed and a merge request is waiting for a person. */
  ok: boolean;
  /** System notice that parks the card. */
  notice: string;
}

/** True when a finished card's branch goes to a merge request instead of a local merge. */
export function usesMergeRequestMode(
  task: Pick<Task, 'branch_name'>,
  group: RegisteredGroup,
): boolean {
  return group.settings?.taskMergeMode === 'pull_request' && !!task.branch_name;
}

/** Whether `task` is the variant its experiment parent picked as the winner. */
async function isSelectedAbWinner(task: Task): Promise<boolean> {
  if (!task.ab_parent_task_id) return false;
  const parent = await getTask(task.ab_parent_task_id);
  return (
    (parent?.ab_winner_task_id ?? parent?.abWinnerTaskId ?? null) === task.id
  );
}

/**
 * Whether completing `task` publishes a merge request. An unpicked A/B variant
 * keeps its ordinary skip; the picked winner (or a pick in progress, which
 * bypasses the experiment gate) is published like any other card.
 */
export async function publishesMergeRequest(
  task: Task,
  group: RegisteredGroup,
  options: { bypassAbExperimentGate?: boolean } = {},
): Promise<boolean> {
  if (!usesMergeRequestMode(task, group)) return false;
  return (
    !isAbExperimentTask(task) ||
    options.bypassAbExperimentGate === true ||
    (await isSelectedAbWinner(task))
  );
}

function isValidRef(ref: string): boolean {
  return (
    REF_PATTERN.test(ref) &&
    !ref.includes('..') &&
    !ref.startsWith('-') &&
    !ref.endsWith('.lock')
  );
}

const failure = (cause: string): MergeRequestOutcome => ({
  ok: false,
  notice: `${MERGE_REQUEST_FAILED_PREFIX} — ${cause} The card stays parked and its branch was not merged locally.`,
});

/** Parking notice for a failure before a merge request could be published. */
export const mergeRequestFailureNotice = (cause: string): string =>
  failure(cause).notice;

const waiting = (url: string, branch: string): MergeRequestOutcome => ({
  ok: true,
  notice: `${MERGE_REQUEST_WAITING_PREFIX} ${url} to be merged\n\nBranch \`${branch}\` was pushed; a person merges it on the repository host.`,
});

function clip(text: string): string {
  const scrubbed = scrubSecretText(text).trim();
  return scrubbed.length > OUTPUT_MAX_CHARS
    ? `${scrubbed.slice(0, OUTPUT_MAX_CHARS)}…`
    : scrubbed;
}

/** Cut to a byte budget without leaving half of a multi-byte character. */
export function clipBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  return bytes
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
}

interface RepositoryRemote {
  /** `http`, `https`, `ssh` or another URL scheme (an scp-like remote is `ssh`). */
  scheme: string;
  host: string;
  /** Effective port; the scheme's default when the URL names none. */
  port: string;
  /** Lower-case path without leading/trailing slash or `.git`. */
  path: string;
}

const DEFAULT_PORTS: Record<string, string> = {
  http: '80',
  https: '443',
  ssh: '22',
};

/** Scheme, host, effective port and path of an http(s), ssh or scp-like remote. */
function parseRemote(value: string): RepositoryRemote | undefined {
  const text = value.trim();
  const scp = text.match(/^[\w.-]+@([^:/]+):(.+)$/);
  let scheme: string;
  let host: string;
  let port: string;
  let path: string;
  if (scp) {
    scheme = 'ssh';
    [, host, path] = scp;
    port = DEFAULT_PORTS.ssh;
  } else {
    try {
      const url = new URL(text);
      scheme = url.protocol.replace(/:$/, '');
      host = url.hostname;
      port = url.port || DEFAULT_PORTS[scheme] || '';
      path = url.pathname;
    } catch {
      return undefined;
    }
  }
  return {
    scheme,
    host: host.toLowerCase(),
    port,
    path: path
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/, '')
      .toLowerCase(),
  };
}

/**
 * `scheme://host[:port]/path` of a remote or web URL (a default port is left
 * out): one string per server and repository, so equal strings are the same
 * server and nothing else matches. No form is assumed to imply another.
 */
function remoteIdentity(url: string): string {
  const remote = parseRemote(url);
  if (!remote) return url;
  const port =
    remote.port && remote.port !== DEFAULT_PORTS[remote.scheme]
      ? `:${remote.port}`
      : '';
  return `${remote.scheme}://${remote.host}${port}/${remote.path}`;
}

/**
 * Whether an open request may be reused for the remote now configured. The
 * request is bound to the remote it was opened through, and, for an http(s)
 * remote, also to the web identity the host reported for it. An ssh remote
 * cannot name a web server, so it only matches the very remote it was opened
 * through; any other pairing is refused rather than guessed.
 */
export function reusesOpenRequest(
  open: Pick<TaskMergeRequest, 'remote' | 'repository'>,
  repositoryUrl: string,
): boolean {
  const remote = remoteIdentity(repositoryUrl);
  if (open.remote === remote) return true;
  const scheme = parseRemote(repositoryUrl)?.scheme;
  return (
    (scheme === 'https' || scheme === 'http') && open.repository === remote
  );
}

/**
 * The issue number to close, when the card's imported issue lives in the
 * repository of the configured remote. An http(s) remote is compared with the
 * saved import identity directly; for any other form the host itself is asked
 * for the issue, so the comparison is between two web identities the host
 * reported, never between an ssh remote and a web URL.
 */
async function closingIssueNumber(
  task: Task,
  group: RegisteredGroup,
  dependencies: MergeRequestDependencies,
): Promise<number | undefined> {
  let imported = await getExternalIssueImportByTaskId(task.id);
  if (!imported && task.abParentTaskId) {
    // The imported card is the experiment parent; only its selected winner
    // carries the merge, so an unpicked variant gets no closing keyword.
    const parent = await getTask(task.abParentTaskId);
    if (parent?.abWinnerTaskId === task.id) {
      imported = await getExternalIssueImportByTaskId(parent.id);
    }
  }
  if (!imported) return undefined;
  // An http(s) remote names its web server itself: when the saved import
  // identity is that very repository, nothing needs to be asked.
  const remote = parseRemote(group.settings?.repositoryUrl ?? '');
  if (
    (remote?.scheme === 'https' || remote?.scheme === 'http') &&
    remoteIdentity(group.settings?.repositoryUrl ?? '') ===
      remoteIdentity(imported.repository)
  ) {
    return imported.issueNumber;
  }
  // Any other remote form (ssh, scp-like) cannot name its web server, so the
  // host is asked which repository serves the issue.
  try {
    const stdout = await dependencies.callCodeHost(group, 'sandbox_issues', {
      action: 'get',
      issue_number: imported.issueNumber,
    });
    const issue = JSON.parse(stdout) as Record<string, unknown>;
    const url = imported.provider === 'gitlab' ? issue.web_url : issue.html_url;
    if (typeof url !== 'string') return undefined;
    const served = issueRepositoryFromUrl(imported.provider, url);
    return remoteIdentity(served) === remoteIdentity(imported.repository)
      ? imported.issueNumber
      : undefined;
  } catch {
    // No lookup, no closing keyword; the request itself is still opened.
    return undefined;
  }
}

/**
 * Whether a stage-entry receipt belongs to the visit a card was parked in for
 * its merge request: the card has an open request and the receipt is no newer
 * than the attempt that opened it. A receipt from a later visit is not.
 */
export async function entryEventParkedForMergeRequest(event: {
  taskId: string;
  createdAt: string;
}): Promise<boolean> {
  const request = await getTaskMergeRequest(event.taskId);
  return request?.state === 'open' && event.createdAt <= request.createdAt;
}

/**
 * Drop the unstarted stage-entry work of the initial stage for a card that was
 * parked there while it waits for its merge request. `startedAt` is when the
 * parking attempt began, so a later visit of the card keeps its own receipt.
 */
export async function settleMergeRequestEntryHooks(
  task: Pick<Task, 'id' | 'project_id'>,
  group: RegisteredGroup,
  startedAt: string,
): Promise<void> {
  const parkedStageId = getInitialStage(getGroupStages(group))?.id;
  if (parkedStageId) {
    await cancelPendingStageEntryEvents(
      task.id,
      task.project_id,
      parkedStageId,
      startedAt,
    );
  }
}

async function description(
  task: Task,
  group: RegisteredGroup,
  dependencies: MergeRequestDependencies,
): Promise<string> {
  const origin = configuredPublicOrigins()[0];
  const card = origin
    ? `${origin}/board/${encodeURIComponent(task.project_id)}?taskId=${encodeURIComponent(task.id)}`
    : task.id;
  const footer = [`Opened by Carapa for card ${card}`];
  const closes = await closingIssueNumber(task, group, dependencies);
  if (closes !== undefined) footer.push(`Closes #${closes}`);
  // The text goes to a repository host others may read: besides the log
  // scrubber, drop recognizable credentials and the board's known secrets.
  const body = clipBytes(
    scrubPublicText(scrubSecretText(task.description ?? ''), group).trim(),
    DESCRIPTION_MAX_BYTES,
  );
  return `${body ? `${body}\n\n` : ''}${footer.join('\n')}`;
}

/** A GitLab merge request (`iid`, `web_url`) or a GitHub pull request (`number`, `html_url`). */
function parseMergeRequest(
  stdout: string,
  remote: string,
):
  | Omit<
      TaskMergeRequest,
      'taskId' | 'state' | 'reworkRounds' | 'commentCursor' | 'createdAt'
    >
  | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const mr = value as Record<string, unknown>;
  const positive = (n: unknown): n is number =>
    Number.isInteger(n) && (n as number) > 0;
  const gitlab = positive(mr.iid) && typeof mr.web_url === 'string';
  const github = positive(mr.number) && typeof mr.html_url === 'string';
  if (!gitlab && !github) return undefined;
  const url = (gitlab ? mr.web_url : mr.html_url) as string;
  // The host's own URL names the server and repository it opened the request in.
  const suffix = gitlab ? /\/-\/merge_requests\/\d+\/?$/ : /\/pull\/\d+\/?$/;
  const web = url.replace(suffix, '');
  return {
    provider: gitlab ? 'gitlab' : 'github',
    repository: web === url ? remote : remoteIdentity(web),
    remote,
    mrNumber: (gitlab ? mr.iid : mr.number) as number,
    url,
  };
}

function codeHostFailure(error: unknown): MergeRequestOutcome {
  const message = error instanceof Error ? error.message : String(error);
  if (/API error \(HTTP (401|403)\)/.test(message)) {
    return failure(
      'the repository server rejected the token. It needs GitLab `api` / GitHub Pull requests: read & write.',
    );
  }
  if (
    /unknown tool|tool \S+ not found|tool not found|no such tool|not registered/i.test(
      message,
    )
  ) {
    return failure(
      'CarapaBox needs `ENABLE_GIT_HOST_WRITE` and a version with `sandbox_code_host`.',
    );
  }
  if (/HTTP 409\b|already exists/i.test(message)) {
    return failure(
      `the host reports a merge request for this branch already exists; link it by hand.\n\n${clip(message)}`,
    );
  }
  if (/HTTP 422\b/.test(message)) {
    return failure(
      `the host rejected the merge request as invalid (for example the branch has no commits ahead of the target).\n\n${clip(message)}`,
    );
  }
  return failure(`opening the merge request failed.\n\n${clip(message)}`);
}

const publications = new Map<string, Promise<unknown>>();

/** Run `fn` after every earlier publication of the same card has settled. */
async function serializedPerCard<T>(
  taskId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const run = (publications.get(taskId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(fn);
  const tail = run.catch(() => undefined);
  publications.set(taskId, tail);
  try {
    return await run;
  } finally {
    if (publications.get(taskId) === tail) publications.delete(taskId);
  }
}

/**
 * Push the card's branch (never forced) and, unless an open merge request is
 * recorded, open one. Never throws; the outcome carries the parking notice.
 * One repository URL, read once, serves the whole attempt, and attempts for a
 * card run one at a time so the open-row check and the creation cannot overlap.
 */
export function pushAndOpenMergeRequest(
  task: Task,
  group: RegisteredGroup,
  dependencies: MergeRequestDependencies = defaultDependencies,
): Promise<MergeRequestOutcome> {
  return serializedPerCard(task.id, () =>
    publishBranch(task, group, dependencies),
  );
}

async function publishBranch(
  task: Task,
  group: RegisteredGroup,
  dependencies: MergeRequestDependencies,
): Promise<MergeRequestOutcome> {
  try {
    const branch = task.branch_name ?? '';
    const target = group.settings?.defaultBranch || 'develop';
    const repositoryUrl = group.settings?.repositoryUrl?.trim() ?? '';
    if (!repositoryUrl) return failure('no repository URL is set.');
    if (!isValidRef(branch) || !isValidRef(target)) {
      return failure(
        `branch name \`${branch}\` or \`${target}\` is not valid.`,
      );
    }
    // Every call below uses this copy, so a repository URL saved meanwhile
    // cannot send the push and the request to different repositories.
    const bound: RegisteredGroup = {
      ...group,
      settings: { ...group.settings, repositoryUrl },
    };
    const startedAt = new Date().toISOString();
    const existing = await getTaskMergeRequest(task.id);
    const open = existing?.state === 'open' ? existing : undefined;
    if (open && !reusesOpenRequest(open, repositoryUrl)) {
      return failure(
        `the open merge request ${scrubSecretText(open.url)} belongs to another repository than the configured ${remoteIdentity(repositoryUrl)}; close or link it by hand.`,
      );
    }
    const push = await dependencies.runGit(
      bound,
      `push origin ${shellQuote(branch)}`,
      validatedInstance(task, bound),
    );
    if (!push.ok) {
      return failure(
        `pushing branch \`${branch}\` was rejected.\n\n${clip(push.output)}`,
      );
    }
    if (open) return waiting(open.url, branch);

    let stdout: string;
    try {
      stdout = await dependencies.callCodeHost(bound, 'sandbox_code_host', {
        action: 'mr_create',
        source_branch: branch,
        target_branch: target,
        title:
          [...scrubPublicText(task.title.trim(), group)]
            .slice(0, TITLE_MAX_CHARS)
            .join('') || task.id,
        description: await description(task, bound, dependencies),
      });
    } catch (error) {
      return codeHostFailure(error);
    }
    const created = parseMergeRequest(stdout, remoteIdentity(repositoryUrl));
    if (!created) {
      return failure(
        'CarapaBox returned an unrecognised response, so the merge request could not be recorded; check the host and link it by hand.',
      );
    }
    await recordOpenTaskMergeRequest({
      taskId: task.id,
      createdAt: startedAt,
      ...created,
    });
    return waiting(created.url, branch);
  } catch (error) {
    logger.warn({ task_id: task.id, error }, 'Merge request step failed');
    return failure(`${clip(String(error))}`);
  }
}
