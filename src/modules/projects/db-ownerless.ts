/**
 * Ownerless projects: ordinary (non-main) projects with no registered owner
 * (`projects.user_id` is null), and the admin action that gives one an owner.
 * The same action hands the projects of a user who is being deleted to a new
 * owner (`fromOwnerId`).
 *
 * A subtree follows its root: ownership passes to the root and to every
 * descendant reachable through projects of the same current owner. A
 * descendant with a different owner is left alone, and so is everything below it.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { drizzleDbRef } from '../../db/drizzle-client.js';
import { projects, users } from '../../db/schema.js';

export interface OwnerlessProjectNode {
  folder: string;
  name: string;
  parentId: string | null;
  children: OwnerlessProjectNode[];
}

type Row = {
  id: string;
  name: string;
  parentId: string | null;
  isMain: number;
};

const ownerIs = (ownerId: string | null) =>
  ownerId === null ? isNull(projects.user_id) : eq(projects.user_id, ownerId);

/** Rows of every project owned by `ownerId` (null: ownerless non-main ones), by `executor` (database or transaction). */
async function selectOwnedBy(
  executor: { select: typeof drizzleDbRef.current.select },
  ownerId: string | null,
): Promise<Row[]> {
  return executor
    .select({
      id: projects.id,
      name: projects.name,
      parentId: projects.parentId,
      isMain: projects.is_main,
    })
    .from(projects)
    .where(
      ownerId === null
        ? and(ownerIs(null), eq(projects.is_main, 0))
        : ownerIs(ownerId),
    );
}

function childrenByParent(rows: Row[]): Map<string, Row[]> {
  const byParent = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const siblings = byParent.get(row.parentId) ?? [];
    siblings.push(row);
    byParent.set(row.parentId, siblings);
  }
  return byParent;
}

/** `rootId` and every ownerless project below it, linked through ownerless parents. */
function collectSubtree(
  rootId: string,
  byParent: Map<string, Row[]>,
): string[] {
  const seen = new Set<string>([rootId]);
  const queue = [rootId];
  for (let i = 0; i < queue.length; i++) {
    for (const child of byParent.get(queue[i]) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      queue.push(child.id);
    }
  }
  return queue;
}

/**
 * The roots of the ownerless subtrees: ownerless non-main projects whose parent
 * is not ownerless too, each with its ownerless descendants as `children`.
 */
export async function listOwnerlessProjectTrees(): Promise<
  OwnerlessProjectNode[]
> {
  const rows = await selectOwnedBy(drizzleDbRef.current, null);
  const ids = new Set(rows.map((r) => r.id));
  const byParent = childrenByParent(rows);
  const toNode = (row: Row, path: Set<string>): OwnerlessProjectNode => ({
    folder: row.id,
    name: row.name,
    parentId: row.parentId,
    children: (byParent.get(row.id) ?? [])
      .filter((child) => !path.has(child.id))
      .map((child) => toNode(child, new Set(path).add(child.id))),
  });
  return rows
    .filter((row) => !row.parentId || !ids.has(row.parentId))
    .map((row) => toNode(row, new Set([row.id])));
}

export interface OwnedProjectNode {
  folder: string;
  name: string;
  isMain: boolean;
  children: OwnedProjectNode[];
}

/**
 * The projects `userId` registered-owns, personal main included, as trees:
 * roots are owned projects whose parent is not owned by the user, with their
 * owned descendants as `children`.
 */
export async function listOwnedProjectTrees(
  userId: string,
): Promise<OwnedProjectNode[]> {
  const rows = await selectOwnedBy(drizzleDbRef.current, userId);
  const ids = new Set(rows.map((r) => r.id));
  const byParent = childrenByParent(rows);
  const toNode = (row: Row, path: Set<string>): OwnedProjectNode => ({
    folder: row.id,
    name: row.name,
    isMain: row.isMain === 1,
    children: (byParent.get(row.id) ?? [])
      .filter((child) => !path.has(child.id))
      .map((child) => toNode(child, new Set(path).add(child.id))),
  });
  return rows
    .filter((row) => !row.parentId || !ids.has(row.parentId))
    .map((row) => toNode(row, new Set([row.id])));
}

export type OwnerTransferRefusal =
  | 'project_not_found'
  | 'user_not_found'
  | 'has_owner'
  | 'is_main'
  | 'user_disabled';

export type OwnerTransferResult =
  | { ok: true; folders: string[] }
  | { ok: false; reason: OwnerTransferRefusal };

/**
 * Make `userId` the registered owner of project `folder` and of its descendants
 * with the same current owner, in one transaction. Without `fromOwnerId` the
 * project must be ownerless; with it, owned by that user. Refuses, changing
 * nothing, for an unknown project or user, a project that is main or has a
 * different owner, and a disabled user. On success `folders` lists every
 * project that changed owner.
 */
export async function transferOwnerlessProject(
  folder: string,
  userId: string,
  fromOwnerId: string | null = null,
): Promise<OwnerTransferResult> {
  return drizzleDbRef.current.transaction(
    async (tx): Promise<OwnerTransferResult> => {
      // Row locks: a second transfer of the same project, or a disable of the
      // chosen user, waits for this one and then sees its outcome.
      const [project] = await tx
        .select({ user_id: projects.user_id, is_main: projects.is_main })
        .from(projects)
        .where(eq(projects.id, folder))
        .for('update')
        .limit(1);
      if (!project) return { ok: false, reason: 'project_not_found' };
      const [user] = await tx
        .select({ disabled: users.disabled })
        .from(users)
        .where(eq(users.id, userId))
        .for('share')
        .limit(1);
      if (!user) return { ok: false, reason: 'user_not_found' };
      if (project.is_main) return { ok: false, reason: 'is_main' };
      if ((project.user_id ?? null) !== fromOwnerId)
        return { ok: false, reason: 'has_owner' };
      if (user.disabled) return { ok: false, reason: 'user_disabled' };

      const subtree = collectSubtree(
        folder,
        childrenByParent(await selectOwnedBy(tx, fromOwnerId)),
      );
      // Still guarded on the owner column: a descendant whose owner changed
      // since it was read stays untouched.
      const changed = await tx
        .update(projects)
        .set({ user_id: userId })
        .where(
          and(
            inArray(projects.id, subtree),
            ownerIs(fromOwnerId),
            eq(projects.is_main, 0),
          ),
        )
        .returning();
      return { ok: true, folders: changed.map((r) => r.id) };
    },
  );
}
