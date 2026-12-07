// @vitest-environment-options {"url":"https://board.example.test/"}
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  publishWorkspaceViewContext,
  snapshotWorkspaceViewContext,
} from '@/lib/workspace-view-context';
import {
  clearPendingAppNavigateEvents,
  dispatchAppNavigateEvent,
  peekPendingAppNavigateEvent,
  requestAppTabNavigation,
  takePendingAppNavigateEvent,
  takePendingAppTabNavigation,
} from '@/lib/app-navigation';
import { clearRememberedAppTabLocations } from '@/lib/app-tab-location';
import {
  clearAllRememberedAppViews,
  readRememberedAppView,
} from './app-frame-host';
import { AppFrameHostProvider } from './app-frame-host';
import {
  ConversationExplorer,
  type ConversationTabValue,
} from './conversation-explorer';
import { resolveAppNavigationUrl, resolvePublishedAppLink } from './app-tab';
import { ComposerWorkspaceViewContext } from './composer-workspace-view-context';
import type { PublishedApp } from '@/lib/api';

afterEach(() => {
  // Drop a navigation that no mounted frame consumed.
  takePendingAppTabNavigation('p1', 'c1', 'u1');
  takePendingAppTabNavigation('p1', 'c2', 'u1');
  // Drop app_navigate events retained outside the chat page.
  clearPendingAppNavigateEvents();
  // Drop locations remembered by an unmounted App tab.
  clearRememberedAppTabLocations();
  // Drop views remembered by a hosted frame.
  clearAllRememberedAppViews();
  state.publicationLoading = false;
  state.publications = undefined;
});

const state = vi.hoisted(() => ({
  publication: {
    enabled: true,
    ready: true,
    url: 'https://app.example.test/',
    appUrl: 'https://app.example.test/',
  } as PublishedApp,
  // Per-project publications for multi-project scenarios; falls back to
  // `publication` (project p1) when unset.
  publications: undefined as Record<string, PublishedApp> | undefined,
  // While set, the publication query is still loading (no data yet), like
  // after the query cache entry was garbage-collected and the refetch is in
  // flight.
  publicationLoading: false,
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
}));
vi.mock('@/hooks/use-projects', () => ({
  useProject: () => ({ data: { id: 'p1' } }),
}));
vi.mock('@/hooks/use-sandbox', () => ({
  usePublishedApp: (projectId?: string) => ({
    data: state.publicationLoading
      ? undefined
      : (state.publications?.[projectId ?? 'p1'] ?? state.publication),
    isSuccess: !state.publicationLoading,
  }),
}));
vi.mock('@/hooks/use-app-config', () => ({
  useAppConfig: () => ({ data: undefined }),
}));
vi.mock('@/lib/plugin-ui', () => ({ getPluginUis: () => [] }));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { user: { id: string } | null }) => unknown) =>
    select({ user: { id: 'u1' } }),
}));
vi.mock('./bash-tab', () => ({ BashTab: () => null }));
vi.mock('./browser-tab', () => ({ BrowserTab: () => null }));
vi.mock('./changes-tab', () => ({ ChangesTab: () => null }));
vi.mock('./files-tab', () => ({ FilesTab: () => null }));

