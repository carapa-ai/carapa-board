// @vitest-environment-options {"url":"https://board.example.test/"}
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  AppFrameHostProvider,
  MAX_LIVE_APP_FRAMES,
  clearAllRememberedAppViews,
  clearRememberedAppView,
  readRememberedAppView,
  useAppFrameHost,
  writeRememberedAppView,
  type AppFrameHostApi,
  type AppFrameSlot,
} from './app-frame-host';

afterEach(() => {
  clearAllRememberedAppViews();
  document.body.innerHTML = '';
});

interface SlotSpec {
  projectId: string;
  url: string;
  active?: boolean;
  src?: string;
  reload?: number;
  id?: string;
  onLoad?: () => void;
}

/**
 * Test double for AppTab: renders nothing itself, but registers one slot per
 * spec with the host (like AppTab's layout effects do), each backed by a real
 * div so the host can measure it.
 */
function Harness({
  specs,
  hostRef,
}: {
  specs: SlotSpec[];
  hostRef: { current: AppFrameHostApi | null };
}) {
  const host = useAppFrameHost();
  hostRef.current = host;
  const elements = useRef(new Map<string, HTMLDivElement>());
  const buildSlots = (): AppFrameSlot[] =>
    specs.map((spec) => {
      const id = spec.id ?? `${spec.projectId}\n${spec.url}`;
      let element = elements.current.get(id);
      if (!element) {
        element = document.createElement('div');
        elements.current.set(id, element);
        document.body.appendChild(element);
      }
      return {
        id,
        projectId: spec.projectId,
        url: spec.url,
        active: spec.active ?? true,
        element,
        bindFrame: () => {},
        title: 'App',
        src: spec.src ?? spec.url,
        reload: spec.reload ?? 0,
        onLoad: spec.onLoad ?? (() => {}),
      };
    });
  const slotKey = specs
    .map((s) => s.id ?? `${s.projectId}\n${s.url}`)
    .join('|');
  // Register on slot-identity change (like AppTab's register effect)...
  useLayoutEffect(() => {
    if (!host) return;
    for (const slot of buildSlots()) host.sync(slot);
    return () => {
      for (const slot of buildSlots()) host.unsync(slot.id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, slotKey]);
  // ...and update on every render (like AppTab's update effect).
  useLayoutEffect(() => {
    if (!host) return;
    for (const slot of buildSlots()) host.sync(slot);
  });
  return null;
}

function mountHost(
  specs: SlotSpec[],
  hostRef: { current: AppFrameHostApi | null },
) {
  return render(
    <AppFrameHostProvider>
      <Harness specs={specs} hostRef={hostRef} />
    </AppFrameHostProvider>,
  );
}

const surface = (container: HTMLElement, projectId: string) =>
  container.querySelector(
    `[data-ui="app-frame-surface"][data-project="${projectId}"]`,
  ) as HTMLElement | null;
const frameOf = (container: HTMLElement, projectId: string) =>
  surface(container, projectId)?.querySelector('iframe') ?? null;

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

describe('AppFrameHostProvider', () => {
  it('positions the project frame over its slot and hides it when inactive or unslotted, without removing it', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const view = mountHost(
      [{ projectId: 'p1', url: 'https://a.example.test/' }],
      hostRef,
    );
    const surfaceEl = surface(view.container, 'p1')!;
    const frame = frameOf(view.container, 'p1')!;
    expect(surfaceEl.style.position).toBe('fixed');
    expect(surfaceEl.style.left).toBe('10px');
    expect(surfaceEl.style.top).toBe('20px');
    expect(surfaceEl.style.width).toBe('640px');
    expect(surfaceEl.style.height).toBe('480px');
    expect(surfaceEl.style.visibility).toBe('visible');
    expect(surfaceEl.style.pointerEvents).toBe('auto');
    // The frame guard attributes are unchanged.
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
    );
    expect(frame.getAttribute('allow')).toBe('fullscreen');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.getAttribute('src')).toBe('https://a.example.test/');
    expect(frame.getAttribute('data-ui')).toBe('published-app-frame');
    expect(hostRef.current!.frameExists('p1', 'https://a.example.test/')).toBe(
      true,
    );
    // Inactive slot: hidden, but the iframe element stays.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[
            { projectId: 'p1', url: 'https://a.example.test/', active: false },
          ]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    expect(surface(view.container, 'p1')!.style.visibility).toBe('hidden');
    expect(surface(view.container, 'p1')!.style.pointerEvents).toBe('none');
    expect(frameOf(view.container, 'p1')).toBe(frame);
    // Unslotted (route change): still hidden and alive.
    view.rerender(
      <AppFrameHostProvider>
        <Harness specs={[]} hostRef={hostRef} />
      </AppFrameHostProvider>,
    );
    expect(surface(view.container, 'p1')!.style.visibility).toBe('hidden');
    expect(frameOf(view.container, 'p1')).toBe(frame);
    // Slotted again: the same element is shown over the new slot.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[{ projectId: 'p1', url: 'https://a.example.test/' }]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    expect(surface(view.container, 'p1')!.style.visibility).toBe('visible');
    expect(frameOf(view.container, 'p1')).toBe(frame);
  });

  it('keeps at most 3 live frames and evicts the least recently shown', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const specs = (projects: string[]) =>
      projects.map((projectId) => ({
        projectId,
        url: `https://${projectId}.example.test/`,
      }));
    const view = mountHost(specs(['p1']), hostRef);
    const p1Frame = frameOf(view.container, 'p1');
    for (const projectId of ['p2', 'p3', 'p4'])
      view.rerender(
        <AppFrameHostProvider>
          <Harness specs={specs([projectId])} hostRef={hostRef} />
        </AppFrameHostProvider>,
      );
    // p1 was least recently shown: its frame is discarded.
    expect(surface(view.container, 'p1')).toBeNull();
    expect(MAX_LIVE_APP_FRAMES).toBe(3);
    for (const projectId of ['p2', 'p3', 'p4'])
      expect(frameOf(view.container, projectId)).toBeTruthy();
    expect(
      view.container.querySelectorAll('[data-ui="app-frame-surface"]'),
    ).toHaveLength(3);
    // Showing p1 again creates a fresh frame (the old element is gone).
    view.rerender(
      <AppFrameHostProvider>
        <Harness specs={specs(['p1'])} hostRef={hostRef} />
      </AppFrameHostProvider>,
    );
    const p1FrameAgain = frameOf(view.container, 'p1');
    expect(p1FrameAgain).toBeTruthy();
    expect(p1FrameAgain).not.toBe(p1Frame);
    // Now p2 is the least recently shown and gets evicted.
    expect(surface(view.container, 'p2')).toBeNull();
    expect(
      view.container.querySelectorAll('[data-ui="app-frame-surface"]'),
    ).toHaveLength(3);
  });

  it('discards the frames of a project whose App tab URL changed or disappeared', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const view = mountHost(
      [{ projectId: 'p1', url: 'https://a.example.test/' }],
      hostRef,
    );
    expect(frameOf(view.container, 'p1')).toBeTruthy();
    act(() =>
      hostRef.current!.declareProjectAppTabUrl('p1', 'https://b.example.test/'),
    );
    expect(surface(view.container, 'p1')).toBeNull();
    // A sync with the new URL creates the new frame and drops the old one.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[{ projectId: 'p1', url: 'https://b.example.test/' }]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')!.getAttribute('src')).toBe(
      'https://b.example.test/',
    );
    act(() => hostRef.current!.declareProjectAppTabUrl('p1', null));
    expect(surface(view.container, 'p1')).toBeNull();
    expect(hostRef.current!.frameExists('p1', 'https://b.example.test/')).toBe(
      false,
    );
  });

  it('starts a new frame document on a reload counter change, but not when a new slot adopts an existing frame', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const spec = (reload: number, id?: string): SlotSpec => ({
      projectId: 'p1',
      url: 'https://a.example.test/',
      reload,
      id,
    });
    const view = mountHost([spec(0)], hostRef);
    const frame = frameOf(view.container, 'p1')!;
    // Same slot, higher reload counter: a new iframe element (new document).
    view.rerender(
      <AppFrameHostProvider>
        <Harness specs={[spec(1)]} hostRef={hostRef} />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')).not.toBe(frame);
    const reloaded = frameOf(view.container, 'p1')!;
    // A new slot (AppTab remount) adopting the same frame keeps the element.
    view.rerender(
      <AppFrameHostProvider>
        <Harness specs={[spec(0, 'slot-2')]} hostRef={hostRef} />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')).toBe(reloaded);
  });

  it('applies a changed slot src when a remounted slot adopts a frame (a pending navigation), keeping the element', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const view = mountHost(
      [{ projectId: 'p1', url: 'https://a.example.test/' }],
      hostRef,
    );
    const frame = frameOf(view.container, 'p1')!;
    expect(frame.getAttribute('src')).toBe('https://a.example.test/');
    expect(hostRef.current!.frameSrc('p1', 'https://a.example.test/')).toBe(
      'https://a.example.test/',
    );
    // A remounting slot whose src differs (a pending app_navigate target)
    // adopts the frame and applies the new src; the element is unchanged.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[
            {
              projectId: 'p1',
              url: 'https://a.example.test/',
              src: 'https://a.example.test/inbox/7',
              id: 'slot-2',
            },
          ]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')).toBe(frame);
    expect(frame.getAttribute('src')).toBe('https://a.example.test/inbox/7');
    // A remounting slot that passes the frame's own src leaves it alone.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[
            {
              projectId: 'p1',
              url: 'https://a.example.test/',
              src: 'https://a.example.test/inbox/7',
              id: 'slot-3',
            },
          ]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')).toBe(frame);
    expect(frame.getAttribute('src')).toBe('https://a.example.test/inbox/7');
  });

  it('handles a frame load while unslotted: forgets the remembered view and requests the current one at the publication origin', () => {
    const hostRef: { current: AppFrameHostApi | null } = { current: null };
    const view = mountHost(
      [{ projectId: 'p1', url: 'https://a.example.test/' }],
      hostRef,
    );
    const frame = frameOf(view.container, 'p1')!;
    writeRememberedAppView('p1', 'https://a.example.test/', {
      selectedId: 'x',
    });
    let slotLoads = 0;
    // Unslot (route change): the frame stays alive, hidden.
    view.rerender(
      <AppFrameHostProvider>
        <Harness specs={[]} hostRef={hostRef} />
      </AppFrameHostProvider>,
    );
    expect(frameOf(view.container, 'p1')).toBe(frame);
    expect(surface(view.container, 'p1')!.style.visibility).toBe('hidden');
    // The app reloads or redirects itself while hidden: the load fires with
    // no slot attached. The host forgets the remembered view and posts the
    // view-context request to the publication origin, never '*'.
    const postMessage = vi.spyOn(frame.contentWindow as Window, 'postMessage');
    fireEvent.load(frame);
    expect(
      readRememberedAppView('p1', 'https://a.example.test/'),
    ).toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'carapa:view-context-request' },
      'https://a.example.test',
    );
    expect(Object.keys(postMessage.mock.calls[0][0])).toEqual(['type']);
    postMessage.mockRestore();
    // While slotted, the slot's own onLoad still runs after the host's.
    view.rerender(
      <AppFrameHostProvider>
        <Harness
          specs={[
            {
              projectId: 'p1',
              url: 'https://a.example.test/',
              onLoad: () => {
                slotLoads++;
              },
            },
          ]}
          hostRef={hostRef}
        />
      </AppFrameHostProvider>,
    );
    fireEvent.load(frame);
    expect(slotLoads).toBe(1);
    expect(
      readRememberedAppView('p1', 'https://a.example.test/'),
    ).toBeUndefined();
  });

  it('keeps the remembered view store per project + App tab URL', () => {
    writeRememberedAppView('p1', 'https://a.example.test/', {
      selectedId: 'x',
    });
    writeRememberedAppView('p1', 'https://a.example.test/', 'none');
    expect(readRememberedAppView('p1', 'https://a.example.test/')).toBe('none');
    expect(
      readRememberedAppView('p1', 'https://other.example.test/'),
    ).toBeUndefined();
    clearRememberedAppView('p1', 'https://a.example.test/');
    expect(
      readRememberedAppView('p1', 'https://a.example.test/'),
    ).toBeUndefined();
  });
});
