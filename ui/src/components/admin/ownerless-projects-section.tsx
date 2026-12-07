import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchOwnerlessProjects,
  transferOwnerlessProject,
  type OwnerlessProject,
} from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectItem } from '@/components/ui/select';

interface TransferCandidate {
  id: string;
  username: string;
  disabled?: boolean;
}

function countDescendants(project: OwnerlessProject): number {
  return project.children.reduce(
    (sum, child) => sum + 1 + countDescendants(child),
    0,
  );
}

function ProjectTree({ project }: { project: OwnerlessProject }) {
  return (
    <ul className="ml-4 border-l border-border/40 pl-3">
      {project.children.map((child) => (
        <li key={child.folder} className="py-0.5 text-xs">
          <span className="font-medium">{child.name}</span>
          <ProjectTree project={child} />
        </li>
      ))}
    </ul>
  );
}

/** Admin list of ownerless project subtrees, each with a Transfer action. */
export function OwnerlessProjectsSection({
  users,
}: {
  users: TransferCandidate[];
}) {
  const { t } = useTranslation('users');
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<OwnerlessProject | null>(null);
  const [userId, setUserId] = useState('');

  const { data: roots } = useQuery({
    queryKey: queryKeys.admin.ownerlessProjects,
    queryFn: fetchOwnerlessProjects,
  });

  const transfer = useMutation({
    mutationFn: ({ folder, user }: { folder: string; user: string }) =>
      transferOwnerlessProject(folder, user),
    onSuccess: () => {
      toast.success(t('ownerless.toast.transferred'));
      setTarget(null);
      queryClient.invalidateQueries({
        queryKey: queryKeys.admin.ownerlessProjects,
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all });
    },
    onError: (err: any) => {
      toast.error(err.message || t('ownerless.toast.transferFailed'));
      // The project may have gained an owner meanwhile; show the current list.
      queryClient.invalidateQueries({
        queryKey: queryKeys.admin.ownerlessProjects,
      });
    },
  });

  if (!roots?.length) return null;

  const candidates = users.filter((u) => !u.disabled);
  const closeDialog = () => setTarget(null);

  return (
    <section
      data-ui="ownerless-projects-section"
      className="p-4 sm:p-6 pb-0 max-w-7xl mx-auto w-full select-none"
    >
      <h2 className="text-sm font-extrabold tracking-tight">
        {t('ownerless.title')}
      </h2>
      <p className="text-xs text-muted-foreground mt-0.5 mb-3">
        {t('ownerless.description')}
      </p>
      <ul className="grid gap-2">
        {roots.map((root) => (
          <li
            key={root.folder}
            data-ui="ownerless-project-row"
            className="rounded-xl border border-border/50 bg-background/30 px-3.5 py-2.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpen className="size-4 shrink-0 text-primary" />
                <span className="text-sm font-bold truncate">{root.name}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={t('ownerless.transferLabel', { name: root.name })}
                onClick={() => {
                  setUserId('');
                  setTarget(root);
                }}
              >
                {t('ownerless.transfer')}
              </Button>
            </div>
            <ProjectTree project={root} />
          </li>
        ))}
      </ul>

      <Dialog open={!!target} onOpenChange={(o) => !o && closeDialog()}>
        <DialogContent
          data-ui="ownerless-project-transfer"
          className="sm:max-w-[420px]"
        >
          <DialogHeader>
            <DialogTitle>
              {t('ownerless.dialog.title', { name: target?.name ?? '' })}
            </DialogTitle>
            <DialogDescription>
              {t('ownerless.dialog.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <label className="text-xs font-bold text-muted-foreground/90">
              {t('ownerless.dialog.userLabel')}
            </label>
            <Select
              aria-label={t('ownerless.dialog.userLabel')}
              className="w-full"
              placeholder={t('ownerless.dialog.userPlaceholder')}
              value={userId || null}
              onValueChange={setUserId}
            >
              {candidates.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.username}
                </SelectItem>
              ))}
            </Select>
            {target && countDescendants(target) > 0 && (
              <p className="text-[11px] text-muted-foreground">
                {t('ownerless.dialog.affected', {
                  count: countDescendants(target),
                })}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={closeDialog}>
              {t('common:cancel')}
            </Button>
            <Button
              disabled={!userId || !target || transfer.isPending}
              onClick={() =>
                target &&
                transfer.mutate({ folder: target.folder, user: userId })
              }
            >
              {transfer.isPending ? (
                <RefreshCw className="size-4 animate-spin mr-1.5" />
              ) : null}
              {t('ownerless.dialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
