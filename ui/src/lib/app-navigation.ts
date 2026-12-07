/**
 * Client side of the `app_navigate` websocket event: an agent pointed the
 * project's App tab at a URL of its published app (see `show_in_app`).
 *
 * The event is turned into a window event (`APP_NAVIGATE_EVENT`) and, in
 * module scope, retained per project + conversation (latest wins), tagged
 * with the `user_id` the server reported, so it survives while no chat page is
 * mounted (the user is on the Kanban, objectives, another project or
 * settings): when that conversation's chat page is shown again it drains the
 * retained event and applies it through its guarded handling (`showInAppTab`:
 * the leave-preview guard, revealing the App tab and calling
 * `requestAppTabNavigation`), so an event never navigates a mounted frame
 * before that guard ran. The mounted App tab frame subscribes with
 * `subscribeAppTabNavigation`; when no frame is mounted (the panel was
 * closed), the latest request is remembered so the frame can be created with
 * it as its first document. The retention rules — scoped to the conversation
 * that received the event and to its recipient user, cleared on logout, last
 * request wins — are in `lib/retained-agent-events.ts`. The URL is validated
 * against the publication before any navigation. A newer request replaces an
 * older one: the last one wins, there is no rate limit.
 */
import {
  belongsTo,
  createRetainedAgentEvents,
  retainedKeyOf,
} from './retained-agent-events';

export const APP_NAVIGATE_EVENT = 'carapa:app-navigate';

export interface AppNavigatePayload {
  project_id: string;
  conversation_id: string;
  url: string;
  request_id: string;
  user_id: string;
}

type AppTabNavigationListener = (url: string) => void;

/** The frame-level pending navigation per conversation: the URL and the
 *  recipient user it was requested for. */
interface PendingAppTabNavigation {
  url: string;
  user_id: string;
}

const pendingByConversation = new Map<string, PendingAppTabNavigation>();
const listenersByConversation = new Map<
  string,
  Set<AppTabNavigationListener>
>();
// The retained `app_navigate` events per project + conversation (latest
// wins), so an event that arrives while no chat page is mounted is still
// delivered when that conversation's chat page is shown again.
const pendingEvents = createRetainedAgentEvents<AppNavigatePayload>();

function normalizeAppNavigatePayload(
  payload: unknown,
): AppNavigatePayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return null;
  const record = payload as Record<string, unknown>;
  if (
    typeof record.project_id !== 'string' ||
    typeof record.conversation_id !== 'string' ||
    typeof record.url !== 'string'
  )
    return null;
  return {
    project_id: record.project_id,
    conversation_id: record.conversation_id,
    url: record.url,
    request_id: typeof record.request_id === 'string' ? record.request_id : '',
    user_id: typeof record.user_id === 'string' ? record.user_id : '',
  };
}

/**
 * Re-dispatch an `app_navigate` websocket event as a window event. The event
 * is also retained (latest per project + conversation, tagged with its
 * `user_id`), so it is not lost while no chat page of that conversation is
 * mounted; the chat page that shows the conversation applies it through its
 * guarded handling (`showInAppTab`) — live via the window event, or on mount
 * by draining the retained event — which requests the frame-level navigation
 * only after the leave-preview guard allowed it. The URL is validated against
 * the publication before any navigation.
 */
export function dispatchAppNavigateEvent(payload: unknown): void {
  const normalized = normalizeAppNavigatePayload(payload);
  if (normalized) {
    pendingEvents.retain(normalized);
  }
  window.dispatchEvent(
    new CustomEvent<AppNavigatePayload>(APP_NAVIGATE_EVENT, {
      detail: payload as AppNavigatePayload,
    }),
  );
}

/** The retained `app_navigate` event of the conversation, without consuming it.
 *  Only the recipient user's own event is returned. */
export function peekPendingAppNavigateEvent(
  projectId: string,
  conversationId: string | null,
  userId = '',
): AppNavigatePayload | undefined {
  return pendingEvents.peek(projectId, conversationId, userId);
}

/** Consume the retained `app_navigate` event of the conversation (latest
 *  wins). Only taken for the recipient user; a stale entry of another user is
 *  dropped instead. */
export function takePendingAppNavigateEvent(
  projectId: string,
  conversationId: string | null,
  userId = '',
): AppNavigatePayload | undefined {
  return pendingEvents.take(projectId, conversationId, userId);
}

/** Drop the retained event when the live handler processed it, so returning
 *  to the chat page later does not replay it. */
export function discardAppNavigateEvent(
  projectId: string,
  conversationId: string | null,
  requestId: string,
): void {
  pendingEvents.discard(projectId, conversationId, requestId);
}

/** Drop every retained event (tests, session teardown). */
export function clearPendingAppNavigateEvents(): void {
  pendingEvents.clear();
}

/**
 * Ask the App tab frame of the conversation to navigate to `url` (already
 * checked against the publication), on behalf of `userId`. Delivered to
 * mounted frames at once; when no frame is mounted (the panel was closed),
 * remembered — tagged with the recipient — as the frame's first document.
 */
export function requestAppTabNavigation(
  projectId: string,
  conversationId: string | null,
  url: string,
  userId = '',
): void {
  const key = retainedKeyOf(projectId, conversationId);
  const listeners = listenersByConversation.get(key);
  if (listeners && listeners.size > 0) {
    for (const listener of [...listeners]) listener(url);
    return;
  }
  pendingByConversation.set(key, { url, user_id: userId });
}

/** The navigation waiting for a frame that is not mounted yet, without
 *  consuming it. Only the recipient user's own navigation is returned. */
export function peekPendingAppTabNavigation(
  projectId: string,
  conversationId: string | null,
  userId = '',
): string | undefined {
  const pending = pendingByConversation.get(
    retainedKeyOf(projectId, conversationId),
  );
  if (pending === undefined || !belongsTo(pending.user_id, userId))
    return undefined;
  return pending.url;
}

/** Consume the navigation waiting for a frame that is not mounted yet. Only
 *  taken for the recipient user; a stale entry of another user is dropped. */
export function takePendingAppTabNavigation(
  projectId: string,
  conversationId: string | null,
  userId = '',
): string | undefined {
  const key = retainedKeyOf(projectId, conversationId);
  const pending = pendingByConversation.get(key);
  if (pending === undefined) return undefined;
  pendingByConversation.delete(key);
  if (!belongsTo(pending.user_id, userId)) return undefined;
  return pending.url;
}

/** Drop every queued frame navigation (tests, session teardown). */
export function clearPendingAppTabNavigations(): void {
  pendingByConversation.clear();
}

/**
 * Subscribe the App tab frame of the conversation to navigation requests. A
 * request that arrived while no frame was mounted is delivered (and consumed)
 * on subscribe — only one that belongs to `userId`. Returns the unsubscribe
 * function.
 */
export function subscribeAppTabNavigation(
  projectId: string,
  conversationId: string | null,
  listener: AppTabNavigationListener,
  userId = '',
): () => void {
  const key = retainedKeyOf(projectId, conversationId);
  let listeners = listenersByConversation.get(key);
  if (!listeners) {
    listeners = new Set();
    listenersByConversation.set(key, listeners);
  }
  listeners.add(listener);
  const pending = takePendingAppTabNavigation(
    projectId,
    conversationId,
    userId,
  );
  if (pending !== undefined) listener(pending);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) listenersByConversation.delete(key);
  };
}
