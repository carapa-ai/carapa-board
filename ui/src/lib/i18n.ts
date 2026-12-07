import { useMemo, useSyncExternalStore } from 'react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { InstalledLocalePack } from '@/lib/api';

/**
 * The single place that sets up UI translations and reads, writes and applies
 * the language preference. Like the theme (lib/theme.ts) the preference is
 * stored per device in localStorage, not in the server account preferences.
 *
 * Languages are folders under src/locales/<lang>/ with a manifest.json and one
 * JSON file per namespace (UI area). They are bundled at build time. English
 * is the source of truth and the fallback for any missing key or namespace.
 * Translations are plain text with {{var}} interpolation: never render one
 * through dangerouslySetInnerHTML (installable packs are untrusted input).
 *
 * Operators can also install language packs on the board
 * (`<DATA_DIR>/locales/<code>/`). After sign-in `loadLanguagePacks()` lists
 * them, adds them to the selector and loads a pack's namespaces on demand
 * through `apiFetch`. A pack with the code of a built-in language is deep
 * merged over it, so built-in strings fill every key the pack lacks, then
 * English. A pack that fails to load never breaks the UI: it logs one warning
 * and keeps the built-in language or English.
 */

/** Stored preference: `system` follows the browser language, else a language code. */
export type LanguagePreference = string;

export interface LanguageInfo {
  code: string;
  name: string;
  version: string;
}

const LANGUAGE_STORAGE_KEY = 'carapa-language';
/** Preference value meaning "follow the browser language". */
export const SYSTEM = 'system';
const FALLBACK_LANGUAGE = 'en';
const DEFAULT_NAMESPACE = 'common';
const PACK_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

// Imported on demand: lib/api pulls in auth and storage-reading modules that
// must not load with i18n (it is imported first, e.g. by the test setup).
const loadApi = () => import('@/lib/api');

type Namespaces = Record<string, Record<string, unknown>>;

// Loaded on first use, not at import: Vite resolves import.meta.glob, but
// `bun test` (which imports this module through the router) does not.
function loadLocales(): {
  resources: Record<string, Namespaces>;
  manifests: LanguageInfo[];
} {
  const files = import.meta.glob<Record<string, unknown>>(
    '../locales/*/*.json',
    { eager: true, import: 'default' },
  );
  const resources: Record<string, Namespaces> = {};
  const manifests: LanguageInfo[] = [];
  for (const [path, content] of Object.entries(files)) {
    const match = /\/locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
    if (!match) continue;
    const [, code, namespace] = match;
    if (namespace === 'manifest') {
      manifests.push({
        code,
        name: String(content.name ?? code),
        version: String(content.version ?? ''),
      });
    } else {
      (resources[code] ??= {})[namespace] = content;
    }
  }
  // Plugin UI strings: plugins/<name>/ui/locales/<lang>.json is namespace
  // `plugin-<name>`.
  const pluginFiles = import.meta.glob<Record<string, unknown>>(
    '../../../plugins/*/ui/locales/*.json',
    { eager: true, import: 'default' },
  );
  for (const [path, content] of Object.entries(pluginFiles)) {
    const match = /\/plugins\/([^/]+)\/ui\/locales\/([^/]+)\.json$/.exec(path);
    if (!match) continue;
    const [, plugin, code] = match;
    (resources[code] ??= {})[`plugin-${plugin}`] = content;
  }
  // English first, then alphabetical by code, so the selector order is stable.
  manifests.sort(
    (a, b) =>
      Number(b.code === FALLBACK_LANGUAGE) -
        Number(a.code === FALLBACK_LANGUAGE) || a.code.localeCompare(b.code),
  );
  return { resources, manifests };
}

let locales: ReturnType<typeof loadLocales> | undefined;
const getLocales = () => (locales ??= loadLocales());

// Installed packs, set by loadLanguagePacks() after sign-in.
let installedPacks: readonly InstalledLocalePack[] = [];
// False until the pack list was fetched, so a saved pack choice is not
// discarded while it is simply not known yet (or the board was unreachable).
let packsListed = false;
// Pack languages whose namespaces are (being) loaded into i18next.
let loadedPacks = new Map<string, Promise<void>>();
let availableLanguages: readonly LanguageInfo[] | undefined;

/**
 * Languages available in the Language selector: the built-in manifests plus
 * installed packs of other codes. Memoized so the array is a stable snapshot.
 */
