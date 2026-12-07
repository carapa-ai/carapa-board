import i18next from 'i18next';

// Copy of the server rules in `src/lib/git-ref-name.ts`; keep the two in sync.
// Empty values are valid (they fall back to the default / no repository).

function isValidGitBranchName(name: string): boolean {
  if (!name || name === '@') return false;
  if (/[\s\x00-\x1f\x7f~^:?*[\\]/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) {
    return false;
  }
  if (name.startsWith('-') || name.startsWith('/')) return false;
  if (name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
    return false;
  }
  return name
    .split('/')
    .every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

export function defaultBranchError(value: string | undefined): string | null {
  return !value || isValidGitBranchName(value)
    ? null
    : i18next.t('project-infra:repository.validation.branch');
}

/**
 * Only the name format is validated client-side: an invalid name blocks
 * Save before any request. The equality with the default branch is the
 * server's call (400 on save), so it is just an inline hint here.
 */
export function releaseBranchNameError(
  value: string | undefined,
): string | null {
  return value && !isValidGitBranchName(value)
    ? i18next.t('project-infra:repository.validation.branch')
    : null;
}

/**
 * The release branch must be a valid branch name and differ from the
 * effective default branch (empty default branch means `develop`).
 */
export function releaseBranchError(
  value: string | undefined,
  defaultBranch: string | undefined,
): string | null {
  const nameError = releaseBranchNameError(value);
  if (nameError || !value) return nameError;
  const effectiveDefault = defaultBranch?.trim() || 'develop';
  return value.trim() === effectiveDefault
    ? i18next.t(
        'project-infra:repository.validation.releaseBranchSameAsDefault',
      )
    : null;
}

export function repositoryUrlError(value: string | undefined): string | null {
  if (!value) return null;
  return /[\s\x00-\x1f\x7f]/.test(value) || value.startsWith('-')
    ? i18next.t('project-infra:repository.validation.url')
    : null;
}
