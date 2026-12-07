import i18next from 'i18next';
import type { ProjectSettings, RepositoryDiscoveryReport } from '@/types';

export const DEFAULT_DISCOVERY_EXCLUSIONS = [
  '.worktrees',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.vite',
  '.parcel-cache',
  '.gradle',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  'tmp',
  'temp',
];

/**
 * The UI initializes i18next at startup; the plain `bun test` run does not, so
 * the English text is the fallback when no translator is available.
 */
function tr(
  key: string,
  english: string,
  options: Record<string, unknown> = {},
): string {
  return i18next.isInitialized
    ? i18next.t(`project-infra:${key}`, options)
    : english;
}

export function discoveryReportSummary(
  report: RepositoryDiscoveryReport,
): string {
  return (['created', 'existing', 'ignored', 'ambiguous', 'missing'] as const)
    .map((category) =>
      tr(
        `sandbox.discovery.summary.${category}`,
        `${report[category].length} ${category}`,
        { count: report[category].length },
      ),
    )
    .join(' · ');
}

export function repositoryDiscoveryAvailability(
  draft: Pick<
    ProjectSettings,
    | 'isParent'
    | 'sandboxOwnership'
    | 'sharedWorkspaceHostLocation'
    | 'sharedWorkspaceContainerRoot'
  >,
  persisted:
    | Pick<
        ProjectSettings,
        | 'isParent'
        | 'sandboxOwnership'
        | 'sharedWorkspaceHostLocation'
        | 'sharedWorkspaceContainerRoot'
      >
    | undefined,
): { enabled: boolean; reason?: string } {
  if (
    draft.isParent !== persisted?.isParent ||
    draft.sandboxOwnership !== persisted?.sandboxOwnership
  ) {
    return {
      enabled: false,
      reason: tr(
        'sandbox.discovery.saveOwnership',
        'Save parent and sandbox ownership changes before running discovery.',
      ),
    };
  }
  if (persisted?.isParent !== true || persisted.sandboxOwnership !== 'shared') {
    return {
      enabled: false,
      reason: tr(
        'sandbox.discovery.saveParent',
        'Save this project as a shared-sandbox parent before discovering repositories.',
      ),
    };
  }
  const savedHost = persisted?.sharedWorkspaceHostLocation?.trim() || '';
  const savedContainer = persisted?.sharedWorkspaceContainerRoot?.trim() || '';
  if (!savedHost || !savedContainer) {
    return {
      enabled: false,
      reason: tr(
        'sandbox.discovery.saveLocations',
        'Save both shared workspace locations before discovering repositories.',
      ),
    };
  }
  const draftHost = draft.sharedWorkspaceHostLocation?.trim() || '';
  const draftContainer = draft.sharedWorkspaceContainerRoot?.trim() || '';
  if (draftHost !== savedHost || draftContainer !== savedContainer) {
    return {
      enabled: false,
      reason: tr(
        'sandbox.discovery.saveLocationChanges',
        'Save workspace location changes before running discovery.',
      ),
    };
  }
  return { enabled: true };
}
