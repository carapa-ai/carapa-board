import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '@/lib/i18n';
import {
  Link,
  useNavigate,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import {
  Layers,
  Plus,
  Power,
  RotateCcw,
  Loader2,
  ChevronDown,
  ChevronRight,
  Server,
  RefreshCw,
  MessageCircle,
  Smartphone,
  Folder,
  GripVertical,
  X,
  ExternalLink,
  LogOut,
  Check,
  AlertCircle,
  HelpCircle,
  Users,
  UserCircle,
  Plug,
  ChartNoAxesCombined,
  BrainCircuit,
  Bot,
  ChevronUp,
  PanelLeftClose,
  CloudOff,
  PowerOff,
  Clock,
  Ellipsis,
  ArrowUpDown,
  SlidersHorizontal,
  KeyRound,
  MonitorSmartphone,
  Hammer,
  Info,
  Database,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import carapaBotIcon from '@/assets/carapa-bot.png';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useProjects,
  useUpdateProjectsOrder,
  useProjectsStatusSummary,
} from '@/hooks/use-projects';
import { useWhatsAppStatus } from '@/hooks/use-whatsapp';
import {
  logoutWhatsApp,
  rebuildBoard,
  restartBoard,
  cancelPendingBoardRestart,
  fetchServerWebBuildStatus,
  ApiError,
} from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  SandboxInfoDialog,
  computeAggregatedVersionStatus,
} from '@/components/layout/sandbox-info-dialog';
import {
  useSandboxStatus,
  usePublishedApp,
  useStartSandbox,
  useRestartSandbox,
  useRestartSandboxWhenIdle,
  useCancelPendingRestart,
  useSandboxPendingRestart,
  useSandboxPs,
  useSandboxInstancePs,
} from '@/hooks/use-sandbox';
import { Button } from '@/components/ui/button';
import { FieldRow } from '@/components/ui/field-row';
import { toast } from 'sonner';
import { SearchInput } from '@/components/ui/search-input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, isTextClipped } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useTheme } from '@/lib/theme';
import { shortcutHint } from '@/lib/platform';
import { useQueryLoadState } from '@/lib/use-query-load-state';
import { showBuildLog } from '@/lib/build-log';
import {
  isSandboxInstanceMatch,
  projectSandboxName,
  projectSandboxTarget,
  sandboxDownProjectIds,
} from '@/lib/sandbox-instance';
import { useStore } from '@/store';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { useGlobalSidebarResize } from '@/hooks/use-global-sidebar-resize';
import { canUseProjectShell } from '@/lib/project-code';
import { useAuth } from '@/lib/auth';
import {
  canEditRepositoryConnection,
  sandboxLifecycleIsManaged,
} from '@/lib/sandbox-settings';
import { confirmAction } from '@/components/confirm-dialog';
import {
  ANDROID_OTA_PROMPT_EVENT,
  armAndroidOtaAutoApply,
  clearAndroidOtaAutoApply,
  getAndroidOtaStatus,
  isAndroidNative,
  subscribeAndroidOtaStatus,
  type AndroidOtaStatus,
} from '@/lib/android-ota';
import { useDeletionRequestCount } from './account-deletion';
import { AddProjectDialog } from './add-project-dialog';
import { QueryErrorState } from './query-error-state';
import {
  NowPanel,
  countNowBadge,
  countNowItems,
  useNowGroups,
} from './now-panel';
import { ProjectTitleMenu } from './project-title-menu';
import { rovingKeyDown, rovingRowOf } from './roving-list';
import {
  PROJECT_MODE_STATUS_DEFINITIONS,
  ProjectActionsMenu,
  resolveEnabledModes,
  resolveProjectTarget,
  useProjectTarget,
} from './project-actions-menu';
import { SandboxSshLink } from './sandbox-ssh';
import { CopyableText } from './sandbox-endpoints';
import { AddWhatsAppGroupDialog } from './add-whatsapp-group-dialog';
import { LinkProjectToWhatsAppDialog } from './link-project-to-whatsapp-dialog';

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Project, ProjectMode, ProjectModeStatuses } from '@/types';
import { useAppConfig } from '@/hooks/use-app-config';

const COLLAPSED_PARENTS_KEY = 'sidebar_collapsed_parents';
const PROJECT_LAST_ACTIVE_KEY = 'sidebar_project_last_active';
const accountSectionLabelClass =
  'px-2 pt-1.5 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground';
/** How long a project stays in the collapsed projects list after activity. */
const RECENT_ACTIVITY_WINDOW_MS = 4 * 60 * 60 * 1000;
const RECENT_ACTIVITY_TICK_MS = 60_000;

const MOBILE_MAX_WIDTH = 768;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
/** Editable controls keep their own Ctrl/Cmd+B behavior (bold, cursor moves). */
const EDITABLE_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable], [role="textbox"]';
const PROJECT_SEARCH_INPUT_SELECTOR = 'input[data-ui="sidebar-project-search"]';

function subscribeViewportWidth(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}
const getIsMobileViewport = () => window.innerWidth < MOBILE_MAX_WIDTH;

// Tabbable descendants that are actually rendered (skips display:none, e.g.
// the desktop-only collapse button, and visibility:hidden subtrees).
// Shared with the mobile conversation drawer in chat-page.tsx.
export function getTabbableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((el) => {
    // The selector still matches controls with tabindex="-1" (e.g. a button),
    // but a negative tabIndex removes them from the sequential tab order.
    if (el.tabIndex < 0) return false;
    for (let node: HTMLElement | null = el; node && node !== root; ) {
      if (getComputedStyle(node).display === 'none') return false;
      node = node.parentElement;
    }
    return getComputedStyle(el).visibility !== 'hidden';
  });
}

const MENU_TRIGGER_SELECTOR = '[data-ui="open-menu-trigger"]';
const MENU_TRIGGER_WAIT_MS = 2000;

// Last user input modality. Browsers keep matching :focus-visible on
// script-focused elements after any keyboard use, so a dropdown that Radix
// closes by restoring focus to its trigger needs this to tell a pointer close
// apart from real keyboard focus.
const inputModality: { current: 'pointer' | 'keyboard' } = {
  current: 'pointer',
};
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    () => {
      inputModality.current = 'pointer';
    },
    true,
  );
  window.addEventListener(
    'keydown',
    () => {
      inputModality.current = 'keyboard';
    },
    true,
  );
}

// Focus the opener, or the destination page's "Open menu" trigger when
// navigation replaced it. The route may unmount the page that just received
// focus, so keep restoring for a short window while focus is on <body>.
function restoreFocusToMenuTrigger(opener: HTMLElement | null) {
  const findTrigger = () =>
    opener?.isConnected
      ? opener
      : document.querySelector<HTMLElement>(MENU_TRIGGER_SELECTOR);
  findTrigger()?.focus();
  const refocusIfLost = () => {
    if (!document.activeElement || document.activeElement === document.body) {
      findTrigger()?.focus();
    }
  };
  const observer = new MutationObserver(refocusIfLost);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('keydown', stop, true);
  };
  const timer = setTimeout(stop, MENU_TRIGGER_WAIT_MS);
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('keydown', stop, true);
}

