import { useCallback, useEffect } from 'react';
import { callToolCallMcpAppTool } from '@/lib/api';
import { insertIntoComposer } from '@/lib/composer-insert';
import { publishWorkspaceViewContext } from '@/lib/workspace-view-context';
import type { WorkspaceViewContextFields } from '@/types';
import type { ThirdPartyAppFrameProps } from './third-party-app-frame';

/** Reserved workspace-view-context source of third-party MCP App views. */
const MCP_APP_CONTEXT_SOURCE = 'mcp-app';
/** Longest chip label, like the App tab's. */
const MAX_LABEL_LENGTH = 80;

/**
 * The host methods of one tool call's third-party view, as frame props: tool
 * calls through the board route (inline and tab), `ui/message` into the
 * composer draft (inline and tab), and, for the workspace tab only,
 * `ui/update-model-context` as the composer's workspace view context chip.
 *
 * `contextActive` is undefined for an inline view (no context handler, so the
 * frame answers -32601). In the tab it is true while the tab is the visible
 * one of the conversation it belongs to; the published context is cleared when
 * that stops being true and on unmount.
 */
export function useThirdPartyAppHost({
  projectId,
  conversationId,
  toolId,
  title,
  contextActive,
}: {
  projectId: string;
  conversationId: string;
  toolId: string;
  title: string;
  contextActive?: boolean;
}): Pick<
  ThirdPartyAppFrameProps,
  'onCallTool' | 'onInsertMessage' | 'onUpdateModelContext'
> {
  const onCallTool = useCallback<
    NonNullable<ThirdPartyAppFrameProps['onCallTool']>
  >(
    (name, args) =>
      callToolCallMcpAppTool(projectId, conversationId, toolId, name, args),
    [projectId, conversationId, toolId],
  );
  const onInsertMessage = useCallback(
    (text: string) => insertIntoComposer(conversationId, text),
    [conversationId],
  );
  const onUpdateModelContext = useCallback(
    (fields: WorkspaceViewContextFields | null) => {
      if (!fields) {
        publishWorkspaceViewContext(MCP_APP_CONTEXT_SOURCE, null);
        return;
      }
      publishWorkspaceViewContext(MCP_APP_CONTEXT_SOURCE, {
        conversationId,
        label: title.slice(0, MAX_LABEL_LENGTH),
        fields,
      });
    },
    [conversationId, title],
  );
  useEffect(() => {
    if (contextActive === undefined) return;
    const clear = () =>
      publishWorkspaceViewContext(MCP_APP_CONTEXT_SOURCE, null);
    clear();
    return clear;
  }, [contextActive, conversationId, toolId]);
  return {
    onCallTool,
    onInsertMessage,
    onUpdateModelContext: contextActive ? onUpdateModelContext : undefined,
  };
}
