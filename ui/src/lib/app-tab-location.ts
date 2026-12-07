/**
 * The App tab's current location per project + App tab URL. Every location
 * change of a mounted App tab (path bar submit, host prefix, app_navigate or
 * chat link, a reported `fields.path` or `location`) is stored here, so
 * remounting the tab — leaving the chat for the Kanban or another project and
 * coming back — restores the page that was open instead of the App tab URL's
 * root. The value lives in module scope and is mirrored into `sessionStorage`
 * (per browser tab, never `localStorage`), so it also survives a page reload
 * in the same browser tab. Conversations of the same project share it (they
 * show the same app); the App tab URL is part of the key, so a remembered
 * value of a different publication is never picked up.
 */

const STORAGE_KEY_PREFIX = 'carapa:app-tab-location:';

const keyOf = (projectId: string, appTabUrl: string): string =>
  `${projectId}\n${appTabUrl}`;

const rememberedInMemory = new Map<string, string>();

function browserSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Remember `location` — an absolute URL that passed the App tab frame guard
 *  against `appTabUrl` — as the App tab's current location for this project
 *  and App tab URL. */
export function rememberAppTabLocation(
  projectId: string,
  appTabUrl: string,
  location: string,
): void {
  const key = keyOf(projectId, appTabUrl);
  rememberedInMemory.set(key, location);
  try {
    browserSessionStorage()?.setItem(STORAGE_KEY_PREFIX + key, location);
  } catch {
    // Storage may be unavailable in restricted browser contexts.
  }
}

/** The remembered location for this project + App tab URL, from module scope
 *  or from `sessionStorage` (which survives a page reload in the same tab). */
export function recallAppTabLocation(
  projectId: string,
  appTabUrl: string,
): string | undefined {
  const key = keyOf(projectId, appTabUrl);
  const cached = rememberedInMemory.get(key);
  if (cached !== undefined) return cached;
  try {
    const stored = browserSessionStorage()?.getItem(STORAGE_KEY_PREFIX + key);
    if (typeof stored === 'string' && stored.length > 0) {
      rememberedInMemory.set(key, stored);
      return stored;
    }
  } catch {
    // Fall through: storage may be unavailable.
  }
  return undefined;
}

/** Drop every remembered App tab location (module scope and `sessionStorage`). */
export function clearRememberedAppTabLocations(): void {
  rememberedInMemory.clear();
  try {
    const storage = browserSessionStorage();
    if (!storage) return;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key !== null && key.startsWith(STORAGE_KEY_PREFIX))
        storage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable in restricted browser contexts.
  }
}
