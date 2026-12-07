import { useState, useEffect, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Plus,
  Play,
  Pause,
  Square,
  Clock,
  Database,
  LayoutGrid,
  MessageSquare,
  Target,
  Menu,
  ChevronUp,
  ChevronDown,
  Minus,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  SquarePen,
} from 'lucide-react';
import { ProjectTitleMenu } from './project-title-menu';
import {
  useProjects,
  useProjectsStatusSummary,
  useStopProject,
  usePauseProject,
  useStartProject,
  useSetParallelism,
  useUpdateProjectMode,
} from '@/hooks/use-projects';
import { useStore } from '@/store';
import { useAuth } from '@/lib/auth';
import { shortcutHint } from '@/lib/platform';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { cn } from '@/lib/utils';
import { availableProjectModes } from '@/lib/modes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HeaderUtilities } from '@/components/layout/header-utilities';
import { confirmAction } from '@/components/confirm-dialog';
import { useWorkspaceToggleStore } from '@/hooks/use-workspace-toggle';
import { useChatHeaderActionStore } from '@/hooks/use-chat-header-action';
import { useMediaQuery } from '@/hooks/use-media-query';
import type { ProjectMode, ProjectModeStatuses } from '@/types';
import { useAppConfig } from '@/hooks/use-app-config';

interface HeaderProps {
  project_id: string;
}

type EnabledProjectModes = Record<ProjectMode, boolean>;

const projectModes = [
  { id: 'chat', icon: MessageSquare },
  { id: 'kanban', icon: LayoutGrid },
  { id: 'objectives', icon: Target },
] as const;

export function ProjectModeSwitcher({
  currentMode,
  enabledModes,
  statuses,
  compact = false,
  showLabels = false,
  className,
  onSwitch,
}: {
  currentMode: ProjectMode;
  enabledModes: EnabledProjectModes;
  statuses?: ProjectModeStatuses;
  compact?: boolean;
  /** Always render the mode name beside its icon and share the row evenly. */
  showLabels?: boolean;
  className?: string;
  onSwitch: (mode: ProjectMode) => void;
}) {
  const { t } = useTranslation('layout');
  // Mirrors the `lg` breakpoint: from there on the desktop buttons show their
  // text label, so an idle mode's tooltip would only repeat visible text.
  const desktopLabelsShown = useMediaQuery('(min-width: 1024px)');
  return (
    <nav
      aria-label={t('header.projectViews')}
      data-ui="project-mode-switcher"
      data-display={compact ? 'compact' : 'desktop'}
      className={cn(
        'items-center gap-0.5 rounded-md border border-border p-0.5',
        !compact && 'md:h-8',
        className,
      )}
    >
      {projectModes.map(({ id, icon: Icon }) => {
        if (!enabledModes[id]) return null;
        const label = t(`modes.${id}`);
        const activityState = statuses?.[id] ?? 'idle';
        const stateLabel =
          activityState === 'idle' ? '' : t(`modes.state.${activityState}`);
        const modeAriaLabel =
          activityState === 'idle'
            ? t('modes.modeLabel', { mode: label })
            : t('modes.modeLabelWithState', {
                mode: label,
                state: stateLabel,
              });
        return (
          <Tooltip
            key={id}
            content={
              showLabels ||
              (!compact && desktopLabelsShown && activityState === 'idle')
                ? null
                : modeAriaLabel
            }
            side="bottom"
          >
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={modeAriaLabel}
              aria-current={currentMode === id ? 'page' : undefined}
              data-ui="project-mode-button"
              data-mode={id}
              onClick={() => onSwitch(id)}
              className={cn(
                'relative rounded',
                !compact && 'md:h-7 lg:w-auto lg:px-2 lg:gap-1.5',
                showLabels && 'h-8 w-auto flex-1 gap-1.5 px-2 text-xs',
                currentMode === id && 'bg-accent text-accent-foreground',
              )}
            >
              <Icon className="size-3.5" />
              {showLabels ? (
                <span>{label}</span>
              ) : (
                !compact && <span className="hidden lg:inline">{label}</span>
              )}
              {activityState !== 'idle' && (
                <span
                  role="status"
                  aria-label={t('modes.statusLabel', {
                    mode: label,
                    state: stateLabel,
                  })}
                  data-ui="project-mode-status"
                  data-mode={id}
                  data-state={activityState}
                  className={cn(
                    'absolute right-0.5 top-0.5 size-1.5 rounded-full',
                    activityState === 'working'
                      ? 'bg-blue-600 dark:bg-blue-500'
                      : 'bg-green-600 dark:bg-green-500',
                  )}
                />
              )}
            </Button>
          </Tooltip>
        );
      })}
    </nav>
  );
}

