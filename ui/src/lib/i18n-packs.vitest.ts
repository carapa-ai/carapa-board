import { beforeEach, describe, expect, it, vi } from 'vitest';

// The pack API is fetched lazily by lib/i18n through lib/api; mock it here.
const fetchInstalledLocalePacks = vi.fn();
const fetchLocalePackNamespace = vi.fn();
vi.mock('@/lib/api', () => ({
  fetchInstalledLocalePacks: (...args: unknown[]) =>
    fetchInstalledLocalePacks(...args),
  fetchLocalePackNamespace: (...args: unknown[]) =>
    fetchLocalePackNamespace(...args),
}));

import i18next from 'i18next';
import { loadLanguagePacks, resetLanguagePacks } from './i18n';

const PACK_CODE = 'fr';
const BUILTIN_OVERRIDE_CODE = 'de';

beforeEach(() => {
  fetchInstalledLocalePacks.mockReset();
  fetchLocalePackNamespace.mockReset();
  window.localStorage.clear();
});

describe('language pack lifecycle (sign-in / logout)', () => {
  it('resets a non-built-in pack to the built-in fallback and restores it on the next sign-in', async () => {
    fetchInstalledLocalePacks.mockResolvedValue([
      {
        code: PACK_CODE,
        name: 'Français',
        version: '1.0.0',
        namespaces: ['common'],
      },
    ]);
    fetchLocalePackNamespace.mockResolvedValue({ retry: 'Réessayer' });
    window.localStorage.setItem('carapa-language', PACK_CODE);

    await loadLanguagePacks();
    expect(i18next.language).toBe(PACK_CODE);
    expect(i18next.t('common:retry', { lng: PACK_CODE })).toBe('Réessayer');

    // Logout: the pack code is no longer available, so the saved choice shows
    // the built-in fallback (English) and the pack bundle is gone.
    await resetLanguagePacks();
    expect(i18next.language).toBe('en');
    expect(i18next.t('common:retry')).toBe('Retry');
    expect(i18next.hasResourceBundle(PACK_CODE, 'common')).toBe(false);
    // The preference itself is kept, so signing back in restores the pack.
    expect(window.localStorage.getItem('carapa-language')).toBe(PACK_CODE);

    await loadLanguagePacks();
    expect(i18next.language).toBe(PACK_CODE);
    expect(i18next.t('common:retry', { lng: PACK_CODE })).toBe('Réessayer');
  });

  it('restores the pristine built-in bundle of a pack installed under a built-in code', async () => {
    fetchInstalledLocalePacks.mockResolvedValue([
      {
        code: BUILTIN_OVERRIDE_CODE,
        name: 'Deutsch (Pack)',
        version: '1.0.0',
        namespaces: ['board'],
      },
    ]);
    fetchLocalePackNamespace.mockResolvedValue({
      card: { objective: { heldTooltip: 'PACK held' } },
    });
    window.localStorage.setItem('carapa-language', BUILTIN_OVERRIDE_CODE);

    await loadLanguagePacks();
    expect(i18next.language).toBe(BUILTIN_OVERRIDE_CODE);
    // The pack deep-merges over the built-in strings.
    expect(i18next.t('board:card.objective.heldTooltip', { lng: 'de' })).toBe(
      'PACK held',
    );

    await resetLanguagePacks();
    // The built-in language is still available, so the preference resolves to
    // it — with its pristine built-in strings, not the pack's and not English.
    expect(i18next.language).toBe(BUILTIN_OVERRIDE_CODE);
    expect(i18next.t('board:card.objective.heldTooltip', { lng: 'de' })).toBe(
      '{{label}} ({{status}}) – die Arbeit startet nicht automatisch',
    );

    // Signing back in merges the pack over the restored built-in bundle again.
    await loadLanguagePacks();
    expect(i18next.t('board:card.objective.heldTooltip', { lng: 'de' })).toBe(
      'PACK held',
    );
    expect(i18next.t('board:card.objective.aria', { lng: 'de' })).toBe(
      'Ziel: {{label}}',
    );
  });
});
