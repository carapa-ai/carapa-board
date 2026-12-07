/**
 * Check a merge approval's conversation off the deciding user's Now list: when
 * the approval is denied, or when the approved branch is merged, and read it so
 * its unread dot leaves the chat lists too, as the manual check-off does. Best
 * effort; a failed dismissal never changes the decision or the merge. A newer
 * reply in the conversation brings the row back, as for any dismissal.
 */
import { logger } from '../../logger.js';
import { broadcast } from '../../ws-events.js';
import { chatEventScope } from '../chat/conversation-scope.js';
import { markConversationRead } from '../chat/db-chats.js';
import { dismissNowItems } from '../kanban/db-kanban.js';
import {
  findUserIdByDecider,
  listDecidedMergeApprovals,
  type ProposalRow,
} from './db-proposals.js';

/** Dismiss one decided merge approval for its decider; call after its note is saved. */
export async function dismissDecidedMergeApprovalFromNow(
  row: ProposalRow,
): Promise<void> {
  try {
    if (row.kind !== 'merge' || !row.decided_by) return;
    const userId = await findUserIdByDecider(row.decided_by);
    if (!userId) return;
    await dismissNowItems(userId, [
      { kind: 'conversation', id: row.conversation_id },
    ]);
    await markConversationRead(row.project_id, row.conversation_id);
    broadcast({
      type: 'conversations_changed',
      payload: chatEventScope(row.project_id, row.objective_id),
    });
  } catch (err) {
    logger.warn(
      { err, proposalId: row.id },
      'Merge approval: Now dismissal failed',
    );
  }
}

/** Dismiss every approved merge approval of a task whose branch is now merged. */
export async function dismissMergedTaskApprovalsFromNow(
  taskId: string,
): Promise<void> {
  try {
    for (const row of await listDecidedMergeApprovals(taskId)) {
      await dismissDecidedMergeApprovalFromNow(row);
    }
  } catch (err) {
    logger.warn(
      { err, taskId },
      'Merge approval: Now dismissal after merge failed',
    );
  }
}
