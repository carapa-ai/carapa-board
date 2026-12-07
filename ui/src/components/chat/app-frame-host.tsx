import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { WorkspaceViewContextFields } from '@/types';

/**
 * Persistent host for the workspace App tab frames, mounted once above the
 * router outlet (`routes/__root.tsx`). Each project (keyed by project id +
 * App tab URL) owns one iframe element that is created here, once, and is
 * never moved in the DOM: moving an iframe re-parents it and reloads its
 * document. `AppTab` only renders a placeholder slot and registers it with
 * this host; while a slot for a project is mounted and its App tab is the
 * active workspace tab, the host positions that project's iframe over the
 * slot (`position: fixed` from the slot's bounding rect, kept aligned with a
 * ResizeObserver plus scroll/resize listeners). Otherwise the iframe stays
 * in the DOM but hidden (`visibility: hidden` + `pointer-events: none`,
 * never `display: none`, which some browsers use to drop or throttle
 * frames), so route changes (Kanban, objectives, another project, settings)
 * do not destroy the framed page's state.
 *
 * At most {@link MAX_LIVE_APP_FRAMES} project frames stay alive; the least
 * recently shown is evicted. An evicted frame, a changed App tab URL, a full
 * page reload, logout/lock (this provider unmounts) and a project losing its
 * App tab URL discard the frame; showing it again starts a fresh frame at
 * the location remembered per project + App tab URL (`lib/app-tab-location`).
 */

/** At most this many live project App frames; the least recently shown is evicted. */
export const MAX_LIVE_APP_FRAMES = 3;

const keyOf = (projectId: string, url: string): string =>
  `${projectId}\n${url}`;

/** The App tab frame guard: the URL must parse, differ from the board origin
 *  and be https (or http while the board itself is http). */
export function appFrameUrlAllowed(url: string): boolean {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.origin !== window.location.origin &&
    (parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && window.location.protocol === 'http:'))
  );
}