/** Server accepts whole-number parallel worktrees in 1–10. */
export function clampParallelism(value: number): number {
  return Math.max(1, Math.min(10, value));
}

export function Header({ project_id }: HeaderProps) {
  const { t } = useTranslation('layout');
  const { data: projects } = useProjects();
  const { data: statusSummary } = useProjectsStatusSummary();
  const setAddDialogOpen = useStore((s) => s.setAddDialogOpen);
  const setAddCronjobDialogOpen = useStore((s) => s.setAddCronjobDialogOpen);
  const setAddDatasetTaskDialogOpen = useStore(
    (s) => s.setAddDatasetTaskDialogOpen,
  );
  const navigate = useNavigate();
  const { location } = useRouterState();
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const desktopSidebarCollapsed = useStore((s) => s.desktopSidebarCollapsed);
  const setDesktopSidebarCollapsed = useStore(
    (s) => s.setDesktopSidebarCollapsed,
  );
  const activeObjectiveId = useStore(
    (s) => s.activeObjectiveByProject[project_id] ?? null,
  );

  const { data: config } = useAppConfig();
  const setLastProjectId = useStore((s) => s.setLastProjectId);
  const userId = useAuth((s) => s.user?.id ?? null);
  const workspaceToggle = useWorkspaceToggleStore((s) => s.registration);
  const chatHeaderAction = useChatHeaderActionStore((s) => s.registration);

  useEffect(() => {
    if (project_id) {
      setLastProjectId(project_id, userId);
    }
  }, [project_id, setLastProjectId, userId]);
  const project = projects?.find((p) => p.id === project_id);
  const status = project?.settings?.status ?? 'running';
  const checkoutMode = project?.settings?.taskCheckoutMode ?? 'shared';
  const parallelism = project?.settings?.maxParallelWorktrees ?? 1;
  const availableModes = availableProjectModes(project, config);
  // The mode picker requires BOTH the global module flag (from /api/config) AND
  // either the per-project enabledModes list or per-project setting. The global
  // flag is a hard floor — if a module is disabled at the backend, no per-project
  // setting can re-enable it from the UI.
  const hasKanban = availableModes.includes('kanban');
  const hasChat = availableModes.includes('chat');
  const hasObjectives = availableModes.includes('objectives');
  // A single available view needs no mode switcher (desktop or mobile).
  const enabledModeCount = [hasKanban, hasChat, hasObjectives].filter(
    Boolean,
  ).length;
  const currentMode: ProjectMode = location.pathname.startsWith('/chat/')
    ? 'chat'
    : location.pathname.startsWith('/objectives/') ||
        location.pathname.startsWith('/objective/')
      ? 'objectives'
      : 'kanban';

  const setParallelism = useSetParallelism(project_id);
  const updateMode = useUpdateProjectMode(project_id);
  const stop = useStopProject(project_id);
  const pause = usePauseProject(project_id);
  const start = useStartProject(project_id);

  const lastClickRef = useRef(0);
  const parallelRowRef = useRef<HTMLDivElement>(null);

  const [localParallel, setLocalParallel] = useState(parallelism);
  useEffect(() => {
    if (!setParallelism.isPending) {
      setLocalParallel(parallelism);
    }
  }, [parallelism, setParallelism.isPending]);

  function flushParallel(value?: number) {
    const val = value !== undefined ? value : localParallel;
    const clamped = clampParallelism(val);
    setLocalParallel(clamped);
    if (clamped !== parallelism) {
      setParallelism.mutate(clamped);
    }
  }

  // Shared by pointer and keyboard activation; the cooldown swallows the
  // duplicate event a single touch can produce.
  function stepParallel(next: number) {
    const now = Date.now();
    if (now - lastClickRef.current < 200) return;
    lastClickRef.current = now;
    setLocalParallel(next);
    flushParallel(next);
  }

  function parallelControls(): HTMLElement[] {
    return Array.from(
      parallelRowRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input',
      ) ?? [],
    );
  }

  // Radix menus swallow Tab, so focus never reaches the stepper by itself:
  // Tab from a menu item enters the row, and Tab past either end of the row
  // returns focus to the menu.
  function handleMenuTab(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Tab') return;
    const controls = parallelControls();
    if (controls.length === 0) return;
    e.preventDefault();
    (e.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
  }

  function handleParallelRowKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Keep Radix typeahead/arrow handling away from the input and buttons.
    e.stopPropagation();
    if (e.key !== 'Tab') return;
    const controls = parallelControls();
    const index = controls.indexOf(e.target as HTMLElement);
    const leaving = e.shiftKey ? index <= 0 : index === controls.length - 1;
    if (!leaving) return;
    e.preventDefault();
    e.currentTarget.closest<HTMLElement>('[role="menu"]')?.focus();
  }

  // Stopping kills running agents immediately, so ask first; cancelling
  // leaves the board untouched.
  async function handleStopAll() {
    const confirmed = await confirmAction(
      t('header.run.stopAllConfirmMessage'),
      {
        title: t('header.run.stopAllConfirmTitle'),
        confirmLabel: t('header.run.stopAllConfirmLabel'),
        cancelLabel: t('common:cancel'),
        closeLabel: t('common:close'),
        destructive: true,
      },
    );
    if (!confirmed) return;
    stop.mutate();
  }

  function handleModeSwitch(mode: ProjectMode) {
    if (mode === currentMode) return;
    updateMode.mutate(mode);
    if (mode === 'objectives' && activeObjectiveId) {
      navigate({
        to: '/objective/$projectId/$objectiveId',
        params: { projectId: project_id, objectiveId: activeObjectiveId },
      });
      return;
    }
    const to =
      mode === 'chat'
        ? '/chat/$projectId'
        : mode === 'objectives'
          ? '/objectives/$projectId'
          : '/board/$projectId';
    navigate({ to, params: { projectId: project_id } });
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-y-2 px-2 md:px-6 min-h-[56px] py-2.5 md:py-3 border-b border-border bg-background sticky top-0 z-30">
      <div className="flex min-w-0 flex-1 items-center gap-1 md:gap-3 md:flex-initial">
        <Button
          variant="ghost"
          size="icon-xs"
          className="md:hidden shrink-0 max-md:size-9"
          aria-label={t('header.openMenu')}
          data-ui="open-menu-trigger"
          aria-expanded={sidebarOpen}
          aria-controls="global-sidebar"
          onClick={() => setSidebarOpen(true)}
        >
          <Menu className="size-5" />
        </Button>
        {desktopSidebarCollapsed && (
          <Tooltip
            content={t('header.showSidebarHint', {
              shortcut: shortcutHint('B'),
            })}
            side="bottom"
            redundant={false}
          >
            <Button
              variant="ghost"
              size="icon-xs"
              className="hidden md:inline-flex shrink-0"
              aria-label={t('header.showSidebar')}
              aria-keyshortcuts="Control+B Meta+B"
              aria-expanded={false}
              aria-controls="global-sidebar"
              data-ui="global-sidebar-expand"
              onClick={() => setDesktopSidebarCollapsed(false)}
            >
              <PanelLeftOpen className="size-4" />
            </Button>
          </Tooltip>
        )}
        <h2 className="min-w-0 text-sm font-semibold md:hidden">
          <ProjectTitleMenu
            project={project}
            fallbackName={project_id}
            statuses={statusSummary?.projects[project_id]}
          />
        </h2>
        {desktopSidebarCollapsed && (
          <>
            <h2 className="hidden min-w-0 max-w-32 text-base font-semibold md:block lg:max-w-44 xl:max-w-60">
              <ProjectTitleMenu
                project={project}
                fallbackName={project_id}
                statuses={statusSummary?.projects[project_id]}
              />
            </h2>
            {enabledModeCount > 1 && (
              <span
                aria-hidden="true"
                className="hidden text-muted-foreground xl:inline"
              >
                /
              </span>
            )}
          </>
        )}
        {enabledModeCount > 1 && (
          <ProjectModeSwitcher
            currentMode={currentMode}
            enabledModes={{
              kanban: hasKanban,
              chat: hasChat,
              objectives: hasObjectives,
            }}
            statuses={statusSummary?.projects[project_id]}
            onSwitch={handleModeSwitch}
            className="hidden md:flex"
          />
        )}
      </div>

      <div className="flex items-center gap-1 md:gap-4 ml-auto">
        {/* Full Kanban run controls and the create menu belong to the board
            view only; Chat/Objectives keep their own actions. */}
        {hasKanban && currentMode === 'kanban' && (
          <>
            {/* Desktop Run controls — only from xl up, where the top row
                is wide enough to hold them next to the mode switcher
                without wrapping; below xl they live in the run dropdown. */}
            <div className="hidden xl:flex items-center gap-1 border-r border-border pr-2 md:pr-3 mr-0.5 md:mr-1">
              {checkoutMode === 'worktree' && (
                <div
                  className="flex h-8 items-center gap-0.5 rounded-md border border-border bg-muted/30 p-0.5"
                  data-toolbar-group
                  data-ui="header-parallelism"
                >
                  <span className="hidden pl-1 text-xs text-muted-foreground xl:inline">
                    {t('header.run.parallel')}
                  </span>
                  <Tooltip content={t('header.run.decrease')} side="bottom">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('header.run.decrease')}
                      disabled={localParallel <= 1}
                      onClick={() =>
                        stepParallel(Math.max(1, localParallel - 1))
                      }
                      className="h-7 w-7 rounded"
                    >
                      <Minus className="size-3.5" />
                    </Button>
                  </Tooltip>
                  <Tooltip
                    content={t('header.run.parallelWorktreesRange')}
                    side="bottom"
                  >
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={localParallel}
                      onChange={(e) => setLocalParallel(Number(e.target.value))}
                      onBlur={() => flushParallel()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') flushParallel();
                      }}
                      aria-label={t('header.run.parallelWorktreesRange')}
                      className="w-5 md:w-6 text-center text-xs md:text-sm bg-transparent border-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                  </Tooltip>
                  <Tooltip content={t('header.run.increase')} side="bottom">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('header.run.increase')}
                      disabled={localParallel >= 10}
                      onClick={() =>
                        stepParallel(Math.min(10, localParallel + 1))
                      }
                      className="h-7 w-7 rounded"
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  </Tooltip>
                </div>
              )}
              {/* Segmented transport: the active board state gets a quiet
                  tinted pill (aria-pressed) instead of a filled button, so
                  + New stays the only filled primary CTA in the navbar. */}
              <div
                className="flex h-8 items-center gap-0.5 rounded-md border border-border bg-muted/30 p-0.5"
                data-toolbar-group
              >
                <Tooltip content={t('header.run.stopAllAgents')} side="bottom">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('header.run.stopAllAgents')}
                    aria-pressed={status === 'stopped'}
                    onClick={handleStopAll}
                    disabled={stop.isPending}
                    className={cn(
                      'h-7 w-7 rounded',
                      status === 'stopped' &&
                        'bg-destructive/15 text-destructive',
                    )}
                  >
                    <Square className="size-4" />
                  </Button>
                </Tooltip>
                <Tooltip content={t('header.run.pauseHint')} side="bottom">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('header.run.pauseHint')}
                    aria-pressed={status === 'paused'}
                    onClick={() => {
                      if (status !== 'paused') pause.mutate();
                    }}
                    disabled={pause.isPending}
                    className={cn(
                      'h-7 w-7 rounded',
                      status === 'paused' &&
                        'bg-amber-500/15 text-amber-700 dark:text-amber-400',
                    )}
                  >
                    <Pause className="size-4" />
                  </Button>
                </Tooltip>
                <Tooltip content={t('header.run.start')} side="bottom">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('header.run.start')}
                    aria-pressed={status === 'running'}
                    onClick={() => {
                      if (status !== 'running') start.mutate();
                    }}
                    disabled={start.isPending}
                    className={cn(
                      'h-7 w-7 rounded',
                      status === 'running' &&
                        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
                    )}
                  >
                    <Play className="size-4" />
                  </Button>
                </Tooltip>
              </div>
            </div>

            {/* Run controls dropdown below xl (phones and narrow desktops) */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Tooltip content={t('header.run.controls')} side="bottom">
                  <Button
                    size="icon-xs"
                    variant="outline"
                    className="xl:hidden mr-1 max-md:size-9"
                    aria-label={t('header.run.controls')}
                  >
                    {status === 'running' ? (
                      <Play className="size-3.5 text-primary" />
                    ) : status === 'paused' ? (
                      <Pause className="size-3.5 text-amber-700 dark:text-amber-500" />
                    ) : status === 'stopped' ? (
                      <Square className="size-3.5 text-destructive" />
                    ) : (
                      <Play className="size-3.5" />
                    )}
                  </Button>
                </Tooltip>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-52 p-2"
                onKeyDown={handleMenuTab}
              >
                {checkoutMode === 'worktree' && (
                  <div className="flex items-center justify-between mb-2 px-2">
                    <span className="text-[10px] uppercase font-bold text-muted-foreground">
                      {t('header.run.parallelColon')}
                    </span>
                    <div
                      ref={parallelRowRef}
                      className="flex items-center gap-1"
                      onKeyDown={handleParallelRowKeyDown}
                    >
                      <Button
                        variant="outline"
                        size="icon-xs"
                        className="size-8"
                        aria-label={t('header.run.decreaseParallelWorktrees')}
                        disabled={localParallel <= 1}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          stepParallel(Math.max(1, localParallel - 1));
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          stepParallel(Math.max(1, localParallel - 1));
                        }}
                      >
                        <ChevronDown className="size-4" />
                      </Button>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        aria-label={t('header.run.parallelWorktrees')}
                        value={localParallel}
                        onChange={(e) =>
                          setLocalParallel(Number(e.target.value))
                        }
                        onBlur={() => flushParallel()}
                        className="w-8 text-center text-sm bg-transparent border-none focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none font-medium"
                      />
                      <Button
                        variant="outline"
                        size="icon-xs"
                        className="size-8"
                        aria-label={t('header.run.increaseParallelWorktrees')}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          stepParallel(Math.min(10, localParallel + 1));
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          stepParallel(Math.min(10, localParallel + 1));
                        }}
                      >
                        <ChevronUp className="size-4" />
                      </Button>
                    </div>
                  </div>
                )}
                <DropdownMenuItem
                  onClick={() => start.mutate()}
                  disabled={start.isPending || status === 'running'}
                  className="gap-2"
                >
                  <Play className="size-4" />
                  {t('header.run.startProcessing')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => pause.mutate()}
                  disabled={pause.isPending || status === 'paused'}
                  className="gap-2"
                >
                  <Pause className="size-4" />
                  {t('header.run.pause')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={handleStopAll}
                  disabled={stop.isPending}
                  className="gap-2 text-destructive focus:text-destructive"
                >
                  <Square className="size-4" />
                  {t('header.run.stopAll')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Tooltip
                  content={t('header.create.triggerLabel')}
                  side="bottom"
                >
                  <Button
                    data-ui="header-create-menu-trigger"
                    aria-label={t('header.create.triggerLabel')}
                    size="icon-xs"
                    variant="default"
                    className="max-md:size-9 md:h-8 md:w-auto md:gap-1.5 md:px-3"
                  >
                    <Plus className="size-4" />
                    <span className="hidden md:inline">
                      {t('header.create.new')}
                    </span>
                  </Button>
                </Tooltip>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-ui="header-create-menu"
                align="end"
                className="w-48"
              >
                <DropdownMenuItem onClick={() => setAddDialogOpen(true)}>
                  <Plus className="size-4 mr-2" />
                  {t('header.create.addTask')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setAddDatasetTaskDialogOpen(true)}
                >
                  <Database className="size-4 mr-2" />
                  {t('header.create.addDatasetTask')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setAddCronjobDialogOpen(true)}>
                  <Clock className="size-4 mr-2" />
                  {t('header.create.addCronjob')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}

        {/* Outside Kanban mode a paused/stopped board gets a quiet chip that
            jumps back to the board, so it is not overlooked from Chat or
            Objectives. A running board needs no cue here. */}
        {hasKanban &&
          currentMode !== 'kanban' &&
          (status === 'paused' || status === 'stopped') && (
            <Tooltip content={t('header.boardStatus.tooltip')} side="bottom">
              <Button
                variant="ghost"
                size="icon-xs"
                data-ui="header-board-status"
                data-state={status}
                aria-label={t(`header.boardStatus.${status}`)}
                onClick={() => handleModeSwitch('kanban')}
                className="gap-1.5 text-xs text-muted-foreground md:h-8 md:w-auto md:px-2"
              >
                {status === 'paused' ? (
                  <Pause className="size-3.5 text-amber-700 dark:text-amber-500" />
                ) : (
                  <Square className="size-3.5 text-destructive" />
                )}
                {/* Icon-only below md: the icon-xs button is a fixed 24px
                    wide there, so the label stays in aria-label/tooltip. */}
                <span className="hidden md:inline">
                  {t(`header.boardStatus.${status}`)}
                </span>
              </Button>
            </Tooltip>
          )}

        {/* Chat pages register their New chat action here on mobile and
            while the desktop conversation list is collapsed; it takes the
            same primary CTA slot Kanban's + New uses. */}
        {chatHeaderAction && (
          <Tooltip content={t('header.newChat')} side="bottom">
            <Button
              data-ui="header-new-chat"
              aria-label={t('header.newChat')}
              size="icon-xs"
              variant="default"
              className="max-md:size-9 md:h-8 md:w-auto md:gap-1.5 md:px-3"
              disabled={chatHeaderAction.disabled}
              onClick={chatHeaderAction.onNewChat}
            >
              <SquarePen className="size-4" />
              <span className="hidden md:inline">{t('header.newChat')}</span>
            </Button>
          </Tooltip>
        )}

        <HeaderUtilities />

        {workspaceToggle && (
          <div className="flex items-center border-l border-border/50 max-md:border-l-0 pl-0 md:pl-4">
            <Tooltip
              content={
                workspaceToggle.open
                  ? t('header.workspace.close')
                  : t('header.workspace.open')
              }
              side="bottom"
            >
              <Button
                data-ui="header-workspace-toggle"
                variant={workspaceToggle.open ? 'secondary' : 'ghost'}
                size="icon-xs"
                className="max-md:size-9 md:h-8 md:w-8 xl:w-auto xl:px-2.5 xl:gap-1.5"
                aria-label={t('header.workspace.label')}
                aria-pressed={workspaceToggle.open}
                onClick={workspaceToggle.toggle}
              >
                {workspaceToggle.open ? (
                  <PanelRightClose className="size-4" />
                ) : (
                  <PanelRightOpen className="size-4" />
                )}
                <span className="hidden xl:inline">
                  {t('header.workspace.label')}
                </span>
              </Button>
            </Tooltip>
          </div>
        )}
      </div>
      <ProjectModeSwitcher
        currentMode={currentMode}
        enabledModes={{
          kanban: hasKanban,
          chat: hasChat,
          objectives: hasObjectives,
        }}
        statuses={statusSummary?.projects[project_id]}
        compact
        showLabels
        onSwitch={handleModeSwitch}
        className={cn(
          'basis-full md:hidden',
          // A single available view needs no switcher row of its own.
          enabledModeCount > 1 ? 'flex' : 'hidden',
        )}
      />
    </header>
  );
}
