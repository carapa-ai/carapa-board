import { FieldTrigger, Select, SelectItem } from '@/components/ui/select';
import type { MarkdownFileOpenHandler } from '@/lib/project-file-links';
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
  memo,
  useId,
  lazy,
  Suspense,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useSmartScroll } from '@/hooks/use-smart-scroll';
import {
  PreviousTranscriptLayer,
  useTranscriptRevealGate,
} from '@/components/chat/transcript-reveal-gate';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { SearchInput } from '@/components/ui/search-input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Square,
  Trash2,
  Save,
  Send,
  Loader2,
  Timer,
  GitFork,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Copy,
  Check,
  Link as LinkIcon,
  X,
  Archive,
  ArchiveRestore,
  Filter,
  Pencil,
  RefreshCw,
  FolderInput,
  SkipForward,
  MessageCircle,
  Sparkles,
  Paperclip,
  Ellipsis,
  AlarmClockOff,
  AlertCircle,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useStore } from '@/store';
import { resolveTaskPhase } from '@/lib/task-phase';
import { BackgroundTasksPanel } from '@/components/background-tasks-panel';
import { useTasks } from '@/hooks/use-tasks';
import { useProjects } from '@/hooks/use-projects';
import { showsChangesTab } from '@/lib/project-code';
import {
  useUpdateTask,
  useDeleteTask,
  useStopTask,
  useExecuteTask,
  useForkTask,
  useMoveTaskToProject,
  useMoveTask,
  useMergingTasks,
} from '@/hooks/use-task-mutations';
import {
  cn,
  formatRelativeTime,
  formatDuration,
  copyToClipboard,
} from '@/lib/utils';
import {
  getEffectiveProjectStages,
  getActiveExecutionStages,
  findStage,
  getInitialStage,
  getActiveStage,
  sortTasksForStage,
} from '@/lib/stages';
import { useElapsedTime } from '@/hooks/use-elapsed-time';
import { useMediaQuery } from '@/hooks/use-media-query';
import { TaskStageDurationSummary } from './task-stage-duration-summary';
import { TaskAiDescriptionPanel } from './task-ai-description-panel';
import { TaskRecordingLoading } from './task-recording-loading';
import {
  TaskReviewChips,
  TaskReviewTestingSummary,
} from './task-review-testing-summary';
import {
  fetchTaskOutput,
  fetchTaskMessages,
  fetchTaskRuns,
  updateTaskStageComment,
  fetchTaskRecordings,
  deleteTaskRecordings,
  getTaskDiff,
  getTaskDefaultBranch,
  mergeTaskDefaultBranch,
  ApiError,
  fetchTask,
  fetchTaskExternalIssue,
  syncTaskExternalIssue,
  sendTaskMessage,
  uploadAttachment,
  fetchRuntimeCatalog,
  createConversation,
  answerTaskCodexUserInput,
  getActiveRunLocation,
  stopTaskBackgroundTask,
  type TaskMessagesPage,
  type TaskOutputPage,
  type TaskRecording,
} from '@/lib/api';
import { taskChatConversationOptions, taskChatDraft } from '@/lib/task-chat';
import { RuntimePicker } from '@/components/chat/runtime-picker';
import { RuntimeStageScope } from '@/components/board/runtime-stage-scope';
import { AbComparisonPanel } from '@/components/board/ab-comparison-panel';
import { AbVariantSelect } from '@/components/board/ab-variant-select';
import {
  CoStageSelect,
  coStagesPayload,
  taskCoStages,
} from '@/components/board/co-stage-select';
import {
  abVariantsPayload,
  stageVariantPayload,
  taskVariantSelection,
  isAbParent,
  projectVariantSuffixes,
  sameVariantSelection,
  taskAbForkCommit,
  taskAbParentId,
  taskAbVariants,
  taskStageVariant,
  variantLabel,
} from '@/lib/ab';
import { ProjectPicker } from '@/components/layout/project-picker';
import type { RuntimeSelection } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  useQuery,
  useInfiniteQuery,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import type {
  StageDefinition,
  Task,
  TaskMessage,
  TaskRunLog,
  TaskRunStageDuration,
  ConversationDiff,
} from '@/types';
import {
  RunHistoryEntryHeader,
  TaskRunHistoryEntryFrame,
  TaskRunReviewScore,
  runHistoryStatus,
} from './task-run-history-entry';
import { ChangesView } from '@/components/chat/changes-view';
import {
  ChunkedMarkdownContent,
  MarkdownContent,
} from '@/components/markdown-content-lazy';
import type {
  QuestionAnswerValue,
  QuestionSubmission,
} from '@/components/markdown-content';
import { codexQuestionRequestId } from '@/lib/question-form';
import {
  createTaskOutputWindow,
  extractTaskVerdicts,
  hideTestingVerdictOutputEntries,
  mergeTaskOutputWindow,
  taskOutputWindowChunks,
  taskOutputWindowGaps,
  type TaskOutputGap,
  type TaskOutputWindowEntry,
  isDuplicateTestingFollowUp,
  reviewVerdictTone,
  isHiddenTaskMessage,
  isSupersededRunDivider,
  shouldDeferTaskMessage,
  STOPPED_BY_USER_MSG,
  streamAlreadySaved,
} from '@/lib/task-message-rendering';
import { usePasteAttachments } from '@/hooks/use-paste-attachments';
import { AttachmentChips } from '@/components/attachment-chips';
import { ChatMessageBubble } from '@/components/chat/chat-message-bubble';
import { ChatJumpToLatest } from '@/components/chat/chat-jump-to-latest';
import {
  composerCardClassName,
  composerFooterClassName,
  composerFooterIconButtonClassName,
  composerHintClassName,
  composerPillClassName,
  composerSendButtonClassName,
  composerStopButtonClassName,
  composerTextareaClassName,
} from '@/components/chat/composer-styles';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { appendUploadedAttachments } from '@/lib/attachment-description';
import { confirmAction } from '@/components/confirm-dialog';
import { uiLocale } from '@/lib/i18n';

/**
 * No-period form of the stop sentinel (the trailing-period transcript form
 * is STOPPED_BY_USER_MSG from '@/lib/task-message-rendering'). Both mark the
 * same user-stop event; the UI renders it once, inline at the chronological
 * stop position, instead of also showing the bottom error banner (which
 * would duplicate it after any follow-up prompt).
 */
const STOPPED_BY_USER_ERROR = 'Stopped by user';

/** Background commands/agents the task's agent is still waiting on after its reply. */
function TaskBackgroundTasks({
  projectId,
  taskId,
}: {
  projectId: string;
  taskId: string;
}) {
  const tasks = useStore((s) => s.backgroundTasksByTask[taskId]);
  return (
    <BackgroundTasksPanel
      tasks={tasks}
      onStop={(backgroundTaskId) =>
        stopTaskBackgroundTask(projectId, taskId, backgroundTaskId)
      }
    />
  );
}

interface PersistentStageNoteProps {
  projectId: string;
  taskId: string;
  stageId: string;
  stageTitle: string;
  content: string;
  updatedAt: string;
}

const PersistentStageNote = memo(function PersistentStageNote({
  projectId,
  taskId,
  stageId,
  stageTitle,
  content,
  updatedAt,
}: PersistentStageNoteProps) {
  const { t } = useTranslation('task-detail');
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(content);

  useEffect(() => {
    if (!isEditing) setDraft(content);
  }, [content, isEditing]);

  const updateCommentMutation = useMutation({
    mutationFn: (nextContent: string) =>
      updateTaskStageComment(projectId, taskId, stageId, nextContent),
    onSuccess: (_data, nextContent) => {
      setIsEditing(false);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.runs.all(projectId, taskId),
      });
      toast.success(
        nextContent.trim() ? t('stageNote.updated') : t('stageNote.cleared'),
      );
    },
    onError: () => toast.error(t('stageNote.updateError')),
  });

  const cancelEditing = () => {
    setDraft(content);
    setIsEditing(false);
  };

  return (
    <div
      className="p-3 space-y-2"
      data-ui="persistent-stage-note"
      data-task-id={taskId}
      data-stage-id={stageId}
    >
      <div className="flex items-center justify-between gap-2">
        <Badge
          variant="outline"
          className="text-[9px] px-1 py-0 h-4"
          title={t('stageId', { id: stageId })}
        >
          {stageTitle}
        </Badge>
        <div className="flex items-center gap-2">
          <span
            className="text-[10px] text-muted-foreground"
            title={new Date(updatedAt).toLocaleString(uiLocale())}
          >
            {t('stageNote.updatedAgo', {
              time: formatRelativeTime(updatedAt),
            })}
          </span>
          {!isEditing && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-6"
              aria-label={t('stageNote.editLabel', { stage: stageTitle })}
              onClick={() => setIsEditing(true)}
            >
              <Pencil className="size-3" />
            </Button>
          )}
        </div>
      </div>
      {isEditing ? (
        <div className="space-y-2" data-ui="persistent-stage-note-editor">
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={4000}
            rows={4}
            className="resize-y"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={cancelEditing}
              disabled={updateCommentMutation.isPending}
            >
              {t('common:cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => updateCommentMutation.mutate(draft)}
              disabled={
                updateCommentMutation.isPending || draft.trim() === content
              }
            >
              {updateCommentMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              {draft.trim() ? t('common:save') : t('stageNote.clear')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-foreground/90 whitespace-pre-wrap break-words">
          {content}
        </p>
      )}
    </div>
  );
});

interface PersistentStageNoteAdderProps {
  projectId: string;
  taskId: string;
  stages: { id: string; title: string }[];
  onSaved: () => void;
}

function PersistentStageNoteAdder({
  projectId,
  taskId,
  stages,
  onSaved,
}: PersistentStageNoteAdderProps) {
  const { t } = useTranslation('task-detail');
  const queryClient = useQueryClient();
  const [stageId, setStageId] = useState(stages[0]?.id ?? '');
  const [content, setContent] = useState('');
  useEffect(() => {
    setStageId((current) =>
      stages.some((stage) => stage.id === current)
        ? current
        : (stages[0]?.id ?? ''),
    );
  }, [stages]);
  const mutation = useMutation({
    mutationFn: () =>
      updateTaskStageComment(projectId, taskId, stageId, content),
    onSuccess: () => {
      setContent('');
      onSaved();
      void queryClient.invalidateQueries({
        queryKey: queryKeys.runs.all(projectId, taskId),
      });
      toast.success(t('stageNote.saved'));
    },
    onError: () => toast.error(t('stageNote.saveError')),
  });

  return (
    <form
      className="space-y-2 rounded-lg border border-dashed p-3"
      data-ui="persistent-stage-note-add-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (stageId && content.trim()) mutation.mutate();
      }}
    >
      <label className="sr-only" htmlFor="persistent-stage-note-stage">
        {t('stageNote.stageForNew')}
      </label>
      <Select
        compact
        id="persistent-stage-note-stage"
        data-ui="persistent-stage-note-stage-picker"
        value={stageId}
        onValueChange={(nextValue) => setStageId(nextValue)}
        className="w-full"
        disabled={mutation.isPending}
      >
        {stages.map((stage) => (
          <SelectItem key={stage.id} value={stage.id}>
            {stage.title}
          </SelectItem>
        ))}
      </Select>
      <label className="sr-only" htmlFor="persistent-stage-note-content">
        {t('stageNote.label')}
      </label>
      <Textarea
        id="persistent-stage-note-content"
        data-ui="persistent-stage-note-content"
        value={content}
        onChange={(event) => setContent(event.target.value)}
        maxLength={4000}
        rows={4}
        placeholder={t('stageNote.placeholder')}
        className="resize-y"
        disabled={mutation.isPending}
        autoFocus
      />
      {mutation.isError && (
        <p
          className="text-xs text-destructive"
          data-ui="persistent-stage-note-error"
        >
          {t('stageNote.saveError')}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onSaved}
          disabled={mutation.isPending}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={mutation.isPending || !stageId || !content.trim()}
        >
          {mutation.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Save className="size-3.5" />
          )}
          {t('stageNote.save')}
        </Button>
      </div>
    </form>
  );
}

interface HeaderDirty {
  title: boolean;
  runtime: boolean;
  dependsOn: boolean;
  skipStages: boolean;
  abVariants: boolean;
  coStages: boolean;
}

interface HeaderEditValues {
  title: string;
  runtime: RuntimeSelection | null;
  /** Stage the override is limited to; null when it applies to all stages. */
  runtimeStage: string | null;
  dependsOn: string[];
  skipStages: string[];
  abVariants: string[];
  coStages: string[];
  coStageOptions: string[];
}

/**
 * Clears the dirty flag of each sent field, unless the user changed that field
 * again after the save started (its latest value no longer matches what was sent).
 * Runtime and its stage share one flag, so it clears only when neither changed
 * since `submitted`, the edit values captured when the save started.
 */
function clearSentHeaderDirty(
  dirty: HeaderDirty,
  updates: Record<string, any>,
  current: HeaderEditValues,
  submitted: HeaderEditValues,
) {
  if ('title' in updates && updates.title === current.title.trim())
    dirty.title = false;
  if (
    ('runtimeSelection' in updates || 'runtimeSelectionStage' in updates) &&
    JSON.stringify(submitted.runtime) === JSON.stringify(current.runtime) &&
    submitted.runtimeStage === current.runtimeStage
  )
    dirty.runtime = false;
  if (
    'depends_on_ids' in updates &&
    JSON.stringify(updates.depends_on_ids) === JSON.stringify(current.dependsOn)
  )
    dirty.dependsOn = false;
  if (
    'skip_stages' in updates &&
    JSON.stringify([...updates.skip_stages].sort()) ===
      JSON.stringify([...current.skipStages].sort())
  )
    dirty.skipStages = false;
  const sentAbVariants = 'abVariants' in updates;
  const sentStageVariant = 'stageVariant' in updates;
  if (
    (sentAbVariants || sentStageVariant) &&
    (!sentAbVariants ||
      JSON.stringify(updates.abVariants) ===
        JSON.stringify(abVariantsPayload(current.abVariants))) &&
    (!sentStageVariant ||
      updates.stageVariant === stageVariantPayload(current.abVariants))
  )
    dirty.abVariants = false;
  if (
    'coStages' in updates &&
    JSON.stringify(updates.coStages) ===
      JSON.stringify(coStagesPayload(current.coStages, current.coStageOptions))
  )
    dirty.coStages = false;
}

const NO_HEADER_DIRTY: HeaderDirty = {
  title: false,
  runtime: false,
  dependsOn: false,
  skipStages: false,
  abVariants: false,
  coStages: false,
};

const HEADER_FIELD_KEYS: Record<keyof HeaderDirty, (keyof HeaderEditValues)[]> =
  {
    title: ['title'],
    runtime: ['runtime', 'runtimeStage'],
    dependsOn: ['dependsOn'],
    skipStages: ['skipStages'],
    abVariants: ['abVariants'],
    coStages: ['coStages'],
  };

const HEADER_FIELDS = Object.keys(HEADER_FIELD_KEYS) as (keyof HeaderDirty)[];

function sameHeaderField(
  field: keyof HeaderDirty,
  a: HeaderEditValues,
  b: HeaderEditValues,
): boolean {
  return HEADER_FIELD_KEYS[field].every(
    (key) => JSON.stringify(a[key]) === JSON.stringify(b[key]),
  );
}

/** The stored value of one header field, as edit values. */
function serverHeaderValues(
  task: Task,
  field: keyof HeaderDirty,
): Partial<HeaderEditValues> {
  switch (field) {
    case 'title':
      return { title: task.title };
    case 'runtime':
      return {
        runtime: task.runtimeSelection ?? null,
        runtimeStage: task.runtimeSelectionStage ?? null,
      };
    case 'dependsOn':
      return { dependsOn: task.depends_on_ids ?? [] };
    case 'skipStages':
      return { skipStages: task.skip_stages ?? [] };
    case 'abVariants':
      return { abVariants: taskVariantSelection(task) };
    case 'coStages':
      return { coStages: taskCoStages(task) };
  }
}

/** PATCH body for the dirty header fields whose edit value differs from `task`. */
function buildHeaderUpdatesFor(
  task: Task,
  values: HeaderEditValues,
  dirty: HeaderDirty,
): Record<string, any> {
  const updates: Record<string, any> = {};
  if (dirty.title && values.title.trim() !== task.title)
    updates.title = values.title.trim();
  if (dirty.runtime) {
    if (
      JSON.stringify(values.runtime) !==
      JSON.stringify(task.runtimeSelection ?? null)
    )
      updates.runtimeSelection = values.runtime;
    // Only a changed stage is sent, so saving a row whose stage was later
    // removed is not rejected.
    const nextRuntimeStage = values.runtime ? values.runtimeStage : null;
    if (nextRuntimeStage !== (task.runtimeSelectionStage ?? null))
      updates.runtimeSelectionStage = nextRuntimeStage;
  }

  // Order-insensitive; the full edited list is sent so hidden entries are
  // never dropped.
  if (
    dirty.dependsOn &&
    JSON.stringify([...(task.depends_on_ids ?? [])].sort()) !==
      JSON.stringify([...values.dependsOn].sort())
  ) {
    updates.depends_on_ids = values.dependsOn;
  }

  // Backend treats null / [] as "no skipping"; always send the array
  // (possibly empty) and let the server normalize: what you see is what's saved.
  if (
    dirty.skipStages &&
    JSON.stringify([...(task.skip_stages ?? [])].sort()) !==
      JSON.stringify([...values.skipStages].sort())
  ) {
    updates.skip_stages = values.skipStages;
  }

  // Two or more variants are an experiment, exactly one non-A variant runs
  // the card on that stage alternative, anything else is a base task. Never
  // both fields: a field that changes is sent, so the other one is cleared.
  if (dirty.abVariants) {
    const nextAbVariants = abVariantsPayload(values.abVariants);
    const nextStageVariant = stageVariantPayload(values.abVariants);
    if (!sameVariantSelection(nextAbVariants ?? [], taskAbVariants(task))) {
      updates.abVariants = nextAbVariants;
    }
    if (nextStageVariant !== taskStageVariant(task)) {
      updates.stageVariant = nextStageVariant;
    }
  }

  // Send the extras in pipeline order; an empty list clears them.
  const nextCoStages = coStagesPayload(values.coStages, values.coStageOptions);
  if (
    dirty.coStages &&
    JSON.stringify(nextCoStages) !==
      JSON.stringify(coStagesPayload(taskCoStages(task), values.coStageOptions))
  ) {
    updates.coStages = nextCoStages;
  }

  return updates;
}

/** Rough token estimate: ~4 chars per token */
function estimateTokens(text: string): number {
  return Math.max(1, Math.round(text.length / 4));
}

/** Format a token count compactly: 1234 → "1.2k", 42 → "42" */
function fmtTok(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString();
}

/** Context window limit (tokens) for a given model name, or null if unknown. */
function getContextWindowLimit(
  model: string | null | undefined,
): number | null {
  if (!model) return null;
  const m = model.toLowerCase();
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-4')) return 128_000;
  if (m.includes('o1') || m.includes('o3')) return 200_000;
  if (m.includes('gemini')) return 1_000_000;
  return null;
}

/** Shorten a model name for badge display. */
function shortModel(model: string): string {
  return model
    .replace(/^claude-/, '')
    .replace(/^(models\/)?gemini-/, 'gemini-')
    .replace(/-\d{8}$/, ''); // strip date suffix like -20241022
}

/** Format context window usage: "ctx 52k/200k (26%)" */
function fmtCtx(tok: number, model: string | null | undefined): string {
  const limit = getContextWindowLimit(model);
  if (!limit) return `ctx ${fmtTok(tok)}`;
  return `ctx ${fmtTok(tok)}/${fmtTok(limit)} (${Math.round((tok / limit) * 100)}%)`;
}

/** Exact context window usage: "52,345 / 200,000 (26%)". */
function contextText(tok: number, model: string | null | undefined): string {
  const limit = getContextWindowLimit(model);
  if (!limit) return tok.toLocaleString();
  return `${tok.toLocaleString()} / ${limit.toLocaleString()} (${Math.round((tok / limit) * 100)}%)`;
}

/**
 * Resolve which execution path produced a run. The two paths have very
 * different prompt-cache semantics:
 *
 *   - **Direct LLM** (`agent_cmd` starts with `llm:`) — the board
 *     assembles the full system prompt itself and calls the model
 *     directly. When the backend is Anthropic, the board's
 *     `prompt-cache.ts` injects `cache_control` markers via
 *     `extra_body.system` so the Anthropic prompt cache can hit on
 *     the stable prefix. We treat the cache hit % as "our
 *     optimization at work" for this path.
 *
 *   - **Sandbox (CLI agent)** (everything else — `claude`, `codex`,
 *     `opencode`, etc.) — the CLI runs in the repo folder, the board
 *     injects only a minimal system prompt, and the CLI does its own
 *     tool discovery and its own API call to the model. Any cache
 *     stats the run reports are from the CLI's underlying call, NOT
 *     from anything the board set up. Showing them as "our cache
 *     hit" would be misleading.
 *
 * `isAnthropic` is a client-side heuristic that uses the model name
 * (any string containing `claude`, case-insensitive). It's accurate
 * for every real configuration: when the user picks `llm:claude-*`
 * in board_agents.jsonc, the model string is `claude-…` regardless
 * of whether the actual baseUrl is `api.anthropic.com` directly,
 * the api-relay, or any other Anthropic-compatible proxy.
 */
function getRunPath(run: TaskRunLog | null | undefined): {
  isDirectLlm: boolean;
  isAnthropic: boolean;
  cacheControlActive: boolean;
  label: 'Direct LLM' | 'CLI';
} {
  if (!run) {
    return {
      isDirectLlm: false,
      isAnthropic: false,
      cacheControlActive: false,
      label: 'CLI',
    };
  }
  const isDirectLlm = (run.agent_name ?? '').startsWith('llm:');
  // `model` is the configured model id, `model_name` is what the
  // agent reported in its own output. Either is a reliable proxy for
  // "is this Claude" — Claude model ids always start with `claude-`.
  const modelStr = `${run.model ?? ''} ${run.model_name ?? ''}`.toLowerCase();
  const isAnthropic = modelStr.includes('claude');
  return {
    isDirectLlm,
    isAnthropic,
    cacheControlActive: isDirectLlm && isAnthropic,
    label: isDirectLlm ? 'Direct LLM' : 'CLI',
  };
}

/**
 * Cache hit rate for a run, expressed as a 0–100 integer.
 *
 * The denominator is the total "cacheable input" — everything that
 * could in principle have been served from the cache. Anthropic
 * reports three input-side numbers per request:
 *
 *   - `tok_input`         — fresh tokens charged at full price
 *   - `tok_cache_write`   — tokens written into the cache this turn
 *                          (1.25× input price, then ~10× cheaper for
 *                          subsequent reads of the same region)
 *   - `tok_cache_read`    — tokens served from the cache this turn
 *                          (~10% of the equivalent input price)
 *
 * The "true" cache hit rate, the one the user actually pays against,
 * is `cache_read / (cache_read + cache_write + input)`. The CLI
 * agents (claude / codex / opencode) emit the same fields in their
 * stream-json output, so the same formula applies on both paths —
 * the only difference is the UI's interpretation (see `getRunPath`).
 *
 * Returns `null` when there is no cacheable input at all (denominator
 * is 0) so the caller can hide the badge instead of showing `NaN%`
 * or `100%` on a run that didn't touch the cache layer.
 */
function getCacheHitPct(run: TaskRunLog | null | undefined): number | null {
  if (!run) return null;
  const read = run.tok_cache_read ?? 0;
  const write = run.tok_cache_write ?? 0;
  const fresh = run.tok_input ?? 0;
  const denom = read + write + fresh;
  if (denom <= 0) return null;
  return Math.round((read / denom) * 100);
}

interface RunDividerProps {
  runId: string;
  runNumber: number;
  runLog: TaskRunLog | null;
  stageTitle?: string | null;
  created_at: string;
  agent_name?: string | null;
  model_name?: string | null;
  highlighted: boolean;
}

/**
 * Visual separator rendered between runs in the task chat. Backed by a
 * run_start transcript marker (entry_type='run_start', run_id set). The run's
 * live status/duration/tokens are joined from the Runs-tab data by run_id; the
 * marker itself carries agent/model/time as a fallback for old or forked data.
 */
/** Matches Tailwind's `lg` breakpoint, where the properties sidebar appears. */
const DESKTOP_LAYOUT_QUERY = '(min-width: 1024px)';

/** localStorage key holding the desktop properties sidebar collapse state. */
const PROPERTIES_COLLAPSED_KEY = 'taskDetailPropertiesCollapsed';

