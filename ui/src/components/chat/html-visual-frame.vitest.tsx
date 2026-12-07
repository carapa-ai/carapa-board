import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HtmlVisualFrame } from './html-visual-frame';
import { parseSourceMap } from './html-source-map';

const HTML =
  '<!doctype html><html><head><title>t</title></head><body><p>one two</p><p>three</p></body></html>';

/** Posts a bridge message as if the frame's window had sent it. */
function postFromFrame(frame: HTMLIFrameElement, data: unknown) {
  const event = new MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: frame.contentWindow });
  window.dispatchEvent(event);
}

function renderFrame(
  insertRef: React.RefObject<((text: string) => void) | null>,
  html: string = HTML,
  openId: string | null = null,
) {
  const props = {
    html,
    map: parseSourceMap(html),
    selectedId: null,
    revealId: null,
    onRevealed: vi.fn(),
    onSelect: vi.fn(),
    onEdit: vi.fn(),
    onCancel: vi.fn(),
    onPaste: vi.fn(),
    onCopy: vi.fn(),
    onAgain: vi.fn(),
    openId,
    openText: 0,
    onOpened: vi.fn(),
    onCommand: vi.fn(),
    onMove: vi.fn(),
    onEditing: vi.fn(),
    onNoTarget: vi.fn(),
    insertRef: insertRef as never,
    label: 't',
    scrollRef: { current: { x: 0, y: 0 } } as never,
  };
  const view = render(<HtmlVisualFrame {...props} />);
  const frame = view.container.querySelector('iframe') as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow as never as Window, 'postMessage');
  return { ...view, frame, post, props };
}

const insertTexts = (post: { mock: { calls: unknown[][] } }) =>
  post.mock.calls
    .map((call) => call[0] as { type?: string; text?: string })
    .filter((message) => message.type === 'insertText')
    .map((message) => message.text);

describe('HtmlVisualFrame dictation queue', () => {
  afterEach(cleanup);

  it('sends a phrase dictated while the frame is not ready once it posts ready', async () => {
    const insertRef = createRef<((text: string) => void) | null>();
    const { frame, post } = renderFrame(insertRef);
    // The commit rebuilt the frame and it has not posted ready yet.
    act(() => insertRef.current!('hello'));
    expect(insertTexts(post)).toEqual([]);
    act(() =>
      postFromFrame(frame, { source: 'carapa-html-visual', type: 'ready' }),
    );
    await waitFor(() => expect(insertTexts(post)).toEqual(['hello']));
  });

  it('carries the queue over a frame replaced again before ready and flushes in order', async () => {
    const insertRef = createRef<((text: string) => void) | null>();
    const { frame, post, props, rerender } = renderFrame(insertRef);
    act(() =>
      postFromFrame(frame, { source: 'carapa-html-visual', type: 'ready' }),
    );
    await waitFor(() => expect(frame.getAttribute('data-ready')).toBe('true'));
    // A commit replaces the document: not ready again.
    const html2 = HTML.replace('<p>one two</p>', '<p>one two!</p>');
    rerender(
      <HtmlVisualFrame {...props} html={html2} map={parseSourceMap(html2)} />,
    );
    act(() => insertRef.current!('world'));
    expect(insertTexts(post)).toEqual([]);
    // Replaced once more before ready: the queue carries over.
    const html3 = HTML.replace('<p>three</p>', '<p>three!</p>');
    rerender(
      <HtmlVisualFrame {...props} html={html3} map={parseSourceMap(html3)} />,
    );
    act(() => insertRef.current!('again'));
    act(() =>
      postFromFrame(frame, { source: 'carapa-html-visual', type: 'ready' }),
    );
    await waitFor(() => expect(insertTexts(post)).toEqual(['world', 'again']));
  });

  it('posts startEdit before flushing a phrase queued during the reload', async () => {
    const insertRef = createRef<((text: string) => void) | null>();
    const { frame, post } = renderFrame(insertRef, HTML, '1');
    act(() => insertRef.current!('hello'));
    act(() =>
      postFromFrame(frame, { source: 'carapa-html-visual', type: 'ready' }),
    );
    await waitFor(() => expect(insertTexts(post)).toEqual(['hello']));
    const types = post.mock.calls.map(
      (call) => (call[0] as { type: string }).type,
    );
    expect(types).toContain('startEdit');
    expect(types.indexOf('startEdit')).toBeLessThan(
      types.indexOf('insertText'),
    );
    expect(post).toHaveBeenCalledWith(
      { type: 'startEdit', id: '1', text: 0 },
      '*',
    );
  });
});
