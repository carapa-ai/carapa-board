import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from '../lib/hash.js';
import { DATA_DIR } from '../config.js';
import {
  GroupFsError,
  type PinnedDir,
  openDirAtSync,
  openTrustedDirSync,
  removeAtSync,
  splitRelPath,
  writeFileAtSync,
} from '../lib/group-fs.js';
import { readIpcTextSync } from '../lib/ipc-fs.js';
import type { SandboxClient } from '../lib/mcp-client.js';
import type { resolveEffectiveSandbox } from './effective-settings.js';

/** Box persists host worktree paths; browser and agent execution need sandbox paths. */
export function resolveBrowserWorkDir(
  sandbox: { workspaceRoot: string },
  checkout: { worktree_path?: string | null; work_dir?: string },
): string {
  if (!checkout.worktree_path)
    return path.posix.resolve(sandbox.workspaceRoot, checkout.work_dir || '.');
  return path.posix.join(
    sandbox.workspaceRoot,
    relativeWorktreePath(checkout.worktree_path),
  );
}

/** `.worktrees/<branch>`, relative to whichever workspace holds the worktree. */
function relativeWorktreePath(worktree: string): string {
  // Keep the full branch suffix (branches can contain slashes), including for
  // older records already stored as container or repository-relative paths.
  const relative = path.posix.normalize(
    worktree.slice(worktree.lastIndexOf('/.worktrees/') + 1),
  );
  if (!relative.startsWith('.worktrees/') || relative === '.worktrees/')
    throw new Error('Invalid conversation worktree path');
  return relative;
}

const SERVICE_WORK_DIR_TTL_MS = 5 * 60_000;
const SERVICE_WORK_DIR_FAILURE_TTL_MS = 10_000;
const serviceWorkDirs = new Map<
  string,
  { cwd: Promise<string>; expires: number }
>();

/**
 * The service's actual cwd, which Board's settings do not record. Lookups are
 * shared while in flight and cached briefly (failures even more briefly), so a
 * changed service working dir is picked up and an unreachable sandbox is not
 * probed once per conversation.
 */
function resolveServiceWorkDir(
  sandbox: ReturnType<typeof resolveEffectiveSandbox>,
  client: Pick<SandboxClient, 'sandboxExec'>,
): Promise<string> {
  const key = [sandbox.stack, sandbox.instance, sandbox.service].join('\0');
  const cached = serviceWorkDirs.get(key);
  if (cached && cached.expires > Date.now()) return cached.cwd;
  const entry = {
    expires: Date.now() + SERVICE_WORK_DIR_TTL_MS,
    cwd: (async () => {
      const result = await client.sandboxExec(
        sandbox.stack,
        sandbox.service,
        'fs-tool.sh cwd',
        { instance: sandbox.instance, timeout: 15 },
      );
      const cwd = result.stdout.trim();
      if (result.isError || !path.posix.isAbsolute(cwd) || cwd.includes('\n'))
        throw new Error(
          `Could not resolve the sandbox service working directory: ${result.stdout.slice(0, 200)}`,
        );
      return cwd;
    })(),
  };
  entry.cwd.catch(() => {
    entry.expires = Date.now() + SERVICE_WORK_DIR_FAILURE_TTL_MS;
  });
  serviceWorkDirs.set(key, entry);
  return entry.cwd;
}

/**
 * Browser identity for a conversation checkout. The box shims accept a service
 * cwd only without a worktree and otherwise need an absolute existing directory,
 * so a worktree in a project without a Workspace Path is pinned to the path
 * beneath the service's real cwd (the /workspace/<folder> fallback may not exist).
 */
export async function resolveConversationBrowserTarget(
  sandbox: ReturnType<typeof resolveEffectiveSandbox>,
  checkout: { worktree_path?: string | null },
  client: Pick<SandboxClient, 'sandboxExec'>,
): Promise<{ workDir: string; useServiceWorkDir: boolean }> {
  const service = useServiceWorkDir(sandbox);
  if (service && checkout.worktree_path)
    return {
      workDir: path.posix.join(
        await resolveServiceWorkDir(sandbox, client),
        relativeWorktreePath(checkout.worktree_path),
      ),
      useServiceWorkDir: false,
    };
  return {
    workDir: resolveBrowserWorkDir(sandbox, checkout),
    useServiceWorkDir: service,
  };
}

