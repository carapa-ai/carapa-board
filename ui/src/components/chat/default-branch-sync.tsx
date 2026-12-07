import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Download,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query-keys';
import {
  confirmRepositoryRemote,
  fetchDefaultBranch,
  getDefaultBranchSyncStatus,
  pullDefaultBranch,
  pushDefaultBranch,
} from '@/lib/api';
import { PromoteRelease } from './promote-release';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ToolbarActionsRow,
  ToolbarIconButton,
  WorkspaceToolbar,
  WorkspaceToolbarRow,
} from './workspace-toolbar';
import type {
  ConversationDiff,
  GitSyncActionResponse,
  GitSyncRemote,
} from '@/types';

type SyncAction = 'fetch' | 'pull' | 'push';

/** A nested repository of the main checkout, as the inspect hook reports it. */
export interface NestedRepositoryRef {
  /** Hook-reported path (e.g. `plugins/mail`), sent as the `repository` parameter. */
  path: string;
  /** Display name. */
  name: string;
}

function runSyncAction(
  action: SyncAction,
  project_id: string,
  repository?: string,
  branch?: string,
): Promise<GitSyncActionResponse> {
  // Without an explicit branch the call keeps its base shape.
  const args: [string, string?, string?] =
    branch === undefined
      ? [project_id, repository]
      : [project_id, repository, branch];
  if (action === 'fetch') return fetchDefaultBranch(...args);
  if (action === 'pull') return pullDefaultBranch(...args);
  return pushDefaultBranch(...args);
}