export function Sidebar() {
  const { t } = useTranslation('layout');
  const queryClient = useQueryClient();
  const { data: config } = useAppConfig();
  const projectsQuery = useProjects();
  const projectsData = projectsQuery.data;
  const projectsLoad = useQueryLoadState([projectsQuery], {
    isEmpty: () => !projectsQuery.data?.length,
  });
  const { data: statusSummary } = useProjectsStatusSummary();
  const nowGroups = useNowGroups();
  const nowBadgeCount = countNowBadge(nowGroups);
  const nowExpandedDesktop = useStore((s) => s.sidebarNowExpanded);
  const setNowExpandedDesktop = useStore((s) => s.setSidebarNowExpanded);
  const nowExpandedMobile = useStore((s) => s.sidebarNowExpandedMobile);
  const setNowExpandedMobile = useStore((s) => s.setSidebarNowExpandedMobile);
  const projectsExpanded = useStore((s) => s.sidebarProjectsExpanded);
  const setProjectsExpanded = useStore((s) => s.setSidebarProjectsExpanded);
  const sandboxesExpanded = useStore((s) => s.sidebarSandboxesExpanded);
  const setSandboxesExpanded = useStore((s) => s.setSidebarSandboxesExpanded);
  const { data: runningSandboxes, isSuccess: sandboxPsLoaded } = useSandboxPs();
  const selectedSandbox = useSelectedSandbox();
  const updateOrderMutation = useUpdateProjectsOrder();
  const authUser = useAuth((s) => s.user);
  const { projectId } = useParams({ strict: false }) as {
    projectId?: string;
  };
  // The branding shows the open project, like the mobile header does.
  const selectedProject = projectsData?.find((p) => p.id === projectId);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const desktopSidebarCollapsed = useStore((s) => s.desktopSidebarCollapsed);
  const setDesktopSidebarCollapsed = useStore(
    (s) => s.setDesktopSidebarCollapsed,
  );
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const username = useAuth((s) => s.user?.username);
  const accountNameRef = useRef<HTMLSpanElement>(null);
  const deletionRequestCount = useDeletionRequestCount();
  const adminOverlay = useStore((s) => s.adminOverlay);
  const openAdminOverlay = useStore((s) => s.openAdminOverlay);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const startServerWebBuild = async () => {
    const confirmed = await confirmAction(
      t('sidebar.account.buildConfirmMessage'),
      {
        title: t('sidebar.account.buildConfirmTitle'),
        confirmLabel: t('sidebar.account.buildConfirmLabel'),
        cancelLabel: t('common:cancel'),
        closeLabel: t('common:close'),
      },
    );
    if (!confirmed) return;
    try {
      await rebuildBoard();
      queryClient.setQueryData(queryKeys.serverWebBuild, {
        status: 'building',
      });
      toast.success(t('sidebar.account.buildStarted'));
    } catch (error) {
      toast.error(
        t('sidebar.account.buildStartFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  useEffect(() => {
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, [pathname, setSidebarOpen]);

  const isMobileViewport = useSyncExternalStore(
    subscribeViewportWidth,
    getIsMobileViewport,
  );
  const isMobileDrawerOpen = sidebarOpen && isMobileViewport;
  const sidebarResize = useGlobalSidebarResize();
  // The drawer keeps its own preference, collapsed by default, so the project
  // list gets the height; the section header still shows the item count.
  const nowExpanded = isMobileViewport ? nowExpandedMobile : nowExpandedDesktop;
  // Collapsed desktop Now with nothing urgent: unread replies and finished
  // items would otherwise be invisible. Mobile already shows the total.
  const quietNowCount =
    !isMobileViewport && !nowExpanded && nowBadgeCount === 0
      ? countNowItems(nowGroups)
      : 0;
  const setNowExpanded = isMobileViewport
    ? setNowExpandedMobile
    : setNowExpandedDesktop;

  const wasCollapsedRef = useRef(desktopSidebarCollapsed);
  // Set when Ctrl/Cmd+K expands the collapsed desktop sidebar: the project
  // search takes the focus handoff, so the effect below must not steal it back
  // to the collapse button.
  const focusSearchOnExpandRef = useRef(false);
  useEffect(() => {
    const wasCollapsed = wasCollapsedRef.current;
    wasCollapsedRef.current = desktopSidebarCollapsed;
    if (!wasCollapsed || desktopSidebarCollapsed) return;
    if (focusSearchOnExpandRef.current) {
      focusSearchOnExpandRef.current = false;
      return;
    }
    // The header's expand button unmounts on expand, which would drop focus to
    // <body>. The sidebar is still `visibility: hidden` for the first frames
    // of its transition, so retry until the collapse button accepts focus.
    let frame = 0;
    let attempts = 0;
    const focusCollapse = () => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      document
        .querySelector<HTMLElement>('[data-ui="global-sidebar-collapse"]')
        ?.focus();
      if (document.activeElement === document.body && attempts++ < 20) {
        frame = requestAnimationFrame(focusCollapse);
      }
    };
    frame = requestAnimationFrame(focusCollapse);
    return () => cancelAnimationFrame(frame);
  }, [desktopSidebarCollapsed]);

  // Global sidebar shortcuts. The sidebar stays mounted while collapsed, so
  // this listener always sees both Ctrl/Cmd+B (toggle the desktop sidebar) and
  // Ctrl/Cmd+K (reveal the sidebar and focus the project search).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key !== 'b' && key !== 'k') return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      // Never hijack an embedded terminal, an open modal dialog (the mobile
      // drawer itself excepted) or an open admin overlay.
      if (useStore.getState().adminOverlay !== null) return;
      if (target.closest('.xterm')) return;
      const dialog = target.closest('[role="dialog"][aria-modal="true"]');
      if (dialog && dialog.id !== 'global-sidebar') return;
      if (key === 'b') {
        // Desktop only; editable controls keep Ctrl/Cmd+B for themselves.
        if (window.innerWidth < MOBILE_MAX_WIDTH) return;
        if (target.closest(EDITABLE_TARGET_SELECTOR)) return;
        event.preventDefault();
        const wasCollapsed = useStore.getState().desktopSidebarCollapsed;
        useStore.getState().toggleDesktopSidebarCollapsed();
        if (!wasCollapsed) {
          // Same handoff as the collapse button's click: once the header's
          // expand button mounts, it takes focus. Expanding keeps the effect
          // above handing focus to the collapse button.
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>('[data-ui="global-sidebar-expand"]')
              ?.focus();
          });
        }
        return;
      }
      event.preventDefault();
      const store = useStore.getState();
      if (window.innerWidth >= MOBILE_MAX_WIDTH) {
        if (store.desktopSidebarCollapsed) {
          focusSearchOnExpandRef.current = true;
          store.setDesktopSidebarCollapsed(false);
        }
      } else if (!store.sidebarOpen) {
        store.setSidebarOpen(true);
      }
      store.setSidebarProjectsExpanded(true);
      // The search input mounts once Projects expands, and the desktop sidebar
      // is still `visibility: hidden` for the first frames of its expand
      // transition, so retry until it accepts focus.
      let attempts = 0;
      const focusSearch = () => {
        const input = document.querySelector<HTMLInputElement>(
          PROJECT_SEARCH_INPUT_SELECTOR,
        );
        if (input) {
          input.focus();
          input.select();
          if (document.activeElement === input) return;
        }
        if (attempts++ < 20) requestAnimationFrame(focusSearch);
      };
      requestAnimationFrame(focusSearch);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Below md the drawer is modal-like: move focus in on open, keep Tab inside
  // it, close on Escape, and hand focus back to the "Open menu" trigger on close.
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!sidebarOpen) setReorderMode(false);
  }, [sidebarOpen]);
  useEffect(() => {
    if (!isMobileDrawerOpen) return;
    const active = document.activeElement;
    drawerTriggerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setSidebarOpen(false);
        return;
      }
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const drawer = document.getElementById('global-sidebar');
      if (!drawer) return;
      const focused = document.activeElement;
      // Leave focus inside portaled menus/dialogs opened from the drawer alone.
      if (focused && focused !== document.body && !drawer.contains(focused)) {
        return;
      }
      const tabbable = getTabbableWithin(drawer);
      if (tabbable.length === 0) return;
      const first = tabbable[0];
      const last = tabbable[tabbable.length - 1];
      const target = event.shiftKey
        ? !focused || focused === document.body || focused === first
          ? last
          : null
        : !focused || focused === document.body || focused === last
          ? first
          : null;
      if (target) {
        event.preventDefault();
        target.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const opener = drawerTriggerRef.current;
      drawerTriggerRef.current = null;
      const focused = document.activeElement;
      if (
        focused &&
        focused !== document.body &&
        !document.getElementById('global-sidebar')?.contains(focused)
      ) {
        return;
      }
      restoreFocusToMenuTrigger(opener);
    };
  }, [isMobileDrawerOpen, setSidebarOpen]);
  const [items, setItems] = useState<Project[]>([]);
  const [search, setSearch] = useState('');
  // Touch reorder: handles are only shown (and the row links only inert) while on.
  const [reorderMode, setReorderMode] = useState(false);
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(COLLAPSED_PARENTS_KEY);
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });

  const toggleParent = (parentId: string, collapse?: boolean) => {
    setCollapsedParents((prev) => {
      const shouldCollapse = collapse ?? !prev.has(parentId);
      if (shouldCollapse === prev.has(parentId)) return prev;
      const next = new Set(prev);
      if (shouldCollapse) next.add(parentId);
      else next.delete(parentId);
      try {
        localStorage.setItem(COLLAPSED_PARENTS_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  };

  // Opening a child (from Now, a link or a URL) expands its collapsed parent.
  // Once per project, so collapsing the parent again by hand stays collapsed.
  const expandedForProjectRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Leaving the project routes ends the stay, so coming back expands again.
    if (!projectId) {
      expandedForProjectRef.current = undefined;
      return;
    }
    if (expandedForProjectRef.current === projectId) return;
    // Cached lists can predate the project; wait until it is in the list.
    const project = projectsData?.find((p) => p.id === projectId);
    if (!project) return;
    expandedForProjectRef.current = projectId;
    if (project.parentId) toggleParent(project.parentId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectsData]);

  useEffect(() => {
    if (projectsData) {
      setItems(projectsData);
    }
  }, [projectsData]);

  // Flag nothing until ps has loaded successfully (not loading, not errored).
  const sandboxDownIds = useMemo(
    () =>
      sandboxDownProjectIds(
        projectsData,
        sandboxPsLoaded ? runningSandboxes : undefined,
      ),
    [projectsData, runningSandboxes, sandboxPsLoaded],
  );

  // Build tree: separate root projects (no parentId or parentId not found) from children
  const isSearching = search.length > 0;
  const reorderActive = reorderMode && !isSearching;
  const [rovingId, setRovingId] = useState<string | null>(null);
  const draggingRef = useRef(false);
  const searchLower = search.toLowerCase();

  // Build parent → children map for tree view
  const parentIds = new Set(
    items.filter((p) => p.settings?.isParent).map((p) => p.id),
  );
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const nameMatches = (item: Project) =>
    item.name.toLowerCase().includes(searchLower);
  // When searching, flatten everything; a matching parent brings its children.
  const filteredItems = isSearching
    ? items.filter((item) => {
        if (nameMatches(item)) return true;
        const parent =
          item.parentId && parentIds.has(item.parentId)
            ? itemsById.get(item.parentId)
            : undefined;
        return !!parent && nameMatches(parent);
      })
    : items;
  // Search rows show the parent's name, so same-named children stay apart.
  const parentNameOf = (item: Project) =>
    item.parentId && parentIds.has(item.parentId)
      ? itemsById.get(item.parentId)?.name
      : undefined;
  const childrenByParent = new Map<string, Project[]>();
  const rootItems: Project[] = [];

  if (!isSearching) {
    for (const item of items) {
      if (item.parentId && parentIds.has(item.parentId)) {
        const arr = childrenByParent.get(item.parentId) ?? [];
        arr.push(item);
        childrenByParent.set(item.parentId, arr);
      } else {
        rootItems.push(item);
      }
    }
  }

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    // Long press, so a drag never competes with scrolling the list.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const activeItem = items.find((i) => i.id === active.id);
    const overItem = items.find((i) => i.id === over.id);
    if (!activeItem || !overItem) return;

    // Resolve effective parent (null = root)
    const activeParent =
      activeItem.parentId && parentIds.has(activeItem.parentId)
        ? activeItem.parentId
        : null;
    const overParent =
      overItem.parentId && parentIds.has(overItem.parentId)
        ? overItem.parentId
        : null;

    // Block cross-group drops (root ↔ child or different parent groups)
    if (activeParent !== overParent) return;

    // The server would skip a project the user cannot edit, so say so instead
    // of letting it silently snap back after the refetch.
    if (!canUseProjectShell(activeItem, authUser)) {
      toast.info(t('sidebar.projects.notReordered'));
      return;
    }

    const oldIndex = items.findIndex((i) => i.id === active.id);
    const newIndex = items.findIndex((i) => i.id === over.id);
    const previousItems = items;
    const newItems = arrayMove(items, oldIndex, newIndex);

    // The server skips projects the user cannot edit; leave them out so its
    // `skipped` count only reports a project the user actually moved.
    const orders: Record<string, number> = {};
    newItems.forEach((item, index) => {
      if (canUseProjectShell(item, authUser)) orders[item.folder] = index;
    });
    // Nothing can be saved, so do not show an order that was never persisted.
    if (Object.keys(orders).length === 0) return;
    setItems(newItems);
    updateOrderMutation.mutate(orders, {
      onError: () => setItems(previousItems),
    });
  }

  const clearSearch = () => setSearch('');
  const navigate = useNavigate();
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isSearching || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      // Handled here, so the mobile drawer's Escape handler leaves it open.
      event.preventDefault();
      clearSearch();
    } else if (event.key === 'Enter') {
      const first = filteredItems[0];
      if (!first) return;
      event.preventDefault();
      const target = resolveProjectTarget(
        first,
        config,
        useStore.getState().activeObjectiveByProject[first.id] ?? null,
      );
      void navigate(target);
      clearSearch();
      if (isMobileViewport) setSidebarOpen(false);
    }
  };

  // Bring the open project's row into view once per project, after its parent
  // has been expanded.
  const scrolledForProjectRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!projectId) {
      scrolledForProjectRef.current = undefined;
      return;
    }
    if (!projectsExpanded || isSearching) return;
    if (scrolledForProjectRef.current === projectId) return;
    const row = document.querySelector<HTMLElement>(
      `#sidebar-projects-list [data-roving-row="${window.CSS.escape(projectId)}"]`,
    );
    if (!row) return;
    scrolledForProjectRef.current = projectId;
    row.scrollIntoView?.({ block: 'nearest' });
  }, [projectId, projectsExpanded, isSearching, items, collapsedParents]);

  const activeParentId = items.find((item) => item.id === projectId)?.parentId;
  const displayItems = isSearching ? filteredItems : rootItems;
  const currentlyActiveIds = useMemo(
    () =>
      items
        .filter((item) =>
          isProjectActive(
            resolveEnabledModes(item, config),
            statusSummary?.projects[item.id],
          ),
        )
        .map((item) => item.id),
    [items, config, statusSummary],
  );
  const { recentlyActiveIds, hideProject } =
    useRecentlyActiveProjectIds(currentlyActiveIds);
  // Collapsed list: tree order (each parent followed by its children), with a
  // child nested under its parent only when both are in the list.
  const activeEntries = useMemo(() => {
    if (projectsExpanded) return [];
    const kids = new Map<string, Project[]>();
    const roots: Project[] = [];
    for (const item of items) {
      if (item.parentId && parentIds.has(item.parentId)) {
        const arr = kids.get(item.parentId) ?? [];
        arr.push(item);
        kids.set(item.parentId, arr);
      } else {
        roots.push(item);
      }
    }
    const entries: {
      project: Project;
      isChild: boolean;
      isLastChild: boolean;
    }[] = [];
    for (const root of roots) {
      const rootActive = recentlyActiveIds.has(root.id);
      if (rootActive) {
        entries.push({ project: root, isChild: false, isLastChild: false });
      }
      const activeKids = (kids.get(root.id) ?? []).filter((c) =>
        recentlyActiveIds.has(c.id),
      );
      activeKids.forEach((child, i) =>
        entries.push({
          project: child,
          isChild: rootActive,
          isLastChild: i === activeKids.length - 1,
        }),
      );
    }
    return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectsExpanded, items, recentlyActiveIds]);

  // Hiding removes the focused row, so focus moves to the next row (else the
  // previous one, else the Projects toggle) once the list has re-rendered.
  const hideFocusRef = useRef<string | null>(null);
  const hideFromList = (id: string) => {
    const index = activeEntries.findIndex((entry) => entry.project.id === id);
    hideFocusRef.current =
      (activeEntries[index + 1] ?? activeEntries[index - 1])?.project.id ?? '';
    hideProject(id);
  };
  useEffect(() => {
    const next = hideFocusRef.current;
    if (next === null) return;
    hideFocusRef.current = null;
    const target = next
      ? document.querySelector<HTMLElement>(
          `[data-ui="sidebar-active-projects"] [data-roving-row="${window.CSS.escape(next)}"] [data-roving-primary]`,
        )
      : document.querySelector<HTMLElement>(
          '[data-ui="sidebar-projects-toggle"]',
        );
    target?.focus();
  }, [activeEntries]);

  // The projects list is a single Tab stop: the row that last had focus, else
  // the open project, else the first row.
  const listRowIds = projectsExpanded
    ? displayItems.flatMap((item) => [
        item.id,
        ...(!isSearching &&
        item.settings?.isParent &&
        !collapsedParents.has(item.id)
          ? (childrenByParent.get(item.id) ?? []).map((child) => child.id)
          : []),
      ])
    : activeEntries.map(({ project }) => project.id);
  const rovingStopId =
    rovingId && listRowIds.includes(rovingId)
      ? rovingId
      : projectId && listRowIds.includes(projectId)
        ? projectId
        : listRowIds[0];
  const listNavProps = {
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) =>
      rovingKeyDown(event, draggingRef.current),
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      const id = rovingRowOf(event.target);
      if (id) setRovingId(id);
    },
  };

  const sidebar = (
    <aside
      id="global-sidebar"
      data-ui="global-sidebar"
      ref={sidebarResize.sidebarRef}
      {...(isMobileDrawerOpen && {
        role: 'dialog',
        'aria-modal': true,
        'aria-label': t('sidebar.drawerLabel'),
      })}
      className={cn(
        'flex-shrink-0 border-r border-border md:border-r-0 md:pr-1 bg-sidebar flex flex-col overflow-hidden transition-all duration-300 z-50',
        'fixed inset-y-0 left-0 w-[min(90vw,360px)] md:w-80 md:max-w-none md:relative md:translate-x-0',
        // Below md, visibility flips at once on open (so focus can move in) and
        // after the slide-out on close.
        sidebarOpen
          ? 'translate-x-0 max-md:[transition:transform_300ms,translate_300ms,visibility_0s]!'
          : '-translate-x-full max-md:invisible max-md:[transition:transform_300ms,translate_300ms,visibility_0s_linear_300ms]! md:translate-x-0',
        desktopSidebarCollapsed &&
          'md:!w-0 md:!border-r-0 md:!p-0 md:!invisible md:!pointer-events-none',
      )}
      style={
        !isMobileViewport && !desktopSidebarCollapsed
          ? {
              width: sidebarResize.width ?? undefined,
              transition: sidebarResize.isResizing ? 'none' : undefined,
            }
          : undefined
      }
    >
      {/* Branding */}
      <div
        data-ui="global-sidebar-branding"
        className="px-2 py-3 border-b border-sidebar-border flex items-center gap-1"
      >
        <h1 className="min-w-0 flex-1 text-base font-bold text-foreground flex items-center gap-1">
          <img
            src={carapaBotIcon}
            alt="CarapaBoard"
            className="size-6 shrink-0 rounded"
          />
          {projectId ? (
            <ProjectTitleMenu
              project={selectedProject}
              fallbackName={projectId}
              statuses={statusSummary?.projects[projectId]}
            />
          ) : (
            <span data-ui="global-sidebar-title" className="truncate">
              CarapaBoard
            </span>
          )}
        </h1>
        <Button
          ref={closeButtonRef}
          variant="ghost"
          size="icon-xs"
          // transition-none: a transitioning child would keep inherited
          // visibility hidden for a frame and refuse the open-time focus.
          className="md:hidden transition-none max-md:size-11"
          aria-label={t('sidebar.closeMenu')}
          onClick={() => setSidebarOpen(false)}
        >
          <X className="size-4" />
        </Button>
        <Tooltip
          content={t('sidebar.hideSidebarHint', {
            shortcut: shortcutHint('B'),
          })}
          side="right"
          redundant={false}
        >
          <Button
            variant="ghost"
            size="icon-xs"
            className="hidden md:inline-flex"
            aria-label={t('sidebar.hideSidebar')}
            aria-keyshortcuts="Control+B Meta+B"
            aria-expanded={!desktopSidebarCollapsed}
            aria-controls="global-sidebar"
            data-ui="global-sidebar-collapse"
            onClick={() => {
              setDesktopSidebarCollapsed(true);
              requestAnimationFrame(() => {
                document
                  .querySelector<HTMLElement>(
                    '[data-ui="global-sidebar-expand"]',
                  )
                  ?.focus();
              });
            }}
          >
            <PanelLeftClose className="size-4" />
          </Button>
        </Tooltip>
      </div>

      <div data-ui="sidebar-sections" className="flex min-h-0 flex-1 flex-col">
        {/* Now — what is running or needs the user, across projects */}
        <section
          data-ui="sidebar-now-section"
          data-expanded={nowExpanded}
          className={cn(
            'flex min-h-0 flex-col',
            // With Projects collapsed, Now takes the remaining sidebar height.
            nowExpanded && !projectsExpanded
              ? 'flex-1'
              : 'max-h-[45%] shrink-0',
          )}
        >
          <SidebarSectionToggle
            ui="sidebar-now-toggle"
            controls="sidebar-now-list"
            label={t('sidebar.sections.now')}
            count={isMobileViewport ? countNowItems(nowGroups) : nowBadgeCount}
            expanded={nowExpanded}
            onToggle={() => setNowExpanded(!nowExpanded)}
            status={
              quietNowCount > 0 ? (
                <SidebarQuietCue
                  ui="sidebar-now-quiet-count"
                  dot
                  count={quietNowCount}
                  label={t('sidebar.now.quietCount', { count: quietNowCount })}
                />
              ) : undefined
            }
          />
          {nowExpanded && (
            <ScrollArea
              id="sidebar-now-list"
              className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
            >
              <div className="px-2 pr-3">
                <NowPanel groups={nowGroups} />
              </div>
            </ScrollArea>
          )}
        </section>

        {/* Projects */}
        <section
          data-ui="sidebar-projects-section"
          data-expanded={projectsExpanded}
          className={cn(
            'flex min-h-0 flex-col border-t border-sidebar-border/40',
            projectsExpanded
              ? 'flex-1'
              : cn('shrink-0', activeEntries.length > 0 && 'max-h-[30%]'),
          )}
        >
          <SidebarSectionToggle
            ui="sidebar-projects-toggle"
            controls="sidebar-projects-list"
            label={t('sidebar.sections.projects')}
            expanded={projectsExpanded}
            onToggle={() => setProjectsExpanded(!projectsExpanded)}
            status={
              activeEntries.length > 0 ? (
                <SidebarQuietCue
                  ui="sidebar-projects-active-cue"
                  label={t('sidebar.projects.activeCue', {
                    count: activeEntries.length,
                  })}
                  tooltip={t('sidebar.projects.activeCueTooltip')}
                />
              ) : undefined
            }
          />
          {projectsExpanded && (
            <>
              <FieldRow
                compact
                touch
                data-ui="project-sidebar-controls"
                className="gap-1 px-2 pb-1.5"
              >
                <SearchInput
                  compact
                  data-ui="sidebar-project-search"
                  aria-label={t('sidebar.projects.searchLabel')}
                  aria-keyshortcuts="Control+K Meta+K"
                  placeholder={t('sidebar.projects.searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                  onClear={clearSearch}
                  clearLabel={t('sidebar.projects.clearSearch')}
                  wrapperClassName="flex-1"
                  className="max-md:h-11"
                />
                <Button
                  variant={reorderActive ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  className="hidden shrink-0 max-md:inline-flex max-md:size-11 [@media(hover:none)]:inline-flex"
                  data-ui="project-reorder-toggle"
                  aria-label={
                    reorderActive
                      ? t('sidebar.projects.doneReordering')
                      : t('sidebar.projects.reorder')
                  }
                  aria-pressed={reorderActive}
                  disabled={isSearching}
                  onClick={() => setReorderMode((on) => !on)}
                >
                  <ArrowUpDown className="size-3.5" />
                </Button>
                {config?.enableWhatsApp && (
                  <Tooltip
                    content={t('sidebar.projects.connectWhatsApp')}
                    side="bottom"
                  >
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 max-md:size-11"
                      aria-label={t('sidebar.projects.connectWhatsApp')}
                      onClick={() =>
                        useStore.getState().setAddWhatsAppGroupDialogOpen(true)
                      }
                    >
                      <MessageCircle className="size-3.5" />
                    </Button>
                  </Tooltip>
                )}
                <Tooltip content={t('sidebar.projects.new')} side="bottom">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0 max-md:size-11"
                    aria-label={t('sidebar.projects.new')}
                    onClick={() =>
                      useStore.getState().setAddProjectDialogOpen(true)
                    }
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </Tooltip>
              </FieldRow>
              <ScrollArea
                id="sidebar-projects-list"
                className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
              >
                <nav
                  aria-label={t('sidebar.sections.projects')}
                  className="pr-2 pb-2"
                  data-roving-root
                  {...listNavProps}
                >
                  {projectsLoad.phase !== 'error' &&
                    projectsLoad.staleError && (
                      <QueryErrorState
                        compact
                        title={t('sidebar.projects.refreshError')}
                        error={projectsLoad.staleError}
                        onRetry={projectsLoad.retry}
                        isRetrying={projectsLoad.isRetrying}
                      />
                    )}
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    accessibility={{
                      screenReaderInstructions: {
                        draggable: t('sidebar.projects.dnd.instructions'),
                      },
                      announcements: {
                        onDragStart({ active }) {
                          return t('sidebar.projects.dnd.dragStart', {
                            id: String(active.id),
                          });
                        },
                        onDragOver({ active, over }) {
                          return over
                            ? t('sidebar.projects.dnd.dragOver', {
                                id: String(active.id),
                                overId: String(over.id),
                              })
                            : t('sidebar.projects.dnd.dragOverNone', {
                                id: String(active.id),
                              });
                        },
                        onDragEnd({ active, over }) {
                          return over
                            ? t('sidebar.projects.dnd.dragEnd', {
                                id: String(active.id),
                                overId: String(over.id),
                              })
                            : t('sidebar.projects.dnd.dragEndNone', {
                                id: String(active.id),
                              });
                        },
                        onDragCancel({ active }) {
                          return t('sidebar.projects.dnd.dragCancel', {
                            id: String(active.id),
                          });
                        },
                      },
                    }}
                    onDragStart={() => {
                      draggingRef.current = true;
                    }}
                    onDragCancel={() => {
                      draggingRef.current = false;
                    }}
                    onDragEnd={(event) => {
                      draggingRef.current = false;
                      handleDragEnd(event);
                    }}
                  >
                    <SortableContext
                      items={displayItems.map((item) => item.id)}
                      strategy={verticalListSortingStrategy}
                      disabled={isSearching}
                    >
                      <div role="list" className="space-y-0.5">
                        {displayItems.map((project) => (
                          // The listitem holds the row and its children's list, so a
                          // nested list sits inside an item rather than beside it.
                          <div key={project.id} role="listitem">
                            <SortableProjectItem
                              project={project}
                              listItem={false}
                              activeProjectId={projectId}
                              searchActive={isSearching}
                              modeStatuses={statusSummary?.projects[project.id]}
                              childActivity={
                                !isSearching &&
                                project.settings?.isParent &&
                                collapsedParents.has(project.id)
                                  ? collapsedChildActivity(
                                      childrenByParent.get(project.id),
                                      config,
                                      statusSummary?.projects,
                                    )
                                  : undefined
                              }
                              parentName={
                                isSearching ? parentNameOf(project) : undefined
                              }
                              onNavigate={isSearching ? clearSearch : undefined}
                              sandboxDown={sandboxDownIds.has(project.id)}
                              isCollapsed={collapsedParents.has(project.id)}
                              containsActive={project.id === activeParentId}
                              reorderMode={reorderActive}
                              rovingTabStop={project.id === rovingStopId}
                              onToggleCollapse={
                                project.settings?.isParent
                                  ? () => toggleParent(project.id)
                                  : undefined
                              }
                            />
                            {/* Render children of parent projects in their own sortable context */}
                            {!isSearching &&
                              project.settings?.isParent &&
                              !collapsedParents.has(project.id) && (
                                <SortableContext
                                  items={(
                                    childrenByParent.get(project.id) ?? []
                                  ).map((c) => c.id)}
                                  strategy={verticalListSortingStrategy}
                                >
                                  <div
                                    role="list"
                                    data-ui="project-children"
                                    data-parent-project-id={project.id}
                                    className="ml-2"
                                  >
                                    {(
                                      childrenByParent.get(project.id) ?? []
                                    ).map((child, childIndex, children) => (
                                      <SortableProjectItem
                                        key={child.id}
                                        project={child}
                                        activeProjectId={projectId}
                                        searchActive={false}
                                        modeStatuses={
                                          statusSummary?.projects[child.id]
                                        }
                                        sandboxDown={sandboxDownIds.has(
                                          child.id,
                                        )}
                                        isChild
                                        reorderMode={reorderActive}
                                        rovingTabStop={
                                          child.id === rovingStopId
                                        }
                                        isLastChild={
                                          childIndex === children.length - 1
                                        }
                                      />
                                    ))}
                                  </div>
                                </SortableContext>
                              )}
                          </div>
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>

                  {projectsLoad.phase === 'loading' ? (
                    <ProjectsLoading />
                  ) : projectsLoad.phase === 'error' ? (
                    <QueryErrorState
                      compact
                      title={t('sidebar.projects.loadError')}
                      error={projectsLoad.error}
                      onRetry={projectsLoad.retry}
                      isRetrying={projectsLoad.isRetrying}
                    />
                  ) : projectsLoad.phase === 'empty' ? (
                    <div
                      data-ui="sidebar-projects-empty"
                      className="space-y-2 px-3 py-2 text-xs md:text-sm text-muted-foreground"
                    >
                      <p>{t('sidebar.projects.empty')}</p>
                      <Button
                        variant="outline"
                        size="xs"
                        className="max-md:h-11"
                        onClick={() =>
                          useStore.getState().setAddProjectDialogOpen(true)
                        }
                      >
                        <Plus aria-hidden /> {t('sidebar.projects.new')}
                      </Button>
                    </div>
                  ) : isSearching && !filteredItems.length ? (
                    <p className="px-3 py-2 text-xs md:text-sm text-muted-foreground italic text-center">
                      {t('sidebar.projects.noMatch', { query: search })}
                    </p>
                  ) : null}
                </nav>
              </ScrollArea>
            </>
          )}
          {!projectsExpanded && activeEntries.length > 0 && (
            <ScrollArea
              id="sidebar-projects-list"
              data-ui="sidebar-active-projects"
              className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
            >
              <nav
                aria-label={t('sidebar.projects.activeNav')}
                className="pr-2 pb-2"
                data-roving-root
                {...listNavProps}
              >
                <div role="list" className="space-y-0.5">
                  {activeEntries.map(({ project, isChild, isLastChild }) => (
                    <div
                      key={project.id}
                      role="none"
                      data-ui={isChild ? 'project-children' : undefined}
                      className={isChild ? 'ml-2' : undefined}
                    >
                      <ActiveProjectItem
                        project={project}
                        activeProjectId={projectId}
                        containsActive={project.id === activeParentId}
                        rovingTabStop={project.id === rovingStopId}
                        modeStatuses={statusSummary?.projects[project.id]}
                        sandboxDown={sandboxDownIds.has(project.id)}
                        isChild={isChild}
                        isLastChild={isLastChild}
                        onHideFromList={hideFromList}
                      />
                    </div>
                  ))}
                </div>
              </nav>
            </ScrollArea>
          )}
        </section>

        {/* Sandboxes — the selected project's sandbox and the other running ones */}
        <section
          data-ui="sidebar-sandboxes-section"
          data-expanded={sandboxesExpanded}
          className="flex min-h-0 max-h-[40%] shrink-0 flex-col border-t border-sidebar-border/40"
        >
          <SidebarSectionToggle
            ui="sidebar-sandboxes-toggle"
            controls="sidebar-sandboxes-panel"
            label={t('sidebar.sections.sandboxes')}
            count={runningSandboxes?.length}
            expanded={sandboxesExpanded}
            onToggle={() => setSandboxesExpanded(!sandboxesExpanded)}
            status={
              sandboxesExpanded ? undefined : (
                <SandboxHeaderStatus sandbox={selectedSandbox} />
              )
            }
            action={<SandboxQuickAction sandbox={selectedSandbox} />}
          />
          {sandboxesExpanded && (
            <ScrollArea
              id="sidebar-sandboxes-panel"
              className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
            >
              <SandboxPanel />
            </ScrollArea>
          )}
        </section>
      </div>

      {/* Avatar dropdown: Knowledge Hub first, then the admin overlays,
          Account and Log Out, so the projects tree keeps its rows. */}
      <div className="px-2 pt-2 pb-1 border-t border-sidebar-border/40">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Tooltip
              content={username ?? t('sidebar.account.label')}
              whenClipped={accountNameRef}
              side="right"
            >
              <button
                type="button"
                aria-label={t('sidebar.account.menuLabel')}
                className="flex items-center gap-2 w-full px-2 py-1.5 max-md:min-h-11 rounded-md text-sm text-sidebar-foreground hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring transition-colors"
              >
                <span className="size-7 rounded-full bg-primary/15 text-primary text-xs md:text-sm font-semibold flex items-center justify-center shrink-0">
                  {(username?.[0] ?? '?').toUpperCase()}
                </span>
                <span
                  ref={accountNameRef}
                  className="flex-1 text-left truncate text-xs md:text-sm"
                >
                  {username ?? t('sidebar.account.label')}
                </span>
                <ChevronUp className="size-3.5 text-muted-foreground shrink-0" />
              </button>
            </Tooltip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-56">
            <DropdownMenuLabel className="font-normal">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground truncate">
                  {username ?? t('sidebar.account.label')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {isAdmin
                    ? t('sidebar.account.roleAdmin')
                    : t('sidebar.account.roleUser')}
                </span>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup data-ui="account-menu-group-knowledge">
              <DropdownMenuItem
                asChild
                className={cn(
                  'gap-2 cursor-pointer',
                  pathname === '/knowledge' &&
                    'bg-accent text-accent-foreground',
                )}
              >
                <Link to="/knowledge" data-ui="sidebar-knowledge-link">
                  <Database className="size-3.5 text-primary" />
                  <span>{t('sidebar.account.knowledgeHub')}</span>
                </Link>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {isAdmin && (
              <>
                <DropdownMenuGroup data-ui="account-menu-group-ai">
                  <DropdownMenuLabel className={accountSectionLabelClass}>
                    {t('sidebar.account.sections.aiIntegrations')}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'runtime-defaults' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('runtime-defaults')}
                  >
                    <SlidersHorizontal className="size-3.5 text-primary" />
                    <span>{t('sidebar.account.defaultModels')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'provider-accounts' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('provider-accounts')}
                  >
                    <KeyRound className="size-3.5 text-primary" />
                    <span>{t('sidebar.account.providerAccounts')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'mcp-connections' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('mcp-connections')}
                  >
                    <Plug className="size-3.5 text-primary" />
                    <span>{t('sidebar.account.mcpConnections')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'ai-users' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('ai-users')}
                  >
                    <Bot className="size-3.5 text-cyan-700 dark:text-cyan-400" />
                    <span>{t('sidebar.account.aiUsers')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'memory-review' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('memory-review')}
                  >
                    <BrainCircuit className="size-3.5 text-violet-600 dark:text-violet-400" />
                    <span>{t('sidebar.account.memoryReview')}</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup data-ui="account-menu-group-admin">
                  <DropdownMenuLabel className={accountSectionLabelClass}>
                    {t('sidebar.account.sections.administration')}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'boxes' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('boxes')}
                  >
                    <Server className="size-3.5 text-primary" />
                    <span>{t('sidebar.account.carapaBoxHosts')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'costs' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('costs')}
                  >
                    <ChartNoAxesCombined className="size-3.5 text-primary" />
                    <span>{t('sidebar.account.apiCostReport')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'users' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('users')}
                  >
                    <Users className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span className="flex-1">
                      {t('sidebar.account.usersAndRoles')}
                    </span>
                    {deletionRequestCount > 0 && (
                      <span
                        data-ui="users-deletion-badge"
                        role="status"
                        aria-label={t('sidebar.account.deletion.badgeTitle', {
                          count: deletionRequestCount,
                        })}
                        className="min-w-4.5 rounded-full bg-destructive px-1.5 text-center text-[10px] font-bold leading-4.5 text-destructive-foreground"
                      >
                        {deletionRequestCount}
                      </span>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      'gap-2 cursor-pointer',
                      adminOverlay === 'devices' &&
                        'bg-accent text-accent-foreground',
                    )}
                    onSelect={() => openAdminOverlay('devices')}
                  >
                    <MonitorSmartphone className="size-3.5 text-amber-700 dark:text-amber-400" />
                    <span>{t('sidebar.account.devices')}</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                {config?.enableBoardSelfDeploy && (
                  <>
                    <DropdownMenuGroup data-ui="account-menu-group-system">
                      <DropdownMenuLabel className={accountSectionLabelClass}>
                        {t('sidebar.account.sections.system')}
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        className="gap-2 cursor-pointer"
                        onSelect={() => void startServerWebBuild()}
                        data-ui="admin-server-web-build-trigger"
                      >
                        <Hammer className="size-3.5 text-emerald-700 dark:text-emerald-400" />
                        <span>{t('sidebar.account.buildApp')}</span>
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
              </>
            )}
            <DropdownMenuGroup data-ui="account-menu-group-account">
              <DropdownMenuLabel className={accountSectionLabelClass}>
                {t('sidebar.account.label')}
              </DropdownMenuLabel>
              <DropdownMenuItem
                asChild
                className={cn(
                  'gap-2 cursor-pointer',
                  pathname.startsWith('/account') &&
                    'bg-accent text-accent-foreground',
                )}
              >
                <Link to="/account" search={{ tab: 'general' }}>
                  <UserCircle className="size-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>{t('sidebar.account.label')}</span>
                </Link>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                import('@/lib/auth').then(({ logout }) => logout());
              }}
              className="gap-2 cursor-pointer text-red-600 focus:text-red-600 dark:text-red-500 dark:focus:text-red-500"
            >
              <LogOut className="size-3.5" />
              <span>{t('sidebar.account.logOut')}</span>
            </DropdownMenuItem>
            {isAdmin && (
              <>
                <DropdownMenuSeparator />
                <BuildStatusMenuItem
                  serverBuildVersion={config?.buildVersion}
                  serverBuildTime={config?.buildTime}
                />
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* WhatsApp status */}
      {config?.enableWhatsApp && <WhatsAppPanel />}

      {/* Restart banner (shown after a successful build) */}
      {isAdmin && config?.enableBoardSelfDeploy && <RestartBanner />}

      <AddProjectDialog />
      {config?.enableWhatsApp && <AddWhatsAppGroupDialog />}
      {config?.enableWhatsApp && <LinkProjectToWhatsAppDialog />}
    </aside>
  );

  return (
    <>
      {sidebar}
      {/* The aside clips its overflow, so the 8px grab strip lives in a
          zero-width sibling at the aside's right edge. */}
      {!desktopSidebarCollapsed && (
        <div className="relative z-50 hidden w-0 shrink-0 md:block">
          <ResizeHandle
            data-ui="global-sidebar-resize"
            onPointerDown={sidebarResize.startResize}
            className="-left-[3px]"
          />
        </div>
      )}
    </>
  );
}

/** "Loading projects…", which turns into "Still loading…" after a few seconds. */
function ProjectsLoading() {
  const { t } = useTranslation('layout');
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p
      role="status"
      aria-busy="true"
      data-ui="sidebar-projects-loading"
      className="px-3 py-2 text-xs md:text-sm text-muted-foreground"
    >
      {slow
        ? t('sidebar.projects.stillLoading')
        : t('sidebar.projects.loading')}
    </p>
  );
}

function SidebarSectionToggle({
  ui,
  controls,
  label,
  count,
  expanded,
  onToggle,
  status,
  action,
}: {
  ui: string;
  controls: string;
  label: string;
  count?: number;
  expanded: boolean;
  onToggle: () => void;
  /** Non-interactive indicators shown inside the toggle, after the label. */
  status?: ReactNode;
  /** Interactive control beside the toggle (never nested inside it). */
  action?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-stretch border-b border-sidebar-border/60 bg-muted/40">
      <button
        type="button"
        data-ui={ui}
        aria-expanded={expanded}
        aria-controls={controls}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1.5 max-md:min-h-11 text-left transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {expanded ? (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground/80">
          {label}
        </span>
        {status}
        {count !== undefined && count > 0 && (
          <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-secondary px-1.5 text-[10px] font-medium leading-none text-secondary-foreground">
            {count}
          </span>
        )}
      </button>
      {action}
    </div>
  );
}

/** Muted, non-interactive header cue: a count (optionally with a dot) that explains a collapsed section. */
function SidebarQuietCue({
  ui,
  label,
  tooltip,
  count,
  dot,
}: {
  ui: string;
  /** Accessible text; also the visible text unless `count` is given. */
  label: string;
  tooltip?: string;
  count?: number;
  dot?: boolean;
}) {
  return (
    <Tooltip content={tooltip ?? label} side="top">
      <span
        data-ui={ui}
        className="inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 text-[10px] font-medium leading-none text-foreground/70"
      >
        {dot && (
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-500"
          />
        )}
        {count === undefined ? (
          label
        ) : (
          <>
            <span aria-hidden="true">{count}</span>
            <span className="sr-only">{label}</span>
          </>
        )}
      </span>
    </Tooltip>
  );
}

function formatBuildTime(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return new Intl.DateTimeFormat(uiLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function androidOtaStatusKey(status: AndroidOtaStatus): string {
  switch (status.kind) {
    case 'current':
      return 'sidebar.build.ota.current';
    case 'ready':
      return 'sidebar.build.ota.ready';
    case 'incompatible':
      return 'sidebar.build.ota.incompatible';
    case 'unavailable':
      return status.reason === 'no-key'
        ? 'sidebar.build.ota.unavailableNoKey'
        : 'sidebar.build.ota.unavailableNotPublished';
    case 'error':
      return 'sidebar.build.ota.error';
    case 'checking':
      return 'sidebar.build.ota.checking';
  }
}

function BuildStatusMenuItem({
  serverBuildVersion,
  serverBuildTime,
}: {
  serverBuildVersion?: string;
  serverBuildTime?: string;
}) {
  const { t } = useTranslation('layout');
  const androidStatus = useSyncExternalStore(
    subscribeAndroidOtaStatus,
    getAndroidOtaStatus,
    getAndroidOtaStatus,
  );
  const nativeAndroid = isAndroidNative();
  const webBuild = import.meta.env.VITE_BUILD_COMMIT || 'development';
  useEffect(() => {
    if (nativeAndroid) console.info(`[carapa-build] sidebar build ${webBuild}`);
  }, [nativeAndroid, webBuild]);

  if (!nativeAndroid) {
    const version = serverBuildVersion || webBuild;
    const shortVersion =
      version === 'development'
        ? t('sidebar.build.development')
        : version.slice(0, 12);
    const formattedTime = formatBuildTime(serverBuildTime);
    return (
      <Tooltip
        content={
          serverBuildTime
            ? t('sidebar.build.installedTooltipWithTime', {
                version,
                time: serverBuildTime,
              })
            : t('sidebar.build.installedTooltip', { version })
        }
        side="right"
      >
        <DropdownMenuLabel
          className="flex gap-2 px-2 py-1.5 text-xs font-normal"
          data-testid="build-commit"
          data-ui="admin-installed-build"
          data-build-version={version}
        >
          <Info className="size-3.5" />
          <span className="flex min-w-0 flex-col">
            <span className="font-mono">
              {t('sidebar.build.buildVersion', { version: shortVersion })}
            </span>
            {formattedTime && (
              <span
                className="text-[10px] font-normal text-muted-foreground"
                data-ui="admin-installed-build-time"
              >
                {formattedTime}
              </span>
            )}
          </span>
        </DropdownMenuLabel>
      </Tooltip>
    );
  }

  const label = t(androidOtaStatusKey(androidStatus));
  const shortWebBuild =
    webBuild === 'development'
      ? t('sidebar.build.development')
      : webBuild.slice(0, 12);

  return (
    <DropdownMenuItem
      className="gap-2 cursor-pointer text-xs"
      data-testid="build-commit"
      data-ui="android-ota-status"
      data-update-status={androidStatus.kind}
      data-update-reason={
        androidStatus.kind === 'unavailable' ? androidStatus.reason : undefined
      }
      onSelect={() => window.dispatchEvent(new Event(ANDROID_OTA_PROMPT_EVENT))}
    >
      <Smartphone className="size-3.5" />
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        <span
          className="text-[10px] font-normal text-muted-foreground"
          data-ui="android-ota-web-build"
        >
          {t('sidebar.build.webBuildVersion', { version: shortWebBuild })}
        </span>
      </span>
    </DropdownMenuItem>
  );
}

function loadLastActiveStamps(): Record<string, number> {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(PROJECT_LAST_ACTIVE_KEY) ?? '',
    );
    if (!parsed || typeof parsed !== 'object') return {};
    const stamps: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number') stamps[id] = ts;
    }
    return stamps;
  } catch {
    return {};
  }
}

/**
 * Projects that are active now or were last seen active within the last 4
 * hours. The last-seen time is kept per browser in localStorage and refreshed
 * every minute while a project stays active.
 */
function useRecentlyActiveProjectIds(currentlyActiveIds: readonly string[]): {
  recentlyActiveIds: Set<string>;
  /** Drop an idle project from the list until it is active again. */
  hideProject: (id: string) => void;
} {
  const stampsRef = useRef<Record<string, number> | null>(null);
  stampsRef.current ??= loadLastActiveStamps();
  const activeRef = useRef(currentlyActiveIds);
  activeRef.current = currentlyActiveIds;
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(() => {
    const t = Date.now();
    const next: Record<string, number> = {};
    for (const [id, ts] of Object.entries(stampsRef.current ?? {})) {
      if (t - ts < RECENT_ACTIVITY_WINDOW_MS) next[id] = ts;
    }
    for (const id of activeRef.current) next[id] = t;
    stampsRef.current = next;
    try {
      localStorage.setItem(PROJECT_LAST_ACTIVE_KEY, JSON.stringify(next));
    } catch {}
    setNow(t);
  }, []);

  const hideProject = useCallback((id: string) => {
    const { [id]: _hidden, ...rest } = stampsRef.current ?? {};
    stampsRef.current = rest;
    try {
      localStorage.setItem(PROJECT_LAST_ACTIVE_KEY, JSON.stringify(rest));
    } catch {}
    setNow(Date.now());
  }, []);

  const activeKey = currentlyActiveIds.join('\n');
  useEffect(() => {
    refresh();
  }, [activeKey, refresh]);
  useEffect(() => {
    const timer = setInterval(refresh, RECENT_ACTIVITY_TICK_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const recentlyActiveIds = useMemo(() => {
    const ids = new Set(currentlyActiveIds);
    for (const [id, ts] of Object.entries(stampsRef.current ?? {})) {
      if (now - ts < RECENT_ACTIVITY_WINDOW_MS) ids.add(id);
    }
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentlyActiveIds, now]);
  return { recentlyActiveIds, hideProject };
}

function isProjectActive(
  enabledModes: Record<ProjectMode, boolean>,
  statuses?: ProjectModeStatuses,
): boolean {
  return PROJECT_MODE_STATUS_DEFINITIONS.some(
    ({ mode }) =>
      enabledModes[mode] &&
      (statuses?.[mode] === 'working' || statuses?.[mode] === 'finished'),
  );
}

/** How many child projects of a collapsed parent are working or finished. */
type ChildActivity = { working: number; finished: number };

function collapsedChildActivity(
  children: Project[] | undefined,
  config: Parameters<typeof resolveEnabledModes>[1],
  statuses: Record<string, ProjectModeStatuses | undefined> | undefined,
): ChildActivity | undefined {
  const activity: ChildActivity = { working: 0, finished: 0 };
  for (const child of children ?? []) {
    const enabledModes = resolveEnabledModes(child, config);
    const childStatuses = statuses?.[child.id];
    const states = PROJECT_MODE_STATUS_DEFINITIONS.filter(
      ({ mode }) => enabledModes[mode],
    ).map(({ mode }) => childStatuses?.[mode]);
    if (states.includes('working')) activity.working += 1;
    else if (states.includes('finished')) activity.finished += 1;
  }
  return activity.working + activity.finished > 0 ? activity : undefined;
}

/**
 * Compact, non-interactive status dot on a project row. It is a labelled image
 * (not a control): blue and pulsing while any enabled mode is working, green
 * once something finished. The accessible name and the tooltip spell out every
 * mode; switching modes lives in the row's overflow menu.
 */
function ProjectStatusIndicator({
  projectId,
  statuses,
  enabledModes,
  childActivity,
}: {
  projectId: string;
  statuses?: ProjectModeStatuses;
  enabledModes: Record<ProjectMode, boolean>;
  /** Collapsed parent only: activity hidden inside its children. */
  childActivity?: ChildActivity;
}) {
  const { t } = useTranslation('layout');
  const active = PROJECT_MODE_STATUS_DEFINITIONS.flatMap(({ mode }) => {
    const state = statuses?.[mode];
    return enabledModes[mode] && (state === 'working' || state === 'finished')
      ? [{ mode, state }]
      : [];
  });
  if (active.length === 0 && !childActivity) return null;
  const description = [
    ...active.map(({ mode, state }) =>
      t('modes.statusLabel', {
        mode: t(`modes.${mode}`),
        state: t(`modes.state.${state}`),
      }),
    ),
    ...(childActivity?.working
      ? [t('sidebar.projects.childWorking', { count: childActivity.working })]
      : []),
    ...(childActivity?.finished
      ? [t('sidebar.projects.childFinished', { count: childActivity.finished })]
      : []),
  ].join(', ');
  const working =
    active.some(({ state }) => state === 'working') || !!childActivity?.working;
  return (
    <Tooltip content={description} side="right">
      <span
        role="img"
        aria-label={description}
        data-ui="project-status-indicator"
        data-project-id={projectId}
        data-state={working ? 'working' : 'finished'}
        className={cn(
          'relative size-2 shrink-0 rounded-full before:absolute before:-inset-1.5 before:content-[""]',
          working
            ? 'bg-blue-600 dark:bg-blue-500'
            : 'bg-green-600 dark:bg-green-500',
        )}
      />
    </Tooltip>
  );
}

type ProjectRowProps = {
  project: Project;
  activeProjectId?: string;
  searchActive?: boolean;
  modeStatuses?: ProjectModeStatuses;
  /** Collapsed parent row: working/finished children rolled up into its dot. */
  childActivity?: ChildActivity;
  /** Search results: the parent's name, shown before a child's name. */
  parentName?: string;
  /** Called when the row link is followed (the sidebar clears its search). */
  onNavigate?: () => void;
  /** The project's sandbox is not running (its host is reachable). */
  sandboxDown?: boolean;
  isChild?: boolean;
  isLastChild?: boolean;
  isCollapsed?: boolean;
  /** True for the parent row of the currently open child project. */
  containsActive?: boolean;
  /** Touch reorder mode: handles are visible and the row link is inert. */
  reorderMode?: boolean;
  /** False when a wrapper owns the listitem role (a root row with a children list). */
  listItem?: boolean;
  /** Roving tabindex: false removes the row link from the Tab order. */
  rovingTabStop?: boolean;
  /** Collapsed list only: offers "Hide from list" on idle rows. */
  onHideFromList?: (projectId: string) => void;
  onToggleCollapse?: () => void;
};

type ProjectRowSortable = ReturnType<typeof useSortable>;

export function SortableProjectItem(props: ProjectRowProps) {
  const { t } = useTranslation('layout');
  const sortable = useSortable({
    id: props.project.id,
    disabled: props.searchActive,
    attributes: {
      roleDescription: t('sidebar.projects.dnd.roleDescription'),
    },
  });
  return <ProjectRow {...props} sortable={sortable} />;
}

// Non-sortable row used by the collapsed Projects section: no drag handle and
// no dnd-kit registration, so it renders outside any DndContext.
export function ActiveProjectItem(props: ProjectRowProps) {
  return <ProjectRow {...props} />;
}

function ProjectRow({
  project,
  activeProjectId,
  searchActive,
  modeStatuses,
  childActivity,
  parentName,
  onNavigate,
  sandboxDown,
  isChild,
  isLastChild,
  isCollapsed,
  containsActive,
  reorderMode,
  listItem,
  rovingTabStop,
  onHideFromList,
  onToggleCollapse,
  sortable,
}: ProjectRowProps & { sortable?: ProjectRowSortable }) {
  const { t } = useTranslation('layout');
  const style = sortable && {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    zIndex: sortable.isDragging ? 50 : undefined,
  };
  const isDragging = !!sortable?.isDragging;

  const { data: config } = useAppConfig();
  const target = useProjectTarget(project);
  const isWhatsApp = !!project.jid;
  const isParent = project.settings?.isParent;
  const boxOffline = project.effectiveSandbox?.boxOnline === false;
  // Computed against reachable hosts only, so it never shows with boxOffline.
  const sandboxStopped = !!sandboxDown && !boxOffline;
  const enabledModes = resolveEnabledModes(project, config);
  const [menuOpen, setMenuOpen] = useState(false);
  // Keyboard-focus highlight gate: set when a row descendant receives focus
  // after a keyboard interaction, so a pointer-closed menu whose focus Radix
  // restores to the "..." trigger (still :focus-visible under the browser's
  // sticky heuristic) does not keep the highlight.
  const [kbFocus, setKbFocus] = useState(false);
  const nameRef = useRef<HTMLSpanElement>(null);

  return (
    <div
      ref={sortable?.setNodeRef}
      style={style}
      role={listItem === false ? undefined : 'listitem'}
      data-roving-row={project.id}
      data-kb-focus={kbFocus ? '' : undefined}
      onFocusCapture={() => setKbFocus(inputModality.current === 'keyboard')}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          setKbFocus(false);
        }
      }}
      onContextMenu={(event) => {
        if (reorderMode) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={cn(
        'relative group w-full max-w-full',
        // --row-bg mirrors the row highlight so the revealed mode icons can mask text beneath them.
        activeProjectId === project.id
          ? 'text-accent-foreground [--row-bg:var(--accent)]'
          : 'text-sidebar-foreground [--row-bg:var(--sidebar)] hover:[--row-bg:color-mix(in_oklab,var(--sidebar),var(--accent)_50%)] data-[kb-focus]:has-[:focus-visible]:[--row-bg:color-mix(in_oklab,var(--sidebar),var(--accent)_50%)] has-[[data-state=open]]:[--row-bg:color-mix(in_oklab,var(--sidebar),var(--accent)_50%)]',
        isDragging && 'opacity-50',
      )}
    >
      <span
        aria-hidden="true"
        data-ui="project-row-background"
        data-project-id={project.id}
        className={cn(
          'pointer-events-none absolute inset-y-0 right-0 rounded-md',
          isChild ? 'left-0' : 'left-2',
          activeProjectId === project.id
            ? 'bg-accent'
            : 'group-hover:bg-accent/50 group-data-[kb-focus]:group-has-[:focus-visible]:bg-accent/50 group-has-[[data-state=open]]:bg-accent/50 group-active:bg-accent',
        )}
      />
      {activeProjectId === project.id && (
        <span
          aria-hidden="true"
          data-ui="project-active-indicator"
          data-project-id={project.id}
          className={cn(
            'pointer-events-none absolute inset-y-1.5 z-[2] w-0.5 rounded-full bg-primary',
            isChild ? 'left-0.5' : 'left-2.5',
          )}
        />
      )}
      {containsActive && activeProjectId !== project.id && (
        <span
          aria-hidden="true"
          data-ui="project-active-ancestor-indicator"
          data-project-id={project.id}
          className="pointer-events-none absolute inset-y-1.5 left-2.5 z-[2] w-0.5 rounded-full bg-primary/40"
        />
      )}
      {isChild && (
        <>
          <span
            aria-hidden="true"
            data-ui="project-tree-connector"
            className={cn(
              'pointer-events-none absolute -left-1 top-0 w-1 border-l border-sidebar-border',
              isLastChild ? 'h-1/2 rounded-bl-sm border-b' : 'bottom-0',
            )}
          />
          {!isLastChild && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -left-1 top-1/2 w-1 border-t border-sidebar-border"
            />
          )}
        </>
      )}
      <div
        className={cn(
          'relative z-[1] flex items-center',
          isChild ? 'pl-3' : 'pl-2',
        )}
      >
        {isParent && onToggleCollapse && (
          <Tooltip
            content={
              isCollapsed
                ? t('sidebar.projects.expand')
                : t('sidebar.projects.collapse')
            }
            side="right"
          >
            <button
              type="button"
              data-ui="project-expand-toggle"
              data-roving-item
              tabIndex={-1}
              onClick={onToggleCollapse}
              className="relative z-[2] -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
              aria-label={
                isCollapsed
                  ? t('sidebar.projects.expandProject', { name: project.name })
                  : t('sidebar.projects.collapseProject', {
                      name: project.name,
                    })
              }
              aria-expanded={!isCollapsed}
            >
              {isCollapsed ? (
                <ChevronRight
                  aria-hidden="true"
                  className="size-3 text-muted-foreground"
                />
              ) : (
                <ChevronDown
                  aria-hidden="true"
                  className="size-3 text-muted-foreground"
                />
              )}
            </button>
          </Tooltip>
        )}
        <Tooltip content={project.name} whenClipped={nameRef} side="right">
          <Link
            to={target.to}
            params={target.params}
            activeOptions={{ exact: true }}
            data-roving-item
            data-roving-primary
            tabIndex={rovingTabStop === false ? -1 : undefined}
            onClick={(event) => {
              if (reorderMode) event.preventDefault();
              else onNavigate?.();
            }}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              isChild && 'py-1.5 text-xs',
              (activeProjectId === project.id || containsActive) &&
                'font-medium',
              'relative max-md:min-h-11',
              reorderMode
                ? 'max-md:pr-[92px] [@media(hover:none)]:pr-[92px]'
                : 'max-md:pr-12 [@media(hover:none)]:pr-12',
            )}
          >
            {isParent ? (
              <Layers className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
            ) : isWhatsApp ? (
              <Smartphone className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            ) : (
              <Folder className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {parentName && (
              <span
                data-ui="project-parent-name"
                className="max-w-[40%] shrink-0 truncate text-muted-foreground"
              >
                {parentName} /
              </span>
            )}
            <span
              ref={nameRef}
              data-ui="project-name"
              className={cn(
                'min-w-0 flex-1 truncate',
                (boxOffline || sandboxStopped) && 'text-muted-foreground',
              )}
            >
              {project.name}
            </span>
            {containsActive && activeProjectId !== project.id && (
              <span className="sr-only">
                {t('sidebar.projects.containsOpen')}
              </span>
            )}
            {/* Trailing status slot: gives way to the row actions that overlay the row's right end on hover. */}
            <span
              data-ui="project-row-status"
              className="flex shrink-0 items-center gap-1.5 transition-opacity md:[@media(hover:hover)]:group-data-[kb-focus]:group-has-[:focus-visible]:opacity-0 md:[@media(hover:hover)]:group-hover:opacity-0 md:[@media(hover:hover)]:group-has-[[data-state=open]]:opacity-0"
            >
              {boxOffline && (
                <Tooltip
                  content={t('sidebar.projects.hostOffline', {
                    boxId: project.effectiveSandbox?.boxId,
                  })}
                  side="right"
                >
                  <span
                    role="img"
                    data-ui="project-box-offline"
                    aria-label={t('sidebar.projects.hostOffline', {
                      boxId: project.effectiveSandbox?.boxId,
                    })}
                    className="shrink-0"
                  >
                    <CloudOff
                      aria-hidden="true"
                      className="size-3 text-muted-foreground"
                    />
                  </span>
                </Tooltip>
              )}
              {sandboxStopped && (
                <Tooltip
                  content={t('sidebar.projects.sandboxNotRunning', {
                    name: projectSandboxName(project),
                  })}
                  side="right"
                >
                  <span
                    role="img"
                    data-ui="project-sandbox-down"
                    aria-label={t('sidebar.projects.sandboxNotRunning', {
                      name: projectSandboxName(project),
                    })}
                    className="shrink-0"
                  >
                    <PowerOff
                      aria-hidden="true"
                      className="size-3 text-muted-foreground"
                    />
                  </span>
                </Tooltip>
              )}
              <ProjectStatusIndicator
                projectId={project.id}
                statuses={modeStatuses}
                enabledModes={enabledModes}
                childActivity={childActivity}
              />
            </span>
          </Link>
        </Tooltip>
      </div>
      <div
        data-ui="project-row-actions"
        className={cn(
          'absolute inset-y-0 right-0 z-[3] flex items-center rounded-r-md bg-[var(--row-bg)] pl-1 before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-4 before:bg-gradient-to-r before:from-transparent before:to-[var(--row-bg)] before:content-[""] max-md:before:hidden [@media(hover:none)]:before:hidden opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-data-[kb-focus]:group-has-[:focus-visible]:opacity-100 group-data-[kb-focus]:group-has-[:focus-visible]:pointer-events-auto has-[[data-state=open]]:opacity-100 has-[[data-state=open]]:pointer-events-auto max-md:opacity-100 max-md:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto',
          reorderMode && 'opacity-100 pointer-events-auto',
        )}
      >
        <ProjectActionsMenu
          project={project}
          statuses={modeStatuses}
          sandboxDown={sandboxStopped}
          onHideFromList={
            onHideFromList && !isProjectActive(enabledModes, modeStatuses)
              ? () => onHideFromList(project.id)
              : undefined
          }
          open={menuOpen}
          onOpenChange={setMenuOpen}
          trigger={
            <button
              type="button"
              data-ui="project-row-menu-trigger"
              data-project-id={project.id}
              data-roving-item
              tabIndex={-1}
              // Radix opens the menu on ArrowDown; here Up/Down move through
              // the list instead (Enter, Space and Shift+F10 still open it).
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  rovingKeyDown(event);
                }
              }}
              aria-label={t('sidebar.projects.actionsFor', {
                name: project.name,
              })}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
            >
              <Ellipsis
                aria-hidden="true"
                className="size-3.5 text-muted-foreground"
              />
            </button>
          }
        />
        {sortable && !searchActive && (
          <button
            type="button"
            {...sortable.attributes}
            {...sortable.listeners}
            ref={sortable.setActivatorNodeRef}
            data-ui="project-drag-handle"
            data-project-id={project.id}
            data-roving-item
            // dnd-kit contributes role/aria-roledescription but no accessible
            // name, and a tab stop. The list is one roving tab stop, so the
            // handle is reached with ArrowRight from its row's link.
            aria-label={t('sidebar.projects.reorderProject', {
              name: project.name,
            })}
            tabIndex={-1}
            className={cn(
              'inline-flex size-6 shrink-0 cursor-grab touch-manipulation select-none items-center justify-center rounded transition-colors [-webkit-touch-callout:none] hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing max-md:size-11',
              // Touch layouts only offer the handle in Reorder mode.
              !reorderMode && 'max-md:hidden [@media(hover:none)]:hidden',
            )}
          >
            <GripVertical
              aria-hidden="true"
              className="size-3 text-muted-foreground"
            />
          </button>
        )}
      </div>
    </div>
  );
}

function WhatsAppPanel() {
  const { t } = useTranslation('layout');
  const { data: waStatus, isLoading } = useWhatsAppStatus();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const queryClient = useQueryClient();

  const status = waStatus?.status ?? 'disconnected';
  const qr = waStatus?.qr;
  const logoutLabel =
    status === 'connected'
      ? t('sidebar.whatsapp.disconnect')
      : t('sidebar.whatsapp.resetAndShowQr');

  const logoutMutation = useMutation({
    mutationFn: logoutWhatsApp,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });
    },
  });
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (qr && canvasRef.current) {
      import('qrcode').then((QRCode) => {
        if (canvasRef.current) {
          QRCode.toCanvas(canvasRef.current, qr, {
            width: 180,
            margin: 1,
            // QR modules follow the theme so the code stays scannable on the
            // light sidebar too (dark modules on transparent in light mode).
            color: {
              dark: resolvedTheme === 'dark' ? '#ffffffee' : '#000000ee',
              light: '#00000000',
            },
          });
        }
      });
    }
  }, [qr, resolvedTheme]);

  return (
    <div className="p-3 border-t border-sidebar-border">
      <div className="flex items-center gap-2">
        <div
          className={cn(
            'size-2.5 rounded-full',
            isLoading
              ? 'bg-yellow-700 dark:bg-yellow-500'
              : status === 'connected'
                ? 'bg-green-600 dark:bg-green-500'
                : status === 'qr_pending'
                  ? 'bg-yellow-700 dark:bg-yellow-500'
                  : 'bg-red-600 dark:bg-red-500',
          )}
        />
        <span className="text-xs md:text-sm text-muted-foreground flex-1">
          {isLoading
            ? t('sidebar.whatsapp.checking')
            : status === 'connected'
              ? t('sidebar.whatsapp.connected')
              : status === 'qr_pending'
                ? t('sidebar.whatsapp.scanQr')
                : t('sidebar.whatsapp.disconnected')}
        </span>
        {(status === 'connected' || status === 'disconnected') && (
          <Tooltip content={logoutLabel} side="right">
            <button
              onClick={() => logoutMutation.mutate()}
              disabled={logoutMutation.isPending}
              className="text-muted-foreground hover:text-red-600 dark:hover:text-red-500 transition-colors"
              aria-label={logoutLabel}
            >
              {logoutMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : status === 'connected' ? (
                <LogOut className="size-3.5" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
            </button>
          </Tooltip>
        )}
      </div>

      {status === 'qr_pending' && qr && (
        <div className="mt-2 flex justify-center">
          <canvas ref={canvasRef} className="rounded" />
        </div>
      )}
    </div>
  );
}

const reloadCurrentPage = () => window.location.reload();

const BOARD_RESTART_WAITING_ON_KEYS: Record<string, string> = {
  'direct-chat': 'directChat',
  'memory audit': 'memoryAudit',
  'history review': 'historyReview',
  reflector: 'reflector',
  'title job': 'titleJob',
  'indexing job': 'indexingJob',
  'maintenance job': 'maintenanceJob',
};

/** "1 reflector, 2 memory audits" from the server's in-flight counts. */
function formatWaitingOn(
  waitingOn: Record<string, number> | undefined,
  t: (key: string, options: { count: number }) => string,
) {
  return Object.entries(waitingOn ?? {})
    .filter(([, count]) => count > 0)
    .map(([label, count]) => {
      const key = BOARD_RESTART_WAITING_ON_KEYS[label];
      return key
        ? t(`sidebar.restartBanner.waitingOn.${key}`, { count })
        : `${count} ${label}${count > 1 ? 's' : ''}`;
    })
    .join(', ');
}

export function RestartBanner({
  reloadPage = reloadCurrentPage,
}: {
  reloadPage?: () => void;
} = {}) {
  const { t } = useTranslation('layout');
  // Driven solely by the recoverable build-status query: readiness survives
  // sidebar close/reopen, route changes, app background/foreground, and
  // WebSocket reconnects to the same process, and clears once the new server
  // process answers the status endpoint (deploy events only invalidate it).
  // If the server process dies while a build is in flight, the in-memory
  // status dies with it and failed refetches keep the stale 'building'
  // banner up — by design. It self-heals as soon as any probe lands: the
  // 2s building refetch, a WebSocket reconnect, the health poll, or a
  // window-focus refetch reaching a process that reports its fresh state.
  const { data: buildStatus, error: buildStatusError } = useQuery({
    queryKey: queryKeys.serverWebBuild,
    queryFn: fetchServerWebBuildStatus,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      query.state.data?.status === 'building' ||
      query.state.data?.restartPending
        ? 2000
        : false,
  });
  const queryClient = useQueryClient();
  const status = buildStatus?.status;
  const restartPending = buildStatus?.restartPending === true;
  const waitingOn = formatWaitingOn(buildStatus?.waitingOn, t);
  const pending = status === 'ready';
  const building = status === 'building';
  const deviceClockOutOfSync =
    buildStatusError instanceof ApiError &&
    buildStatusError.status === 401 &&
    (buildStatusError.message === 'Stale biometric signature' ||
      buildStatusError.message === 'Stale timestamp');
  const [restarting, setRestarting] = useState(false);
  const serverRestarted = useStore((state) => state.serverRestarted);
  const setServerRestarted = useStore((state) => state.setServerRestarted);
  // This device asked for a restart. Unlike `restarting` (button state, cleared
  // once the status leaves 'ready'), it survives the new process answering the
  // status refetch before the server_restarted handshake arrives.
  const restartRequested = useRef(false);

  useEffect(() => {
    if (!pending) setRestarting(false);
  }, [pending]);

  const prevRestartPending = useRef(false);

  useEffect(() => {
    // The native shell serves the installed bundle, so a reload would only
    // restart the old UI; AndroidOtaController applies the new bundle instead.
    if (isAndroidNative()) return;
    const pendingStarted = restartPending && !prevRestartPending.current;
    prevRestartPending.current = restartPending;
    if (pendingStarted && !restartRequested.current) {
      // A restart this device did not request was pending: a `serverRestarted`
      // left over from an earlier restart is stale, and the old process is still
      // serving. Only a handshake from the new process may trigger the reload.
      setServerRestarted(false);
      return;
    }
    if ((restartRequested.current || restartPending) && serverRestarted) {
      restartRequested.current = false;
      reloadPage();
    }
  }, [reloadPage, restartPending, serverRestarted, setServerRestarted]);

  const refreshBuildStatus = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.serverWebBuild });
  const requestRestart = (force: boolean) => {
    setServerRestarted(false);
    restartRequested.current = true;
    setRestarting(true);
    if (isAndroidNative()) armAndroidOtaAutoApply();
    restartBoard({ force })
      .then(refreshBuildStatus)
      .catch(() => {
        clearAndroidOtaAutoApply();
        restartRequested.current = false;
        setRestarting(false);
      });
  };
  const cancelRestart = () => {
    clearAndroidOtaAutoApply();
    restartRequested.current = false;
    setRestarting(false);
    cancelPendingBoardRestart()
      .catch(() => {})
      .finally(refreshBuildStatus);
  };

  if (deviceClockOutOfSync) {
    return (
      <div
        data-ui="device-clock-error"
        role="alert"
        className="px-3 py-2 border-t border-destructive/40 bg-destructive/10"
      >
        <div className="flex items-start gap-2">
          <AlertCircle className="size-3.5 mt-0.5 shrink-0 text-destructive" />
          <div className="min-w-0 space-y-1">
            <p className="text-xs md:text-sm font-medium text-destructive">
              {t('sidebar.restartBanner.clockOutOfSyncTitle')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('sidebar.restartBanner.clockOutOfSyncHint')}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Waiting for background jobs before restarting. With nothing left in
  // flight the server is already restarting, so the plain button state shows.
  if (restartPending && waitingOn) {
    return (
      <div
        data-ui="board-restart-pending"
        className="px-3 py-2 border-t border-sidebar-border"
      >
        <div className="flex items-start gap-2">
          <Loader2 className="size-3.5 mt-0.5 shrink-0 animate-spin text-amber-700 dark:text-amber-500" />
          <span
            data-ui="board-restart-pending-waiting-on"
            className="min-w-0 text-xs md:text-sm text-amber-700 dark:text-amber-400"
          >
            {t('sidebar.restartBanner.pendingWaitingFor', { waitingOn })}
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            data-ui="board-restart-cancel"
            className="h-6 md:h-7 px-2 text-xs md:text-sm text-muted-foreground"
            onClick={cancelRestart}
          >
            {t('common:cancel')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-ui="board-restart-now"
            className="h-6 md:h-7 px-2 text-xs md:text-sm text-amber-700 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
            onClick={() => requestRestart(true)}
          >
            <RotateCcw className="size-3 mr-1" />
            {t('sidebar.restartBanner.restartNow')}
          </Button>
        </div>
      </div>
    );
  }

  if (status === 'failed' && buildStatus?.output) {
    return (
      <div
        data-ui="board-build-failed"
        className="px-3 py-2 border-t border-destructive/40 bg-destructive/10"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="size-3.5 shrink-0 text-destructive" />
            <span className="text-xs md:text-sm text-destructive">
              {t('sidebar.restartBanner.buildFailed')}
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            data-ui="board-build-view-log"
            className="h-6 md:h-7 px-2 text-xs md:text-sm text-destructive hover:text-destructive"
            onClick={() => showBuildLog(buildStatus.output!)}
          >
            {t('sidebar.restartBanner.viewLog')}
          </Button>
        </div>
      </div>
    );
  }

  if (!pending && !building && !restartPending) return null;

  return (
    <div
      data-ui="board-restart-banner"
      className="px-3 py-2 border-t border-sidebar-border"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AlertCircle className="size-3.5 shrink-0 text-amber-700 dark:text-amber-500" />
          <span className="text-xs md:text-sm text-amber-700 dark:text-amber-400 whitespace-nowrap">
            {building
              ? t('sidebar.restartBanner.building')
              : t('sidebar.restartBanner.newBuild')}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 md:h-7 px-2 text-xs md:text-sm text-amber-700 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
          disabled={restarting || restartPending || building}
          onClick={() => requestRestart(false)}
        >
          {restarting ? (
            <Loader2 className="size-3 animate-spin mr-1" />
          ) : building ? null : (
            <RotateCcw className="size-3 mr-1" />
          )}
          {restarting || restartPending
            ? t('sidebar.restartBanner.restarting')
            : building
              ? t('sidebar.restartBanner.pleaseWait')
              : t('sidebar.restartBanner.restart')}
        </Button>
      </div>
    </div>
  );
}

/** Sandbox instance URL link; the full URL appears on hover only when clipped. */
function InstanceUrlLink({
  url,
  className,
}: {
  url: string;
  className?: string;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  return (
    <Tooltip content={url} whenClipped={textRef} side="right">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          'inline-flex max-w-full items-center gap-1 text-xs md:text-sm text-cyan-700 hover:text-cyan-600 dark:text-cyan-400 dark:hover:text-cyan-300',
          className,
        )}
      >
        <ExternalLink className="size-2.5 shrink-0" />
        <span ref={textRef} className="truncate">
          {url}
        </span>
      </a>
    </Tooltip>
  );
}

function useSelectedSandbox() {
  const { t } = useTranslation('layout');
  const { projectId } = useParams({ strict: false }) as {
    projectId?: string;
  };
  const { data: projects } = useProjects();

  // Find the selected project to get its folder and stack
  const selectedProject = projects?.find((p) => p.id === projectId);
  const group_folder = selectedProject?.folder;
  const { stack, instance: effectiveInstance } =
    projectSandboxTarget(selectedProject);
  const lifecycleManaged = sandboxLifecycleIsManaged(selectedProject);
  const publicationEnabled =
    selectedProject?.settings?.appPublication?.enabled === true;
  const { data: publication } = usePublishedApp(
    group_folder,
    publicationEnabled,
  );
  const publishedAppUrl =
    publicationEnabled && publication?.enabled ? publication.url : undefined;

  const { data: status, isLoading } = useSandboxStatus(group_folder);
  const { data: allInstances } = useSandboxPs();
  const { data: selectedInstances } = useSandboxInstancePs(effectiveInstance);
  const startMutation = useStartSandbox();
  const restartWhenIdleMutation = useRestartSandboxWhenIdle();

  // Determine if the selected group's sandbox is running
  const statusKey = group_folder || Object.keys(status ?? {})[0];
  const groupStatus = statusKey
    ? (status as Record<string, Record<string, unknown>> | undefined)?.[
        statusKey
      ]
    : undefined;
  // Degraded: some services run while another crash-loops (restarting/dead).
  const isDegraded = groupStatus?.status === 'degraded';
  const isRunning = groupStatus?.status === 'running' || isDegraded;
  const restartingSandboxes = useStore((s) => s.restartingSandboxes);
  const isRestarting =
    !!effectiveInstance && !!restartingSandboxes[effectiveInstance];
  const { data: pendingRestart } = useSandboxPendingRestart(
    stack,
    group_folder,
    lifecycleManaged,
  );
  const restartWaitingOn =
    pendingRestart?.pending === true
      ? (
          [
            [pendingRestart.waitingOn.taskRuns, 'task'],
            [pendingRestart.waitingOn.chatRuns, 'chat'],
            [pendingRestart.waitingOn.launches ?? 0, 'launch'],
            [pendingRestart.waitingOn.brainRuns, 'objective'],
            [pendingRestart.waitingOn.builds ?? 0, 'build'],
            [pendingRestart.waitingOn.holds ?? 0, 'hold'],
          ] as const
        )
          .filter(([count]) => count > 0)
          .map(([count, key]) =>
            t(`sidebar.sandbox.waitingOn.${key}`, { count }),
          )
          .join(', ')
      : '';

  // Find the current project's sandbox instance and separate from others
  const currentInstance = effectiveInstance
    ? (selectedInstances ?? allInstances ?? []).find((i) =>
        isSandboxInstanceMatch(i, stack, effectiveInstance),
      )
    : undefined;
  const otherInstances = (allInstances ?? []).filter((i) =>
    effectiveInstance
      ? !isSandboxInstanceMatch(i, stack, effectiveInstance)
      : true,
  );
  const otherRunningCount = otherInstances.length;

  // Extract per-container version status from the sandbox status response
  const containers = (groupStatus as any)?.containers as
    | Array<{ service: string; upToDate: boolean | null }>
    | undefined;
  const versionableContainers =
    containers?.filter((c) => c.upToDate !== null) ?? [];

  const aggregatedVersionStatus = computeAggregatedVersionStatus(containers);

  const versionTitle = aggregatedVersionStatus
    ? versionableContainers
        .map((c) =>
          c.upToDate
            ? t('sidebar.sandbox.serviceUpToDate', { service: c.service })
            : t('sidebar.sandbox.serviceOutdated', { service: c.service }),
        )
        .join('\n')
    : '';

  const statusLabel = !group_folder
    ? t('sidebar.sandbox.selectProject')
    : isLoading
      ? t('sidebar.sandbox.checking')
      : isRestarting
        ? t('sidebar.sandbox.restarting')
        : !lifecycleManaged
          ? t('sidebar.sandbox.externallyManaged')
          : isDegraded
            ? t('sidebar.sandbox.crashLooping')
            : isRunning
              ? t('sidebar.sandbox.running')
              : t('sidebar.sandbox.stopped');

  return {
    projectId,
    selectedProject,
    group_folder,
    stack,
    effectiveInstance,
    lifecycleManaged,
    publication,
    publishedAppUrl,
    isLoading,
    isDegraded,
    isRunning,
    isRestarting,
    pendingRestart,
    restartWaitingOn,
    currentInstance,
    otherInstances,
    otherRunningCount,
    aggregatedVersionStatus,
    versionTitle,
    statusLabel,
    startMutation,
    restartWhenIdleMutation,
  };
}

type SelectedSandbox = ReturnType<typeof useSelectedSandbox>;

/** Status dot, shown only while a project is selected. */
function sandboxDotClass(sandbox: SelectedSandbox): string {
  return cn(
    'size-2.5 rounded-full shrink-0',
    sandbox.isLoading
      ? 'bg-yellow-700 dark:bg-yellow-500'
      : sandbox.isRestarting
        ? 'bg-orange-600 dark:bg-orange-500'
        : !sandbox.lifecycleManaged
          ? 'bg-slate-600 dark:bg-slate-500'
          : sandbox.isDegraded
            ? 'bg-amber-600 dark:bg-amber-500'
            : sandbox.isRunning
              ? 'bg-green-600 dark:bg-green-500'
              : 'bg-red-600 dark:bg-red-500',
  );
}

function SandboxVersionIcon({ sandbox }: { sandbox: SelectedSandbox }) {
  const { aggregatedVersionStatus, versionTitle } = sandbox;
  if (!aggregatedVersionStatus) return null;
  return (
    <Tooltip content={versionTitle} side="right">
      <span role="img" aria-label={versionTitle.replace(/\n/g, ', ')}>
        {aggregatedVersionStatus === 'up-to-date' ? (
          <Check className="size-3 shrink-0 text-green-700 dark:text-green-500" />
        ) : aggregatedVersionStatus === 'outdated' ? (
          <AlertCircle className="size-3 shrink-0 text-amber-700 dark:text-amber-500" />
        ) : (
          <HelpCircle className="size-3 shrink-0 text-muted-foreground/50" />
        )}
      </span>
    </Tooltip>
  );
}

/** Compact health indicators in the collapsed Sandboxes header. */
function SandboxHeaderStatus({ sandbox }: { sandbox: SelectedSandbox }) {
  if (!sandbox.group_folder) return null;
  return (
    <>
      <Tooltip content={sandbox.statusLabel} side="top">
        <span
          role="img"
          data-ui="sidebar-sandboxes-status-dot"
          aria-label={sandbox.statusLabel}
          className={sandboxDotClass(sandbox)}
        />
      </Tooltip>
      <SandboxVersionIcon sandbox={sandbox} />
    </>
  );
}

/** Start / Restart-when-idle for the selected project's lifecycle-managed sandbox. */
function SandboxQuickAction({ sandbox }: { sandbox: SelectedSandbox }) {
  const { t } = useTranslation('layout');
  const {
    group_folder,
    stack,
    lifecycleManaged,
    isRunning,
    isRestarting,
    pendingRestart,
    startMutation,
    restartWhenIdleMutation,
  } = sandbox;
  if (!group_folder || !lifecycleManaged) return null;
  if (isRunning) {
    if (pendingRestart?.pending) return null;
    return (
      <Tooltip content={t('sidebar.sandbox.restartWhenIdle')} side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          className="my-auto mr-1 shrink-0 max-md:size-11"
          data-ui="sidebar-sandbox-restart-when-idle"
          aria-label={t('sidebar.sandbox.restartWhenIdleLabel')}
          onClick={() =>
            restartWhenIdleMutation.mutate({ stack, group: group_folder })
          }
          disabled={restartWhenIdleMutation.isPending || isRestarting}
        >
          {restartWhenIdleMutation.isPending ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Clock className="size-3" />
          )}
        </Button>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={t('sidebar.sandbox.start')} side="top">
      <Button
        variant="ghost"
        size="icon-xs"
        className="my-auto mr-1 shrink-0 max-md:size-11"
        data-ui="sidebar-sandbox-start"
        aria-label={t('sidebar.sandbox.start')}
        onClick={() => startMutation.mutate({ stack, group: group_folder })}
        disabled={startMutation.isPending}
      >
        {startMutation.isPending ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <Power className="size-3" />
        )}
      </Button>
    </Tooltip>
  );
}

