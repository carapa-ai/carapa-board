import { getHostGroupDir } from '../group-dir.js';
import { crossProjectReadAllowed } from '../lib/privacy-policy.js';
import { GroupFsError, openGroupDir } from '../lib/group-fs.js';
import { logger } from '../logger.js';
import { resolveMainReachableFolders } from '../mcp/auth.js';
import { registeredGroups } from '../state-manager.js';
import type { RegisteredGroup } from '../types.js';

/**
 * Group folders a per-user main's sandbox mounts read-only at
 * `/workspace/projects/<name>`, sent to CarapaBox as the `PROJECT_MOUNTS` env
 * key (a JSON array of `{ name, path }`).
 */
export interface ProjectMount {
  name: string;
  path: string;
}

/** Entry limit and name pattern of the CarapaBox contract. */
export const MAX_PROJECT_MOUNTS = 200;
const PROJECT_MOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Dropped names and truncations are reported once per main, not on every start.
const reported = new Set<string>();

function reportOnce(key: string, warn: () => void): void {
  if (reported.has(key)) return;
  reported.add(key);
  warn();
}

/**
 * False when the project's folder is a symlink or not a directory (checked
 * without following links from the groups root); a missing folder is fine,
 * CarapaBox skips it. Any open error skips the entry only.
 */
async function isMountableFolder(
  mainFolder: string,
  folder: string,
): Promise<boolean> {
  try {
    await (await openGroupDir(folder))?.close();
    return true;
  } catch (err) {
    const code = err instanceof GroupFsError ? err.code : 'io';
    reportOnce(`${mainFolder}:${folder}:folder`, () =>
      logger.warn(
        { folder: mainFolder, project: folder, code },
        'Project mount skipped: group folder is a symlink or not a directory',
      ),
    );
    return false;
  }
}

/** A per-user main whose board-managed sandbox runs on the local box. */
export function receivesProjectMounts(
  owner: RegisteredGroup,
  managed: boolean,
): boolean {
  return (
    managed &&
    !!owner.is_main &&
    !!owner.user_id &&
    owner.settings?.isParent !== true &&
    (!owner.settings?.boxId || owner.settings.boxId === 'local')
  );
}

/**
 * Projects a per-user main may read: every folder its user owns or is a member
 * of (viewers included, the mount is read-only) except the main itself, minus
 * those the privacy modes keep apart. Sorted by name so the value is stable.
 * Resolves to undefined when the reach cannot be resolved (fail closed).
 */
export async function resolveProjectMounts(
  main: RegisteredGroup,
): Promise<ProjectMount[] | undefined> {
  if (!main.user_id) return undefined;
  let reachable;
  try {
    reachable = await resolveMainReachableFolders(
      main.user_id,
      registeredGroups,
    );
  } catch (err) {
    logger.warn(
      { folder: main.folder, err: String(err) },
      'Project mounts skipped: could not resolve the main reach',
    );
    return undefined;
  }
  const mounts: ProjectMount[] = [];
  for (const { folder } of reachable) {
    if (folder === main.folder) continue;
    if (!crossProjectReadAllowed(folder, main.folder, 'agent')) continue;
    if (!PROJECT_MOUNT_NAME.test(folder)) {
      reportOnce(`${main.folder}:${folder}`, () =>
        logger.warn(
          { folder: main.folder, project: folder },
          'Project mount skipped: folder name is not a valid mount name',
        ),
      );
      continue;
    }
    if (!(await isMountableFolder(main.folder, folder))) continue;
    mounts.push({ name: folder, path: getHostGroupDir(folder) });
  }
  mounts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (mounts.length > MAX_PROJECT_MOUNTS) {
    reportOnce(`${main.folder}:overflow`, () =>
      logger.warn(
        { folder: main.folder, projects: mounts.length },
        `Project mounts truncated to the first ${MAX_PROJECT_MOUNTS} projects`,
      ),
    );
    mounts.length = MAX_PROJECT_MOUNTS;
  }
  return mounts;
}

/** The `PROJECT_MOUNTS` env value for a list; undefined when it is empty. */
export function serializeProjectMounts(
  mounts: ProjectMount[] | undefined,
): string | undefined {
  return mounts && mounts.length > 0 ? JSON.stringify(mounts) : undefined;
}