/** Sync status of a branch of the project or one nested repository. */
export function useDefaultBranchSyncStatus(
  project_id: string,
  repository: string | undefined,
  refreshKey: number,
  active = true,
  branch?: string,
) {
  return useQuery({
    queryKey: [
      ...queryKeys.defaultBranchSync.all(project_id, repository, branch),
      refreshKey,
    ],
    queryFn: () =>
      branch === undefined
        ? getDefaultBranchSyncStatus(project_id, repository)
        : getDefaultBranchSyncStatus(project_id, repository, branch),
    enabled: active,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
}

/**
 * Ahead/behind of the project's default branch vs. its last-fetched remote
 * state, with Fetch / Pull (ff-only) / Push. Reading the status is local
 * git only; the network is touched solely by the buttons.
 *
 * With `repository` the same row is rendered for a nested repository of the
 * main checkout: the board then uses only the remote URL the user confirmed
 * (stored in the project settings), never the one in the repository's
 * `.git/config`. While no URL is stored, the first click on Fetch/Pull/Push
 * opens a confirmation dialog instead of running git; a stored URL keeps
 * being used even when the reported one changed, until the warning's
 * confirm-new action replaces it.
 *
 * Next to the buttons, a compact remotes indicator lists every remote of the
 * repository (read from its local config): the primary with its ahead/behind
 * counts, each extra remote confirmed with its counts or as needing
 * confirmation. Push goes to the primary and every confirmed extra remote
 * (one line per remote in the toast), Fetch fetches from all of them; Pull
 * and the row's counts stay on the primary. Clicking an unconfirmed remote
 * opens the confirmation dialog for that remote name.
 *
 * With `branch` the same row is rendered for that branch instead of the
 * repository's default one — the Changes tab uses this for the release branch
 * (the `releaseBranch` setting) when the repository has it locally: a second
 * sync row with the same counts, Fetch and Push, plus the Promote action
 * (fast-forward the release branch to the default branch and push both) when
 * the configured source branch exists locally as well.
 */
export function DefaultBranchSync({
  project_id,
  scope,
  repository,
  active = true,
  refreshKey,
  onPulled,
  actions,
  trailing,
  branch,
}: {
  project_id: string;
  scope: ConversationDiff['scope'];
  /** Nested repository of the main checkout; undefined renders the project's own row. */
  repository?: NestedRepositoryRef;
  active?: boolean;
  /** Changes when local commits may have moved the branch. */
  refreshKey: number;
  /** Called after a fast-forward changed the shared checkout. */
  onPulled: () => void;
  /** Right-aligned icon actions on a second row (Commit, Merge, ...). */
  actions?: ReactNode;
  /** Icon action at the end of the status row (the refresh button). */
  trailing?: ReactNode;
  /** Explicit branch of this row (the release-branch row); undefined renders the repository's default row. */
  branch?: string;
}) {
  const { t } = useTranslation('workspace-tabs');
  const queryClient = useQueryClient();
  const statusQuery = useDefaultBranchSyncStatus(
    project_id,
    repository?.path,
    refreshKey,
    active,
    branch,
  );

  const status = statusQuery.data;

  // One toast line per remote after a Push or Fetch; without per-remote
  // results (Pull, or a refusal) the single-line toast of before.
  const showResultToast = (
    action: SyncAction,
    result: GitSyncActionResponse,
  ) => {
    const results = result.results ?? [];
    if (results.length === 0) {
      if (result.ok) {
        if (result.warning) toast.warning(result.warning);
        else
          toast.success(
            `${t(`sync.${action}.done`)} ${status?.branch ?? ''}`.trim(),
          );
      } else {
        toast.error(
          t('sync.failed', {
            action: t(`sync.${action}.label`),
            message: result.error || result.output || t('sync.unknownError'),
          }),
        );
      }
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
    if (result.ok) {
      toast.success(
        `${t(`sync.${action}.done`)} ${status?.branch ?? ''}`.trim(),
        { description },
      );
      if (result.warning) toast.warning(result.warning);
    } else {
      toast.error(
        t('sync.failed', {
          action: t(`sync.${action}.label`),
          message: result.error || t('sync.unknownError'),
        }),
        { description },
      );
    }
  };

  const syncMutation = useMutation({
    mutationFn: (action: SyncAction) =>
      runSyncAction(action, project_id, repository?.path, branch),
    onSuccess: (result, action) => {
      showResultToast(action, result);
      if (action === 'pull' && result.ok) onPulled();
    },
    onError: (err: Error, action) =>
      toast.error(
        t('sync.failed', {
          action: t(`sync.${action}.label`),
          message: err.message,
        }),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.defaultBranchSync.all(project_id),
      }),
  });

  // While a remote URL is not confirmed yet, the first click on
  // Fetch/Pull/Push opens the confirmation dialog instead of running git;
  // clicking an unconfirmed remote in the remotes indicator opens it for that
  // remote name. `action` is null when the dialog was opened to confirm only
  // (nothing runs afterwards).
  const [pendingConfirm, setPendingConfirm] = useState<{
    action: SyncAction | null;
    remote?: string;
    url?: string;
  } | null>(null);
  const confirmMutation = useMutation({
    mutationFn: () =>
      confirmRepositoryRemote(
        project_id,
        repository?.path ?? '.',
        pendingConfirm?.remote ?? status!.remoteName!,
        pendingConfirm?.url ?? status!.reportedUrl!,
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.defaultBranchSync.all(project_id),
      });
      // A newly confirmed remote changes what Promote would push, so its
      // preview must not keep listing it as skipped.
      queryClient.invalidateQueries({
        queryKey: queryKeys.promotePreview.all(project_id),
      });
      const action = pendingConfirm?.action ?? null;
      setPendingConfirm(null);
      if (action) syncMutation.mutate(action);
    },
    onError: (err: Error) =>
      toast.error(
        t('sync.confirmFailed', {
          message: err.message || t('sync.unknownError'),
        }),
      ),
  });

  const noRemote =
    !!repository && !status?.reportedUrl && !status?.confirmedUrl;
  // Only a nested repository without any stored URL opens the confirmation
  // dialog on the first click. A stored URL that differs from the reported
  // one does not: the buttons keep using the stored URL until the
  // changed-remote warning's confirm-new action replaces it.
  const needsInitialConfirmation =
    !!repository &&
    !!status?.needsConfirmation &&
    !status.confirmedUrl &&
    !!status.reportedUrl &&
    !!status.remoteName;
  const remoteChanged =
    !!repository &&
    !!status?.confirmedUrl &&
    !!status.reportedUrl &&
    status.confirmedUrl !== status.reportedUrl;

  const onActionClick = (action: SyncAction) => {
    if (needsInitialConfirmation) {
      setPendingConfirm({
        action,
        remote: status.remoteName,
        url: status.reportedUrl,
      });
      return;
    }
    syncMutation.mutate(action);
  };

  // A failed status read must not look like "in sync": show the git output
  // instead of counts, and keep the last good status out of sight.
  if (statusQuery.isError) {
    return (
      <WorkspaceToolbar>
        <WorkspaceToolbarRow className="flex-nowrap items-start">
          <p
            role="alert"
            className="min-w-0 flex-1 text-xs text-destructive break-words"
            data-ui="default-branch-sync-error"
          >
            {t('sync.statusFailed', {
              error:
                statusQuery.error instanceof Error
                  ? statusQuery.error.message
                  : t('sync.unknownError'),
            })}
          </p>
          {trailing}
        </WorkspaceToolbarRow>
        {actions && <ToolbarActionsRow actions={actions} />}
      </WorkspaceToolbar>
    );
  }
  if (!status || (!status.available && !repository)) {
    return actions || trailing ? (
      <WorkspaceToolbar>
        <ToolbarActionsRow actions={actions} trailing={trailing} />
      </WorkspaceToolbar>
    ) : null;
  }
  // A nested repository always renders its row, also when the status is
  // unavailable: a detached HEAD is reported as branch 'HEAD', for which
  // refs/heads/HEAD does not exist. No remote is reported for a detached
  // HEAD, so the buttons below render disabled with the no-remote tooltip.
  // The project's own row keeps the previous behavior and hides itself.

  const busy = syncMutation.isPending || confirmMutation.isPending;
  const pendingAction = syncMutation.isPending
    ? syncMutation.variables
    : undefined;
  const icon = (action: SyncAction, idle: ReactNode) =>
    pendingAction === action ? (
      <Loader2 className="size-3.5 animate-spin" />
    ) : (
      idle
    );

  // The configured release branch gets its own sync row (same counts, Fetch
  // and Push, Pull with its usual rules) when the repository has it locally.
  // The Promote action additionally needs the configured source (default)
  // branch locally — a repository without both branches shows no Promote.
  // Only the default row renders the release row, so it does not recurse.
  const releaseRow =
    branch === undefined &&
    status.releaseBranch &&
    status.releaseBranchAvailable ? (
      <DefaultBranchSync
        project_id={project_id}
        scope={scope}
        repository={repository}
        active={active}
        refreshKey={refreshKey}
        onPulled={onPulled}
        branch={status.releaseBranch}
        actions={
          status.sourceBranchAvailable === false ? undefined : (
            <PromoteRelease
              project_id={project_id}
              repository={repository}
              source={status.sourceBranch ?? status.branch}
              target={status.releaseBranch}
            />
          )
        }
      />
    ) : null;

  return (
    <>
      <WorkspaceToolbar
        data-ui="default-branch-sync"
        data-branch={status.branch}
        {...(repository ? { 'data-repository': repository.name } : {})}
      >
        <WorkspaceToolbarRow className="flex-nowrap text-xs text-muted-foreground">
          <p className="min-w-0 flex-1 truncate" title={status.branch}>
            {status.branch}{' '}
            <span
              className={status.fetched ? 'font-mono tabular-nums' : undefined}
              data-ui="default-branch-sync-counts"
            >
              {status.fetched
                ? `↑${status.ahead} ↓${status.behind}`
                : t('sync.notFetched')}
            </span>
          </p>
          <ToolbarIconButton
            label={t('sync.fetch.label')}
            tooltip={noRemote ? t('sync.noRemote') : t('sync.fetch.tooltip')}
            disabled={busy || noRemote}
            onClick={() => onActionClick('fetch')}
            data-ui="default-branch-fetch"
          >
            {icon('fetch', <Download className="size-3.5" />)}
          </ToolbarIconButton>
          {scope === 'working-tree' && (
            <ToolbarIconButton
              label={t('sync.pull.label')}
              tooltip={
                noRemote
                  ? t('sync.noRemote')
                  : status.canPull
                    ? undefined
                    : status.pullBlockedReason
              }
              disabled={busy || noRemote || !status.canPull}
              onClick={() => onActionClick('pull')}
              data-ui="default-branch-pull"
            >
              {icon('pull', <ArrowDownToLine className="size-3.5" />)}
            </ToolbarIconButton>
          )}
          <ToolbarIconButton
            label={t('sync.push.label')}
            tooltip={noRemote ? t('sync.noRemote') : t('sync.push.tooltip')}
            disabled={busy || noRemote}
            onClick={() => onActionClick('push')}
            data-ui="default-branch-push"
          >
            {icon('push', <ArrowUpFromLine className="size-3.5" />)}
          </ToolbarIconButton>
          {status.remotes && status.remotes.length > 0 && (
            <span
              className="flex flex-wrap items-center gap-1"
              data-ui="default-branch-sync-remotes"
            >
              {status.remotes.map((remote: GitSyncRemote) => (
                <button
                  key={remote.name}
                  type="button"
                  className={`rounded border px-1 py-px font-mono text-[10px] ${
                    remote.needsConfirmation
                      ? 'border-amber-600/50 text-amber-700 hover:bg-amber-500/10 dark:text-amber-500'
                      : 'border-border text-muted-foreground'
                  }`}
                  data-ui={`sync-remote-${remote.name}`}
                  aria-label={
                    remote.needsConfirmation
                      ? t('sync.remoteNeedsConfirmation', { name: remote.name })
                      : remote.url
                  }
                  disabled={busy || !remote.needsConfirmation}
                  onClick={() =>
                    setPendingConfirm({
                      action: null,
                      remote: remote.name,
                      url: remote.url,
                    })
                  }
                >
                  {remote.name}
                  {remote.fetched
                    ? ` ↑${remote.ahead ?? 0} ↓${remote.behind ?? 0}`
                    : ''}
                  {remote.needsConfirmation && (
                    <AlertTriangle className="ml-0.5 inline size-2.5" />
                  )}
                </button>
              ))}
            </span>
          )}
          {trailing}
        </WorkspaceToolbarRow>
        {remoteChanged && (
          <WorkspaceToolbarRow
            className="flex-nowrap items-center gap-2 text-[11px] text-amber-700 dark:text-amber-500"
            data-ui="default-branch-sync-remote-warning"
          >
            <AlertTriangle className="size-3 shrink-0" />
            <span className="min-w-0 flex-1 break-all font-mono">
              {t('sync.remoteChanged')} {status.confirmedUrl} →{' '}
              {status.reportedUrl}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0"
              data-ui="default-branch-sync-confirm-new"
              disabled={busy}
              onClick={() =>
                setPendingConfirm({
                  action: null,
                  remote: status.remoteName,
                  url: status.reportedUrl,
                })
              }
            >
              {t('sync.confirmNew')}
            </Button>
          </WorkspaceToolbarRow>
        )}
        {actions && <ToolbarActionsRow actions={actions} />}
        {pendingConfirm !== null && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !confirmMutation.isPending) setPendingConfirm(null);
            }}
          >
            <DialogContent
              className="sm:max-w-md"
              data-ui="confirm-remote-dialog"
            >
              <DialogHeader>
                <DialogTitle>
                  {t('sync.confirmRemote.title', {
                    name: repository?.name ?? project_id,
                  })}
                </DialogTitle>
                <DialogDescription>
                  {t('sync.confirmRemote.description', {
                    name: repository?.name ?? project_id,
                  })}
                </DialogDescription>
              </DialogHeader>
              <p
                className="break-all whitespace-pre-wrap font-mono text-xs text-muted-foreground"
                data-ui="confirm-remote-name"
              >
                {pendingConfirm.remote}
              </p>
              <p
                className="break-all whitespace-pre-wrap font-mono text-xs text-foreground"
                data-ui="confirm-remote-url"
              >
                {pendingConfirm.url}
              </p>
              {confirmMutation.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {confirmMutation.error instanceof Error
                    ? confirmMutation.error.message
                    : t('sync.confirmFailed', {
                        message: t('sync.unknownError'),
                      })}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setPendingConfirm(null)}
                  disabled={confirmMutation.isPending}
                >
                  {t('common:cancel')}
                </Button>
                <Button
                  type="button"
                  data-ui="confirm-remote-confirm"
                  onClick={() => confirmMutation.mutate()}
                  disabled={confirmMutation.isPending}
                >
                  {confirmMutation.isPending && (
                    <Loader2 className="size-4 animate-spin" />
                  )}
                  {t('sync.confirmRemote.confirm')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </WorkspaceToolbar>
      {releaseRow}
    </>
  );
}
