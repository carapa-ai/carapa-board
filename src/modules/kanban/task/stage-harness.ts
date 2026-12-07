import {
  isAutoSelection,
  resolveAutoSelection,
  resolveKanbanRuntimeSelection,
  type UserRuntimeDefaults,
} from '../../../lib/chat-agents.js';
import type { RegisteredGroup } from '../../../types.js';
import {
  getGroupStages,
  isAbExperimentParent,
  isActiveStage,
  resolveStageForTask,
  resolveTaskStageVariant,
} from '../stages.js';
import type { Task } from '../types.js';
import { readStageRouting } from './auto-routing.js';

export type StageHarnessTask = Pick<
  Task,
  | 'runtimeSelection'
  | 'runtimeSelectionStage'
  | 'custom_values'
  | 'stageVariant'
  | 'stage_variant'
  | 'ab_variants'
  | 'abVariants'
>;

/**
 * Harness a card runs on in `stageId`: the task override (only while it
 * targets that stage), the stage's selection, then the project default. An
 * Auto selection names its harness when a fresh session starts: the stage's
 * recorded routing, else the balanced default. Undefined when the selection
 * does not resolve.
 */
export function resolveTaskStageHarnessId(
  task: StageHarnessTask,
  group: RegisteredGroup,
  stageId: string,
  userDefaults?: UserRuntimeDefaults['kanban'],
): string | undefined {
  try {
    const stage = resolveStageForTask(
      group,
      stageId,
      resolveTaskStageVariant(
        group,
        stageId,
        isAbExperimentParent(task)
          ? null
          : (task.stageVariant ?? task.stage_variant),
      ),
    );
    const { selection } = resolveKanbanRuntimeSelection(
      [
        task.runtimeSelectionStage && task.runtimeSelectionStage !== stageId
          ? undefined
          : (task.runtimeSelection ?? undefined),
        stage?.runtimeSelection,
        group.settings?.kanbanRuntimeSelection ?? undefined,
      ],
      stageId,
      stage?.type,
      userDefaults,
    );
    return isAutoSelection(selection)
      ? (readStageRouting(task.custom_values, stageId)?.harnessId ??
          resolveAutoSelection(selection, null).harnessId)
      : selection.harnessId;
  } catch {
    return undefined;
  }
}

/**
 * Harness shown for a card in the current stage `status`. A stage that runs
 * no agent (done, question, failed, queue) falls back to the most recent
 * executable stage in `stageHistory` (stage ids, newest first).
 */
export function resolveTaskDisplayHarnessId(
  task: StageHarnessTask & { status: string },
  group: RegisteredGroup,
  stageHistory: readonly string[],
  userDefaults?: UserRuntimeDefaults['kanban'],
): string | undefined {
  const stages = getGroupStages(group);
  const stageId = isActiveStage(stages, task.status)
    ? task.status
    : stageHistory.find((id) => isActiveStage(stages, id));
  return stageId
    ? resolveTaskStageHarnessId(task, group, stageId, userDefaults)
    : undefined;
}
