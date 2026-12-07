import {
  getConversationRuntimeHints,
  getTaskHarnessInputs,
  getUserRuntimeDefaults,
} from '../db.js';
import { getGroupByFolder } from '../state-manager.js';
import { resolveTaskDisplayHarnessId } from '../modules/kanban/task/stage-harness.js';
import { resolveConversationHarnessId } from './chat-agents.js';

/** A conversation or task a Now row stands for. */
export interface AttentionRef {
  kind: 'conversation' | 'task';
  id: string;
  projectId: string;
}

/**
 * The conversation or task a deep link (`/chat/<project>?conversationId=<id>`
 * or `/board/<project>?taskId=<id>`) opens, if any.
 */
export function attentionRefFromActionUrl(
  actionUrl: string | null | undefined,
): AttentionRef | null {
  if (!actionUrl) return null;
  const [path, query = ''] = actionUrl.split('?');
  const segments = path.split('/').filter(Boolean);
  const kind =
    segments[0] === 'chat'
      ? 'conversation'
      : segments[0] === 'board'
        ? 'task'
        : null;
  const id = new URLSearchParams(query).get(
    kind === 'task' ? 'taskId' : 'conversationId',
  );
  if (!kind || !segments[1] || !id) return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(segments[1]);
  } catch {
    projectId = segments[1];
  }
  return { kind, id, projectId };
}

export const attentionRefKey = (ref: Pick<AttentionRef, 'kind' | 'id'>) =>
  `${ref.kind}:${ref.id}`;

/**
 * The harness each conversation or task runs on, keyed `kind:id`. A
 * conversation uses its selection, the Auto routing pin, then the project's
 * chat selection; a task uses its current stage, or the last executable stage
 * it was in. Refs whose harness cannot be determined are left out.
 */
export async function resolveAttentionHarnessIds(
  refs: readonly AttentionRef[],
): Promise<Map<string, string>> {
  const idsOf = (kind: AttentionRef['kind']) =>
    refs.filter((ref) => ref.kind === kind).map((ref) => ref.id);
  const [conversationHints, taskInputs] = await Promise.all([
    getConversationRuntimeHints(idsOf('conversation')),
    getTaskHarnessInputs(idsOf('task')),
  ]);
  const harnessIds = new Map<string, string>();
  for (const ref of refs) {
    const group = getGroupByFolder(ref.projectId);
    let harnessId: string | undefined;
    if (ref.kind === 'conversation') {
      const hints = conversationHints.get(ref.id);
      harnessId = hints
        ? resolveConversationHarnessId({
            selection: hints.selection,
            routedHarnessId: hints.routedHarnessId,
            projectSelection: group?.settings?.chatRuntimeSelection,
          })
        : undefined;
    } else {
      const input = taskInputs.get(ref.id);
      const userId =
        input?.task.lastTriggeredByUserId ??
        input?.task.ownerUserId ??
        group?.user_id;
      const defaults = userId ? await getUserRuntimeDefaults(userId) : null;
      harnessId =
        group && input
          ? resolveTaskDisplayHarnessId(
              input.task,
              group,
              input.stageHistory,
              defaults?.kanban,
            )
          : undefined;
    }
    if (harnessId) harnessIds.set(attentionRefKey(ref), harnessId);
  }
  return harnessIds;
}
