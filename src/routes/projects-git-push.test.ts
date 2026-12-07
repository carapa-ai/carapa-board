/**
 * POST /projects/:pid/git/push — the box qualifies a bare push source as
 * refs/heads/<src>, so the route must publish the captured commit through a
 * fully qualified snapshot ref and always remove that ref afterwards.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createUser, initDatabase } from '../db.js';
import { withProjectGitLock } from '../lib/git-ops.js';
import { getSandboxClient } from '../lib/mcp-client.js';
import {
  loadState,
  registerGroup,
  registeredGroups,
  unregisterGroup,
} from '../state-manager.js';
import type { RegisteredGroup } from '../types.js';
import projectsRouter from './projects.js';

const folder = `git-push-${process.pid}`;
const jid = `${folder}@web`;
const sha = 'a'.repeat(40);
const url = 'https://example.test/repo.git';
const SNAPSHOT = 'refs/board/push-snapshot';
// Nested repository of the main checkout, as the inspect hook reports it.
const REPO = 'plugins/demo';
const HOOK_URL = 'https://hook-reported.test/demo.git';
// CarapaBox's pinned path accepts SSH URLs only, so a confirmable URL is SSH.
const STORED_URL = 'git@stored.test:demo.git';
const hookEntry = {
  name: 'demo',
  path: REPO,
  base: 'HEAD',
  branch: 'develop',
  head: sha,
  files: [],
  patch: '',
  remote_name: 'origin',
  remote_url: HOOK_URL,
};

let server: Server;
let baseUrl: string;
let userId: string;
let commands: string[];
let calls: { command: string; remoteUrl?: string }[];
let hookRepositories: Record<string, unknown>[];
/** Answer of the keyless `config --get-regexp '^remote\..*\.url$'` call. */
let configOutput: string;
/** Answer of `for-each-ref` calls (the sync status reads its two refs). */
let refsOutput: string;
/** Answer of `rev-list --left-right --count` calls, when set. */
let countOutput: string | undefined;
let fail: (command: string) => boolean;
let restore: () => void;
let onArrive: () => void = () => {};
// Extra answers for the promote routes: per-ref `rev-parse` SHAs, refs that do
// not resolve, per-range `rev-list --count` answers, `merge-base
// --is-ancestor` pairs that are not ancestors, and the `worktree list` /
// `log` outputs.
let revParseShas: Record<string, string>;
let revParseMissing: Set<string>;
// When set, `for-each-ref` answers per quoted refs/heads/<branch> argument from
// this set (empty output when the branch is absent), for the local-branch
// existence reads of sync-status.
let localBranches: Set<string> | null;
let revListCounts: Record<string, number | 'error'>;
let mergeBaseNotAncestor: Set<string>;
let worktreeOutput: string;
let logOutput: string;

/** First quoted ref argument of a git command, for the per-ref answers. */
function quotedRef(command: string): string | undefined {
  return /'(refs\/[^']+)'/.exec(command)?.[1];
}