/** The publication origin a frame URL passes the guard for, or undefined. */
export function appFrameOrigin(url: string): string | undefined {
  if (!appFrameUrlAllowed(url)) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** What the App tab frame last reported for its current document: the valid
 *  fields, or `'none'` after `fields: null`. */
export type RememberedAppView = WorkspaceViewContextFields | 'none';

// The remembered view per frame key (project id + App tab URL), in module
// scope so it survives the AppTab unmount of a route change; it is cleared
// when the frame is discarded or a new frame document loads.
const rememberedAppViews = new Map<string, RememberedAppView>();

export function readRememberedAppView(
  projectId: string,
  url: string,
): RememberedAppView | undefined {
  return rememberedAppViews.get(keyOf(projectId, url));
}

export function writeRememberedAppView(
  projectId: string,
  url: string,
  view: RememberedAppView,
): void {
  rememberedAppViews.set(keyOf(projectId, url), view);
}

export function clearRememberedAppView(projectId: string, url: string): void {
  rememberedAppViews.delete(keyOf(projectId, url));
}

export function clearAllRememberedAppViews(): void {
  rememberedAppViews.clear();
  rememberedAppFrameStates.clear();
}

/**
 * What the App tab also remembers per frame document, beside the view: the
 * capabilities the app last declared (e.g. `'pick-element'`) and whether the
 * app last reported its pick mode active. Cleared exactly like the remembered
 * view (frame discarded, every load, Reload, changed App tab URL), so it
 * survives the AppTab unmount of a route change but not a new document.
 */
export interface RememberedAppFrameState {
  capabilities: string[];
  pickActive: boolean;
}

const rememberedAppFrameStates = new Map<string, RememberedAppFrameState>();

export function readRememberedAppFrameState(
  projectId: string,
  url: string,
): RememberedAppFrameState | undefined {
  return rememberedAppFrameStates.get(keyOf(projectId, url));
}

export function writeRememberedAppFrameState(
  projectId: string,
  url: string,
  state: RememberedAppFrameState,
): void {
  rememberedAppFrameStates.set(keyOf(projectId, url), state);
}

export function clearRememberedAppFrameState(
  projectId: string,
  url: string,
): void {
  rememberedAppFrameStates.delete(keyOf(projectId, url));
}

/**
 * A placeholder rendered by `AppTab` in place of the iframe. The host shows
 * the project's frame over `element` while the slot is mounted and `active`.
 */
export interface AppFrameSlot {
  id: string;
  projectId: string;
  /** The App tab URL the frame is scoped to; part of the frame key. */
  url: string;
  /** The App tab is the active workspace tab of its conversation. */
  active: boolean;
  element: HTMLElement | null;
  /** Receives the hosted iframe element (or null), so AppTab can navigate it
   *  imperatively and check message sources against its contentWindow. */
  bindFrame: (frame: HTMLIFrameElement | null) => void;
  title: string;
  /** The src attribute the frame should carry: the App tab URL, a restored
   *  location for a new frame, or a pending navigation's target. The host
   *  applies it when it differs from the frame's current src — for an adopted
   *  frame that is exactly a pending navigation, so an unchanged value never
   *  re-navigates (and reloads) the surviving document. */
  src: string;
  /** Reload counter; a changed value starts a new frame document on purpose. */
  reload: number;
  onLoad: () => void;
}

interface AppFrame {
  key: string;
  projectId: string;
  url: string;
  title: string;
  src: string;
  /** React key of the iframe element: bumped on Reload to force a new document. */
  documentKey: number;
  lastSeenReload: number;
  element: HTMLIFrameElement | null;
  bindFrame: ((frame: HTMLIFrameElement | null) => void) | null;
  slot: AppFrameSlot | null;
  lastShown: number;
  refCallback: (element: HTMLIFrameElement | null) => void;
  /** Load handler of the hosted iframe, independent of slot lifetime: every
   *  load is a new frame document, also while the frame is hidden on another
   *  board route. */
  handleLoad: () => void;
}

export interface AppFrameHostApi {
  /** Register or update a slot (called from AppTab's layout effects). */
  sync: (slot: AppFrameSlot) => void;
  /** Drop a slot (AppTab unmounted); the frame itself stays alive, hidden. */
  unsync: (slotId: string) => void;
  /** The project's current App tab URL (null when it has none); frames of the
   *  project with another URL are discarded. Not cleared on unmount, so route
   *  changes keep the frames. */
  declareProjectAppTabUrl: (projectId: string, url: string | null) => void;
  /** Whether a live frame already exists for this project + App tab URL. */
  frameExists: (projectId: string, url: string) => boolean;
  /** The src attribute a live frame for this project + App tab URL currently
   *  carries (its document may have navigated itself since); undefined when
   *  no frame exists. */
  frameSrc: (projectId: string, url: string) => string | undefined;
}

export const AppFrameHostContext = createContext<AppFrameHostApi | null>(null);

export function useAppFrameHost(): AppFrameHostApi | null {
  return useContext(AppFrameHostContext);
}

/** One hosted iframe, positioned over its slot while that slot is shown. */
function AppFrameSurface({ frame }: { frame: AppFrame }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const slotElement = frame.slot?.element ?? null;
  const slotActive = frame.slot?.active ?? false;

  useLayoutEffect(() => {
    if (!slotElement) {
      setRect(null);
      return;
    }
    const measure = () => setRect(slotElement.getBoundingClientRect());
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slotElement);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      window.visualViewport?.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('scroll', measure);
    };
  }, [slotElement, slotActive]);

  const visible =
    !!frame.slot && slotActive && !!rect && rect.width > 0 && rect.height > 0;
  return (
    <div
      data-ui="app-frame-surface"
      data-project={frame.projectId}
      data-app-url={frame.url}
      style={{
        position: 'fixed',
        left: rect?.left ?? 0,
        top: rect?.top ?? 0,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        zIndex: 30,
        visibility: visible ? 'visible' : 'hidden',
        pointerEvents: visible ? 'auto' : 'none',
      }}
    >
      <iframe
        key={frame.documentKey}
        ref={frame.refCallback}
        onLoad={frame.handleLoad}
        data-ui="published-app-frame"
        title={frame.title}
        src={frame.src}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
        allow="fullscreen"
        referrerPolicy="no-referrer"
        className="h-full w-full border-0"
      />
    </div>
  );
}

