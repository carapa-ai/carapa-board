import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query-keys';
import { getPromotePreview, promoteReleaseBranch } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { GitSyncActionResponse } from '@/types';
import type { NestedRepositoryRef } from './default-branch-sync';

/**
 * The Promote action of a repository block: fast-forward the release branch
 * (`target`) to the default branch (`source`) and push both to every
 * confirmed remote. The button opens a dialog with the preview (commit list,
 * remotes to push and to skip, deployment warning); confirming sends the
 * preview's `sourceSha` as `expectedSourceSha`, so a branch that changed
 * since the preview is refused. With a `blockedReason` the button is disabled
 * and carries the reason as its tooltip. After the action the per-remote
 * result lines show as for Push and the sync status reloads.
 */
export function PromoteRelease({
  project_id,
  repository,
  source,
  target,
}: {
  project_id: string;
  /** Nested repository of the main checkout; undefined is the project itself. */
  repository?: NestedRepositoryRef;
  /** Fallback source branch label until the preview answers (the sync row's branch). */
  source: string;
  /** Target branch (the configured release branch). */
  target: string;
}) {
  const { t } = useTranslation('workspace-tabs');
  const queryClient = useQueryClient();
  const repositoryPath = repository?.path;
  const previewQuery = useQuery({
    queryKey: [
      ...queryKeys.promotePreview.all(project_id, repositoryPath),
      source,
      target,
    ],
    queryFn: () => getPromotePreview(project_id, repositoryPath),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
  const preview = previewQuery.data;
  // The preview is authoritative for the branch names: the promote source is
  // the configured default branch, which a nested repository's row does not
  // necessarily show.
  const sourceBranch = preview?.source ?? source;
  const targetBranch = preview?.target ?? target;

  const [open, setOpen] = useState(false);
  const promoteMutation = useMutation({
    mutationFn: () =>
      promoteReleaseBranch(
        project_id,
        preview?.sourceSha ?? '',
        repositoryPath,
      ),
    onSuccess: (result) => {
      showResultToast(result);
      if (result.ok) setOpen(false);
      // Reload the sync status (every branch and repository of the project)
      // and the preview.
      queryClient.invalidateQueries({
        queryKey: queryKeys.defaultBranchSync.all(project_id),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.promotePreview.all(project_id),
      });
    },
    onError: (err: Error) =>
      toast.error(
        t('sync.failed', {
          action: t('sync.promote.label'),
          message: err.message || t('sync.unknownError'),
        }),
      ),
  });

  // One toast line per remote, exactly as after a Push.
  const showResultToast = (result: GitSyncActionResponse) => {
    const results = result.results ?? [];
    if (results.length === 0) {
      if (result.ok) toast.success(t('sync.promote.done'));
      else
        toast.error(
          t('sync.failed', {
            action: t('sync.promote.label'),
            message: result.error || result.output || t('sync.unknownError'),
          }),
        );
      return;
    }
    const lines = results.map((r) => {
      if (r.skipped) return t('sync.result.skipped', { remote: r.remote });
      return r.ok
        ? t('sync.result.ok', { remote: r.remote })
        : t('sync.result.failed', {
            remote: r.remote,
            message: r.output || result.error || t('sync.unknownError'),
          });
    });
    const description = (
      <div
        className="whitespace-pre-line break-all font-mono text-xs"
        data-ui="sync-result-lines"
      >
        {lines.join('\n')}
      </div>
    );
    if (result.ok) toast.success(t('sync.promote.done'), { description });
    else
      toast.error(
        t('sync.failed', {
          action: t('sync.promote.label'),
          message: result.error || t('sync.unknownError'),
        }),
        { description },
      );
  };

  const blockedReason = preview?.blockedReason;
  const pushed = (preview?.remotes ?? []).filter((r) => !r.skipped);
  const skipped = (preview?.remotes ?? []).filter((r) => r.skipped);
  const moreCount = preview
    ? Math.max(0, preview.total - preview.commits.length)
    : 0;
  const busy = promoteMutation.isPending || previewQuery.isFetching;

  return (
    <>
      <Tooltip content={blockedReason ?? null} redundant={false}>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-ui="promote"
          {...(repository ? { 'data-repository': repository.name } : {})}
          disabled={busy || !!blockedReason || !preview?.sourceSha}
          onClick={() => {
            setOpen(true);
            // Refresh on open: a remote confirmed since mount must not show
            // as skipped while execution would push to it.
            void previewQuery.refetch();
          }}
        >
          {promoteMutation.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <GitBranch className="size-3.5" />
          )}
          {t('sync.promote.button', {
            source: sourceBranch,
            target: targetBranch,
          })}
        </Button>
      </Tooltip>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !promoteMutation.isPending) setOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-lg" data-ui="promote-dialog">
          <DialogHeader>
            <DialogTitle>
              {t('sync.promote.title', {
                source: sourceBranch,
                target: targetBranch,
              })}
            </DialogTitle>
            <DialogDescription>
              {t('sync.promote.description', {
                source: sourceBranch,
                target: targetBranch,
              })}
            </DialogDescription>
          </DialogHeader>
          {previewQuery.isError && (
            <p role="alert" className="text-sm text-destructive">
              {previewQuery.error instanceof Error
                ? previewQuery.error.message
                : t('sync.unknownError')}
            </p>
          )}
          {preview && (
            <div className="space-y-3">
              <div data-ui="promote-commits">
                <p className="text-xs font-medium">
                  {t('sync.promote.commits', {
                    source: sourceBranch,
                    target: targetBranch,
                    count: preview.total,
                  })}
                </p>
                {preview.commits.length > 0 ? (
                  <ul className="max-h-48 overflow-y-auto rounded border border-border bg-muted/30 px-2 py-1 font-mono text-[11px]">
                    {preview.commits.map((commit) => (
                      <li key={commit.sha} className="truncate">
                        <span className="text-muted-foreground">
                          {commit.sha.slice(0, 8)}
                        </span>{' '}
                        {commit.subject}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    {t('sync.promote.noCommits')}
                  </p>
                )}
                {moreCount > 0 && (
                  <p
                    className="mt-1 text-[11px] text-muted-foreground"
                    data-ui="promote-more"
                  >
                    {t('sync.promote.more', { count: moreCount })}
                  </p>
                )}
              </div>
              <div data-ui="promote-remotes" className="space-y-1">
                <p className="text-xs font-medium">
                  {t('sync.promote.remotesPush')}
                </p>
                <ul className="font-mono text-[11px] text-muted-foreground">
                  {pushed.map((remote) => (
                    <li key={remote.name} className="truncate">
                      {remote.name} {remote.url}
                    </li>
                  ))}
                </ul>
                {skipped.length > 0 && (
                  <>
                    <p className="text-xs font-medium">
                      {t('sync.promote.remotesSkipped')}
                    </p>
                    <ul className="font-mono text-[11px] text-muted-foreground">
                      {skipped.map((remote) => (
                        <li key={remote.name} className="truncate">
                          {remote.name} {remote.url}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              <p
                className="rounded border border-amber-600/40 bg-amber-500/10 px-2.5 py-2 text-xs dark:border-amber-500/40"
                data-ui="promote-deploy-warning"
              >
                {t('sync.promote.deployWarning', { target: targetBranch })}
              </p>
            </div>
          )}
          {promoteMutation.isError && (
            <p role="alert" className="text-sm text-destructive">
              {promoteMutation.error instanceof Error
                ? promoteMutation.error.message
                : t('sync.unknownError')}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={promoteMutation.isPending}
            >
              {t('common:cancel')}
            </Button>
            <Button
              type="button"
              data-ui="promote-confirm"
              onClick={() => promoteMutation.mutate()}
              disabled={promoteMutation.isPending || !preview?.sourceSha}
            >
              {promoteMutation.isPending && (
                <Loader2 className="size-4 animate-spin" />
              )}
              {t('sync.promote.confirm', {
                source: sourceBranch,
                target: targetBranch,
              })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
