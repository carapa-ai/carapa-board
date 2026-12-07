/**
 * The agent requests a chat page applies through a guard, retained until that
 * page runs. Two events use it: `app_navigate` (see `lib/app-navigation.ts`,
 * the App tab) and `workspace_tab_show` (see
 * `lib/workspace-tab-navigation.ts`, a plugin workspace tab).
 *
 * Both arrive as websocket events that must not act at dispatch time: the chat
 * page applies them inside its leave-preview guard, which only runs while that
 * conversation's page is mounted. So an event is retained per project +
 * conversation — a newer request replaces an older one, the last wins — tagged
 * with the `user_id` the server reported, and drained when that conversation's
 * chat page is shown again. Retention is therefore scoped to the conversation
 * that received the event and to its recipient user, so a different
 * conversation — or another account on the same browser after a logout — never
 * consumes them, and every queue is cleared on logout.
 */

/** The fields every retained agent request carries. */
export interface RetainedAgentEvent {
  project_id: string;
  conversation_id: string;
  request_id: string;
  /** The recipient user; empty when the server reported none. */
  user_id: string;
}

/** The queue key of a project + conversation pair. */
export const retainedKeyOf = (
  projectId: string,
  conversationId: string | null,
): string => `${projectId}\n${conversationId ?? ''}`;

/** A queued request only belongs to the user the server reported; an entry
 *  with no recorded user is deliverable to anyone (defensive default). */
export const belongsTo = (owner: string, userId: string): boolean =>
  !owner || owner === userId;

export interface RetainedAgentEvents<T extends RetainedAgentEvent> {
  /** Remember `event`, replacing the entry of its project + conversation. */
  retain(event: T): void;
  /** The retained event of the conversation, without consuming it. Only the
   *  recipient user's own event is returned. */
  peek(
    projectId: string,
    conversationId: string | null,
    userId?: string,
  ): T | undefined;
  /** Consume the retained event of the conversation (latest wins). Only taken
   *  for the recipient user; a stale entry of another user is dropped instead. */
  take(
    projectId: string,
    conversationId: string | null,
    userId?: string,
  ): T | undefined;
  /** Drop the retained event when the live handler processed it, so returning
   *  to the chat page later does not replay it. */
  discard(
    projectId: string,
    conversationId: string | null,
    requestId: string,
  ): void;
  /** Drop every retained event (tests, session teardown). */
  clear(): void;
}

/** A queue of retained agent requests, latest wins per project + conversation. */
export function createRetainedAgentEvents<
  T extends RetainedAgentEvent,
>(): RetainedAgentEvents<T> {
  const events = new Map<string, T>();
  return {
    retain(event) {
      events.set(retainedKeyOf(event.project_id, event.conversation_id), event);
    },
    peek(projectId, conversationId, userId = '') {
      const event = events.get(retainedKeyOf(projectId, conversationId));
      if (event === undefined || !belongsTo(event.user_id, userId))
        return undefined;
      return event;
    },
    take(projectId, conversationId, userId = '') {
      const key = retainedKeyOf(projectId, conversationId);
      const event = events.get(key);
      if (event === undefined) return undefined;
      events.delete(key);
      if (!belongsTo(event.user_id, userId)) return undefined;
      return event;
    },
    discard(projectId, conversationId, requestId) {
      const key = retainedKeyOf(projectId, conversationId);
      const event = events.get(key);
      if (event !== undefined && event.request_id === requestId)
        events.delete(key);
    },
    clear() {
      events.clear();
    },
  };
}
