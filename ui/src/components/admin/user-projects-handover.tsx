import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import {
  fetchUserOwnedProjects,
  type DeleteUserBody,
  type OwnedProject,
} from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectItem } from '@/components/ui/select';

interface OwnerCandidate {
  id: string;
  username: string;
}

function ProjectTree({
  projects,
  deleted,
}: {
  projects: OwnedProject[];
  deleted: boolean;
}) {
  return (
    <ul className="ml-4 border-l border-border/40 pl-3">
      {projects.map((child) => (
        <li
          key={child.folder}
          data-ui="delete-user-project-child"
          data-project-folder={child.folder}
          className={`py-0.5 text-xs ${deleted ? 'line-through text-muted-foreground' : ''}`}
        >
          <span className="font-medium">{child.name}</span>
          <ProjectTree projects={child.children} deleted={deleted} />
        </li>
      ))}
    </ul>
  );
}

/**
 * What happens to the projects of a user being deleted: the admin picks one new
 * owner and ticks Delete per root project (children follow their root). Reports
 * the request body and whether it is complete to `onChange`.
 */
export function UserProjectsHandover({
  userId,
  candidates,
  onChange,
}: {
  userId: string;
  candidates: OwnerCandidate[];
  onChange: (body: DeleteUserBody, valid: boolean) => void;
}) {
  const { t } = useTranslation('users');
  const [newOwnerId, setNewOwnerId] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const {
    data: roots,
    isError,
    error,
  } = useQuery({
    queryKey: queryKeys.admin.userOwnedProjects(userId),
    queryFn: () => fetchUserOwnedProjects(userId),
    // Always the user's current projects, never a copy from an earlier dialog.
    gcTime: 0,
  });

  // A root that was deleted before a later step failed leaves the refreshed
  // list; its tick must not be sent again.
  const deleted = new Set(
    roots?.filter((root) => selected.has(root.folder)).map((r) => r.folder),
  );
  // Mirrors the server: a user who owns only the main, with nothing below it,
  // needs no new owner.
  const mainOnly =
    roots?.length === 1 && roots[0].isMain && roots[0].children.length === 0;
  const kept = roots?.filter((root) => !deleted.has(root.folder)) ?? [];
  const ownerRequired = kept.length > 0 && !mainOnly;
  const valid = !!roots && (!ownerRequired || !!newOwnerId);
  const deletedKey = [...deleted].join('\n');

  useEffect(() => {
    onChange(
      {
        ...(newOwnerId && { newOwnerId }),
        deleteProjects: deletedKey ? deletedKey.split('\n') : [],
      },
      valid,
    );
    // `onChange` only stores the body; re-reporting follows the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newOwnerId, deletedKey, valid]);

  // Nothing to hand over: the dialog is the plain confirmation.
  if (roots && roots.length === 0) return null;

  const toggle = (folder: string, checked: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(folder);
      else next.delete(folder);
      return next;
    });

  return (
    <div data-ui="delete-user-projects" className="grid gap-3 py-1">
      {isError ? (
        <p className="text-xs text-destructive">
          {(error as Error)?.message || t('delete.projects.loadFailed')}
        </p>
      ) : !roots ? (
        <p className="text-xs text-muted-foreground">
          {t('delete.projects.loading')}
        </p>
      ) : (
        <>
          <div>
            <h3 className="text-xs font-bold">{t('delete.projects.title')}</h3>
            <p className="text-[11px] text-muted-foreground">
              {t('delete.projects.description')}
            </p>
          </div>
          <ul className="grid gap-2 max-h-60 overflow-y-auto">
            {roots.map((root) => {
              const checked = deleted.has(root.folder);
              return (
                <li
                  key={root.folder}
                  data-ui="delete-user-project"
                  data-project-folder={root.folder}
                  className="rounded-lg border border-border/50 bg-background/30 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderOpen className="size-4 shrink-0 text-primary" />
                      <span className="text-sm font-bold truncate">
                        {root.name}
                      </span>
                      {root.isMain && (
                        <span className="text-[10px] text-muted-foreground">
                          {t('delete.projects.main')}
                        </span>
                      )}
                    </div>
                    <label className="flex items-center gap-1.5 text-xs shrink-0">
                      <Checkbox
                        data-ui="delete-user-project-delete"
                        aria-label={t('delete.projects.deleteLabel', {
                          name: root.name,
                        })}
                        checked={checked}
                        onCheckedChange={(v) => toggle(root.folder, v === true)}
                      />
                      {t('delete.projects.delete')}
                    </label>
                  </div>
                  <ProjectTree projects={root.children} deleted={checked} />
                </li>
              );
            })}
          </ul>
          <div className="grid gap-1.5">
            <label className="text-xs font-bold text-muted-foreground/90">
              {t('delete.projects.newOwner')}
            </label>
            <Select
              data-ui="delete-user-new-owner"
              aria-label={t('delete.projects.newOwner')}
              className="w-full"
              placeholder={t('delete.projects.newOwnerPlaceholder')}
              value={newOwnerId || null}
              onValueChange={setNewOwnerId}
            >
              {candidates.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.username}
                </SelectItem>
              ))}
            </Select>
            <p className="text-[11px] text-muted-foreground">
              {mainOnly && !newOwnerId && !deleted.has(roots[0].folder)
                ? t('delete.projects.mainArchived')
                : t('delete.projects.mainTransferred')}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
