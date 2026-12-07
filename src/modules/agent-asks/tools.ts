import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ASSISTANT_NAME } from '../../config.js';
import {
  createConversation,
  createObjectiveConversation,
  getActiveRunById,
  getConversation,
  getProjectAccess,
  getUserById,
  saveChatMessage,
  setConversationRuntimeSelection,
  updateConversation,
  updateConversationPreview,
  upsertConversationMember,
} from '../../db.js';
import { hasPermission } from '../../mcp/auth.js';
import { getGroupByFolder } from '../../state-manager.js';
import { isOwnedByOtherUser } from '../../lib/project-ownership.js';
import {
  isAutoSelection,
  resolveRuntimeSelection,
  validateRuntimeSelection,
} from '../../lib/chat-agents.js';
import {
  assertRuntimeAllowed,
  crossProjectReadAllowed,
} from '../../lib/privacy-policy.js';
import { MAX_LEN } from '../../routes/_helpers.js';
import { mimetypeForPath } from '../../lib/file-content.js';
import { logger } from '../../logger.js';
import type { RegisteredGroup } from '../../types.js';
import { presentAccountIdentity } from '../account/profile.js';
import {
  MAX_HANDOFF_FILES,
  handoffFilesSchema,
  readHandoffFiles,
} from '../chat/artifact-handoff.js';
import {
  beginChatSteeringDelivery,
  completeChatSteeringDelivery,
  ConversationWorktreeTransitionInProgressError,
} from '../chat/db-chats.js';
import type { ChatMessage, ChatMessageAttachment } from '../chat/types.js';
import {
  attachedFilesBlock,
  discardStoredUploads,
  storeProjectUpload,
  type StoredUpload,
} from '../chat/upload-storage.js';
import { isSafeWorktreeBranch } from '../chat/worktree-branch.js';
import { userMayPostInConversation } from '../knowledge/db-kb.js';
import { chatEventScope } from '../chat/conversation-scope.js';
import type { StartConversationTurnInput } from '../push/form-response-router.js';
import { getObjective } from '../objectives/db-objectives.js';
import { broadcast } from '../../ws-events.js';
import { serialize } from '../../lib/serial-queue.js';
import type { ToolDefinition } from '../tools/types.js';
import {
  AgentAskPendingError,
  failPendingAgentAsk,
  getPendingAskOnConversation,
  hasPendingInboundAsk,
  insertAgentAsk,
  isAgentAskTarget,
  type AgentAskRow,
} from './db-agent-asks.js';

const TITLE_FROM_PROMPT_CHARS = 80;
// No look-ahead: MCP clients written in Go (Antigravity CLI) reject RE2-incompatible schema patterns.
const CALLER_NAME_PATTERN = /^[A-Za-z0-9 ._-]*[A-Za-z0-9._-][A-Za-z0-9 ._-]*$/;

const inputSchema = {
  project_id: z.string().min(1).describe('Target project ID (folder).'),
  prompt: z
    .string()
    .min(1)
    .max(MAX_LEN.message)
    .describe('The message for the target project chat agent.'),
  title: z
    .string()
    .max(120)
    .optional()
    .describe(
      'Title of a new conversation. Defaults to the start of the prompt. Ignored with conversation_id.',
    ),
  caller_name: z
    .string()
    .min(1)
    .max(40)
    .regex(CALLER_NAME_PATTERN)
    .optional()
    .describe(`Name shown as the author. Defaults to "${ASSISTANT_NAME}".`),
  objective_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Address the chat agent of this objective of the target project, in the objective's normal chat, instead of the project chat.",
    ),
  conversation_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Continue this conversation instead of a new one; the owner must be able to post in it (with objective_id: its chat). A pending ask from you is a follow-up (delivery "steered" if the running turn accepts it, else "queued"); other pending asks and non-ask turns are refused.',
    ),
  reply_to_objective_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Objective of the calling project that receives the answer. Use it only when the call has no conversation: a chat agent passes reply_to_conversation_id instead.',
    ),
  reply_to_conversation_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Conversation of the calling project that receives the answer. A chat agent passes the conversation_id from its AGENT_CONTEXT. It must be a conversation of the calling project, owned by your human owner, with your turn running. Ignored when the call already carries its conversation.',
    ),
  files: handoffFilesSchema(
    `Your artifacts files to hand over (max ${MAX_HANDOFF_FILES}, 25 MB each, 50 MB total), as artifacts/<path> or the absolute container path; the board copies them to the target project. An uploaded file is artifacts/upload/<conversation-id>/<file>; copy others into artifacts/ first.`,
  ),
  runtime_selection: z
    .object({
      harnessId: z.string(),
      modelId: z.string(),
      reasoning: z.string().optional(),
    })
    .optional()
    .describe(
      "Harness and model the NEW conversation runs on, for the asked turn and every later turn. Applies only to new conversations, so it is refused with conversation_id. Allowed values are the target project's configured chat runtimes; Auto is refused. Omit it to use the target project's default.",
    ),
  use_worktree: z
    .boolean()
    .optional()
    .describe(
      "Start the new conversation in a chat worktree of the target project's repository (worktree checkout mode only). Not with conversation_id or objective_id.",
    ),
  branch: z
    .string()
    .optional()
    .describe(
      "With use_worktree: bind to this branch's worktree (created if missing). Default: a new chat-<conversation id> branch.",
    ),
};

