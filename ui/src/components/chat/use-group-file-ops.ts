import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  deleteArtifact,
  deleteGroupPath,
  listGroupFiles,
  moveGroupPath,
  renameGroupPath,
} from '@/lib/api';
import { invalidateGroupExplorerQueries } from '@/lib/artifact-cache';
import { confirmAction } from '@/components/confirm-dialog';
import { canLeavePreviewTab, useStore } from '@/store';

/** One item of a batch: its group-relative path and display name. */
export interface BulkItem {
  path: string;
  name: string;
  isFolder: boolean;
}

/** Group-folder file operations with their side effects on tabs and caches. */
export interface GroupFileOps {
  /** Resolves the new group-relative path, or null when it failed or was cancelled. */
  rename: (path: string, newName: string) => Promise<string | null>;
  /**
   * Moves `path` into the group-relative folder `destination` ('' = group
   * root). Resolves the new group-relative path, or null when it failed or was
   * cancelled.
   */
  move: (path: string, destination: string) => Promise<string | null>;
  /** Asks for confirmation first; resolves true when deleted. */
  remove: (path: string, name: string, isFolder: boolean) => Promise<boolean>;
  /**
   * Moves the items one after another into `destination`, continuing past
   * failures. Resolves the paths that were moved; one toast reports failures.
   * An item whose unsaved editor tab the user keeps is skipped silently.
   */
  moveMany: (items: BulkItem[], destination: string) => Promise<string[]>;
  /** One confirmation for the whole batch; resolves true when confirmed. */
  confirmRemoveMany: (items: BulkItem[]) => Promise<boolean>;
  /** Deletes the items without further confirmation; reports like `moveMany`. */
  removeMany: (items: BulkItem[]) => Promise<string[]>;
}

type Outcome =
  | { status: 'done'; path: string }
  | { status: 'skipped' }
  | { status: 'failed'; message: string };

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

const isUnder = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`);

export const plural = (n: number, noun: string) =>
  `${n} ${noun}${n === 1 ? '' : 's'}`;

/** How many failed items the batch toast names before "and N more". */
const NAMED_FAILURES = 3;

export function useGroupFileOps(project_id: string): GroupFileOps {
  const queryClient = useQueryClient();
  return useMemo(() => {
    const affectedTabs = (path: string) =>
      (useStore.getState().previewTabsByProject[project_id]?.tabs ?? []).filter(
        (tab) => tab.source === 'group' && tab.path && isUnder(tab.path, path),
      );
    /** Asks every affected editor tab with unsaved changes; false aborts. */
    const tabsMayChange = async (path: string) => {
      for (const tab of affectedTabs(path))
        if (!(await canLeavePreviewTab(project_id, tab.id))) return false;
      return true;
    };
    const refresh = () =>
      invalidateGroupExplorerQueries(queryClient, project_id);
    // The per-item steps below leave the toast and the cache refresh to their
    // callers, so a batch reports and refreshes once.
    const moveOne = async (
      path: string,
      destination: string,
    ): Promise<Outcome> => {
      if (!(await tabsMayChange(path))) return { status: 'skipped' };
      try {
        const { path: to } = await moveGroupPath(project_id, path, destination);
        useStore.getState().relocateGroupPreviewTabs(project_id, path, to);
        return { status: 'done', path: to };
      } catch (error) {
        return {
          status: 'failed',
          message: errorMessage(error, 'Could not move'),
        };
      }
    };
    const deleteOne = async (
      path: string,
      isFolder: boolean,
    ): Promise<Outcome> => {
      if (!(await tabsMayChange(path))) return { status: 'skipped' };
      try {
        // Artifact files go through the artifact route, which also removes
        // their sidecar.
        if (!isFolder && path.startsWith('artifacts/'))
          await deleteArtifact(project_id, path.slice('artifacts/'.length));
        else await deleteGroupPath(project_id, path);
      } catch (error) {
        return {
          status: 'failed',
          message: errorMessage(error, 'Could not delete'),
        };
      }
      for (const tab of affectedTabs(path))
        useStore.getState().closePreviewTab(project_id, tab.id, true);
      return { status: 'done', path };
    };
    const runBatch = async (
      items: BulkItem[],
      verb: string,
      one: (item: BulkItem) => Promise<Outcome>,
    ) => {
      const done: string[] = [];
      const failed: { name: string; message: string }[] = [];
      for (const item of items) {
        const outcome = await one(item);
        if (outcome.status === 'done') done.push(item.path);
        else if (outcome.status === 'failed')
          failed.push({ name: item.name, message: outcome.message });
      }
      await refresh();
      if (failed.length) {
        const named = failed
          .slice(0, NAMED_FAILURES)
          .map(({ name, message }) => `${name}: ${message}`);
        const more = failed.length - named.length;
        // The total counts attempted items; ones the user skipped at the
        // unsaved-changes prompt are neither done nor failed.
        toast.error(
          `${verb} ${done.length} of ${plural(done.length + failed.length, 'item')}. ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`,
        );
      }
      return done;
    };
    return {
      rename: async (path, newName) => {
        if (!(await tabsMayChange(path))) return null;
        try {
          const { path: to } = await renameGroupPath(project_id, path, newName);
          useStore.getState().relocateGroupPreviewTabs(project_id, path, to);
          await refresh();
          return to;
        } catch (error) {
          toast.error(errorMessage(error, 'Could not rename'));
          return null;
        }
      },
      move: async (path, destination) => {
        const outcome = await moveOne(path, destination);
        if (outcome.status === 'failed') toast.error(outcome.message);
        if (outcome.status !== 'done') return null;
        await refresh();
        return outcome.path;
      },
      remove: async (path, name, isFolder) => {
        let detail = 'This cannot be undone.';
        if (isFolder) {
          try {
            const page = await listGroupFiles(project_id, {
              path,
              limit: 100,
            });
            const count = `${page.entries.length}${page.nextCursor ? '+' : ''}`;
            detail = `It holds ${count} direct ${count === '1' ? 'entry' : 'entries'}.\n${detail}`;
          } catch {
            // The count is informational; the server reports real failures.
          }
        }
        const confirmed = await confirmAction(detail, {
          title: `Delete ${name}?`,
          confirmLabel: 'Delete',
          destructive: true,
        });
        if (!confirmed) return false;
        const outcome = await deleteOne(path, isFolder);
        if (outcome.status === 'skipped') return false;
        if (outcome.status === 'failed') toast.error(outcome.message);
        await refresh();
        return outcome.status === 'done';
      },
      moveMany: (items, destination) =>
        runBatch(items, 'Moved', (item) => moveOne(item.path, destination)),
      confirmRemoveMany: (items) => {
        const folders = items.filter((item) => item.isFolder).length;
        return confirmAction(
          `${plural(items.length - folders, 'file')} and ${plural(folders, 'folder')} will be deleted. Folders are deleted with everything inside. This cannot be undone.`,
          {
            title: `Delete ${plural(items.length, 'item')}?`,
            confirmLabel: 'Delete',
            destructive: true,
          },
        );
      },
      removeMany: (items) =>
        runBatch(items, 'Deleted', (item) =>
          deleteOne(item.path, item.isFolder),
        ),
    };
  }, [project_id, queryClient]);
}
