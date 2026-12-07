import { logger } from '../../../logger.js';
import { stopTaskBackgroundTask } from '../../../sandbox/process.js';
import { parseReviewDecision } from '../review.js';
import { parseTestingDecision } from '../testing.js';
import { hasCodingCompletionLine } from './coding-completion.js';

export type VerdictStageKind = 'testing' | 'review' | 'coding';

/** Whether the run's text so far holds its verdict (or completion line). */
const RUN_DONE: Record<VerdictStageKind, (output: string) => boolean> = {
  testing: (output) => !!parseTestingDecision(output),
  review: (output) => !!parseReviewDecision(output),
  coding: hasCodingCompletionLine,
};

const STOP_MESSAGE: Record<VerdictStageKind, string> = {
  testing: 'Stopping background tasks of a run that already gave its verdict',
  review: 'Stopping background tasks of a run that already gave its verdict',
  coding: 'Stopping background tasks of a coding run that reported completion',
};

/**
 * A testing or review run that already gave its verdict, or a coding run that
 * already wrote its completion line, ends only when its background tasks do,
 * and a watcher the agent armed may never end by itself. The returned function
 * takes each `background_tasks` list the run reports and, once the run's text
 * so far holds a verdict the stage's own parser accepts (coding: the
 * completion line in assistant text), stops the listed tasks so the run ends
 * as usual. Each background task is stopped at most once per run; a refused
 * stop is logged and not retried. Create one per run.
 *
 * The runner reports the list only when it changes, so the verdict usually
 * arrives after the last list: call the function without a list whenever the
 * run's text grows, and it re-checks the list it saw last.
 */
export function createVerdictBackgroundTaskStopper(input: {
  kind: VerdictStageKind;
  taskId: string;
  stageId: string;
  getRunId: () => string | null | undefined;
  /** The run's text so far; assistant text only for a coding run. */
  getOutput: () => string;
  stopBackgroundTask?: typeof stopTaskBackgroundTask;
}): (backgroundTasks?: Array<{ id: string }>) => void {
  const stoppedIds = new Set<string>();
  const stopBackgroundTask = input.stopBackgroundTask ?? stopTaskBackgroundTask;
  let latestTasks: Array<{ id: string }> = [];
  return (backgroundTasks) => {
    if (backgroundTasks) latestTasks = backgroundTasks;
    const pending = latestTasks.filter(({ id }) => !stoppedIds.has(id));
    if (pending.length === 0) return;
    if (!RUN_DONE[input.kind](input.getOutput())) return;
    if (stoppedIds.size === 0) {
      logger.info(
        {
          task_id: input.taskId,
          run_id: input.getRunId(),
          stage_id: input.stageId,
          count: pending.length,
        },
        STOP_MESSAGE[input.kind],
      );
    }
    for (const { id } of pending) {
      stoppedIds.add(id);
      const warnNotAccepted = (error?: unknown) =>
        logger.warn(
          {
            task_id: input.taskId,
            run_id: input.getRunId(),
            background_task_id: id,
            ...(error ? { err: error } : {}),
          },
          'Background task stop was not accepted',
        );
      stopBackgroundTask(input.taskId, id).then(
        (accepted) => {
          if (!accepted) warnNotAccepted();
        },
        (error) => warnNotAccepted(error),
      );
    }
  };
}
