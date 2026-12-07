import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { MousePointerClick, RotateCw } from 'lucide-react';
import type { PublishedApp } from '@/lib/api';
import {
  validAppCapabilities,
  validAppViewFields,
} from '@/lib/app-view-context';
import { useAuth } from '@/lib/auth';
import {
  peekPendingAppTabNavigation,
  subscribeAppTabNavigation,
} from '@/lib/app-navigation';
import {
  recallAppTabLocation,
  rememberAppTabLocation,
} from '@/lib/app-tab-location';
import { publishWorkspaceViewContext } from '@/lib/workspace-view-context';
import {
  appFrameUrlAllowed,
  clearRememberedAppView,
  readRememberedAppFrameState,
  readRememberedAppView,
  useAppFrameHost,
  writeRememberedAppFrameState,
  writeRememberedAppView,
  type AppFrameSlot,
  type RememberedAppFrameState,
  type RememberedAppView,
} from './app-frame-host';
import { Button } from '@/components/ui/button';
import { FieldRow } from '@/components/ui/field-row';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import {
  ToolbarIconButton,
  WorkspaceToolbar,
  WorkspaceToolbarRow,
} from './workspace-toolbar';

// The frame guard lives with the frame host; re-exported for existing importers.
export { appFrameUrlAllowed };

/** The URL the App tab frames: the publication URL when an app is published
 *  (enabled and ready), otherwise the sandbox's own web route; the server
 *  reports it as `appUrl` and says where it came from in `appUrlSource`. */
export function publishedAppUrl(
  app: PublishedApp | undefined,
): string | undefined {
  return app?.appUrl;
}

/**
 * Resolve a requested frame navigation against the publication the tab
 * currently shows. Returns the absolute URL, or undefined when the resolved
 * URL does not pass the frame guard or leaves the publication origin.
 */
export function resolveAppNavigationUrl(
  publicationUrl: string,
  requested: unknown,
): string | undefined {
  if (typeof requested !== 'string') return undefined;
  let publication: URL;
  try {
    publication = new URL(publicationUrl);
  } catch {
    return undefined;
  }
  let target: URL;
  try {
    target = new URL(requested, publication);
  } catch {
    return undefined;
  }
  if (!appFrameUrlAllowed(target.href)) return undefined;
  if (target.origin !== publication.origin) return undefined;
  return target.href;
}

/**
 * Resolve a message link against the board location and the publication the
 * App tab shows; undefined when the link does not point at the publication
 * origin (or is not a valid URL).
 */
export function resolvePublishedAppLink(
  publicationUrl: string,
  href: string,
): string | undefined {
  let target: URL;
  try {
    target = new URL(href, window.location.href);
  } catch {
    return undefined;
  }
  return resolveAppNavigationUrl(publicationUrl, target.href);
}

/** What the frame last reported for its current document: the valid fields,
 *  `'none'` after `fields: null`, or `undefined` while nothing is remembered. */
type RememberedView = RememberedAppView | undefined;

