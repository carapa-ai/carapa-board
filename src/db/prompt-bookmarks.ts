import { and, count, desc, eq } from 'drizzle-orm';
import { drizzleDbRef } from './drizzle-client.js';
import { conversationPromptBookmarks, users } from './schema.js';

/** Most bookmarks one user may keep in one conversation. */
export const MAX_PROMPT_BOOKMARKS = 500;

const ownedBy = (conversationId: string, userId: string) =>
  and(
    eq(conversationPromptBookmarks.conversation_id, conversationId),
    eq(conversationPromptBookmarks.user_id, userId),
  );

/** The user's bookmarked message ids in a conversation, newest first. */
export async function listPromptBookmarks(
  conversationId: string,
  userId: string,
): Promise<string[]> {
  const rows = await drizzleDbRef.current
    .select({ id: conversationPromptBookmarks.message_id })
    .from(conversationPromptBookmarks)
    .where(ownedBy(conversationId, userId))
    .orderBy(
      desc(conversationPromptBookmarks.created_at),
      desc(conversationPromptBookmarks.message_id),
    );
  return rows.map((row) => row.id);
}

/**
 * Idempotent add. Returns `limit` when the user is at the cap and the message
 * is not bookmarked yet. Adds of one user are serialized on their `users` row
 * so concurrent requests cannot pass the cap together.
 */
export async function addPromptBookmark(
  conversationId: string,
  userId: string,
  messageId: string,
): Promise<'added' | 'limit'> {
  return drizzleDbRef.current.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    const [existing] = await tx
      .select({ id: conversationPromptBookmarks.message_id })
      .from(conversationPromptBookmarks)
      .where(
        and(
          ownedBy(conversationId, userId),
          eq(conversationPromptBookmarks.message_id, messageId),
        ),
      );
    if (existing) return 'added';
    const [{ total }] = await tx
      .select({ total: count() })
      .from(conversationPromptBookmarks)
      .where(ownedBy(conversationId, userId));
    if (total >= MAX_PROMPT_BOOKMARKS) return 'limit';
    await tx.insert(conversationPromptBookmarks).values({
      conversation_id: conversationId,
      user_id: userId,
      message_id: messageId,
      created_at: new Date().toISOString(),
    });
    return 'added';
  });
}

/** Idempotent remove. */
export async function removePromptBookmark(
  conversationId: string,
  userId: string,
  messageId: string,
): Promise<void> {
  await drizzleDbRef.current
    .delete(conversationPromptBookmarks)
    .where(
      and(
        ownedBy(conversationId, userId),
        eq(conversationPromptBookmarks.message_id, messageId),
      ),
    );
}