function attachmentType(mimetype: string): ChatMessageAttachment['type'] {
  const kind = mimetype.split('/')[0];
  return kind === 'image' || kind === 'audio' || kind === 'video'
    ? kind
    : 'document';
}

export interface AgentAskCallContext {
  group_folder: string;
  task_id?: string;
  conversation_id?: string;
  run_id?: string;
  permissions?: Record<string, string[]>;
  kind?: string;
}

export interface AgentAskAuthorization {
  caller: RegisteredGroup;
  target: RegisteredGroup;
  ownerUserId: string;
  ownerName: string;
  /** The calling conversation, when it belongs to the calling project. */
  callerConversationId: string | null;
  /** The reply objective, when it belongs to the calling project. */
  callerObjectiveId: string | null;
}

export interface AgentAskAuthorizeOptions {
  replyToObjectiveId?: string;
  /** Caller-named reply conversation, used when the token carries none. */
  replyToConversationId?: string;
  /** Whether a turn runs on the conversation; a missing check refuses. */
  isConversationBusy?: (
    groupFolder: string,
    conversationId: string,
  ) => Promise<boolean>;
}

/**
 * Every caller and loop guard for an agent-to-agent ask, in order. Throws a
 * refusal message and has no side effects.
 */
export async function authorizeAgentAsk(
  context: AgentAskCallContext,
  targetFolder: string,
  options: AgentAskAuthorizeOptions = {},
): Promise<AgentAskAuthorization> {
  // 1. Token kind
  if (context.task_id) {
    throw new Error('ask_project_agent is not available to task runs');
  }
  if (context.kind === 'oauth') {
    throw new Error('ask_project_agent is not available to OAuth grants');
  }

  // 2. Caller restriction, from the registered groups only
  const caller = getGroupByFolder(context.group_folder);
  const target = getGroupByFolder(targetFolder);
  const callerIsUserMain = !!caller?.is_main && !!caller.user_id;
  const callerIsParentOfTarget =
    caller?.settings?.isParent === true &&
    !!target &&
    target.parentId === caller.folder;
  if (!caller || (!callerIsUserMain && !callerIsParentOfTarget)) {
    throw new Error(
      'Unauthorized: only a per-user main project, or a parent project asking its direct child, may ask another project',
    );
  }

  // 3. Reach and state
  if (!target) throw new Error(`Project "${targetFolder}" not found`);
  if (target.folder === caller.folder) {
    throw new Error('A project cannot ask itself');
  }
  if (!hasPermission(context.permissions, target.folder, 'chat:write')) {
    throw new Error(
      `Unauthorized: missing "chat:write" permission for project "${target.folder}"`,
    );
  }
  if (!(target.settings?.enabledModes ?? ['kanban', 'chat']).includes('chat')) {
    throw new Error(`Chat is disabled in project "${target.folder}"`);
  }
  const targetStatus = target.settings?.status ?? 'running';
  if (targetStatus === 'paused' || targetStatus === 'stopped') {
    throw new Error(`Project "${target.folder}" is ${targetStatus}`);
  }

  // The prompt leaves the caller's project: a strict caller may only send to a strict target.
  if (!crossProjectReadAllowed(caller.folder, target.folder, 'agent')) {
    throw new Error(
      `Privacy mode of project "${caller.folder}" does not allow sending content to project "${target.folder}"`,
    );
  }

  // 4. Human owner
  const run = context.run_id ? await getActiveRunById(context.run_id) : null;
  const callerConversation = context.conversation_id
    ? await getConversation(context.conversation_id)
    : undefined;
  const ownerUserId =
    run?.triggeredByUserId ??
    callerConversation?.ownerUserId ??
    caller.user_id ??
    null;
  if (!ownerUserId) {
    throw new Error('No human owner could be determined for this ask');
  }
  const owner = await getUserById(ownerUserId);
  if (!owner || owner.disabled) {
    throw new Error('The human owner of this ask is not an active user');
  }
  // Admins skip the check only for an ownerless target; a project owned by
  // another user needs explicit access like any user.
  if (
    owner.role !== 'admin' ||
    isOwnedByOtherUser(ownerUserId, target.folder)
  ) {
    const access = await getProjectAccess(ownerUserId, target.folder);
    if (
      access?.kind !== 'explicit' ||
      (access.level !== 'owner' && access.level !== 'editor')
    ) {
      throw new Error(
        `The human owner of this ask has no editor access to project "${target.folder}"`,
      );
    }
  }

  // 5. Reply destination
  let callerConversationId =
    callerConversation?.group_folder === caller.folder
      ? callerConversation.id
      : null;
  // A relay token carries no conversation, so the calling chat names itself.
  // The id comes from the caller: it must be a running chat of the calling
  // project and of the ask owner.
  if (!callerConversationId && options.replyToConversationId) {
    const named = await getConversation(options.replyToConversationId);
    const label = `reply_to_conversation_id "${options.replyToConversationId}"`;
    if (!named) throw new Error(`${label}: conversation not found`);
    if (named.group_folder !== caller.folder) {
      throw new Error(
        `${label}: not a conversation of the calling project "${caller.folder}"`,
      );
    }
    if (!named.ownerUserId || named.ownerUserId !== ownerUserId) {
      throw new Error(`${label}: not owned by the human owner of this ask`);
    }
    if (!(await options.isConversationBusy?.(caller.folder, named.id))) {
      throw new Error(`${label}: the conversation has no turn in progress`);
    }
    callerConversationId = named.id;
  }
  const objective = options.replyToObjectiveId
    ? await getObjective(options.replyToObjectiveId)
    : undefined;
  // Only an objective of the calling project is stored as a destination.
  const callerObjectiveId =
    objective?.project_id === caller.folder ? objective.id : null;
  if (!callerConversationId) {
    if (!callerObjectiveId) {
      throw new Error(
        'No reply destination: call from a conversation of the calling project, pass reply_to_conversation_id of a running one, or pass reply_to_objective_id of one of its objectives',
      );
    }
  }

  // 6. Hop limit 1
  for (const conversationId of new Set([
    context.conversation_id,
    run?.conversation_id,
    callerConversationId,
  ])) {
    if (conversationId && (await isAgentAskTarget(conversationId))) {
      throw new Error(
        'An agent that was asked by another agent cannot ask further projects',
      );
    }
  }

  // 7. Context-less loop guard
  if (
    !context.conversation_id &&
    !context.run_id &&
    (await hasPendingInboundAsk(caller.folder))
  ) {
    throw new Error(
      'This project has a pending ask from another project; it cannot ask further projects until that is settled',
    );
  }

  return {
    caller,
    target,
    ownerUserId,
    ownerName: (await presentAccountIdentity(owner)).name,
    callerConversationId,
    callerObjectiveId,
  };
}

