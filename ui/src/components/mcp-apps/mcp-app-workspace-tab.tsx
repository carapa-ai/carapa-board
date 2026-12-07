import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { fetchToolCallMcpApp } from '@/lib/api';
import { ThirdPartyAppFrame } from './third-party-app-frame';
import { useThirdPartyAppHost } from './use-third-party-app-host';

/**
 * Workspace tab (`kind: 'mcp-app'`) hosting one tool call's third-party MCP App
 * view. It fetches the same conversation route as the inline view and renders
 * the same isolated frame at the tab's full height (`containerDimensions.height`
 * measured with a ResizeObserver), with
 * `displayMode: 'fullscreen'`. An iframe cannot be moved without reloading, so
 * the view starts again here with the same tool input and result.
 */

/** Smallest height reported to the view, so the frame stays usable on short panes. */
const MIN_CONTAINER_HEIGHT = 200;

export function McpAppWorkspaceTab({
  project_id,
  conversation_id,
  toolId,
  active,
}: {
  project_id: string;
  conversation_id: string;
  toolId: string;
  /** True while the pane is visible and shows this tab's own conversation. */
  active: boolean;
}) {
  const { t } = useTranslation('mcp-apps');
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['tool-call-mcp-app', project_id, conversation_id, toolId],
    queryFn: () => fetchToolCallMcpApp(project_id, conversation_id, toolId),
    retry: false,
  });
  const host = useThirdPartyAppHost({
    projectId: project_id,
    conversationId: conversation_id,
    toolId,
    title: data?.title ?? '',
    contextActive: active,
  });
  // The container fills the tab's height and never scrolls itself; its current
  // pixel height is passed to the frame as a fixed containerDimensions height.
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState<number | undefined>(
    undefined,
  );
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const height = Math.round(element.getBoundingClientRect().height);
      setContainerHeight(Math.max(MIN_CONTAINER_HEIGHT, height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  let body: React.ReactNode;
  if (error) {
    body = (
      <p
        data-ui="mcp-app-workspace-tab-error"
        className="flex items-center gap-2 p-4 text-xs text-muted-foreground"
      >
        {t('view.unavailable')}
        <button
          type="button"
          data-ui="mcp-app-view-retry"
          onClick={() => void refetch()}
          className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('common:retry')}
        </button>
      </p>
    );
  } else if (isPending || !data) {
    body = (
      <p
        data-ui="mcp-app-workspace-tab-loading"
        className="p-4 text-xs text-muted-foreground"
      >
        {t('common:loading')}
      </p>
    );
  } else {
    body = (
      <ThirdPartyAppFrame
        html={data.html}
        csp={data.csp}
        toolInput={data.toolInput}
        toolResult={data.toolResult}
        title={data.title}
        displayMode="fullscreen"
        containerHeight={containerHeight}
        {...host}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      data-ui="mcp-app-workspace-tab"
      className="h-full w-full overflow-hidden"
    >
      {body}
    </div>
  );
}
