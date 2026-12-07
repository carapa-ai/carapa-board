import i18next from 'i18next';
import type { OAuthAccess, OAuthGrantTarget } from '@/lib/api';

export function describeOAuthTarget(
  target: OAuthGrantTarget,
  name?: string,
  mainLabel: (label: string) => string = (name) =>
    i18next.t('misc:oauth.mainWorkspace', { name }),
): string {
  const label = name || target.folder;
  return target.kind === 'main' ? mainLabel(label) : label;
}

export function describeOAuthAccess(access: OAuthAccess): string {
  return i18next.t(
    access === 'write' ? 'misc:oauth.accessWrite' : 'misc:oauth.accessRead',
  );
}

export function describeOAuthDays(days: number): string {
  return i18next.t('misc:oauth.days', { count: days });
}

/** Path of an MCP endpoint URL (`/mcp/carapa-board`), falling back to the input. */
export function oauthResourcePath(resource: string): string {
  try {
    return new URL(resource).pathname;
  } catch {
    return resource;
  }
}