/** Promote-specific failure of a command (missing ref, failed count, …). */
function promoteCommandError(command: string): boolean {
  if (command.includes('rev-parse')) {
    const ref = quotedRef(command);
    if (ref && revParseMissing.has(ref)) return true;
  }
  if (command.includes('rev-list')) {
    const ref = quotedRef(command);
    if (ref && revListCounts[ref] === 'error') return true;
  }
  if (command.includes('merge-base --is-ancestor')) {
    const refs = [...command.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    if (mergeBaseNotAncestor.has(refs.join(' '))) return true;
  }
  return false;
}

function group(): RegisteredGroup {
  return {
    name: folder,
    folder,
    trigger: '!',
    added_at: new Date().toISOString(),
    user_id: userId,
    is_main: false,
    settings: { defaultBranch: 'main', repositoryUrl: url },
  };
}

async function push() {
  const response = await fetch(`${baseUrl}/projects/${folder}/git/push`, {
    method: 'POST',
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
  userId = (await createUser(`git-push-${process.pid}`, 'password')).id;
  await registerGroup(jid, group());

  const spy = spyOn(getSandboxClient(), 'sandboxGit').mockImplementation(
    async (
      _name: string,
      command: string,
      _instance?: string,
      _service?: string,
      options?: { remoteUrl?: string },
    ) => {
      commands.push(command);
      calls.push({ command, remoteUrl: options?.remoteUrl });
      let isError = fail(command) || promoteCommandError(command);
      let stdout = 'out';
      if (command.includes('worktree list')) stdout = worktreeOutput;
      else if (command.includes('log -n ')) stdout = logOutput;
      else if (command.includes('merge-base --is-ancestor')) stdout = '';
      else if (command.includes('rev-parse')) {
        const ref = quotedRef(command);
        if (ref && revParseMissing.has(ref)) {
          isError = true;
          stdout = '';
        } else {
          stdout = `${(ref && revParseShas[ref]) || sha}\n`;
        }
      } else if (command.includes('rev-list')) {
        const ref = quotedRef(command) ?? '';
        const answer = revListCounts[ref];
        if (answer === 'error') {
          isError = true;
          stdout = '';
        } else if (answer !== undefined) stdout = `${answer}\n`;
        else if (countOutput !== undefined) stdout = countOutput;
      } else if (command.includes('config --get-regexp')) stdout = configOutput;
      else if (command.includes('for-each-ref')) {
        if (localBranches) {
          const heads = [...command.matchAll(/'(refs\/heads\/[^']+)'/g)].map(
            (m) => m[1],
          );
          stdout = heads
            .filter((r) => localBranches!.has(r.slice('refs/heads/'.length)))
            .join('\n');
        } else {
          stdout = refsOutput;
        }
      }
      return {
        isError,
        stdout,
      } as Awaited<
        ReturnType<ReturnType<typeof getSandboxClient>['sandboxGit']>
      >;
    },
  );
  const branchSpy = spyOn(
    getSandboxClient(),
    'sandboxBranch',
  ).mockImplementation(async (_name: string, action: string) => {
    return {
      isError: false,
      stdout:
        action === 'inspect'
          ? JSON.stringify({ repositories: hookRepositories })
          : '',
    } as Awaited<
      ReturnType<ReturnType<typeof getSandboxClient>['sandboxBranch']>
    >;
  });
  restore = () => {
    spy.mockRestore();
    branchSpy.mockRestore();
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    registeredGroups[jid] ??= group();
    if (req.method === 'POST') onArrive();
    const agent = req.header('x-test-agent');
    if (agent) {
      Object.assign(req, {
        authCredentialKind: 'agent',
        tokenScope: {
          group_folder: folder,
          ...(agent === 'run' ? { task_id: 't', run_id: 'r' } : {}),
        },
      });
    } else {
      Object.assign(req, { authUser: { id: userId, role: 'user' } });
    }
    next();
  });
  app.use(projectsRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  restore();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await unregisterGroup(jid);
});

beforeEach(() => {
  commands = [];
  calls = [];
  hookRepositories = [{ ...hookEntry }];
  configOutput = '';
  refsOutput = 'out';
  countOutput = undefined;
  fail = () => false;
  revParseShas = {};
  revParseMissing = new Set();
  localBranches = null;
  revListCounts = {};
  mergeBaseNotAncestor = new Set();
  worktreeOutput = '';
  logOutput = '';
  const settings = registeredGroups[jid]?.settings;
  if (settings) delete settings.confirmedNestedRepositoryRemotes;
});

describe('POST /projects/:pid/git/push', () => {
  test('pushes a qualified snapshot ref, removes it, then records tracking', async () => {
    const res = await push();

    expect(res.status).toBe(200);
    expect(res.body.warning).toBeUndefined();
    expect(commands).toEqual([
      expect.stringContaining('config --get-regexp'),
      expect.stringContaining('rev-parse'),
      `update-ref '${SNAPSHOT}' '${sha}'`,
      `push -- '${url}' '${SNAPSHOT}:refs/heads/main'`,
      `update-ref -d '${SNAPSHOT}'`,
      expect.stringMatching(new RegExp(`^update-ref '[^']+' '${sha}'$`)),
    ]);
    expect(res.body.results).toEqual([
      { remote: url, ok: true, output: 'out' },
    ]);
    expect(commands.some((c) => c.includes(`${sha}:`))).toBe(false);
  });

  test('removes the snapshot and skips tracking when the push fails', async () => {
    fail = (c) => c.startsWith('push');

    const res = await push();

    expect(res.status).toBe(500);
    expect(res.body.output).toBe('out');
    expect(commands.slice(2)).toEqual([
      `update-ref '${SNAPSHOT}' '${sha}'`,
      `push -- '${url}' '${SNAPSHOT}:refs/heads/main'`,
      `update-ref -d '${SNAPSHOT}'`,
    ]);
  });

  test('warns, after removing the snapshot, when tracking cannot be refreshed', async () => {
    fail = (c) => c.startsWith('update-ref') && !c.includes(SNAPSHOT);

    const res = await push();

    expect(res.status).toBe(200);
    expect(res.body.warning).toContain('ahead/behind may be stale');
    expect(commands[4]).toBe(`update-ref -d '${SNAPSHOT}'`);
    expect(commands).toHaveLength(6);
  });

  test('a failed snapshot delete does not fail a successful push', async () => {
    fail = (c) => c === `update-ref -d '${SNAPSHOT}'`;

    const res = await push();

    expect(res.status).toBe(200);
  });

  test('waits for the project git lock, whatever the repository mode', async () => {
    let release!: () => void;
    const held = withProjectGitLock(
      folder,
      () => new Promise<void>((resolve) => (release = resolve)),
      { waitForCompletion: true },
    );
    const arrived = new Promise<void>((resolve) => (onArrive = resolve));

    const pending = push();
    await arrived;
    // A full round trip on another connection: an unlocked handler would
    // already have issued its first git command by now.
    await fetch(`${baseUrl}/projects/${folder}/lock-barrier`);
    const ranWhileHeld = [...commands];
    release();
    await held;
    const res = await pending;

    expect(ranWhileHeld).toEqual([]);
    expect(res.status).toBe(200);
    expect(commands).toHaveLength(6);
  });
});

describe('agent credentials', () => {
  test.each(
    (['push', 'fetch', 'pull'] as const).flatMap((action) =>
      (['1', 'run'] as const).map((kind) => [action, kind] as const),
    ),
  )('refuses git %s for an agent credential (%s)', async (action, kind) => {
    const res = await fetch(`${baseUrl}/projects/${folder}/git/${action}`, {
      method: 'POST',
      headers: { 'x-test-agent': kind },
    });

    expect(res.status).toBe(403);
    expect(commands).toEqual([]);
  });
});

/** Store a confirmed remote URL for the nested repository under test. */
function confirmStored(remote = 'origin', confirmedUrl = STORED_URL) {
  const group = registeredGroups[jid];
  group.settings = {
    ...group.settings,
    confirmedNestedRepositoryRemotes: {
      [REPO]: { [remote]: confirmedUrl },
    },
  };
}

async function postGit(action: string, body?: unknown) {
  const response = await fetch(`${baseUrl}/projects/${folder}/git/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

describe('nested repository sync (repository parameter)', () => {
  test('fetch with repository runs a -C prefixed command against the stored URL and pins it as remoteUrl', async () => {
    confirmStored();

    const res = await postGit('fetch', { repository: REPO });

    expect(res.status).toBe(200);
    const fetchCalls = calls.filter((c) => c.command.includes('fetch --'));
    expect(fetchCalls).toEqual([
      {
        command: `-C '${REPO}' fetch --no-tags -- '${STORED_URL}' '+refs/heads/develop:refs/remotes/carapa-sync/develop'`,
        remoteUrl: STORED_URL,
      },
    ]);
    // The URL the hook reports is never used for a git command or pinned.
    expect(calls.every((c) => !c.command.includes(HOOK_URL))).toBe(true);
    expect(calls.every((c) => c.remoteUrl !== HOOK_URL)).toBe(true);
  });

  test('push with repository pushes the snapshot ref through the stored URL inside the nested repository', async () => {
    confirmStored();

    const res = await postGit('push', { repository: REPO });

    expect(res.status).toBe(200);
    expect(commands).toEqual([
      expect.stringContaining(`-C '${REPO}' config --get-regexp`),
      `-C '${REPO}' rev-parse --verify 'refs/heads/develop^{commit}'`,
      `-C '${REPO}' update-ref '${SNAPSHOT}' '${sha}'`,
      `-C '${REPO}' push -- '${STORED_URL}' '${SNAPSHOT}:refs/heads/develop'`,
      `-C '${REPO}' update-ref -d '${SNAPSHOT}'`,
      `-C '${REPO}' update-ref 'refs/remotes/carapa-sync/develop' '${sha}'`,
    ]);
    // The push call pins the stored URL it addresses; local-only calls stay
    // keyless, and the hook-reported URL is never used or pinned.
    const pushCalls = calls.filter((c) => c.command.includes('push --'));
    expect(pushCalls).toEqual([
      {
        command: `-C '${REPO}' push -- '${STORED_URL}' '${SNAPSHOT}:refs/heads/develop'`,
        remoteUrl: STORED_URL,
      },
    ]);
    expect(calls.every((c) => !c.command.includes(HOOK_URL))).toBe(true);
    expect(calls.every((c) => c.remoteUrl !== HOOK_URL)).toBe(true);
  });

  test('without a stored URL fetch, pull and push answer 409 and run no git command', async () => {
    for (const action of ['fetch', 'pull', 'push']) {
      commands = [];
      calls = [];
      const res = await postGit(action, { repository: REPO });
      expect(res.status).toBe(409);
      expect(String(res.body.error)).toContain('confirm');
      expect(commands).toEqual([]);
    }
  });

  test('a detached-HEAD nested repository answers 409 and runs no git command', async () => {
    confirmStored();
    const { remote_name, remote_url, ...detached } = hookEntry;
    hookRepositories = [{ ...detached, branch: 'HEAD' }];

    const res = await postGit('push', { repository: REPO });

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('detached');
    expect(commands).toEqual([]);
  });

  test('an unknown or unsafe repository answers 400 and runs no git command', async () => {
    for (const repository of ['plugins/unknown', '../outside', '-C/tmp', '.']) {
      const res = await postGit('fetch', { repository });
      expect(res.status).toBe(400);
    }
    // Also when the hook does not report the path now.
    hookRepositories = [];
    const res = await postGit('fetch', { repository: REPO });
    expect(res.status).toBe(400);
    expect(commands).toEqual([]);
  });

  test('sync-status with repository reports the hook and stored URLs and needsConfirmation', async () => {
    confirmStored();

    const response = await fetch(
      `${baseUrl}/projects/${folder}/git/sync-status?repository=${encodeURIComponent(REPO)}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    expect(body.reportedUrl).toBe(HOOK_URL);
    expect(body.remoteName).toBe('origin');
    expect(body.confirmedUrl).toBe(STORED_URL);
    expect(body.needsConfirmation).toBe(true);
    // The status is local-only: commands run in the nested repository with
    // no pinned remote URL at all.
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.every((c) => c.startsWith(`-C '${REPO}' `))).toBe(true);
    expect(calls.every((c) => c.remoteUrl === undefined)).toBe(true);
  });

  test('sync-status needsConfirmation is false when the stored URL matches the reported one', async () => {
    confirmStored('origin', HOOK_URL);

    const response = await fetch(
      `${baseUrl}/projects/${folder}/git/sync-status?repository=${encodeURIComponent(REPO)}`,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(body.confirmedUrl).toBe(HOOK_URL);
    expect(body.needsConfirmation).toBe(false);
  });

  test('sync-status with an unknown repository answers 400 and runs no git command', async () => {
    const response = await fetch(
      `${baseUrl}/projects/${folder}/git/sync-status?repository=plugins/unknown`,
    );
    expect(response.status).toBe(400);
    expect(commands).toEqual([]);
  });

  test('confirm-remote stores exactly the submitted URL and leaves other stored remotes untouched', async () => {
    const group = registeredGroups[jid];
    group.settings = {
      ...group.settings,
      confirmedNestedRepositoryRemotes: {
        [REPO]: { upstream: 'https://example.test/upstream.git' },
      },
    };

    const res = await postGit('confirm-remote', {
      repository: REPO,
      remote: 'origin',
      url: STORED_URL,
    });

    expect(res.status).toBe(200);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toEqual({
      [REPO]: {
        upstream: 'https://example.test/upstream.git',
        origin: STORED_URL,
      },
    });
  });

  test('confirm-remote rejects a remote the hook does not report now', async () => {
    const res = await postGit('confirm-remote', {
      repository: REPO,
      remote: 'upstream',
      url: STORED_URL,
    });

    expect(res.status).toBe(400);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toBeUndefined();
  });

  test('confirm-remote rejects an unsafe URL', async () => {
    const res = await postGit('confirm-remote', {
      repository: REPO,
      remote: 'origin',
      url: 'https://example.test/x.git\n-evil',
    });

    expect(res.status).toBe(400);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toBeUndefined();
  });

  test('an explicit branch must be a configured branch: the configured default is accepted, the hook-reported branch is refused', async () => {
    confirmStored();
    hookRepositories = [{ ...hookEntry, branch: 'feature-x' }];
    // The project's configured default branch is `main` (see group()).
    const okRes = await postGit('fetch', { repository: REPO, branch: 'main' });
    expect(okRes.status).toBe(200);
    expect(
      calls.filter((c) => c.command.includes('fetch --')).map((c) => c.command),
    ).toEqual([
      `-C '${REPO}' fetch --no-tags -- '${STORED_URL}' '+refs/heads/main:refs/remotes/carapa-sync/main'`,
    ]);

    commands = [];
    calls = [];
    const badRes = await postGit('fetch', {
      repository: REPO,
      branch: 'feature-x',
    });
    expect(badRes.status).toBe(400);
    expect(commands).toEqual([]);
  });
});