function SandboxPanel() {
  const { t } = useTranslation('layout');
  const sandbox = useSelectedSandbox();
  const {
    projectId,
    selectedProject,
    group_folder,
    stack,
    effectiveInstance,
    publication,
    publishedAppUrl,
    pendingRestart,
    restartWaitingOn,
    currentInstance,
    otherInstances,
    otherRunningCount,
    isRestarting,
    statusLabel,
  } = sandbox;
  const restartMutation = useRestartSandbox();
  const cancelPendingMutation = useCancelPendingRestart();
  const [expanded, setExpanded] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const publishedAppUrlRef = useRef<HTMLSpanElement>(null);
  const restartingSandboxes = useStore((s) => s.restartingSandboxes);
  const authUser = useAuth((s) => s.user);
  // An immediate restart or stop interrupts running work: owners (and admins) only.
  const canRestartNow = canEditRepositoryConnection(selectedProject, authUser);

  return (
    <div data-ui="sidebar-sandbox-panel" className="px-3 pt-0.5 pb-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Tooltip
            content={group_folder ? t('sidebar.sandbox.details') : null}
            side="right"
            redundant={false}
          >
            <button
              type="button"
              onClick={() => {
                if (group_folder) setInfoOpen(true);
              }}
              disabled={!group_folder}
              className={cn(
                'flex items-center gap-2 min-w-0 text-left rounded max-md:min-h-11',
                group_folder &&
                  'cursor-pointer hover:text-foreground transition-colors -mx-1 px-1 -my-0.5 py-0.5 hover:bg-accent/40',
                !group_folder && 'cursor-default',
              )}
            >
              <span className={sandboxDotClass(sandbox)} />
              <span className="text-xs md:text-sm text-muted-foreground truncate">
                {statusLabel}
              </span>
            </button>
          </Tooltip>
          <SandboxVersionIcon sandbox={sandbox} />
        </div>
      </div>

      {group_folder && pendingRestart?.pending && (
        <div
          data-ui="sidebar-sandbox-restart-pending"
          className="mt-1.5 ml-5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs md:text-sm text-muted-foreground"
        >
          <span className="min-w-0">
            {restartWaitingOn
              ? t('sidebar.sandbox.restartPendingWaitingOn', {
                  waitingOn: restartWaitingOn,
                })
              : t('sidebar.sandbox.restartPending')}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              data-ui="sidebar-sandbox-restart-cancel"
              className="max-md:h-11"
              onClick={() =>
                cancelPendingMutation.mutate({ stack, group: group_folder })
              }
              disabled={cancelPendingMutation.isPending}
            >
              {t('common:cancel')}
            </Button>
            {canRestartNow && (
              <Button
                variant="ghost"
                size="xs"
                data-ui="sidebar-sandbox-restart-now"
                className="max-md:h-11"
                onClick={async () => {
                  const confirmed = await confirmAction(
                    restartWaitingOn
                      ? t(
                          'sidebar.sandbox.restartNowConfirmMessageWithWaiting',
                          {
                            waitingOn: restartWaitingOn,
                          },
                        )
                      : t('sidebar.sandbox.restartNowConfirmMessage'),
                    {
                      title: t('sidebar.sandbox.restartNowConfirmTitle'),
                      confirmLabel: t('sidebar.sandbox.restartNow'),
                      cancelLabel: t('common:cancel'),
                      closeLabel: t('common:close'),
                      destructive: true,
                    },
                  );
                  if (confirmed)
                    restartMutation.mutate({ stack, group: group_folder });
                }}
                disabled={restartMutation.isPending || isRestarting}
              >
                {restartMutation.isPending || isRestarting ? (
                  <Loader2 className="size-3 mr-1 animate-spin" />
                ) : (
                  <RotateCcw className="size-3 mr-1" />
                )}
                {t('sidebar.sandbox.restartNow')}
              </Button>
            )}
          </div>
        </div>
      )}

      {publishedAppUrl && (
        <div className="mt-1.5 ml-5 min-w-0">
          <Tooltip
            content={() => {
              const clipped = isTextClipped(publishedAppUrlRef.current);
              if (!clipped && publication?.ready) return null;
              return (
                <>
                  {clipped && <span className="block">{publishedAppUrl}</span>}
                  {!publication?.ready && (
                    <span className="block">
                      {t('sidebar.sandbox.routeNotReady')}
                    </span>
                  )}
                </>
              );
            }}
            side="right"
          >
            <a
              href={publishedAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-ui="sidebar-published-app-link"
              data-project-id={projectId}
              className="flex max-w-full items-center gap-1 text-xs md:text-sm text-cyan-700 hover:text-cyan-600 dark:text-cyan-400 dark:hover:text-cyan-300"
              aria-label={
                publication?.ready
                  ? t('sidebar.sandbox.openPublishedApp', {
                      name: selectedProject?.name,
                    })
                  : t('sidebar.sandbox.openPublishedAppNotReady', {
                      name: selectedProject?.name,
                    })
              }
            >
              <ExternalLink className="size-3 shrink-0" />
              <span ref={publishedAppUrlRef} className="truncate">
                {publishedAppUrl}
              </span>
            </a>
          </Tooltip>
        </div>
      )}

      {currentInstance && currentInstance.services.length > 0 && (
        <div className="mt-1.5 ml-5 text-muted-foreground overflow-hidden">
          {!isRestarting && <SandboxSshLink ssh={currentInstance.ssh} />}
          {!isRestarting &&
            currentInstance.url &&
            currentInstance.url !== publishedAppUrl && (
              <InstanceUrlLink url={currentInstance.url} className="mb-1" />
            )}
          {currentInstance.services.map((svc) => {
            return (
              <div key={svc.hostname} className="text-xs md:text-sm min-w-0">
                <span className="flex items-center gap-1 min-w-0">
                  <span className="shrink-0">{svc.service} —</span>
                  <CopyableText
                    text={svc.hostname}
                    className="text-xs md:text-sm text-muted-foreground"
                  />
                </span>
              </div>
            );
          })}
        </div>
      )}

      {otherRunningCount > 0 && (
        <div className="mt-2">
          <button
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1.5 text-xs md:text-sm text-muted-foreground hover:text-foreground transition-colors w-full"
          >
            {expanded ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            <Server className="size-3" />
            <span>
              {t('sidebar.sandbox.otherSandboxes', {
                count: otherRunningCount,
              })}
            </span>
          </button>
          {expanded && (
            <div className="mt-1.5 ml-3 space-y-1">
              {otherInstances.map((instance) => {
                const instanceFolder =
                  instance.instance ??
                  (instance.name.includes('-')
                    ? instance.name.split('-').slice(1).join('-')
                    : instance.name);
                const isOtherRestarting =
                  !!restartingSandboxes[instanceFolder] ||
                  !!restartingSandboxes[instance.name];
                const isOtherDegraded = instance.services.some(
                  (s) => s.status === 'restarting' || s.status === 'dead',
                );
                return (
                  <div key={instance.name} className="text-xs md:text-sm">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          isOtherRestarting
                            ? 'bg-orange-600 dark:bg-orange-500'
                            : isOtherDegraded
                              ? 'bg-amber-600 dark:bg-amber-500'
                              : 'bg-green-600 dark:bg-green-500',
                        )}
                      />
                      <CopyableText
                        text={instance.name}
                        className="font-medium text-foreground text-xs md:text-sm"
                      />
                    </div>
                    {!isOtherRestarting && instance.url && (
                      <InstanceUrlLink url={instance.url} className="ml-3" />
                    )}
                    {instance.services.length > 0 && (
                      <div className="ml-3 text-muted-foreground overflow-hidden">
                        {!isOtherRestarting && (
                          <SandboxSshLink ssh={instance.ssh} />
                        )}
                        {instance.services.map((svc) => (
                          <div key={svc.hostname} className="min-w-0">
                            <span className="flex items-center gap-1 min-w-0">
                              <span className="shrink-0">{svc.service} —</span>
                              <CopyableText
                                text={svc.hostname}
                                className="text-xs md:text-sm text-muted-foreground"
                              />
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <SandboxInfoDialog
        open={infoOpen}
        onOpenChange={setInfoOpen}
        projectId={projectId}
        canStop={canRestartNow}
      />
    </div>
  );
}
