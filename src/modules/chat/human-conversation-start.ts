/**
 * Generic building blocks for starting a conversation in a project on behalf
 * of a human user, with optional stored files, and running its first agent
 * turn. Used by human-triggered cross-project handoffs (for example a plugin
 * handing an external item to another project's chat agent). Nothing here is
 * caller-specific: no wording of any one feature lives in this file.
 *
 * `createHumanConversation` owns everything it creates: any failure after the
 * conversation row exists discards the files stored so far and removes the
 * conversation again with `deleteHumanConversation`, so a failed create leaves
 * nothing behind. The turn starter does not touch the uploads — its caller
 * keeps owning them, so a failed turn can discard them with
 * `discardStoredUploads` and remove the half-started conversation with
 * `deleteHumanConversation`.
 */
import { mimetypeForPath } from '../../lib/file-content.js';
import { logger } from '../../logger.js';
import { MAX_LEN } from '../../routes/_helpers.js';
import type { RegisteredGroup } from '../../types.js';
import { broadcast } from '../../ws-events.js';
import { upsertConversationMember } from '../knowledge/db-kb.js';
import type { StartConversationTurnInput } from '../push/form-response-router.js';
import { chatEventScope } from './conversation-scope.js';
import {
  createConversation,
  deleteConversation,
  saveChatMessage,
  updateConversation,
  updateConversationPreview,
  type Conversation,
} from './db-chats.js';
import type { ChatMessage, ChatMessageAttachment } from './types.js';
import {
  discardStoredUploads,
  storeProjectUpload,
  type StoredUpload,
} from './upload-storage.js';

export interface HumanConversationFile {
  name: string;
  buffer: Buffer;
  mimetype?: string | null;
}

export interface CreateHumanConversationInput {
  /** The project the new conversation belongs to. */
  target: RegisteredGroup;
  /** The human the conversation is owned and attributed to. */
  userId: string;
  /** Display name stored as the first message's sender name. */
  userName: string | null;
  /** Conversation title; truncated here to the board's title bound. */
  title: string;
  files?: HumanConversationFile[];
}

export interface PreparedHumanConversation {
  conversation: Conversation;
  uploads: StoredUpload[];
  attachments: ChatMessageAttachment[];
}

function attachmentType(mimetype: string): ChatMessageAttachment['type'] {
  const kind = mimetype.split('/')[0];
  return kind === 'image' || kind === 'audio' || kind === 'video'
    ? kind
    : 'document';
}

/**
 * Create a new conversation owned by `userId` in `target`, titled, with the
 * given files stored as project uploads bound to the conversation (so they
 * also appear as chat artifacts and the run copies them from the
 * `[Attached files]` block).
 */
export async function createHumanConversation(
  input: CreateHumanConversationInput,
): Promise<PreparedHumanConversation> {
  const target = input.target;
  const conversation = await createConversation(target.folder, {
    ownerUserId: input.userId,
    triggerSource: 'user',
  });
  const stored: StoredUpload[] = [];
  try {
    await upsertConversationMember(input.userId, conversation.id, 'owner');
    const title = input.title.slice(0, MAX_LEN.convTitle);
    await updateConversation(conversation.id, target.folder, { title });
    await updateConversationPreview(conversation.id, title);

    const files = (input.files ?? []).map((file) => ({
      name: file.name,
      buffer: file.buffer,
      mimetype: file.mimetype ?? mimetypeForPath(file.name, file.buffer),
    }));
    for (const file of files) {
      stored.push(
        await storeProjectUpload(target, {
          filename: file.name,
          buffer: file.buffer,
          conversationId: conversation.id,
          mimetype: file.mimetype,
        }),
      );
    }
    const attachments: ChatMessageAttachment[] = stored.map((upload, i) => ({
      type: attachmentType(files[i].mimetype),
      url: upload.browserUrl,
      mimetype: files[i].mimetype,
      filename: upload.originalName,
      path: upload.absolutePath,
    }));
    return { conversation, uploads: stored, attachments };
  } catch (err) {
    // Any failure after the conversation row exists must not leave the
    // conversation (or already stored files) behind.
    if (stored.length) {
      await discardStoredUploads(target.folder, stored, conversation.id);
    }
    await deleteHumanConversation(target, conversation.id);
    logger.warn(
      { err, project: target.folder, conversation_id: conversation.id },
      'Could not prepare a new human conversation; removed it again',
    );
    throw err;
  }
}

export interface StartHumanConversationTurnInput {
  target: RegisteredGroup;
  conversation: Conversation;
  userId: string;
  userName: string | null;
  /** Full text of the first user message (the `[Attached files]` block included). */
  content: string;
  attachments?: ChatMessageAttachment[];
  /** Owner id of the conversation execution lease held by the first turn. */
  leaseOwnerId: string;
  startTurn?: (
    input: StartConversationTurnInput,
  ) => Promise<'started' | 'queued'>;
}

// Loaded lazily: the router sits in an import cycle with the tool registry.
const defaultStartTurn = async (input: StartConversationTurnInput) =>
  (
    await import('../push/form-response-router.js')
  ).startConversationTurnForMessage(input);

/**
 * Save the first user message of a human-owned conversation (attributed to the
 * human), broadcast it, and start the first agent turn on it. Resolves once
 * the turn is admitted; a busy conversation is refused. On failure the caller
 * still owns any uploads referenced by `content` and should discard them.
 */
export async function startHumanConversationTurn(
  input: StartHumanConversationTurnInput,
): Promise<ChatMessage> {
  const target = input.target;
  const now = new Date().toISOString();
  const userMessage = await saveChatMessage({
    group_folder: target.folder,
    role: 'user',
    content: input.content,
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    sender_name: input.userName,
    senderUserId: input.userId,
    source: 'web',
    created_at: now,
    conversation_id: input.conversation.id,
  });
  await updateConversation(input.conversation.id, target.folder, {
    lastTriggeredByUserId: input.userId,
    lastTriggerSource: 'user',
    lastTriggeredAt: now,
  });
  broadcast({
    type: 'chat_message',
    payload: { ...chatEventScope(target.folder), message: userMessage },
  });
  broadcast({
    type: 'conversations_changed',
    payload: chatEventScope(target.folder),
  });
  const result = await (input.startTurn ?? defaultStartTurn)({
    group_folder: target.folder,
    conversation_id: input.conversation.id,
    prompt: input.content,
    userMessage,
    leaseOwnerId: input.leaseOwnerId,
    refuseIfBusy: true,
    attribution: {
      senderUserId: input.userId,
      triggeredByUserId: input.userId,
      triggerSource: 'user',
    },
  });
  if (result === 'queued') {
    throw new Error(
      `Conversation "${input.conversation.id}" already has a turn in progress`,
    );
  }
  return userMessage;
}

/**
 * Remove a conversation again — its transcript and its row, cascading to the
 * messages and members — and notify clients. Used to clean up a conversation
 * that was just created but whose first turn could not be started, so a failed
 * start leaves no conversation behind.
 */
export async function deleteHumanConversation(
  target: RegisteredGroup,
  conversationId: string,
): Promise<void> {
  await deleteConversation(target.folder, conversationId);
  broadcast({
    type: 'conversations_changed',
    payload: chatEventScope(target.folder),
  });
}