export function AppFrameHostProvider({ children }: { children: ReactNode }) {
  const framesRef = useRef(new Map<string, AppFrame>());
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((version) => version + 1), []);

  const removeFrame = useCallback((key: string) => {
    const frame = framesRef.current.get(key);
    if (!frame) return;
    if (frame.element) frame.bindFrame?.(null);
    clearRememberedAppView(frame.projectId, frame.url);
    clearRememberedAppFrameState(frame.projectId, frame.url);
    framesRef.current.delete(key);
  }, []);

  const sync = useCallback(
    (slot: AppFrameSlot) => {
      const frames = framesRef.current;
      const key = keyOf(slot.projectId, slot.url);
      // A changed App tab URL for the project discards its previous frames.
      for (const frame of [...frames.values()]) {
        if (frame.projectId === slot.projectId && frame.url !== slot.url)
          removeFrame(frame.key);
      }
      let frame = frames.get(key);
      const newSlot = !frame || frame.slot?.id !== slot.id;
      if (!frame) {
        const created: AppFrame = {
          key,
          projectId: slot.projectId,
          url: slot.url,
          title: slot.title,
          src: slot.src,
          documentKey: 0,
          lastSeenReload: slot.reload,
          element: null,
          bindFrame: null,
          slot: null,
          lastShown: Date.now(),
          refCallback: (element) => {
            created.element = element;
            created.bindFrame?.(element);
          },
          handleLoad: () => {
            // Every load is a new frame document — also while the frame is
            // unslotted (hidden on another board route), so a retained app
            // that reloads or redirects itself while the user is elsewhere
            // forgets its previous remembered view and is asked for the
            // current one. The request goes to the publication origin only,
            // never '*'.
            clearRememberedAppView(created.projectId, created.url);
            clearRememberedAppFrameState(created.projectId, created.url);
            const origin = appFrameOrigin(created.url);
            if (origin)
              created.element?.contentWindow?.postMessage(
                { type: 'carapa:view-context-request' },
                origin,
              );
            created.slot?.onLoad?.();
          },
        };
        frame = created;
        frames.set(key, frame);
      }
      frame.slot = slot;
      frame.bindFrame = slot.bindFrame;
      frame.title = slot.title;
      if (newSlot) {
        // A remounting slot adopts the frame's current document: the src is
        // only applied when it differs — for an adopted frame that is exactly
        // a pending navigation (AppTab passes the frame's own src otherwise),
        // so an unchanged value never re-navigates the frame.
        frame.lastSeenReload = slot.reload;
        if (slot.src !== frame.src) frame.src = slot.src;
        if (frame.element) slot.bindFrame(frame.element);
      } else {
        if (slot.reload !== frame.lastSeenReload) {
          // Reload starts a new frame document on purpose.
          frame.documentKey += 1;
          frame.lastSeenReload = slot.reload;
          clearRememberedAppView(slot.projectId, slot.url);
          clearRememberedAppFrameState(slot.projectId, slot.url);
        }
        if (slot.src !== frame.src) frame.src = slot.src;
      }
      if (slot.active) frame.lastShown = Date.now();
      // Bound the live frames: evict the least recently shown.
      while (frames.size > MAX_LIVE_APP_FRAMES) {
        let oldest: AppFrame | undefined;
        for (const candidate of frames.values()) {
          if (candidate === frame) continue;
          if (!oldest || candidate.lastShown < oldest.lastShown)
            oldest = candidate;
        }
        if (!oldest) break;
        removeFrame(oldest.key);
      }
      bump();
    },
    [bump, removeFrame],
  );

  const unsync = useCallback(
    (slotId: string) => {
      for (const frame of framesRef.current.values()) {
        if (frame.slot?.id !== slotId) continue;
        frame.slot = null;
        if (frame.element) frame.bindFrame?.(null);
        frame.bindFrame = null;
        bump();
      }
    },
    [bump],
  );

  const declareProjectAppTabUrl = useCallback(
    (projectId: string, url: string | null) => {
      for (const frame of [...framesRef.current.values()]) {
        if (frame.projectId !== projectId) continue;
        if (url === null || frame.url !== url) removeFrame(frame.key);
      }
      bump();
    },
    [bump, removeFrame],
  );

  const frameExists = useCallback(
    (projectId: string, url: string) =>
      framesRef.current.has(keyOf(projectId, url)),
    [],
  );

  const frameSrc = useCallback(
    (projectId: string, url: string) =>
      framesRef.current.get(keyOf(projectId, url))?.src,
    [],
  );

  // Lock screen / logout unmounts this shell; drop the module-scope
  // remembered views with the frames.
  useEffect(
    () => () => {
      for (const key of [...framesRef.current.keys()]) removeFrame(key);
      clearAllRememberedAppViews();
    },
    [removeFrame],
  );

  const api = useMemo(
    () => ({ sync, unsync, declareProjectAppTabUrl, frameExists, frameSrc }),
    [sync, unsync, declareProjectAppTabUrl, frameExists, frameSrc],
  );

  return (
    <AppFrameHostContext.Provider value={api}>
      {children}
      {Array.from(framesRef.current.values()).map((frame) => (
        <AppFrameSurface key={frame.key} frame={frame} />
      ))}
    </AppFrameHostContext.Provider>
  );
}
