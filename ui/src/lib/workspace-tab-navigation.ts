/**
 * Client side of the `workspace_tab_show` websocket event: an agent asked the
 * user's board to open a workspace tab of the project (through the host helper
 * `showWorkspaceTab`).
 *
 * The event carries a plugin tab id and a plain JSON `params` object; which tab
 * it names and what its params mean is the plugin's business, so this module
 * only carries it. Like `app_navigate`, the event is turned into a window
 * event (`WORKSPACE_TAB_SHOW_EVENT`) and retained per project + conversation
 * (`lib/retained-agent-events.ts`), so it survives while no chat page of that
 * conversation is mounted. The chat page applies it inside its leave-preview
 * guard — revealing the workspace panel and selecting the tab — and ignores a
 * tab it does not know or cannot show. A tab that is already open follows the
 * request itself, through its `onShowRequest`.
 */
import {
  createRetainedAgentEvents,
  retainedKeyOf,
} from './retained-agent-events';

export const WORKSPACE_TAB_SHOW_EVENT = 'carapa:workspace-tab-show';

export interface WorkspaceTabShowPayload {
  project_id: string;
  conversation_id: string;
  /** A `PluginWorkspaceTab.id` of that project. */
  tab: string;
  params: Record<string, unknown>;
  request_id: string;
  user_id: string;
}

const pendingEvents = createRetainedAgentEvents<WorkspaceTabShowPayload>();

function normalizeWorkspaceTabShowPayload(
  payload: unknown,
): WorkspaceTabShowPayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return null;
  const record = payload as Record<string, unknown>;
  if (
    typeof record.project_id !== 'string' ||
    typeof record.conversation_id !== 'string' ||
    typeof record.tab !== 'string' ||
    !record.params ||
    typeof record.params !== 'object' ||
    Array.isArray(record.params)
  )
    return null;
  return {
    project_id: record.project_id,
    conversation_id: record.conversation_id,
    tab: record.tab,
    params: record.params as Record<string, unknown>,
    request_id: typeof record.request_id === 'string' ? record.request_id : '',
    user_id: typeof record.user_id === 'string' ? record.user_id : '',
  };
}

/**
 * Re-dispatch a `workspace_tab_show` websocket event as a window event. The
 * event is also retained (latest per project + conversation, tagged with its
 * `user_id`), so it is not lost while no chat page of that conversation is
 * mounted; the chat page that shows the conversation applies it through its
 * guarded handling, and the named tab receives `params` through its
 * `onShowRequest`.
 */
export function dispatchWorkspaceTabShowEvent(payload: unknown): void {
  const normalized = normalizeWorkspaceTabShowPayload(payload);
  if (normalized) {
    pendingEvents.retain(normalized);
  }
  window.dispatchEvent(
    new CustomEvent<WorkspaceTabShowPayload>(WORKSPACE_TAB_SHOW_EVENT, {
      detail: payload as WorkspaceTabShowPayload,
    }),
  );
}

/** Consume the retained event of the conversation (latest wins). Only taken
 *  for the recipient user; a stale entry of another user is dropped instead. */
export function takePendingWorkspaceTabShowEvent(
  projectId: string,
  conversationId: string | null,
  userId = '',
): WorkspaceTabShowPayload | undefined {
  return pendingEvents.take(projectId, conversationId, userId);
}

/** Drop the retained event when the live handler processed it, so returning
 *  to the chat page later does not replay it. */
export function discardWorkspaceTabShowEvent(
  projectId: string,
  conversationId: string | null,
  requestId: string,
): void {
  pendingEvents.discard(projectId, conversationId, requestId);
}

/** Drop every retained event (tests, session teardown). */
export function clearPendingWorkspaceTabShowEvents(): void {
  pendingEvents.clear();
}