/** Stored sidebar collapse preference; expanded when absent or unreadable. */
function readPropertiesCollapsed(): boolean {
  try {
    return window.localStorage.getItem(PROPERTIES_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function persistPropertiesCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(
      PROPERTIES_COLLAPSED_KEY,
      collapsed ? '1' : '0',
    );
  } catch {
    /* storage unavailable; the toggle still works for this dialog */
  }
}

const propertyHeadingClassName =
  'text-xs font-semibold uppercase tracking-wider text-muted-foreground';

/**
 * A labelled group of task properties. With `onOpenChange` the heading becomes
 * a disclosure button and the content is only mounted while open.
 */
function PropertySection({
  dataSection,
  title,
  open,
  onOpenChange,
  children,
}: {
  dataSection: string;
  title: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const bodyId = useId();
  const expanded = onOpenChange === undefined || open === true;
  return (
    <section
      data-ui="task-property-section"
      data-section={dataSection}
      aria-labelledby={headingId}
      className="min-w-0 space-y-2"
    >
      <h3 id={headingId} className={propertyHeadingClassName}>
        {onOpenChange ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? bodyId : undefined}
            onClick={() => onOpenChange(!expanded)}
            className="flex w-full items-center gap-1 rounded text-left uppercase tracking-wider hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                'size-3 shrink-0 transition-transform',
                expanded && 'rotate-90',
              )}
            />
            {title}
          </button>
        ) : (
          title
        )}
      </h3>
      {expanded && (
        <div id={bodyId} className="min-w-0 space-y-2">
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * Compact run telemetry: cost, tool calls and cache hit rate, with every
 * token/cache/context figure of the latest run in a popover.
 */
function TaskUsageSummary({
  lastRun,
  hasMessages,
  estimatedTokens,
  totalCostUsd,
}: {
  lastRun: TaskRunLog | null;
  hasMessages: boolean;
  estimatedTokens: number;
  totalCostUsd: number | null;
}) {
  const { t } = useTranslation('task-detail');
  if (!hasMessages) return null;
  if (!lastRun || (lastRun.tok_output == null && lastRun.tok_total == null)) {
    return (
      <Tooltip content={t('usage.estimatedTitle')}>
        <span
          data-ui="task-usage-summary"
          className="inline-block text-xs tabular-nums text-muted-foreground"
        >
          {t('usage.approxTokens', {
            count: estimatedTokens,
            tokens: estimatedTokens.toLocaleString(),
          })}
        </span>
      </Tooltip>
    );
  }

  const hasBreakdown = lastRun.tok_output != null;
  const path = getRunPath(lastRun);
  const pct = getCacheHitPct(lastRun);
  const hasCache =
    (lastRun.tok_cache_read ?? 0) > 0 || (lastRun.tok_cache_write ?? 0) > 0;
  const parts: string[] = [];
  if (totalCostUsd != null) parts.push(`$${totalCostUsd.toFixed(4)}`);
  if (lastRun.tool_usage_count != null)
    parts.push(t('usage.calls', { count: lastRun.tool_usage_count }));
  if (pct !== null) parts.push(t('usage.cachePct', { pct }));
  if (parts.length === 0)
    parts.push(
      hasBreakdown
        ? t('usage.out', { tokens: fmtTok(lastRun.tok_output ?? 0) })
        : t('usage.approxTokens', {
            count: lastRun.tok_total ?? 0,
            tokens: fmtTok(lastRun.tok_total ?? 0),
          }),
    );

  const rows: Array<[string, string]> = [];
  if (hasBreakdown) {
    rows.push([
      t('usage.labels.output'),
      (lastRun.tok_output ?? 0).toLocaleString(),
    ]);
    if (lastRun.tok_input != null)
      rows.push([
        t('usage.labels.cumulativeInput'),
        lastRun.tok_input.toLocaleString(),
      ]);
    if (hasCache) {
      rows.push([
        t('usage.labels.cacheWrite'),
        (lastRun.tok_cache_write ?? 0).toLocaleString(),
      ]);
      rows.push([
        t('usage.labels.cacheRead'),
        (lastRun.tok_cache_read ?? 0).toLocaleString(),
      ]);
    }
    if (pct !== null)
      rows.push([t('usage.labels.cacheHit'), `${pct}% · ${path.label}`]);
    if (lastRun.tok_context_last != null)
      rows.push([
        t('usage.labels.context'),
        contextText(lastRun.tok_context_last, lastRun.model),
      ]);
  } else {
    rows.push([
      t('usage.labels.estimate'),
      (lastRun.tok_total ?? 0).toLocaleString(),
    ]);
  }
  if (lastRun.tool_usage_count != null)
    rows.push([
      t('usage.labels.toolCalls'),
      lastRun.tool_usage_count.toLocaleString(),
    ]);
  if (totalCostUsd != null)
    rows.push([t('usage.labels.totalCost'), `$${totalCostUsd.toFixed(4)}`]);

  const summary = parts.join(' · ');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-ui="task-usage-trigger"
          aria-label={`${t('usage.details')}: ${summary}`}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded text-xs tabular-nums hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            pct !== null && path.cacheControlActive
              ? 'text-primary'
              : 'text-muted-foreground',
          )}
        >
          <span className="truncate">{summary}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        data-ui="task-usage-popover"
        align="start"
        className="w-72 space-y-2 text-xs"
      >
        <p className={propertyHeadingClassName}>{t('usage.detailsTitle')}</p>
        {!hasBreakdown && (
          <p className="text-muted-foreground">
            {t('usage.olderEstimateTitle')}
          </p>
        )}
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {hasBreakdown && (hasCache || pct !== null) && (
          <p className="text-[11px] text-muted-foreground">
            {path.cacheControlActive
              ? t('usage.cacheActiveTitle')
              : t('usage.cacheUnderlyingTitle')}
            {pct !== null &&
              ` ${
                path.cacheControlActive
                  ? t('usage.cacheHitBoardTitle', { pct })
                  : t('usage.cacheHitUnderlyingTitle', {
                      pct,
                      path: path.label,
                    })
              }`}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function taskTabClass(active: boolean): string {
  return `px-1.5 sm:px-3 py-2 text-[11px] sm:text-xs font-medium border-b-2 transition-colors ${active ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`;
}

const RunDivider = memo(function RunDivider({
  runId,
  runNumber,
  runLog,
  stageTitle,
  created_at,
  agent_name,
  model_name,
  highlighted,
}: RunDividerProps) {
  const { t } = useTranslation('task-detail');
  const status = runLog?.status ?? null;
  const model = runLog?.model ?? model_name ?? null;
  return (
    <div
      data-ui="task-run-divider"
      data-run-id={runId}
      className={cn(
        'flex items-center gap-2 my-1 transition-all rounded-md',
        highlighted && 'ring-2 ring-primary/70 bg-primary/5',
      )}
    >
      <div className="h-px flex-1 bg-border" />
      <div className="flex min-w-0 max-w-full flex-col items-center gap-y-0.5 px-2 py-0.5 rounded-xl sm:flex-row sm:gap-x-1.5 sm:rounded-full border border-border bg-muted/40 text-[11px] text-muted-foreground sm:whitespace-nowrap">
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1.5 sm:flex-nowrap empty:hidden">
          <span className="font-semibold text-foreground">
            {t('runDivider.run', { number: runNumber })}
          </span>
          {status && (
            <span
              className={cn(
                'size-1.5 rounded-full',
                status === 'success'
                  ? 'bg-green-600 dark:bg-green-500'
                  : status === 'running'
                    ? 'bg-blue-600 dark:bg-blue-500'
                    : status === 'stopped'
                      ? 'bg-yellow-700 dark:bg-yellow-500'
                      : 'bg-red-600 dark:bg-red-500',
              )}
            />
          )}
          {status && (
            <span className="capitalize">
              {t(`runHistoryEntry.status.${status}`)}
            </span>
          )}
          <span>{formatRelativeTime(created_at)}</span>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1.5 sm:flex-nowrap empty:hidden">
          {stageTitle && (
            <span
              className="inline-flex items-center px-1 py-0 rounded border border-border text-foreground/80 text-[11px] leading-none"
              style={{ height: 14 }}
              title={
                runLog?.stage ? t('stageId', { id: runLog.stage }) : undefined
              }
            >
              {stageTitle}
            </span>
          )}
          {(agent_name || runLog?.agent_name) && (
            <span className="text-foreground/80">
              {runLog?.agent_name ?? agent_name}
            </span>
          )}
          {model && (
            <span
              className="inline-flex items-center px-1 py-0 rounded bg-secondary text-secondary-foreground text-[11px] font-mono leading-none"
              style={{ height: 14 }}
            >
              {shortModel(model)}
            </span>
          )}
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1.5 sm:flex-nowrap empty:hidden">
          {runLog?.duration_ms != null && (
            <span className="tabular-nums">
              {formatDuration(runLog.duration_ms)}
            </span>
          )}
          {runLog?.tok_output != null && (
            <span
              className="tabular-nums"
              title={t('usage.outputTitle', {
                tokens: runLog.tok_output.toLocaleString(),
              })}
            >
              {t('usage.out', { tokens: fmtTok(runLog.tok_output) })}
            </span>
          )}
          {(() => {
            // Compact cache % on the per-run divider. The same
            // path-aware colouring rule as the dialog summary: accent
            // for Direct LLM + Anthropic (board-driven), muted
            // otherwise (CLI's underlying call only).
            const pct = getCacheHitPct(runLog);
            if (pct === null) return null;
            const path = getRunPath(runLog);
            const cls = path.cacheControlActive
              ? 'inline-flex items-center gap-0.5 px-1 py-0 rounded bg-primary/15 text-primary font-medium'
              : 'inline-flex items-center gap-0.5 px-1 py-0 rounded border border-border text-muted-foreground';
            const title = path.cacheControlActive
              ? t('runDivider.cacheHitActive', { pct })
              : t('runDivider.cacheHitUnderlying', { pct, path: path.label });
            return (
              <span className={cls} title={title}>
                {pct}%
              </span>
            );
          })()}
          <span
            className="min-w-0 max-w-[200px] truncate font-mono text-muted-foreground"
            title={t('runDivider.runId', { dir: `data/ipc/*/runs/${runId}` })}
          >
            {runId}
          </span>
        </div>
      </div>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
});

/**
 * Defers mounting its heavy child (a ChatMessageBubble + MarkdownContent, which
 * lazy-loads highlight.js) until the wrapper scrolls near the chat viewport.
 * Off-screen messages render a cheap minHeight placeholder; the real bubble
 * mounts the first time it intersects and then stays mounted (no re-parse on
 * scroll-back). `eager` renders immediately — used for the newest messages so
 * the auto-scrolled bottom and the streaming bubble never flash a placeholder.
 *
 * The wrapper keeps `data-msg-id` whether hydrated or not, so the jump-to-run
 * anchor lookup and scroll-positioning still resolve to a stable element; when
 * the placeholder hydrates and grows, the jump effect's ResizeObserver
 * re-aligns it (it already tracks content-size shifts for async highlight.js).
 */
const LazyBubble = memo(function LazyBubble({
  msgId,
  taskId,
  runId,
  rootRef,
  eager = false,
  deferUntilOpened = false,
  deferredChars = 0,
  reserveHeight = 120,
  children,
}: {
  msgId: string;
  taskId: string;
  runId?: string | null;
  rootRef: RefObject<HTMLDivElement | null>;
  eager?: boolean;
  deferUntilOpened?: boolean;
  deferredChars?: number;
  reserveHeight?: number;
  children: ReactNode;
}) {
  const { t } = useTranslation('task-detail');
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager && !deferUntilOpened);

  useEffect(() => {
    if (visible || deferUntilOpened) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    // Hydrate a bit before the bubble enters the viewport so the markdown
    // (async load + highlight) is ready by the time it's visible. Once it
    // intersects, disconnect — the bubble stays mounted for the session.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { root: rootRef.current, rootMargin: '800px 0px 800px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, rootRef, deferUntilOpened]);

  return (
    <div
      ref={ref}
      data-ui="task-transcript-message"
      data-msg-id={msgId}
      data-task-id={taskId}
      data-run-id={runId || undefined}
      style={visible ? undefined : { minHeight: reserveHeight }}
    >
      {visible ? (
        children
      ) : deferUntilOpened ? (
        <button
          type="button"
          onClick={() => setVisible(true)}
          className="flex min-h-[72px] w-full items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          {t('lazyBubble.large', {
            size: Math.max(1, Math.ceil(deferredChars / 1024)).toLocaleString(),
          })}
        </button>
      ) : null}
    </div>
  );
});

const MESSAGES_PAGE_SIZE = 20;
const STREAM_RENDER_MIN_INTERVAL_MS = 100;
// Zustand snapshots must keep their identity while the store is unchanged.
const EMPTY_TASK_STREAM_SNAPSHOT = {
  content: '',
  startOffset: 0,
  entries: [] as TaskOutputWindowEntry[],
};

/**
 * Owns the high-frequency stream subscription so chunks do not re-render the
 * complete task dialog. Markdown rendering is throttled so the full accumulated
 * response is not re-parsed for every token while preserving identical live
 * and replay rendering.
 */
const TaskStreamingBubble = memo(function TaskStreamingBubble({
  taskId,
  projectId,
  messages,
  isRunning,
  onSendMessage,
  onOpenArtifact,
}: {
  taskId: string;
  projectId: string;
  messages: TaskMessage[];
  isRunning: boolean;
  onSendMessage: (text: string, submission?: QuestionSubmission) => void;
  onOpenArtifact: MarkdownFileOpenHandler;
}) {
  const { t } = useTranslation('task-detail');
  const streamSnapshot = useStore(
    useCallback(
      (s: {
        streamingOutputSnapshots: Record<
          string,
          {
            content: string;
            startOffset: number;
            entries: TaskOutputWindowEntry[];
          }
        >;
      }) => s.streamingOutputSnapshots[taskId] ?? EMPTY_TASK_STREAM_SNAPSHOT,
      [taskId],
    ),
  );
  const currentStreaming = streamSnapshot.content;
  const streamStartOffset = streamSnapshot.startOffset;
  const streamRunId = useStore(
    useCallback(
      (s: { taskStreamRunIds: Record<string, string> }) =>
        s.taskStreamRunIds[taskId],
      [taskId],
    ),
  );
  const transcriptReadyRunId = useStore(
    useCallback(
      (s: { readyTaskTranscriptRunIds: Record<string, string> }) =>
        s.readyTaskTranscriptRunIds[taskId],
      [taskId],
    ),
  );
  const [displayedSnapshot, setDisplayedSnapshot] = useState({
    content: currentStreaming,
    startOffset: streamStartOffset,
    entries: streamSnapshot.entries,
  });
  const displayedSnapshotRef = useRef(displayedSnapshot);
  const displayedContent = displayedSnapshot.content;
  const initialEntries =
    streamSnapshot.entries.length > 0
      ? streamSnapshot.entries
      : currentStreaming
        ? [
            {
              id: `live:${taskId}`,
              content: currentStreaming,
              startOffset: streamStartOffset,
              endOffset:
                streamStartOffset +
                new TextEncoder().encode(currentStreaming).byteLength,
            },
          ]
        : [];
  const [outputWindow, setOutputWindow] = useState(() =>
    createTaskOutputWindow(initialEntries),
  );
  const outputWindowRef = useRef(outputWindow);
  const [loadingGapEnd, setLoadingGapEnd] = useState<number | null>(null);
  const lastFlushRef = useRef(0);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outputGenerationRef = useRef(0);
  const pageRequestRef = useRef(0);
  const bubbleRef = useRef<HTMLDivElement>(null);

  const commitOutputWindow = useCallback(
    (
      update: (current: typeof outputWindow) => typeof outputWindow,
    ): typeof outputWindow => {
      const next = update(outputWindowRef.current);
      outputWindowRef.current = next;
      setOutputWindow(next);
      return next;
    },
    [],
  );

  const resetOutputWindow = useCallback(
    (snapshot: typeof displayedSnapshot) => {
      outputGenerationRef.current += 1;
      pageRequestRef.current += 1;
      const entries =
        snapshot.entries.length > 0
          ? snapshot.entries
          : snapshot.content
            ? [
                {
                  id: `live:${taskId}`,
                  content: snapshot.content,
                  startOffset: snapshot.startOffset,
                  endOffset:
                    snapshot.startOffset +
                    new TextEncoder().encode(snapshot.content).byteLength,
                },
              ]
            : [];
      const next = createTaskOutputWindow(entries);
      outputWindowRef.current = next;
      setOutputWindow(next);
      setLoadingGapEnd(null);
    },
    [taskId],
  );

  const flushDisplayedSnapshot = useCallback(
    (nextSnapshot: typeof displayedSnapshot) => {
      const entries =
        nextSnapshot.entries.length > 0
          ? nextSnapshot.entries
          : nextSnapshot.content
            ? [
                {
                  id: `live:${taskId}`,
                  content: nextSnapshot.content,
                  startOffset: nextSnapshot.startOffset,
                  endOffset:
                    nextSnapshot.startOffset +
                    new TextEncoder().encode(nextSnapshot.content).byteLength,
                },
              ]
            : [];
      commitOutputWindow((current) =>
        mergeTaskOutputWindow(current, entries, {
          direction: 'newer',
          totalEndOffset: entries.at(-1)?.endOffset,
        }),
      );
      displayedSnapshotRef.current = nextSnapshot;
      setDisplayedSnapshot(nextSnapshot);
    },
    [commitOutputWindow, taskId],
  );

  useEffect(() => {
    const snapshot = {
      content: currentStreaming,
      startOffset: streamStartOffset,
      entries: streamSnapshot.entries,
    };
    displayedSnapshotRef.current = snapshot;
    setDisplayedSnapshot(snapshot);
    resetOutputWindow(snapshot);
  }, [resetOutputWindow, streamRunId, taskId, transcriptReadyRunId]);

  useEffect(() => {
    const displayed = displayedSnapshotRef.current;
    const displayedStarts = displayed.entries.map(
      (entry) => `${entry.id}:${entry.startOffset}`,
    );
    const currentStarts = streamSnapshot.entries.map(
      (entry) => `${entry.id}:${entry.startOffset}`,
    );
    const retainsDisplayedTopology = displayedStarts.every(
      (value, index) => currentStarts[index] === value,
    );
    if (
      streamStartOffset !== displayed.startOffset ||
      !retainsDisplayedTopology
    ) {
      // A retained live-entry eviction changes the addressable range. Reject
      // any response issued for the previous generation before the throttled
      // renderer catches up.
      outputGenerationRef.current += 1;
      pageRequestRef.current += 1;
      setLoadingGapEnd(null);
    }
  }, [currentStreaming, streamSnapshot.entries, streamStartOffset]);

  useEffect(() => {
    const now = performance.now();
    const elapsed = now - lastFlushRef.current;
    if (elapsed >= STREAM_RENDER_MIN_INTERVAL_MS) {
      lastFlushRef.current = now;
      flushDisplayedSnapshot({
        content: currentStreaming,
        startOffset: streamStartOffset,
        entries: streamSnapshot.entries,
      });
      return;
    }
    if (!pendingTimerRef.current) {
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null;
        lastFlushRef.current = performance.now();
        const snapshot =
          useStore.getState().streamingOutputSnapshots[taskId] ??
          EMPTY_TASK_STREAM_SNAPSHOT;
        flushDisplayedSnapshot(snapshot);
      }, STREAM_RENDER_MIN_INTERVAL_MS - elapsed);
    }
  }, [
    currentStreaming,
    flushDisplayedSnapshot,
    streamSnapshot.entries,
    streamStartOffset,
    taskId,
  ]);
  useEffect(() => {
    return () => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    };
  }, []);

  const outputChunks = useMemo(
    () => taskOutputWindowChunks(hideTestingVerdictOutputEntries(outputWindow)),
    [outputWindow],
  );
  const outputContent = useMemo(
    () => outputChunks.map((chunk) => chunk.content).join(''),
    [outputChunks],
  );
  const gaps = taskOutputWindowGaps(outputWindow);
  useSmartScroll(bubbleRef, [outputContent], taskId);

  const loadOlderOutput = useCallback(
    async (gap: TaskOutputGap) => {
      if (loadingGapEnd !== null) return;
      setLoadingGapEnd(gap.endOffset);
      const requestId = pageRequestRef.current + 1;
      pageRequestRef.current = requestId;
      const generation = outputGenerationRef.current;
      const requestedRunId = streamRunId;
      try {
        const page = await fetchTaskOutput(
          projectId,
          taskId,
          32768,
          0,
          streamRunId,
          gap.endOffset,
        );
        const currentGapStillExists = taskOutputWindowGaps(
          outputWindowRef.current,
        ).some(
          (candidate) =>
            candidate.startOffset === gap.startOffset &&
            candidate.endOffset === gap.endOffset,
        );
        if (
          generation !== outputGenerationRef.current ||
          requestId !== pageRequestRef.current ||
          !currentGapStillExists ||
          (!!page.runId && page.runId !== requestedRunId)
        ) {
          return;
        }
        if (page.content) {
          const pageEntries =
            page.entries?.length > 0
              ? page.entries
              : [
                  {
                    id: `page:${page.nextCursor}:${gap.endOffset}`,
                    content: page.content,
                    startOffset: page.nextCursor,
                    endOffset:
                      page.nextCursor +
                      new TextEncoder().encode(page.content).byteLength,
                  },
                ];
          commitOutputWindow((current) =>
            mergeTaskOutputWindow(current, pageEntries, {
              direction: 'older',
              totalEndOffset: page.total,
            }),
          );
        }
      } catch (error) {
        // The gap stays in the window, so the loader button doubles as Retry.
        if (requestId === pageRequestRef.current) {
          toast.error(
            error instanceof Error && error.message
              ? t('streamingOutput.loadErrorDetail', { message: error.message })
              : t('streamingOutput.loadError'),
          );
        }
      } finally {
        if (requestId === pageRequestRef.current) setLoadingGapEnd(null);
      }
    },
    [commitOutputWindow, loadingGapEnd, projectId, streamRunId, taskId, t],
  );
  if (
    !outputContent ||
    (displayedContent &&
      streamAlreadySaved(
        displayedContent,
        messages,
        isRunning,
        streamRunId,
        transcriptReadyRunId,
      ))
  ) {
    return null;
  }

  return (
    <div
      className="flex flex-col items-start"
      data-ui="task-live-transcript"
      data-task-id={taskId}
      data-run-id={streamRunId || undefined}
    >
      <div className="max-w-[90%] min-w-0 rounded-xl rounded-tl-sm border border-border bg-muted/80 px-4 py-3 text-base leading-relaxed shadow-sm overflow-hidden break-words markdown-output markdown-output--inline dark:border-white/5">
        {gaps.length > 0 && (
          <button
            type="button"
            onClick={() => void loadOlderOutput(gaps[0])}
            disabled={loadingGapEnd !== null}
            data-ui="task-output-gap-loader"
            data-gap-start={gaps[0].startOffset}
            data-gap-end={gaps[0].endOffset}
            className="mb-2 w-full rounded-lg border border-border bg-background/30 px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-background/50 hover:text-foreground"
          >
            {loadingGapEnd !== null
              ? t('streamingOutput.loading')
              : t('streamingOutput.load')}
          </button>
        )}
        <div
          ref={bubbleRef}
          className="prose prose-invert max-w-none max-h-[40vh] overflow-y-auto overflow-x-hidden break-words"
        >
          <ChunkedMarkdownContent
            chunks={outputChunks}
            onSendMessage={onSendMessage}
            onOpenArtifact={onOpenArtifact}
            projectFolder={projectId}
          />
        </div>
      </div>
    </div>
  );
});

interface TaskDetailDialogProps {
  project_id: string;
}

export function TaskChangesPanel({
  taskId,
  diff,
  isLoading,
  isError = false,
  onRetry,
  projectId,
  checkoutMode,
}: {
  taskId: string;
  diff: ConversationDiff | undefined;
  isLoading: boolean;
  isError?: boolean;
  onRetry?: () => void;
  projectId?: string;
  checkoutMode?: 'shared' | 'branch' | 'worktree';
}) {
  const { t } = useTranslation('task-detail');
  return (
    <div
      data-ui="task-changes-tab"
      data-task-id={taskId}
      className="animate-in fade-in slide-in-from-top-1 duration-200"
    >
      {projectId && checkoutMode === 'worktree' && (
        <TaskDefaultBranchSection
          key={`${projectId}:${taskId}`}
          projectId={projectId}
          taskId={taskId}
        />
      )}
      {isError ? (
        <div
          data-ui="task-changes-error"
          role="alert"
          className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-4 text-center"
        >
          <p className="text-sm font-medium">{t('changes.loadError')}</p>
          {onRetry && (
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              {t('common:retry')}
            </Button>
          )}
        </div>
      ) : (
        <ChangesView diff={diff} isLoading={isLoading} />
      )}
    </div>
  );
}

