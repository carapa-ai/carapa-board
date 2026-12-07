/**
 * Handing a view of the project to the user who is chatting with the agent.
 *
 * Two agent tools do this: `show_in_app` (points the App workspace tab at a URL)
 * and `showWorkspaceTab` (opens a plugin workspace tab through the
 * `workspace_tab_show` event). Both need the same answer to "who is
 * asking, and which user should see it": the conversation that is calling, a
 * refusal when there is none (task runs, objective runs and cronjobs have no
 * conversation), and the single user the event goes to. That resolution lives
 * here so the two tools cannot drift apart.
 *
 * Delivery is user-scoped: `shouldSendToUser` in `src/ws-events.ts` sends an
 * event with a `user_id` only to that user, never to other project members and
 * not even to admins.
 */
import {
  getActiveRunById,
  getActiveRunForConversation,
  getConversation,
} from '../../db.js';
import type { Conversation } from '../chat/db-chats.js';
import { getProjectOwnerUserId } from '../knowledge/db-kb.js';
import type { ActiveRun } from '../kanban/execution/types.js';
import { broadcast, type WsEvent } from '../../ws-events.js';

/** Collaborators the resolution needs; injectable for tests. */
export interface ShowUserTargetDeps {
  getRun: (
    runId: string,
  ) => Promise<
    Pick<ActiveRun, 'triggeredByUserId' | 'triggerSource'> | undefined
  >;
  getActiveRunForConversation: (
    conversationId: string,
  ) => Promise<ActiveRun | undefined>;
  getConversation: (
    conversationId: string,
  ) => Promise<Conversation | undefined>;
  getProjectOwnerUserId: (folder: string) => Promise<string | null>;
}

/** The default collaborators; wrapped so an import cycle cannot see `undefined`. */
export const defaultShowUserTargetDeps: ShowUserTargetDeps = {
  getRun: (runId) => getActiveRunById(runId),
  getActiveRunForConversation: (conversationId) =>
    getActiveRunForConversation(conversationId),
  getConversation: (conversationId) => getConversation(conversationId),
  getProjectOwnerUserId: (folder) => getProjectOwnerUserId(folder),
};

export interface ShowUserTargetRequest {
  /** The caller's project folder (`ctx.group_folder`). */
  group_folder: string;
  /** `ctx.conversation_id`: the calling run's own conversation, when known. */
  context_conversation_id?: string;
  /** `ctx.run_id`. */
  run_id?: string;
  /** The `conversation_id` the agent passed, from its AGENT_CONTEXT line. */
  conversation_id?: string;
  /** The calling tool's name, used in the "needs a chat conversation" error. */
  tool_name: string;
  /** What is being shown, named in the cronjob and recipient errors. */
  target: string;
  /**
   * The caller's own refusal, raised after the conversation id is known and
   * before the conversation is read: `show_in_app` checks its App tab URL and
   * the URL rules here, which keeps its error order unchanged.
   */
  check_target?: () => Promise<void>;
}

/**
 * The conversation that is calling and the one user to send to. Throws an
 * `Error` whose message starts with the refusal code (`no_conversation`,
 * `no_recipient`); callers turn it into a tool error or a thrown error.
 */
export async function resolveShowUserTarget(
  deps: ShowUserTargetDeps,
  request: ShowUserTargetRequest,
): Promise<{ conversationId: string; userId: string }> {
  // A sandbox chat agent reaches the board through the api-relay, whose
  // token carries no conversation id, so it names its conversation from
  // the AGENT_CONTEXT line instead.
  const conversationId =
    request.context_conversation_id || request.conversation_id;
  if (!conversationId) {
    throw new Error(
      `no_conversation: ${request.tool_name} needs a chat conversation; task runs, objective runs and cronjobs have none — a chat agent should pass conversation_id from its AGENT_CONTEXT line`,
    );
  }
  await request.check_target?.();
  const conversation = await deps.getConversation(conversationId);
  if (
    !conversation ||
    conversation.group_folder !== request.group_folder ||
    conversation.objective_id
  ) {
    throw new Error(
      'no_conversation: the calling run has no conversation in this project',
    );
  }
  let run: Pick<ActiveRun, 'triggeredByUserId' | 'triggerSource'> | undefined;
  if (request.context_conversation_id) {
    run = request.run_id ? await deps.getRun(request.run_id) : undefined;
  } else {
    // The id came from the agent's input: require a running agent for
    // that conversation in this project before trusting it.
    const activeRun = await deps.getActiveRunForConversation(conversationId);
    if (!activeRun || activeRun.group_folder !== request.group_folder) {
      throw new Error(
        `no_conversation: conversation ${conversationId} has no running agent in this project`,
      );
    }
    run = activeRun;
  }
  if (run?.triggerSource === 'schedule') {
    throw new Error(
      `no_conversation: cronjob runs have no conversation whose ${request.target} could be shown`,
    );
  }
  // The triggering user of the calling run, else the conversation's owner.
  const userId =
    run?.triggeredByUserId ??
    conversation.ownerUserId ??
    (await deps.getProjectOwnerUserId(request.group_folder));
  if (!userId) {
    throw new Error(
      `no_recipient: could not resolve the user whose ${request.target} to navigate`,
    );
  }
  return { conversationId, userId };
}