export interface AskProjectAgentDeps {
  startTurn: (
    input: StartConversationTurnInput,
  ) => Promise<'started' | 'queued'>;
  now: () => number;
  /** Whether a turn runs on, or holds the execution lease of, the conversation. */
  isConversationBusy: (
    groupFolder: string,
    conversationId: string,
  ) => Promise<boolean>;
  /** Whether the conversation's current turn (run or lease) is `askId`'s own. */
  isAskTurnRunning: (
    groupFolder: string,
    conversationId: string,
    askId: string,
  ) => Promise<boolean>;
  /**
   * Steer `text` into the running turn that executes `askId`, through the
   * existing chat steering path. Never targets another turn; false when no
   * such run is live or the harness refuses.
   */
  steerAskTurn: (
    groupFolder: string,
    conversationId: string,
    askId: string,
    text: string,
  ) => Promise<boolean>;
}

// Loaded lazily: the router sits in an import cycle with the tool registry.
const defaultDeps: AskProjectAgentDeps = {
  startTurn: async (input) =>
    (
      await import('../push/form-response-router.js')
    ).startConversationTurnForMessage(input),
  now: Date.now,
  isConversationBusy: async (groupFolder, conversationId) =>
    (await import('../push/form-response-router.js')).isConversationBusy(
      groupFolder,
      conversationId,
    ),
  isAskTurnRunning: async (groupFolder, conversationId, askId) => {
    const { getConversationExecutionLease } =
      await import('../chat/conversation-execution-lease.js');
    const lease = await getConversationExecutionLease(conversationId);
    if (lease?.ownerId === `ask:${askId}`) return true;
    const { getActiveChatRunsForConversation } =
      await import('../../db/active-runs.js');
    const runs = await getActiveChatRunsForConversation(
      groupFolder,
      conversationId,
    );
    return runs.some((run) => run.agent_ask_id === askId);
  },
  steerAskTurn: async (groupFolder, conversationId, askId, text) =>
    (await import('../../sandbox/process.js')).steerChatAgentAskProcess(
      groupFolder,
      conversationId,
      askId,
      text,
    ),
};

