import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  ApiError,
  fetchToolCallMcpApp,
  type ToolCallMcpAppView,
} from '@/lib/api';
import { useStore } from '@/store';
import { ThirdPartyAppFrame } from './third-party-app-frame';
import { mcpAppTabId } from './mcp-app-tab';
import { useThirdPartyAppHost } from './use-third-party-app-host';

/**
 * Inline third-party MCP App view of a flagged tool call (`data-mcp-app="1"`),
 * rendered as its own block after the call's tool activity group. The route is fetched when the element first becomes
 * visible — at most once per tool call per page load (the module-level outcome
 * cache below), and again only when the user presses Retry on the error line.
 * Outcomes and in-flight requests survive unmounts, so remounting a tool call
 * (e.g. after switching conversations and back) reuses them instead of staying
 * idle. A 404 `no_view` renders nothing; any other error renders one muted
 * line with a Retry action.
 */

type ViewOutcome =
  | { status: 'no-view' }
  | { status: 'ready'; view: ToolCallMcpAppView }
  | { status: 'error' };

type ViewState = { status: 'idle' | 'loading' } | ViewOutcome;

/** Settled view outcomes per tool call, kept for the whole page load. */
const viewOutcomes = new Map<string, ViewOutcome>();
/** In-flight requests per tool call, so concurrent mounts share one fetch. */
const inflightViews = new Map<string, Promise<ViewOutcome>>();
/** Tool calls whose view block the user folded, kept for the whole page load. */
const foldedViews = new Set<string>();

/** Fetches the view route once per key per page load and caches the outcome. */
function loadViewOutcome(
  key: string,
  project_id: string,
  conversation_id: string,
  toolId: string,
): Promise<ViewOutcome> {
  const cached = viewOutcomes.get(key);
  if (cached) return Promise.resolve(cached);
  const inflight = inflightViews.get(key);
  if (inflight) return inflight;
  const request = fetchToolCallMcpApp(project_id, conversation_id, toolId)
    .then((view): ViewOutcome => ({ status: 'ready', view }))
    .catch((error: unknown): ViewOutcome => {
      if (
        error instanceof ApiError &&
        error.status === 404 &&
        error.message === 'no_view'
      ) {
        return { status: 'no-view' };
      }
      return { status: 'error' };
    })
    .then((outcome) => {
      viewOutcomes.set(key, outcome);
      inflightViews.delete(key);
      return outcome;
    });
  inflightViews.set(key, request);
  return request;
}

export interface ToolCallAppViewProps {
  project_id: string;
  conversation_id: string;
  toolId: string;
  /** Opens (or focuses) the view's workspace tab and reveals the panel. */
  onOpenInWorkspace?: (
    conversationId: string,
    toolId: string,
    title: string,
  ) => void;
}

export function ToolCallAppView({
  project_id,
  conversation_id,
  toolId,
  onOpenInWorkspace,
}: ToolCallAppViewProps) {
  const { t } = useTranslation('mcp-apps');
  const fetchKey = `${project_id}\0${conversation_id}\0${toolId}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<ViewState>(
    () => viewOutcomes.get(fetchKey) ?? { status: 'idle' },
  );
  const [retryCount, setRetryCount] = useState(0);
  const [folded, setFolded] = useState(() => foldedViews.has(fetchKey));
  // "Show here" latch: once the user brings the view back inline, the placeholder
  // for the open workspace tab is not shown again.
  const [showInline, setShowInline] = useState(false);
  const host = useThirdPartyAppHost({
    projectId: project_id,
    conversationId: conversation_id,
    toolId,
    title: state.status === 'ready' ? state.view.title : '',
  });
  const workspaceTabId = mcpAppTabId(conversation_id, toolId);
  const workspaceTabOpen = useStore((s) =>
    (s.previewTabsByProject[project_id]?.tabs ?? []).some(
      (tab) => tab.id === workspaceTabId,
    ),
  );

  // Fetch when the element first becomes visible (not on every render).
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setVisible(true);
        observer.disconnect();
      },
      { rootMargin: '256px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const cached = viewOutcomes.get(fetchKey);
    if (cached) {
      setState(cached);
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    void loadViewOutcome(fetchKey, project_id, conversation_id, toolId).then(
      (outcome) => {
        if (!cancelled) setState(outcome);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [visible, retryCount, fetchKey, project_id, conversation_id, toolId]);

  const retry = useCallback(() => {
    viewOutcomes.delete(fetchKey);
    setRetryCount((count) => count + 1);
  }, [fetchKey]);

  const toggleFolded = useCallback(() => {
    setFolded((value) => {
      if (value) foldedViews.delete(fetchKey);
      else foldedViews.add(fetchKey);
      return !value;
    });
  }, [fetchKey]);

  const openInWorkspace = useCallback(() => {
    if (state.status !== 'ready' || !onOpenInWorkspace) return;
    onOpenInWorkspace(conversation_id, toolId, state.view.title);
    // The workspace tab is open in the store once this lands; drop the
    // "Show here" latch so the slot shows the placeholder again.
    setShowInline(false);
  }, [state, onOpenInWorkspace, conversation_id, toolId]);

  let content: React.ReactNode = null;
  if (workspaceTabOpen && !showInline) {
    content = (
      <p
        data-ui="mcp-app-opened-in-workspace"
        className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground"
      >
        {t('view.openedInWorkspace')}
        <button
          type="button"
          data-ui="mcp-app-show-here"
          onClick={() => setShowInline(true)}
          className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('view.showHere')}
        </button>
      </p>
    );
  } else if (state.status === 'ready') {
    content = (
      <div data-ui="mcp-app-inline-view" className="px-2 pb-1.5">
        <div
          data-ui="mcp-app-inline-header"
          className="flex items-center justify-between gap-2 py-1"
        >
          <span
            data-ui="mcp-app-inline-title"
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
          >
            {state.view.title}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-ui="mcp-app-open-in-workspace"
            onClick={openInWorkspace}
          >
            {t('view.openInWorkspace')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-ui="mcp-app-fold-toggle"
            aria-expanded={!folded}
            aria-label={t(folded ? 'view.unfold' : 'view.fold')}
            onClick={toggleFolded}
          >
            {folded ? <ChevronDown /> : <ChevronUp />}
          </Button>
        </div>
        <div
          hidden={folded}
          data-ui="mcp-app-inline-body"
          className={cn(
            'overflow-hidden rounded-md',
            state.view.prefersBorder !== false && 'border border-border',
          )}
        >
          <ThirdPartyAppFrame
            html={state.view.html}
            csp={state.view.csp}
            toolInput={state.view.toolInput}
            toolResult={state.view.toolResult}
            title={state.view.title}
            displayMode="inline"
            onRequestFullscreen={openInWorkspace}
            {...host}
          />
        </div>
      </div>
    );
  } else if (state.status === 'error') {
    content = (
      <p
        data-ui="mcp-app-view-unavailable"
        className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground"
      >
        {t('view.unavailable')}
        <button
          type="button"
          data-ui="mcp-app-view-retry"
          onClick={retry}
          className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('common:retry')}
        </button>
      </p>
    );
  }

  return (
    <div ref={containerRef} data-ui="mcp-app-inline-slot">
      {content}
    </div>
  );
}