export function useServiceWorkDir(
  sandbox: ReturnType<typeof resolveEffectiveSandbox>,
): boolean {
  // The conventional /workspace/<project> root need not exist in custom stacks.
  return (
    !sandbox.inherited &&
    sandbox.owner.settings?.sandboxOwnership !== 'shared' &&
    !sandbox.group.settings?.workspacePath?.trim()
  );
}

export interface PersistentBrowser {
  id: string;
  projectId: string;
  conversationId: string | null;
  stack: string;
  service: string;
  instance: string;
  workDir: string;
  /** Browsers without a pinned workspace can use the stack service's actual cwd. */
  useServiceWorkDir?: boolean;
  worktree: string | null;
  createdAt: string;
  requestedUrl?: string;
  env: Record<string, string>;
}

export function browserSessionFile(
  target: Pick<PersistentBrowser, 'stack' | 'instance' | 'id'>,
  dataDir = DATA_DIR,
): string {
  if (
    ![target.stack, target.instance, target.id].every((value) =>
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(value),
    )
  )
    throw new Error('Invalid browser session identity');
  return path.join(
    dataDir,
    'ipc',
    `${target.stack}-${target.instance}`,
    'browser-sessions',
    `${target.id}.json`,
  );
}

/** A descriptor owns discovery independently of transient agent args.json files.
 * Only browser configuration is persisted here; agent credentials stay in runs.
 */
export function ensurePersistentBrowser(
  target: Omit<PersistentBrowser, 'id' | 'createdAt' | 'env' | 'requestedUrl'>,
  dataDir = DATA_DIR,
): PersistentBrowser {
  if (!path.posix.isAbsolute(target.workDir))
    throw new Error('Browser workspace must be absolute');
  const id =
    'browser-' +
    sha256Hex(
      JSON.stringify([
        target.projectId,
        target.conversationId,
        target.stack,
        target.service,
        target.instance,
        target.workDir,
      ]),
    ).slice(0, 40);
  const root = `/tmp/pwcli-${id}`;
  const value: PersistentBrowser = {
    ...target,
    id,
    createdAt: new Date().toISOString(),
    env: {
      CARAPA_BROWSER_SESSION_ID: id,
      CARAPA_BROWSER_WORK_DIR: target.useServiceWorkDir ? '' : target.workDir,
      PLAYWRIGHT_DAEMON_SESSION_DIR: root,
      PLAYWRIGHT_DAEMON_SOCKETS_DIR: `${root}/sockets`,
      PLAYWRIGHT_CLI_SESSION: id,
    },
  };
  const file = browserSessionFile(value, dataDir);
  const name = path.basename(file);
  // The agent can write this folder: every segment below `<dataDir>/ipc` is
  // opened O_NOFOLLOW and the leaf is only touched through the pinned folder.
  const dir = openBrowserDir(dataDir, path.dirname(file), true);
  if (!dir) throw new Error('Refusing unsafe browser session descriptor');
  try {
    try {
      const fd = fs.openSync(
        dir.entry(name),
        fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          fs.constants.O_NOFOLLOW,
        0o600,
      );
      try {
        fs.writeFileSync(fd, JSON.stringify(value));
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const existing = parseDescriptor(readIpcTextSync(dir, name, MAX_BYTES));
    if (existing?.id !== id)
      throw new Error('Refusing unsafe browser session descriptor');
    if (
      !!existing.useServiceWorkDir !== !!target.useServiceWorkDir ||
      existing.env?.CARAPA_BROWSER_WORK_DIR !==
        value.env.CARAPA_BROWSER_WORK_DIR
    ) {
      // Repair older descriptors without changing session identity, cookies or tabs.
      existing.useServiceWorkDir = target.useServiceWorkDir;
      existing.env = {
        ...existing.env,
        CARAPA_BROWSER_WORK_DIR: value.env.CARAPA_BROWSER_WORK_DIR,
      };
      writeFileAtSync(dir, name, JSON.stringify(existing), { mode: 0o600 });
    }
    return existing;
  } finally {
    dir.closeSync();
  }
}

const MAX_BYTES = 16 * 1024;

function parseDescriptor(text: string | null): PersistentBrowser | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object'
      ? (value as PersistentBrowser)
      : null;
  } catch {
    return null;
  }
}

/**
 * Pin `dir` (below `<dataDir>/ipc`) without following links. Null when it is
 * missing (and not created) or refused (a link or non-directory on the way).
 */
