import type { ProjectSettings } from '../../types.js';

/** A settings write whose final settings break an invariant of PR/MR mode. */
export class ProjectSettingsInvalidError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ProjectSettingsInvalidError';
  }
}

const MERGE_REQUEST_MODE_NEEDS =
  "taskMergeMode 'pull_request' needs taskCheckoutMode 'branch' or 'worktree', a repository URL, and no deploy service or deploy stage (auto-deploy needs a local merge)";

/**
 * Validate a settings write that sets or keeps `taskMergeMode: 'pull_request'`
 * against the settings it would produce. Also refuses the writes that would
 * break an enabled mode (shared checkout, no repository URL, a deploy service).
 */
export function validateTaskMergeModeWrite(
  current: ProjectSettings | undefined,
  update: Record<string, unknown>,
): string | undefined {
  if (
    'taskMergeMode' in update &&
    update.taskMergeMode !== 'local' &&
    update.taskMergeMode !== 'pull_request'
  ) {
    return "taskMergeMode must be 'local' or 'pull_request'";
  }
  const next = <K extends keyof ProjectSettings>(key: K) =>
    key in update ? update[key] : current?.[key];
  if ((next('taskMergeMode') ?? 'local') !== 'pull_request') return undefined;
  const checkout = next('taskCheckoutMode') ?? 'shared';
  const repositoryUrl = next('repositoryUrl');
  const deployService = next('deployService');
  const deployStage = next('deployStage');
  const problems = [
    checkout !== 'branch' && checkout !== 'worktree'
      ? "taskCheckoutMode is 'shared'"
      : '',
    typeof repositoryUrl !== 'string' || !repositoryUrl.trim()
      ? 'no repository URL is set'
      : '',
    typeof deployService === 'string' && deployService.trim()
      ? 'a deploy service is set'
      : '',
    typeof deployStage === 'string' && deployStage.trim()
      ? 'a deploy stage is set'
      : '',
  ].filter(Boolean);
  return problems.length > 0
    ? `${MERGE_REQUEST_MODE_NEEDS}; ${problems.join(', ')}`
    : undefined;
}