/** The `pathname + search + hash` portion of a URL, as the path bar shows it. */
function pathPortionOf(target: string): string {
  try {
    const parsed = new URL(target);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}

/** Normalize a typed path-bar value before the navigation guard resolves it:
 *  a value with a scheme keeps it, so the guard parses it as a URL (and
 *  rejects other origins and non-http(s) schemes); a query-only or hash-only
 *  value keeps resolving against the publication URL; any other bare path is
 *  made root-relative, so it resolves from the publication origin root and not
 *  from a subdirectory of the publication URL. */
function normalizePathInput(draft: string): string {
  const value = draft.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return value;
  if (value.startsWith('?') || value.startsWith('#')) return value;
  return value.startsWith('/') ? value : `/${value}`;
}

export function AppTab({
  projectId,
  url,
  active,
  conversationId,
}: {
  projectId: string;
  url: string;
  active: boolean;
  conversationId: string | null;
}) {
  const { t } = useTranslation('workspace');
  // The persistent frame host above the router outlet owns the iframe
  // element; this component only renders a placeholder slot and registers it.
  const host = useAppFrameHost();
  // Queued app_navigate navigation is only consumed for the signed-in user.
  const userId = useAuth((s) => s.user)?.id ?? '';
  const frame = useRef<HTMLIFrameElement>(null);
  const slotId = useId();
  const slotRef = useRef<HTMLDivElement>(null);
  const [reload, setReload] = useState(0);
  // A navigation that arrived while no frame was mounted (the chat page or
  // the workspace panel was not shown) becomes the frame's first document and
  // wins; it is validated against the current App tab URL before use. A NEW
  // frame otherwise starts at the location remembered for this project + App
  // tab URL when it still passes the guard (a remembered value of another App
  // tab URL or origin is ignored), else at the App tab URL itself. An
  // already-hosted frame instead keeps its own src attribute, so adopting it
  // never re-navigates (and reloads) its surviving document.
  const pendingRaw = peekPendingAppTabNavigation(
    projectId,
    conversationId,
    userId,
  );
  const initialPending =
    pendingRaw !== undefined
      ? resolveAppNavigationUrl(url, pendingRaw)
      : undefined;
  const frameExistedAtMount = host?.frameExists(projectId, url) ?? false;
  const frameExistedAtMountRef = useRef(frameExistedAtMount);
  // The adopted frame's src attribute as it was at mount (before the host's
  // sync can change it), to tell adoption-with-changed-src (the host applies
  // it) from adoption-with-same-src (the pending navigation must be applied
  // imperatively, since an unchanged src prop would not navigate).
  const frameSrcAtMountRef = useRef(host?.frameSrc(projectId, url));
  const initialLocation = (() => {
    if (initialPending !== undefined) return initialPending;
    const remembered = recallAppTabLocation(projectId, url);
    if (remembered !== undefined) {
      const restored = resolveAppNavigationUrl(url, remembered);
      if (restored !== undefined) return restored;
    }
    return url;
  })();
  // The src attribute: the pending navigation, else the hosted frame's own
  // current src, else (new frame) the initial location.
  const initialSrc =
    initialPending ??
    (frameExistedAtMount
      ? (host?.frameSrc(projectId, url) ?? url)
      : initialLocation);
  const [src, setSrc] = useState(initialSrc);
  const srcRef = useRef(src);
  const mountedWithPendingRef = useRef(initialPending !== undefined);
  // The location the frame currently shows (a same-origin URL): set whenever
  // the frame navigates (path bar submit, host prefix, app_navigate/chat link,
  // App tab URL change) and when the app reports its location. Reload reloads
  // it and "Open in new tab" links to it. Kept separate from the frame's src
  // attribute: an adopted hosted frame keeps its attribute (its document may
  // have navigated itself), while the location is what the app last reported.
  const [location, setLocation] = useState(initialLocation);
  const locationRef = useRef(location);
  // Make `next` the current location and remember it for this project + App tab
  // URL (module scope + sessionStorage), so a remount of the App tab restores
  // the page that was open when the user left.
  const updateLocation = useCallback(
    (next: string) => {
      locationRef.current = next;
      setLocation(next);
      rememberAppTabLocation(projectId, url, next);
    },
    [projectId, url],
  );
  // The frame's first document (the App tab URL, a restored location or a
  // pending navigation's target) is also the remembered location.
  const initialLocationRecordedRef = useRef(false);
  useEffect(() => {
    if (initialLocationRecordedRef.current) return;
    initialLocationRecordedRef.current = true;
    rememberAppTabLocation(projectId, url, locationRef.current);
  });
  // The path bar's draft (`pathname + search + hash`) and its validation error.
  const [pathDraft, setPathDraft] = useState(() => pathPortionOf(location));
  const [pathError, setPathError] = useState<string | null>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  // When the hosted frame already exists (the tab was left by a route change,
  // not a frame reload), restore the view its document last reported, so
  // coming back re-publishes it without a new message from the app.
  const [remembered, setRememberedState] = useState<RememberedView>(() =>
    host?.frameExists(projectId, url)
      ? readRememberedAppView(projectId, url)
      : undefined,
  );
  // Keep the remembered view in the frame host's store, so it survives the
  // AppTab unmount of a route change (cleared when the frame or its document
  // is discarded).
  const setRemembered = useCallback(
    (next: RememberedView) => {
      setRememberedState(next);
      if (next === undefined) clearRememberedAppView(projectId, url);
      else writeRememberedAppView(projectId, url, next);
    },
    [projectId, url],
  );
  // What else the frame's current document reported: the capabilities the app
  // declared (e.g. 'pick-element') and whether it last reported its pick mode
  // active. Remembered per frame document in the host's store like the view,
  // so a remounted App tab restores them; reset on load, Reload and an App
  // tab URL change. Capabilities are never put into fields and never published.
  const [frameState, setFrameState] = useState<RememberedAppFrameState>(() => {
    const existing = host?.frameExists(projectId, url)
      ? readRememberedAppFrameState(projectId, url)
      : undefined;
    return existing ?? { capabilities: [], pickActive: false };
  });
  const setFrameStateSynced = useCallback(
    (
      update:
        | RememberedAppFrameState
        | ((prev: RememberedAppFrameState) => RememberedAppFrameState),
    ) => {
      setFrameState((prev) => {
        const next = typeof update === 'function' ? update(prev) : update;
        writeRememberedAppFrameState(projectId, url, next);
        return next;
      });
    },
    [projectId, url],
  );
  const pickElementCapable = frameState.capabilities.includes('pick-element');
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    /* Invalid publication URL. */
  }
  const allowed = appFrameUrlAllowed(url);
  const origin = allowed ? parsed?.origin : undefined;
  const hostname = parsed?.hostname;
  // Point the frame at a resolved same-origin URL and make it the current
  // location: the path bar shows its path and "Open in new tab" links to it.
  // `again` also navigates when the URL equals the current src (an imperative
  // assignment, which a changed src prop would not do).
  const navigateTo = useCallback(
    (resolved: string, again = false) => {
      if (again && frame.current && srcRef.current === resolved)
        frame.current.src = resolved;
      srcRef.current = resolved;
      setSrc(resolved);
      updateLocation(resolved);
      setPathDraft(pathPortionOf(resolved));
      setPathError(null);
    },
    [updateLocation],
  );
  // A changed publication URL or project remounts this component (it is keyed
  // by project + App tab URL in ConversationExplorer), so the initializers
  // above already reset src, location, path input and error to the new URL,
  // and the new URL overwrites the remembered location.
  // Navigate the frame on an app_navigate request. Each request navigates once,
  // also when the URL equals the previous one: assigning src again navigates
  // even when the value is unchanged, which a changed src prop would not.
  useEffect(() => {
    return subscribeAppTabNavigation(
      projectId,
      conversationId,
      (target) => {
        const resolved = resolveAppNavigationUrl(url, target);
        if (!resolved) return;
        if (mountedWithPendingRef.current) {
          mountedWithPendingRef.current = false;
          if (!frameExistedAtMountRef.current) {
            // A new frame was created with this URL as its first document; it
            // navigates on its own.
            navigateTo(resolved);
            return;
          }
          if (frameSrcAtMountRef.current !== resolved) {
            // An adopted frame whose src differed: the host applies the
            // changed src itself when the slot syncs, so only the location
            // state is updated here.
            navigateTo(resolved);
            return;
          }
          // An adopted frame whose src attribute already equals the pending
          // target (its document may have navigated itself elsewhere, e.g.
          // to /edit/7 while src stays the app root): fall through and apply
          // the pending navigation imperatively, once.
        }
        navigateTo(resolved, true);
      },
      userId,
    );
  }, [projectId, conversationId, url, navigateTo, userId]);
  // Listen while the frame is mounted, active or not: an app sends its view
  // when it changes, not on a timer, so the last accepted value is remembered
  // for the current frame document. An invalid message is ignored and the
  // remembered value stays.
  useEffect(() => {
    if (!origin) return;
    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== origin
      )
        return;
      const data = event.data;
      if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        Object.getPrototypeOf(data) !== Object.prototype
      )
        return;
      // The app reports whether its pick mode is on; the toggle follows the
      // last reported state. Anything but a boolean is ignored.
      if (data.type === 'carapa:pick-element-state') {
        if (typeof data.active === 'boolean')
          setFrameStateSynced((prev) => ({ ...prev, pickActive: data.active }));
        return;
      }
      if (data.type !== 'carapa:view-context') return;
      // The optional top-level `capabilities` (e.g. ['pick-element']) are
      // remembered per frame document, never published; an invalid value is
      // ignored on its own and the message is still handled.
      let capabilities: string[] | undefined;
      if (
        data.capabilities !== undefined &&
        validAppCapabilities(data.capabilities)
      )
        capabilities = data.capabilities;
      const rememberCapabilities = () => {
        if (capabilities !== undefined)
          setFrameStateSynced((prev) => ({ ...prev, capabilities }));
      };
      if (data.fields === null) {
        setRemembered('none');
        rememberCapabilities();
        return;
      }
      if (!validAppViewFields(data.fields)) return;
      const fields = data.fields;
      // An app in board mode also reports its current location. An optional
      // top-level `location` string — at most 2048 chars, starting with `/`
      // but not `//`, resolving through the same guard to the App tab URL's
      // origin — wins over `fields.path` (pathname only, sent on every load,
      // popstate and AJAX navigation) and is followed as the full current
      // location including query and hash. An invalid `location` is ignored
      // on its own and the message is still handled with `fields.path`.
      // `location` is never added to `fields` and never published. Both are
      // followed in the path bar and the "Open in new tab" link without
      // touching iframe.src (that would reload the page); the draft is left
      // alone while the input has focus.
      let current: string | undefined;
      const reportedLocation = data.location;
      if (
        typeof reportedLocation === 'string' &&
        reportedLocation.length <= 2048 &&
        reportedLocation.startsWith('/') &&
        !reportedLocation.startsWith('//')
      )
        current = resolveAppNavigationUrl(url, reportedLocation);
      if (current === undefined) {
        const reportedPath = fields.path;
        if (
          typeof reportedPath === 'string' &&
          reportedPath.startsWith('/') &&
          !reportedPath.startsWith('//')
        ) {
          const resolved = resolveAppNavigationUrl(url, reportedPath);
          if (resolved !== undefined) {
            const parsedPath = new URL(resolved);
            current = `${parsedPath.origin}${parsedPath.pathname}`;
          }
        }
      }
      if (current !== undefined) {
        updateLocation(current);
        if (document.activeElement !== pathInputRef.current)
          setPathDraft(pathPortionOf(current));
      }
      setRemembered(fields);
      rememberCapabilities();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, url, updateLocation, setFrameStateSynced]);
  // A new frame document (Reload button, changed publication URL) forgets the
  // remembered view at once, before its load event — and with it the declared
  // capabilities and the pick state. The first run is skipped: a remounted
  // App tab whose hosted frame survived the route change keeps the state of
  // its still-live document.
  const skipInitialClearRef = useRef(true);
  useEffect(() => {
    if (skipInitialClearRef.current) {
      skipInitialClearRef.current = false;
      return;
    }
    setRemembered(undefined);
    setFrameStateSynced({ capabilities: [], pickActive: false });
  }, [url, reload, setRemembered, setFrameStateSynced]);
  // Publish only while the App tab is the active workspace tab; while it is
  // inactive the app publication is cleared. Becoming active again, or a
  // conversation change while active, re-publishes the remembered view.
  useEffect(() => {
    if (!active || !origin || !remembered || remembered === 'none') {
      publishWorkspaceViewContext('app', null);
      return;
    }
    const fields = remembered;
    const selection = [
      'pickedName',
      'selectedName',
      'name',
      'title',
      'id',
      'selectedId',
    ]
      .map((key) => fields[key])
      .find((value) => typeof value === 'string') as string | undefined;
    const label =
      `${t('tabs.app')} · ${hostname}${selection !== undefined ? ` · ${selection}` : ''}`.slice(
        0,
        80,
      );
    publishWorkspaceViewContext('app', { conversationId, label, fields });
  }, [active, origin, hostname, conversationId, remembered, t]);
  // Unmount clears the app publication.
  useEffect(() => () => publishWorkspaceViewContext('app', null), []);
  // Becoming inactive while the app's pick mode is on stops it: the tab posts
  // active:false to the frame window (when it still exists) and the button
  // follows. The same post goes out on unmount, when the hosted frame outlives
  // this component — the last seen frame window is kept in a ref because the
  // host's unsync may already have unbound the element by then.
  const lastFrameWindowRef = useRef<Window | null>(null);
  useEffect(() => {
    if (active || !origin || !frameState.pickActive) return;
    frame.current?.contentWindow?.postMessage(
      { type: 'carapa:pick-element', active: false },
      origin,
    );
    setFrameStateSynced((prev) => ({ ...prev, pickActive: false }));
  }, [active, origin, frameState.pickActive, setFrameStateSynced]);
  // Escape pressed in the board document cancels an active pick as well:
  // after toolbar activation the keyboard focus stays on the toolbar, so the
  // frame's own Escape handler does not fire. The post is idempotent — an app
  // that is not picking ignores active:false.
  useEffect(() => {
    if (!active || !origin || !frameState.pickActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      frame.current?.contentWindow?.postMessage(
        { type: 'carapa:pick-element', active: false },
        origin,
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, origin, frameState.pickActive]);
  useEffect(
    () => () => {
      if (!origin) return;
      const rememberedState = readRememberedAppFrameState(projectId, url);
      if (!rememberedState?.pickActive) return;
      // The pick mode is stopped, so the remembered state follows.
      writeRememberedAppFrameState(projectId, url, {
        ...rememberedState,
        pickActive: false,
      });
      const frameWindow =
        frame.current?.contentWindow ?? lastFrameWindowRef.current;
      frameWindow?.postMessage(
        { type: 'carapa:pick-element', active: false },
        origin,
      );
    },
    [origin, projectId, url],
  );
  // The Pick element toggle: while the app declared the 'pick-element'
  // capability for the current frame document, clicking posts the new pick
  // state to the frame window with the App tab URL's origin as targetOrigin;
  // the button's pressed state follows what the app last reported.
  const togglePickElement = () => {
    if (!origin) return;
    const frameWindow = frame.current?.contentWindow;
    if (!frameWindow) return;
    lastFrameWindowRef.current = frameWindow;
    frameWindow.postMessage(
      { type: 'carapa:pick-element', active: !frameState.pickActive },
      origin,
    );
  };
  // Every load is a new frame document: forget the remembered view, the
  // declared capabilities and the pick state, and clear the publication. The
  // hosted frame's own load handler (app-frame-host) also runs while the frame
  // is unslotted and asks the app for its current view; the fallback inline
  // iframe (no host) asks here. The request carries only its type and is
  // posted to the publication origin, never '*'.
  const onLoad = () => {
    setRemembered(undefined);
    setFrameStateSynced({ capabilities: [], pickActive: false });
    publishWorkspaceViewContext('app', null);
    if (frame.current?.contentWindow)
      lastFrameWindowRef.current = frame.current.contentWindow;
    if (!host && origin)
      frame.current?.contentWindow?.postMessage(
        { type: 'carapa:view-context-request' },
        origin,
      );
  };
  // Adopting a surviving frame whose document loaded while this tab was
  // unmounted: the load-time request's answer arrived with no listener, so
  // when nothing is remembered ask for the current view again on mount.
  useEffect(() => {
    if (!host || !frameExistedAtMountRef.current || !origin) return;
    if (readRememberedAppView(projectId, url) !== undefined) return;
    frame.current?.contentWindow?.postMessage(
      { type: 'carapa:view-context-request' },
      origin,
    );
  }, [host, origin, projectId, url]);
  // Register the placeholder slot with the persistent frame host: the host
  // owns the iframe element (created once, never re-parented, so its document
  // survives route changes) and positions it over the slot while this App tab
  // is mounted and active. `bindFrame` hands this component the hosted element
  // for imperative src assignments, the load-time request and the message
  // source check.
  const bindFrame = useCallback((element: HTMLIFrameElement | null) => {
    frame.current = element;
    if (element?.contentWindow)
      lastFrameWindowRef.current = element.contentWindow;
  }, []);
  const buildSlot = (): AppFrameSlot => ({
    id: slotId,
    projectId,
    url,
    active,
    element: slotRef.current,
    bindFrame,
    title: t('tabs.app'),
    src,
    reload,
    onLoad,
  });
  useLayoutEffect(() => {
    if (!host || !allowed) return;
    host.sync(buildSlot());
    return () => host.unsync(slotId);
    // Re-register when the frame identity (project, App tab URL) changes; the
    // effect below keeps the slot's live values current on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, allowed, slotId, projectId, url]);
  useLayoutEffect(() => {
    if (!host || !allowed) return;
    host.sync(buildSlot());
  });
  // Submit the path bar: normalize the typed value (bare paths are
  // root-relative, scheme URLs stay URLs) and resolve it against the
  // publication URL with the same guard as app_navigate; a value that fails
  // it leaves the frame unchanged and shows a brief inline error.
  const submitPath = () => {
    if (!allowed) return;
    const resolved = resolveAppNavigationUrl(
      url,
      normalizePathInput(pathDraft),
    );
    if (!resolved) {
      setPathError(t('app.invalidPath'));
      return;
    }
    navigateTo(resolved, true);
  };
  return (
    <div data-ui="published-app-panel" className="flex h-full min-h-0 flex-col">
      <WorkspaceToolbar className="pr-2">
        <WorkspaceToolbarRow>
          <FieldRow
            as="form"
            compact
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              submitPath();
            }}
          >
            <Tooltip content={t('app.hostReset')} side="bottom">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-ui="app-host-reset"
                aria-label={t('app.hostReset')}
                disabled={!allowed}
                onClick={() => {
                  // The host prefix resets navigation to the base publication URL.
                  if (allowed) navigateTo(url, true);
                }}
                className="max-w-40 shrink-0 truncate px-2 text-xs text-muted-foreground"
              >
                {parsed?.hostname || url}
              </Button>
            </Tooltip>
            <Input
              ref={pathInputRef}
              compact
              data-ui="app-path-input"
              aria-label={t('app.pathLabel')}
              value={pathDraft}
              disabled={!allowed}
              onChange={(event) => {
                setPathDraft(event.target.value);
                setPathError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setPathDraft(pathPortionOf(locationRef.current));
                  setPathError(null);
                }
              }}
              className="min-w-0 flex-1"
            />
          </FieldRow>
          <ToolbarIconButton
            label={t('app.reload')}
            disabled={!allowed}
            onClick={() => {
              // Reload starts a new frame document on the current location
              // (not necessarily the publication root).
              const target = locationRef.current;
              srcRef.current = target;
              setSrc(target);
              setReload((n) => n + 1);
            }}
          >
            <RotateCw className="size-4" />
          </ToolbarIconButton>
          {pickElementCapable && (
            <ToolbarIconButton
              label={t('app.pickElement')}
              aria-pressed={frameState.pickActive}
              disabled={!allowed}
              data-ui="app-pick-element-toggle"
              onClick={togglePickElement}
            >
              <MousePointerClick className="size-4" />
            </ToolbarIconButton>
          )}
          <a
            className="text-xs underline"
            href={allowed ? location : url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('app.open')}
          </a>
        </WorkspaceToolbarRow>
        {pathError && (
          <p role="alert" className="text-xs text-destructive">
            {pathError}
          </p>
        )}
      </WorkspaceToolbar>
      {allowed ? (
        host ? (
          // Placeholder slot: the host positions the project's persistent
          // iframe over this element while the App tab is shown.
          <div
            ref={slotRef}
            data-ui="published-app-slot"
            className="min-h-0 w-full flex-1"
          />
        ) : (
          <iframe
            key={reload}
            ref={frame}
            onLoad={onLoad}
            data-ui="published-app-frame"
            title={t('tabs.app')}
            src={src}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            allow="fullscreen"
            referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0"
          />
        )
      ) : (
        <p
          data-ui="published-app-unavailable"
          className="pt-2 text-xs text-muted-foreground"
        >
          {t('app.unavailable')}
        </p>
      )}
    </div>
  );
}
