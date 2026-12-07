import { Fragment, useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { parseDiff, Diff, Hunk } from 'react-diff-view';
import { useMutation, useQuery } from '@tanstack/react-query';
import 'react-diff-view/style/index.css';
import './changes-view.css';
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  GitCommit,
  ImageIcon,
  Link,
  Loader2,
  Package,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { FILE_DRAG_TYPE } from '@/lib/drag-types';
import {
  commitConversationChanges,
  resetConversationLinkedRepository,
  suggestConversationCommitMessage,
  updateConversationGitIndex,
} from '@/lib/api';
import { cn } from '@/lib/utils';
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
import { Textarea } from '@/components/ui/textarea';
import { ToolbarIconButton } from './workspace-toolbar';
import {
  DefaultBranchSync,
  useDefaultBranchSyncStatus,
} from './default-branch-sync';
import type {
  ConversationDiff,
  ConversationDiffFile,
  LinkedRepositoryDiff,
} from '@/types';

interface PatchFile {
  name: string;
  body: string;
  changeType: ChangeType;
  linkTarget?: string;
  renderError?: string;
  source: 'task' | 'default-checkout-blocker';
  status?: string;
  previousName?: string;
}

type ChangeType = 'new' | 'modified' | 'deleted' | 'renamed' | 'symlink';

/** Classifies a single unified diff section. Rename metadata takes precedence. */
function classifyPatchChange(body: string): ChangeType {
  if (/^rename (?:from|to) /m.test(body)) return 'renamed';
  if (
    /^(?:new file mode|deleted file mode|new mode|old mode) 120000$/m.test(
      body,
    ) ||
    /^index [0-9a-f]+\.\.[0-9a-f]+ 120000$/m.test(body)
  ) {
    return 'symlink';
  }
  if (
    /^new file mode /m.test(body) ||
    /^--- \/dev\/null(?:\t.*)?$/m.test(body)
  ) {
    return 'new';
  }
  if (
    /^deleted file mode /m.test(body) ||
    /^\+\+\+ \/dev\/null(?:\t.*)?$/m.test(body)
  ) {
    return 'deleted';
  }
  return 'modified';
}

/** Read link text from a symlink patch without touching its filesystem target. */
function linkTargetFromPatch(body: string): string | undefined {
  const deleted = /^deleted file mode 120000$/m.test(body);
  const marker = deleted ? '-' : '+';
  const targetLines: string[] = [];
  let inHunk = false;
  for (const line of body.split('\n')) {
    if (line.startsWith('@@ ')) {
      inHunk = true;
      continue;
    }
    if (inHunk && line.startsWith(marker)) targetLines.push(line.slice(1));
  }
  return targetLines.length > 0 ? targetLines.join('\n') : undefined;
}

function metadataFileToPatchFile(file: ConversationDiffFile): PatchFile {
  const status = file.status ?? '';
  const changeType: ChangeType =
    file.kind === 'symlink'
      ? 'symlink'
      : status.includes('D')
        ? 'deleted'
        : status.includes('R')
          ? 'renamed'
          : status === '??' || status.includes('A')
            ? 'new'
            : 'modified';
  return {
    name: file.path,
    body: '',
    changeType,
    linkTarget: file.linkTarget,
    renderError: file.renderError,
    source: file.source ?? 'task',
    status: file.status,
  };
}

/**
 * Decode a C-style quoted path as printed by git when `core.quotePath` applies.
 * Keep in sync with the copy in src/lib/git-ops.ts (the UI cannot import `src/`).
 */
function unquoteGitPath(path: string): string {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"'))
    return path;
  const simple: Record<string, number> = {
    a: 7,
    b: 8,
    f: 12,
    n: 10,
    r: 13,
    t: 9,
    v: 11,
  };
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const body = Array.from(path.slice(1, -1));
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\' || i === body.length - 1) {
      bytes.push(...encoder.encode(ch));
      continue;
    }
    const next = body[++i];
    const octal = /^[0-3][0-7]{2}$/.exec(body.slice(i, i + 3).join(''));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 2;
    } else if (next in simple) {
      bytes.push(simple[next]);
    } else {
      bytes.push(...encoder.encode(next));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Strip git's `a/` or `b/` side prefix from a possibly quoted diff path. */
function diffSidePath(raw: string, side: 'a' | 'b'): string {
  const path = unquoteGitPath(raw.replace(/\t.*$/, '').trim());
  return path.startsWith(`${side}/`) ? path.slice(2) : path;
}

function renameFrom(body: string): string | undefined {
  const raw = /^rename from (.+)$/m.exec(body)?.[1];
  return raw === undefined ? undefined : unquoteGitPath(raw);
}

/**
 * Split a unified diff into per-file sections and pull each filename directly
 * from the raw text. We do the naming ourselves (rather than trusting
 * react-diff-view's parser, which yields '/dev/null' or empty paths for some
 * entries) and only hand the per-file body to react-diff-view for rendering.
 */
export function splitPatch(patch: string): PatchFile[] {
  const lines = patch.replace(/\r/g, '').split('\n');
  const files: PatchFile[] = [];
  let cur: { name: string; lockedName: boolean; lines: string[] } | null = null;
  const push = () => {
    if (cur) {
      const body = cur.lines.join('\n');
      const changeType = classifyPatchChange(body);
      files.push({
        name: cur.name,
        body,
        changeType,
        ...(changeType === 'renamed' ? { previousName: renameFrom(body) } : {}),
        ...(changeType === 'symlink'
          ? { linkTarget: linkTargetFromPatch(body) }
          : {}),
        source: 'task',
      });
    }
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      push();
      cur = { name: '', lockedName: false, lines: [line] };
      // "diff --git a/<old> b/<new>" — take the b-side as the name.
      const m = line.match(/ "?b\/.+$/);
      if (m) cur.name = diffSidePath(m[0].trim(), 'b');
    } else if (cur) {
      cur.lines.push(line);
      // The "+++ b/<path>" / "--- a/<path>" lines are authoritative when present.
      if (line.startsWith('+++ ')) {
        const p = diffSidePath(line.slice(4), 'b');
        if (p && p !== '/dev/null') {
          cur.name = p;
          cur.lockedName = true;
        }
      } else if (line.startsWith('--- ') && !cur.lockedName) {
        const p = diffSidePath(line.slice(4), 'a');
        if (p && p !== '/dev/null') cur.name = p;
      } else if (line.startsWith('rename to ') && !cur.lockedName) {
        cur.name = unquoteGitPath(line.slice('rename to '.length));
      }
    }
  }
  push();
  return files;
}

/** What the Changes tab passes down so a repository block can run git actions. */
export interface ChangesBlockContext {
  project_id: string;
  conversation_id: string | null;
  /** Reload the diff after a successful action. */
  onChanged: () => void;
}

/**
 * One repository's Changes block: the Commit button and its form (message,
 * suggestion, Cancel, Commit), the staged and unstaged sections with
 * Stage/Unstage/Discard per file, Stage all, Discard all with its confirmation
 * dialog, and the stage-before-commit hint. In the working-tree scope the
 * project's own block and every nested repository's block are rendered by
 * this one component; each instance owns its state, so opening the form or
 * running an action in one block never affects another.
 */
export function RepositoryChangesBlock({
  block,
  diff,
  sections,
  repository,
  enableFileDrag = false,
}: {
  block: ChangesBlockContext;
  diff: ConversationDiff;
  sections: ConversationDiff['changeSections'];
  /** Set for a nested repository block; undefined renders the project's own. */
  repository?: LinkedRepositoryDiff;
  enableFileDrag?: boolean;
}) {
  const { t } = useTranslation('workspace-tabs');
  const repositoryPath = repository?.path;
  // A working-tree diff is project-scoped; the conversation endpoints reject
  // non-worktree conversations, so the API calls go to the project-level ones.
  const apiConversationId =
    diff.scope === 'working-tree' ? null : block.conversation_id;
  // In a worktree chat the nested blocks carry no Fetch/Pull/Push row.
  const isWorktree = diff.scope === 'worktree';
  const isFirstCommit = !repository && diff.repositoryState === 'unborn';
  const files = repository ? repository.files : (diff.files ?? []);
  const patch = repository ? repository.patch : (diff.patch ?? '');
  const hasChanges =
    !!diff.available &&
    (sections
      ? sections.some((section) => section.files.length > 0)
      : files.length > 0 || !!patch.trim());
  // Sync status of this block's repository (the project's own row shares the
  // same query); bumped together with the diff reload so counts stay current.
  const [syncRefreshKey, setSyncRefreshKey] = useState(0);
  const onChanged = () => {
    setSyncRefreshKey((n) => n + 1);
    block.onChanged();
  };
  const repositoryStatusQuery = useDefaultBranchSyncStatus(
    block.project_id,
    repositoryPath,
    syncRefreshKey,
    !!repository && !isWorktree,
  );
  // The hook's unpushed-commits count is only meaningful before the first
  // fetch: afterwards the row's own ahead/behind counts are authoritative.
  const showNotPushed =
    !!repository &&
    !isWorktree &&
    repositoryStatusQuery.data?.fetched === false;
  const stagedCount =
    sections?.find((section) => section.kind === 'staged')?.files.length ?? 0;
  const canCommit =
    !!diff.available && hasChanges && (!sections || stagedCount > 0);

  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitMessageError, setCommitMessageError] = useState<string | null>(
    null,
  );
  const [suggestNonce, setSuggestNonce] = useState(0);
  const [discardAllOpen, setDiscardAllOpen] = useState(false);
  // Per-repository Discard of a worktree chat: resets the clone to the
  // hook-reported base commit while the worktree stays.
  const [discardRepositoryOpen, setDiscardRepositoryOpen] = useState(false);

  const indexMutation = useMutation({
    mutationFn: (variables: {
      path?: string;
      action: 'stage' | 'unstage' | 'stageAll' | 'discard' | 'discardAll';
      previousPath?: string;
    }) =>
      updateConversationGitIndex(
        block.project_id,
        apiConversationId,
        variables.path,
        variables.action,
        variables.previousPath,
        repositoryPath,
      ),
    onSuccess: onChanged,
    onError: (error: Error) =>
      toast.error(error.message || t('changesTab.indexFailed')),
  });
  const commitMutation = useMutation({
    mutationFn: (message: string) =>
      commitConversationChanges(
        block.project_id,
        apiConversationId,
        message,
        repository ? true : !!sections,
        repositoryPath,
      ),
    onSuccess: () => {
      setCommitOpen(false);
      setCommitMessage('');
      setCommitMessageError(null);
      setSuggestNonce(0);
      onChanged();
    },
    onError: (err: Error) => {
      setCommitMessageError(err.message || t('changesTab.commitFailed'));
    },
  });
  const discardAllMutation = useMutation({
    mutationFn: () =>
      updateConversationGitIndex(
        block.project_id,
        apiConversationId,
        undefined,
        'discardAll',
        undefined,
        repositoryPath,
      ),
    onSuccess: () => {
      onChanged();
      closeDiscardAll();
    },
  });
  const resetDiscardAll = discardAllMutation.reset;
  const closeDiscardAll = () => {
    setDiscardAllOpen(false);
    resetDiscardAll();
  };
  const resetRepositoryMutation = useMutation({
    mutationFn: () =>
      resetConversationLinkedRepository(
        block.project_id,
        apiConversationId ?? block.conversation_id ?? '',
        repositoryPath!,
      ),
    onSuccess: () => {
      setDiscardRepositoryOpen(false);
      onChanged();
      toast.success(
        t('changesTab.discardRepository.discarded', {
          name: repository?.name ?? '',
        }),
      );
    },
    onError: (error: Error) =>
      toast.error(error.message || t('changesTab.discardRepository.failed')),
  });
  const closeDiscardRepository = () => {
    setDiscardRepositoryOpen(false);
    resetRepositoryMutation.reset();
  };
  const suggestQuery = useQuery({
    queryKey: [
      'commitMessage',
      block.project_id,
      apiConversationId ?? 'main',
      repositoryPath ?? '',
      suggestNonce,
    ],
    queryFn: () =>
      suggestConversationCommitMessage(
        block.project_id,
        apiConversationId,
        !!sections,
        repositoryPath,
      ),
    enabled: commitOpen && canCommit && suggestNonce > 0,
    staleTime: 0,
    gcTime: 0,
  });
  // Apply the suggestion only when a new fetch completes — not when the user
  // clears the field.
  useEffect(() => {
    if (suggestQuery.isSuccess && suggestQuery.data?.message) {
      setCommitMessage(suggestQuery.data.message);
    }
  }, [suggestQuery.isSuccess, suggestQuery.data?.message, suggestNonce]);

  const pendingIndexPath =
    indexMutation.isPending && indexMutation.variables?.action !== 'discard'
      ? indexMutation.variables?.path
      : undefined;
  const pendingDiscardPath =
    indexMutation.isPending && indexMutation.variables?.action === 'discard'
      ? indexMutation.variables?.path
      : undefined;
  const indexBusy = indexMutation.isPending || discardAllMutation.isPending;
  // Any action running in this block disables this block's own controls only;
  // other blocks keep their own state and stay enabled.
  const busy = indexBusy || commitMutation.isPending;
  const unstagedCount =
    sections?.find((section) => section.kind === 'unstaged')?.files.length ?? 0;

  const commitDisabledReason = !hasChanges
    ? t('changesTab.commit.noChanges')
    : t('changesTab.commit.stageFirst');
  const commitEnabledTooltip = isFirstCommit
    ? t('changesTab.commit.createFirst')
    : sections
      ? t('changesTab.commit.staged')
      : t('changesTab.commit.all');
  const commitLabel = isFirstCommit
    ? t('changesTab.commit.createFirst')
    : t('changesTab.commit.label');
  const commitFormShown = commitOpen && canCommit;
  // While the form is open its own Cancel and submit buttons are the way out.
  const commitButton = commitFormShown ? null : (
    <Tooltip
      content={canCommit ? commitEnabledTooltip : commitDisabledReason}
      side="bottom"
      redundant={false}
    >
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="shrink-0"
        disabled={!canCommit || busy}
        onClick={() => {
          setCommitOpen(true);
          setCommitMessage(isFirstCommit ? 'Initial commit' : '');
          setCommitMessageError(null);
          setSuggestNonce(0);
        }}
        data-ui="commit-conversation-changes"
      >
        <GitCommit />
        {commitLabel}
      </Button>
    </Tooltip>
  );
  // Commit sits in the staged heading row; without one it keeps its own row.
  const hasStagedHeading = !!sections?.some(
    (section) => section.kind === 'staged',
  );

  const commitForm = commitFormShown && (
    <div
      className="mb-3 rounded-lg border border-border p-3 space-y-2 bg-muted/30"
      data-ui="commit-conversation-changes-form"
    >
      <p className="text-xs font-medium">
        {repository
          ? t('changesTab.form.commitRepository', { name: repository.name })
          : isFirstCommit
            ? t('changesTab.form.firstCommitOn', { branch: diff.branch })
            : isWorktree
              ? t('changesTab.form.commitConversation')
              : t('changesTab.form.commitWorkingTree')}
      </p>
      <p className="text-[11px] text-muted-foreground">
        {repository
          ? t('changesTab.form.hint.repositoryStaged', {
              name: repository.name,
            })
          : sections
            ? isWorktree
              ? t('changesTab.form.hint.worktreeStaged')
              : t('changesTab.form.hint.sharedStaged')
            : isWorktree
              ? t('changesTab.form.hint.worktreeAll')
              : t('changesTab.form.hint.sharedAll')}
      </p>
      <Textarea
        value={commitMessage}
        onChange={(e) => setCommitMessage(e.target.value)}
        rows={4}
        className="resize-y min-h-[72px]"
        placeholder={t('changesTab.form.messagePlaceholder')}
        disabled={busy}
      />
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
        <button
          type="button"
          onClick={() => {
            setCommitMessageError(null);
            setSuggestNonce((n) => n + 1);
          }}
          disabled={busy || suggestQuery.isFetching}
          className={cn(
            'p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground',
            'disabled:opacity-50 disabled:pointer-events-none',
          )}
          aria-label={t('changesTab.form.suggest')}
        >
          {suggestQuery.isFetching ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
        </button>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setCommitOpen(false);
              setCommitMessage('');
              setCommitMessageError(null);
              setSuggestNonce(0);
            }}
            disabled={busy}
          >
            {t('common:cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => commitMutation.mutate(commitMessage.trim())}
            disabled={busy || !commitMessage.trim()}
          >
            {commitMutation.isPending ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t('changesTab.form.committing')}
              </>
            ) : isFirstCommit ? (
              t('changesTab.commit.createFirst')
            ) : (
              t('changesTab.commit.all')
            )}
          </Button>
        </div>
      </div>
    </div>
  );

  const sectionsList = sections ? (
    sections.map((section) => (
      <section
        key={section.kind}
        data-ui={`${section.kind}-changes`}
        className="space-y-1"
      >
        <div className="flex min-h-6 items-center justify-between gap-2 px-1">
          <h3 className="min-w-0 truncate text-xs font-medium text-foreground">
            {t(`changesView.sections.${section.kind}.title`, {
              total: section.files.length,
            })}
          </h3>
          {section.kind === 'staged' && commitButton}
          {section.kind === 'unstaged' && section.files.length > 0 && (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-ui="discard-all-changes"
                disabled={busy}
                onClick={() => setDiscardAllOpen(true)}
              >
                {t('changesView.discardAll')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-ui="stage-all-changes"
                disabled={busy}
                onClick={() => indexMutation.mutate({ action: 'stageAll' })}
              >
                {t('changesView.stageAll')}
              </Button>
            </div>
          )}
        </div>
        {section.files.length ? (
          <ChangesView
            diff={{
              ...diff,
              files: section.files,
              patch: section.patch,
              changeSections: undefined,
              blockers: undefined,
              repositories: undefined,
            }}
            isLoading={false}
            // Nested repository rows are not draggable into the composer.
            enableFileDrag={enableFileDrag && !repository}
            onIndexAction={
              section.kind === 'committed'
                ? undefined
                : (path, action, previousPath) =>
                    indexMutation.mutate({ path, action, previousPath })
            }
            onDiscard={
              section.kind === 'unstaged'
                ? (path) => indexMutation.mutate({ path, action: 'discard' })
                : undefined
            }
            indexAction={
              section.kind === 'staged'
                ? 'unstage'
                : section.kind === 'unstaged'
                  ? 'stage'
                  : undefined
            }
            pendingIndexPath={pendingIndexPath}
            pendingDiscardPath={pendingDiscardPath}
            indexBusy={busy}
            sectionView
          />
        ) : (
          <p className="text-[11px] text-muted-foreground px-1">
            {t(`changesView.sections.${section.kind}.empty`)}
          </p>
        )}
      </section>
    ))
  ) : (
    // The index sections could not be read: fall back to the plain file list.
    <ChangesView
      diff={{
        ...diff,
        changeSections: undefined,
        blockers: undefined,
        repositories: undefined,
      }}
      isLoading={false}
      enableFileDrag={enableFileDrag && !repository}
      sectionView
    />
  );

  const discardAllDialog = (
    <Dialog
      open={discardAllOpen}
      onOpenChange={(open) => {
        if (!open && !busy) closeDiscardAll();
      }}
    >
      <DialogContent className="sm:max-w-md" data-ui="discard-all-dialog">
        <DialogHeader>
          <DialogTitle>{t('changesTab.discardAll.title')}</DialogTitle>
          <DialogDescription>
            {t('changesTab.discardAll.description', { count: unstagedCount })}
          </DialogDescription>
        </DialogHeader>
        {discardAllMutation.isError && (
          <p className="text-sm text-destructive">
            {discardAllMutation.error instanceof Error
              ? discardAllMutation.error.message
              : t('changesTab.discardAll.failed')}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={closeDiscardAll}
            disabled={busy}
          >
            {t('common:cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-ui="discard-all-confirm"
            onClick={() => discardAllMutation.mutate()}
            disabled={busy}
          >
            {discardAllMutation.isPending && (
              <Loader2 className="size-4 animate-spin" />
            )}
            {t('changesTab.discardAll.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const body = (
    <>
      {!hasStagedHeading && commitButton && (
        <div className="flex items-center justify-end gap-1.5 px-1">
          {commitButton}
        </div>
      )}
      {commitForm}
      {sectionsList}
      {sections && hasChanges && !canCommit && (
        <p
          className="mt-2 text-xs text-muted-foreground"
          data-ui="stage-before-commit"
        >
          {t('changesTab.stageBeforeCommit')}
        </p>
      )}
    </>
  );

  if (repository) {
    return (
      <section
        data-ui="linked-repository-changes"
        data-repository={repository.name}
        className="space-y-1"
      >
        <div className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <Package className="size-3" />
          <span className="font-medium text-foreground">{repository.name}</span>
          <span className="font-mono opacity-70">{repository.branch}</span>
          {showNotPushed && !!repository.ahead && (
            <span className="text-amber-700 dark:text-amber-500">
              {t('changesView.repositoryNotPushed', {
                count: repository.ahead,
              })}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {isWorktree && !!block.conversation_id && (
              <ToolbarIconButton
                label={t('changesTab.discardRepository.label')}
                tooltip={t('changesTab.discardRepository.tooltip', {
                  name: repository.name,
                })}
                onClick={() => {
                  resetRepositoryMutation.reset();
                  setDiscardRepositoryOpen(true);
                }}
                className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                data-ui="discard-linked-repository"
              >
                <Trash2 className="size-3.5" />
              </ToolbarIconButton>
            )}
          </span>
        </div>
        {!isWorktree && (
          <DefaultBranchSync
            project_id={block.project_id}
            scope={diff.scope}
            repository={{ path: repository.path, name: repository.name }}
            refreshKey={syncRefreshKey}
            onPulled={onChanged}
          />
        )}
        {body}
        {!hasChanges && (
          <p
            className="px-1 text-[11px] text-muted-foreground"
            data-ui="linked-repository-no-changes"
          >
            {t('changesView.repositoryNoChanges')}
          </p>
        )}
        {discardAllDialog}
        <Dialog
          open={discardRepositoryOpen}
          onOpenChange={(open) => {
            if (!open && !resetRepositoryMutation.isPending)
              closeDiscardRepository();
          }}
        >
          <DialogContent
            className="sm:max-w-md"
            data-ui="discard-linked-repository-dialog"
          >
            <DialogHeader>
              <DialogTitle>
                {t('changesTab.discardRepository.title', {
                  name: repository.name,
                })}
              </DialogTitle>
              <DialogDescription>
                {t('changesTab.discardRepository.description', {
                  name: repository.name,
                })}
              </DialogDescription>
            </DialogHeader>
            {resetRepositoryMutation.isError && (
              <p className="text-sm text-destructive">
                {resetRepositoryMutation.error instanceof Error
                  ? resetRepositoryMutation.error.message
                  : t('changesTab.discardRepository.failed')}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeDiscardRepository}
                disabled={resetRepositoryMutation.isPending}
              >
                {t('common:cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                data-ui="discard-linked-repository-confirm"
                onClick={() => resetRepositoryMutation.mutate()}
                disabled={resetRepositoryMutation.isPending}
              >
                {resetRepositoryMutation.isPending && (
                  <Loader2 className="size-4 animate-spin" />
                )}
                {t('changesTab.discardRepository.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    );
  }
  return (
    <div className="space-y-3">
      {body}
      {discardAllDialog}
    </div>
  );
}

/**
 * Renders a git diff (worktree or working-tree scope). Files are collapsed by
 * default — click a filename to expand its diff. Shared by the conversation
 * Files & changes panel and the task detail dialog.
 */
export function ChangesView({
  diff,
  isLoading,
  isRefreshing = false,
  enableFileDrag = false,
  onProjectSetup,
  onIndexAction,
  onStageAll,
  onDiscard,
  onDiscardAll,
  pendingIndexPath,
  pendingDiscardPath,
  indexBusy = false,
  sectionView = false,
  indexAction,
  block,
  linkedRepositoryBlocks = false,
}: {
  diff: ConversationDiff | undefined;
  isLoading: boolean;
  isRefreshing?: boolean;
  /** Lets the conversation Changes tab reference a diff file in the composer. */
  enableFileDrag?: boolean;
  onProjectSetup?: () => void;
  onIndexAction?: (
    path: string,
    action: 'stage' | 'unstage',
    previousPath?: string,
  ) => void;
  onStageAll?: () => void;
  /** Throws away one unstaged file (unstaged section rows only). */
  onDiscard?: (path: string) => void;
  /** Asks to throw away every unstaged change (unstaged section header). */
  onDiscardAll?: () => void;
  pendingIndexPath?: string;
  pendingDiscardPath?: string;
  indexBusy?: boolean;
  sectionView?: boolean;
  indexAction?: 'stage' | 'unstage';
  /**
   * Working-tree scope of a chat: the project's own block and every nested
   * repository's block are rendered by RepositoryChangesBlock, with the
   * controls wired to these git actions.
   */
  block?: ChangesBlockContext;
  /**
   * Chat Changes tab: render every nested repository as its own block below
   * the project's changes, also in the worktree scope (whose top-level
   * `files`/`patch` contain the nested files). Task cards omit this prop:
   * their single top-level list already shows the nested files, so separate
   * blocks would display them twice.
   */
  linkedRepositoryBlocks?: boolean;
}) {
  const { t } = useTranslation('workspace-tabs');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const patchFiles = useMemo(
    () => (diff?.available && diff.patch ? splitPatch(diff.patch) : []),
    [diff?.available, diff?.patch],
  );
  const renderedFiles = useMemo(() => {
    const taskMetadata = new Map(
      (diff?.files ?? []).map((file) => [file.path, file]),
    );
    const patched = patchFiles.map((file) => {
      const metadata = taskMetadata.get(file.name);
      return {
        ...file,
        changeType:
          metadata?.kind === 'symlink' ? ('symlink' as const) : file.changeType,
        linkTarget: metadata?.linkTarget ?? file.linkTarget,
        renderError: metadata?.renderError,
        status: metadata?.status,
      };
    });
    const patchedTaskPaths = new Set(patched.map((file) => file.name));
    const metadataOnly = (diff?.files ?? [])
      .filter(
        (file) =>
          !patchedTaskPaths.has(file.path) &&
          (file.kind === 'symlink' || !!file.renderError),
      )
      .map(metadataFileToPatchFile);
    const blockerPatches = new Map(
      splitPatch(diff?.blockersPatch ?? '').map((file) => [file.name, file]),
    );
    const blockers = (diff?.blockers ?? []).map((file) => {
      const metadata = metadataFileToPatchFile({
        ...file,
        source: 'default-checkout-blocker',
      });
      const patch = blockerPatches.get(file.path);
      return patch
        ? {
            ...patch,
            ...metadata,
            body: patch.body,
            changeType:
              file.kind === 'symlink' ? metadata.changeType : patch.changeType,
            linkTarget: metadata.linkTarget ?? patch.linkTarget,
          }
        : metadata;
    });
    return [...patched, ...metadataOnly, ...blockers];
  }, [diff?.blockers, diff?.blockersPatch, diff?.files, patchFiles]);

  const taskStatByPath = new Map(
    (diff?.files ?? []).map((file) => [file.path, file] as const),
  );
  const blockerStatByPath = new Map(
    (diff?.blockers ?? []).map((file) => [file.path, file] as const),
  );
  const repositoryByPath = new Map(
    (diff?.repositories ?? []).flatMap((repository) =>
      repository.files.map((file) => [file.path, repository] as const),
    ),
  );

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
        <Loader2 className="size-4 animate-spin" /> {t('changesView.loading')}
      </div>
    );
  }
  if (!diff?.available) {
    if (diff?.reason === 'not-initialized') {
      return (
        <div
          className="py-8 px-3 text-center space-y-2"
          data-ui="repository-not-initialized"
        >
          <p className="text-sm font-medium">
            {t('changesView.notInitialized.title')}
          </p>
          <p className="text-sm text-muted-foreground">
            <Trans
              i18nKey="changesView.notInitialized.body"
              ns="workspace-tabs"
              values={{ branch: diff.defaultBranch || 'develop' }}
              components={{ code: <code /> }}
            />
          </p>
          {onProjectSetup && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-ui="repository-initialize-setup"
              onClick={onProjectSetup}
            >
              {t('changesView.notInitialized.setup')}
            </Button>
          )}
        </div>
      );
    }
    return (
      <p className="text-sm text-muted-foreground py-8 text-center">
        {diff?.reason === 'no-repo'
          ? t('changesView.reason.noRepo')
          : diff?.reason === 'no-worktree'
            ? t('changesView.reason.noWorktree')
            : t('changesView.reason.readFailed')}
      </p>
    );
  }
  // Nested repositories are listed apart from the project's own sections in
  // the chat's Changes tab: always in the working-tree scope (of the main
  // checkout, where `files` excludes them), and in the worktree scope only
  // when linkedRepositoryBlocks is set (clones of the conversation's
  // worktree; their files are part of the top-level `files`/`patch`, which
  // the block view replaces, while task cards keep the single list).
  const linkedRepositories =
    !sectionView && (linkedRepositoryBlocks || diff.scope === 'working-tree')
      ? (diff.repositories ?? [])
      : [];
  // The project's own "no changes" text depends only on the project's own
  // files, not on the nested repositories listed below.
  const projectHasNoChanges =
    renderedFiles.length === 0 &&
    !diff.changeSections?.some((section) => section.files.length > 0);
  const emptyState = (
    <p className="text-sm text-muted-foreground py-8 text-center">
      {diff.repositoryState === 'unborn' ? (
        <Trans
          i18nKey="changesView.empty.unborn"
          ns="workspace-tabs"
          values={{ branch: diff.branch }}
          components={{ code: <code /> }}
        />
      ) : diff.scope === 'working-tree' ? (
        t('changesView.empty.workingTree')
      ) : diff.scope === 'merged' ? (
        t('changesView.empty.merged')
      ) : (
        <Trans
          i18nKey="changesView.empty.base"
          ns="workspace-tabs"
          values={{ base: diff.base }}
          components={{ code: <code /> }}
        />
      )}
    </p>
  );
  if (projectHasNoChanges && linkedRepositories.length === 0) {
    return emptyState;
  }

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  return (
    <div
      className={cn(
        'cb-diff py-2 space-y-3 relative',
        isRefreshing && 'opacity-70',
      )}
    >
      {isRefreshing && (
        <div className="absolute top-0 right-0 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          {t('changesView.refreshing')}
        </div>
      )}
      {!sectionView && diff.scope === 'working-tree' && (
        <p className="text-[11px] text-muted-foreground bg-muted/50 rounded px-2 py-1.5">
          {diff.repositoryState === 'unborn' ? (
            <Trans
              i18nKey="changesView.unbornNote"
              ns="workspace-tabs"
              values={{ branch: diff.branch }}
              components={{ code: <code /> }}
            />
          ) : (
            t('changesView.sharedWorkingTree')
          )}
        </p>
      )}
      {!sectionView && (diff.blockers?.length ?? 0) > 0 && (
        <div
          data-ui="default-checkout-blockers"
          // Translucent amber fill reads on both themes; only the border tone is theme-swapped.
          className="flex items-start gap-2 rounded border border-amber-600/40 bg-amber-500/10 px-2.5 py-2 text-xs dark:border-amber-500/40"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700 dark:text-amber-600" />
          <span>{t('changesView.blockers')}</span>
        </div>
      )}
      {!sectionView && (
        <div className="text-xs text-muted-foreground">
          {diff.scope === 'branch' || diff.scope === 'worktree' ? (
            <>
              <Trans
                i18nKey="changesView.branchVsBase"
                ns="workspace-tabs"
                values={{ branch: diff.branch, base: diff.base }}
                components={{
                  branch: <span className="font-mono" />,
                  base: <span className="font-mono" />,
                }}
              />
              {diff.uncommitted && (
                <span className="ml-2 text-amber-700 dark:text-amber-500">
                  {t('changesView.uncommitted')}
                </span>
              )}
            </>
          ) : diff.scope === 'merged' ? (
            <Trans
              i18nKey="changesView.mergedCommit"
              ns="workspace-tabs"
              values={{ hash: diff.branch?.slice(0, 8) }}
              components={{ commit: <span className="text-foreground" /> }}
            />
          ) : diff.repositoryState === 'unborn' ? (
            t('changesView.firstCommitFiles')
          ) : (
            t('changesView.workingTreeVsBase', { base: diff.base })
          )}
        </div>
      )}

      {block &&
      (diff.scope === 'working-tree' || diff.scope === 'worktree') &&
      !sectionView ? (
        projectHasNoChanges ? (
          emptyState
        ) : (
          <RepositoryChangesBlock
            key={`${block.project_id}:${block.conversation_id ?? 'main'}`}
            block={block}
            diff={diff}
            sections={diff.changeSections ?? null}
            enableFileDrag={enableFileDrag}
          />
        )
      ) : !sectionView && diff.changeSections ? (
        diff.changeSections.map((section) => (
          <section
            key={section.kind}
            data-ui={`${section.kind}-changes`}
            className="space-y-1"
          >
            <div className="flex items-center justify-between gap-2 px-1">
              <h3 className="text-xs font-medium text-foreground">
                {t(`changesView.sections.${section.kind}.title`, {
                  total: section.files.length,
                })}
              </h3>
              {section.kind === 'unstaged' && section.files.length > 0 && (
                <div className="flex items-center gap-1">
                  {onDiscardAll && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-ui="discard-all-changes"
                      disabled={indexBusy}
                      onClick={onDiscardAll}
                    >
                      {t('changesView.discardAll')}
                    </Button>
                  )}
                  {onStageAll && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-ui="stage-all-changes"
                      disabled={indexBusy}
                      onClick={onStageAll}
                    >
                      {t('changesView.stageAll')}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {section.files.length ? (
              <ChangesView
                diff={{
                  ...diff,
                  files: section.files,
                  patch: section.patch,
                  changeSections: undefined,
                  blockers: undefined,
                }}
                isLoading={false}
                enableFileDrag={enableFileDrag}
                onIndexAction={
                  section.kind === 'committed' ? undefined : onIndexAction
                }
                onDiscard={section.kind === 'unstaged' ? onDiscard : undefined}
                indexAction={
                  section.kind === 'staged'
                    ? 'unstage'
                    : section.kind === 'unstaged'
                      ? 'stage'
                      : undefined
                }
                pendingIndexPath={pendingIndexPath}
                pendingDiscardPath={pendingDiscardPath}
                indexBusy={indexBusy}
                sectionView
              />
            ) : (
              <p className="text-[11px] text-muted-foreground px-1">
                {t(`changesView.sections.${section.kind}.empty`)}
              </p>
            )}
          </section>
        ))
      ) : (
        <div className="space-y-2">
          {renderedFiles.map((file, i) => {
            const name =
              file.name || t('changesView.unnamedFile', { number: i + 1 });
            const canDrag =
              enableFileDrag && !!file.name && file.source === 'task';
            const key = `${file.source}-${name}-${i}`;
            const isOpen = expanded.has(key);
            const changeTypeLabel = t(
              `changesView.changeType.${file.changeType}`,
            );
            const stat =
              file.source === 'default-checkout-blocker'
                ? blockerStatByPath.get(name)
                : taskStatByPath.get(name);
            const repository =
              file.source === 'task' ? repositoryByPath.get(name) : undefined;
            const previousRepository =
              i > 0 && renderedFiles[i - 1].source === 'task'
                ? repositoryByPath.get(renderedFiles[i - 1].name)?.name
                : undefined;
            const showRepositoryHeading =
              file.source === 'task' &&
              (diff.repositories?.length ?? 0) > 0 &&
              (i === 0 || repository?.name !== previousRepository);
            const isImg = /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(name);
            const parsed =
              isOpen && file.body ? parseDiff(file.body)[0] : undefined;
            return (
              <Fragment key={key}>
                {showRepositoryHeading && (
                  <div className="flex items-center gap-1.5 px-1 pt-2 text-[11px] text-muted-foreground">
                    <Package className="size-3" />
                    <span className="font-medium text-foreground">
                      {repository?.name ?? t('changesView.mainRepository')}
                    </span>
                    {repository && (
                      <span className="font-mono opacity-70">
                        {repository.branch} vs {repository.base}
                      </span>
                    )}
                  </div>
                )}
                <div
                  className="rounded-lg border border-border overflow-hidden"
                  data-ui="changed-file-row"
                  data-file-path={name}
                >
                  <div className="flex items-center bg-muted/50">
                    <button
                      data-ui="changed-file"
                      data-file-path={name}
                      data-change-type={file.changeType}
                      data-change-source={file.source}
                      data-link-target={file.linkTarget}
                      data-git-status={file.status}
                      draggable={canDrag}
                      onClick={() => toggle(key)}
                      onDragStart={(event) => {
                        if (!canDrag) return;
                        event.dataTransfer.setData(FILE_DRAG_TYPE, file.name);
                        event.dataTransfer.setData(
                          'text/plain',
                          `@${file.name}`,
                        );
                        event.dataTransfer.effectAllowed = 'copy';
                      }}
                      className={cn(
                        'min-w-0 flex-1 flex items-center gap-1.5 px-3 py-1.5 hover:bg-muted text-xs font-mono text-left',
                        canDrag && 'cursor-grab active:cursor-grabbing',
                      )}
                      title={canDrag ? t('changesView.dragHint') : undefined}
                    >
                      <ChevronRight
                        className={`size-3 shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                      />
                      {file.changeType === 'symlink' ? (
                        <Link className="size-3 shrink-0" />
                      ) : isImg ? (
                        <ImageIcon className="size-3 shrink-0" />
                      ) : (
                        <FileText className="size-3 shrink-0" />
                      )}
                      <span className="truncate flex-1">{name}</span>
                      {file.linkTarget !== undefined && (
                        <span
                          className="truncate text-muted-foreground"
                          title={file.linkTarget}
                        >
                          → {file.linkTarget}
                        </span>
                      )}
                      {file.source === 'default-checkout-blocker' && (
                        // Translucent amber fill reads on both themes; only the text tone is theme-swapped.
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 font-sans text-[10px] text-amber-700 dark:text-amber-400">
                          {t('changesView.defaultCheckout')}
                        </span>
                      )}
                      <span
                        className={`cb-change-type cb-change-type-${file.changeType}`}
                      >
                        {changeTypeLabel}
                      </span>
                      {stat && (
                        <span className="shrink-0 flex items-center gap-1.5">
                          <span className="text-green-700 dark:text-green-400">
                            +{stat.additions}
                          </span>
                          <span className="text-red-600 dark:text-red-400">
                            -{stat.deletions}
                          </span>
                        </span>
                      )}
                    </button>
                    {file.source === 'task' &&
                      onDiscard &&
                      indexAction === 'stage' && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-destructive hover:text-destructive"
                          data-ui="git-discard-action"
                          data-file-path={name}
                          aria-label={t('changesView.discardChanges')}
                          disabled={indexBusy}
                          onClick={() => onDiscard(name)}
                        >
                          {pendingDiscardPath === name ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            t('changesView.discard')
                          )}
                        </Button>
                      )}
                    {file.source === 'task' && onIndexAction && indexAction && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="shrink-0 mr-1"
                        data-ui="git-index-action"
                        data-file-path={name}
                        disabled={indexBusy}
                        onClick={() =>
                          onIndexAction(name, indexAction, file.previousName)
                        }
                      >
                        {pendingIndexPath === name ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : indexAction === 'unstage' ? (
                          t('changesView.unstage')
                        ) : (
                          t('changesView.stage')
                        )}
                      </Button>
                    )}
                  </div>
                  {isOpen && (
                    <div className="overflow-x-auto">
                      {parsed && parsed.hunks?.length ? (
                        <Diff
                          viewType="unified"
                          diffType={parsed.type}
                          hunks={parsed.hunks}
                        >
                          {(hunks: any[]) =>
                            hunks.map((hunk) => (
                              <Hunk key={hunk.content} hunk={hunk} />
                            ))
                          }
                        </Diff>
                      ) : (
                        <pre className="text-[11px] leading-relaxed px-3 py-2 whitespace-pre-wrap break-all text-muted-foreground">
                          {file.renderError ||
                            file.body ||
                            t('changesView.noVisualPatch')}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              </Fragment>
            );
          })}
        </div>
      )}
      {linkedRepositories.length > 0 &&
        linkedRepositories.map((repository) => {
          if (block && repository.changeSections) {
            return (
              <RepositoryChangesBlock
                key={repository.path}
                block={block}
                diff={diff}
                sections={repository.changeSections}
                repository={repository}
                enableFileDrag={enableFileDrag}
              />
            );
          }
          if (block) {
            // The chat shows this repository's block, but its index sections
            // could not be read: same block, still read-only.
            return (
              <ReadOnlyLinkedRepositoryBlock
                key={repository.path}
                block={block}
                diff={diff}
                repository={repository}
              />
            );
          }
          return (
            <section
              key={repository.path}
              data-ui="linked-repository-changes"
              data-repository={repository.name}
              className="space-y-1"
            >
              <div className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
                <Package className="size-3" />
                <span className="font-medium text-foreground">
                  {repository.name}
                </span>
                <span className="font-mono opacity-70">
                  {repository.branch}
                </span>
                {!!repository.ahead && (
                  <span className="text-amber-700 dark:text-amber-500">
                    {t('changesView.repositoryNotPushed', {
                      count: repository.ahead,
                    })}
                  </span>
                )}
              </div>
              {repository.files.length > 0 && (
                // Read-only: no stage, discard or drag handlers reach these rows.
                <ChangesView
                  diff={{
                    ...diff,
                    files: repository.files,
                    patch: repository.patch,
                    changeSections: undefined,
                    blockers: undefined,
                    repositories: undefined,
                  }}
                  isLoading={false}
                  sectionView
                />
              )}
            </section>
          );
        })}
    </div>
  );
}

/**
 * A nested repository of a chat whose index sections could not be read:
 * heading, the same sync row as the project's in a main-checkout chat (a
 * worktree chat has none), and its read-only file list (or a one-line
 * "no changes" text when it is clean).
 */
function ReadOnlyLinkedRepositoryBlock({
  block,
  diff,
  repository,
}: {
  block: ChangesBlockContext;
  diff: ConversationDiff;
  repository: LinkedRepositoryDiff;
}) {
  const { t } = useTranslation('workspace-tabs');
  const isWorktree = diff.scope === 'worktree';
  const [syncRefreshKey, setSyncRefreshKey] = useState(0);
  const onChanged = () => {
    setSyncRefreshKey((n) => n + 1);
    block.onChanged();
  };
  const statusQuery = useDefaultBranchSyncStatus(
    block.project_id,
    repository.path,
    syncRefreshKey,
    !isWorktree,
  );
  // The hook's unpushed-commits count is only meaningful before the first
  // fetch of this repository.
  const showNotPushed = !isWorktree && statusQuery.data?.fetched === false;
  return (
    <section
      data-ui="linked-repository-changes"
      data-repository={repository.name}
      className="space-y-1"
    >
      <div className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
        <Package className="size-3" />
        <span className="font-medium text-foreground">{repository.name}</span>
        <span className="font-mono opacity-70">{repository.branch}</span>
        {showNotPushed && !!repository.ahead && (
          <span className="text-amber-700 dark:text-amber-500">
            {t('changesView.repositoryNotPushed', { count: repository.ahead })}
          </span>
        )}
      </div>
      {!isWorktree && (
        <DefaultBranchSync
          project_id={block.project_id}
          scope={diff.scope}
          repository={{ path: repository.path, name: repository.name }}
          refreshKey={syncRefreshKey}
          onPulled={onChanged}
        />
      )}
      {repository.files.length > 0 ? (
        // Read-only: no stage, discard or drag handlers reach these rows.
        <ChangesView
          diff={{
            ...diff,
            files: repository.files,
            patch: repository.patch,
            changeSections: undefined,
            blockers: undefined,
            repositories: undefined,
          }}
          isLoading={false}
          sectionView
        />
      ) : (
        <p
          className="px-1 text-[11px] text-muted-foreground"
          data-ui="linked-repository-no-changes"
        >
          {t('changesView.repositoryNoChanges')}
        </p>
      )}
    </section>
  );
}
