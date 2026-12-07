/**
 * Restarts a per-user main's sandbox, when idle, after the projects it mounts
 * read-only (`PROJECT_MOUNTS`) changed.
 *
 * Mounts apply only when the container is created, so a project created or
 * deleted, a membership added, removed or changed, a parent change or a privacy
 * mode change leaves the running sandbox with the old list. Project changes
 * (debounced, like `mcp/main-reach-sync`) re-resolve each main's list and
 * compare it with the one its running sandbox was started with. Only a
 * different list requests a restart; the idle-restart manager waits for active
 * runs and restart holds, so a busy sandbox is never stopped.
 *
 * A pending restart lives only in memory, so the same comparison also runs once
 * at startup (`initialPass`): the start record on disk survives a board restart.
 */
import { getSandboxClient, type SandboxExecResult } from '../lib/mcp-client.js';
import { projectChanges } from '../lib/project-changes.js';
import { logger } from '../logger.js';
import type { RegisteredGroup } from '../types.js';
import {
  lifecycleSandboxInstance,
  resolveEffectiveSandbox,
} from './effective-settings.js';
import { isIdleRestartPending, requestIdleRestart } from './idle-restart.js';
import {
  projectMountsDigest,
  startedProjectMountsDigest,
} from './mount-generation.js';
import {
  receivesProjectMounts,
  resolveProjectMounts,
  serializeProjectMounts,
} from './project-mounts.js';
import { isSandboxRunning } from './status.js';

type GroupsSource = () => Record<string, RegisteredGroup>;

/** Collaborators of a pass; the defaults are the production implementations. */
export interface ProjectMountsSyncDeps {
  resolveEffectiveSandbox: typeof resolveEffectiveSandbox;
  lifecycleSandboxInstance: typeof lifecycleSandboxInstance;
  startedProjectMountsDigest: typeof startedProjectMountsDigest;
  isIdleRestartPending: typeof isIdleRestartPending;
  resolveProjectMounts: typeof resolveProjectMounts;
  sandboxStatus: (
    stack: string,
    instance: string,
    service?: string,
  ) => Promise<SandboxExecResult>;
  requestIdleRestart: typeof requestIdleRestart;
}

const defaultDeps: ProjectMountsSyncDeps = {
  resolveEffectiveSandbox,
  lifecycleSandboxInstance,
  startedProjectMountsDigest,
  isIdleRestartPending,
  resolveProjectMounts,
  sandboxStatus: (stack, instance, service) =>
    getSandboxClient().sandboxStatus(stack, instance, service),
  requestIdleRestart,
};

export interface ProjectMountsSyncOptions {
  debounceMs?: number;
  /** Run one pass right away, through the same runner as change passes. */
  initialPass?: boolean;
  deps?: Partial<ProjectMountsSyncDeps>;
}

interface PassSummary {
  checked: number;
  restartsRequested: number;
  /** Start record unknown or external: the started mounts are not known. */
  skippedUnknown: number;
  failed: number;
}

const DEBOUNCE_MS = 1000;

/** Returns true when a restart was requested, undefined when the start record is unknown. */
async function syncMain(
  main: RegisteredGroup,
  deps: ProjectMountsSyncDeps,
): Promise<boolean | undefined> {
  const effective = deps.resolveEffectiveSandbox(main);
  if (effective.inherited || !receivesProjectMounts(main, effective.managed)) {
    return false;
  }
  const instance = deps.lifecycleSandboxInstance(effective);
  // The board has no record of how an externally started sandbox was mounted.
  const started = deps.startedProjectMountsDigest(effective.stack, instance);
  if (started === undefined) return undefined;
  if (deps.isIdleRestartPending(instance)) return false;

  // A failed resolution keeps the sandbox as it is (fail closed).
  const mounts = await deps.resolveProjectMounts(main);
  if (!mounts) return false;
  if (projectMountsDigest(serializeProjectMounts(mounts)) === started) {
    return false;
  }

  // A stopped sandbox picks up the new list when it next starts.
  const status = await deps.sandboxStatus(
    effective.stack,
    instance,
    effective.service,
  );
  if (!isSandboxRunning(status)) return false;

  logger.info(
    { folder: main.folder, instance, projects: mounts.length },
    'Project mounts changed; restarting sandbox when idle',
  );
  await deps.requestIdleRestart({
    stack: effective.stack,
    instance,
    service: effective.service,
    requestedBy: 'system:project-mounts',
    reason: 'Mounted projects changed',
    target: effective,
  });
  return true;
}

async function syncAll(
  getGroups: GroupsSource,
  deps: ProjectMountsSyncDeps,
): Promise<PassSummary> {
  const summary: PassSummary = {
    checked: 0,
    restartsRequested: 0,
    skippedUnknown: 0,
    failed: 0,
  };
  const mains = new Map<string, RegisteredGroup>();
  for (const group of Object.values(getGroups())) {
    if (group.is_main && group.user_id) mains.set(group.folder, group);
  }
  for (const main of mains.values()) {
    summary.checked++;
    try {
      const outcome = await syncMain(main, deps);
      if (outcome === undefined) summary.skippedUnknown++;
      else if (outcome) summary.restartsRequested++;
    } catch (err) {
      summary.failed++;
      logger.error(
        { err, folder: main.folder },
        'Project mounts sync failed for a per-user main',
      );
    }
  }
  return summary;
}

/**
 * Sync after project changes, coalesced like `startMainReachSync`: the first
 * change arms a timer, later ones ride on it. Passes never overlap; a change
 * during a pass owes one more. With `initialPass` one pass starts at once (not
 * awaited, logged when it ends). Returns a function that stops listening.
 */
export function startProjectMountsSync(
  getGroups: GroupsSource,
  options: ProjectMountsSyncOptions = {},
): () => void {
  const { debounceMs = DEBOUNCE_MS, initialPass = false } = options;
  const deps = { ...defaultDeps, ...options.deps };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let dirty = false;

  const run = async (startup: boolean) => {
    running = true;
    try {
      let logStartup = startup;
      do {
        dirty = false;
        const summary = await syncAll(getGroups, deps);
        if (logStartup) {
          logger.info(summary, 'Startup project mounts pass finished');
          logStartup = false;
        }
      } while (dirty);
    } finally {
      running = false;
    }
  };
  const onChange = () => {
    if (running) {
      dirty = true;
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      run(false).catch((err) =>
        logger.error({ err }, 'Project mounts sync pass failed'),
      );
    }, debounceMs);
    timer.unref?.();
  };
  projectChanges.on('changed', onChange);
  if (initialPass) {
    run(true).catch((err) =>
      logger.error({ err }, 'Startup project mounts pass failed'),
    );
  }
  return () => {
    projectChanges.off('changed', onChange);
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
