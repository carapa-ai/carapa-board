import { memo, useState, useCallback, useRef } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CalendarClock,
  Pause,
  Play,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { confirmAction } from '@/components/confirm-dialog';
import { cn, formatRelativeTime } from '@/lib/utils';
import { formatScheduledTaskCadence } from '@/lib/scheduled-task-format';
import {
  useScheduledTasks,
  useUpdateScheduledTask,
  useDeleteScheduledTask,
} from '@/hooks/use-scheduled-tasks';
import type { ScheduledTask } from '@/types';
import { ScheduledTaskDetailsDialog } from '@/components/scheduled-task-details-dialog';

function statusColor(status: ScheduledTask['status']) {
  if (status === 'active') return 'text-sky-700 dark:text-sky-500';
  if (status === 'paused') return 'text-muted-foreground';
  return 'text-muted-foreground/50';
}

// ─── Single task row ────────────────────────────────────────────────────────

interface TaskRowProps {
  task: ScheduledTask;
  project_id: string;
  selected: boolean;
  task_id: string;
  onSelect: (id: string) => void;
}

const TaskRow = memo(function TaskRow({
  task,
  project_id,
  selected,
  task_id,
  onSelect,
}: TaskRowProps) {
  const { t } = useTranslation(['chat-parts', 'common']);
  const update = useUpdateScheduledTask(project_id);
  const remove = useDeleteScheduledTask(project_id);
  const paused = task.status === 'paused';
  const promptRef = useRef<HTMLParagraphElement>(null);
  const pauseLabel = paused
    ? t('scheduledTasks.resume')
    : t('scheduledTasks.pause');
  return (
    <div className="border-b border-border/40 last:border-0">
      <div
        data-ui="scheduled-task-sidebar-row"
        data-task-id={task.id}
        className={cn(
          'group relative w-full px-3 py-1.5 flex items-start hover:bg-muted/60 transition-colors',
          // --row-bg mirrors the row surface so the revealed action overlay can mask the prompt beneath it.
          '[--row-bg:var(--sidebar)] hover:[--row-bg:color-mix(in_oklab,var(--sidebar),var(--muted)_60%)] focus-within:[--row-bg:color-mix(in_oklab,var(--sidebar),var(--muted)_60%)]',
          selected &&
            'bg-muted/60 [--row-bg:color-mix(in_oklab,var(--sidebar),var(--muted)_60%)]',
        )}
      >
        <button
          type="button"
          data-ui="scheduled-task-details-trigger"
          aria-label={t('scheduledTasks.open', { prompt: task.prompt })}
          className="min-w-0 flex-1 flex items-start gap-1.5 text-left"
          onClick={() => onSelect(task_id)}
        >
          <CalendarClock
            className={cn(
              'size-3 mt-0.5 flex-shrink-0',
              statusColor(task.status),
            )}
          />
          <div className="min-w-0 flex-1">
            <Tooltip content={task.prompt} whenClipped={promptRef} side="right">
              <p
                ref={promptRef}
                className="text-[11px] font-medium truncate leading-tight"
              >
                {task.prompt}
              </p>
            </Tooltip>
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              {task.running && (
                <Tooltip content={t('scheduledTasks.running')} side="right">
                  <div
                    data-ui="scheduled-task-sidebar-running-marker"
                    role="img"
                    aria-label={t('scheduledTasks.running')}
                    className="size-1.5 rounded-full flex-shrink-0 bg-sky-600 dark:bg-sky-500"
                  />
                </Tooltip>
              )}
              <span className="text-[10px] text-muted-foreground font-mono">
                {formatScheduledTaskCadence(task)}
              </span>
              <Badge
                variant="outline"
                className={cn(
                  'text-[10px] h-3.5 px-1 leading-none',
                  task.status === 'active' &&
                    'border-sky-600/60 text-sky-700 dark:border-sky-500/50 dark:text-sky-600',
                  task.status === 'paused' &&
                    'border-muted-foreground/40 text-muted-foreground',
                  task.status === 'completed' &&
                    'border-muted-foreground/20 text-muted-foreground/50',
                )}
              >
                {t(`scheduledTasks.status.${task.status}`)}
              </Badge>
              {task.nextRun &&
                task.status === 'active' &&
                new Date(task.nextRun).getTime() > Date.now() && (
                  <span className="text-[10px] text-muted-foreground">
                    {formatRelativeTime(task.nextRun)}
                  </span>
                )}
            </div>
          </div>
        </button>
        {/* Trailing actions overlay the row's right end on hover/focus, with a
            left-edge fade so a truncated prompt dissolves instead of clipping. */}
        <div
          data-ui="scheduled-task-sidebar-actions"
          className={cn(
            'absolute inset-y-0 right-0 z-[1] flex items-center gap-1 pl-2 pr-3 bg-[var(--row-bg)] transition-opacity opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto max-md:opacity-100 max-md:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-4 before:bg-gradient-to-r before:from-transparent before:to-[var(--row-bg)] before:content-[\"\"] max-md:before:hidden [@media(hover:none)]:before:hidden',
          )}
        >
          {task.status !== 'completed' && (
            <Tooltip content={pauseLabel} side="right">
              <Button
                data-ui="scheduled-task-sidebar-status"
                aria-label={pauseLabel}
                variant="ghost"
                size="icon"
                className="size-6 max-md:size-9"
                disabled={update.isPending}
                onClick={() => {
                  update.mutate({
                    scheduled_task_id: task.id,
                    data: { status: paused ? 'active' : 'paused' },
                  });
                }}
              >
                {paused ? (
                  <Play className="size-3" />
                ) : (
                  <Pause className="size-3" />
                )}
              </Button>
            </Tooltip>
          )}
          <Tooltip content={t('scheduledTasks.delete')} side="right">
            <Button
              data-ui="scheduled-task-sidebar-delete"
              aria-label={t('scheduledTasks.delete')}
              variant="ghost"
              size="icon"
              className="size-6 max-md:size-9 text-destructive"
              disabled={remove.isPending}
              onClick={async () => {
                const confirmed = await confirmAction(
                  t('scheduledTasks.deleteBody'),
                  {
                    title: t('scheduledTasks.deleteTitle'),
                    confirmLabel: t('common:delete'),
                    destructive: true,
                  },
                );
                if (!confirmed) return;
                remove.mutate(task.id);
              }}
            >
              <Trash2 className="size-3" />
            </Button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
});

// ─── Main section component ──────────────────────────────────────────────────

interface ScheduledTasksSidebarSectionProps {
  project_id: string;
}

export function ScheduledTasksSidebarSection({
  project_id,
}: ScheduledTasksSidebarSectionProps) {
  const { t } = useTranslation('chat-parts');
  const storageKey = `chat-scheduled-tasks-expanded-${project_id}`;

  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === 'true';
    } catch {
      return false;
    }
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: tasks = [] } = useScheduledTasks(project_id, {
    refetchInterval: 60_000,
  });

  const toggleExpanded = () => {
    setExpanded((v) => {
      const next = !v;
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        // ignore
      }
      if (!next) setSelectedId(null);
      return next;
    });
  };

  const handleSelectTask = useCallback((id: string) => {
    setSelectedId(id);
  }, []);

  return (
    <div className="border-t border-border flex-shrink-0">
      {/* Header / toggle */}
      <button
        data-ui="scheduled-tasks-sidebar-toggle"
        aria-expanded={expanded}
        className="w-full flex items-center gap-1.5 px-3 py-2 hover:bg-muted/60 transition-colors text-left"
        onClick={toggleExpanded}
      >
        {expanded ? (
          <ChevronDown className="size-3 flex-shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 flex-shrink-0 text-muted-foreground" />
        )}
        <span className="text-xs font-medium text-muted-foreground flex-1">
          {t('scheduledTasks.title')}
        </span>
        {tasks.length > 0 && (
          <Badge
            variant="secondary"
            className="text-[10px] h-4 px-1.5 leading-none"
          >
            {tasks.length}
          </Badge>
        )}
      </button>

      {/* Expanded list */}
      {expanded && (
        <div className="border-t border-border/40">
          {tasks.length === 0 ? (
            <p className="px-3 py-3 text-[11px] text-muted-foreground">
              {t('scheduledTasks.empty')}
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  project_id={project_id}
                  selected={selectedId === task.id}
                  task_id={task.id}
                  onSelect={handleSelectTask}
                />
              ))}
            </div>
          )}
        </div>
      )}
      <ScheduledTaskDetailsDialog
        project_id={project_id}
        task={tasks.find((task) => task.id === selectedId) ?? null}
        open={selectedId !== null}
        onOpenChange={(open) => !open && setSelectedId(null)}
      />
    </div>
  );
}
