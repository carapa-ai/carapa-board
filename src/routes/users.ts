import { presentAccountIdentity } from '../modules/account/profile.js';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import {
  createUser,
  MainFolderTakenError,
  listUsers,
  upsertProjectMember,
  upsertKbMember,
  removeProjectMember,
  removeKbMember,
  searchUsersByUsername,
  getProjectMembersDetailed,
  getKbMembersDetailed,
  getProjectAccess,
  userIsKbOwner,
  kbHasOwner,
  adminBypassesKb,
  getKbAccessLevel,
  getUserById,
  updateUserPassword,
  updateUserAdminStanding,
  LastAdminError,
  projectRowExists,
  getKnowledgeBase,
  countActiveAdmins,
  deleteUser,
  getUserMainFolder,
  clearAccountDeletionRequest,
  type UserRole,
  type AuthUser,
} from '../db.js';
import {
  applyGroupUpdateInMemory,
  getGroupByFolder,
  getGroupEntryByFolder,
} from '../state-manager.js';
import { adminBypassesProject } from '../lib/project-ownership.js';
import { closeUserSockets, invalidateUserAccess } from '../ws-events.js';
import { projectChanges } from '../lib/project-changes.js';
import { isUniqueViolationError } from '../lib/db-errors.js';
import { buildSessionCookie, signUserJwt } from '../lib/auth-jwt.js';
import { logger } from '../logger.js';
import { notifyUserSystem } from '../modules/tools/push-tools.js';
import { notifyUserOfRejectedDeletion } from '../modules/account/deletion-request.js';
import {
  archivePersonalMain,
  assertMainRelocatable,
  convertPersonalMainToProject,
  MainArchiveRefusedError,
  withMainLock,
  withMainRunsFenced,
} from '../modules/projects/archive-main.js';
import {
  listOwnedProjectTrees,
  listOwnerlessProjectTrees,
  transferOwnerlessProject,
  type OwnedProjectNode,
  type OwnerTransferRefusal,
} from '../modules/projects/db-ownerless.js';
import { deleteProjectByFolder } from './projects.js';
import {
  explicitLevelAtLeast,
  normalizeProjectAccessLevel,
  requireAdmin,
  requireOwnerOrAdmin,
} from './_helpers.js';
import { requireAuth } from './auth-helpers.js';

const router = Router();

// `withMainLock` key shared by every change to the set of active admins.
const ADMIN_SET_LOCK = '@admin-set';

// Admins manage members only of projects and KBs no other user owns.
const requireProjectOwnerOrAdmin = requireOwnerOrAdmin(
  async (req) => {
    // A project with a registered owner (`projects.user_id`) is managed by
    // that owner alone, as is a personal main: an owner-level membership row
    // held by anyone else, admin or not, does not count. Only an ownerless
    // project falls back to its owner members.
    const group = getGroupByFolder(req.params.pid);
    if (group?.user_id || group?.is_main) {
      return group.user_id === req.authUser.id;
    }
    return explicitLevelAtLeast(
      await getProjectAccess(req.authUser.id, req.params.pid),
      'owner',
    );
  },
  {
    denied: 'Owner or admin access required',
    adminBypass: (req) => adminBypassesProject(req.authUser, req.params.pid),
  },
);

const requireKbOwnerOrAdmin = requireOwnerOrAdmin(
  (req) => userIsKbOwner(req.authUser.id, req.params.kb_id),
  {
    denied: 'Owner or admin access required',
    adminBypass: async (req) => !(await kbHasOwner(req.params.kb_id)),
  },
);

// --- Users ---

async function presentUser(user: AuthUser) {
  const identity = await presentAccountIdentity(user);
  return {
    id: identity.id,
    username: identity.username,
    displayName: identity.displayName,
    avatarUrl: identity.avatarUrl,
    role: user.role,
    created_at: user.created_at,
    disabled: user.disabled,
    deletionRequestedAt: user.deletionRequestedAt ?? null,
  };
}