/** Upper bound of a workspace tab id (`PluginWorkspaceTab.id`). */
export const SHOW_WORKSPACE_TAB_MAX_TAB_CHARS = 64;

/** Upper bound of the serialized `params` object of a workspace tab show. */
export const SHOW_WORKSPACE_TAB_MAX_PARAMS_BYTES = 4096;

export interface ShowWorkspaceTabInput {
  /** The tab to show: a `PluginWorkspaceTab.id` of that project. */
  tab: string;
  /** What the tab should show; a plain JSON object, passed to the tab as-is. */
  params?: Record<string, unknown>;
  /** The `conversation_id` the agent passed, from its AGENT_CONTEXT line. */
  conversation_id?: string;
  /** The calling tool's name, used in the "needs a chat conversation" error. */
  tool_name?: string;
  /** What is being shown, named in the cronjob and recipient errors. */
  target?: string;
}

export interface ShowWorkspaceTabResult {
  conversationId: string;
  userId: string;
  requestId: string;
}

export type ShowWorkspaceTabDeps = ShowUserTargetDeps & {
  broadcast: (event: WsEvent) => void;
};

export const defaultShowWorkspaceTabDeps: ShowWorkspaceTabDeps = {
  ...defaultShowUserTargetDeps,
  broadcast,
};

/**
 * Ask the user's board to open a workspace tab of this project, through
 * `workspace_tab_show`. The event goes only to the resolved user and is
 * retained per project + conversation, so the tab opens when they open that
 * chat page even if it is not open now. The UI applies it inside its
 * leave-preview guard and ignores a tab id it does not know.
 */
export async function showWorkspaceTab(
  context: {
    group_folder: string;
    conversation_id?: string;
    run_id?: string;
  },
  input: ShowWorkspaceTabInput,
  deps: ShowWorkspaceTabDeps = defaultShowWorkspaceTabDeps,
): Promise<ShowWorkspaceTabResult> {
  const tab = input.tab;
  if (
    typeof tab !== 'string' ||
    !tab.trim() ||
    tab.length > SHOW_WORKSPACE_TAB_MAX_TAB_CHARS
  ) {
    throw new Error(
      `invalid_tab: tab must be a non-empty string of at most ${SHOW_WORKSPACE_TAB_MAX_TAB_CHARS} characters`,
    );
  }
  const given = input.params ?? {};
  if (typeof given !== 'object' || Array.isArray(given) || given === null) {
    throw new Error('invalid_params: params must be a plain JSON object');
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(given);
  } catch {
    throw new Error(
      'invalid_params: params must be plain JSON (no cycles, functions or bigint)',
    );
  }
  if (
    serialized === undefined ||
    new TextEncoder().encode(serialized).length >
      SHOW_WORKSPACE_TAB_MAX_PARAMS_BYTES
  ) {
    throw new Error(
      `params_too_large: params must serialize to at most ${SHOW_WORKSPACE_TAB_MAX_PARAMS_BYTES} bytes`,
    );
  }
  // Re-parsed from the serialized text, so what the tab receives is plain JSON
  // whatever `toJSON` the input carried; a value that does not serialize back to
  // an object is refused rather than broadcast.
  const params: unknown = JSON.parse(serialized);
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new Error('invalid_params: params must serialize to a JSON object');
  }
  const { conversationId, userId } = await resolveShowUserTarget(deps, {
    group_folder: context.group_folder,
    context_conversation_id: context.conversation_id,
    run_id: context.run_id,
    conversation_id: input.conversation_id,
    tool_name: input.tool_name || 'workspace_tab_show',
    target: input.target || 'workspace tab',
  });
  const requestId = crypto.randomUUID();
  deps.broadcast({
    type: 'workspace_tab_show',
    payload: {
      project_id: context.group_folder,
      conversation_id: conversationId,
      user_id: userId,
      request_id: requestId,
      tab,
      params,
    },
  });
  return { conversationId, userId, requestId };
}