function getAvailableLanguages(): readonly LanguageInfo[] {
  if (!availableLanguages) {
    const builtIn = getLocales().manifests;
    const known = new Set(builtIn.map((language) => language.code));
    const extra = installedPacks
      .filter((pack) => !known.has(pack.code))
      .map(({ code, name, version }) => ({ code, name, version }));
    availableLanguages = [...builtIn, ...extra];
  }
  return availableLanguages;
}

function isAvailable(code: string | null): code is string {
  return (
    code !== null &&
    getAvailableLanguages().some((language) => language.code === code)
  );
}

function getLanguagePreference(): LanguagePreference {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isAvailable(saved)) return saved;
    // A pack code not installed (yet): keep it until the pack list is known.
    return saved && !packsListed && PACK_CODE.test(saved) ? saved : SYSTEM;
  } catch {
    // localStorage can be unavailable (private mode, blocked storage)
    return SYSTEM;
  }
}

/** First browser language whose primary subtag (`de-AT` → `de`) is available. */
function detectSystemLanguage(): string {
  const requested =
    typeof navigator === 'undefined'
      ? []
      : navigator.languages?.length
        ? navigator.languages
        : [navigator.language];
  for (const tag of requested) {
    const primary = tag?.split('-')[0]?.toLowerCase();
    if (isAvailable(primary ?? null)) return primary;
  }
  return FALLBACK_LANGUAGE;
}

function resolveLanguage(preference: LanguagePreference): string {
  if (preference === SYSTEM) return detectSystemLanguage();
  return isAvailable(preference) ? preference : FALLBACK_LANGUAGE;
}

/**
 * Load the namespaces of the installed pack for `code` (if any) into i18next,
 * merged over the built-in strings. Never rejects: a failure logs one warning.
 */
function loadPack(code: string): Promise<void> {
  const pack = installedPacks.find((candidate) => candidate.code === code);
  if (!pack) return Promise.resolve();
  let loading = loadedPacks.get(code);
  if (!loading) {
    loading = (async () => {
      const failed: string[] = [];
      await Promise.all(
        pack.namespaces.map(async (namespace) => {
          try {
            const { fetchLocalePackNamespace } = await loadApi();
            const bundle = await fetchLocalePackNamespace(code, namespace);
            i18next.addResourceBundle(code, namespace, bundle, true, true);
          } catch {
            failed.push(namespace);
          }
        }),
      );
      if (failed.length) {
        console.warn(
          `[i18n] Language pack "${code}" could not load: ${failed.join(', ')}`,
        );
      }
    })();
    loadedPacks.set(code, loading);
  }
  return loading;
}

/**
 * The active UI language as a BCP 47 tag (`en`, `de`, `pt-BR`), for
 * `Intl`/`toLocale*` date and time formatting. Read it at format time, not at
 * module load: it changes with the language. A code `Intl` rejects falls back
 * to English instead of throwing.
 */
export function uiLocale(): string {
  const tag = i18next.resolvedLanguage ?? i18next.language;
  if (!tag) return FALLBACK_LANGUAGE;
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? FALLBACK_LANGUAGE;
  } catch {
    return FALLBACK_LANGUAGE;
  }
}

type LanguageListener = () => void;
const listeners = new Set<LanguageListener>();

// Snapshot for useLanguage: bumps whenever the preference or pack list changes.
let changeVersion = 0;

function emitLanguageChange(): void {
  changeVersion++;
  for (const listener of listeners) listener();
}

async function applyLanguage(preference: LanguagePreference): Promise<void> {
  const language = resolveLanguage(preference);
  await loadPack(language);
  // A newer choice made while the pack loaded wins.
  if (resolveLanguage(getLanguagePreference()) !== language) return;
  await i18next.changeLanguage(language);
}

/**
 * Fetch the board's installed language packs (call after sign-in), add them
 * to the selector and re-apply the saved choice, which may be a pack. Failure
 * keeps the built-in languages and logs one warning.
 */
export async function loadLanguagePacks(): Promise<void> {
  try {
    const packs = await (await loadApi()).fetchInstalledLocalePacks();
    installedPacks = Array.isArray(packs) ? packs : [];
  } catch {
    console.warn('[i18n] Language packs could not be listed');
    return;
  }
  packsListed = true;
  loadedPacks = new Map();
  availableLanguages = undefined;
  await applyLanguage(getLanguagePreference());
  emitLanguageChange();
}