router.get('/users', requireAdmin, async (_req, res) => {
  const users = await listUsers();
  res.json(await Promise.all(users.map(presentUser)));
});

router.post('/users', requireAdmin, async (req, res) => {
  const { username, password, role } = req.body || {};
  const trimmedUsername = typeof username === 'string' ? username.trim() : '';
  const rawPassword = typeof password === 'string' ? password : '';
  if (!trimmedUsername || !rawPassword) {
    return res
      .status(400)
      .json({ error: 'username and password are required' });
  }
  const safeRole: UserRole = role === 'admin' ? 'admin' : 'user';
  try {
    const user = await createUser(trimmedUsername, rawPassword, safeRole);
    return res.status(201).json(await presentUser(user));
  } catch (err: unknown) {
    // A duplicate username is the only expected conflict. Any other failure is
    // logged server-side and reported without the driver message: the data
    // layer's error text carries the SQL and its bind parameters, including
    // the hashed password.
    if (isUniqueViolationError(err)) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    if (
      err instanceof MainFolderTakenError ||
      (err as { name?: string } | null)?.name === 'MainFolderTakenError'
    ) {
      return res.status(409).json({
        error:
          'The personal project folder for this username is already used by another project. Rename that project or choose another username.',
      });
    }
    if ((err as { name?: string } | null)?.name === 'MainArchiveRefusedError') {
      return res.status(409).json({ error: (err as Error).message });
    }
    logger.error({ err }, 'Failed to create user');
    return res.status(500).json({ error: 'Failed to create user' });
  }
});

/** Stored notification summaries are cut at 120 characters (`notifyUserSystem`). */
const NOTIFICATION_SUMMARY_MAX = 120;

/**
 * Log an admin resetting another user's password and tell that user. A failure
 * here never undoes the reset.
 */
async function recordAdminPasswordReset(
  admin: AuthUser,
  targetId: string,
): Promise<void> {
  logger.warn(
    { adminUserId: admin.id, targetUserId: targetId },
    "Admin reset another user's password",
  );
  try {
    const adminName =
      (await getUserById(admin.id))?.displayName?.trim() || admin.username;
    const at = new Date().toISOString();
    // The summary is capped, so the name is shortened (with an ellipsis) only
    // when it does not fit; the content always carries the full name.
    const summaryHead = 'Password reset by ';
    const summaryTail = ` at ${at.slice(0, 16)}Z. Contact the admin if unexpected.`;
    const room =
      NOTIFICATION_SUMMARY_MAX - summaryHead.length - summaryTail.length;
    const shortName =
      adminName.length <= room ? adminName : `${adminName.slice(0, room - 1)}…`;
    const mainFolder = await getUserMainFolder(targetId);
    await notifyUserSystem(targetId, mainFolder ?? '', {
      summary: `${summaryHead}${shortName}${summaryTail}`,
      content: `${adminName} (admin) reset your password at ${at}. If this was unexpected, contact the admin.`,
      source_id: `admin-password-reset:${targetId}:${at}:${randomUUID()}`,
      suppress_push: !mainFolder,
    });
  } catch (err) {
    logger.warn(
      { adminUserId: admin.id, targetUserId: targetId, err: String(err) },
      'Failed to notify user about admin password reset',
    );
  }
}

/**
 * PATCH /api/users/:id  (admin only)
 * Body: { role?: 'admin'|'user', password?: string, disabled?: boolean }
 *
 * Guardrails:
 *  - admin cannot demote, disable, or change their own account here
 *  - cannot demote/disable the last remaining active admin
 */