export function createAskProjectAgentTool(
  deps: AskProjectAgentDeps = defaultDeps,
): ToolDefinition {
  return {
    name: 'ask_project_agent',
    description:
      'Prompt another project\'s chat agent in a NEW conversation or continue one with conversation_id (the owner must be able to post there) and return at once; the prompt is never shown as the human. With conversation_id, a pending ask from the same caller is a follow-up: steered into the running ask turn if it accepts (delivery "steered", same ask_id, one answer), else queued as the next turn (delivery "queued", a new ask once the first settles, two answers). Refused: another caller\'s pending ask, a non-ask turn in progress, runtime_selection/use_worktree with conversation_id. Allowed for a per-user main project and a parent project (direct children only); not for task runs. Pass reply_to_conversation_id (your AGENT_CONTEXT conversation_id); reply_to_objective_id only without a conversation; an asked agent cannot ask further. runtime_selection picks the harness/model of a NEW conversation; use_worktree starts a chat worktree; files hands over artifacts.',
    inputSchema,
    requiredPermissions: ['chat:write'],
    authorizesTargetProject: true,
    handler: async (args, _deps, context) => {
      const input = z.object(inputSchema).parse(args);
      const prompt = input.prompt.trim();
      if (!prompt) throw new Error('prompt must not be empty');
      const callerName = input.caller_name?.trim() || ASSISTANT_NAME;
      // Set by admit() once the owner is known; the steer text and the turn
      // prompt share it.
      let header = '';
      // A continued conversation is one section per target, so two callers
      // cannot both pass the pending check and write before one loses the
      // insert.
      const admit = async () => {
        const {
          caller,
          target,
          ownerUserId,
          ownerName,
          callerConversationId,
          callerObjectiveId,
        } = await authorizeAgentAsk(context, input.project_id, {
          replyToObjectiveId: input.reply_to_objective_id,
          replyToConversationId: input.reply_to_conversation_id,
          isConversationBusy: deps.isConversationBusy,
        });
        header =
          `[Message from agent \"${callerName}\" of project \"${caller.folder}\", acting for ${ownerName}. ` +
          `It was not written by ${ownerName}; ${ownerName} can read and post in this conversation. ` +
          'Your final reply is sent back to the sending agent.]';

        // Refused before anything is written, so a refused runtime
        // leaves no conversation behind.
        const runtimeSelection = input.runtime_selection;
        if (runtimeSelection) {
          if (input.conversation_id) {
            throw new Error(
              'runtime_selection applies only to new conversations',
            );
          }
          const invalid = validateRuntimeSelection(runtimeSelection);
          if (invalid) throw new Error(invalid);
          if (isAutoSelection(runtimeSelection)) {
            throw new Error(
              'runtime_selection must name a concrete model; omit it to use the project default',
            );
          }
          assertRuntimeAllowed({
            projectId: target.folder,
            purpose: 'chat',
            runtime: resolveRuntimeSelection(runtimeSelection),
          });
        }

        // Refused before anything is written, like runtime_selection.
        const branch = input.branch?.trim() || null;
        if (input.use_worktree) {
          if (input.conversation_id) {
            throw new Error('use_worktree applies only to new conversations');
          }
          if (input.objective_id) {
            throw new Error('Objective chats never run in a worktree');
          }
          if (
            !target.settings?.repositoryLocation ||
            target.settings.taskCheckoutMode !== 'worktree'
          ) {
            throw new Error(
              `Project "${target.folder}" has no repository in worktree checkout mode`,
            );
          }
          if (branch && !isSafeWorktreeBranch(branch)) {
            throw new Error('Invalid branch name');
          }
        } else if (input.branch !== undefined) {
          throw new Error('branch requires use_worktree: true');
        }

        const objective = input.objective_id
          ? await getObjective(input.objective_id)
          : undefined;
        if (input.objective_id && objective?.project_id !== target.folder) {
          throw new Error(
            `Objective "${input.objective_id}" not found in project "${target.folder}"`,
          );
        }
        const objectiveId = objective?.id ?? null;

        // Read before anything is written: a refused entry leaves nothing behind.
        const askFiles = input.files
          ? await readHandoffFiles(caller.folder, input.files)
          : [];

        let conversation;
        let followUpAsk: AgentAskRow | null = null;
        if (input.conversation_id) {
          // Same rule as the UI: the human owner must be able to post there.
          conversation = await getConversation(input.conversation_id);
          if (
            !conversation ||
            conversation.group_folder !== target.folder ||
            (conversation.objective_id ?? null) !== objectiveId
          ) {
            throw new Error(
              `Conversation "${input.conversation_id}" is not a ${
                objectiveId
                  ? `chat of objective "${objectiveId}"`
                  : 'project conversation'
              } of "${target.folder}"`,
            );
          }
          if (
            !(await userMayPostInConversation(ownerUserId, conversation.id))
          ) {
            throw new Error(
              `The human owner of this ask has no write access to conversation "${conversation.id}"`,
            );
          }
          const pendingAsk = await getPendingAskOnConversation(conversation.id);
          if (pendingAsk) {
            // A pending ask from the same caller — the same caller
            // conversation (or the same caller objective when the call has no
            // conversation) and the same human owner — makes this call a
            // follow-up instead of a refusal.
            const sameCaller =
              pendingAsk.callerProjectId === caller.folder &&
              pendingAsk.ownerUserId === ownerUserId &&
              (callerConversationId
                ? pendingAsk.callerConversationId === callerConversationId
                : pendingAsk.callerConversationId === null &&
                  pendingAsk.callerObjectiveId === callerObjectiveId);
            if (!sameCaller) {
              throw new Error(
                'The target conversation already has a pending ask',
              );
            }
            followUpAsk = pendingAsk;
            // Only the ask's own turn may take the follow-up: a busy
            // conversation held by any other turn (e.g. a human's) is still
            // refused.
            if (
              (await deps.isConversationBusy(target.folder, conversation.id)) &&
              !(await deps.isAskTurnRunning(
                target.folder,
                conversation.id,
                pendingAsk.id,
              ))
            ) {
              throw new Error(
                `Conversation "${conversation.id}" has a turn in progress; ask again when it has finished`,
              );
            }
          } else if (
            await deps.isConversationBusy(target.folder, conversation.id)
          ) {
            // The ask must start its own turn: that turn's end is what
            // settles the ask. A busy conversation is refused, never queued.
            throw new Error(
              `Conversation "${conversation.id}" has a turn in progress; ask again when it has finished`,
            );
          }
        } else {
          const created = { ownerUserId, triggerSource: 'agent' } as const;
          try {
            conversation = objectiveId
              ? await createObjectiveConversation(
                  target.folder,
                  objectiveId,
                  created,
                )
              : await createConversation(target.folder, {
                  ...created,
                  use_worktree: input.use_worktree,
                  branch_name: branch,
                });
          } catch (err) {
            if (err instanceof ConversationWorktreeTransitionInProgressError) {
              throw new Error(
                `Worktree "${err.branch}" of project "${err.groupFolder}" is being removed; retry after it finishes`,
              );
            }
            throw err;
          }
          if (runtimeSelection) {
            await setConversationRuntimeSelection(
              conversation.id,
              runtimeSelection,
            );
          }
          await upsertConversationMember(ownerUserId, conversation.id, 'owner');
          const title =
            input.title?.trim() || prompt.slice(0, TITLE_FROM_PROMPT_CHARS);
          await updateConversation(conversation.id, target.folder, {
            title,
          });
          await updateConversationPreview(conversation.id, title);
        }

        // Same storage as a human chat attachment, so the run copies the files
        // into the asked agent's sandbox from the `[Attached files]` block.
        const attachments: ChatMessageAttachment[] = [];
        const stored: StoredUpload[] = [];
        try {
          for (const file of askFiles) {
            const mimetype = mimetypeForPath(file.name, file.buffer);
            const upload = await storeProjectUpload(target, {
              filename: file.name,
              buffer: file.buffer,
              conversationId: conversation.id,
              mimetype,
            });
            stored.push(upload);
            attachments.push({
              type: attachmentType(mimetype),
              url: upload.browserUrl,
              mimetype,
              filename: upload.originalName,
              path: upload.absolutePath,
            });
          }
        } catch (err) {
          await discardStoredUploads(target.folder, stored, conversation.id);
          logger.warn({ err }, 'Could not store files of an agent ask');
          throw err;
        }
        const content = stored.length
          ? `${prompt}\n\n${attachedFilesBlock(stored)}`
          : prompt;

        const now = new Date(deps.now()).toISOString();
        // A follow-up's canonical row is written only once its delivery is
        // known: steered (saved together with the steering receipt below) or
        // queued (persisted directOwned by its own turn when that turn claims
        // it). Saving it up front would expose it to the running DirectLLM
        // turn's steering in the gap before the queued follow-up's receipts
        // exist, so the running turn could absorb it instead of the queued
        // turn answering it.
        const messageDraft: ChatMessage = {
          id: randomUUID(),
          group_folder: target.folder,
          role: 'user',
          content,
          ...(attachments.length ? { attachments } : {}),
          // Composed by the board, and never a human senderUserId: that would
          // make the transcript show the owner's profile name as the author.
          sender_name: `${callerName} (${caller.name}) for ${ownerName}`,
          senderUserId: null,
          source: 'agent',
          created_at: now,
          conversation_id: conversation.id,
          ...(objectiveId ? { objective_id: objectiveId } : {}),
        };
        const saveUserMessage = async (): Promise<ChatMessage> => {
          const saved = await saveChatMessage(messageDraft);
          await updateConversation(conversation.id, target.folder, {
            lastTriggeredByUserId: ownerUserId,
            lastTriggerSource: 'agent',
            lastTriggeredAt: now,
          });
          broadcast({
            type: 'chat_message',
            payload: {
              ...chatEventScope(target.folder, objectiveId),
              message: saved,
            },
          });
          broadcast({
            type: 'conversations_changed',
            payload: chatEventScope(target.folder, objectiveId),
          });
          return saved;
        };

        let ask;
        let mode: 'new' | 'steered' | 'queued' = 'new';
        // A queued follow-up is handed to its turn unsaved (deferUserMessage),
        // so only its own Direct follow-up can run it.
        let deferUserMessage = false;
        let userMessage: ChatMessage;
        if (followUpAsk) {
          // Same header as the ask, marked as a follow-up to the current ask.
          const steerText =
            `${header}\n\n` +
            `[Follow-up to ask ${followUpAsk.id} from the same caller; your final reply answers both.]\n\n` +
            messageDraft.content;
          if (
            await deps.steerAskTurn(
              target.folder,
              conversation.id,
              followUpAsk.id,
              steerText,
            )
          ) {
            // Steered into the live turn through the existing chat steering
            // path: the stored message plus the receipt make the delivery
            // durable, and the running ask's single final answer covers the
            // follow-up. No new ask is created.
            userMessage = await saveUserMessage();
            beginChatSteeringDelivery(userMessage.id);
            await completeChatSteeringDelivery(
              target.folder,
              conversation.id,
              userMessage.id,
              true,
            );
            return {
              caller,
              target,
              ownerUserId,
              ownerName,
              conversation,
              objectiveId,
              userMessage,
              ask: followUpAsk,
              mode: 'steered' as const,
              askFiles,
              deferUserMessage: false,
            };
          }
          // The steer was not accepted: the follow-up runs as the
          // conversation's next turn, as a new ask admitted when the first
          // ask settles (queued, so the one-pending-ask invariant holds). It
          // stays unsaved until that turn is admitted or claims it, so the
          // running turn's steering can never absorb it in the gap.
          mode = 'queued';
          deferUserMessage = true;
          userMessage = messageDraft;
          await updateConversation(conversation.id, target.folder, {
            lastTriggeredByUserId: ownerUserId,
            lastTriggerSource: 'agent',
            lastTriggeredAt: now,
          });
        } else {
          userMessage = await saveUserMessage();
        }
        try {
          ask = await insertAgentAsk({
            callerProjectId: caller.folder,
            callerConversationId,
            callerObjectiveId,
            callerRunId: context.run_id ?? null,
            callerName,
            ownerUserId,
            targetProjectId: target.folder,
            targetConversationId: conversation.id,
            askMessageId: userMessage.id,
            status: mode === 'queued' ? 'queued' : 'pending',
            createdAt: now,
          });
        } catch (err) {
          if (err instanceof AgentAskPendingError) {
            throw new Error(
              'The target conversation already has a pending ask',
            );
          }
          throw err;
        }

        return {
          caller,
          target,
          ownerUserId,
          ownerName,
          conversation,
          objectiveId,
          userMessage,
          ask,
          mode,
          askFiles,
          deferUserMessage,
        };
      };
      const admitted = input.conversation_id
        ? await serialize(`agent-ask-target:${input.conversation_id}`, admit)
        : await admit();
      const {
        caller,
        target,
        ownerUserId,
        ownerName,
        conversation,
        objectiveId,
        userMessage,
        ask,
        mode,
        askFiles,
        deferUserMessage,
      } = admitted;

      const url = objectiveId
        ? `/objective/${target.folder}/${objectiveId}`
        : `/chat/${target.folder}?conversationId=${conversation.id}`;
      const filesResult = askFiles.length
        ? {
            files: askFiles.map(({ name, buffer }) => ({
              name,
              bytes: buffer.length,
            })),
          }
        : {};

      if (mode === 'steered') {
        return {
          ask_id: ask.id,
          project_id: target.folder,
          conversation_id: conversation.id,
          status: ask.status,
          delivery: 'steered' as const,
          url,
          ...filesResult,
        };
      }

      try {
        const result = await deps.startTurn({
          group_folder: target.folder,
          conversation_id: conversation.id,
          prompt: `${header}\n\n${userMessage.content}`,
          userMessage,
          // A queued follow-up is not saved yet: its own turn persists it
          // directOwned when it claims or admits the message.
          deferUserMessage,
          leaseOwnerId: `ask:${ask.id}`,
          // A queued follow-up waits as the conversation's next turn instead
          // of being refused; a new ask still requires an idle conversation.
          refuseIfBusy: mode !== 'queued',
          agentAskId: ask.id,
          attribution: {
            senderUserId: null,
            triggeredByUserId: ownerUserId,
            triggerSource: 'agent',
          },
          // The caller's answer turn pushes once; an objective caller keeps this push.
          ...(ask.callerConversationId
            ? { lifecycleRecipientUserIds: [] }
            : {}),
        });
        if (result === 'queued' && mode !== 'queued') {
          throw new Error(
            `Conversation "${conversation.id}" has a turn in progress; ask again when it has finished`,
          );
        }
      } catch (err) {
        // Settle the ask so it does not hold the caps or the context-less guard.
        const reason = err instanceof Error ? err.message : String(err);
        await failPendingAgentAsk(ask.id, reason);
        throw new Error(
          `${
            mode === 'queued'
              ? 'The queued follow-up could not be started'
              : 'The message was saved but its turn could not be started'
          }: ${reason}`,
        );
      }

      return {
        ask_id: ask.id,
        project_id: target.folder,
        conversation_id: conversation.id,
        status: ask.status,
        ...(mode === 'queued' ? { delivery: 'queued' as const } : {}),
        url,
        ...filesResult,
      };
    },
  };
}

export const askProjectAgentTool = createAskProjectAgentTool();
