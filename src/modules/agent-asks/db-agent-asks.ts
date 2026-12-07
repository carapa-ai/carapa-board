import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  notExists,
  sql,
  type SQL,
} from 'drizzle-orm';
import { drizzleDbRef } from '../../db/drizzle-client.js';
import { agentAsks } from '../../db/schema.js';
import { isUniqueViolationError } from '../../lib/db-errors.js';

export type AgentAskRow = typeof agentAsks.$inferSelect;
export type NewAgentAskRow = Omit<
  typeof agentAsks.$inferInsert,
  'id' | 'createdAt'
> & { id?: string; createdAt?: string };

/** The target conversation already has a pending ask. */
export class AgentAskPendingError extends Error {
  constructor(readonly targetConversationId: string) {
    super(`Conversation ${targetConversationId} already has a pending ask`);
    this.name = 'AgentAskPendingError';
  }
}

const PENDING_TARGET_INDEX = 'uq_agent_asks_pending_target_conversation';

/** A unique violation whose driver error names the pending-target index (not, e.g., the primary key). */
function isPendingTargetViolation(error: unknown): boolean {
  if (!isUniqueViolationError(error)) return false;
  for (let current: unknown = error, depth = 0; depth < 5; depth++) {
    if (!current || typeof current !== 'object') return false;
    const { constraint, message, cause } = current as {
      constraint?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (constraint === PENDING_TARGET_INDEX) return true;
    if (typeof message === 'string' && message.includes(PENDING_TARGET_INDEX))
      return true;
    current = cause;
  }
  return false;
}

function newAgentAskId(): string {
  return `ask-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function insertAgentAsk(
  row: NewAgentAskRow,
): Promise<AgentAskRow> {
  try {
    const rows = await drizzleDbRef.current
      .insert(agentAsks)
      .values({
        ...row,
        id: row.id ?? newAgentAskId(),
        createdAt: row.createdAt ?? new Date().toISOString(),
      })
      .returning();
    return rows[0]!;
  } catch (error) {
    if (isPendingTargetViolation(error))
      throw new AgentAskPendingError(row.targetConversationId);
    throw error;
  }
}

async function askExists(where: SQL | undefined): Promise<boolean> {
  const rows = await drizzleDbRef.current
    .select({ id: agentAsks.id })
    .from(agentAsks)
    .where(where)
    .limit(1);
  return rows.length > 0;
}

/** True if any ask, in any status, targets the conversation. */
export function isAgentAskTarget(conversationId: string): Promise<boolean> {
  return askExists(eq(agentAsks.targetConversationId, conversationId));
}

/** The pending ask targeting the conversation, when there is one. */
export async function getPendingAskOnConversation(
  targetConversationId: string,
): Promise<AgentAskRow | null> {
  const rows = await drizzleDbRef.current
    .select()
    .from(agentAsks)
    .where(
      and(
        eq(agentAsks.targetConversationId, targetConversationId),
        eq(agentAsks.status, 'pending'),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** True if another project's agent has a pending ask against this project. */
export function hasPendingInboundAsk(projectId: string): Promise<boolean> {
  return askExists(
    and(
      eq(agentAsks.targetProjectId, projectId),
      eq(agentAsks.status, 'pending'),
    ),
  );
}

/** True if a pending or queued ask targets the conversation and answers into a caller conversation. */
export function hasPendingChatCallerAsk(
  targetConversationId: string,
  askId?: string,
): Promise<boolean> {
  return askExists(
    and(
      eq(agentAsks.targetConversationId, targetConversationId),
      inArray(agentAsks.status, ['pending', 'queued']),
      askId ? eq(agentAsks.id, askId) : undefined,
      isNotNull(agentAsks.callerConversationId),
    ),
  );
}

export async function getAgentAsk(id: string): Promise<AgentAskRow | null> {
  const rows = await drizzleDbRef.current
    .select()
    .from(agentAsks)
    .where(eq(agentAsks.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/** Settle a pending or queued ask as failed, e.g. when its turn could not be started. */
export async function failPendingAgentAsk(
  id: string,
  deliveryError: string,
  settledAt: string = new Date().toISOString(),
): Promise<void> {
  await drizzleDbRef.current
    .update(agentAsks)
    .set({ status: 'failed', settledAt, deliveryError })
    .where(
      and(
        eq(agentAsks.id, id),
        inArray(agentAsks.status, ['pending', 'queued']),
      ),
    );
}

/**
 * Atomically settle every pending ask that targets the conversation and
 * return the rows this call settled. Concurrent terminal events cannot both
 * receive the same ask. With `askId`, a queued follow-up ask of that id is
 * settled too, so a follow-up whose turn ran before its admission still
 * delivers its answer.
 */
export async function claimPendingAgentAsks(
  targetConversationId: string,
  status: Exclude<AgentAskRow['status'], 'pending' | 'queued'>,
  settledAt: string = new Date().toISOString(),
  askId?: string,
): Promise<AgentAskRow[]> {
  return drizzleDbRef.current
    .update(agentAsks)
    .set({ status, settledAt })
    .where(
      and(
        eq(agentAsks.targetConversationId, targetConversationId),
        askId
          ? and(
              eq(agentAsks.id, askId),
              inArray(agentAsks.status, ['pending', 'queued']),
            )
          : eq(agentAsks.status, 'pending'),
      ),
    )
    .returning();
}

/** True while no other ask holds the conversation's single pending slot. */
function pendingSlotFree(targetConversationId: string) {
  return notExists(
    drizzleDbRef.current
      .select({ one: sql`1` })
      .from(agentAsks)
      .where(
        and(
          eq(agentAsks.targetConversationId, targetConversationId),
          eq(agentAsks.status, 'pending'),
        ),
      ),
  );
}

/**
 * Admit one queued follow-up ask to `pending` while no other ask holds the
 * conversation's pending slot (the partial unique index is the backstop).
 * Returns the admitted row, or null when the ask is gone or the slot is taken.
 */
export async function admitQueuedAgentAsk(
  askId: string,
): Promise<AgentAskRow | null> {
  const [ask] = await drizzleDbRef.current
    .select({ targetConversationId: agentAsks.targetConversationId })
    .from(agentAsks)
    .where(and(eq(agentAsks.id, askId), eq(agentAsks.status, 'queued')))
    .limit(1);
  if (!ask) return null;
  const rows = await drizzleDbRef.current
    .update(agentAsks)
    .set({ status: 'pending' })
    .where(
      and(
        eq(agentAsks.id, askId),
        eq(agentAsks.status, 'queued'),
        pendingSlotFree(ask.targetConversationId),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** Admit the oldest queued follow-up ask of the conversation, when its pending slot is free. */
export async function promoteQueuedAgentAsk(
  targetConversationId: string,
): Promise<AgentAskRow | null> {
  const [next] = await drizzleDbRef.current
    .select({ id: agentAsks.id })
    .from(agentAsks)
    .where(
      and(
        eq(agentAsks.targetConversationId, targetConversationId),
        eq(agentAsks.status, 'queued'),
      ),
    )
    .orderBy(asc(agentAsks.createdAt), asc(agentAsks.id))
    .limit(1);
  return next ? admitQueuedAgentAsk(next.id) : null;
}

/** Record why an already settled ask could not be delivered. */
export async function setAgentAskDeliveryError(
  id: string,
  deliveryError: string,
): Promise<void> {
  await drizzleDbRef.current
    .update(agentAsks)
    .set({ deliveryError })
    .where(eq(agentAsks.id, id));
}