export function openBrowserDir(
  dataDir: string,
  dir: string,
  create = false,
): PinnedDir | null {
  const ipc = path.join(dataDir, 'ipc');
  try {
    if (create) fs.mkdirSync(ipc, { recursive: true });
    const anchor = openTrustedDirSync(ipc);
    if (!anchor) return null;
    try {
      const rel = splitRelPath(
        path.relative(ipc, dir).split(path.sep).join('/'),
      );
      return openDirAtSync(anchor, rel.join('/'), { create });
    } finally {
      anchor.closeSync();
    }
  } catch (error) {
    if (error instanceof GroupFsError) return null;
    throw error;
  }
}

/** Pinned `browser-sessions` folder of `browser`; null when missing or refused. */
function openSessionDir(
  browser: Pick<PersistentBrowser, 'stack' | 'instance' | 'id'>,
  dataDir: string,
): PinnedDir | null {
  return openBrowserDir(
    dataDir,
    path.dirname(browserSessionFile(browser, dataDir)),
  );
}

const activityName = (browser: Pick<PersistentBrowser, 'id'>) =>
  `${browser.id}.activity.json`;

/** Rewrite the descriptor atomically (0600) through the pinned folder. */
export function writeBrowserDescriptor(
  value: PersistentBrowser,
  dataDir = DATA_DIR,
): void {
  const dir = openSessionDir(value, dataDir);
  if (!dir) throw new Error('Refusing unsafe browser session descriptor');
  try {
    writeFileAtSync(dir, `${value.id}.json`, JSON.stringify(value), {
      mode: 0o600,
    });
  } finally {
    dir.closeSync();
  }
}

/** Idle-tracking state; null when missing, refused (link, FIFO) or invalid. */
export function readBrowserActivity(
  browser: Pick<PersistentBrowser, 'stack' | 'instance' | 'id'>,
  dataDir = DATA_DIR,
): unknown {
  let dir: PinnedDir | null = null;
  try {
    dir = openSessionDir(browser, dataDir);
    if (!dir) return null;
    const text = readIpcTextSync(dir, activityName(browser), 4096);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  } finally {
    dir?.closeSync();
  }
}

/** Replace the activity file atomically (0600); a planted link is replaced, never followed. */
export function writeBrowserActivity(
  browser: Pick<PersistentBrowser, 'stack' | 'instance' | 'id'>,
  state: unknown,
  dataDir = DATA_DIR,
): void {
  const dir = openSessionDir(browser, dataDir);
  if (!dir) throw new Error('Refusing unsafe browser session folder');
  try {
    writeFileAtSync(dir, activityName(browser), JSON.stringify(state), {
      mode: 0o600,
    });
  } finally {
    dir.closeSync();
  }
}

/** Remove descriptor and activity file; a refused folder keeps both. */
export function removeBrowserFiles(
  browser: Pick<PersistentBrowser, 'stack' | 'instance' | 'id'>,
  dataDir = DATA_DIR,
): void {
  const dir = openSessionDir(browser, dataDir);
  if (!dir) return;
  try {
    removeAtSync(dir, `${browser.id}.json`);
    removeAtSync(dir, activityName(browser));
  } finally {
    dir.closeSync();
  }
}

export function readPersistentBrowsers(
  stack: string,
  instance: string,
  dataDir = DATA_DIR,
): PersistentBrowser[] {
  const dir = path.dirname(
    browserSessionFile({ stack, instance, id: 'valid' }, dataDir),
  );
  return readBrowserDirectory(dir, dataDir);
}

/** Include existing descriptors after a Board restart, not just sessions used this boot. */
export function readAllPersistentBrowsers(
  dataDir = DATA_DIR,
): PersistentBrowser[] {
  const ipc = path.join(dataDir, 'ipc');
  try {
    return fs
      .readdirSync(ipc, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readBrowserDirectory(
          path.join(ipc, entry.name, 'browser-sessions'),
          dataDir,
        ),
      );
  } catch {
    return [];
  }
}

function readBrowserDirectory(
  dir: string,
  dataDir: string,
): PersistentBrowser[] {
  let pinned: PinnedDir | null = null;
  try {
    pinned = openBrowserDir(dataDir, dir);
    if (!pinned) return [];
    const directory = pinned;
    return fs
      .readdirSync(directory.self())
      .filter((name) => /^browser-[a-f0-9]{40}\.json$/.test(name))
      .flatMap((name) => {
        try {
          const value = parseDescriptor(
            readIpcTextSync(directory, name, MAX_BYTES),
          );
          return value &&
            browserSessionFile(value, dataDir) === path.join(dir, name) &&
            `${value.id}.json` === name
            ? [value]
            : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  } finally {
    pinned?.closeSync();
  }
}