function TaskDefaultBranchSection({
  projectId,
  taskId,
}: {
  projectId: string;
  taskId: string;
}) {
  const { t } = useTranslation('task-detail');
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.taskDefaultBranch.all(projectId, taskId),
    queryFn: () => getTaskDefaultBranch(projectId, taskId),
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const pending = useRef(false);
  const refresh = async () => {
    await Promise.all([
      status.refetch(),
      queryClient.invalidateQueries({
        queryKey: queryKeys.taskDiff.all(projectId, taskId),
      }),
    ]);
  };
  const merge = useMutation({
    mutationFn: (expected: { sourceCommit: string; taskHead: string }) =>
      mergeTaskDefaultBranch(projectId, taskId, expected),
    retry: false,
    onSettled: async () => {
      await refresh();
      await queryClient.invalidateQueries({
        queryKey: queryKeys.messages.all(projectId, taskId),
      });
      pending.current = false;
    },
  });
  const data = status.data;
  const result = merge.data;
  return (
    <section
      data-ui="task-default-branch"
      data-task-id={taskId}
      className={cn(
        'mb-4 rounded-lg border text-sm',
        // A status that does not apply (e.g. a merged task without a
        // worktree) is context, not a card: keep it to one quiet line.
        data && !data.available && !status.isFetching
          ? 'space-y-1 px-3 py-2 text-xs'
          : 'space-y-3 p-4',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-all font-medium">
          {data
            ? t('defaultBranch.titleWithName', { branch: data.defaultBranch })
            : t('defaultBranch.title')}
        </h3>
        <Button
          variant="outline"
          size="sm"
          disabled={status.isFetching || merge.isPending}
          onClick={() => void refresh()}
        >
          {t('defaultBranch.refresh')}
        </Button>
      </div>
      <div
        role="status"
        data-ui="task-default-branch-status"
        className="break-words text-muted-foreground"
      >
        {status.isFetching ? (
          t('defaultBranch.loading')
        ) : status.isError ? (
          t('defaultBranch.statusErrorDetail', {
            message: status.error.message,
          })
        ) : !data ? (
          t('defaultBranch.statusError')
        ) : !data.available ? (
          data.reason
        ) : data.state === 'unresolved' ? (
          t('defaultBranch.unresolved')
        ) : (
          <>
            {data.commitsBehind === 0
              ? t('defaultBranch.upToDate')
              : t('defaultBranch.behind', {
                  count: data.commitsBehind,
                  branch: data.defaultBranch,
                })}
            {data.state === 'dirty' && <p>{t('defaultBranch.dirty')}</p>}
          </>
        )}
      </div>
      {!status.isFetching &&
        !status.isError &&
        data?.available &&
        data.commitsBehind > 0 && (
          <Button
            size="sm"
            className="h-auto whitespace-normal break-all text-left"
            disabled={
              merge.isPending ||
              data.state !== 'ready' ||
              result?.delivery === 'failed'
            }
            onClick={() => {
              if (pending.current) return;
              pending.current = true;
              merge.mutate({
                sourceCommit: data.sourceCommit,
                taskHead: data.taskHead,
              });
            }}
          >
            {merge.isPending
              ? t('defaultBranch.merging')
              : t('defaultBranch.merge', { branch: data.defaultBranch })}
          </Button>
        )}
      {merge.isPending && (
        <p role="status">{t('defaultBranch.mergingNotifying')}</p>
      )}
      {merge.error && <p role="alert">{merge.error.message}</p>}
      {result && (
        <div
          role={result.error ? 'alert' : 'status'}
          data-ui="task-default-branch-result"
          className="space-y-2 break-words"
        >
          <p>
            {result.outcome === 'merged'
              ? t('defaultBranch.result.merged')
              : result.outcome === 'conflicted'
                ? t('defaultBranch.result.conflicted')
                : result.outcome === 'uncommitted'
                  ? t('defaultBranch.result.uncommitted')
                  : result.outcome === 'interrupted'
                    ? t('defaultBranch.result.interrupted')
                    : result.outcome === 'up-to-date'
                      ? t('defaultBranch.result.upToDate')
                      : t('defaultBranch.result.failed')}
          </p>
          {result.conflictedPaths.length > 0 && (
            <ul className="list-inside list-disc">
              {result.conflictedPaths.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          )}
          {result.delivery && result.delivery !== 'failed' && (
            <p>
              {result.delivery === 'steered'
                ? t('defaultBranch.delivery.steered')
                : t('defaultBranch.delivery.queued')}
            </p>
          )}
          {result.error && <p>{result.error}</p>}
          {result.delivery === 'failed' && result.notification && (
            <pre className="whitespace-pre-wrap break-words text-xs">
              {result.notification}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}

type TaskDetailTab = 'details' | 'chat' | 'history' | 'changes' | 'recordings';
type ScrollableTaskDetailTab = Exclude<TaskDetailTab, 'details'>;
interface SelectedTaskRecording {
  taskId: string;
  filename: string;
}

function getLatestScoredReviewRun(runs: TaskRunLog[]): TaskRunLog | null {
  return runs
    .filter((run) => run.reviewScore !== null)
    .reduce<TaskRunLog | null>((latest, run) => {
      if (!latest) return run;
      return new Date(run.run_at).getTime() > new Date(latest.run_at).getTime()
        ? run
        : latest;
    }, null);
}

const TaskRecordingPlayer = lazy(() => import('./task-recording-player'));

interface TaskRecordingsListProps {
  recordings: TaskRecording[];
  selectedFilename: string | null;
  onSelect: (filename: string | null) => void;
  onDelete: (filename: string) => void;
  deleteDisabled: boolean;
}

export function TaskRecordingsList({
  recordings,
  selectedFilename,
  onSelect,
  onDelete,
  deleteDisabled,
}: TaskRecordingsListProps) {
  const { t } = useTranslation('task-detail');
  return (
    <div className="space-y-4">
      {recordings.map((recording) => {
        const isSelected = selectedFilename === recording.filename;
        return (
          <div
            key={recording.filename}
            data-ui="task-recording"
            data-recording-filename={recording.filename}
            className="space-y-2 rounded-lg border border-border bg-muted/20 p-3"
          >
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                data-ui="task-recording-playback-trigger"
                data-recording-filename={recording.filename}
                aria-pressed={isSelected}
                aria-label={t(
                  isSelected ? 'recordings.stopLabel' : 'recordings.playLabel',
                  { filename: recording.filename },
                )}
                className="min-w-0 flex-1 text-left"
                onClick={() => onSelect(isSelected ? null : recording.filename)}
              >
                <div
                  className="truncate text-xs font-medium"
                  title={recording.filename}
                >
                  {recording.filename}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {recording.size >= 1024 * 1024
                    ? `${(recording.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.ceil(recording.size / 1024))} KB`}
                  {' · '}
                  {formatRelativeTime(recording.mtime)}
                </div>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-destructive hover:text-destructive"
                aria-label={t('recordings.deleteLabel', {
                  filename: recording.filename,
                })}
                title={t('recordings.delete')}
                disabled={deleteDisabled}
                onClick={() => onDelete(recording.filename)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
            {isSelected && (
              <Suspense
                fallback={
                  <TaskRecordingLoading filename={recording.filename} />
                }
              >
                <TaskRecordingPlayer
                  key={recording.filename}
                  recording={recording}
                />
              </Suspense>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface TaskDescriptionSectionProps {
  description: string;
  editDescription: string;
  isEditing: boolean;
  onEditDescription: () => void;
  onChangeDescription: (value: string) => void;
  onCancelDescription: () => void;
  onSaveDescription: () => void;
  isSaving: boolean;
  onAiEditDescription: () => void;
}

function TaskDescriptionSection({
  description,
  editDescription,
  isEditing,
  onEditDescription,
  onChangeDescription,
  onCancelDescription,
  onSaveDescription,
  isSaving,
  onAiEditDescription,
}: TaskDescriptionSectionProps) {
  const { t } = useTranslation('task-detail');
  return (
    <section
      data-ui="task-description"
      data-editing={isEditing ? 'true' : 'false'}
      className="flex shrink-0 flex-col space-y-2 rounded-lg border border-border bg-muted/20 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          {t('description.title')}
        </h3>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'h-7 px-2 text-xs',
              isEditing && 'text-primary bg-primary/10',
            )}
            onClick={onEditDescription}
            title={
              isEditing ? t('description.cancelEdit') : t('description.edit')
            }
          >
            <Pencil className="size-3 mr-1" />
            {isEditing ? t('common:cancel') : t('description.editShort')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={onAiEditDescription}
            title={t('description.aiTitle')}
          >
            <Sparkles className="size-3 mr-1" />
            {t('description.aiEdit')}
          </Button>
        </div>
      </div>
      {isEditing ? (
        <div className="flex min-h-0 flex-col space-y-1.5">
          <Textarea
            value={editDescription}
            onChange={(e) => onChangeDescription(e.target.value)}
            placeholder={t('description.placeholder')}
            rows={12}
            className="h-full min-h-64 flex-1 resize-none overflow-y-auto field-sizing-fixed"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Escape') onCancelDescription();
              // Cmd/Ctrl+Enter saves like the Save button.
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isSaving) {
                e.preventDefault();
                onSaveDescription();
              }
            }}
          />
          <div className="flex gap-2 justify-end">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={onCancelDescription}
            >
              {t('common:cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              onClick={onSaveDescription}
              disabled={isSaving}
            >
              <Save className="size-3 mr-1" />
              {t('description.save')}
            </Button>
          </div>
        </div>
      ) : description.trim() ? (
        <div className="min-w-0 overflow-x-auto text-sm markdown-output markdown-output--inline">
          <MarkdownContent>{description}</MarkdownContent>
        </div>
      ) : (
        <button
          type="button"
          data-ui="task-description-empty"
          onClick={onEditDescription}
          aria-label={t('description.editEmpty')}
          className="-mx-1 rounded px-1 py-0.5 text-left text-sm text-muted-foreground italic transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          {t('description.empty')}
        </button>
      )}
    </section>
  );
}

interface TaskLinkChipItem {
  id: string;
  title: string;
  status?: string;
}

/**
 * A truncated badge chip linking to another task, with the target's stage
 * status shown on the chip: an emerald check for done stages, otherwise the
 * stage's colour dot. The whole title button navigates; `onRemove`, when
 * given, adds the × button that removes the dependency without navigating.
 */
function TaskLinkChip({
  item,
  stages,
  dataUi,
  onNavigate,
  onRemove,
}: {
  item: TaskLinkChipItem;
  stages: StageDefinition[];
  dataUi: string;
  onNavigate: (id: string) => void;
  onRemove?: (id: string) => void;
}) {
  const { t } = useTranslation('task-detail');
  const stage = item.status ? findStage(stages, item.status) : undefined;
  const tooltip = stage
    ? t('dependencies.openStage', { title: item.title, stage: stage.title })
    : t('dependencies.open', { title: item.title });
  return (
    <Badge
      data-ui={dataUi}
      data-task-id={item.id}
      variant="secondary"
      className={cn(
        'h-6 max-w-full min-w-0 gap-0.5 py-0 text-[11px]',
        onRemove ? 'pr-0.5 pl-2' : 'px-2',
      )}
    >
      <Tooltip content={tooltip} redundant={false}>
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-1"
          onClick={() => onNavigate(item.id)}
        >
          {stage?.type === 'done' ? (
            <Check
              className="size-3 shrink-0 text-emerald-600 dark:text-emerald-500"
              aria-hidden
            />
          ) : (
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{
                backgroundColor: stage?.color ?? 'var(--muted-foreground)',
              }}
              aria-hidden
            />
          )}
          <span className="truncate">{item.title}</span>
        </button>
      </Tooltip>
      {onRemove && (
        <button
          type="button"
          aria-label={t('dependencies.remove', { title: item.title })}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-muted"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(item.id);
          }}
        >
          <X className="size-3 hover:text-destructive" />
        </button>
      )}
    </Badge>
  );
}

/**
 * The Re-run menu actions (Continue / Continue in fresh session / Start over),
 * shared by the Chat composer dropdown and the dialog header dropdown so both
 * stay in sync. `onRerun` receives the mode `handleRerun` expects.
 */
function RerunMenuItems({
  onRerun,
}: {
  onRerun: (mode?: { freshSession?: true; reset?: true }) => void;
}) {
  const { t } = useTranslation('task-detail');
  return (
    <>
      <DropdownMenuItem
        onClick={() => {
          onRerun();
        }}
      >
        <RotateCcw className="size-3.5 mr-2" />
        <div className="flex flex-col">
          <span>{t('composer.continue')}</span>
          <span className="text-[10px] text-muted-foreground">
            {t('composer.continueHint')}
          </span>
        </div>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-ui="continue-task-fresh-session"
        onClick={() => {
          onRerun({ freshSession: true });
        }}
      >
        <RefreshCw className="size-3.5 mr-2" />
        <div className="flex flex-col">
          <span>{t('composer.freshSession')}</span>
          <span className="text-[10px] text-muted-foreground">
            {t('composer.freshSessionHint')}
          </span>
        </div>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => {
          onRerun({ reset: true });
        }}
      >
        <Trash2 className="size-3.5 mr-2 text-destructive" />
        <div className="flex flex-col">
          <span>{t('composer.startOver')}</span>
          <span className="text-[10px] text-muted-foreground">
            {t('composer.startOverHint')}
          </span>
        </div>
      </DropdownMenuItem>
    </>
  );
}

export function TaskDetailDialog({ project_id }: TaskDetailDialogProps) {
  const { t } = useTranslation('task-detail');
  const task_id = useStore((s) => s.detailTaskId);
  const setTaskId = useStore((s) => s.setDetailTaskId);
  const detailTaskTab = useStore((s) => s.detailTaskTab);
  const setDetailTaskTab = useStore((s) => s.setDetailTaskTab);
  const reviewRunIntent = useStore((s) => s.reviewRunIntent);
  const setReviewRunIntent = useStore((s) => s.setReviewRunIntent);
  const navigate = useNavigate();
  const hasCurrentStreaming = useStore(
    useCallback(
      (s: { streamingOutput: Record<string, string> }) =>
        task_id ? !!s.streamingOutput[task_id] : false,
      [task_id],
    ),
  );
  const currentTaskStreamRunId = useStore(
    useCallback(
      (s: { taskStreamRunIds: Record<string, string> }) =>
        task_id ? s.taskStreamRunIds[task_id] : undefined,
      [task_id],
    ),
  );

  const { data: tasks, isSuccess: tasksLoaded } = useTasks(project_id);
  const { data: projects } = useProjects();
  const project = projects?.find((p) => p.id === project_id);
  const moveDestinationIds = useMemo(
    () =>
      new Set(
        (projects ?? [])
          .filter((candidate) => {
            const modes = candidate.settings?.enabledModes ?? [
              'kanban',
              'chat',
            ];
            return modes.includes('kanban');
          })
          .map((candidate) => candidate.id),
      ),
    [projects],
  );
  const stages = useMemo(() => getEffectiveProjectStages(project), [project]);
  const activeStages = useMemo(
    () =>
      getEffectiveProjectStages(project).filter(
        (candidate) => !candidate.inactive,
      ),
    [project],
  );
  const executeStages = useMemo(
    () => getActiveExecutionStages(activeStages),
    [activeStages],
  );
  const task = tasks?.find((f) => f.id === task_id);
  // A forked A/B parent never runs, so it has nothing but Details to show.
  const isForkedParent = !!task && taskAbForkCommit(task) !== null;
  const [isCreatingTaskChat, setIsCreatingTaskChat] = useState(false);
  const stage = task ? findStage(stages, task.status) : undefined;
  const variantSuffixes = useMemo(
    () => projectVariantSuffixes(project),
    [project],
  );
  const coStageOptions = useMemo(
    () => project?.coStageOptions ?? [],
    [project],
  );
  const abParentId = task ? taskAbParentId(task) : null;
  const abParentTask = abParentId
    ? tasks?.find((candidate) => candidate.id === abParentId)
    : undefined;
  const abVariantTasks = useMemo(
    () =>
      task && isAbParent(task)
        ? (tasks ?? []).filter(
            (candidate) => taskAbParentId(candidate) === task.id,
          )
        : [],
    [task, tasks],
  );
  const initialStage = useMemo(
    () => getInitialStage(activeStages),
    [activeStages],
  );
  const activeStage = useMemo(
    () => getActiveStage(activeStages),
    [activeStages],
  );
  const stageTasks = useMemo(() => {
    if (!task || !stage || !tasks) return [];
    return sortTasksForStage(
      tasks.filter((candidate) => candidate.status === task.status),
      stage,
    );
  }, [stage, task, tasks]);
  const currentStageTaskIndex = useMemo(
    () => stageTasks.findIndex((candidate) => candidate.id === task_id),
    [stageTasks, task_id],
  );
  const previousTask =
    currentStageTaskIndex > 0
      ? stageTasks[currentStageTaskIndex - 1]
      : undefined;
  const nextTask =
    currentStageTaskIndex >= 0 && currentStageTaskIndex < stageTasks.length - 1
      ? stageTasks[currentStageTaskIndex + 1]
      : undefined;

  const {
    data: messagesData,
    isLoading: messagesLoading,
    isPending: messagesPending,
    fetchNextPage: fetchOlderMessages,
    hasNextPage: hasOlderMessages,
    isFetchingNextPage: isFetchingOlderMessages,
  } = useInfiniteQuery<TaskMessagesPage>({
    queryKey: task_id
      ? queryKeys.messages.all(project_id, task_id)
      : ['messages', 'none'],
    queryFn: ({ pageParam }) =>
      fetchTaskMessages(
        project_id,
        task_id!,
        MESSAGES_PAGE_SIZE,
        pageParam as number,
        true,
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? lastPage.nextOffset : undefined,
    enabled: !!task_id,
  });

  // Flatten pages in chronological order (pages[0] = newest, so reverse).
  // The backend transcript reader already sorts by `created_at` ASC, but a
  // follow-up posted during the previous turn's completion gap can land on
  // a different page than the assistant turn it precedes. Stable-sorting
  // here on the merged list keeps the bubble order correct even when the
  // page boundary splits a turn: an assistant turn that finished before
  // the follow-up always renders before it, regardless of pagination
  // window. `Array.prototype.sort` is stable (ES2019+), so ties on
  // `created_at` preserve page/insertion order — no extra tiebreaker
  // needed (and an `id` tiebreaker would be wrong: ids carry a random
  // suffix that does not reflect issuance order).
  const messages = useMemo<TaskMessage[]>(() => {
    if (!messagesData) return [];
    const merged = [...messagesData.pages].reverse().flatMap((p) => p.messages);
    return merged.slice().sort((a, b) => {
      const aTs = a.created_at ?? '';
      const bTs = b.created_at ?? '';
      if (aTs < bTs) return -1;
      if (aTs > bTs) return 1;
      return 0;
    });
  }, [messagesData]);

  const {
    data: runHistory,
    refetch: refetchRunHistory,
    isError: isRunHistoryError,
    error: runHistoryError,
    isPending: isRunHistoryPending,
    isFetching: isRunHistoryFetching,
  } = useQuery<{
    runs: TaskRunLog[];
    latest_scored_review_run: TaskRunLog | null;
    total: number;
    stageDurations: TaskRunStageDuration[];
    persistent_comments: Array<{
      stage_id: string;
      content: string;
      updated_at: string;
      run_id: string | null;
    }>;
  }>({
    queryKey: task_id
      ? queryKeys.runs.all(project_id, task_id)
      : ['runs', 'none'],
    queryFn: () => fetchTaskRuns(project_id, task_id!),
    enabled: !!task_id,
  });
  // Error/loading only apply while nothing is loaded: a failed background
  // refetch keeps showing the previous data. `enabled: !!task_id` keeps a
  // disabled query "pending", so gate on task_id.
  const runHistoryLoadFailed = isRunHistoryError && !runHistory;
  const runHistoryLoading = !!task_id && isRunHistoryPending && !runHistory;
  const runLogs = runHistory?.runs ?? [];
  const runCount = runHistory?.total ?? runLogs.length;
  const persistentComments = runHistory?.persistent_comments ?? [];
  const notedStageIds = useMemo(
    () => new Set(persistentComments.map((comment) => comment.stage_id)),
    [persistentComments],
  );
  const noteableStages = useMemo(
    () => executeStages.filter((candidate) => !notedStageIds.has(candidate.id)),
    [executeStages, notedStageIds],
  );
  const [isAddingPersistentNote, setIsAddingPersistentNote] = useState(false);

  useEffect(() => {
    setIsAddingPersistentNote(false);
  }, [task_id]);
  const stageDurations = runHistory?.stageDurations ?? [];

  // Lookup run metadata by active_runs.id, and a stable 1-based chronological
  // run number, so run-start markers in the chat can render a divider with the
  // run's live status/duration/tokens.
  const runLogById = useMemo(() => {
    const m = new Map<string, TaskRunLog>();
    for (const r of runLogs) m.set(r.id, r);
    if (runHistory?.latest_scored_review_run) {
      m.set(
        runHistory.latest_scored_review_run.id,
        runHistory.latest_scored_review_run,
      );
    }
    return m;
  }, [runHistory?.latest_scored_review_run, runLogs]);
  const runNumberById = useMemo(() => {
    const m = new Map<string, number>();
    const asc = [...runLogs].sort(
      (a, b) => new Date(a.run_at).getTime() - new Date(b.run_at).getTime(),
    );
    const firstLoadedRunNumber = Math.max(1, runCount - asc.length + 1);
    asc.forEach((r, i) => m.set(r.id, firstLoadedRunNumber + i));
    return m;
  }, [runCount, runLogs]);

  // Keep this key stable while the task updates. Changing it briefly replaced
  // the list with [] during a refetch, which unmounted active video players.
  const {
    data: recordings = [],
    refetch: refetchRecordings,
    isPending: recordingsLoading,
    isError: recordingsError,
  } = useQuery<TaskRecording[]>({
    queryKey: task_id
      ? queryKeys.recordings.all(project_id, task_id)
      : ['recordings', 'none'],
    queryFn: () => fetchTaskRecordings(project_id, task_id!),
    enabled: !!task_id && !isForkedParent,
  });

  // Fetch the full task record to look up an id the board list lacks, so a
  // deleted task's stale deep link shows 404 (`fullTaskError`). Also enabled
  // for tasks without messages. The cached record is kept in sync with external
  // issue description updates (reconcileExternalTaskDescription in
  // websocket.ts); the finite staleTime and the task_updated invalidation there
  // keep it from staying permanently stale after an external task update.
  const { error: fullTaskError } = useQuery<Task>({
    queryKey: task_id
      ? queryKeys.fullTask.all(project_id, task_id)
      : ['fullTask', 'none'],
    queryFn: () => fetchTask(project_id, task_id!),
    // Also look up an id the loaded board list does not contain, regardless of
    // cached messages, so a deleted task's stale deep link can resolve to 404.
    enabled:
      !!task_id &&
      ((!messagesLoading && messages.length === 0) || (tasksLoaded && !task)),
    staleTime: 30_000,
  });

  const { data: externalIssue } = useQuery({
    queryKey: task_id
      ? queryKeys.externalIssue.all(project_id, task_id)
      : ['externalIssue', 'none'],
    queryFn: () => fetchTaskExternalIssue(project_id, task_id!),
    enabled: !!task_id,
    staleTime: Infinity,
  });

  const updateMutation = useUpdateTask(project_id);
  const { mutateAsync: updateTaskAsync } = updateMutation;
  const deleteMutation = useDeleteTask(project_id);
  const stopMutation = useStopTask(project_id);
  const { moveTask } = useMoveTask(project_id);
  const mergingTasks = useMergingTasks(project_id);
  const executeMutation = useExecuteTask(project_id);
  const queryClient = useQueryClient();
  const issueHost = externalIssue?.provider === 'github' ? 'GitHub' : 'GitLab';
  const syncExternalIssueMutation = useMutation({
    mutationFn: () => syncTaskExternalIssue(project_id, task_id!),
    onSuccess: ({ task: syncedTask, comments }) => {
      queryClient.setQueryData(
        queryKeys.fullTask.all(project_id, syncedTask.id),
        syncedTask,
      );
      // The user may have navigated to another task before the sync returned.
      if (currentTaskIdRef.current === syncedTask.id) {
        setEditTitle(syncedTask.title);
        headerDirtyRef.current.title = false;
        setEditDescription(syncedTask.description || '');
      }
      void queryClient.invalidateQueries({
        queryKey: queryKeys.tasks.all(project_id),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.messages.all(project_id, syncedTask.id),
      });
      toast.success(
        comments.length > 0
          ? t('externalIssue.syncedWithComments', {
              host: issueHost,
              count: comments.length,
            })
          : t('externalIssue.upToDate', { host: issueHost }),
      );
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : t('externalIssue.syncError', { host: issueHost }),
      ),
  });
  const [recordingDeleteTarget, setRecordingDeleteTarget] = useState<
    string | 'all' | null
  >(null);
  const [selectedRecording, setSelectedRecording] =
    useState<SelectedTaskRecording | null>(null);
  const deleteRecordingsMutation = useMutation({
    // The task is bound when the delete is requested so a completion after
    // Next/Prev updates the recordings of the task that was actually deleted.
    mutationFn: ({ taskId, filename }: { taskId: string; filename?: string }) =>
      deleteTaskRecordings(project_id, taskId, filename),
    onSuccess: ({ deletedCount, freedBytes }, { taskId, filename }) => {
      queryClient.setQueryData(
        queryKeys.recordings.all(project_id, taskId),
        (current: TaskRecording[] | undefined) =>
          filename
            ? (current ?? []).filter(
                (recording) => recording.filename !== filename,
              )
            : [],
      );
      setSelectedRecording((selected) =>
        filename === undefined ||
        (selected?.taskId === taskId && selected.filename === filename)
          ? null
          : selected,
      );
      setRecordingDeleteTarget(null);
      const freed =
        freedBytes >= 1024 * 1024
          ? `${(freedBytes / (1024 * 1024)).toFixed(1)} MB`
          : `${Math.ceil(freedBytes / 1024)} KB`;
      toast.success(t('recordings.deleted', { count: deletedCount, freed }));
    },
    onError: () => toast.error(t('recordings.deleteError')),
  });
  const { data: runtimeCatalog } = useQuery({
    queryKey: queryKeys.runtimeCatalog,
    queryFn: fetchRuntimeCatalog,
    staleTime: Infinity,
  });

  const [editTitle, setEditTitle] = useState('');
  const [editRuntimeSelection, setEditRuntimeSelection] =
    useState<RuntimeSelection | null>(null);
  const [editRuntimeStage, setEditRuntimeStage] = useState<string | null>(null);
  const [editDependsOn, setEditDependsOn] = useState<string[]>([]);
  const [editSkipStages, setEditSkipStages] = useState<string[]>([]);
  const [editAbVariants, setEditAbVariants] = useState<string[]>([]);
  const [editCoStages, setEditCoStages] = useState<string[]>([]);
  // Two panes (properties sidebar beside the tabs) from the `lg` breakpoint.
  const isDesktop = useMediaQuery(DESKTOP_LAYOUT_QUERY);
  // On lg+ the properties sidebar can be collapsed so the tabs span the full
  // dialog width; the choice persists per browser (default: expanded).
  const [propertiesCollapsed, setPropertiesCollapsed] = useState(
    readPropertiesCollapsed,
  );
  useEffect(() => {
    persistPropertiesCollapsed(propertiesCollapsed);
  }, [propertiesCollapsed]);
  const togglePropertiesCollapsed = useCallback(() => {
    setPropertiesCollapsed((collapsed) => !collapsed);
  }, []);
  // Pipeline overrides stay collapsed until something is configured; a manual
  // toggle belongs to the task it was made on.
  const hasPipelineOverrides =
    editSkipStages.length > 0 ||
    editAbVariants.length > 0 ||
    editCoStages.length > 0 ||
    !!abParentId;
  const [pipelineToggle, setPipelineToggle] = useState<{
    taskId: string | null;
    open: boolean;
  } | null>(null);
  const pipelineOpen =
    pipelineToggle?.taskId === task_id
      ? pipelineToggle.open
      : hasPipelineOverrides;
  // Opens whenever overrides appear (also from another tab or an agent, even
  // after a manual collapse) and then stays open, so clearing the last option
  // does not collapse the section under the pointer. It only runs when
  // `hasPipelineOverrides` or the task changes, so a manual collapse while the
  // configuration is unchanged is kept.
  useEffect(() => {
    if (hasPipelineOverrides)
      setPipelineToggle({ taskId: task_id, open: true });
  }, [hasPipelineOverrides, task_id]);
  // Header fields the user has changed locally. Only dirty fields are written
  // back on save and kept when the task is updated externally.
  const headerDirtyRef = useRef<HeaderDirty>({ ...NO_HEADER_DIRTY });
  const headerEditRef = useRef<HeaderEditValues>({
    title: '',
    runtime: null,
    runtimeStage: null,
    dependsOn: [],
    skipStages: [],
    abVariants: [],
    coStages: [],
    coStageOptions: [],
  });
  const applyHeaderValues = useCallback((values: Partial<HeaderEditValues>) => {
    if ('title' in values) setEditTitle(values.title ?? '');
    if ('runtime' in values) setEditRuntimeSelection(values.runtime ?? null);
    if ('runtimeStage' in values)
      setEditRuntimeStage(values.runtimeStage ?? null);
    if ('dependsOn' in values) setEditDependsOn(values.dependsOn ?? []);
    if ('skipStages' in values) setEditSkipStages(values.skipStages ?? []);
    if ('abVariants' in values) setEditAbVariants(values.abVariants ?? []);
    if ('coStages' in values) setEditCoStages(values.coStages ?? []);
  }, []);
  headerEditRef.current = {
    title: editTitle,
    runtime: editRuntimeSelection,
    runtimeStage: editRuntimeSelection ? editRuntimeStage : null,
    dependsOn: editDependsOn,
    skipStages: editSkipStages,
    abVariants: editAbVariants,
    coStages: editCoStages,
    coStageOptions,
  };
  // Local choice that wins over the stored priority while a PATCH is pending.
  const [priorityOverride, setPriorityOverride] = useState<{
    taskId: string;
    mode: 'next' | 'top';
    requestId: number;
  } | null>(null);
  const priorityRequestSeqRef = useRef(0);
  // The task is "top priority" when it already leads the loaded queue
  // (priority <= every loaded priority, ties included).
  const storedPriorityMode: 'next' | 'top' =
    task && tasks?.every((other) => task.priority <= other.priority)
      ? 'top'
      : 'next';
  const editPriorityMode =
    priorityOverride && priorityOverride.taskId === task_id
      ? priorityOverride.mode
      : storedPriorityMode;
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [editDescription, setEditDescription] = useState('');
  const [isAiEditOpen, setIsAiEditOpen] = useState(false);
  const [isAiApplyPending, setIsAiApplyPending] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const dependsSearchInputRef = useRef<HTMLInputElement>(null);
  const dependsListRef = useRef<HTMLDivElement>(null);
  const [showOnlyActive, setShowOnlyActive] = useState(true);
  const [forkFromMessageId, setForkFromMessageId] = useState<string | null>(
    null,
  );
  const [forkPrompt, setForkPrompt] = useState('');
  const isLiveFromStore = useStore((s) =>
    task_id ? !!s.liveTaskIds[task_id] : false,
  );
  const isStalledFromStore = useStore((s) =>
    task_id ? !!s.stalledTaskIds[task_id] : false,
  );
  // Same phase the board card shows for this task and store state.
  const taskPhase = task
    ? resolveTaskPhase(task, {
        isLive: isLiveFromStore,
        isStalledFromStore,
        readOnly: false,
      })
    : 'idle';
  const isRunning = taskPhase === 'running';

  // A tab the user (or a deep link) picked belongs to the task it was picked
  // on. A task without a pick starts on a default decided once per visit, so late-loading runs cannot make the tab jump. `Details` is
  // held back until the transcript has loaded: a task with messages (e.g. an
  // imported issue with comments) belongs on `Chat`.
  const [pickedTab, setPickedTab] = useState<{
    taskId: string;
    tab: TaskDetailTab;
  } | null>(null);
  const [defaultTabChoice, setDefaultTabChoice] = useState<{
    taskId: string;
    tab: TaskDetailTab;
  } | null>(null);
  // Leaving a task (another task, or closing the dialog) discards its pick, so
  // coming back to it starts from the default again.
  if (pickedTab && pickedTab.taskId !== task_id) setPickedTab(null);
  if (!task_id && defaultTabChoice) setDefaultTabChoice(null);
  let summaryDefaultTab: TaskDetailTab = 'chat';
  if (task_id && task && defaultTabChoice?.taskId !== task_id) {
    const params = new URLSearchParams(window.location.search);
    const hasExplicitIntent =
      !!detailTaskTab ||
      (params.get('taskId') === task_id && !!params.get('runId')) ||
      reviewRunIntent?.taskId === task_id;
    const hasStarted =
      taskPhase !== 'idle' ||
      (task.runCount ?? 0) > 0 ||
      runCount > 0 ||
      messages.length > 0;
    if (
      !hasExplicitIntent &&
      !hasStarted &&
      (isForkedParent || stage?.type === 'queue')
    ) {
      summaryDefaultTab = 'details';
    }
    // Chat is final at once; Details waits for the transcript response.
    if (summaryDefaultTab === 'chat' || !messagesPending) {
      setDefaultTabChoice({ taskId: task_id, tab: summaryDefaultTab });
    }
  }
  const defaultTab: TaskDetailTab =
    defaultTabChoice?.taskId === task_id
      ? defaultTabChoice.tab
      : summaryDefaultTab;
  const selectedTab: TaskDetailTab =
    pickedTab?.taskId === task_id ? pickedTab.tab : defaultTab;
  const setActiveTab = useCallback(
    (tab: TaskDetailTab) => {
      if (task_id) setPickedTab({ taskId: task_id, tab });
    },
    [task_id],
  );
  const showChanges = showsChangesTab(project);
  // Recordings only earns a tab slot once there is something to show (or the
  // list is still loading / failed to load, so the state stays explainable).
  const showRecordings =
    recordings.length > 0 || recordingsLoading || recordingsError;
  const activeTab: TaskDetailTab = isForkedParent
    ? 'details'
    : (selectedTab === 'changes' && !showChanges) ||
        (selectedTab === 'recordings' && !showRecordings)
      ? 'chat'
      : selectedTab;
  const chatRef = useRef<HTMLDivElement>(null);
  const chatContentRef = useRef<HTMLDivElement>(null);
  const tabContentRef = useRef<HTMLDivElement>(null);
  const tabScrollPositionsRef = useRef<Record<ScrollableTaskDetailTab, number>>(
    {
      chat: 0,
      history: 0,
      changes: 0,
      recordings: 0,
    },
  );
  const scrollTaskIdRef = useRef(task_id);
  const needsInitialChatPositionRef = useRef(true);
  // Tracks when the dialog's chat tab viewport is actually mounted. Radix
  // presence defers mounting the content a frame after the dialog opens, so
  // effects keyed on task_id alone can run before `chatRef.current` exists.
  const [chatViewportReady, setChatViewportReady] = useState(false);
  const setTabContentNode = useCallback(
    (node: HTMLDivElement | null) => {
      tabContentRef.current = node;
      chatRef.current = activeTab === 'chat' ? node : null;
      setChatViewportReady(!!node && activeTab === 'chat');
    },
    [activeTab],
  );
  const runJumpSpacerRef = useRef<HTMLDivElement>(null);
  const {
    scrollToBottom,
    settleToBottom,
    suspendAutoScroll,
    resumeAutoScroll,
  } = useSmartScroll(
    chatRef,
    [messages.length],
    // The viewport mounts after the commit that sets task_id, so the hook must
    // re-attach its scroll listeners and content ResizeObserver once it exists;
    // otherwise late Markdown/output growth is never followed after the
    // initial settle window.
    `${task_id ?? ''}:${activeTab}:${chatViewportReady}`,
    chatContentRef,
  );
  const latestOutputRun = useMemo(
    () =>
      runLogs.reduce<TaskRunLog | null>(
        (latest, run) =>
          !latest ||
          new Date(run.run_at).getTime() > new Date(latest.run_at).getTime()
            ? run
            : latest,
        null,
      ),
    [runLogs],
  );
  const outputRunIds = useMemo(
    () =>
      Array.from(
        new Set([
          ...messages
            .filter((message) => !!message.run_id)
            .map((message) => message.run_id!),
          ...(latestOutputRun ? [latestOutputRun.id] : []),
        ]),
      ),
    [latestOutputRun, messages],
  );
  const outputBootstrapRunIds = useMemo(
    () =>
      outputRunIds.filter(
        (runId) => !isRunning || runId !== currentTaskStreamRunId,
      ),
    [currentTaskStreamRunId, isRunning, outputRunIds],
  );
  const [outputPagesByRun, setOutputPagesByRun] = useState<
    Record<string, TaskOutputPage>
  >({});
  // Bootstrap whose requests have all settled (success or error), so the
  // transcript is not revealed before the sidecar output is spliced in.
  const outputBootstrapKey = `${task_id ?? ''}:${outputBootstrapRunIds.join(',')}`;
  const [outputSettledKey, setOutputSettledKey] = useState<string | null>(null);
  // Any new bootstrap (task or run list changed, dialog closed and reopened)
  // starts unsettled, even if an earlier one finished under the same key.
  const [trackedOutputKey, setTrackedOutputKey] = useState(outputBootstrapKey);
  if (trackedOutputKey !== outputBootstrapKey) {
    setTrackedOutputKey(outputBootstrapKey);
    setOutputSettledKey(null);
  }
  useEffect(() => {
    if (!task_id || outputBootstrapRunIds.length === 0) {
      setOutputPagesByRun((current) =>
        Object.keys(current).length === 0 ? current : {},
      );
      return;
    }
    let cancelled = false;
    // One failed run must not discard the pages that did load. Failed runs
    // stay out of the map, so their messages render the raw content until the
    // bootstrap key changes and the load is attempted again.
    Promise.allSettled(
      outputBootstrapRunIds.map(async (runId) => {
        const page = await fetchTaskOutput(
          project_id,
          task_id,
          32768,
          0,
          runId,
        );
        return page.runId === runId ? ([runId, page] as const) : null;
      }),
    )
      .then((results) => {
        if (!cancelled)
          setOutputPagesByRun(
            Object.fromEntries(
              results.flatMap((result) =>
                result.status === 'fulfilled' && result.value
                  ? [result.value]
                  : [],
              ),
            ),
          );
      })
      .finally(() => {
        if (!cancelled) setOutputSettledKey(outputBootstrapKey);
      });
    return () => {
      cancelled = true;
    };
  }, [outputBootstrapKey, outputBootstrapRunIds, project_id, task_id]);
  // The Chat tab stays hidden (previous task dimmed on a switch, blank on first
  // load) until the incoming transcript has loaded and stopped moving.
  const { gated: chatGated, previous: previousChat } = useTranscriptRevealGate({
    transcriptKey: task_id ?? null,
    enabled: activeTab === 'chat',
    ready:
      !messagesPending &&
      !runHistoryLoading &&
      (outputBootstrapRunIds.length === 0 ||
        outputSettledKey === outputBootstrapKey),
    mounted: chatViewportReady,
    scrollRef: chatRef,
  });
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  // Always points at the current task's draft key so stable callbacks can use it without deps
  const draftKeyRef = useRef(task_id ?? '');
  draftKeyRef.current = task_id ?? '';
  // An AI description PATCH can outlive the dialog view. Keep the current
  // task ID outside the async callback so a late response cannot update the
  // local description for a task opened afterward.
  const currentTaskIdRef = useRef(task_id);
  currentTaskIdRef.current = task_id;
  // Scroll height before loading older messages, used to restore position after prepend
  const prevScrollHeightRef = useRef(0);
  const [copiedTaskId, setCopiedTaskId] = useState(false);
  const [copiedBranch, setCopiedBranch] = useState(false);
  const recordingScrollAnchorRef = useRef<{
    filename: string;
    offset: number;
  } | null>(null);
  const [selectedQueueStageId, setSelectedQueueStageId] = useState('');
  // A stage picked for another project may not exist here; ignore it then.
  const validQueueStageId = executeStages.some(
    (s) => s.id === selectedQueueStageId,
  )
    ? selectedQueueStageId
    : '';
  // Matches the stage handleQueue falls back to when nothing is picked.
  const displayedQueueStageId =
    validQueueStageId || (activeStage?.id ?? executeStages[0]?.id);
  // Run a user clicked in the Runs tab that we still need to scroll to once the
  // chat tab is mounted; and the run whose divider should flash to confirm.
  const [pendingJumpRunId, setPendingJumpRunId] = useState<string | null>(null);
  const pendingJumpOwnerRef = useRef<{
    taskId: string | null;
    tab: TaskDetailTab;
  } | null>(null);
  const [highlightRunId, setHighlightRunId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedRecording(null);
  }, [task_id]);

  useEffect(() => {
    if (activeTab !== 'recordings') {
      setSelectedRecording(null);
    }
  }, [activeTab]);

  const selectedRecordingFilename =
    selectedRecording?.taskId === task_id ? selectedRecording.filename : null;

  useEffect(() => {
    if (
      selectedRecordingFilename &&
      !recordings.some(
        (recording) => recording.filename === selectedRecordingFilename,
      )
    ) {
      setSelectedRecording(null);
    }
  }, [recordings, selectedRecordingFilename]);

  const taskVerdicts = useMemo(() => extractTaskVerdicts(messages), [messages]);

  const selectTab = useCallback(
    (nextTab: TaskDetailTab) => {
      if (activeTab !== 'details' && tabContentRef.current) {
        tabScrollPositionsRef.current[activeTab] =
          tabContentRef.current.scrollTop;
      }
      setActiveTab(nextTab);
    },
    [activeTab, setActiveTab],
  );

  // ARIA tabs keyboard model: arrows/Home/End move focus across the rendered
  // tabs and activate them (automatic activation) through `selectTab`.
  const handleTabListKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const tabs = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="tab"][data-tab]',
        ),
      );
      const current = (event.target as HTMLElement).closest<HTMLElement>(
        '[role="tab"]',
      );
      const index = current ? tabs.indexOf(current as HTMLButtonElement) : -1;
      if (index < 0) return;
      let nextIndex: number;
      switch (event.key) {
        case 'ArrowRight':
          nextIndex = (index + 1) % tabs.length;
          break;
        case 'ArrowLeft':
          nextIndex = (index - 1 + tabs.length) % tabs.length;
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = tabs.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      const nextTab = tabs[nextIndex];
      nextTab.focus();
      selectTab(nextTab.dataset.tab as TaskDetailTab);
    },
    [selectTab],
  );

  useEffect(() => {
    if (!task_id || !detailTaskTab) return;
    selectTab(detailTaskTab);
    setDetailTaskTab(null);
  }, [detailTaskTab, selectTab, setDetailTaskTab, task_id]);

  // Use the same Files preview boundary for group and repository links.
  // The pending activation also reveals a previously hidden workspace pane.
  const openArtifact = useCallback(
    (
      artifactPath: string,
      fallbackContent?: string,
      source: 'group' | 'repo' = 'group',
    ) => {
      const filename = artifactPath.split('/').at(-1) || 'artifact.md';
      useStore.getState().openPreviewTab(project_id, {
        id:
          source === 'repo'
            ? `repo:main:${artifactPath}`
            : `group:${artifactPath}`,
        title: filename,
        kind: 'file',
        source,
        path: artifactPath,
        ...(source === 'repo' ? { repoContext: 'main' as const } : {}),
        ...(fallbackContent != null ? { fallbackContent } : {}),
      });
    },
    [project_id],
  );

  const handleDialogOpenAutoFocus = useCallback(() => {
    if (activeTab !== 'chat') return;
    needsInitialChatPositionRef.current = false;
    settleToBottom();
  }, [activeTab, settleToBottom]);

  useLayoutEffect(() => {
    const pendingJumpOwner = pendingJumpOwnerRef.current;
    if (
      pendingJumpOwner &&
      (pendingJumpOwner.taskId !== task_id ||
        activeTab !== pendingJumpOwner.tab)
    ) {
      pendingJumpOwnerRef.current = null;
      resumeAutoScroll();
      setPendingJumpRunId(null);
    }
    const taskChanged = scrollTaskIdRef.current !== task_id;
    if (taskChanged) {
      tabScrollPositionsRef.current = {
        chat: 0,
        history: 0,
        changes: 0,
        recordings: 0,
      };
      scrollTaskIdRef.current = task_id;
      needsInitialChatPositionRef.current = true;
    }
    // Fresh Chat tabs have no position to restore. Leave them for the bounded
    // initial settle below instead of restoring the default `0` after
    // smart-scroll has already moved them to the latest transcript content.
    if (
      activeTab !== 'details' &&
      tabContentRef.current &&
      !(activeTab === 'chat' && needsInitialChatPositionRef.current)
    ) {
      tabContentRef.current.scrollTop =
        tabScrollPositionsRef.current[activeTab];
    }
  }, [activeTab, resumeAutoScroll, task_id]);

  // A task may be selected while another tab is active. Position the first Chat
  // frame before paint, then let the bounded settle window follow delayed
  // Markdown/media layout. Saved positions still win on later tab switches.
  useLayoutEffect(() => {
    if (
      !task_id ||
      activeTab !== 'chat' ||
      !needsInitialChatPositionRef.current
    )
      return;
    needsInitialChatPositionRef.current = false;
    settleToBottom();
  }, [activeTab, task_id, settleToBottom]);

  // A completed run changes task metadata and can add recordings. Refetch with
  // the same query key so existing video elements stay mounted while the list
  // is refreshed.
  useEffect(() => {
    if (!task_id || isForkedParent) return;
    void refetchRecordings();
  }, [
    task_id,
    isForkedParent,
    task?.status,
    task?.completed_at,
    refetchRecordings,
  ]);

  // New recordings are prepended. Preserve the first visible existing row at
  // its current viewport offset, so a recording being watched does not jump
  // down when the refreshed list gains a newer item above it.
  useLayoutEffect(() => {
    if (activeTab !== 'recordings') {
      recordingScrollAnchorRef.current = null;
      return;
    }

    const container = tabContentRef.current;
    if (!container) return;
    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-ui="task-recording"]'),
    );
    const previousAnchor = recordingScrollAnchorRef.current;
    if (previousAnchor) {
      const anchor = rows.find(
        (row) => row.dataset.recordingFilename === previousAnchor.filename,
      );
      if (anchor) {
        const currentOffset =
          anchor.getBoundingClientRect().top -
          container.getBoundingClientRect().top;
        container.scrollTop += currentOffset - previousAnchor.offset;
      }
    }

    const containerBounds = container.getBoundingClientRect();
    const visibleRow = rows.find((row) => {
      const bounds = row.getBoundingClientRect();
      return (
        bounds.bottom > containerBounds.top &&
        bounds.top < containerBounds.bottom
      );
    });
    if (visibleRow?.dataset.recordingFilename) {
      recordingScrollAnchorRef.current = {
        filename: visibleRow.dataset.recordingFilename,
        offset: visibleRow.getBoundingClientRect().top - containerBounds.top,
      };
    }
  }, [activeTab, recordings]);

  // Jump from a Runs-tab row to the matching run divider in the chat.
  const handleJumpToRun = useCallback(
    (runId: string) => {
      // The target divider takes precedence over both fresh-open settling and
      // lazy-content auto-follow until its own ResizeObserver has finished.
      pendingJumpOwnerRef.current = { taskId: task_id, tab: 'chat' };
      suspendAutoScroll();
      needsInitialChatPositionRef.current = false;
      selectTab('chat');
      setPendingJumpRunId(runId);
    },
    [selectTab, suspendAutoScroll, task_id],
  );

  // A score badge requests one targeted review jump. The query can retain
  // invalidated cached data while a review completion refetch is in flight,
  // so explicitly await a fresh response before consuming the request. This
  // prevents an older cached review (or an explicit null from that cache)
  // from winning the one-shot navigation.
  useEffect(() => {
    if (!reviewRunIntent || reviewRunIntent.taskId !== task_id) return;

    let cancelled = false;
    void refetchRunHistory().then((result) => {
      if (cancelled) return;

      setReviewRunIntent(null);
      // Only a successful refetch is authoritative. A failed refetch can
      // resolve with cached data, and a successful response may still have no
      // payload; neither case should select an older review or leave the
      // one-shot intent armed for a later dialog open.
      if (!result.isSuccess || !result.data) {
        selectTab('chat');
        return;
      }

      const authoritativeRunHistory = result.data;
      const latestScoredRun = Object.prototype.hasOwnProperty.call(
        authoritativeRunHistory,
        'latest_scored_review_run',
      )
        ? authoritativeRunHistory.latest_scored_review_run
        : getLatestScoredReviewRun(authoritativeRunHistory.runs);
      if (latestScoredRun) {
        handleJumpToRun(latestScoredRun.id);
      } else {
        selectTab('chat');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    handleJumpToRun,
    refetchRunHistory,
    reviewRunIntent,
    setReviewRunIntent,
    selectTab,
    task_id,
  ]);

  useEffect(() => {
    if (task_id && reviewRunIntent && reviewRunIntent.taskId !== task_id) {
      setReviewRunIntent(null);
    }
  }, [reviewRunIntent, setReviewRunIntent, task_id]);

  // A (task, run) deep link is one-shot per page session: it positions the
  // transcript when the dialog first opens for that link. Re-firing it on
  // every close/reopen would re-arm the run jump (suspended settling) and
  // strand the reopened chat mid-transcript instead of settling at the
  // latest content. A fresh page load resets the ref, so shared links still
  // navigate to their run on first open.
  const consumedDeepLinkRef = useRef<{ taskId: string; runId: string } | null>(
    null,
  );

  useEffect(() => {
    const runId = new URLSearchParams(window.location.search).get('runId');
    const deepLinkedTaskId = new URLSearchParams(window.location.search).get(
      'taskId',
    );
    if (!runId || !task_id || deepLinkedTaskId !== task_id) return;
    if (
      consumedDeepLinkRef.current?.taskId === task_id &&
      consumedDeepLinkRef.current.runId === runId
    )
      return;
    consumedDeepLinkRef.current = { taskId: task_id, runId };
    handleJumpToRun(runId);
  }, [handleJumpToRun, task_id]);

  // Position the chat on the run clicked in the Runs tab, anchored on the
  // run's `run_start` divider marker. If the anchor isn't in the loaded pages
  // yet, older pages are fetched and the effect re-runs.
  useEffect(() => {
    const pendingJumpOwner = pendingJumpOwnerRef.current;
    if (
      activeTab !== 'chat' ||
      !pendingJumpRunId ||
      pendingJumpOwner?.taskId !== task_id ||
      pendingJumpOwner.tab !== 'chat'
    )
      return;
    const runId = pendingJumpRunId;
    const container = chatRef.current;
    if (!container) {
      // The jump was armed before the dialog's chat viewport mounted (the
      // deep-link open race). Keep it pending — the effect re-runs when the
      // viewport is ready (chatViewportReady) — instead of discarding it,
      // which would leave the transcript stranded at the bottom of the first
      // page only. Closing the dialog or leaving the chat tab clears the
      // owner via the stale-owner check above.
      return;
    }

    const target: HTMLElement | null = container.querySelector(
      `[data-run-id="${runId}"]`,
    );

    if (!target) {
      if (messagesLoading || isFetchingOlderMessages) return;
      // Anchor not in loaded messages — pull older pages and retry on the
      // next `messages` update; an in-flight fetch keeps the jump pending
      // until it lands, and only an exhausted transcript gives the jump up.
      if (hasOlderMessages) {
        fetchOlderMessages();
      } else {
        pendingJumpOwnerRef.current = null;
        resumeAutoScroll();
        setPendingJumpRunId(null);
      }
      return;
    }

    const el = target;
    // MarkdownContent is React.lazy and code blocks are highlighted after
    // load, so on a freshly remounted chat tab the message bodies reflow
    // asynchronously — well after the initial commit — and shift the anchor.
    // Re-align the divider just below the top of the chat viewport on every
    // content-size change (ResizeObserver) until layout
    // goes quiet, then finalize. A hard cap guards against a never-settling
    // stream. This tracks shifts of any size/direction, so late reflow can't
    // leave the run separator partway down the viewport.
    const alignWithTopMargin = () => {
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const offsetTop = eRect.top - cRect.top + container.scrollTop;
      const targetScrollTop = Math.max(0, offsetTop - 5);
      // A short final run may not leave enough content below its divider for
      // the browser to scroll that divider up to its top margin. Add only
      // the temporary trailing space needed to make the requested position
      // reachable. The spacer is unmounted when leaving the Chat tab.
      const spacer = runJumpSpacerRef.current;
      if (spacer) {
        const contentHeightWithoutSpacer =
          container.scrollHeight - spacer.offsetHeight;
        const requiredHeight = Math.max(
          0,
          targetScrollTop -
            (contentHeightWithoutSpacer - container.clientHeight),
        );
        if (Math.abs(spacer.offsetHeight - requiredHeight) > 1) {
          spacer.style.height = `${Math.ceil(requiredHeight)}px`;
        }
      }
      container.scrollTo({
        top: targetScrollTop,
        behavior: 'auto',
      });
    };

    let ro: ResizeObserver | null = null;
    let quietTimer = 0;
    let hardTimer = 0;
    let finished = false;

    function finalize() {
      if (finished) return;
      finished = true;
      ro?.disconnect();
      ro = null;
      clearTimeout(quietTimer);
      clearTimeout(hardTimer);
      setHighlightRunId(runId);
      pendingJumpOwnerRef.current = null;
      resumeAutoScroll();
      setPendingJumpRunId(null);
    }

    function onResize() {
      if (finished) return;
      alignWithTopMargin();
      // If no further layout change for 300ms, consider it settled.
      clearTimeout(quietTimer);
      quietTimer = window.setTimeout(finalize, 300);
    }

    // Hard cap: finalize after 3s no matter what (covers slow chunk + highlight).
    hardTimer = window.setTimeout(finalize, 3000);

    const contentEl = container.firstElementChild as HTMLElement | null;
    if (contentEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(contentEl);
      alignWithTopMargin(); // immediate; the observer's initial fire also re-aligns
    } else {
      // No ResizeObserver — best-effort single alignment + short finalize.
      alignWithTopMargin();
      quietTimer = window.setTimeout(finalize, 300);
    }

    return () => {
      finished = true;
      ro?.disconnect();
      clearTimeout(quietTimer);
      clearTimeout(hardTimer);
    };
  }, [
    activeTab,
    chatViewportReady,
    pendingJumpRunId,
    messages,
    hasOlderMessages,
    isFetchingOlderMessages,
    fetchOlderMessages,
    messagesLoading,
    resumeAutoScroll,
  ]);

  // Flash the run divider briefly once a jump lands on it.
  useEffect(() => {
    if (!highlightRunId) return;
    const t = setTimeout(() => setHighlightRunId(null), 2000);
    return () => clearTimeout(t);
  }, [highlightRunId]);

  // Git diff of the task-owned checkout against its branch base, including
  // live edits while that checkout is active. Fetched only when the Changes
  // tab is open; re-keyed by status/completed_at so it refreshes as the task
  // progresses and commits per stage.
  const {
    data: taskDiff,
    isLoading: taskDiffLoading,
    isError: taskDiffError,
    refetch: refetchTaskDiff,
  } = useQuery<ConversationDiff>({
    queryKey: task_id
      ? [
          ...queryKeys.taskDiff.all(project_id, task_id),
          task?.status,
          task?.completed_at ?? null,
        ]
      : ['taskDiff', 'none'],
    queryFn: () => getTaskDiff(project_id, task_id!),
    enabled: !!task_id && activeTab === 'changes' && showChanges,
    staleTime: 0,
  });
  const changedFileCount = taskDiff?.files?.length ?? 0;

  // The dialog stays mounted across tasks and projects: drop per-task fork mode
  // and the picked execute stage when switching or closing.
  useEffect(() => {
    setForkFromMessageId(null);
    setForkPrompt('');
    setSelectedQueueStageId('');
  }, [task_id, project_id]);

  // Sync fields when task changes (dialog opens or switches task)
  useEffect(() => {
    if (task) {
      for (const field of HEADER_FIELDS)
        applyHeaderValues(serverHeaderValues(task, field));
      headerDirtyRef.current = { ...NO_HEADER_DIRTY };
      setPriorityOverride(null);
      setEditDescription(task.description || '');
      setIsEditingDescription(false);
      setIsAiEditOpen(false);
      setSearchQuery('');
    }
    prevScrollHeightRef.current = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);

  // Follow external edits (agent/MCP/other users) for header fields the user
  // has not touched; dirty fields keep the user's value.
  const serverRuntimeKey = JSON.stringify([
    task?.runtimeSelection ?? null,
    task?.runtimeSelectionStage ?? null,
  ]);
  const serverDependsOnKey = JSON.stringify(task?.depends_on_ids ?? []);
  const serverSkipKey = JSON.stringify(task?.skip_stages ?? []);
  const serverAbVariantsKey = JSON.stringify(
    task ? taskVariantSelection(task) : [],
  );
  const serverCoStagesKey = JSON.stringify(task ? taskCoStages(task) : []);
  useEffect(() => {
    if (!task) return;
    for (const field of HEADER_FIELDS) {
      if (!headerDirtyRef.current[field])
        applyHeaderValues(serverHeaderValues(task, field));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    task?.title,
    serverRuntimeKey,
    serverDependsOnKey,
    serverSkipKey,
    serverAbVariantsKey,
    serverCoStagesKey,
  ]);

  // After older messages are prepended, restore the scroll position so the
  // user stays at the same visual spot instead of jumping to the top.
  useEffect(() => {
    if (prevScrollHeightRef.current > 0 && chatRef.current) {
      chatRef.current.scrollTop =
        chatRef.current.scrollHeight - prevScrollHeightRef.current;
      prevScrollHeightRef.current = 0;
    }
  }, [messages]);

  // Load older messages when the user scrolls near the top of the chat area.
  const handleChatScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (
        e.currentTarget.scrollTop < 100 &&
        hasOlderMessages &&
        !isFetchingOlderMessages
      ) {
        prevScrollHeightRef.current = e.currentTarget.scrollHeight;
        fetchOlderMessages();
      }
    },
    [hasOlderMessages, isFetchingOlderMessages, fetchOlderMessages],
  );

  const handleTabContentScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (activeTab === 'details') return;
      tabScrollPositionsRef.current[activeTab] = e.currentTarget.scrollTop;
      if (activeTab === 'chat') handleChatScroll(e);
    },
    [activeTab, handleChatScroll],
  );

  const buildHeaderUpdates = useCallback(
    () =>
      task
        ? buildHeaderUpdatesFor(
            task,
            headerEditRef.current,
            headerDirtyRef.current,
          )
        : {},
    [task],
  );

  // Header fields save the moment they change. Saves run one after another and
  // each diffs the latest edit values against the stored task, so quick
  // successive toggles never overwrite one another. Only `field` is sent; a
  // draft of another field (the title) is left alone. A rejected save (the
  // mutation already toasted) restores the stored value, except for text the
  // user typed, which stays for a retry.
  const headerSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const headerSavesInFlightRef = useRef(0);
  const persistHeaderField = useCallback(
    (
      field: keyof HeaderDirty,
      patch: Partial<HeaderEditValues> = {},
      keepDraftOnError = false,
    ) => {
      if (!task_id) return;
      const taskId = task_id;
      const readStoredTask = () =>
        queryClient
          .getQueryData<Task[]>(queryKeys.tasks.list(project_id))
          ?.find((f) => f.id === taskId);
      headerDirtyRef.current[field] = true;
      headerEditRef.current = { ...headerEditRef.current, ...patch };
      applyHeaderValues(patch);
      headerSavesInFlightRef.current += 1;
      const run = async () => {
        try {
          const stored = readStoredTask();
          if (!stored || currentTaskIdRef.current !== taskId) return;
          const submitted = headerEditRef.current;
          const updates = buildHeaderUpdatesFor(stored, submitted, {
            ...NO_HEADER_DIRTY,
            [field]: true,
          });
          let failed = false;
          if (Object.keys(updates).length > 0) {
            try {
              await updateTaskAsync({ task_id: taskId, data: updates });
            } catch {
              failed = true;
            }
          }
          if (currentTaskIdRef.current !== taskId) return;
          if (failed && keepDraftOnError) return;
          // A newer edit of this field is queued and owns the dirty flag.
          if (!sameHeaderField(field, headerEditRef.current, submitted)) return;
          headerDirtyRef.current[field] = false;
          const restored = failed ? readStoredTask() : undefined;
          if (restored) applyHeaderValues(serverHeaderValues(restored, field));
        } finally {
          headerSavesInFlightRef.current -= 1;
        }
      };
      headerSaveChainRef.current = headerSaveChainRef.current.then(run);
    },
    [task_id, project_id, queryClient, updateTaskAsync, applyHeaderValues],
  );

  // Resolves true when there was nothing to save or the save succeeded, false
  // when it failed (useUpdateTask reports the error) so callers can abort.
  const handleSaveHeader = useCallback(async (): Promise<boolean> => {
    if (!task_id) return false;
    await headerSaveChainRef.current;
    const updates = buildHeaderUpdates();
    if (Object.keys(updates).length === 0) return true;
    const submitted = headerEditRef.current;
    try {
      await updateMutation.mutateAsync({ task_id, data: updates });
    } catch {
      // The optimistic update was rolled back; the user's edit must survive.
      return false;
    }
    clearSentHeaderDirty(
      headerDirtyRef.current,
      updates,
      headerEditRef.current,
      submitted,
    );
    return true;
  }, [task_id, buildHeaderUpdates, updateMutation]);

  // Persists dirty header edits before leaving the task (navigate or close).
  // Resolves false when the save fails or another save is in flight, so the
  // caller stays on the task and the user can retry without losing the edit.
  const saveHeaderBeforeLeaving = useCallback(async (): Promise<boolean> => {
    // A header field save of this dialog is no reason to refuse: wait for it.
    if (
      !task_id ||
      (updateMutation.isPending && headerSavesInFlightRef.current === 0)
    )
      return false;
    await headerSaveChainRef.current;
    const updates = buildHeaderUpdates();
    // An open description editor with a changed, non-empty draft is saved
    // with the header fields so leaving never silently discards it.
    if (
      isEditingDescription &&
      task &&
      editDescription.trim() &&
      editDescription !== (task.description || '')
    ) {
      updates.description = editDescription;
    }
    try {
      if (Object.keys(updates).length > 0) {
        await updateMutation.mutateAsync({ task_id, data: updates });
      }
      return true;
    } catch {
      // useUpdateTask reports the error and restores its optimistic update.
      return false;
    }
  }, [
    task_id,
    task,
    updateMutation,
    buildHeaderUpdates,
    isEditingDescription,
    editDescription,
  ]);

  const handleNavigateTask = useCallback(
    async (targetTaskId: string | undefined) => {
      if (!targetTaskId) return;
      if (await saveHeaderBeforeLeaving()) setTaskId(targetTaskId);
    },
    [saveHeaderBeforeLeaving, setTaskId],
  );

  const handleCloseDialog = useCallback(async () => {
    if (!(await saveHeaderBeforeLeaving())) return;
    setReviewRunIntent(null);
    setTaskId(null);
  }, [saveHeaderBeforeLeaving, setTaskId]);

  // Copies the shareable board deep link (/board/<project>?taskId=<task>).
  const handleCopyTaskLink = useCallback(async () => {
    if (!task) return;
    const url = `${window.location.origin}/board/${encodeURIComponent(
      project_id,
    )}?taskId=${encodeURIComponent(task.id)}`;
    if (await copyToClipboard(url)) {
      toast.success(t('dialog.linkCopied'));
    } else {
      toast.error(t('dialog.linkCopyError'));
    }
  }, [project_id, task, t]);

  // The run lookup is async: read the latest save callback afterwards so edits
  // typed while it was pending are persisted, not discarded by the navigation.
  const saveHeaderRef = useRef(saveHeaderBeforeLeaving);
  saveHeaderRef.current = saveHeaderBeforeLeaving;

  const handleOpenSourceRun = useCallback(
    async (runId: string) => {
      const startedOnTaskId = currentTaskIdRef.current;
      try {
        const location = await getActiveRunLocation(runId);
        if (currentTaskIdRef.current !== startedOnTaskId) return;
        if (
          (location.taskId || location.conversationId) &&
          !(await saveHeaderRef.current())
        ) {
          return;
        }
        if (currentTaskIdRef.current !== startedOnTaskId) return;
        if (location.taskId) {
          setTaskId(location.taskId);
          await navigate({
            to: '/board/$projectId',
            params: { projectId: location.projectId },
            search: { taskId: location.taskId, runId } as never,
          });
          return;
        }
        if (location.conversationId) {
          setTaskId(null);
          await navigate({
            to: '/chat/$projectId',
            params: { projectId: location.projectId },
            search: { conversationId: location.conversationId, runId } as never,
          });
          return;
        }
        toast.error(t('sourceRun.noLink'));
      } catch (error) {
        console.error('Failed to locate source run:', error);
        toast.error(t('sourceRun.openError'));
      }
    },
    [navigate, setTaskId, t],
  );

  const handleChangePriority = useCallback(
    (mode: 'next' | 'top') => {
      if (!task_id || !tasks) return;
      const requestId = ++priorityRequestSeqRef.current;
      setPriorityOverride({ taskId: task_id, mode, requestId });
      let newPriority: number;
      if (mode === 'top') {
        const minPriority = tasks.reduce(
          (min, f) => Math.min(min, f.priority),
          0,
        );
        newPriority = minPriority - 1000;
      } else {
        const maxPriority = tasks.reduce(
          (max, f) => Math.max(max, f.priority),
          -1000,
        );
        newPriority = maxPriority + 1000;
      }
      // Hold the chosen value for the whole PATCH. On success the list cache
      // already carries the new priority; on failure it is rolled back (the
      // mutation's own onError shows the toast). Either way the select then
      // follows the stored priority again. The promise settles even if a later
      // save replaces the mutation observer, and only this request's override
      // is released.
      updateMutation
        .mutateAsync({ task_id, data: { priority: newPriority } })
        .catch(() => undefined)
        .finally(() =>
          setPriorityOverride((current) =>
            current?.requestId === requestId ? null : current,
          ),
        );
    },
    [task_id, tasks, updateMutation],
  );

  const handleSaveDescription = useCallback(() => {
    if (!task_id || !task) return;
    // Close the editor only once the PATCH succeeded: on a rejected update
    // (e.g. running-task 409) the typed text must stay editable for a retry.
    updateMutation.mutate(
      { task_id, data: { description: editDescription } },
      {
        onSuccess: () => {
          if (currentTaskIdRef.current === task_id) {
            setIsEditingDescription(false);
          }
        },
      },
    );
  }, [task_id, task, editDescription, updateMutation]);

  const handleApplyAiDescription = useCallback(
    async (draft: string) => {
      const appliedTaskId = task_id;
      if (!appliedTaskId) return;
      // Await persistence: the panel closes only after the PATCH succeeds
      // and surfaces (with retry) a failed update, e.g. a running-task 409.
      setIsAiApplyPending(true);
      try {
        await updateTaskAsync({
          task_id: appliedTaskId,
          data: { description: draft },
        });
        if (currentTaskIdRef.current === appliedTaskId) {
          setEditDescription(draft);
        }
      } finally {
        setIsAiApplyPending(false);
      }
    },
    [task_id, updateTaskAsync],
  );

  const handleCloseAiEdit = useCallback(() => setIsAiEditOpen(false), []);

  const handleChatAboutTask = useCallback(async () => {
    if (!task || isCreatingTaskChat) return;
    if (!(await saveHeaderBeforeLeaving())) return;
    const chatTask = {
      ...task,
      title: editTitle.trim() || task.title,
      description: editDescription,
    };
    const draft = taskChatDraft(chatTask);

    setIsCreatingTaskChat(true);
    try {
      // Create the conversation before navigating so this action always starts
      // in a fresh conversation, even when another conversation is selected.
      // Only bind to a worktree when both pieces of task metadata are present
      // and nonblank; incomplete metadata should retain the ordinary
      // project-chat fallback.
      const conversation = await createConversation(
        project_id,
        taskChatConversationOptions(chatTask),
      );
      const store = useStore.getState();
      store.setActiveConvForProject(project_id, conversation.id);
      store.saveDraftByKey(`${project_id}:${conversation.id}`, draft);
      queryClient.invalidateQueries({
        queryKey: queryKeys.conversations.all(project_id),
      });
      setTaskId(null);
      navigate({ to: '/chat/$projectId', params: { projectId: project_id } });
    } catch (error) {
      console.error('Failed to create task chat:', error);
      toast.error(t('chatAboutTask.error'));
    } finally {
      setIsCreatingTaskChat(false);
    }
  }, [
    task,
    editDescription,
    editTitle,
    project_id,
    queryClient,
    isCreatingTaskChat,
    saveHeaderBeforeLeaving,
    setTaskId,
    navigate,
    t,
  ]);

  const handleToggleDependency = (id: string) => {
    const current = headerEditRef.current.dependsOn;
    persistHeaderField('dependsOn', {
      dependsOn: current.includes(id)
        ? current.filter((d) => d !== id)
        : [...current, id],
    });
  };

  const handleClearDependencies = () =>
    persistHeaderField('dependsOn', { dependsOn: [] });

  const filteredTasks = useMemo(() => {
    return (tasks || [])
      .filter((f) => {
        if (f.id === task_id) return false;
        // A task that depends on this one would create a cycle. Keep it listed
        // only if it is already selected so it can still be removed.
        if (
          f.depends_on_ids?.includes(task_id!) &&
          !editDependsOn.includes(f.id)
        )
          return false;
        // An A/B experiment is listed by its parent only (the parent follows
        // the picked winner). Keep a variant listed if it is already selected.
        if (taskAbParentId(f) !== null && !editDependsOn.includes(f.id))
          return false;

        const matchesSearch =
          f.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          f.description?.toLowerCase().includes(searchQuery.toLowerCase());
        if (!matchesSearch) return false;

        if (showOnlyActive) {
          if (f.archived) return false;
          const stage = findStage(stages, f.status);
          if (stage?.type === 'done') return false;
        }

        return true;
      })
      .sort((a, b) => b.priority - a.priority);
  }, [tasks, searchQuery, showOnlyActive, stages, task_id, editDependsOn]);

  // Every selected dependency, falling back to its id when the task is not in
  // the loaded list, so no dependency is ever hidden from the user.
  const dependsOnItems = useMemo(
    () =>
      editDependsOn.map((id) => {
        const found = (tasks || []).find((f) => f.id === id);
        return { id, title: found?.title ?? id, status: found?.status };
      }),
    [tasks, editDependsOn],
  );

  // Downstream tasks that list this one in depends_on_ids, shown as a
  // read-only "Blocks" list next to the dependencies.
  const blocksItems = useMemo(
    () =>
      task_id
        ? (tasks || [])
            .filter(
              (candidate) =>
                candidate.id !== task_id &&
                !candidate.archived &&
                candidate.depends_on_ids?.includes(task_id),
            )
            .sort((a, b) => b.priority - a.priority)
        : [],
    [tasks, task_id],
  );

  // Stages the user can choose to skip during auto-advance. Skipping is only
  // meaningful for active / review stages — done/queue are terminal waypoints
  // (queue = where the task lands before run; done = end of pipeline), so we
  // hide them. `inactive` stages are excluded since they don't auto-advance
  // to themselves anyway.
  const skippableStages = useMemo(
    () =>
      activeStages.filter(
        (s) =>
          s.type === 'active' || s.type === 'testing' || s.type === 'review',
      ),
    [activeStages],
  );

  const handleToggleSkipStage = useCallback(
    (stageId: string) => {
      const current = headerEditRef.current.skipStages;
      persistHeaderField('skipStages', {
        skipStages: current.includes(stageId)
          ? current.filter((id) => id !== stageId)
          : [...current, stageId],
      });
    },
    [persistHeaderField],
  );

  const {
    pending: pendingAttachments,
    removeAt: removeAttachment,
    clear: clearAttachments,
    addFiles,
    handlePaste: handleAttachmentPaste,
  } = usePasteAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The composer textarea is uncontrolled and mounts after the task-change
  // effect (dialog reopen, Details -> Chat tab switch), so restore the saved
  // draft whenever it mounts. A non-empty value is user text; keep it.
  const setChatInput = useCallback((node: HTMLTextAreaElement | null) => {
    chatInputRef.current = node;
    if (node && !node.value) {
      node.value = useStore.getState().draftByKey[draftKeyRef.current] ?? '';
    }
  }, []);
  const readDraft = useCallback(() => chatInputRef.current?.value ?? '', []);
  const clearDraft = useCallback(() => {
    if (chatInputRef.current) {
      chatInputRef.current.value = '';
    }
  }, []);
  const sendMessageMutation = useMutation({
    // The target task is bound when the send starts: the dialog stays mounted
    // across Next/Prev, so a late upload or response must not reach another task.
    mutationFn: ({
      taskId,
      content,
      questionAnswer,
    }: {
      taskId: string;
      content: string;
      questionAnswer?: TaskMessage['questionAnswer'];
    }) => sendTaskMessage(project_id, taskId, content, questionAnswer),
    onSuccess: (_, { taskId }) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.messages.all(project_id, taskId),
      });
      useStore.getState().clearDraftByKey(taskId);
      if (draftKeyRef.current === taskId) {
        clearDraft();
        clearAttachments();
      }
    },
    // Draft and attachment chips stay in place so the user can retry.
    onError: (err: Error) =>
      toast.error(
        err.message
          ? t('sendMessage.errorDetail', { message: err.message })
          : t('sendMessage.error'),
      ),
  });

  // Clear the sent prompt (textarea, persisted draft and attachment chips) only
  // once the run was accepted; on error all stay so the user can retry.
  const startRerun = useCallback(
    (
      taskId: string,
      vars: Parameters<typeof executeMutation.mutate>[0],
      sentPrompt: boolean,
    ) => {
      executeMutation.mutate(
        vars,
        sentPrompt
          ? {
              onSuccess: () => {
                if (draftKeyRef.current === taskId) {
                  clearDraft();
                  clearAttachments();
                }
                useStore.getState().clearDraftByKey(taskId);
              },
            }
          : undefined,
      );
    },
    [executeMutation, clearDraft, clearAttachments],
  );

  // Restore persisted draft (or clear) when switching tasks / opening dialog
  useEffect(() => {
    const savedDraft = task_id
      ? (useStore.getState().draftByKey[task_id] ?? '')
      : '';
    if (chatInputRef.current) {
      chatInputRef.current.value = savedDraft;
    }
    clearAttachments();
  }, [task_id, clearAttachments]);

  const open = !!task_id;

  const isQueued = taskPhase === 'queued';
  const isPreparing = taskPhase === 'preparing';

  // Live elapsed timer for running tasks
  const elapsed = useElapsedTime(task?.started_at, isRunning);

  // Static duration for completed/failed tasks
  const completedDuration = useMemo(() => {
    if (!task?.started_at || !task?.completed_at) return null;
    const ms =
      new Date(task.completed_at).getTime() -
      new Date(task.started_at).getTime();
    return ms > 0 ? ms : null;
  }, [task?.started_at, task?.completed_at]);

  const handleDelete = async () => {
    if (!task_id) return;
    const confirmed = await confirmAction(t('deleteTask.message'), {
      title: t('deleteTask.title'),
      confirmLabel: t('common:delete'),
      cancelLabel: t('common:cancel'),
      destructive: true,
    });
    if (!confirmed) return;
    deleteMutation.mutate(task_id);
    setTaskId(null);
  };

  const handleToggleArchive = async () => {
    if (!task_id) return;
    const mayHaveWorktree =
      !task?.archived &&
      !task?.merge_commit &&
      !!(task?.worktree_path || task?.branch_name);
    if (
      mayHaveWorktree &&
      !(await confirmAction(t('archiveTask.message'), {
        title: t('archiveTask.title'),
        confirmLabel: t('archiveTask.confirm'),
        cancelLabel: t('common:cancel'),
        destructive: true,
      }))
    )
      return;
    updateMutation.mutate({
      task_id,
      data: { archived: !task?.archived },
    });
  };

  const [moveOpen, setMoveOpen] = useState(false);
  const moveMutation = useMoveTaskToProject(project_id, (moved) => {
    setMoveOpen(false);
    setTaskId(null);
    void moved;
  });

  const handleMoveToProject = (targetId: string) => {
    if (!task_id) return;
    moveMutation.mutate({ task_id, target_project_id: targetId });
  };

  // While the dialog is open (and no sub-dialog or open menu owns the
  // keyboard), Alt+←/→ steps to the previous/next card in the stage; [/]
  // does the same unless focus is in an editable element, where the
  // characters type normally.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (moveOpen || recordingDeleteTarget !== null) return;
      // The task dialog itself is one role="dialog"; any second one is a
      // nested sub-dialog (move, recording delete, A/B variant merge/dismiss
      // confirm, shared confirm host) that owns focus and the keyboard.
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      if (
        document.querySelector(
          '[role="menu"], [role="listbox"], [role="alertdialog"]',
        )
      )
        return;
      const altArrow =
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
      const bracket =
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === '[' || event.key === ']');
      if (!altArrow && !bracket) return;
      if (
        bracket &&
        event.target instanceof Element &&
        event.target.closest(
          'input, textarea, select, [contenteditable="true"]',
        )
      )
        return;
      const targetTask =
        event.key === 'ArrowLeft' || event.key === '['
          ? previousTask
          : nextTask;
      // Same guard as the header previous/next buttons.
      if (!targetTask || updateMutation.isPending) return;
      event.preventDefault();
      void handleNavigateTask(targetTask.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    open,
    moveOpen,
    recordingDeleteTarget,
    previousTask,
    nextTask,
    updateMutation.isPending,
    handleNavigateTask,
  ]);

  // The mutation callback outlives the render that created it; read the latest
  // save-first navigation so header edits made while forking are not lost.
  const navigateTaskRef = useRef(handleNavigateTask);
  navigateTaskRef.current = handleNavigateTask;
  const forkMutation = useForkTask(project_id, (newTask) => {
    setForkFromMessageId(null);
    setForkPrompt('');
    void navigateTaskRef.current(newTask.id);
  });

  const handleFork = () => {
    if (!task_id || !forkFromMessageId || !forkPrompt.trim()) return;
    forkMutation.mutate({
      task_id,
      messageId: forkFromMessageId,
      prompt: forkPrompt.trim(),
    });
  };

  const handleSelectForkMessage = useCallback((messageId: string) => {
    setForkFromMessageId(messageId);
    setForkPrompt('');
  }, []);

  /**
   * Upload pending attachments and append [Attached files] block to text.
   * Clears the chips unless `keepAttachments` is set (the caller then clears
   * them once its request succeeds). Resolves to `null` when any upload was
   * rejected: the user is told which files failed, the chips stay and the
   * caller must not send, queue or clear anything.
   */
  const buildDescriptionWithAttachments = useCallback(
    async (
      text: string,
      { keepAttachments = false }: { keepAttachments?: boolean } = {},
    ): Promise<string | null> => {
      const description = await appendUploadedAttachments(
        pendingAttachments,
        text,
        (file) => uploadAttachment(project_id, file),
      );
      if (description !== null && !keepAttachments) clearAttachments();
      return description;
    },
    [pendingAttachments, project_id, clearAttachments],
  );

  // Shared tail of Queue / Backlog: the draft is cleared and the dialog closed
  // only once the PATCH succeeded (useUpdateTask reports a failure itself), so
  // a rejected update keeps the typed prompt and chips for a retry.
  const finishQueueUpdate = useCallback(
    async (taskId: string, data: Record<string, unknown>) => {
      try {
        await updateMutation.mutateAsync({ task_id: taskId, data });
      } catch {
        return;
      }
      useStore.getState().clearDraftByKey(taskId);
      if (currentTaskIdRef.current === taskId) setTaskId(null);
    },
    [updateMutation, setTaskId],
  );

  // One guard for Queue, Backlog and their Enter shortcut: set before the
  // first await (header save, attachment upload), so a double Enter or click
  // cannot send the same prompt twice. The state mirrors it for the buttons.
  const queueInFlightRef = useRef(false);
  const [queueInFlight, setQueueInFlight] = useState(false);
  const runQueueAction = useCallback(async (action: () => Promise<void>) => {
    if (queueInFlightRef.current) return;
    queueInFlightRef.current = true;
    setQueueInFlight(true);
    try {
      await action();
    } finally {
      queueInFlightRef.current = false;
      setQueueInFlight(false);
    }
  }, []);

  const handleQueue = useCallback(
    (text: string) =>
      runQueueAction(async () => {
        if (!task_id) return;
        const targetStage =
          executeStages.find((s) => s.id === validQueueStageId) ??
          activeStage ??
          initialStage;
        const targetStageId = targetStage?.id;
        if (!targetStageId) return;
        // The header PATCH must land first: the status change makes
        // stage_variant / co_stages edits fail on the server.
        if (!(await handleSaveHeader())) return;
        const data: Record<string, unknown> = { status: targetStageId };
        if (text.trim() || pendingAttachments.length > 0) {
          const description = await buildDescriptionWithAttachments(text, {
            keepAttachments: true,
          });
          if (description === null) return;
          data.description = description;
        }
        await finishQueueUpdate(task_id, data);
      }),
    [
      runQueueAction,
      task_id,
      validQueueStageId,
      executeStages,
      activeStage,
      finishQueueUpdate,
      initialStage,
      buildDescriptionWithAttachments,
      handleSaveHeader,
      pendingAttachments,
    ],
  );

  const handleBacklog = useCallback(
    (text: string) =>
      runQueueAction(async () => {
        if (!task_id || !initialStage) return;
        if (!(await handleSaveHeader())) return;
        const data: Record<string, unknown> = { status: initialStage.id };
        if (text.trim() || pendingAttachments.length > 0) {
          const description = await buildDescriptionWithAttachments(text, {
            keepAttachments: true,
          });
          if (description === null) return;
          data.description = description;
        }
        await finishQueueUpdate(task_id, data);
      }),
    [
      runQueueAction,
      task_id,
      initialStage,
      finishQueueUpdate,
      buildDescriptionWithAttachments,
      handleSaveHeader,
      pendingAttachments,
    ],
  );

  // Header stage switcher: pending header edits (variants, co-stages, runtime)
  // are saved before the move, since the server rejects some of them once the
  // task leaves a queue stage. A failed save aborts the move; the shared
  // in-flight guard blocks overlapping transitions while saving.
  const handleChangeStage = useCallback(
    (nextStatus: string) =>
      runQueueAction(async () => {
        if (!task_id || nextStatus === task?.status) return;
        if (!(await handleSaveHeader())) return;
        moveTask(task_id, nextStatus);
      }),
    [runQueueAction, task_id, task?.status, handleSaveHeader, moveTask],
  );

  // Re-run menu actions: the header edits are saved first so the run starts
  // with the runtime, co-stages and skip-stages the user just chose.
  const handleRerun = useCallback(
    async (mode: { freshSession?: true; reset?: true } = {}) => {
      if (!task_id) return;
      const taskId = task_id;
      // The composer textarea is unmounted on non-Chat tabs (the header
      // Re-run lives there); fall back to the persisted draft like the
      // header Queue action, so typed instructions are not dropped.
      const rawPrompt = (
        readDraft() ||
        (useStore.getState().draftByKey[task_id] ?? '')
      ).trim();
      const stage = validQueueStageId || undefined;
      if (!(await handleSaveHeader())) return;
      const prompt = await buildDescriptionWithAttachments(rawPrompt, {
        keepAttachments: true,
      });
      if (prompt === null) return;
      startRerun(
        taskId,
        prompt
          ? { task_id: taskId, prompt, ...mode, stage }
          : { task_id: taskId, ...mode, stage },
        !!prompt,
      );
    },
    [
      task_id,
      readDraft,
      validQueueStageId,
      handleSaveHeader,
      buildDescriptionWithAttachments,
      startRerun,
    ],
  );

  const queueBusy = queueInFlight || updateMutation.isPending;

  const last_run = runLogs[0] || null;
  const totalCostUsd = useMemo(() => {
    const measured = runLogs.filter((run) => run.cost_usd != null);
    return measured.length
      ? measured.reduce((sum, run) => sum + (run.cost_usd ?? 0), 0)
      : null;
  }, [runLogs]);

  const total_tokens = useMemo(() => {
    return messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  }, [messages]);

  // Guards the window between the first send and `isPending`, while
  // attachments are still uploading, so a double Enter sends only once.
  const sendInFlightRef = useRef(false);
  const handleSend = useCallback(
    async (text: string, questionAnswer?: TaskMessage['questionAnswer']) => {
      if (!text.trim() && pendingAttachments.length === 0) return;
      if (sendInFlightRef.current) return;
      if (!task_id) return;
      sendInFlightRef.current = true;
      // Bind the target before the first await; the dialog may navigate away.
      const taskId = task_id;
      try {
        if (runJumpSpacerRef.current) {
          runJumpSpacerRef.current.style.height = '0px';
        }
        const content = await buildDescriptionWithAttachments(text, {
          keepAttachments: true,
        });
        if (content === null) {
          sendInFlightRef.current = false;
          return;
        }
        // Re-pin after attachment preparation so Android keyboard/viewport
        // movement cannot leave the upcoming response below the visible area.
        scrollToBottom();
        sendMessageMutation.mutate(
          { taskId, content, questionAnswer },
          {
            onSettled: () => {
              sendInFlightRef.current = false;
            },
          },
        );
      } catch (error) {
        sendInFlightRef.current = false;
        throw error;
      }
    },
    [
      buildDescriptionWithAttachments,
      pendingAttachments.length,
      scrollToBottom,
      sendMessageMutation,
      task_id,
    ],
  );

  const handleQuestionAnswer = useCallback(
    (text: string, submission?: QuestionSubmission) => {
      if (submission?.codexRequestId && submission.answers && task_id) {
        const { codexRequestId, answers } = submission;
        answerTaskCodexUserInput(
          project_id,
          task_id,
          codexRequestId,
          answers,
          text,
        ).catch(() => {
          // If the waiting run has already ended, preserve the normal task
          // follow-up behavior so the answer is still available to the agent.
          void handleSend(text, { codexRequestId, answers });
        });
        return;
      }
      void handleSend(text);
    },
    [handleSend, project_id, task_id],
  );

  // Keep completed question cards read-only after the transcript refreshes.
  // A later assistant turn causes the message list to be rebuilt, so relying
  // on QuestionCard's local submitted state alone would unlock earlier cards.
  const nextUserContentByAssistantId = useMemo(() => {
    const map = new Map<string, string | QuestionAnswerValue>();
    let pendingAssistantIds: string[] = [];
    const answersByRequestId = new Map<string, QuestionAnswerValue>();
    for (const message of messages) {
      if (message.role === 'assistant') {
        pendingAssistantIds.push(message.id);
      } else if (message.role === 'user') {
        if (message.questionAnswer) {
          answersByRequestId.set(message.questionAnswer.codexRequestId, {
            text: message.content,
            answers: message.questionAnswer.answers,
          });
        }
        if (pendingAssistantIds.length > 0) {
          for (const id of pendingAssistantIds) map.set(id, message.content);
          pendingAssistantIds = [];
        }
      }
    }
    // Answers stored with their message restore the form by question id.
    if (answersByRequestId.size > 0) {
      for (const message of messages) {
        if (message.role !== 'assistant') continue;
        const requestId = codexQuestionRequestId(message.content);
        const answer = requestId
          ? answersByRequestId.get(requestId)
          : undefined;
        if (answer) map.set(message.id, answer);
      }
    }
    return map;
  }, [messages]);

  const lastAssistantId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'assistant') return messages[index].id;
    }
    return null;
  }, [messages]);

  // Last run errored and the task is idle — surface the error message.
  // A user-initiated stop is recorded as `task.error === 'Stopped by user'`
  // but is already rendered inline in the message stream at the stop point,
  // so it is intentionally excluded here to avoid a duplicate banner.
  const hasError = !!(
    task &&
    !isRunning &&
    !isQueued &&
    typeof task.error === 'string' &&
    task.error.length > 0 &&
    task.error !== STOPPED_BY_USER_ERROR
  );

  // Header stage switcher: same constraints as moving the card on the board.
  const isMerging = !!(
    task &&
    (task.merging || (task_id && mergingTasks.get(task_id)?.merging))
  );
  const stageSwitchBlockedReason = isMerging
    ? t('header.stage.merging')
    : isForkedParent
      ? t('header.stage.forkedParent')
      : null;
  // Idle, unstarted queue-stage task: the header offers the Queue trigger.
  const canQueueFromHeader =
    messages.length === 0 &&
    stage?.type === 'queue' &&
    !isForkedParent &&
    !isRunning &&
    !isQueued &&
    !isPreparing;
  const headerQueueStageTitle =
    executeStages.find((s) => s.id === displayedQueueStageId)?.title ??
    activeStage?.title ??
    '';
  // Re-run from the header on every tab except Chat (the composer already
  // offers it there): the task ran before, is idle, is not a forked A/B
  // parent and does not sit in the active stage.
  const showHeaderRerun =
    !!task &&
    activeTab !== 'chat' &&
    (messages.length > 0 || runCount > 0) &&
    !isRunning &&
    !isQueued &&
    !isPreparing &&
    !isForkedParent &&
    stage?.type !== 'active';

  const forkedMessage = useMemo(
    () =>
      forkFromMessageId
        ? (messages.find((m) => m.id === forkFromMessageId) ?? null)
        : null,
    [forkFromMessageId, messages],
  );

  const renderedMessages = useMemo(() => {
    let markerFallback = 0;
    let currentTranscriptRunId: string | null = null;
    // The task description is auto-injected as the user prompt for each fresh
    // run. Once a run is marked by a run_start divider that description bubble
    // is redundant — the description lives in the task header and the divider
    // is the separator — so suppress it. Genuine new user input (questions,
    // answers) has different content and is still shown.
    const desc = task?.description?.trim();
    const isNeverStartedBacklog =
      !!task &&
      task.status === initialStage?.id &&
      !task.started_at &&
      !runHistoryLoadFailed &&
      runCount === 0;
    const renderMessages = messages.slice();
    for (const runId of outputRunIds) {
      const outputPage = outputPagesByRun[runId];
      if (!outputPage?.content || outputPage.runId !== runId) continue;
      const hasRunResult = renderMessages.some(
        (message) => message.role === 'assistant' && message.run_id === runId,
      );
      if (!hasRunResult) {
        const runStartedAt =
          renderMessages.find(
            (message) =>
              message.entry_type === 'run_start' && message.run_id === runId,
          )?.created_at ??
          runLogById.get(runId)?.run_at ??
          new Date(0).toISOString();
        const sidecarMessage: TaskMessage = {
          id: `sidecar-output:${runId}`,
          task_id: task_id!,
          role: 'assistant',
          content: outputPage.content,
          created_at: runStartedAt,
          run_id: runId,
          contentTruncated: true,
          contentTotalBytes: outputPage.total,
          contentStartBytes: outputPage.nextCursor,
        };
        const insertionIndex = renderMessages.findIndex(
          (message) => message.created_at > sidecarMessage.created_at,
        );
        if (insertionIndex >= 0)
          renderMessages.splice(insertionIndex, 0, sidecarMessage);
        else renderMessages.push(sidecarMessage);
      }
    }
    for (let idx = 0; idx < renderMessages.length - 1; idx += 1) {
      const marker = renderMessages[idx];
      const next = renderMessages[idx + 1];
      if (marker.entry_type !== 'run_start' || !marker.run_id) continue;
      const stageId = runLogById.get(marker.run_id)?.stage ?? '';
      const suffixIndex = stageId.lastIndexOf(':format-repair-');
      if (suffixIndex <= 0) continue;
      const baseStage = findStage(stages, stageId.slice(0, suffixIndex));
      if (
        baseStage?.type !== 'testing' ||
        next.role !== 'assistant' ||
        next.entry_type === 'run_start' ||
        next.run_id === marker.run_id
      ) {
        continue;
      }
      renderMessages[idx] = next;
      renderMessages[idx + 1] = marker;
      idx += 1;
    }

    const out: ReactNode[] = [];
    renderMessages.forEach((m, idx) => {
      if (m.entry_type === 'run_start') {
        currentTranscriptRunId = m.run_id ?? null;
      }
      if (isHiddenTaskMessage(m)) return;
      if (
        isDuplicateTestingFollowUp(renderMessages, idx) ||
        isSupersededRunDivider(renderMessages, idx)
      )
        return;
      if (m.entry_type === 'run_start' && m.run_id) {
        const runId = m.run_id;
        const runLog = runLogById.get(runId) ?? null;
        const numbered = runNumberById.has(runId);
        if (!numbered) markerFallback += 1;
        out.push(
          <RunDivider
            key={m.id}
            runId={runId}
            runNumber={numbered ? runNumberById.get(runId)! : markerFallback}
            runLog={runLog}
            stageTitle={
              runLog?.stage
                ? (findStage(stages, runLog.stage)?.title ?? runLog.stage)
                : null
            }
            created_at={m.created_at}
            agent_name={m.agent_name}
            model_name={m.model_name}
            highlighted={highlightRunId === runId}
          />,
        );
        return;
      }
      if (
        m.role === 'user' &&
        desc &&
        m.content.trim() === desc &&
        (isNeverStartedBacklog ||
          renderMessages[idx + 1]?.entry_type === 'run_start' ||
          renderMessages[idx - 1]?.entry_type === 'run_start')
      ) {
        return;
      }
      if (m.role === 'assistant' && m.content === STOPPED_BY_USER_MSG) {
        out.push(
          <div
            key={m.id}
            data-ui="task-transcript-message"
            data-msg-id={m.id}
            data-task-id={m.task_id}
            data-run-id={currentTranscriptRunId || undefined}
            className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2"
          >
            <div className="flex items-start gap-2">
              <RotateCcw className="size-3.5 mt-0.5 shrink-0 text-destructive" />
              <p className="text-xs text-destructive break-words flex-1">
                {t('stoppedByUser')}
              </p>
            </div>
          </div>,
        );
        return;
      }
      const outputPage = m.run_id ? outputPagesByRun[m.run_id] : undefined;
      const isSidecarMessage = m.id.startsWith('sidecar-output:');
      const isRunOutputOwner =
        m.role === 'assistant' && !!m.run_id && m.entry_type === 'run_result';
      const deferLargeMessage =
        !!m.contentTruncated ||
        shouldDeferTaskMessage(m.content) ||
        isRunOutputOwner;
      const outputDisplayContent =
        isRunOutputOwner && outputPage?.content
          ? outputPage.content
          : m.content;
      out.push(
        <LazyBubble
          key={m.id}
          msgId={m.id}
          taskId={m.task_id}
          runId={currentTranscriptRunId}
          rootRef={chatRef}
        >
          <ChatMessageBubble
            id={m.id}
            role={m.role}
            content={outputDisplayContent}
            created_at={m.created_at}
            verdictTone={reviewVerdictTone(m)}
            agent_name={m.agent_name}
            model_name={m.model_name}
            project_id={project_id}
            onOpenArtifact={openArtifact}
            taskOutputContext={
              m.role === 'assistant' && deferLargeMessage
                ? {
                    projectId: project_id,
                    taskId: m.task_id,
                    runId: m.run_id,
                    messageId: isSidecarMessage ? undefined : m.id,
                    initialBeforeOffset: outputPage?.nextCursor,
                    contentStartBytes: m.run_id
                      ? undefined
                      : m.contentStartBytes,
                    initialEntries: outputPage?.entries,
                    totalEndOffset: outputPage?.total,
                  }
                : undefined
            }
            onFork={handleSelectForkMessage}
            steeringDeliveryStatus={
              m.role === 'user' && m.steeringDelivery ? (
                <span
                  data-ui="task-steering-delivery"
                  data-message-id={m.id}
                  data-steering-status={m.steeringDelivery}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 text-[10px]',
                    m.steeringDelivery === 'steered'
                      ? 'text-emerald-700 dark:text-emerald-500'
                      : 'text-muted-foreground',
                  )}
                >
                  {m.steeringDelivery === 'steered' ? (
                    <>
                      <Check className="size-3" /> {t('steering.steered')}
                    </>
                  ) : (
                    t('steering.queued')
                  )}
                </span>
              ) : undefined
            }
            onSendMessage={
              m.role === 'assistant' &&
              !nextUserContentByAssistantId.has(m.id) &&
              m.id === lastAssistantId
                ? handleQuestionAnswer
                : undefined
            }
            questionAnswer={nextUserContentByAssistantId.get(m.id)}
          />
        </LazyBubble>,
      );
    });
    return out;
  }, [
    messages,
    task?.description,
    task?.status,
    task?.started_at,
    handleSelectForkMessage,
    handleQuestionAnswer,
    openArtifact,
    nextUserContentByAssistantId,
    lastAssistantId,
    runLogById,
    runNumberById,
    stages,
    initialStage,
    runCount,
    highlightRunId,
    outputPagesByRun,
    outputRunIds,
    t,
  ]);

  const activeStageTitle = useMemo(
    () => activeStage?.title || t('composer.stageActive'),
    [activeStage, t],
  );

  // A stale deep link: the board list finished loading without this id and the
  // direct fetch says it does not exist. Other errors keep the normal dialog.
  const taskNotFound =
    !!task_id &&
    tasksLoaded &&
    !task &&
    fullTaskError instanceof ApiError &&
    fullTaskError.status === 404;

  if (taskNotFound) {
    return (
      <Dialog
        open
        onOpenChange={(o) => {
          if (!o) {
            setReviewRunIntent(null);
            setTaskId(null);
          }
        }}
      >
        <DialogContent
          data-ui="task-detail-not-found"
          data-task-id={task_id}
          showCloseButton={false}
          className="sm:max-w-md gap-4"
        >
          <DialogHeader>
            <DialogTitle>{t('notFound.title')}</DialogTitle>
            <DialogDescription>{t('notFound.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('common:close')}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  // Persistent Stage Notes live next to the description and pipeline settings
  // in Details; their data comes from the run-history query.
  const stageNotesEmpty =
    persistentComments.length === 0 &&
    !isAddingPersistentNote &&
    !runHistoryLoading &&
    !runHistoryLoadFailed;
  const persistentNotesSection = (
    <div className="space-y-3" data-ui="persistent-stage-notes">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            {t('history.stageNotes')}
          </h3>
          {stageNotesEmpty && (
            <span
              data-ui="persistent-stage-notes-empty"
              className="truncate text-xs text-muted-foreground"
            >
              {t('history.noStageNotes')}
            </span>
          )}
        </div>
        {!runHistoryLoadFailed &&
          !runHistoryLoading &&
          noteableStages.length > 0 &&
          !isAddingPersistentNote && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-ui="persistent-stage-note-add"
              onClick={() => setIsAddingPersistentNote(true)}
            >
              {t('history.addNote')}
            </Button>
          )}
      </div>
      {runHistoryLoadFailed ? (
        <div
          role="alert"
          data-ui="persistent-stage-notes-error"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs"
        >
          <span>{t('history.loadError')}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isRunHistoryFetching}
            onClick={() => void refetchRunHistory()}
          >
            {t('common:retry')}
          </Button>
        </div>
      ) : runHistoryLoading ? (
        <p
          data-ui="persistent-stage-notes-loading"
          className="text-sm text-muted-foreground text-center py-4"
        >
          {t('history.loading')}
        </p>
      ) : (
        <>
          {isAddingPersistentNote && (
            <PersistentStageNoteAdder
              key={task_id}
              projectId={project_id}
              taskId={task_id!}
              stages={noteableStages}
              onSaved={() => setIsAddingPersistentNote(false)}
            />
          )}
          {persistentComments.length > 0 && (
            <div className="divide-y divide-border border rounded-lg overflow-hidden bg-muted/20">
              {persistentComments.map((comment) => (
                <PersistentStageNote
                  key={`${task_id}:${comment.stage_id}`}
                  projectId={project_id}
                  taskId={task_id!}
                  stageId={comment.stage_id}
                  stageTitle={
                    findStage(stages, comment.stage_id)?.title ??
                    comment.stage_id
                  }
                  content={comment.content}
                  updatedAt={comment.updated_at}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );

  // Task properties, mounted exactly once: in the right sidebar on lg+ and
  // below the Details content on narrower viewports.
  const propertiesSections = (
    <>
      <PropertySection
        dataSection="execution"
        title={t('properties.execution')}
      >
        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">
            {t('fields.priority')}
          </span>
          <Select
            compact
            value={editPriorityMode}
            onValueChange={(nextValue) =>
              handleChangePriority(nextValue as 'next' | 'top')
            }
            title={t('fields.priority')}
            className="w-full"
          >
            <SelectItem value="next">{t('fields.priorityNext')}</SelectItem>
            <SelectItem value="top">{t('fields.priorityTop')}</SelectItem>
          </Select>
        </div>
        <RuntimePicker
          projectId={project_id}
          catalog={runtimeCatalog}
          value={editRuntimeSelection}
          onChange={(next) =>
            persistHeaderField(
              'runtime',
              next ? { runtime: next } : { runtime: null, runtimeStage: null },
            )
          }
          className="lg:grid-cols-1"
          allowClear
        />
        <RuntimeStageScope
          projectId={project_id}
          runtimeSelection={editRuntimeSelection}
          value={editRuntimeStage}
          onChange={(next) =>
            persistHeaderField('runtime', { runtimeStage: next })
          }
          dataUi="task-runtime-stage-edit"
          className="w-full"
        />
      </PropertySection>
      <PropertySection
        dataSection="dependencies"
        title={t('properties.dependencies')}
      >
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setSearchQuery('');
          }}
        >
          <DropdownMenuTrigger asChild>
            <FieldTrigger compact className="w-full">
              <span
                className={cn(
                  'flex items-center gap-1.5',
                  dependsOnItems.length === 0 && 'text-muted-foreground',
                )}
              >
                <LinkIcon className="size-3 shrink-0" />
                <span className="truncate">
                  {dependsOnItems.length === 1
                    ? dependsOnItems[0].title
                    : dependsOnItems.length > 1
                      ? t('dependencies.count', {
                          number: dependsOnItems.length,
                        })
                      : t('dependencies.placeholder')}
                </span>
              </span>
            </FieldTrigger>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-80 max-h-[400px] flex flex-col"
            // Radix omits onOpenAutoFocus from its public content type but forwards it
            // at runtime; use it to focus the search input instead of the menu root.
            {...{
              onOpenAutoFocus: (e: Event) => {
                e.preventDefault();
                dependsSearchInputRef.current?.focus();
              },
            }}
          >
            <DropdownMenuLabel className="flex items-center justify-between pb-1">
              <span>{t('dependencies.projectTasks')}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                className={cn(
                  'size-6 h-6 w-6',
                  showOnlyActive && 'text-primary bg-primary/10',
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowOnlyActive(!showOnlyActive);
                }}
                title={
                  showOnlyActive
                    ? t('dependencies.showingCurrent')
                    : t('dependencies.showingAll')
                }
              >
                <Filter className="size-3" />
              </Button>
            </DropdownMenuLabel>
            <div className="px-2 pb-2 pt-0">
              <SearchInput
                compact
                ref={dependsSearchInputRef}
                placeholder={t('dependencies.search')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.stopPropagation();
                    (
                      dependsListRef.current?.querySelector<HTMLElement>(
                        '[data-ui="dependency-task-option"]',
                      ) ??
                      dependsListRef.current?.querySelector<HTMLElement>(
                        '[role="menuitem"]',
                      )
                    )?.focus();
                  } else if (e.key !== 'Escape' && e.key !== 'Tab') {
                    e.stopPropagation();
                  }
                }}
              />
            </div>
            <DropdownMenuSeparator />
            <div ref={dependsListRef} className="overflow-y-auto flex-1">
              {editDependsOn.length > 0 && (
                <DropdownMenuItem
                  onSelect={handleClearDependencies}
                  className="text-muted-foreground italic"
                >
                  <X className="size-3 mr-1.5" />
                  {t('dependencies.clearSelection')}
                </DropdownMenuItem>
              )}
              {filteredTasks.map((f) => (
                <DropdownMenuItem
                  key={f.id}
                  data-ui="dependency-task-option"
                  aria-checked={editDependsOn.includes(f.id)}
                  onSelect={(e) => {
                    e.preventDefault();
                    handleToggleDependency(f.id);
                  }}
                  className={cn(
                    'gap-2',
                    editDependsOn.includes(f.id) &&
                      'bg-primary/15 text-primary',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
                      editDependsOn.includes(f.id)
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-field',
                    )}
                    aria-hidden
                  >
                    {editDependsOn.includes(f.id) && (
                      <Check className="size-2.5" />
                    )}
                  </span>
                  <div className="flex flex-col min-w-0">
                    <span className="w-full whitespace-normal break-words">
                      {f.title}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {f.status}
                    </span>
                  </div>
                </DropdownMenuItem>
              ))}
              {filteredTasks.length === 0 && (
                <div className="px-2 py-3 text-xs text-muted-foreground text-center italic">
                  {t('dependencies.noMatches', { query: searchQuery })}
                  {showOnlyActive && (
                    <p className="mt-1 text-[10px]">
                      {t('dependencies.tryDisablingFilter')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
        {dependsOnItems.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            <span className="mr-1 text-xs text-muted-foreground">
              {t('dependencies.label')}
            </span>
            {dependsOnItems.map((dep) => (
              <TaskLinkChip
                key={dep.id}
                item={dep}
                stages={stages}
                dataUi="task-dependency-chip"
                onNavigate={(id) => void handleNavigateTask(id)}
                onRemove={handleToggleDependency}
              />
            ))}
          </div>
        )}
        {blocksItems.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1" data-ui="task-blocks-list">
            <span className="mr-1 text-xs text-muted-foreground">
              {t('dependencies.blocks')}
            </span>
            {blocksItems.map((blocked) => (
              <TaskLinkChip
                key={blocked.id}
                item={blocked}
                stages={stages}
                dataUi="task-blocks-chip"
                onNavigate={(id) => void handleNavigateTask(id)}
              />
            ))}
          </div>
        )}
      </PropertySection>
      <PropertySection
        dataSection="pipeline"
        title={t('properties.pipelineOverrides')}
        open={pipelineOpen}
        onOpenChange={(next) =>
          setPipelineToggle({ taskId: task_id, open: next })
        }
      >
        {/* Skip stages dropdown — per-task override that drops
                  selected stage IDs from the forward auto-advance scan.
                  Active / review stages only; done/queue are terminal so
                  skipping them is meaningless. Empty selection (the
                  default) means "no skipping", matching the backend
                  null/[] convention. */}
        {skippableStages.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <FieldTrigger compact className="w-full">
                <span
                  className={cn(
                    'flex items-center gap-1.5',
                    editSkipStages.length === 0 && 'text-muted-foreground',
                  )}
                >
                  <SkipForward className="size-3 shrink-0" />
                  <span className="truncate">
                    {editSkipStages.length > 0
                      ? t('skipStages.count', {
                          number: editSkipStages.length,
                        })
                      : t('skipStages.placeholder')}
                  </span>
                </span>
              </FieldTrigger>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56">
              <DropdownMenuLabel className="pb-1">
                <span>{t('skipStages.title')}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {skippableStages.map((s) => {
                const checked = editSkipStages.includes(s.id);
                return (
                  <DropdownMenuItem
                    key={s.id}
                    onSelect={(e) => {
                      e.preventDefault();
                      handleToggleSkipStage(s.id);
                    }}
                    className={cn(
                      'gap-2',
                      checked && 'bg-primary/15 text-primary',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-flex size-3.5 items-center justify-center rounded-sm border',
                        checked
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-field',
                      )}
                      aria-hidden
                    >
                      {checked && <Check className="size-2.5" />}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div
                        className="size-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="truncate">{s.title}</span>
                    </div>
                  </DropdownMenuItem>
                );
              })}
              {editSkipStages.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() =>
                      persistHeaderField('skipStages', {
                        skipStages: [],
                      })
                    }
                    className="text-muted-foreground italic"
                  >
                    <X className="size-3 mr-1.5" />
                    {t('skipStages.clearAll')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {editSkipStages.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            <Tooltip content={t('skipStages.hint')} redundant={false}>
              <span className="mr-1 text-xs text-muted-foreground">
                {t('skipStages.label')}
              </span>
            </Tooltip>
            {editSkipStages.map((stageId) => {
              const stageDef = stages.find((s) => s.id === stageId);
              const label = stageDef?.title ?? stageId;
              return (
                <Badge
                  key={stageId}
                  variant="secondary"
                  className="h-6 gap-0.5 py-0 pr-0.5 pl-2 text-[11px]"
                >
                  {label}
                  <Tooltip content={t('skipStages.remove')}>
                    <button
                      type="button"
                      aria-label={t('skipStages.removeNamed', {
                        title: label,
                      })}
                      className="inline-flex size-5 items-center justify-center rounded-full hover:bg-muted"
                      onClick={() => handleToggleSkipStage(stageId)}
                    >
                      <X className="size-3 hover:text-destructive" />
                    </button>
                  </Tooltip>
                </Badge>
              );
            })}
          </div>
        )}
        {task && !abParentId && (
          <AbVariantSelect
            suffixes={variantSuffixes}
            project={project}
            selected={editAbVariants}
            onChange={(next) =>
              persistHeaderField('abVariants', { abVariants: next })
            }
            stageType={stage?.type}
            forked={taskAbForkCommit(task) !== null}
            checkoutMode={project?.settings?.taskCheckoutMode}
            hasTaskRuntime={editRuntimeSelection !== null}
          />
        )}
        {task && (
          <CoStageSelect
            options={coStageOptions}
            selected={editCoStages}
            onChange={(next) =>
              persistHeaderField('coStages', { coStages: next })
            }
            // The server rejects changes while the task holds an execution
            // claim: running, or queued for a sandbox slot.
            disabled={taskPhase === 'running' || taskPhase === 'queued'}
          />
        )}
        {abParentId && task && (
          <div
            data-ui="task-ab-variant-header"
            data-task-id={task.id}
            className="flex flex-wrap items-center gap-2 text-xs"
          >
            <Badge variant="outline" className="text-xs font-semibold">
              {t('abVariant', {
                label: variantLabel(taskStageVariant(task) ?? '?'),
              })}
            </Badge>
            <Button
              type="button"
              variant="link"
              size="sm"
              data-ui="task-ab-parent-link"
              data-parent-task-id={abParentId}
              className="h-auto min-w-0 p-0 text-xs"
              onClick={() => void handleNavigateTask(abParentId)}
            >
              <span className="truncate">
                {abParentTask?.title ?? abParentId}
              </span>
            </Button>
          </div>
        )}
      </PropertySection>
      <PropertySection dataSection="info" title={t('properties.info')}>
        {task?.branch_name && (
          <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <GitFork className="size-3 shrink-0" />
            <span className="shrink-0">{t('meta.branch')}</span>
            <span className="flex min-w-0 items-center gap-0.5">
              <Tooltip content={task.branch_name}>
                <span className="min-w-0 truncate font-mono font-medium">
                  {task.branch_name}
                </span>
              </Tooltip>
              <Tooltip content={t('meta.copyBranch')}>
                <button
                  type="button"
                  onClick={() => {
                    copyToClipboard(task.branch_name!);
                    setCopiedBranch(true);
                    setTimeout(() => setCopiedBranch(false), 2000);
                  }}
                  aria-label={t('meta.copyBranch')}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-muted transition-colors"
                >
                  {copiedBranch ? (
                    <Check className="size-3 text-green-700 dark:text-green-500" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                </button>
              </Tooltip>
            </span>
          </div>
        )}
        <div data-ui="task-detail-meta-footer" className="space-y-2">
          {task && (
            <dl
              data-ui="task-detail-attribution"
              className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
            >
              <dt className="font-medium text-foreground/80">
                {t('meta.owner')}
              </dt>
              <dd
                data-ui="task-detail-owner-badge"
                data-task-id={task.id}
                data-user-id={task.owner?.id ?? ''}
                title={
                  task.owner
                    ? t('meta.ownerName', { name: task.owner.username })
                    : t('meta.ownerUnavailable')
                }
                className="min-w-0 truncate"
              >
                {task.owner?.username ?? t('meta.unknown')}
              </dd>
              <dt className="font-medium text-foreground/80">
                {t('meta.triggeredBy')}
              </dt>
              <dd
                data-ui="task-detail-trigger-badge"
                data-task-id={task.id}
                data-user-id={task.latestTrigger?.user?.id ?? ''}
                title={t('meta.triggeredByName', {
                  name:
                    task.latestTrigger?.user?.username ?? t('meta.automation'),
                })}
                className="min-w-0 truncate"
              >
                {task.latestTrigger?.user?.username ?? t('meta.automation')}
              </dd>
            </dl>
          )}
          {task && (
            <div
              data-ui="task-detail-metadata"
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
            >
              <span>
                {t('meta.created', {
                  time: formatRelativeTime(task.created_at),
                })}
              </span>
              {task.started_at && (
                <span>
                  {t('meta.lastRun', {
                    time: formatRelativeTime(task.started_at),
                  })}
                </span>
              )}
              {isRunning && elapsed > 0 && (
                <span className="inline-flex items-center gap-1 text-primary font-medium tabular-nums">
                  <Timer className="size-3" />
                  {formatDuration(elapsed)}
                </span>
              )}
              {!isRunning && completedDuration && (
                <span
                  className="inline-flex items-center gap-1 tabular-nums"
                  title={t('meta.executionDuration')}
                >
                  <Timer className="size-3" />
                  {formatDuration(completedDuration)}
                </span>
              )}
            </div>
          )}
          <TaskUsageSummary
            lastRun={last_run}
            hasMessages={messages.length > 0}
            estimatedTokens={total_tokens}
            totalCostUsd={totalCostUsd}
          />
        </div>
      </PropertySection>
    </>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Keep the dialog mounted while Apply is awaiting the PATCH. This
        // prevents closing and reopening another task over the same local
        // edit state while the request is still in flight.
        if (!o && !isAiApplyPending) void handleCloseDialog();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={handleDialogOpenAutoFocus}
        onEscapeKeyDown={(e) => {
          // Escape while editing the description cancels the edit only.
          if (isEditingDescription) e.preventDefault();
          // Escape in a changed title discards the draft and keeps the dialog.
          if (
            task &&
            headerDirtyRef.current.title &&
            e.target instanceof Element &&
            e.target.closest('[data-ui="task-title-input"]')
          ) {
            e.preventDefault();
            headerDirtyRef.current.title = false;
            setEditTitle(task.title);
          }
        }}
        className={cn(
          'h-[85dvh] sm:max-w-4xl lg:max-w-6xl max-h-[85dvh] flex flex-col gap-0 p-0 overflow-hidden',
          // lg+: header across the top, tabs on the left, properties on the
          // right — or a single full-width column while the sidebar is
          // collapsed.
          'lg:grid lg:grid-rows-[auto_auto_minmax(0,1fr)_auto]',
          propertiesCollapsed
            ? 'lg:grid-cols-[minmax(0,1fr)]'
            : 'lg:grid-cols-[minmax(0,1fr)_20rem]',
          // Phones: use the whole viewport instead of a 15% margin.
          'max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0',
        )}
      >
        <DialogClose
          disabled={isAiApplyPending}
          className="absolute right-2 top-2.5 z-20 inline-flex size-7 items-center justify-center rounded-md opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none"
          title={
            isAiApplyPending
              ? t('dialog.waitForDescription')
              : t('common:close')
          }
        >
          <X className="size-4" />
          <span className="sr-only">{t('common:close')}</span>
        </DialogClose>
        {/* Header */}
        <DialogHeader className="contents">
          <div
            data-ui="task-detail-header"
            className="order-0 shrink-0 space-y-2 border-b border-border px-4 pt-4 pb-3 lg:col-span-full lg:row-start-1"
          >
            <div className="flex items-center gap-2 pr-9">
              <DialogTitle className="flex min-w-0 items-center gap-2 text-sm font-medium text-muted-foreground">
                {task?.id && (
                  <span
                    data-ui="task-detail-id"
                    data-task-id={task.id}
                    className="flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground"
                  >
                    <Tooltip content={task.id}>
                      <span className="min-w-0 truncate font-mono font-medium">
                        {task.id}
                      </span>
                    </Tooltip>
                    <Tooltip content={t('dialog.copyTaskId')}>
                      <button
                        type="button"
                        onClick={() => {
                          copyToClipboard(task.id);
                          setCopiedTaskId(true);
                          setTimeout(() => setCopiedTaskId(false), 2000);
                        }}
                        aria-label={t('dialog.copyTaskId')}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-muted transition-colors"
                      >
                        {copiedTaskId ? (
                          <Check className="size-3 text-green-700 dark:text-green-500" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                      </button>
                    </Tooltip>
                  </span>
                )}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t('dialog.description')}
              </DialogDescription>
              {task && (
                <div className="flex items-center gap-1">
                  {task.sourceConversationId && (
                    <a
                      data-ui="task-source-conversation-link"
                      data-conversation-id={task.sourceConversationId}
                      data-project-id={
                        task.sourceConversationProjectId ?? project_id
                      }
                      href={`/chat/${encodeURIComponent(task.sourceConversationProjectId ?? project_id)}?conversationId=${encodeURIComponent(task.sourceConversationId)}`}
                      className="text-xs text-primary hover:underline"
                    >
                      {t('dialog.sourceConversation')}
                    </a>
                  )}
                  {task.sourceRunId && (
                    <button
                      type="button"
                      data-ui="task-source-run-link"
                      data-run-id={task.sourceRunId}
                      className="text-xs text-primary hover:underline"
                      onClick={() =>
                        void handleOpenSourceRun(task.sourceRunId!)
                      }
                    >
                      {t('dialog.sourceRun')}
                    </button>
                  )}
                </div>
              )}
              <div
                data-ui="task-stage-navigation"
                className="ml-auto flex shrink-0 items-center gap-0.5"
              >
                <Tooltip
                  content={
                    previousTask
                      ? t('navigation.previous', { title: previousTask.title })
                      : t('navigation.noPrevious')
                  }
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-ui="task-previous-navigation"
                    aria-label={
                      previousTask
                        ? t('navigation.openPrevious', {
                            title: previousTask.title,
                          })
                        : t('navigation.noPrevious')
                    }
                    disabled={!previousTask || updateMutation.isPending}
                    onClick={() => void handleNavigateTask(previousTask?.id)}
                  >
                    <ChevronLeft />
                  </Button>
                </Tooltip>
                <Tooltip
                  content={
                    nextTask
                      ? t('navigation.next', { title: nextTask.title })
                      : t('navigation.noNext')
                  }
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-ui="task-next-navigation"
                    aria-label={
                      nextTask
                        ? t('navigation.openNext', { title: nextTask.title })
                        : t('navigation.noNext')
                    }
                    disabled={!nextTask || updateMutation.isPending}
                    onClick={() => void handleNavigateTask(nextTask?.id)}
                  >
                    <ChevronRight />
                  </Button>
                </Tooltip>
                {/* Desktop (lg+) only: collapses the right-hand properties
                    sidebar so the tabs span the full dialog width. */}
                <Tooltip
                  content={
                    propertiesCollapsed
                      ? t('properties.toggleShow')
                      : t('properties.toggleHide')
                  }
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    data-ui="task-properties-toggle"
                    className="hidden lg:inline-flex"
                    aria-label={
                      propertiesCollapsed
                        ? t('properties.toggleShow')
                        : t('properties.toggleHide')
                    }
                    aria-expanded={!propertiesCollapsed}
                    onClick={togglePropertiesCollapsed}
                  >
                    {propertiesCollapsed ? (
                      <PanelRightOpen />
                    ) : (
                      <PanelRightClose />
                    )}
                  </Button>
                </Tooltip>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <div className="flex min-w-0 basis-full items-start gap-2 sm:flex-1 sm:basis-0">
                <div
                  // Fallback dot: light uses the status token, dark keeps the
                  // exact pre-light-theme hex.
                  className="mt-3 size-2.5 shrink-0 rounded-full bg-[color:var(--status-backlog)] dark:bg-[#8B8FA3]"
                  style={
                    stage?.color ? { backgroundColor: stage.color } : undefined
                  }
                />
                {/* A textarea so a long title wraps instead of truncating;
                    Enter does not insert a newline. */}
                <Textarea
                  data-ui="task-title-input"
                  rows={1}
                  value={editTitle}
                  onChange={(e) => {
                    headerDirtyRef.current.title = true;
                    setEditTitle(e.target.value.replace(/\s*\n+\s*/g, ' '));
                  }}
                  onKeyDown={(e) => {
                    // Enter commits the title through its blur save.
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (headerDirtyRef.current.title)
                      persistHeaderField('title', {}, true);
                  }}
                  aria-label={t('fields.taskTitle')}
                  className="min-h-8 resize-none overflow-hidden border-transparent px-1 py-1 text-base font-semibold leading-6 shadow-none transition-colors hover:bg-muted/50 md:text-base"
                  placeholder={t('fields.title')}
                />
              </div>
              {task && (
                <div
                  data-ui="task-header-actions"
                  data-task-id={task.id}
                  className="flex min-w-0 flex-wrap items-center gap-1.5"
                >
                  <Tooltip content={stageSwitchBlockedReason}>
                    <span className="inline-flex max-w-full">
                      <Select
                        compact
                        data-ui="task-stage-switcher"
                        data-task-id={task.id}
                        value={task.status}
                        onValueChange={(next) => void handleChangeStage(next)}
                        disabled={!!stageSwitchBlockedReason || queueBusy}
                        aria-label={t('header.stage.label')}
                        className="max-w-48"
                      >
                        {!activeStages.some((s) => s.id === task.status) && (
                          <SelectItem value={task.status} disabled>
                            {stage?.title ?? task.status.replace('_', ' ')}
                          </SelectItem>
                        )}
                        {activeStages.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.title}
                          </SelectItem>
                        ))}
                      </Select>
                    </span>
                  </Tooltip>
                  {isRunning && (
                    <Badge
                      variant="outline"
                      data-ui="task-phase-indicator"
                      data-phase="running"
                      className="h-6 gap-1 text-xs text-primary"
                    >
                      <Timer className="size-3" />
                      {t('header.phase.running')}
                      <span className="tabular-nums">
                        {formatDuration(elapsed)}
                      </span>
                    </Badge>
                  )}
                  {isPreparing && (
                    <Badge
                      variant="outline"
                      data-ui="task-phase-indicator"
                      data-phase="preparing"
                      className="h-6 gap-1 text-xs text-muted-foreground"
                    >
                      <Loader2 className="size-3 animate-spin" />
                      {t('header.phase.preparing')}
                    </Badge>
                  )}
                  {isQueued && !isPreparing && (
                    <Badge
                      variant="outline"
                      data-ui="task-phase-indicator"
                      data-phase="queued"
                      className="h-6 gap-1 text-xs text-muted-foreground"
                    >
                      <Loader2 className="size-3 animate-spin" />
                      {t('header.phase.queued')}
                    </Badge>
                  )}
                  {taskPhase === 'stalled' && (
                    <Tooltip
                      content={task.error || t('header.phase.stalledHint')}
                    >
                      <Badge
                        variant="outline"
                        data-ui="task-phase-indicator"
                        data-phase="stalled"
                        className="h-6 gap-1 text-xs text-amber-700 border-amber-600 dark:text-amber-500 dark:border-amber-500/40"
                      >
                        <AlarmClockOff className="size-3" />
                        {t('header.phase.stalled')}
                      </Badge>
                    </Tooltip>
                  )}
                  {hasError && taskPhase !== 'stalled' && (
                    <Tooltip content={task.error}>
                      <Badge
                        variant="outline"
                        data-ui="task-phase-indicator"
                        data-phase="error"
                        className="h-6 gap-1 text-xs text-destructive border-destructive/30 bg-destructive/10"
                      >
                        <AlertCircle className="size-3" />
                        {t('header.phase.error')}
                      </Badge>
                    </Tooltip>
                  )}
                  {/* On the Chat tab the composer already provides Stop and
                      Queue; the header keeps them on every other tab. */}
                  {activeTab !== 'chat' && (isRunning || isQueued) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-ui="task-header-stop"
                      onClick={() => task_id && stopMutation.mutate(task_id)}
                      disabled={stopMutation.isPending}
                    >
                      {stopMutation.isPending ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Square className="size-3.5" />
                      )}
                      {t('header.stop')}
                    </Button>
                  )}
                  {activeTab !== 'chat' && canQueueFromHeader && (
                    <Tooltip
                      content={t('header.queueHint', {
                        stage: headerQueueStageTitle,
                      })}
                    >
                      <Button
                        type="button"
                        size="sm"
                        data-ui="task-header-queue"
                        onClick={() => {
                          void handleQueue(
                            readDraft() ||
                              (task_id
                                ? (useStore.getState().draftByKey[task_id] ??
                                  '')
                                : ''),
                          );
                        }}
                        disabled={queueBusy}
                      >
                        {queueBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Send className="size-3.5" />
                        )}
                        {t('composer.queue')}
                      </Button>
                    </Tooltip>
                  )}
                  {/* On the Chat tab the composer already renders Re-run;
                      the header offers it on every other tab. */}
                  {showHeaderRerun && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-ui="task-header-rerun"
                          aria-label={t('composer.rerun')}
                          disabled={executeMutation.isPending}
                        >
                          {executeMutation.isPending ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="size-3.5" />
                          )}
                          {t('composer.rerun')}
                          <ChevronDown className="size-3.5 opacity-50" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <RerunMenuItems
                          onRerun={(mode) => void handleRerun(mode)}
                        />
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Tooltip content={t('header.moreActions')}>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          data-ui="task-header-overflow-trigger"
                          aria-label={t('header.moreActions')}
                        >
                          <Ellipsis />
                        </Button>
                      </Tooltip>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      data-ui="task-header-overflow-menu"
                    >
                      <DropdownMenuItem
                        data-ui="task-action-chat"
                        onSelect={handleChatAboutTask}
                        disabled={isCreatingTaskChat}
                      >
                        {isCreatingTaskChat ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <MessageCircle />
                        )}
                        {t('chatAboutTask.aboutTask')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-ui="task-action-copy-link"
                        onSelect={() => void handleCopyTaskLink()}
                      >
                        <LinkIcon />
                        {t('dialog.copyLink')}
                      </DropdownMenuItem>
                      {externalIssue && (
                        <DropdownMenuItem
                          data-ui="task-action-sync"
                          onSelect={() => syncExternalIssueMutation.mutate()}
                          disabled={syncExternalIssueMutation.isPending}
                        >
                          <RefreshCw
                            className={cn(
                              syncExternalIssueMutation.isPending &&
                                'animate-spin',
                            )}
                          />
                          {t('externalIssue.sync', { host: issueHost })}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        data-ui="task-action-archive"
                        onSelect={() => void handleToggleArchive()}
                      >
                        {task.archived ? <ArchiveRestore /> : <Archive />}
                        {task.archived
                          ? t('archiveTask.restore')
                          : t('archiveTask.confirm')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-ui="task-action-move-project"
                        onSelect={() => setMoveOpen(true)}
                        disabled={moveMutation.isPending}
                      >
                        <FolderInput />
                        {t('moveTask.button')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        data-ui="task-action-delete"
                        variant="destructive"
                        onSelect={() => void handleDelete()}
                      >
                        <Trash2 />
                        {t('common:delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
              <TaskReviewChips customValues={task?.custom_values} />
            </div>
          </div>
          <div
            data-ui="task-detail-details-panel"
            id="task-detail-panel-details"
            role={activeTab === 'details' ? 'tabpanel' : undefined}
            aria-labelledby={
              activeTab === 'details' ? 'task-detail-tab-details' : undefined
            }
            className={
              activeTab === 'details'
                ? 'order-2 flex flex-1 min-h-0 flex-col overflow-y-auto px-4 py-3 space-y-2 text-left lg:col-start-1 lg:row-start-3 [&>*]:shrink-0'
                : 'hidden'
            }
          >
            <TaskReviewTestingSummary
              verdicts={taskVerdicts}
              onOpenChat={() => selectTab('chat')}
            />
            <TaskDescriptionSection
              description={task?.description ?? ''}
              editDescription={editDescription}
              isEditing={isEditingDescription}
              onEditDescription={() => {
                // Opening seeds the draft; closing (Cancel) discards it.
                setEditDescription(task?.description || '');
                setIsEditingDescription(!isEditingDescription);
              }}
              onChangeDescription={setEditDescription}
              onCancelDescription={() => {
                setEditDescription(task?.description || '');
                setIsEditingDescription(false);
              }}
              onSaveDescription={handleSaveDescription}
              isSaving={updateMutation.isPending}
              onAiEditDescription={() => setIsAiEditOpen(true)}
            />
            {isAiEditOpen && task && (
              <TaskAiDescriptionPanel
                projectId={project_id}
                taskId={task.id}
                currentDescription={editDescription}
                isRunning={isRunning}
                isUpdatePending={updateMutation.isPending}
                onApply={handleApplyAiDescription}
                onClose={handleCloseAiEdit}
                onOpenInChat={handleChatAboutTask}
              />
            )}

            {task && isAbParent(task) && (
              <AbComparisonPanel
                projectId={project_id}
                parent={task}
                variants={abVariantTasks}
                stages={stages}
                taskMergeMode={project?.settings?.taskMergeMode}
                onOpenTask={(id) => void handleNavigateTask(id)}
              />
            )}
            {persistentNotesSection}
            {!isDesktop && (
              <div
                data-ui="task-properties"
                className="space-y-4 border-t border-border pt-4"
              >
                {propertiesSections}
              </div>
            )}
          </div>
        </DialogHeader>

        {/* Tab bar */}
        <div
          role="tablist"
          aria-label={t('tabs.label')}
          onKeyDown={handleTabListKeyDown}
          className="order-1 flex items-center gap-0 sm:gap-1 lg:col-start-1 lg:row-start-2 overflow-x-auto scrollbar-none touch-pan-x border-b border-border px-1 sm:px-4 bg-muted/30 shrink-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap"
        >
          <button
            role="tab"
            data-ui="task-detail-tab"
            data-tab="details"
            id="task-detail-tab-details"
            tabIndex={activeTab === 'details' ? 0 : -1}
            aria-selected={activeTab === 'details'}
            aria-controls={
              activeTab === 'details' ? 'task-detail-panel-details' : undefined
            }
            onClick={() => selectTab('details')}
            className={taskTabClass(activeTab === 'details')}
          >
            {t('tabs.details')}
          </button>
          {!isForkedParent && (
            <>
              <button
                role="tab"
                data-ui="task-detail-tab"
                data-tab="chat"
                id="task-detail-tab-chat"
                tabIndex={activeTab === 'chat' ? 0 : -1}
                aria-selected={activeTab === 'chat'}
                aria-controls={
                  activeTab === 'chat' ? 'task-detail-panel-chat' : undefined
                }
                onClick={() => selectTab('chat')}
                className={taskTabClass(activeTab === 'chat')}
              >
                {t('tabs.chat')}
                {isRunning && (
                  <span
                    data-ui="task-detail-tab-live"
                    role="img"
                    aria-label={t('tabs.live')}
                    className="ml-1.5 inline-block size-1.5 rounded-full bg-primary align-middle"
                  />
                )}
              </button>
              <button
                role="tab"
                data-ui="task-detail-tab"
                data-tab="history"
                id="task-detail-tab-history"
                tabIndex={activeTab === 'history' ? 0 : -1}
                aria-selected={activeTab === 'history'}
                aria-controls={
                  activeTab === 'history'
                    ? 'task-detail-panel-history'
                    : undefined
                }
                onClick={() => selectTab('history')}
                className={taskTabClass(activeTab === 'history')}
              >
                <span className="sm:hidden">{t('tabs.history')}</span>
                <span className="max-sm:hidden">{t('tabs.runHistory')}</span>
                {runCount > 0 && (
                  <span className="ml-1 font-normal">({runCount})</span>
                )}
              </button>
              {showChanges && (
                <button
                  role="tab"
                  data-ui="task-detail-tab"
                  data-tab="changes"
                  id="task-detail-tab-changes"
                  tabIndex={activeTab === 'changes' ? 0 : -1}
                  aria-selected={activeTab === 'changes'}
                  aria-controls={
                    activeTab === 'changes'
                      ? 'task-detail-panel-changes'
                      : undefined
                  }
                  onClick={() => selectTab('changes')}
                  className={taskTabClass(activeTab === 'changes')}
                >
                  {t('tabs.changes')}
                  {changedFileCount > 0 && (
                    <span className="ml-1 font-normal">
                      ({changedFileCount})
                    </span>
                  )}
                </button>
              )}
              {showRecordings && (
                <button
                  role="tab"
                  data-ui="task-detail-tab"
                  data-tab="recordings"
                  id="task-detail-tab-recordings"
                  tabIndex={activeTab === 'recordings' ? 0 : -1}
                  aria-selected={activeTab === 'recordings'}
                  aria-controls={
                    activeTab === 'recordings'
                      ? 'task-detail-panel-recordings'
                      : undefined
                  }
                  onClick={() => selectTab('recordings')}
                  className={taskTabClass(activeTab === 'recordings')}
                >
                  {t('tabs.recordings')}
                  {recordings.length > 0 && (
                    <span className="ml-1 font-normal">
                      ({recordings.length})
                    </span>
                  )}
                </button>
              )}
            </>
          )}
        </div>

        {/* Remount the viewport per tab so browser scroll state and Chat's
            smart-scroll listener cannot leak into another tab. The positions
            above restore each tab to its own previous offset. */}
        {previousChat && (
          <PreviousTranscriptLayer
            previous={previousChat}
            dataUi="task-chat-previous-transcript"
          />
        )}
        <div
          key={activeTab}
          ref={setTabContentNode}
          data-ui="task-tab-content"
          id={`task-detail-panel-${activeTab}`}
          data-task-tab={activeTab}
          data-transcript-revealed={
            activeTab === 'chat' ? String(!chatGated) : undefined
          }
          aria-busy={chatGated || undefined}
          role={activeTab === 'details' ? undefined : 'tabpanel'}
          aria-labelledby={
            activeTab === 'details' ? undefined : `task-detail-tab-${activeTab}`
          }
          className={`${activeTab === 'details' ? 'hidden' : 'order-3 flex-1 min-h-0 lg:col-start-1 lg:row-start-3'} overflow-y-auto overscroll-contain px-4 py-3${chatGated ? ' opacity-0' : ''}`}
          onScroll={handleTabContentScroll}
        >
          {activeTab === 'chat' ? (
            <>
              <div ref={chatContentRef} inert={chatGated} className="space-y-3">
                {/* Older messages loader — shown at the top of the list */}
                {isFetchingOlderMessages && (
                  <div className="flex justify-center py-2">
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                  </div>
                )}
                {!isFetchingOlderMessages && hasOlderMessages && (
                  <div className="flex justify-center py-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (chatRef.current)
                          prevScrollHeightRef.current =
                            chatRef.current.scrollHeight;
                        fetchOlderMessages();
                      }}
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {t('chat.loadOlder')}
                    </button>
                  </div>
                )}

                {/* Message history */}
                {renderedMessages}

                {/* Live streaming bubble */}
                {task_id && hasCurrentStreaming && (
                  <TaskStreamingBubble
                    key={`${task_id}:${currentTaskStreamRunId || 'unowned'}`}
                    taskId={task_id}
                    projectId={project_id}
                    messages={messages}
                    isRunning={isRunning}
                    onSendMessage={handleQuestionAnswer}
                    onOpenArtifact={openArtifact}
                  />
                )}

                {/* Worktree creation before the agent launches */}
                {isPreparing && !hasCurrentStreaming && (
                  <div
                    data-ui="task-preparing-worktree"
                    className="flex items-center gap-2 text-xs text-muted-foreground"
                  >
                    <Loader2 className="size-3 animate-spin" />
                    {t('chat.preparingWorktree')}
                  </div>
                )}

                {/* Waiting in queue indicator */}
                {isQueued && !isPreparing && !hasCurrentStreaming && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {t('chat.waitingInQueue')}
                  </div>
                )}

                {/* Running indicator when no streaming output yet */}
                {isRunning && !hasCurrentStreaming && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {t('chat.agentRunning')}
                    {elapsed > 0 && (
                      <span className="tabular-nums">
                        ({formatDuration(elapsed)})
                      </span>
                    )}
                  </div>
                )}

                {/* Allows a history jump to align at the top margin even when
                  the selected final run is shorter than the chat viewport. */}
                <div ref={runJumpSpacerRef} aria-hidden="true" />

                {messages.length === 0 && messagesLoading && (
                  <p
                    role="status"
                    data-ui="task-chat-loading"
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    {t('chat.loadingMessages')}
                  </p>
                )}

                {/* Empty state: nothing has run yet and nothing is on its way. */}
                {messages.length === 0 &&
                  !messagesLoading &&
                  !isRunning &&
                  !isQueued &&
                  !isPreparing &&
                  !hasError && (
                    <p
                      data-ui="task-chat-empty"
                      className="py-8 text-center text-sm text-muted-foreground"
                    >
                      {t('chat.empty')}
                    </p>
                  )}
              </div>
              <ChatJumpToLatest
                scrollRef={chatRef}
                contentRef={chatContentRef}
                resetKey={task_id}
                onJump={() => {
                  resumeAutoScroll();
                  scrollToBottom();
                }}
              />
            </>
          ) : activeTab === 'history' ? (
            <div className="space-y-4 py-2 animate-in fade-in slide-in-from-top-1 duration-200">
              {runHistoryLoadFailed ? (
                <div
                  data-ui="run-history-error"
                  role="alert"
                  className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-4 text-center"
                >
                  <p className="text-sm font-medium">
                    {t('history.loadError')}
                  </p>
                  <p className="text-xs text-destructive break-words">
                    {runHistoryError instanceof Error
                      ? runHistoryError.message
                      : t('history.unknownError')}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-ui="run-history-retry"
                    disabled={isRunHistoryFetching}
                    onClick={() => void refetchRunHistory()}
                  >
                    {t('common:retry')}
                  </Button>
                </div>
              ) : runHistoryLoading ? (
                <p
                  data-ui="run-history-loading"
                  className="text-sm text-muted-foreground text-center py-8"
                >
                  {t('history.loading')}
                </p>
              ) : (
                <>
                  <TaskStageDurationSummary
                    durations={stageDurations}
                    stages={stages}
                  />
                  {runLogs.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-8">
                      {t('history.noLogs')}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1">
                        {t('history.pastExecutions')}
                      </h3>
                      <div className="divide-y divide-border border rounded-lg overflow-hidden bg-muted/20">
                        {runLogs.map((run) => (
                          <TaskRunHistoryEntryFrame
                            key={run.id}
                            run={run}
                            onJump={handleJumpToRun}
                          >
                            <RunHistoryEntryHeader
                              run={{
                                id: run.id,
                                status: runHistoryStatus(run),
                                runAt: run.run_at,
                                durationMs: run.duration_ms,
                                model: run.model,
                                modelName: run.model_name,
                                tokenTotal: run.tok_total,
                                costUsd: run.cost_usd ?? null,
                                result: run.output,
                                error: run.error,
                              }}
                              showId={false}
                              lead={
                                <Badge
                                  variant="outline"
                                  className="h-5 shrink-0 px-1.5 text-[11px]"
                                  title={
                                    run.stage
                                      ? t('stageId', { id: run.stage })
                                      : t('history.stageNotRecorded')
                                  }
                                >
                                  {run.stage
                                    ? (findStage(stages, run.stage)?.title ??
                                      run.stage)
                                    : t('meta.unknown')}
                                </Badge>
                              }
                              detail={
                                run.agent_name || run.model ? (
                                  <span
                                    className="min-w-0 break-words text-xs text-muted-foreground"
                                    title={[run.agent_name, run.model]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  >
                                    {[
                                      run.agent_name,
                                      run.model ? shortModel(run.model) : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                ) : null
                              }
                              trailing={
                                <TaskRunReviewScore score={run.reviewScore} />
                              }
                            />
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                              {(run.tok_output != null ||
                                run.tok_total != null ||
                                run.tool_usage_count != null) && (
                                <div className="flex items-center gap-2 tabular-nums">
                                  {run.tok_output != null ? (
                                    <>
                                      <span
                                        title={[
                                          t('usage.outputTitle', {
                                            tokens:
                                              run.tok_output.toLocaleString(),
                                          }),
                                          run.tok_input != null
                                            ? t('usage.inputTitle', {
                                                tokens:
                                                  run.tok_input.toLocaleString(),
                                              })
                                            : null,
                                          run.tok_cache_write != null &&
                                          run.tok_cache_write > 0
                                            ? t('usage.cacheWrite', {
                                                tokens:
                                                  run.tok_cache_write.toLocaleString(),
                                              })
                                            : null,
                                          run.tok_cache_read != null &&
                                          run.tok_cache_read > 0
                                            ? t('usage.cacheRead', {
                                                tokens:
                                                  run.tok_cache_read.toLocaleString(),
                                              })
                                            : null,
                                        ]
                                          .filter(Boolean)
                                          .join(' · ')}
                                      >
                                        {t('usage.out', {
                                          tokens: fmtTok(run.tok_output),
                                        })}
                                      </span>
                                      {(() => {
                                        // Cache hit-rate badge — same logic as
                                        // the dialog summary, kept path-aware so
                                        // CLI runs render muted (their cache
                                        // stats come from the underlying API
                                        // call, not from the board's
                                        // cache_control markers).
                                        const pct = getCacheHitPct(run);
                                        if (pct === null) return null;
                                        const path = getRunPath(run);
                                        const cls = path.cacheControlActive
                                          ? 'inline-flex items-center gap-1 px-1.5 py-0 rounded bg-primary/15 text-primary font-medium'
                                          : 'inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border text-muted-foreground';
                                        const title = path.cacheControlActive
                                          ? t('usage.runCacheHitBoardTitle', {
                                              pct,
                                            })
                                          : t(
                                              'usage.runCacheHitUnderlyingTitle',
                                              {
                                                pct,
                                                path: path.label,
                                              },
                                            );
                                        return (
                                          <span className={cls} title={title}>
                                            <span
                                              className={
                                                path.cacheControlActive
                                                  ? 'inline-block size-1.5 rounded-full bg-primary'
                                                  : 'inline-block size-1.5 rounded-full bg-muted-foreground/50'
                                              }
                                            />
                                            {t('usage.cachePct', { pct })}
                                          </span>
                                        );
                                      })()}
                                      {run.tok_context_last != null && (
                                        <span
                                          title={t('usage.contextSnapshot', {
                                            count: run.tok_context_last,
                                            tokens:
                                              run.tok_context_last.toLocaleString(),
                                          })}
                                        >
                                          {fmtCtx(
                                            run.tok_context_last,
                                            run.model,
                                          )}
                                        </span>
                                      )}
                                    </>
                                  ) : run.tok_total != null ? (
                                    <span title={t('usage.olderEstimateTitle')}>
                                      {t('usage.approxTokens', {
                                        count: run.tok_total,
                                        tokens: run.tok_total.toLocaleString(),
                                      })}
                                    </span>
                                  ) : null}
                                  {run.tool_usage_count != null && (
                                    <span title={t('usage.toolCallsTitle')}>
                                      {t('usage.calls', {
                                        count: run.tool_usage_count,
                                      })}
                                    </span>
                                  )}
                                </div>
                              )}
                              <span
                                data-ui="task-run-trigger"
                                data-run-id={run.id}
                                data-user-id={run.trigger?.user?.id ?? ''}
                                data-trigger-source={
                                  run.trigger?.source ?? 'system'
                                }
                                title={t('meta.triggeredByName', {
                                  name:
                                    run.trigger?.user?.username ??
                                    t('meta.automation'),
                                })}
                              >
                                {t('meta.triggeredBy')}{' '}
                                {run.trigger?.user?.username ??
                                  t('meta.automation')}
                              </span>
                              <span
                                className="max-w-[240px] truncate font-mono text-[11px]"
                                title={t('history.runId', { id: run.id })}
                              >
                                {run.id}
                              </span>
                              {run.session_id && (
                                <span
                                  className="max-w-[240px] truncate font-mono text-[11px]"
                                  title={t('history.session', {
                                    id: run.session_id,
                                  })}
                                >
                                  {run.session_id}
                                </span>
                              )}
                            </div>
                            {run.error && (
                              <div className="line-clamp-2 text-xs text-red-600 dark:text-red-400">
                                {run.error}
                              </div>
                            )}
                            {run.output && (
                              <div className="mt-1 line-clamp-3 overflow-hidden rounded bg-muted/50 p-1.5 font-mono text-xs text-foreground/80">
                                {run.output.slice(0, 300)}
                                {run.output.length > 300 ? '...' : ''}
                              </div>
                            )}
                          </TaskRunHistoryEntryFrame>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : activeTab === 'changes' ? (
            <TaskChangesPanel
              taskId={task_id!}
              projectId={project_id}
              checkoutMode={project?.settings?.taskCheckoutMode}
              diff={taskDiff}
              isLoading={taskDiffLoading}
              isError={taskDiffError}
              onRetry={() => void refetchTaskDiff()}
            />
          ) : activeTab === 'recordings' ? (
            <div
              data-ui="task-recordings-tab"
              data-task-id={task_id}
              className="space-y-4 animate-in fade-in slide-in-from-top-1 duration-200"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">
                    {t('recordings.title')}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {t('recordings.description')}
                  </p>
                </div>
                {recordings.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-xs text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                    disabled={deleteRecordingsMutation.isPending}
                    onClick={() => setRecordingDeleteTarget('all')}
                  >
                    <Trash2 className="size-3.5 mr-1.5" />
                    {t('recordings.deleteAll')}
                  </Button>
                )}
              </div>

              {recordings.length === 0 && recordingsLoading ? (
                <p
                  role="status"
                  data-ui="task-recordings-loading"
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {t('recordings.loading')}
                </p>
              ) : recordings.length === 0 && recordingsError ? (
                <div
                  role="alert"
                  data-ui="task-recordings-error"
                  className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-4 text-center"
                >
                  <p className="text-sm font-medium">
                    {t('recordings.loadError')}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void refetchRecordings()}
                  >
                    {t('common:retry')}
                  </Button>
                </div>
              ) : recordings.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t('recordings.empty')}
                </p>
              ) : (
                <TaskRecordingsList
                  recordings={recordings}
                  selectedFilename={selectedRecordingFilename}
                  onSelect={(filename) =>
                    setSelectedRecording(
                      filename && task_id
                        ? { taskId: task_id, filename }
                        : null,
                    )
                  }
                  onDelete={setRecordingDeleteTarget}
                  deleteDisabled={deleteRecordingsMutation.isPending}
                />
              )}
            </div>
          ) : null}
        </div>

        {/* Footer */}
        {activeTab === 'chat' && (
          <div className="order-4 shrink-0 border-t border-border px-4 py-3 space-y-2 lg:col-start-1 lg:row-start-4">
            {/* Error banner — shown when the last run failed. It sits outside
                the scrolling transcript so it stays visible while reading
                earlier messages. Retry is intentionally omitted for kanban
                tasks; use the edit/re-run controls instead. */}
            {hasError && (
              <div
                role="alert"
                data-ui="task-chat-error"
                className="flex max-h-24 flex-col gap-2 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2"
              >
                <div className="flex items-start gap-2">
                  <RotateCcw className="size-3.5 mt-0.5 shrink-0 text-destructive" />
                  <p className="text-xs text-destructive break-words flex-1">
                    {task?.error}
                  </p>
                </div>
              </div>
            )}
            {forkedMessage && (
              <div className="@container">
                <div data-ui="task-composer" className={composerCardClassName}>
                  <div className="space-y-2 px-3 pt-3 pb-1.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
                        <GitFork className="size-3" />
                        {t('fork.forking')}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setForkFromMessageId(null)}
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                    <p className="text-[11px] text-muted-foreground line-clamp-2 italic border-l-2 border-primary/20 pl-2">
                      "{forkedMessage.content.substring(0, 200)}"
                    </p>
                  </div>
                  <Textarea
                    value={forkPrompt}
                    onChange={(e) => setForkPrompt(e.target.value)}
                    placeholder={t('fork.placeholder')}
                    rows={2}
                    className={cn(composerTextareaClassName, 'resize-none')}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleFork();
                      }
                    }}
                  />
                  <div className={cn(composerFooterClassName, 'justify-end')}>
                    <Button
                      size="icon"
                      aria-label={t('fork.label')}
                      onClick={handleFork}
                      disabled={!forkPrompt.trim() || forkMutation.isPending}
                      className={cn(
                        composerSendButtonClassName,
                        'bg-primary text-primary-foreground hover:bg-primary/90 shadow-primary/20 max-sm:size-11',
                      )}
                    >
                      {forkMutation.isPending ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <GitFork className="size-4" />
                      )}
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {!forkedMessage && isRunning && task_id && (
              <TaskBackgroundTasks projectId={project_id} taskId={task_id} />
            )}
            {!forkedMessage && (
              <>
                <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
                  <AttachmentChips
                    attachments={pendingAttachments}
                    onRemove={removeAttachment}
                  />
                </div>
                <div className="@container">
                  <div
                    data-ui="task-composer"
                    className={composerCardClassName}
                  >
                    <Textarea
                      ref={setChatInput}
                      onPaste={handleAttachmentPaste}
                      placeholder={
                        messages.length > 0
                          ? t('composer.followUp')
                          : !isRunning && !isQueued && task?.description?.trim()
                            ? t('composer.extraInstructions')
                            : t('composer.describeTask')
                      }
                      rows={3}
                      className={cn(composerTextareaClassName, 'resize-none')}
                      onInput={() => {
                        useStore
                          .getState()
                          .saveDraftByKey(
                            draftKeyRef.current,
                            chatInputRef.current?.value ?? '',
                          );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          const draft = readDraft();
                          if (
                            messages.length === 0 &&
                            !isRunning &&
                            !isQueued
                          ) {
                            void handleQueue(draft);
                          } else {
                            void handleSend(draft);
                          }
                        }
                      }}
                    />
                    <div className={composerFooterClassName}>
                      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5">
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          data-ui="task-detail-file-input"
                          onChange={(e) => {
                            const input = e.currentTarget;
                            if (input.files && input.files.length > 0) {
                              addFiles(Array.from(input.files));
                            }
                            // Reset so picking the same file again fires another change.
                            input.value = '';
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className={composerFooterIconButtonClassName}
                          aria-label={t('composer.attachFiles')}
                          data-ui="task-detail-attach-button"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Paperclip />
                        </Button>
                        {executeStages.length > 1 &&
                          (messages.length > 0 || isRunning || isQueued
                            ? task && stage?.type !== 'active'
                            : true) && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  aria-label={t('fields.executeInStage')}
                                  className={cn(
                                    composerPillClassName,
                                    'shrink-0',
                                  )}
                                >
                                  <span className="truncate">
                                    {
                                      executeStages.find(
                                        (s) => s.id === displayedQueueStageId,
                                      )?.title
                                    }
                                  </span>
                                  <ChevronDown className="size-2.5 shrink-0 opacity-50" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="start" side="top">
                                {executeStages.map((s) => (
                                  <DropdownMenuItem
                                    key={s.id}
                                    onSelect={() =>
                                      setSelectedQueueStageId(s.id)
                                    }
                                  >
                                    <Check
                                      className={cn(
                                        'size-3.5 shrink-0',
                                        s.id === displayedQueueStageId
                                          ? 'opacity-100'
                                          : 'opacity-0',
                                      )}
                                    />
                                    {s.title}
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
                        <p className={composerHintClassName}>
                          {messages.length === 0 && !isRunning && !isQueued ? (
                            <>
                              {t('composer.hintQueue', {
                                queue:
                                  executeStages.find(
                                    (s) => s.id === validQueueStageId,
                                  )?.title ??
                                  activeStage?.title ??
                                  activeStageTitle,
                                backlog:
                                  initialStage?.title ||
                                  t('composer.stageBacklog'),
                              })}
                            </>
                          ) : (
                            t('composer.hintSend')
                          )}
                        </p>
                        {messages.length === 0 && !isRunning && !isQueued ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="max-sm:h-11"
                              onClick={() => {
                                void handleBacklog(readDraft());
                              }}
                              disabled={queueBusy}
                            >
                              {t('composer.backlog')}
                            </Button>
                            <Button
                              size="sm"
                              className="max-sm:h-11"
                              onClick={() => {
                                void handleQueue(readDraft());
                              }}
                              disabled={queueBusy}
                            >
                              {queueBusy ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <Send className="size-3.5" />
                              )}
                              {t('composer.queue')}
                            </Button>
                          </>
                        ) : (
                          <>
                            {task && stage?.type !== 'active' && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    className={composerPillClassName}
                                    disabled={executeMutation.isPending}
                                  >
                                    {executeMutation.isPending ? (
                                      <Loader2 className="size-3 animate-spin" />
                                    ) : (
                                      <RotateCcw className="size-3" />
                                    )}
                                    {t('composer.rerun')}
                                    <ChevronDown className="size-2.5 shrink-0 opacity-50" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <RerunMenuItems
                                    onRerun={(mode) => void handleRerun(mode)}
                                  />
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                            {(isRunning || isQueued) && (
                              <Button
                                size="icon"
                                variant="outline"
                                aria-label={t('composer.stop')}
                                onClick={() =>
                                  task_id && stopMutation.mutate(task_id)
                                }
                                disabled={stopMutation.isPending}
                                className={cn(
                                  composerStopButtonClassName,
                                  'max-sm:size-11',
                                )}
                              >
                                {stopMutation.isPending ? (
                                  <Loader2 className="size-4 animate-spin" />
                                ) : (
                                  <Square className="size-4" />
                                )}
                              </Button>
                            )}
                            <Button
                              size="icon"
                              aria-label={t('composer.send')}
                              onClick={() => {
                                const draft = readDraft();
                                void handleSend(draft);
                              }}
                              disabled={sendMessageMutation.isPending}
                              className={cn(
                                composerSendButtonClassName,
                                'max-sm:size-11',
                              )}
                            >
                              {sendMessageMutation.isPending ? (
                                <Loader2 className="size-4 animate-spin" />
                              ) : (
                                <Send className="size-4" />
                              )}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        {isDesktop && !propertiesCollapsed && (
          <aside
            data-ui="task-properties"
            aria-label={t('properties.label')}
            className="min-h-0 space-y-5 overflow-y-auto overscroll-contain border-l border-border px-4 py-3 lg:col-start-2 lg:row-span-3 lg:row-start-2"
          >
            {propertiesSections}
          </aside>
        )}
      </DialogContent>
      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('moveTask.dialogTitle')}</DialogTitle>
          </DialogHeader>
          <DialogDescription className="text-xs">
            {t('moveTask.description')}
          </DialogDescription>
          <ProjectPicker
            projects={projects ?? []}
            value=""
            onValueChange={handleMoveToProject}
            allowedProjectIds={moveDestinationIds}
            excludedProjectIds={new Set([project_id])}
            disabled={moveMutation.isPending}
            data-ui="move-project-picker"
            aria-label={t('moveTask.pickerLabel')}
            contentClassName="max-h-72"
          />
        </DialogContent>
      </Dialog>
      <Dialog
        open={recordingDeleteTarget !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !deleteRecordingsMutation.isPending) {
            setRecordingDeleteTarget(null);
          }
        }}
      >
        <DialogContent
          data-ui="task-recording-delete-dialog"
          className="sm:max-w-md"
          showCloseButton={!deleteRecordingsMutation.isPending}
        >
          <DialogHeader>
            <DialogTitle>
              {recordingDeleteTarget === 'all'
                ? t('recordings.deleteAllTitle')
                : t('recordings.deleteTitle')}
            </DialogTitle>
            <DialogDescription>
              {recordingDeleteTarget === 'all'
                ? t('recordings.deleteAllMessage', {
                    count: recordings.length,
                  })
                : t('recordings.deleteMessage', {
                    name:
                      recordingDeleteTarget ?? t('recordings.thisRecording'),
                  })}{' '}
              {t('actionCannotBeUndone')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRecordingDeleteTarget(null)}
              disabled={deleteRecordingsMutation.isPending}
            >
              {t('common:cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={deleteRecordingsMutation.isPending}
              onClick={() => {
                if (!recordingDeleteTarget || !task_id) return;
                deleteRecordingsMutation.mutate({
                  taskId: task_id,
                  filename:
                    recordingDeleteTarget === 'all'
                      ? undefined
                      : recordingDeleteTarget,
                });
              }}
            >
              {deleteRecordingsMutation.isPending && (
                <Loader2 className="size-4 animate-spin" />
              )}
              {recordingDeleteTarget === 'all'
                ? t('recordings.deleteAllConfirm')
                : t('recordings.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}