async function sendGit(method: string, action: string, body?: unknown) {
  const response = await fetch(`${baseUrl}/projects/${folder}/git/${action}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

// The project's own checkout has remotes beyond the primary: `origin` carries
// the project's `repositoryUrl` (the primary), the others are extras that need
// a stored, user-confirmed SSH URL before the board pushes or fetches them.
const ALPHA_URL = 'git@alpha-confirmed.test:alpha.git';
const BETA_URL = 'git@beta-confirmed.test:beta.git';
const MULTI_REMOTE_CONFIG = [
  `remote.origin.url ${url}`,
  'remote.alpha.url git@alpha-config.test:alpha.git',
  'remote.beta.url git@beta-config.test:beta.git',
  'remote.gamma.url git@gamma-config.test:gamma.git',
].join('\n');

function confirmProjectRemotes(remotes: Record<string, string>) {
  const group = registeredGroups[jid];
  group.settings = {
    ...group.settings,
    confirmedNestedRepositoryRemotes: { '.': remotes },
  };
}

describe('push to every confirmed remote of the project', () => {
  beforeEach(() => {
    configOutput = MULTI_REMOTE_CONFIG;
    confirmProjectRemotes({ alpha: ALPHA_URL, beta: BETA_URL });
  });

  test('pushes primary first, then the confirmed extras in name order; a failing second remote still lets the third run', async () => {
    fail = (c) => c.startsWith('push') && c.includes(ALPHA_URL);

    const res = await push();

    // Exactly three push commands: primary, then alpha, then beta in name
    // order — the failed alpha push did not stop beta; the unconfirmed gamma
    // gets no command at all.
    const pushCalls = calls.filter((c) => c.command.startsWith('push --'));
    expect(pushCalls.map((c) => c.command)).toEqual([
      `push -- '${url}' '${SNAPSHOT}:refs/heads/main'`,
      `push -- '${ALPHA_URL}' '${SNAPSHOT}:refs/heads/main'`,
      `push -- '${BETA_URL}' '${SNAPSHOT}:refs/heads/main'`,
    ]);
    // Each call pins exactly the URL its command addresses.
    expect(pushCalls.map((c) => c.remoteUrl)).toEqual([
      url,
      ALPHA_URL,
      BETA_URL,
    ]);
    expect(commands.some((c) => c.includes('gamma'))).toBe(false);
    // Snapshot removed, tracking refs set only for the successful remotes:
    // primary and beta, not the failed alpha.
    expect(commands).toContain(`update-ref -d '${SNAPSHOT}'`);
    expect(commands).toContain(
      `update-ref 'refs/remotes/carapa-sync/main' '${sha}'`,
    );
    expect(commands).toContain(
      `update-ref 'refs/board/remotes/beta/main' '${sha}'`,
    );
    expect(commands.some((c) => c.includes('refs/board/remotes/alpha'))).toBe(
      false,
    );

    expect(res.status).toBe(500);
    expect(String(res.body.error)).toContain('alpha');
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'alpha', ok: false, output: 'out' },
      { remote: 'beta', ok: true, output: 'out' },
      { remote: 'gamma', ok: false, skipped: 'needs-confirmation' },
    ]);
  });

  test('answers 200 when every attempted push succeeded, still reporting the skipped remote', async () => {
    const res = await push();

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'alpha', ok: true, output: 'out' },
      { remote: 'beta', ok: true, output: 'out' },
      { remote: 'gamma', ok: false, skipped: 'needs-confirmation' },
    ]);
  });

  test('a remote named like an Object.prototype property is never treated as confirmed', async () => {
    configOutput = [
      `remote.origin.url ${url}`,
      'remote.constructor.url git@constructor-config.test:x.git',
    ].join('\n');
    confirmProjectRemotes({});

    const res = await push();

    // Only the primary is pushed; `constructor` matches the remote-name
    // pattern but has no own stored entry, so it is skipped, and no command
    // ever carries its URL.
    const pushCalls = calls.filter((c) => c.command.startsWith('push --'));
    expect(pushCalls.map((c) => c.command)).toEqual([
      `push -- '${url}' '${SNAPSHOT}:refs/heads/main'`,
    ]);
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'constructor', ok: false, skipped: 'needs-confirmation' },
    ]);
  });
});

describe('fetch from every confirmed remote of the project', () => {
  test('fetches the primary, then each confirmed extra into its own tracking ref', async () => {
    configOutput = MULTI_REMOTE_CONFIG;
    confirmProjectRemotes({ alpha: ALPHA_URL });

    const res = await postGit('fetch');

    expect(res.status).toBe(200);
    const fetchCalls = calls.filter((c) => c.command.includes('fetch --'));
    expect(fetchCalls).toEqual([
      {
        command: `fetch --no-tags -- '${url}' '+refs/heads/main:refs/remotes/carapa-sync/main'`,
        remoteUrl: url,
      },
      {
        command: `fetch --no-tags -- '${ALPHA_URL}' '+refs/heads/main:refs/board/remotes/alpha/main'`,
        remoteUrl: ALPHA_URL,
      },
    ]);
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'alpha', ok: true, output: 'out' },
      { remote: 'beta', ok: false, skipped: 'needs-confirmation' },
      { remote: 'gamma', ok: false, skipped: 'needs-confirmation' },
    ]);
  });

  test('a failed extra fetch is reported but does not fail the primary fetch', async () => {
    configOutput = MULTI_REMOTE_CONFIG;
    confirmProjectRemotes({ alpha: ALPHA_URL });
    fail = (c) => c.includes('fetch --') && c.includes(ALPHA_URL);

    const res = await postGit('fetch');

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'alpha', ok: false, output: 'out' },
      { remote: 'beta', ok: false, skipped: 'needs-confirmation' },
      { remote: 'gamma', ok: false, skipped: 'needs-confirmation' },
    ]);
  });
});

describe('sync-status remotes list', () => {
  test('lists the project remotes with their role, confirmation state and counts', async () => {
    configOutput = MULTI_REMOTE_CONFIG;
    confirmProjectRemotes({ alpha: ALPHA_URL });
    refsOutput = 'refs/heads/main\nrefs/remotes/carapa-sync/main';
    countOutput = '1\t2';
    // Extra remotes without a tracking ref: their rev-list fails (only alpha
    // was ever fetched).
    fail = (c) => c.includes('refs/board/remotes/') && !c.includes('alpha');

    const response = await fetch(
      `${baseUrl}/projects/${folder}/git/sync-status`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    expect(body.ahead).toBe(1);
    expect(body.behind).toBe(2);
    expect(body.remotes).toEqual([
      {
        name: 'alpha',
        url: 'git@alpha-config.test:alpha.git',
        primary: false,
        confirmed: true,
        needsConfirmation: false,
        ahead: 1,
        behind: 2,
        fetched: true,
      },
      {
        name: 'beta',
        url: 'git@beta-config.test:beta.git',
        primary: false,
        confirmed: false,
        needsConfirmation: true,
      },
      {
        name: 'gamma',
        url: 'git@gamma-config.test:gamma.git',
        primary: false,
        confirmed: false,
        needsConfirmation: true,
      },
      {
        name: 'origin',
        url,
        primary: true,
        confirmed: true,
        needsConfirmation: false,
        ahead: 1,
        behind: 2,
        fetched: true,
      },
    ]);
    // The remotes are read keyless: the config read and the extra remotes'
    // count reads pin no remote URL (the primary status calls keep the
    // project's effective pin, as before).
    const remotesReads = calls.filter(
      (c) =>
        c.command.includes('config --get-regexp') ||
        c.command.includes('refs/board/remotes/'),
    );
    expect(remotesReads.length).toBeGreaterThan(0);
    expect(remotesReads.every((c) => c.remoteUrl === undefined)).toBe(true);
  });
});

describe('confirm-remote for the project repository (".")', () => {
  const PROJECT_CONFIG = [
    `remote.origin.url ${url}`,
    'remote.Mycode.url git@client-config.test:repo.git',
  ].join('\n');

  test('stores a confirmed extra project remote under the "." key', async () => {
    configOutput = PROJECT_CONFIG;

    const res = await postGit('confirm-remote', {
      repository: '.',
      remote: 'Mycode',
      url: 'git@client-confirmed.test:repo.git',
    });

    expect(res.status).toBe(200);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toEqual({ '.': { Mycode: 'git@client-confirmed.test:repo.git' } });
  });

  test('refuses an HTTPS URL: CarapaBox accepts SSH URLs only', async () => {
    configOutput = PROJECT_CONFIG;

    const res = await postGit('confirm-remote', {
      repository: '.',
      remote: 'Mycode',
      url: 'https://client.test/repo.git',
    });

    expect(res.status).toBe(400);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toBeUndefined();
  });

  test('refuses a remote the project config does not have now', async () => {
    configOutput = PROJECT_CONFIG;

    const res = await postGit('confirm-remote', {
      repository: '.',
      remote: 'Nope',
      url: 'git@nope.test:repo.git',
    });

    expect(res.status).toBe(400);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toBeUndefined();
  });

  test('DELETE drops one stored remote, POST with url null drops it too', async () => {
    configOutput = PROJECT_CONFIG;
    confirmProjectRemotes({
      Mycode: 'git@client-confirmed.test:repo.git',
      other: 'git@other.test:repo.git',
    });

    const del = await sendGit('DELETE', 'confirm-remote', {
      repository: '.',
      remote: 'Mycode',
    });
    expect(del.status).toBe(200);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toEqual({ '.': { other: 'git@other.test:repo.git' } });

    const nul = await postGit('confirm-remote', {
      repository: '.',
      remote: 'other',
      url: null,
    });
    expect(nul.status).toBe(200);
    expect(
      registeredGroups[jid].settings?.confirmedNestedRepositoryRemotes,
    ).toEqual({});
  });
});

// Promote: fast-forward the release branch to the default branch and push
// both to every confirmed remote. The project under test gets a release
// branch next to its default branch, one extra confirmed remote, and a
// per-ref/per-range git state.
const SOURCE = 'develop';
const TARGET = 'main';
const SOURCE_SHA = 'b'.repeat(40);
const TARGET_SHA = 'c'.repeat(40);
const REMOTE_TARGET_SHA = 'd'.repeat(40);
const EXTRA_URL = 'git@extra-confirmed.test:repo.git';
const PROMOTE_CONFIG = [
  `remote.origin.url ${url}`,
  'remote.extra.url git@extra-config.test:repo.git',
].join('\n');

async function promote(body?: unknown) {
  const response = await fetch(`${baseUrl}/projects/${folder}/git/promote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? { expectedSourceSha: SOURCE_SHA }),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

describe('POST /projects/:pid/git/promote', () => {
  beforeEach(() => {
    const group = registeredGroups[jid];
    group.settings = {
      ...group.settings,
      defaultBranch: SOURCE,
      releaseBranch: TARGET,
    };
    configOutput = PROMOTE_CONFIG;
    confirmProjectRemotes({ extra: EXTRA_URL });
    // Both branches exist locally, the target is an ancestor of the source,
    // the primary's tracking refs agree, the range has commits, and only the
    // source is checked out.
    revParseShas = {
      [`refs/heads/${SOURCE}^{commit}`]: SOURCE_SHA,
      [`refs/heads/${TARGET}^{commit}`]: TARGET_SHA,
      [`refs/remotes/carapa-sync/${TARGET}`]: REMOTE_TARGET_SHA,
    };
    revListCounts = {
      [`refs/heads/${SOURCE}..refs/remotes/carapa-sync/${SOURCE}`]: 0,
      [`refs/heads/${TARGET}..refs/heads/${SOURCE}`]: 2,
    };
    worktreeOutput = `worktree /repo\nHEAD ${SOURCE_SHA}\nbranch refs/heads/${SOURCE}\n`;
  });

  test('happy path with one confirmed extra remote: exactly two pushes, primary first, each with both refspecs and no "+"; the local target moves with the old-value form of update-ref only after the primary push', async () => {
    const res = await promote();

    expect(res.status).toBe(200);
    const pushCalls = calls.filter((c) => c.command.startsWith('push --'));
    expect(pushCalls.map((c) => c.command)).toEqual([
      `push -- '${url}' '${SNAPSHOT}:refs/heads/${SOURCE}' '${SNAPSHOT}:refs/heads/${TARGET}'`,
      `push -- '${EXTRA_URL}' '${SNAPSHOT}:refs/heads/${SOURCE}' '${SNAPSHOT}:refs/heads/${TARGET}'`,
    ]);
    // No refspec is forced, and each call pins exactly the URL its command
    // addresses.
    expect(pushCalls.every((c) => !c.command.includes('+'))).toBe(true);
    expect(pushCalls.map((c) => c.remoteUrl)).toEqual([url, EXTRA_URL]);
    // The local target moves with the old-value form of update-ref, after the
    // primary push succeeded.
    const primaryPushIndex = commands.findIndex((c) =>
      c.startsWith(`push -- '${url}'`),
    );
    const moveIndex = commands.findIndex(
      (c) =>
        c ===
        `update-ref 'refs/heads/${TARGET}' '${SOURCE_SHA}' '${TARGET_SHA}'`,
    );
    expect(primaryPushIndex).toBeGreaterThanOrEqual(0);
    expect(moveIndex).toBeGreaterThan(primaryPushIndex);
    // The snapshot is pinned before and removed after the pushes, and both
    // branches' tracking refs are set for both pushed remotes.
    expect(commands).toContain(`update-ref '${SNAPSHOT}' '${SOURCE_SHA}'`);
    expect(commands).toContain(`update-ref -d '${SNAPSHOT}'`);
    expect(commands).toContain(
      `update-ref 'refs/remotes/carapa-sync/${SOURCE}' '${SOURCE_SHA}'`,
    );
    expect(commands).toContain(
      `update-ref 'refs/remotes/carapa-sync/${TARGET}' '${SOURCE_SHA}'`,
    );
    expect(commands).toContain(
      `update-ref 'refs/board/remotes/extra/${SOURCE}' '${SOURCE_SHA}'`,
    );
    expect(commands).toContain(
      `update-ref 'refs/board/remotes/extra/${TARGET}' '${SOURCE_SHA}'`,
    );
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: true, output: 'out' },
      { remote: 'extra', ok: true, output: 'out' },
    ]);
  });

  test("when the primary's tracking target is not an ancestor of the source, answers 409 and sends no push command", async () => {
    mergeBaseNotAncestor.add(
      `refs/remotes/carapa-sync/${TARGET} refs/heads/${SOURCE}`,
    );

    const res = await promote();

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('fast-forward');
    expect(commands.some((c) => c.startsWith('push'))).toBe(false);
  });

  test('when expectedSourceSha differs, answers 409 and sends no push command', async () => {
    const res = await promote({ expectedSourceSha: 'e'.repeat(40) });

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('changed');
    expect(commands.some((c) => c.startsWith('push'))).toBe(false);
  });

  test('when the primary push fails, the local target is not moved and the extras are not attempted', async () => {
    fail = (c) => c.startsWith('push') && c.includes(url);

    const res = await promote();

    expect(res.status).toBe(500);
    const pushCalls = calls.filter((c) => c.command.startsWith('push --'));
    expect(pushCalls).toHaveLength(1);
    expect(
      commands.some((c) => c.includes(`refs/heads/${TARGET}' '${SOURCE_SHA}'`)),
    ).toBe(false);
    expect(res.body.results).toEqual([
      { remote: 'origin', ok: false, output: 'out' },
      { remote: 'extra', ok: false, skipped: 'primary-failed' },
    ]);
  });

  test('answers 400 without a release branch configured, running no git command', async () => {
    const group = registeredGroups[jid];
    const { releaseBranch: _removed, ...settings } = group.settings!;
    group.settings = settings;

    const res = await promote();

    expect(res.status).toBe(400);
    expect(commands).toEqual([]);
  });

  test('a branch other than the default or release branch answers 400 on the sync routes and runs no git command', async () => {
    for (const action of ['push', 'fetch', 'pull']) {
      commands = [];
      const res = await postGit(action, { branch: 'feature-x' });
      expect(res.status).toBe(400);
    }
    const status = await fetch(
      `${baseUrl}/projects/${folder}/git/sync-status?branch=feature-x`,
    );
    expect(status.status).toBe(400);
    expect(commands).toEqual([]);
  });

  test('the release branch is accepted as the branch parameter of the sync routes', async () => {
    const res = await postGit('fetch', { branch: TARGET });

    expect(res.status).toBe(200);
    const fetchCalls = calls.filter((c) => c.command.includes('fetch --'));
    expect(fetchCalls[0].command).toBe(
      `fetch --no-tags -- '${url}' '+refs/heads/${TARGET}:refs/remotes/carapa-sync/${TARGET}'`,
    );
  });

  test('with a repository, promotes the configured default branch, not the nested checkout branch', async () => {
    hookRepositories = [{ ...hookEntry, branch: 'feature-x' }];
    confirmStored();
    configOutput = `remote.origin.url ${STORED_URL}`;

    const res = await promote({
      repository: REPO,
      expectedSourceSha: SOURCE_SHA,
    });

    expect(res.status).toBe(200);
    const fetchCalls = calls.filter((c) => c.command.includes('fetch --'));
    expect(fetchCalls.map((c) => c.command)).toEqual([
      `-C '${REPO}' fetch --no-tags -- '${STORED_URL}' '+refs/heads/${SOURCE}:refs/remotes/carapa-sync/${SOURCE}'`,
      `-C '${REPO}' fetch --no-tags -- '${STORED_URL}' '+refs/heads/${TARGET}:refs/remotes/carapa-sync/${TARGET}'`,
    ]);
    const pushCalls = calls.filter((c) => c.command.includes('push --'));
    expect(pushCalls.map((c) => c.command)).toEqual([
      `-C '${REPO}' push -- '${STORED_URL}' '${SNAPSHOT}:refs/heads/${SOURCE}' '${SNAPSHOT}:refs/heads/${TARGET}'`,
    ]);
    expect(commands.some((c) => c.includes('feature-x'))).toBe(false);
  });

  test('an empty range with a lagging confirmed extra is the accepted retry: pushes run again', async () => {
    revListCounts[`refs/heads/${TARGET}..refs/heads/${SOURCE}`] = 0;
    // The first attempt moved the local target and the primary's tracking
    // ref, but the extra remote's tracking ref still lags at the old SHA.
    revParseShas[`refs/heads/${TARGET}^{commit}`] = SOURCE_SHA;
    revParseShas[`refs/remotes/carapa-sync/${TARGET}`] = SOURCE_SHA;
    revParseShas[`refs/board/remotes/extra/${TARGET}`] = TARGET_SHA;

    const res = await promote();

    expect(res.status).toBe(200);
    const pushCalls = calls.filter((c) => c.command.startsWith('push --'));
    expect(pushCalls).toHaveLength(2);
    expect(pushCalls.map((c) => c.command)).toEqual([
      `push -- '${url}' '${SNAPSHOT}:refs/heads/${SOURCE}' '${SNAPSHOT}:refs/heads/${TARGET}'`,
      `push -- '${EXTRA_URL}' '${SNAPSHOT}:refs/heads/${SOURCE}' '${SNAPSHOT}:refs/heads/${TARGET}'`,
    ]);
  });

  test('an empty range with every pushed remote already at the source commit answers 409 (already promoted) and sends no push', async () => {
    revListCounts[`refs/heads/${TARGET}..refs/heads/${SOURCE}`] = 0;
    revParseShas[`refs/heads/${TARGET}^{commit}`] = SOURCE_SHA;
    revParseShas[`refs/remotes/carapa-sync/${TARGET}`] = SOURCE_SHA;
    revParseShas[`refs/board/remotes/extra/${TARGET}`] = SOURCE_SHA;

    const res = await promote();

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('already promoted');
    expect(commands.some((c) => c.startsWith('push'))).toBe(false);
  });

  test('a failed worktree listing answers 409 and sends no push command', async () => {
    fail = (c) => c.includes('worktree list');

    const res = await promote();

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('worktrees');
    expect(commands.some((c) => c.startsWith('push'))).toBe(false);
  });

  test('a failed range count answers 409 and sends no push command', async () => {
    revListCounts[`refs/heads/${TARGET}..refs/heads/${SOURCE}`] = 'error';

    const res = await promote();

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toContain('refusing');
    expect(commands.some((c) => c.startsWith('push'))).toBe(false);
  });

  test('sync-status reports the promote source availability from the local branches', async () => {
    // Only the release branch exists locally: the release row shows, but the
    // block must not offer Promote.
    localBranches = new Set([TARGET]);
    let response = await fetch(`${baseUrl}/projects/${folder}/git/sync-status`);
    expect(response.status).toBe(200);
    let body = (await response.json()) as Record<string, unknown>;
    expect(body.releaseBranch).toBe(TARGET);
    expect(body.releaseBranchAvailable).toBe(true);
    expect(body.sourceBranch).toBe(SOURCE);
    expect(body.sourceBranchAvailable).toBe(false);

    // Both configured branches exist locally: Promote is offered.
    localBranches = new Set([SOURCE, TARGET]);
    response = await fetch(`${baseUrl}/projects/${folder}/git/sync-status`);
    body = (await response.json()) as Record<string, unknown>;
    expect(body.releaseBranchAvailable).toBe(true);
    expect(body.sourceBranchAvailable).toBe(true);
  });
});
