import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  keepPreviousData,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  GitMerge,
  GitPullRequestArrow,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query-keys';
import {
  discardConversationWorktree,
  getConversationDiff,
  mergeConversationWorktree,
  suggestConversationCommitMessage,
  updateConversationWorktreeFromDefault,
} from '@/lib/api';
import { cn } from '@/lib/utils';
import { useStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { Conversation } from '@/types';
import { ChangesView } from './changes-view';
import { DefaultBranchSync } from './default-branch-sync';
import {
  ToolbarActionsRow,
  ToolbarIconButton,
  WorkspaceToolbar,
} from './workspace-toolbar';

/**
 * Repository diff: project main checkout by default, or the active
 * conversation's isolated worktree when it has one.
 * The parent supplies scrolling/overflow.
 */
export function ChangesTab({
  project_id,
  conversation_id,
  active = true,
  onProjectSetup,
}: {
  project_id: string;
  conversation_id: string | null;
  active?: boolean;
  onProjectSetup?: () => void;
}) {
  const { t } = useTranslation('workspace-tabs');
  const queryClient = useQueryClient();
  // Deep-linked chats outside the first list page are loaded by chat-page into
  // this cache instead of the list caches. Subscribe (never fetch) so the tab
  // updates when it arrives.
  const { data: detailConversation } = useQuery<Conversation>({
    queryKey: ['conversation-detail', project_id, conversation_id],
    queryFn: skipToken,
  });
  let useWorktree: boolean | undefined;
  let worktreeOwnedByConversation = false;
  let conversationWorking = false;
  const applyConversation = (found: Conversation) => {
    useWorktree = !!found.use_worktree;
    worktreeOwnedByConversation =
      !found.branch_name || found.branch_name === `chat-${found.id}`;
    conversationWorking = found.status === 'working';
  };
  if (conversation_id) {
    const lists = [
      ...queryClient.getQueriesData<InfiniteData<Conversation[]>>({
        queryKey: ['conversations'],
      }),
      ...queryClient.getQueriesData<InfiniteData<Conversation[]>>({
        queryKey: ['objectiveConversations'],
      }),
    ];
    for (const [, data] of lists) {
      const found = data?.pages
        .flat()
        .find((conversation) => conversation.id === conversation_id);
      if (found) {
        applyConversation(found);
        break;
      }
    }
    if (useWorktree === undefined && detailConversation?.id === conversation_id)
      applyConversation(detailConversation);
  }
  // Either signal means a run is (or may be) active: the live chat flag from
  // websocket events, or the persisted conversation status after a refresh.
  const chatRunning = useStore((s) =>
    conversation_id ? !!s.chatRunningByConv[conversation_id] : false,
  );
  const conversationRunning = chatRunning || conversationWorking;
  // Unknown existing conversations keep using the conversation endpoint so
  // the backend can resolve their checkout safely. Blank/new conversations
  // and confirmed non-worktree conversations use the shared main checkout.
  const diffConversationId =
    conversation_id && useWorktree !== false ? conversation_id : null;
  const diffQueryKey = diffConversationId
    ? queryKeys.conversationDiff.all(project_id, diffConversationId)
    : queryKeys.conversationDiff.shared(project_id);
  // Bumped on each manual refresh so react-query always issues a new fetch
  // (refetch() alone can appear to no-op when cached data is still "fresh").
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [mergeFormOpen, setMergeFormOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitMessageError, setCommitMessageError] = useState<string | null>(
    null,
  );
  const [discardOpen, setDiscardOpen] = useState(false);
  const [removeWorktreeAfterMerge, setRemoveWorktreeAfterMerge] =
    useState(false);
  const [lifecycleCompleted, setLifecycleCompleted] = useState(false);
  /** Bumped when the user requests an LLM suggestion (optional). */
  const [suggestNonce, setSuggestNonce] = useState(0);

  const discardMutation = useMutation({
    mutationFn: () => discardConversationWorktree(project_id, conversation_id!),
    onSuccess: () => {
      refreshAfterWorktreeAction(true);
      toast.success(t('changesTab.worktreeDiscarded'));
    },
  });
  const resetDiscard = discardMutation.reset;
  const closeDiscard = () => {
    setDiscardOpen(false);
    resetDiscard();
  };

  useEffect(() => {
    setRefreshSeq(0);
    setMergeFormOpen(false);
    setCommitMessage('');
    setCommitMessageError(null);
    setDiscardOpen(false);
    setRemoveWorktreeAfterMerge(false);
    setLifecycleCompleted(false);
    setSuggestNonce(0);
    resetDiscard();
  }, [project_id, conversation_id, resetDiscard]);

  const diffQuery = useQuery({
    queryKey: [...diffQueryKey, refreshSeq],
    queryFn: () => getConversationDiff(project_id, diffConversationId),
    enabled: active,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });

  const diff = diffQuery.data;
  const workingTree = diff?.scope === 'working-tree';
  const canManageWorktree =
    !!conversation_id &&
    !lifecycleCompleted &&
    worktreeOwnedByConversation &&
    (useWorktree === true || diff?.scope === 'worktree');
  // In both chat scopes the project's own block and every nested repository's
  // block are rendered by the shared block component inside ChangesView, each
  // with its own Commit button, form and git actions — in a worktree chat only
  // when the conversation owns the worktree (canManageWorktree).
  const renderBlocks =
    workingTree || (diff?.scope === 'worktree' && canManageWorktree);
  const hasChanges =
    !!diff?.available &&
    ((diff.files?.length ?? 0) > 0 ||
      !!(diff.patch && diff.patch.trim()) ||
      !!diff.changeSections?.some((section) => section.files.length > 0) ||
      !!diff.repositories?.some(
        (repository) =>
          repository.files.length > 0 ||
          !!repository.patch.trim() ||
          !!repository.changeSections?.some(
            (section) => section.files.length > 0,
          ),
      ));

  const suggestQuery = useQuery({
    queryKey: [
      'commitMessage',
      project_id,
      conversation_id ?? 'main',
      suggestNonce,
    ],
    queryFn: () =>
      suggestConversationCommitMessage(project_id, conversation_id, false),
    enabled:
      mergeFormOpen && canManageWorktree && hasChanges && suggestNonce > 0,
    staleTime: 0,
    gcTime: 0,
  });

  // Apply suggestion only when a new fetch completes — not when the user clears the field.
  useEffect(() => {
    if (suggestQuery.isSuccess && suggestQuery.data?.message) {
      setCommitMessage(suggestQuery.data.message);
    }
  }, [suggestQuery.isSuccess, suggestQuery.data?.message, suggestNonce]);

  const refreshAfterWorktreeAction = (worktreeRemoved: boolean) => {
    setMergeFormOpen(false);
    setDiscardOpen(false);
    setCommitMessage('');
    setCommitMessageError(null);
    setSuggestNonce(0);
    setRemoveWorktreeAfterMerge(false);
    if (worktreeRemoved) setLifecycleCompleted(true);
    setRefreshSeq((n) => n + 1);
    queryClient.invalidateQueries({
      queryKey: queryKeys.conversations.all(project_id),
    });
    queryClient.invalidateQueries({ queryKey: diffQueryKey });
    queryClient.invalidateQueries({
      queryKey: queryKeys.repoFiles.shared(project_id),
    });
    if (conversation_id) {
      queryClient.invalidateQueries({
        queryKey: queryKeys.repoFiles.all(project_id, conversation_id),
      });
    }
  };

  const mergeMutation = useMutation({
    mutationFn: () =>
      mergeConversationWorktree(
        project_id,
        conversation_id!,
        removeWorktreeAfterMerge,
        diff?.uncommitted ? commitMessage.trim() : undefined,
      ),
    onSuccess: (result) => {
      refreshAfterWorktreeAction(result.worktreeRemoved);
      toast.success(
        result.worktreeRemoved
          ? t('changesTab.mergedAndRemoved', { base: result.base })
          : t('changesTab.merged', { base: result.base }),
      );
    },
    onError: (err: Error) => {
      setCommitMessageError(err.message || t('changesTab.mergeFailed'));
    },
  });

  const updateFromDefaultMutation = useMutation({
    mutationFn: () =>
      updateConversationWorktreeFromDefault(project_id, conversation_id!),
    onSuccess: (result) => {
      refreshAfterWorktreeAction(false);
      toast.success(
        result.updated
          ? t('changesTab.updated', { base: result.base })
          : t('changesTab.upToDate', { base: result.base }),
      );
    },
    onError: (err: Error) =>
      toast.error(err.message || t('changesTab.updateFailed')),
  });

  // Reload the diff (and the repo file tree) after a block-level action.
  const refreshDiff = () => {
    setRefreshSeq((n) => n + 1);
    queryClient.invalidateQueries({ queryKey: diffQueryKey });
    queryClient.invalidateQueries({
      queryKey: diffConversationId
        ? queryKeys.repoFiles.all(project_id, diffConversationId)
        : queryKeys.repoFiles.shared(project_id),
    });
  };

  const requestCommitSuggestion = () => {
    setCommitMessageError(null);
    setSuggestNonce((n) => n + 1);
  };

  const mergeOpen = mergeFormOpen;
  const mergeTarget = diff?.base || t('changesTab.defaultBranchTarget');
  const openStateClassName = 'bg-accent text-accent-foreground';

  const workflowActions = (
    <>
      {canManageWorktree && (
        <ToolbarIconButton
          label={t('changesTab.merge.label')}
          tooltip={
            hasChanges
              ? t('changesTab.merge.into', { target: mergeTarget })
              : t('changesTab.merge.noChanges')
          }
          disabled={!hasChanges}
          aria-pressed={hasChanges ? mergeOpen : undefined}
          className={cn(hasChanges && mergeOpen && openStateClassName)}
          onClick={() => {
            setMergeFormOpen((open) => !open);
            setCommitMessage('');
            setCommitMessageError(null);
            setRemoveWorktreeAfterMerge(false);
            setSuggestNonce(0);
          }}
          data-ui="merge-conversation-worktree"
        >
          <GitMerge className="size-3.5" />
        </ToolbarIconButton>
      )}
      {canManageWorktree && (
        <ToolbarIconButton
          label={t('changesTab.discard.label')}
          tooltip={t('changesTab.discard.worktree')}
          onClick={() => {
            resetDiscard();
            setDiscardOpen(true);
          }}
          className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
          data-ui="discard-conversation-worktree"
        >
          <Trash2 className="size-3.5" />
        </ToolbarIconButton>
      )}
    </>
  );
  const refreshButton = (
    <ToolbarIconButton
      label={t('changesTab.refresh')}
      onClick={() => setRefreshSeq((n) => n + 1)}
    >
      <RefreshCw
        className={cn('size-3.5', diffQuery.isFetching && 'animate-spin')}
      />
    </ToolbarIconButton>
  );
  const hasWorkflowActions = canManageWorktree;

  return (
    <div data-ui="changes-tab" className="flex flex-col min-h-0">
      {!diff?.available && (
        <div className="sticky top-0 z-10 bg-background">
          <WorkspaceToolbar data-ui="changes-toolbar">
            <ToolbarActionsRow
              actions={hasWorkflowActions ? workflowActions : null}
              trailing={refreshButton}
            />
          </WorkspaceToolbar>
        </div>
      )}

      {diff?.available && (
        <div
          className="sticky top-0 z-10 bg-background"
          data-ui="changes-sync-actions"
        >
          <DefaultBranchSync
            project_id={project_id}
            scope={diff.scope}
            active={active}
            refreshKey={refreshSeq}
            actions={hasWorkflowActions ? workflowActions : null}
            trailing={refreshButton}
            onPulled={() => {
              setRefreshSeq((n) => n + 1);
              queryClient.invalidateQueries({ queryKey: diffQueryKey });
              queryClient.invalidateQueries({
                queryKey: queryKeys.repoFiles.shared(project_id),
              });
            }}
          />
        </div>
      )}

      {diff?.available &&
        diff.scope === 'worktree' &&
        (diff.defaultBranchAhead ?? 0) > 0 && (
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-1 text-xs text-muted-foreground"
            data-ui="worktree-default-branch-ahead"
            data-ahead={diff.defaultBranchAhead}
          >
            <span className="min-w-0 max-w-full">
              {t('changesTab.ahead', {
                base: diff.base || t('changesTab.defaultBranch'),
                count: diff.defaultBranchAhead,
              })}
            </span>
            <span
              className="ml-auto"
              title={
                !canManageWorktree
                  ? t('changesTab.update.ownerOnly')
                  : conversationRunning
                    ? t('changesTab.update.waitForRun')
                    : diff.uncommitted
                      ? t('changesTab.update.commitFirst')
                      : undefined
              }
            >
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={
                  updateFromDefaultMutation.isPending ||
                  !canManageWorktree ||
                  conversationRunning ||
                  diff.uncommitted !== false
                }
                onClick={() => updateFromDefaultMutation.mutate()}
                data-ui="update-worktree-from-default"
              >
                {updateFromDefaultMutation.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <GitPullRequestArrow className="size-3.5" />
                )}
                {t('changesTab.update.from', {
                  base: diff.base || t('changesTab.update.defaultBase'),
                })}
              </Button>
            </span>
          </div>
        )}

      {mergeFormOpen && canManageWorktree && hasChanges && (
        <div
          className="mb-3 rounded-lg border border-border p-3 space-y-2 bg-muted/30"
          data-ui="merge-conversation-changes-form"
        >
          <p className="text-xs font-medium">
            {t('changesTab.merge.into', { target: mergeTarget })}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {diff?.uncommitted
              ? t('changesTab.form.hint.mergeWithCommit')
              : t('changesTab.form.hint.merge')}
          </p>
          {diff?.uncommitted && (
            <Textarea
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              rows={4}
              className="resize-y min-h-[72px]"
              placeholder={t('changesTab.form.messagePlaceholder')}
              disabled={mergeMutation.isPending}
            />
          )}
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <Checkbox
              checked={removeWorktreeAfterMerge}
              onCheckedChange={(checked) =>
                setRemoveWorktreeAfterMerge(checked === true)
              }
              disabled={mergeMutation.isPending}
            />
            {t('changesTab.form.removeWorktree')}
          </label>
          {!removeWorktreeAfterMerge &&
            (diff?.repositories?.length ?? 0) > 0 && (
              <p
                data-ui="linked-repositories-merge-note"
                className="text-[11px] text-amber-700 dark:text-amber-600"
              >
                {t('changesTab.form.linkedRepositoriesNote')}
              </p>
            )}
          {suggestQuery.isError && (
            <p className="text-[11px] text-amber-700 dark:text-amber-600">
              {t('changesTab.form.suggestFailed')}
            </p>
          )}
          {commitMessageError && (
            <p
              role="alert"
              className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-destructive"
            >
              {commitMessageError}
            </p>
          )}
          <div className="flex justify-between items-center gap-2">
            {diff?.uncommitted ? (
              <button
                type="button"
                onClick={requestCommitSuggestion}
                disabled={mergeMutation.isPending || suggestQuery.isFetching}
                className={cn(
                  'p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground',
                  'disabled:opacity-50 disabled:pointer-events-none',
                )}
                title={t('changesTab.form.suggest')}
              >
                {suggestQuery.isFetching ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setMergeFormOpen(false);
                  setCommitMessage('');
                  setCommitMessageError(null);
                  setRemoveWorktreeAfterMerge(false);
                  setSuggestNonce(0);
                }}
                disabled={mergeMutation.isPending}
              >
                {t('common:cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => mergeMutation.mutate()}
                disabled={
                  mergeMutation.isPending ||
                  (diff?.uncommitted && !commitMessage.trim())
                }
              >
                {mergeMutation.isPending ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    {t('changesTab.form.merging')}
                  </>
                ) : (
                  t('changesTab.form.mergeChanges')
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ChangesView
        diff={diffQuery.data}
        isLoading={diffQuery.isLoading && !diffQuery.data}
        isRefreshing={diffQuery.isFetching && !!diffQuery.data}
        enableFileDrag
        block={
          renderBlocks
            ? { project_id, conversation_id, onChanged: refreshDiff }
            : undefined
        }
        linkedRepositoryBlocks
        onProjectSetup={onProjectSetup}
      />

      <Dialog
        open={discardOpen}
        onOpenChange={(open) => {
          if (!open && !discardMutation.isPending) closeDiscard();
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          data-ui="conversation-worktree-action-dialog"
        >
          <DialogHeader>
            <DialogTitle>{t('changesTab.discard.title')}</DialogTitle>
            <DialogDescription>
              {t('changesTab.discard.description')}
            </DialogDescription>
          </DialogHeader>
          {discardMutation.isError && (
            <p className="text-sm text-destructive">
              {discardMutation.error instanceof Error
                ? discardMutation.error.message
                : t('changesTab.discard.failed')}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={closeDiscard}
              disabled={discardMutation.isPending}
            >
              {t('common:cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => discardMutation.mutate()}
              disabled={discardMutation.isPending}
            >
              {discardMutation.isPending && (
                <Loader2 className="size-4 animate-spin" />
              )}
              {t('changesTab.discard.worktree')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