router.patch('/users/:id', requireAdmin, async (req: any, res) => {
  const target = await getUserById(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const body = req.body || {};
  const wantsRole =
    typeof body.role === 'string' &&
    (body.role === 'admin' || body.role === 'user');
  const wantsPassword =
    typeof body.password === 'string' && body.password.length > 0;
  const wantsDisabled = typeof body.disabled === 'boolean';

  if (!wantsRole && !wantsPassword && !wantsDisabled) {
    return res.status(400).json({ error: 'No updatable fields provided' });
  }

  const isSelf = target.id === req.authUser?.id;

  // Self-guard: admin can only reset their own password here, not demote/disable themselves.
  if (isSelf) {
    if (
      (wantsRole && body.role !== 'admin') ||
      (wantsDisabled && body.disabled === true)
    ) {
      return res
        .status(400)
        .json({ error: 'Cannot demote or disable your own account' });
    }
  }

  // Last-admin guard: a change that would remove the last remaining active
  // admin is rejected; the check and the update run under one lock.
  if (wantsRole || wantsDisabled) {
    try {
      await withMainLock(ADMIN_SET_LOCK, () =>
        updateUserAdminStanding(target.id, {
          role: wantsRole ? (body.role as UserRole) : undefined,
          disabled: wantsDisabled ? body.disabled : undefined,
        }),
      );
    } catch (err) {
      if (err instanceof LastAdminError) {
        return res.status(400).json({
          error: 'Cannot demote or disable the last remaining active admin',
        });
      }
      throw err;
    }
  }
  if (wantsPassword) {
    // The bump ends every session issued before it. The caller changing their
    // own password gets a fresh cookie so they stay signed in.
    const tokenVersion = await updateUserPassword(
      target.id,
      String(body.password),
    );
    if (isSelf) {
      res.setHeader(
        'Set-Cookie',
        buildSessionCookie(
          signUserJwt(target.id, req.authDeviceId, tokenVersion),
          req,
          31536000,
        ),
      );
    } else {
      await recordAdminPasswordReset(req.authUser, target.id);
    }
  }

  invalidateUserAccess(target.id);
  if (wantsDisabled && body.disabled) closeUserSockets(target.id);
  // A board-role or disabled change alters which project writes the account may
  // make (admin bypass), so open clients re-read their permissions.
  if (wantsRole || wantsDisabled) projectChanges.emit('changed');
  const updated = await getUserById(target.id);
  return res.json(updated ? await presentUser(updated) : null);
});

const REJECTION_REASON_MAX = 500;

/**
 * POST /api/users/:id/deletion-request/reject  (admin only)
 * Body (optional): { reason?: string } of at most 500 characters.
 *
 * Clears the user's pending deletion request and tells them, with the reason
 * when given. Approving needs no route: the admin deletes the user.
 */
router.post(
  '/users/:id/deletion-request/reject',
  requireAdmin,
  async (req, res) => {
    const rawReason = req.body?.reason;
    if (rawReason !== undefined && typeof rawReason !== 'string') {
      return res.status(400).json({ error: 'reason must be a string' });
    }
    const reason = rawReason?.trim() || undefined;
    if (reason && reason.length > REJECTION_REASON_MAX) {
      return res.status(400).json({
        error: `reason must be at most ${REJECTION_REASON_MAX} characters`,
      });
    }
    const requestedAt = await clearAccountDeletionRequest(req.params.id);
    if (!requestedAt) {
      return res.status(404).json({ error: 'No deletion request is pending' });
    }
    await notifyUserOfRejectedDeletion(req.params.id, requestedAt, reason);
    return res.json({ ok: true });
  },
);

/** A refusal of the project handover that the admin can act on. */
class HandoverRefusedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The node for `folder` anywhere in the trees. */
function findNode(
  nodes: OwnedProjectNode[],
  match: (node: OwnedProjectNode) => boolean,
): OwnedProjectNode | undefined {
  for (const node of nodes) {
    if (match(node)) return node;
    const found = findNode(node.children, match);
    if (found) return found;
  }
  return undefined;
}

/** Post-order folders of `node`'s subtree: descendants deepest first, then `node`. */
function deletionOrder(node: OwnedProjectNode): string[] {
  return [...node.children.flatMap(deletionOrder), node.folder];
}

/** Mirror committed owner changes into the registry; each update also emits the project change. */
function applyOwnerInMemory(folders: string[], userId: string): void {
  for (const folder of folders) {
    const entry = getGroupEntryByFolder(folder);
    if (entry) applyGroupUpdateInMemory(entry.jid, { user_id: userId });
  }
}

/**
 * Reads the optional `{ newOwnerId, deleteProjects }` body of the user
 * deletion. Resolves to an error message for a malformed body.
 */
function parseDeleteBody(
  body: unknown,
): { newOwnerId?: string; deleteProjects: string[] } | string {
  const raw = (body ?? {}) as Record<string, unknown>;
  const { newOwnerId, deleteProjects } = raw;
  if (newOwnerId !== undefined && typeof newOwnerId !== 'string') {
    return 'newOwnerId must be a string';
  }
  if (
    deleteProjects !== undefined &&
    (!Array.isArray(deleteProjects) ||
      deleteProjects.some((folder) => typeof folder !== 'string'))
  ) {
    return 'deleteProjects must be an array of project folders';
  }
  return {
    newOwnerId: newOwnerId?.trim() || undefined,
    deleteProjects: (deleteProjects as string[] | undefined) ?? [],
  };
}

/** GET /api/users/:id/owned-projects: projects the user registered-owns, as trees (admin only). */
router.get('/users/:id/owned-projects', requireAdmin, async (req, res) => {
  if (!(await getUserById(req.params.id))) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json(await listOwnedProjectTrees(req.params.id));
});

/**
 * DELETE /api/users/:id  (admin only)
 * Body (optional): { newOwnerId?, deleteProjects? }
 *
 * Every project the user registered-owns is handed to `newOwnerId` or, for the
 * root folders in `deleteProjects`, deleted with its owned descendants. The
 * personal main goes last: converted into the new owner's regular project
 * `former-main-<username>`, or archived when it is deleted (or when the user
 * owns nothing else and no owner is given). Only then is the user removed.
 *
 * Guardrails:
 *  - admin cannot delete themselves
 *  - cannot delete the last remaining active admin
 */
router.delete('/users/:id', requireAdmin, async (req: any, res) => {
  const target = await getUserById(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  if (target.id === req.authUser?.id) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }

  const body = parseDeleteBody(req.body);
  if (typeof body === 'string') return res.status(400).json({ error: body });

  // Projects already handed over or deleted when a later step fails. They keep
  // their new state; a retry no longer finds them owned by the user.
  const handled: string[] = [];
  const handledNote = () =>
    handled.length > 0 ? ` Already handled: ${handled.join(', ')}.` : '';

  // Validates the request against the user's projects as they are now, before
  // anything changes. Resolves to the roots to delete and to hand over, and the
  // new owner.
  const planHandover = async () => {
    const roots = await listOwnedProjectTrees(target.id);
    const toDelete = new Set(body.deleteProjects);
    for (const folder of toDelete) {
      if (!roots.some((root) => root.folder === folder)) {
        throw new HandoverRefusedError(
          400,
          `"${folder}" is not a root project owned by this user`,
        );
      }
    }
    const kept = roots.filter((root) => !toDelete.has(root.folder));
    // The main may sit below another owned project (a parent change allows it).
    const main = findNode(roots, (node) => node.isMain);
    // A user who owns only the main, with nothing below it, may be deleted
    // without naming an owner: the main is archived.
    const mainOnly =
      roots.length === 1 && roots[0].isMain && roots[0].children.length === 0;
    if (kept.length === 0 || (!body.newOwnerId && mainOnly)) {
      return { roots, toDelete, main, newOwnerId: undefined };
    }
    if (!body.newOwnerId) {
      throw new HandoverRefusedError(
        400,
        'newOwnerId is required: the user owns projects that are not deleted',
      );
    }
    const newOwner = await getUserById(body.newOwnerId);
    if (!newOwner || newOwner.disabled || newOwner.id === target.id) {
      throw new HandoverRefusedError(
        400,
        'newOwnerId must name another active user',
      );
    }
    return { roots, toDelete, main, newOwnerId: newOwner.id };
  };

  // Hands over or deletes every project of the plan, the main last.
  const handOverProjects = async (
    plan: Awaited<ReturnType<typeof planHandover>>,
  ) => {
    const { roots, toDelete, main, newOwnerId } = plan;
    const transfer = async (folder: string) => {
      const result = await transferOwnerlessProject(
        folder,
        newOwnerId!,
        target.id,
      );
      if (!result.ok) {
        const { status, error } = OWNER_TRANSFER_REFUSALS[result.reason];
        throw new HandoverRefusedError(status, `${folder}: ${error}.`);
      }
      applyOwnerInMemory(result.folders, newOwnerId!);
      handled.push(...result.folders);
    };
    // Deepest first. The main is never deleted here: it is archived last.
    const remove = async (root: OwnedProjectNode) => {
      for (const folder of deletionOrder(root)) {
        if (folder === main?.folder) continue;
        const result = await deleteProjectByFolder(folder);
        if (!result.ok) {
          throw new HandoverRefusedError(
            result.status,
            `${folder}: ${result.error}`,
          );
        }
        handled.push(folder);
      }
    };
    // A project handed over by `transfer` takes its owned descendants along,
    // but never a main row, which is converted below.
    let mainDeleted = false;
    for (const root of roots) {
      const holdsMain = !!findNode([root], (node) => node === main);
      if (toDelete.has(root.folder)) {
        mainDeleted ||= holdsMain;
        await remove(root);
      } else if (root === main) {
        for (const child of root.children) await transfer(child.folder);
      } else {
        await transfer(root.folder);
      }
    }
    if (!main) return;
    let mainFolder = main.folder;
    if (!mainDeleted && newOwnerId) {
      mainFolder =
        (await convertPersonalMainToProject(main.folder, newOwnerId)) ??
        main.folder;
    } else {
      await archivePersonalMain(main.folder);
    }
    handled.push(mainFolder);
  };

  // The personal main is archived (or handed over) last, so the username can be
  // re-created with an empty main. A failure leaves the user in place. The
  // main's sandbox starts stay fenced until the user is gone: Alice's
  // credentials work until then, and a start in between would revive the
  // instance being retired. Concurrent deletes of the same user queue behind
  // one lock and re-read the projects and the user once they hold it.
  const removeUser = async (): Promise<boolean> => {
    if (!(await getUserById(target.id))) return false;
    await deleteUser(target.id);
    return true;
  };
  // Keyed by the user, not the main: the archive clears ownership early, so a
  // second delete that looked the main up meanwhile would find none and remove
  // the user while the first one could still roll back.
  const deleteOwnedProjects = (): Promise<boolean> =>
    withMainLock(`user:${target.id}`, async () => {
      if (!(await getUserById(target.id))) return false;
      const handOver = async () => {
        const plan = await planHandover();
        // Refuse for the main's running tasks before any project changes.
        if (plan.main) await assertMainRelocatable(plan.main.folder);
        await handOverProjects(plan);
        return removeUser();
      };
      const mainFolder = await getUserMainFolder(target.id);
      if (!mainFolder) return handOver();
      return withMainRunsFenced(mainFolder, async () => {
        if ((await getUserMainFolder(target.id)) !== mainFolder) {
          throw new HandoverRefusedError(
            409,
            'The personal project changed meanwhile; try again.',
          );
        }
        return handOver();
      });
    });
  // Admin-affecting changes queue behind one in-process lock, so the check
  // below runs before any project is handed over and sees every earlier
  // change. The database lock in `deleteUser` still covers other processes.
  const deleteUnlessLastAdmin = async (): Promise<boolean> => {
    const current = await getUserById(target.id);
    if (!current) return false;
    if (
      current.role === 'admin' &&
      !current.disabled &&
      (await countActiveAdmins()) <= 1
    ) {
      throw new LastAdminError();
    }
    return deleteOwnedProjects();
  };
  try {
    if (!(await withMainLock(ADMIN_SET_LOCK, deleteUnlessLastAdmin))) {
      return res.status(404).json({ error: 'User not found' });
    }
  } catch (err) {
    if (handled.length > 0 && body.newOwnerId) {
      invalidateUserAccess(body.newOwnerId);
    }
    if (err instanceof LastAdminError) {
      return res
        .status(400)
        .json({ error: 'Cannot delete the last remaining active admin' });
    }
    if (err instanceof HandoverRefusedError) {
      return res
        .status(err.status)
        .json({ error: `${err.message}${handledNote()}`, handled });
    }
    if (
      err instanceof MainArchiveRefusedError &&
      (err.reason === 'tasks_running' || err.reason === 'custom_sandbox')
    ) {
      return res.status(409).json({
        error:
          (err.reason === 'tasks_running'
            ? 'Cannot delete a user while their personal project has running tasks'
            : err.message) + handledNote(),
        handled,
      });
    }
    logger.error({ err, userId: target.id, handled }, 'Failed to delete user');
    return res.status(500).json({
      error: `Failed to delete the user.${handledNote()}`,
      handled,
    });
  }
  if (body.newOwnerId && handled.length > 0) {
    invalidateUserAccess(body.newOwnerId);
  }
  invalidateUserAccess(target.id);
  res.json({ ok: true });
});

// --- Ownerless projects ---

const OWNER_TRANSFER_REFUSALS: Record<
  OwnerTransferRefusal,
  { status: number; error: string }
> = {
  project_not_found: { status: 404, error: 'Project not found' },
  user_not_found: { status: 404, error: 'User not found' },
  has_owner: { status: 409, error: 'Project already has an owner' },
  is_main: { status: 409, error: 'A main project cannot be transferred' },
  user_disabled: { status: 400, error: 'User is disabled' },
};

/** GET /api/admin/projects/ownerless: roots of the ownerless subtrees (admin only). */
router.get('/admin/projects/ownerless', requireAdmin, async (_req, res) => {
  res.json(await listOwnerlessProjectTrees());
});

/**
 * POST /api/admin/projects/:pid/owner  (admin only)
 * Body: { user_id }
 *
 * Gives an ownerless, non-main project and its ownerless descendants a
 * registered owner. A project that has an owner is never reassigned here.
 */
router.post(
  '/admin/projects/:pid/owner',
  requireAdmin,
  async (req: any, res) => {
    const userId =
      typeof req.body?.user_id === 'string' ? req.body.user_id.trim() : '';
    if (!userId) return res.status(400).json({ error: 'user_id is required' });
    const result = await transferOwnerlessProject(req.params.pid, userId);
    if (!result.ok) {
      const { status, error } = OWNER_TRANSFER_REFUSALS[result.reason];
      return res.status(status).json({ error });
    }
    // The registry follows the committed rows.
    applyOwnerInMemory(result.folders, userId);
    invalidateUserAccess(userId);
    projectChanges.emit('changed');
    return res.json({ ok: true, folders: result.folders });
  },
);

/**
 * GET /api/users/search?q=foo&limit=10
 * Returns minimal {id, username} list for the share-dialog autocomplete.
 * Available to any authenticated user.
 */
router.get('/users/search', requireAuth, async (req: any, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const limit = Math.min(
    Math.max(1, parseInt(String(req.query.limit ?? '10'), 10) || 10),
    50,
  );
  const results = await searchUsersByUsername(q, limit);
  const filtered = results.filter((u) => u.id !== req.authUser?.id);
  res.json(filtered);
});

// --- Project members ---

// A member list is account metadata: admins see any project's, everyone else
// only that of a project they own (editors, viewers and chat-only users not).
// Owners are as `getProjectAccess` defines them (the registered owner, anyone
// holding an owner membership, and on a personal main the registered owner
// alone), the rule the UI's `accessLevel === 'owner'` follows. This is
// deliberately wider than member management, which needs the registered owner.
async function mayListProjectMembers(user: any, pid: string) {
  if (user?.role === 'admin') return true;
  return explicitLevelAtLeast(await getProjectAccess(user?.id, pid), 'owner');
}

router.get('/projects/:pid/members', requireAuth, async (req: any, res) => {
  if (!(await mayListProjectMembers(req.authUser, req.params.pid))) {
    return res.status(403).json({ error: 'Owner or admin access required' });
  }
  const members = await getProjectMembersDetailed(req.params.pid);
  res.json(members);
});

router.post(
  '/projects/:pid/members',
  requireProjectOwnerOrAdmin,
  async (req, res) => {
    const { user_id, access_level } = req.body || {};
    if (typeof user_id !== 'string' || !user_id) {
      return res.status(400).json({ error: 'user_id is required' });
    }
    if (!(await getUserById(user_id))) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (!(await projectRowExists(req.params.pid))) {
      return res.status(404).json({ error: 'Project not found' });
    }
    await upsertProjectMember(
      user_id,
      req.params.pid,
      normalizeProjectAccessLevel(access_level),
    );
    invalidateUserAccess(user_id);
    return res.json({ ok: true });
  },
);

router.delete(
  '/projects/:pid/members/:user_id',
  requireProjectOwnerOrAdmin,
  async (req: any, res) => {
    if (
      req.authUser?.role !== 'admin' &&
      req.params.user_id === req.authUser?.id
    ) {
      return res.status(400).json({ error: 'Owners cannot remove themselves' });
    }
    await removeProjectMember(req.params.user_id, req.params.pid);
    invalidateUserAccess(req.params.user_id);
    res.json({ ok: true });
  },
);

// --- KB members ---

router.get(
  '/knowledge-bases/:kb_id/members',
  requireAuth,
  async (req: any, res) => {
    if (
      !(await adminBypassesKb(req.authUser, req.params.kb_id)) &&
      !(await getKbAccessLevel(req.authUser?.id, req.params.kb_id))
    ) {
      return res
        .status(403)
        .json({ error: 'Access denied to this knowledge base' });
    }
    const members = await getKbMembersDetailed(req.params.kb_id);
    res.json(members);
  },
);

router.post(
  '/knowledge-bases/:kb_id/members',
  requireKbOwnerOrAdmin,
  async (req, res) => {
    const { user_id, access_level } = req.body || {};
    if (typeof user_id !== 'string' || !user_id) {
      return res.status(400).json({ error: 'user_id is required' });
    }
    if (!(await getUserById(user_id))) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (!(await getKnowledgeBase(req.params.kb_id))) {
      return res.status(404).json({ error: 'Knowledge base not found' });
    }
    await upsertKbMember(
      user_id,
      req.params.kb_id,
      normalizeProjectAccessLevel(access_level),
    );
    invalidateUserAccess(user_id);
    return res.json({ ok: true });
  },
);

router.delete(
  '/knowledge-bases/:kb_id/members/:user_id',
  requireKbOwnerOrAdmin,
  async (req: any, res) => {
    if (
      req.authUser?.role !== 'admin' &&
      req.params.user_id === req.authUser?.id
    ) {
      return res.status(400).json({ error: 'Owners cannot remove themselves' });
    }
    await removeKbMember(req.params.user_id, req.params.kb_id);
    invalidateUserAccess(req.params.user_id);
    res.json({ ok: true });
  },
);

export default router;
