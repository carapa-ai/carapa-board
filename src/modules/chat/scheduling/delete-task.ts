import {
  deleteScheduledTask,
  getScheduledTaskRunIds,
  releaseScheduledTaskDeletion,
  reserveScheduledTaskDeletion,
} from '../db-scheduling.js';
import {
  type StagedSessionTranscriptArtifacts,
  stageSessionTranscriptArtifacts,
} from '../../transcripts/session-transcript-erase.js';

interface ScheduledTaskDeletionDependencies {
  getRunIds: typeof getScheduledTaskRunIds;
  deleteTask: typeof deleteScheduledTask;
}

const defaultDependencies: ScheduledTaskDeletionDependencies = {
  getRunIds: getScheduledTaskRunIds,
  deleteTask: deleteScheduledTask,
};

/** Delete canonical history and every linked immutable transcript artifact. */
export async function deleteScheduledTaskWithTranscripts(
  taskId: string,
  groupFolder: string,
  dependencies: ScheduledTaskDeletionDependencies = defaultDependencies,
): Promise<boolean> {
  const reservation = await reserveScheduledTaskDeletion(taskId);
  if (!reservation) return false;
  let staged: StagedSessionTranscriptArtifacts | null = null;
  try {
    const runIds = await dependencies.getRunIds(taskId);
    // session-transcripts is agent-writable: every artifact is staged through
    // the pinned directory, so a swapped directory or planted link cannot
    // redirect a rename outside the group. No transcript directory means no
    // artifacts to stage.
    staged = await stageSessionTranscriptArtifacts(groupFolder, runIds);
    await dependencies.deleteTask(taskId);
  } catch (err) {
    const restoreError = staged?.restore() ?? null;
    let releaseError: unknown;
    try {
      await releaseScheduledTaskDeletion(reservation);
    } catch (releaseErr) {
      releaseError = releaseErr;
    }
    staged?.close();
    throw restoreError ?? releaseError ?? err;
  }
  // Database ownership is gone, so staged artifacts can no longer be restored
  // to a live task. Cleanup is best-effort; a leftover staging directory is
  // inert and remains distinguishable from readable transcript files.
  try {
    staged?.commit();
  } catch {
    // Ownership deletion already committed. Leave the clearly staged artifact
    // for an operational filesystem sweep rather than report a retryable task
    // deletion failure after the task no longer exists.
  } finally {
    staged?.close();
  }
  return true;
}