/**
 * Drop all installed-pack state (call on logout, when no signed request can
 * list packs anymore): the pack list, the loaded pack bundles and the selector
 * cache, then re-apply the saved preference and emit a language change. A
 * saved pack code is no longer available, so it resolves to the built-in
 * fallback (English, see SPEC "Language packs") until the next sign-in loads
 * the packs again; the preference itself is kept, so signing back in restores
 * the pack. A pack installed under a built-in language code resolves to that
 * built-in language with its pristine (pack-free) strings.
 */
export async function resetLanguagePacks(): Promise<void> {
  // Wait for in-flight pack loads so they cannot re-add a bundle after the
  // removal below, then remove the bundles the packs added to i18next.
  for (const [code, loading] of loadedPacks) {
    await loading.catch(() => undefined);
    const pack = installedPacks.find((candidate) => candidate.code === code);
    if (!pack) continue;
    for (const namespace of pack.namespaces) {
      i18next.removeResourceBundle(code, namespace);
      // A pack may use a built-in language code and deep-merge over the
      // built-in bundle; removing the bundle would drop the built-in strings
      // too, so restore the pristine built-in (or plugin) bundle for it.
      const builtIn = getLocales().resources[code]?.[namespace];
      if (builtIn) {
        i18next.addResourceBundle(code, namespace, builtIn, true, true);
      }
    }
  }
  installedPacks = [];
  packsListed = false;
  loadedPacks = new Map();
  availableLanguages = undefined;
  await applyLanguage(getLanguagePreference());
  emitLanguageChange();
}

/**
 * Set up i18next (synchronously, resources are bundled) and apply the stored
 * preference. `pinnedLanguage` overrides the stored preference without
 * persisting it; tests use it to keep rendering English.
 */
export function initI18n(pinnedLanguage?: string): void {
  void i18next.use(initReactI18next).init({
    // i18next keeps `resources` by reference and pack loading deep-merges into
    // the store, so hand it a copy: the pristine built-in bundles in
    // getLocales() must survive pack merges so resetLanguagePacks() can
    // restore them on logout.
    resources: JSON.parse(JSON.stringify(getLocales().resources)) as Record<
      string,
      Namespaces
    >,
    lng: pinnedLanguage ?? resolveLanguage(getLanguagePreference()),
    fallbackLng: FALLBACK_LANGUAGE,
    ns: Object.keys(getLocales().resources[FALLBACK_LANGUAGE] ?? {}),
    defaultNS: DEFAULT_NAMESPACE,
    initAsync: false,
    // An empty string in a pack falls back to English instead of showing blank.
    returnEmptyString: false,
    // React escapes rendered text; escaping here too would double-encode.
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
  const syncHtmlLang = (language: string) => {
    document.documentElement.lang = language;
  };
  i18next.on('languageChanged', syncHtmlLang);
  syncHtmlLang(i18next.language);
  if (pinnedLanguage || typeof window === 'undefined') return;
  // In system mode the app follows browser language changes live.
  window.addEventListener('languagechange', () => {
    if (getLanguagePreference() !== SYSTEM) return;
    void applyLanguage(SYSTEM).then(emitLanguageChange);
  });
}

/** Persist the preference for this device and apply it immediately. */
function setLanguagePreference(preference: LanguagePreference): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, preference);
  } catch {
    // Storage unavailable: still apply for this session.
  }
  emitLanguageChange();
  void applyLanguage(preference);
}

function subscribe(listener: LanguageListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook for the language preference, mirroring `useTheme()`. */
export function useLanguage(): {
  preference: LanguagePreference;
  languages: readonly LanguageInfo[];
  setPreference: (preference: LanguagePreference) => void;
} {
  const version = useSyncExternalStore(subscribe, () => changeVersion);
  const preference = getLanguagePreference();
  const languages = useMemo(() => {
    const available = getAvailableLanguages();
    // A saved pack choice not known yet still needs an option to show.
    return preference === SYSTEM || isAvailable(preference)
      ? available
      : [...available, { code: preference, name: preference, version: '' }];
    // `version` invalidates the memo when the pack list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preference, version]);
  return { preference, languages, setPreference: setLanguagePreference };
}