function mount() {
  return render(
    <AppFrameHostProvider>
      <ConversationExplorer project_id="p1" conversation_id={null} />
    </AppFrameHostProvider>,
  );
}
describe('published app workspace', () => {
  const fields = { app: 'demo', selectedName: 'mast', selectedId: 'o12' };
  const badFields = [
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, i])),
    { name: 'x'.repeat(257) },
    { nested: {} },
  ];
  const renderExplorer = (
    conversationId: string,
    tabValue: ConversationTabValue,
    projectId = 'p1',
  ) => (
    <AppFrameHostProvider>
      <ConversationExplorer
        project_id={projectId}
        conversation_id={conversationId}
        tabValue={tabValue}
        onTabValueChange={() => {}}
      />
      <ComposerWorkspaceViewContext conversationId={conversationId} />
    </AppFrameHostProvider>
  );
  it('remembers the frame view while inactive and publishes it only while active', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = render(renderExplorer('c1', 'files'));
    const frame = view.container.querySelector('iframe')!;
    const send = (
      data: unknown,
      source = frame.contentWindow,
      origin = 'https://app.example.test',
    ) =>
      fireEvent(window, new MessageEvent('message', { data, source, origin }));
    // Listened while another workspace tab is active, but not published.
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    // Messages from another window, another origin, another type or with
    // invalid fields change nothing.
    for (const bad of badFields)
      send({ type: 'carapa:view-context', fields: bad });
    send({ type: 'other', fields });
    send({ type: 'carapa:view-context', fields: null }, window);
    send(
      { type: 'carapa:view-context', fields: null },
      frame.contentWindow,
      'https://other.example.test',
    );
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    // Becoming active publishes the remembered view without a new message.
    view.rerender(renderExplorer('c1', 'app'));
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    expect(screen.getByText('App · app.example.test · mast')).toBeTruthy();
    for (const bad of badFields)
      send({ type: 'carapa:view-context', fields: bad });
    send({ type: 'other', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    // Inactive clears the publication; active again re-publishes the
    // remembered view without a new message from the app.
    view.rerender(renderExplorer('c1', 'files'));
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    view.rerender(renderExplorer('c1', 'app'));
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    expect(screen.getByText('App · app.example.test · mast')).toBeTruthy();
    // A conversation change while active publishes for the new conversation.
    view.rerender(renderExplorer('c2', 'app'));
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    expect(snapshotWorkspaceViewContext('c2')).toEqual({
      plugin: 'app',
      fields,
    });
    // `fields: null` is remembered as "none" and clears while active.
    send({ type: 'carapa:view-context', fields: null });
    expect(snapshotWorkspaceViewContext('c2')).toBeUndefined();
    view.rerender(renderExplorer('c2', 'files'));
    view.rerender(renderExplorer('c2', 'app'));
    expect(snapshotWorkspaceViewContext('c2')).toBeUndefined();
    // A new valid view publishes again.
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c2')).toEqual({
      plugin: 'app',
      fields,
    });
    // Unmount leaves another plugin's publication alone.
    publishWorkspaceViewContext('mail', {
      conversationId: 'c2',
      label: 'Mail',
      fields: {},
    });
    view.unmount();
    expect(snapshotWorkspaceViewContext('c2')?.plugin).toBe('mail');
    publishWorkspaceViewContext('mail', null);
  });
  it('asks the app for its view after every load', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = render(renderExplorer('c1', 'app'));
    const frame = view.container.querySelector('iframe')!;
    const send = (
      data: unknown,
      source = frame.contentWindow,
      origin = 'https://app.example.test',
    ) =>
      fireEvent(window, new MessageEvent('message', { data, source, origin }));
    const postMessage = vi.spyOn(frame.contentWindow as Window, 'postMessage');
    // A message received before the first load is cleared by that load,
    // which also sends exactly one request to the publication origin.
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    fireEvent.load(frame);
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'carapa:view-context-request' },
      'https://app.example.test',
    );
    expect(Object.keys(postMessage.mock.calls[0][0])).toEqual(['type']);
    // A message that arrives after the request is published.
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    // Every load asks again; the request carries only its type.
    fireEvent.load(frame);
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(2);
    for (const call of postMessage.mock.calls)
      expect(call).toEqual([
        { type: 'carapa:view-context-request' },
        'https://app.example.test',
      ]);
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    postMessage.mockRestore();
  });
  it('forgets the remembered view at once on reload and on a new publication URL', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = render(renderExplorer('c1', 'app'));
    let frame = view.container.querySelector('iframe')!;
    const send = (
      data: unknown,
      source = frame.contentWindow,
      origin = 'https://app.example.test',
    ) =>
      fireEvent(window, new MessageEvent('message', { data, source, origin }));
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    // Reload creates a new frame document and forgets the remembered view at
    // once, before its load.
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    frame = view.container.querySelector('iframe')!;
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    const postMessage = vi.spyOn(frame.contentWindow as Window, 'postMessage');
    fireEvent.load(frame);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'carapa:view-context-request' },
      'https://app.example.test',
    );
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    send({ type: 'carapa:view-context', fields });
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    // A changed publication URL forgets at once too; the request then goes to
    // the new origin and the old origin's messages are ignored.
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app2.example.test/',
      appUrl: 'https://app2.example.test/',
    };
    view.rerender(renderExplorer('c1', 'app'));
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    // jsdom gives the frame a fresh contentWindow when its src changes.
    postMessage.mockRestore();
    frame = view.container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe('https://app2.example.test/');
    const postMessage2 = vi.spyOn(frame.contentWindow as Window, 'postMessage');
    send(
      { type: 'carapa:view-context', fields },
      frame.contentWindow,
      'https://app.example.test',
    );
    expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
    fireEvent.load(frame);
    expect(postMessage2).toHaveBeenCalledTimes(1);
    expect(postMessage2).toHaveBeenCalledWith(
      { type: 'carapa:view-context-request' },
      'https://app2.example.test',
    );
    send(
      { type: 'carapa:view-context', fields },
      frame.contentWindow,
      'https://app2.example.test',
    );
    expect(snapshotWorkspaceViewContext('c1')).toEqual({
      plugin: 'app',
      fields,
    });
    postMessage2.mockRestore();
  });
  it('shows a persistent sandboxed frame and reloads only on request', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = mount();
    expect(screen.getByRole('tab', { name: 'App' })).toBeTruthy();
    const frame = view.container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe(state.publication.url);
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
    );
    expect(frame.getAttribute('allow')).toBe('fullscreen');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    state.publication = { ...state.publication };
    view.rerender(
      <AppFrameHostProvider>
        <ConversationExplorer project_id="p1" conversation_id={null} />
      </AppFrameHostProvider>,
    );
    expect(view.container.querySelector('iframe')).toBe(frame);
    fireEvent.click(screen.getByRole('tab', { name: 'App' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(view.container.querySelector('iframe')).not.toBe(frame);
  });
  it.each([
    { enabled: false, ready: true, url: 'https://app.example.test/' },
    { enabled: true, ready: false, url: 'https://app.example.test/' },
    { enabled: true, ready: true, url: '' },
  ])('hides an unavailable publication', (publication) => {
    state.publication = publication;
    mount();
    expect(screen.queryByRole('tab', { name: 'App' })).toBeNull();
  });
  it.each([
    'https://board.example.test/',
    'javascript:alert(1)',
    'data:text/html,test',
    'blob:https://app.example.test/id',
    'file:///tmp/a',
    'not a url',
    'http://app.example.test/',
  ])('refuses %s', (url) => {
    state.publication = { enabled: true, ready: true, url, appUrl: url };
    const view = mount();
    expect(view.container.querySelector('iframe')).toBeNull();
    expect(
      view.container.querySelector('[data-ui="published-app-unavailable"]'),
    ).toBeTruthy();
    expect(view.container.querySelector('a[target="_blank"]')).toBeTruthy();
  });
  it('creates the frame with a pending navigation as its first document, then navigates on later requests', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    // The request arrives while the panel (and so the frame) is not mounted.
    act(() => {
      requestAppTabNavigation(
        'p1',
        'c1',
        'https://app.example.test/#model=a&select=b',
        'u1',
      );
    });
    const view = render(renderExplorer('c1', 'app'));
    const frame = view.container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe(
      'https://app.example.test/#model=a&select=b',
    );
    act(() => {
      requestAppTabNavigation(
        'p1',
        'c1',
        'https://app.example.test/invoice/42',
        'u1',
      );
    });
    expect(frame.getAttribute('src')).toBe(
      'https://app.example.test/invoice/42',
    );
  });
  it('keeps a pending navigation scoped to its conversation', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    // The request arrives while the panel is not mounted, for conversation c1.
    act(() => {
      requestAppTabNavigation(
        'p1',
        'c1',
        'https://app.example.test/#model=a',
        'u1',
      );
    });
    // Another conversation's App tab does not consume it.
    const other = render(renderExplorer('c2', 'app'));
    expect(other.container.querySelector('iframe')!.getAttribute('src')).toBe(
      'https://app.example.test/',
    );
    other.unmount();
    // The conversation the request was meant for still gets it as first document.
    const view = render(renderExplorer('c1', 'app'));
    expect(view.container.querySelector('iframe')!.getAttribute('src')).toBe(
      'https://app.example.test/#model=a',
    );
  });
  it('navigates the frame once per request, also when the URL is unchanged', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = render(renderExplorer('c1', 'app'));
    const frame = view.container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe('https://app.example.test/');
    act(() => {
      requestAppTabNavigation(
        'p1',
        'c1',
        'https://app.example.test/#model=a',
        'u1',
      );
    });
    expect(frame.getAttribute('src')).toBe('https://app.example.test/#model=a');
    // The same request again navigates again: an imperative assignment of src,
    // which a changed src prop would not do for an identical value.
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      'src',
    )!;
    const assignments: string[] = [];
    Object.defineProperty(frame, 'src', {
      configurable: true,
      get: descriptor.get,
      set(value: string) {
        assignments.push(value);
        descriptor.set!.call(frame, value);
      },
    });
    act(() => {
      requestAppTabNavigation(
        'p1',
        'c1',
        'https://app.example.test/#model=a',
        'u1',
      );
    });
    expect(assignments).toEqual(['https://app.example.test/#model=a']);
    expect(frame.getAttribute('src')).toBe('https://app.example.test/#model=a');
  });
  it('ignores navigation requests that leave the publication origin or fail the frame guard', () => {
    state.publication = {
      enabled: true,
      ready: true,
      url: 'https://app.example.test/',
      appUrl: 'https://app.example.test/',
    };
    const view = render(renderExplorer('c1', 'app'));
    const frame = view.container.querySelector('iframe')!;
    act(() => {
      requestAppTabNavigation('p1', 'c1', 'https://other.example.test/x', 'u1');
      requestAppTabNavigation('p1', 'c1', 'javascript:alert(1)', 'u1');
      requestAppTabNavigation('p1', 'c1', 'https://board.example.test/x', 'u1');
    });
    expect(frame.getAttribute('src')).toBe('https://app.example.test/');
  });
  it('resolves navigation and link URLs against the shown publication only', () => {
    expect(resolveAppNavigationUrl('https://app.example.test/', '#a')).toBe(
      'https://app.example.test/#a',
    );
    expect(
      resolveAppNavigationUrl('https://app.example.test/', '/p?x=1#y'),
    ).toBe('https://app.example.test/p?x=1#y');
    expect(
      resolveAppNavigationUrl(
        'https://app.example.test/',
        'https://other.example.test/#a',
      ),
    ).toBeUndefined();
    expect(
      resolvePublishedAppLink(
        'https://app.example.test/',
        'https://app.example.test/x?y=1#z',
      ),
    ).toBe('https://app.example.test/x?y=1#z');
    expect(
      resolvePublishedAppLink('https://app.example.test/', '/chat/p1'),
    ).toBeUndefined();
    expect(
      resolvePublishedAppLink(
        'https://app.example.test/',
        'https://other.example.test/',
      ),
    ).toBeUndefined();
  });
  describe('path bar', () => {
    type View = ReturnType<typeof render>;
    const rootPublication = () => {
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app.example.test/',
        appUrl: 'https://app.example.test/',
      };
    };
    const pathInput = (view: View) =>
      view.container.querySelector(
        'input[data-ui="app-path-input"]',
      ) as HTMLInputElement;
    const openLink = (view: View) =>
      view.container.querySelector('a[target="_blank"]') as HTMLAnchorElement;
    const hostButton = () =>
      screen.getByRole('button', { name: "Return to the app's home page" });
    const alertOf = (view: View) =>
      view.container.querySelector('[role="alert"]');
    const submitPath = (view: View, value: string) => {
      const input = pathInput(view);
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest('form')!);
    };
    it('navigates to a typed path, normalizes the input and syncs the open link', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/',
      );
      // With and without a leading slash; submitting the URL that is already
      // loaded still navigates (an imperative src assignment).
      for (const typed of ['/admin', 'admin']) {
        submitPath(view, typed);
        expect(frame.getAttribute('src')).toBe(
          'https://app.example.test/admin',
        );
        expect(pathInput(view).value).toBe('/admin');
        expect(openLink(view).getAttribute('href')).toBe(
          'https://app.example.test/admin',
        );
      }
      // A pasted full same-origin URL resolves to the same origin and is
      // normalized to its path portion.
      submitPath(view, 'https://app.example.test/admin?tab=1#top');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/admin?tab=1#top',
      );
      expect(pathInput(view).value).toBe('/admin?tab=1#top');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin?tab=1#top',
      );
      // Query-only and hash-only inputs.
      submitPath(view, '?q=1');
      expect(frame.getAttribute('src')).toBe('https://app.example.test/?q=1');
      submitPath(view, '#section');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/#section',
      );
      expect(pathInput(view).value).toBe('/#section');
    });
    it('resolves bare path inputs from the publication origin root, not a subdirectory', () => {
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app.example.test/site/',
        appUrl: 'https://app.example.test/site/',
      };
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      expect(frame.getAttribute('src')).toBe('https://app.example.test/site/');
      expect(pathInput(view).value).toBe('/site/');
      // A bare path resolves from the origin root, not from /site/.
      submitPath(view, 'admin');
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(pathInput(view).value).toBe('/admin');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin',
      );
      // A leading slash behaves the same way.
      submitPath(view, '/pages');
      expect(frame.getAttribute('src')).toBe('https://app.example.test/pages');
      // Query-only and hash-only inputs keep resolving against the
      // publication URL.
      submitPath(view, '?q=1');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/site/?q=1',
      );
      submitPath(view, '#top');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/site/#top',
      );
      // A pasted full same-origin URL is parsed as a URL and kept as-is,
      // including its subdirectory.
      submitPath(view, 'https://app.example.test/site/admin?x=1');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/site/admin?x=1',
      );
      expect(pathInput(view).value).toBe('/site/admin?x=1');
      // Cross-origin URLs are still rejected.
      submitPath(view, 'https://other.example.test/x');
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/site/admin?x=1',
      );
      expect(alertOf(view)).toBeTruthy();
    });
    it('navigates again when the submitted URL equals the loaded one', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      submitPath(view, '/admin');
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLIFrameElement.prototype,
        'src',
      )!;
      const assignments: string[] = [];
      Object.defineProperty(frame, 'src', {
        configurable: true,
        get: descriptor.get,
        set(value: string) {
          assignments.push(value);
          descriptor.set!.call(frame, value);
        },
      });
      submitPath(view, 'https://app.example.test/admin');
      expect(assignments).toEqual(['https://app.example.test/admin']);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
    });
    it('rejects paths that leave the publication origin and clears the error on edit or Escape', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      for (const typed of [
        'https://other.example.test/x',
        'javascript:alert(1)',
      ]) {
        submitPath(view, typed);
        // The frame is unchanged, the draft keeps the typed value and an
        // inline error is shown below the toolbar row.
        expect(frame.getAttribute('src')).toBe('https://app.example.test/');
        expect(pathInput(view).value).toBe(typed);
        expect(alertOf(view)?.textContent).toBe(
          'Only pages of this app can be opened, for example /admin',
        );
      }
      // Editing the input clears the error.
      fireEvent.change(pathInput(view), { target: { value: '/x' } });
      expect(alertOf(view)).toBeNull();
      // Escape clears the error and restores the current location's path.
      submitPath(view, 'https://other.example.test/x');
      expect(alertOf(view)).toBeTruthy();
      fireEvent.keyDown(pathInput(view), { key: 'Escape' });
      expect(alertOf(view)).toBeNull();
      expect(pathInput(view).value).toBe('/');
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
    });
    it('reloads the navigated location and still forgets the remembered view', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      let frame = view.container.querySelector('iframe')!;
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      const send = (data: unknown) =>
        fireEvent(
          window,
          new MessageEvent('message', {
            data,
            source: frame.contentWindow,
            origin: 'https://app.example.test',
          }),
        );
      send({ type: 'carapa:view-context', fields });
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      // A new frame document on the current location, not the root URL, and
      // the remembered view is forgotten at once.
      frame = view.container.querySelector('iframe')!;
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
      expect(pathInput(view).value).toBe('/admin');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin',
      );
    });
    it('returns to the base publication URL when the host prefix is clicked', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin?tab=1',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/admin?tab=1',
      );
      fireEvent.click(hostButton());
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/',
      );
    });
    it('keeps the path input and open link in sync with app_navigate requests', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin?tab=1#top',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/admin?tab=1#top',
      );
      expect(pathInput(view).value).toBe('/admin?tab=1#top');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin?tab=1#top',
      );
      // A rejected request changes nothing.
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://other.example.test/x',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/admin?tab=1#top',
      );
      expect(pathInput(view).value).toBe('/admin?tab=1#top');
    });
    it('restores the current path in the input on Escape', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      const input = pathInput(view);
      fireEvent.change(input, { target: { value: '/draft' } });
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input.value).toBe('/admin');
    });
    it('follows the path the app reports without reloading the frame', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      const send = (
        data: unknown,
        source = frame.contentWindow,
        origin = 'https://app.example.test',
      ) =>
        fireEvent(
          window,
          new MessageEvent('message', { data, source, origin }),
        );
      send({
        type: 'carapa:view-context',
        fields: { ...fields, path: '/admin/pages' },
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/admin/pages');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin/pages',
      );
      // The same message from another origin changes nothing.
      send(
        { type: 'carapa:view-context', fields: { ...fields, path: '/other' } },
        frame.contentWindow,
        'https://other.example.test',
      );
      expect(pathInput(view).value).toBe('/admin/pages');
      // A protocol-relative path changes nothing either.
      send({
        type: 'carapa:view-context',
        fields: { ...fields, path: '//evil.test/x' },
      });
      expect(pathInput(view).value).toBe('/admin/pages');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin/pages',
      );
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      // While the input has focus the app's path does not overwrite the draft,
      // but the open link still follows.
      const input = pathInput(view);
      act(() => {
        input.focus();
      });
      fireEvent.change(input, { target: { value: '/typing' } });
      send({
        type: 'carapa:view-context',
        fields: { ...fields, path: '/admin/focus' },
      });
      expect(input.value).toBe('/typing');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin/focus',
      );
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
    });
    it('resets the path bar when the publication URL changes', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = view.container.querySelector('iframe')!;
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      submitPath(view, 'https://other.example.test/x');
      expect(alertOf(view)).toBeTruthy();
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app2.example.test/',
        appUrl: 'https://app2.example.test/',
      };
      view.rerender(renderExplorer('c1', 'app'));
      // A changed App tab URL discards the old frame; the new one starts at
      // the new URL.
      const newFrame = view.container.querySelector('iframe')!;
      expect(newFrame).not.toBe(frame);
      expect(newFrame.getAttribute('src')).toBe('https://app2.example.test/');
      expect(pathInput(view).value).toBe('/');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app2.example.test/',
      );
      expect(alertOf(view)).toBeNull();
    });
  });
  describe('remembered location on remount', () => {
    type View = ReturnType<typeof render>;
    const rootPublication = () => {
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app.example.test/',
        appUrl: 'https://app.example.test/',
      };
    };
    const frameOf = (view: View) => view.container.querySelector('iframe')!;
    const pathInput = (view: View) =>
      view.container.querySelector(
        'input[data-ui="app-path-input"]',
      ) as HTMLInputElement;
    const openLink = (view: View) =>
      view.container.querySelector('a[target="_blank"]') as HTMLAnchorElement;
    const submitPath = (view: View, value: string) => {
      const input = pathInput(view);
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest('form')!);
    };
    const send = (view: View, data: unknown) =>
      fireEvent(
        window,
        new MessageEvent('message', {
          data,
          source: frameOf(view).contentWindow,
          origin: 'https://app.example.test',
        }),
      );
    it('restores the page the frame was left at when the App tab remounts', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      expect(frameOf(view).getAttribute('src')).toBe(
        'https://app.example.test/',
      );
      submitPath(view, '/admin/x');
      expect(frameOf(view).getAttribute('src')).toBe(
        'https://app.example.test/admin/x',
      );
      // Leaving the chat (Kanban, another project, settings) unmounts the
      // App tab; coming back remounts it on the remembered location.
      view.unmount();
      const back = render(renderExplorer('c1', 'app'));
      expect(frameOf(back).getAttribute('src')).toBe(
        'https://app.example.test/admin/x',
      );
      expect(pathInput(back).value).toBe('/admin/x');
      expect(openLink(back).getAttribute('href')).toBe(
        'https://app.example.test/admin/x',
      );
    });
    it('restores the full location reported by an app message, query included', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      send(view, {
        type: 'carapa:view-context',
        fields,
        location: '/admin/forms/templates/edit?id=abc',
      });
      // Mounted, the frame is not reloaded: the path bar and the open link
      // follow the full location, and the published fields stay location-free.
      expect(frameOf(view).getAttribute('src')).toBe(
        'https://app.example.test/',
      );
      expect(pathInput(view).value).toBe('/admin/forms/templates/edit?id=abc');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin/forms/templates/edit?id=abc',
      );
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      view.unmount();
      const back = render(renderExplorer('c1', 'app'));
      expect(frameOf(back).getAttribute('src')).toBe(
        'https://app.example.test/admin/forms/templates/edit?id=abc',
      );
      expect(pathInput(back).value).toBe('/admin/forms/templates/edit?id=abc');
      expect(openLink(back).getAttribute('href')).toBe(
        'https://app.example.test/admin/forms/templates/edit?id=abc',
      );
    });
    it('lets a pending show_in_app navigation win over the remembered location', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      submitPath(view, '/admin/x');
      view.unmount();
      // The request arrives while the panel (and so the frame) is not mounted.
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/inbox/7',
          'u1',
        );
      });
      const back = render(renderExplorer('c1', 'app'));
      expect(frameOf(back).getAttribute('src')).toBe(
        'https://app.example.test/inbox/7',
      );
      expect(pathInput(back).value).toBe('/inbox/7');
    });
    it('ignores an invalid top-level location but still accepts the message', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const reported = { ...fields, path: '/admin/pages' };
      for (const bad of [
        '//evil.example/x',
        'https://other.origin/x',
        'javascript:alert(1)',
        `/${'x'.repeat(2048)}`,
      ]) {
        send(view, {
          type: 'carapa:view-context',
          fields: reported,
          location: bad,
        });
        // The location does not change; the valid fields are still accepted
        // and fields.path is still followed.
        expect(pathInput(view).value).toBe('/admin/pages');
        expect(openLink(view).getAttribute('href')).toBe(
          'https://app.example.test/admin/pages',
        );
        expect(frameOf(view).getAttribute('src')).toBe(
          'https://app.example.test/',
        );
        expect(snapshotWorkspaceViewContext('c1')).toEqual({
          plugin: 'app',
          fields: reported,
        });
      }
      // A valid location wins over fields.path in the same message.
      send(view, {
        type: 'carapa:view-context',
        fields: { ...fields, path: '/other' },
        location: '/admin/forms/templates/edit?id=abc',
      });
      expect(pathInput(view).value).toBe('/admin/forms/templates/edit?id=abc');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/admin/forms/templates/edit?id=abc',
      );
      // A message whose fields fail validation is dropped as a whole,
      // location included.
      send(view, {
        type: 'carapa:view-context',
        fields: { nested: {} },
        location: '/admin/dropped',
      });
      expect(pathInput(view).value).toBe('/admin/forms/templates/edit?id=abc');
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields: { ...fields, path: '/other' },
      });
    });
  });
  describe('hosted frame persistence across board navigation', () => {
    type View = ReturnType<typeof render>;
    const pub = (url: string): PublishedApp => ({
      enabled: true,
      ready: true,
      url,
      appUrl: url,
    });
    const rootPublication = () => {
      state.publications = undefined;
      state.publication = pub('https://app.example.test/');
    };
    const frameOf = (view: View) =>
      view.container.querySelector(
        'iframe[data-ui="published-app-frame"]',
      ) as HTMLIFrameElement;
    const frameOfProject = (view: View, projectId: string) =>
      view.container.querySelector(
        `[data-ui="app-frame-surface"][data-project="${projectId}"] iframe`,
      ) as HTMLIFrameElement | null;
    const pathInput = (view: View) =>
      view.container.querySelector(
        'input[data-ui="app-path-input"]',
      ) as HTMLInputElement;
    const openLink = (view: View) =>
      view.container.querySelector('a[target="_blank"]') as HTMLAnchorElement;
    const surfaceOf = (view: View, projectId = 'p1') =>
      view.container.querySelector(
        `[data-ui="app-frame-surface"][data-project="${projectId}"]`,
      ) as HTMLElement;
    const send = (view: View, data: unknown) =>
      fireEvent(
        window,
        new MessageEvent('message', {
          data,
          source: frameOf(view).contentWindow,
          origin: 'https://app.example.test',
        }),
      );
    // A non-zero slot rect, so the host's visible/hidden state is observable.
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 10,
        top: 20,
        right: 650,
        bottom: 500,
        width: 640,
        height: 480,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      } as DOMRect);
    });
    it('A: keeps the frame element and document across a route change (no new load)', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      let loads = 0;
      frame.addEventListener('load', () => {
        loads++;
      });
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      expect(frameOf(view).getAttribute('src')).toBe(
        'https://app.example.test/admin',
      );
      // Switch to another part of the board: the route subtree unmounts.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      expect(
        view.container.querySelector('[data-ui="kanban-route"]'),
      ).toBeTruthy();
      // The frame stays in the DOM, hidden, and is not recreated or reloaded.
      expect(frameOf(view)).toBe(frame);
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      expect(surfaceOf(view).style.pointerEvents).toBe('none');
      expect(loads).toBe(0);
      // Coming back to the chat: same element, same location, still no load.
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(loads).toBe(0);
      expect(surfaceOf(view).style.visibility).toBe('visible');
      expect(surfaceOf(view).style.pointerEvents).toBe('auto');
      expect(
        (
          view.container.querySelector(
            'input[data-ui="app-path-input"]',
          ) as HTMLInputElement
        ).value,
      ).toBe('/admin');
    });
    it('B: keeps both projects’ frames; only the active project’s is visible and clickable', () => {
      state.publications = {
        p1: pub('https://app.example.test/'),
        p2: pub('https://app2.example.test/'),
      };
      const view = render(renderExplorer('c1', 'app', 'p1'));
      const frame1 = frameOfProject(view, 'p1')!;
      expect(frame1.getAttribute('src')).toBe('https://app.example.test/');
      // Work in p1's app, then switch to another project's chat (its own App tab).
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      expect(frame1.getAttribute('src')).toBe('https://app.example.test/admin');
      view.rerender(renderExplorer('c9', 'app', 'p2'));
      const frame2 = frameOfProject(view, 'p2')!;
      expect(frame2).not.toBe(frame1);
      expect(frame2.getAttribute('src')).toBe('https://app2.example.test/');
      // Both frames stay in the DOM; only p2's surface is visible/clickable.
      expect(frameOfProject(view, 'p1')).toBe(frame1);
      expect(surfaceOf(view, 'p1').style.visibility).toBe('hidden');
      expect(surfaceOf(view, 'p1').style.pointerEvents).toBe('none');
      expect(surfaceOf(view, 'p2').style.visibility).toBe('visible');
      expect(surfaceOf(view, 'p2').style.pointerEvents).toBe('auto');
      // Back to p1: its frame element is unchanged, still at /admin, shown again.
      view.rerender(renderExplorer('c1', 'app', 'p1'));
      expect(frameOfProject(view, 'p1')).toBe(frame1);
      expect(frame1.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(surfaceOf(view, 'p1').style.visibility).toBe('visible');
      expect(surfaceOf(view, 'p1').style.pointerEvents).toBe('auto');
      expect(surfaceOf(view, 'p2').style.visibility).toBe('hidden');
      expect(surfaceOf(view, 'p2').style.pointerEvents).toBe('none');
    });
    it('C: evicts the least recently shown frame beyond 3 and reloads the remembered location on return', () => {
      state.publications = {
        p1: pub('https://a1.example.test/'),
        p2: pub('https://a2.example.test/'),
        p3: pub('https://a3.example.test/'),
        p4: pub('https://a4.example.test/'),
      };
      const view = render(renderExplorer('c1', 'app', 'p1'));
      const frame1 = frameOfProject(view, 'p1')!;
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://a1.example.test/admin',
          'u1',
        );
      });
      expect(frame1.getAttribute('src')).toBe('https://a1.example.test/admin');
      for (const projectId of ['p2', 'p3', 'p4'])
        view.rerender(renderExplorer('c1', 'app', projectId));
      // p1 was least recently shown: its frame is discarded.
      expect(view.container.querySelector('[data-project="p1"]')).toBeNull();
      for (const projectId of ['p2', 'p3', 'p4'])
        expect(frameOfProject(view, projectId)).toBeTruthy();
      // Showing p1 again starts a fresh frame at its remembered location.
      view.rerender(renderExplorer('c1', 'app', 'p1'));
      const frame1Again = frameOfProject(view, 'p1')!;
      expect(frame1Again).not.toBe(frame1);
      expect(frame1Again.getAttribute('src')).toBe(
        'https://a1.example.test/admin',
      );
    });
    it('D: a hidden frame does not publish, and returning re-publishes the remembered view', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      send(view, { type: 'carapa:view-context', fields });
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      // Leave the chat: the App tab unmounts, the frame stays hidden.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="settings-route" />
        </AppFrameHostProvider>,
      );
      expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      // A message from the hidden frame reaches no conversation and does not
      // overwrite the remembered view.
      send(view, {
        type: 'carapa:view-context',
        fields: { ...fields, selectedName: 'other' },
      });
      expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
      // Coming back re-publishes the remembered view without a new message,
      // on the same frame element.
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      // While the workspace tab is inactive the frame is hidden too; its
      // messages are remembered but not published.
      view.rerender(renderExplorer('c1', 'files'));
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      send(view, {
        type: 'carapa:view-context',
        fields: { ...fields, selectedName: 'inactive' },
      });
      expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
      view.rerender(renderExplorer('c1', 'app'));
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields: { ...fields, selectedName: 'inactive' },
      });
    });
    it('E: a show_in_app event that arrives while the chat page is not mounted wins on return', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      // The event arrives while the route subtree is unmounted (no chat page,
      // no App tab): the real websocket entry retains it; the frame is
      // untouched — dispatch never navigates a frame before the leave guard.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      act(() => {
        dispatchAppNavigateEvent({
          project_id: 'p1',
          conversation_id: 'c1',
          url: 'https://app.example.test/inbox/7',
          request_id: 'r2',
          user_id: 'u1',
        });
      });
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(peekPendingAppNavigateEvent('p1', 'c1', 'u1')?.url).toBe(
        'https://app.example.test/inbox/7',
      );
      // Coming back: the chat page's mount drain takes the retained event and
      // applies it through its guarded handling (showInAppTab), whose frame
      // request is delivered to the mounted App tab.
      view.rerender(renderExplorer('c1', 'app'));
      const stored = takePendingAppNavigateEvent('p1', 'c1', 'u1');
      expect(stored?.url).toBe('https://app.example.test/inbox/7');
      const target = resolveAppNavigationUrl(
        'https://app.example.test/',
        stored!.url,
      )!;
      act(() => {
        requestAppTabNavigation('p1', 'c1', target, 'u1');
      });
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe(
        'https://app.example.test/inbox/7',
      );
    });
    it('E2: retained navigation is only delivered to its recipient user', () => {
      rootPublication();
      // The recipient's event is retained and delivered to them — another
      // account on the same browser (after a logout) must not even see it.
      act(() => {
        dispatchAppNavigateEvent({
          project_id: 'p1',
          conversation_id: 'c1',
          url: 'https://app.example.test/inbox/7',
          request_id: 'r9',
          user_id: 'u1',
        });
      });
      expect(peekPendingAppNavigateEvent('p1', 'c1', 'u2')).toBeUndefined();
      expect(takePendingAppNavigateEvent('p1', 'c1', 'u1')?.request_id).toBe(
        'r9',
      );
      // A foreign event is dropped when taken, never delivered.
      act(() => {
        dispatchAppNavigateEvent({
          project_id: 'p1',
          conversation_id: 'c1',
          url: 'https://app.example.test/admin',
          request_id: 'r10',
          user_id: 'someone-else',
        });
      });
      expect(takePendingAppNavigateEvent('p1', 'c1', 'u1')).toBeUndefined();
      // Frame-level: a navigation queued for another user is not consumed by
      // this user's App tab.
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'someone-else',
        );
      });
      const view = render(renderExplorer('c1', 'app'));
      expect(frameOf(view).getAttribute('src')).toBe(
        'https://app.example.test/',
      );
      expect(takePendingAppTabNavigation('p1', 'c1', 'u1')).toBeUndefined();
      view.unmount();
    });
    it('applies a pending navigation once to an adopted frame whose src already matches (document navigated internally)', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      // The app navigates itself to /edit/7 and reports the location; the
      // frame's src attribute is not touched (that would reload the page).
      send(view, {
        type: 'carapa:view-context',
        fields,
        location: '/edit/7',
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/edit/7');
      // Leave the chat; a show_in_app for the app ROOT arrives off-route.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      act(() => {
        dispatchAppNavigateEvent({
          project_id: 'p1',
          conversation_id: 'c1',
          url: 'https://app.example.test/',
          request_id: 'r5',
          user_id: 'u1',
        });
      });
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      // Come back and deliver the retained event (chat page drain + guarded
      // frame request): the adopted frame's src already equals the target, so
      // the pending navigation is applied imperatively, once.
      view.rerender(renderExplorer('c1', 'app'));
      const stored = takePendingAppNavigateEvent('p1', 'c1', 'u1');
      const target = resolveAppNavigationUrl(
        'https://app.example.test/',
        stored!.url,
      )!;
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLIFrameElement.prototype,
        'src',
      )!;
      const assignments: string[] = [];
      Object.defineProperty(frame, 'src', {
        configurable: true,
        get: descriptor.get,
        set(value: string) {
          assignments.push(value);
          descriptor.set!.call(frame, value);
        },
      });
      act(() => {
        requestAppTabNavigation('p1', 'c1', target, 'u1');
      });
      expect(frameOf(view)).toBe(frame);
      expect(assignments).toEqual(['https://app.example.test/']);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      // The toolbar follows the pending navigation, not the stale /edit/7.
      expect(pathInput(view).value).toBe('/');
    });
    it('keeps the frame while the publication query is loading again (cache gc) and discards it only on settled data', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      act(() => {
        requestAppTabNavigation(
          'p1',
          'c1',
          'https://app.example.test/admin',
          'u1',
        );
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      // The publication cache entry expired while the user was on another
      // project: on return the query is loading (no data, not settled) —
      // the App tab URL is unknown, not missing, so the frame survives.
      state.publicationLoading = true;
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      // The query settles with the same URL: still the same frame.
      state.publicationLoading = false;
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/admin');
      expect(surfaceOf(view).style.visibility).toBe('visible');
      // Settled data that confirms the App tab URL disappeared discards it.
      state.publication = {
        enabled: false,
        ready: false,
        url: 'https://app.example.test/',
        appUrl: undefined,
      } as PublishedApp;
      view.rerender(renderExplorer('c1', 'app'));
      expect(view.container.querySelector('[data-project="p1"]')).toBeNull();
      rootPublication();
    });
    it('adopts a surviving frame without rewriting its src when the app reported another location', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      // The app navigates itself to /edit/7 and reports the location; the
      // frame's src attribute is not touched (that would reload the page).
      send(view, {
        type: 'carapa:view-context',
        fields,
        location: '/edit/7',
      });
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/edit/7');
      // Leave the chat (route change) and come back.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      expect(frameOf(view)).toBe(frame);
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      view.rerender(renderExplorer('c1', 'app'));
      // Same element, src attribute unchanged (no reload, no new load), and
      // the reported location is restored in the path bar and open link.
      expect(frameOf(view)).toBe(frame);
      expect(frame.getAttribute('src')).toBe('https://app.example.test/');
      expect(pathInput(view).value).toBe('/edit/7');
      expect(openLink(view).getAttribute('href')).toBe(
        'https://app.example.test/edit/7',
      );
      expect(surfaceOf(view).style.visibility).toBe('visible');
    });
    it('handles a load of a hidden frame: forgets the remembered view and asks for the current one at the publication origin', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      send(view, { type: 'carapa:view-context', fields });
      expect(readRememberedAppView('p1', 'https://app.example.test/')).toEqual(
        fields,
      );
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      // Leave the chat: the frame is unslotted but alive and hidden.
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="settings-route" />
        </AppFrameHostProvider>,
      );
      expect(surfaceOf(view).style.visibility).toBe('hidden');
      expect(frameOf(view)).toBe(frame);
      // The app reloads or redirects itself while hidden: a load fires with no
      // slot attached. The host forgets the remembered view and posts the
      // request to the publication origin, never '*'.
      const postMessage = vi.spyOn(
        frame.contentWindow as Window,
        'postMessage',
      );
      fireEvent.load(frame);
      expect(
        readRememberedAppView('p1', 'https://app.example.test/'),
      ).toBeUndefined();
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'carapa:view-context-request' },
        'https://app.example.test',
      );
      expect(Object.keys(postMessage.mock.calls[0][0])).toEqual(['type']);
      postMessage.mockRestore();
      // Coming back does not republish the stale view; with nothing remembered
      // the tab asks for the current view again on adoption.
      const postMessage2 = vi.spyOn(
        frame.contentWindow as Window,
        'postMessage',
      );
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(snapshotWorkspaceViewContext('c1')).toBeUndefined();
      expect(postMessage2).toHaveBeenCalledWith(
        { type: 'carapa:view-context-request' },
        'https://app.example.test',
      );
      postMessage2.mockRestore();
      // The app's answer is accepted again and published while active.
      send(view, { type: 'carapa:view-context', fields });
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
    });
  });
  describe('pick element', () => {
    type View = ReturnType<typeof render>;
    const rootPublication = () => {
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app.example.test/',
        appUrl: 'https://app.example.test/',
      };
    };
    const frameOf = (view: View) =>
      view.container.querySelector('iframe') as HTMLIFrameElement;
    const send = (
      view: View,
      data: unknown,
      source: MessageEventSource | null = frameOf(view).contentWindow,
      origin = 'https://app.example.test',
    ) =>
      fireEvent(window, new MessageEvent('message', { data, source, origin }));
    const declarePick = (view: View) =>
      send(view, {
        type: 'carapa:view-context',
        fields,
        capabilities: ['pick-element'],
      });
    const pickButton = () =>
      screen.queryByRole('button', { name: 'Pick element' });
    it('shows no toggle without the capability; invalid capabilities are ignored but the message is still handled', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      send(view, { type: 'carapa:view-context', fields });
      expect(pickButton()).toBeNull();
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      // Invalid capabilities values are ignored on their own; the fields are
      // still accepted and published.
      const badCapabilities = [
        'pick-element',
        42,
        [null],
        ['ok', 'x'.repeat(41)],
        Array.from({ length: 11 }, (_, i) => `c${i}`),
      ];
      for (const capabilities of badCapabilities) {
        send(view, { type: 'carapa:view-context', fields, capabilities });
        expect(pickButton()).toBeNull();
        expect(snapshotWorkspaceViewContext('c1')).toEqual({
          plugin: 'app',
          fields,
        });
      }
      // Valid capabilities without pick-element: no toggle either.
      send(view, {
        type: 'carapa:view-context',
        fields,
        capabilities: ['other'],
      });
      expect(pickButton()).toBeNull();
      // Messages from another window or another origin are ignored.
      send(
        view,
        { type: 'carapa:view-context', fields, capabilities: ['pick-element'] },
        window,
      );
      send(
        view,
        { type: 'carapa:view-context', fields, capabilities: ['pick-element'] },
        frameOf(view).contentWindow,
        'https://other.example.test',
      );
      expect(pickButton()).toBeNull();
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
    });
    it('shows the toggle when declared, posts it with the publication origin and follows the reported state', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      declarePick(view);
      // The capability is never published as a field.
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields,
      });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('false');
      const postMessage = vi.spyOn(
        frame.contentWindow as Window,
        'postMessage',
      );
      fireEvent.click(pickButton()!);
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'carapa:pick-element', active: true },
        'https://app.example.test',
      );
      // The button follows the last reported state.
      send(view, { type: 'carapa:pick-element-state', active: true });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      // Escape in the board document (focus stays on the toolbar after
      // activation, so the frame's own Escape handler does not fire) cancels
      // too: the tab posts active:false itself.
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(postMessage).toHaveBeenLastCalledWith(
        { type: 'carapa:pick-element', active: false },
        'https://app.example.test',
      );
      fireEvent.click(pickButton()!);
      expect(postMessage).toHaveBeenLastCalledWith(
        { type: 'carapa:pick-element', active: false },
        'https://app.example.test',
      );
      // State messages from another window or origin, or with a non-boolean
      // active, are ignored.
      send(
        view,
        { type: 'carapa:pick-element-state', active: false },
        frame.contentWindow,
        'https://other.example.test',
      );
      send(view, { type: 'carapa:pick-element-state', active: false }, window);
      send(view, { type: 'carapa:pick-element-state', active: 'yes' });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      postMessage.mockRestore();
    });
    it('resets the capability and pick state on load, Reload and an App tab URL change, and keeps the capability across a remount', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      declarePick(view);
      send(view, { type: 'carapa:pick-element-state', active: true });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      // Every load is a new frame document: both are forgotten at once.
      fireEvent.load(frameOf(view));
      expect(pickButton()).toBeNull();
      // The app declares the capability again and reports picking on.
      declarePick(view);
      send(view, { type: 'carapa:pick-element-state', active: true });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      // Reload forgets at once, before its load.
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(pickButton()).toBeNull();
      declarePick(view);
      send(view, { type: 'carapa:pick-element-state', active: true });
      const frame = frameOf(view);
      // A route change keeps the hosted frame: the remounted App tab restores
      // the declared capability (the pick state was turned off on unmount).
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      view.rerender(renderExplorer('c1', 'app'));
      expect(frameOf(view)).toBe(frame);
      expect(pickButton()).toBeTruthy();
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('false');
      // A changed App tab URL forgets the capability too.
      state.publication = {
        enabled: true,
        ready: true,
        url: 'https://app2.example.test/',
        appUrl: 'https://app2.example.test/',
      };
      view.rerender(renderExplorer('c1', 'app'));
      expect(pickButton()).toBeNull();
    });
    it('posts active:false when the tab becomes inactive or unmounts while picking is on', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const frame = frameOf(view);
      declarePick(view);
      send(view, { type: 'carapa:pick-element-state', active: true });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      const postMessage = vi.spyOn(
        frame.contentWindow as Window,
        'postMessage',
      );
      postMessage.mockClear();
      // Another workspace tab becomes active: the App tab stays mounted but
      // inactive, and stops the app's pick mode.
      view.rerender(renderExplorer('c1', 'files'));
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'carapa:pick-element', active: false },
        'https://app.example.test',
      );
      view.rerender(renderExplorer('c1', 'app'));
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('false');
      // Picking again, then leaving the chat route: unmounting stops it too,
      // through the still-live hosted frame window.
      send(view, { type: 'carapa:pick-element-state', active: true });
      expect(pickButton()!.getAttribute('aria-pressed')).toBe('true');
      view.rerender(
        <AppFrameHostProvider>
          <div data-ui="kanban-route" />
        </AppFrameHostProvider>,
      );
      expect(postMessage).toHaveBeenLastCalledWith(
        { type: 'carapa:pick-element', active: false },
        'https://app.example.test',
      );
      postMessage.mockRestore();
    });
    it('labels the chip with pickedName first', () => {
      rootPublication();
      const view = render(renderExplorer('c1', 'app'));
      const picked = {
        ...fields,
        pickedName: 'Hero banner',
        pickedSelector: '#hero',
        pickedTag: 'section',
        pickedId: 'hero',
      };
      send(view, { type: 'carapa:view-context', fields: picked });
      expect(
        screen.getByText('App · app.example.test · Hero banner'),
      ).toBeTruthy();
      expect(snapshotWorkspaceViewContext('c1')).toEqual({
        plugin: 'app',
        fields: picked,
      });
    });
  });
});
