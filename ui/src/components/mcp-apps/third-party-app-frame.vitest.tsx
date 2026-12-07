// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_INLINE_FRAME_HEIGHT,
  MIN_INLINE_FRAME_HEIGHT,
  ThirdPartyAppFrame,
  buildMcpAppCsp,
  buildOuterFrameDocument,
  type ThirdPartyAppFrameProps,
} from './third-party-app-frame';
import type { ToolCallMcpAppCsp } from '@/lib/api';

const platform = vi.hoisted(() => ({ native: false }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => platform.native },
}));

const confirmState = vi.hoisted(() => ({
  result: true,
  calls: [] as string[],
}));
vi.mock('@/components/confirm-dialog', () => ({
  confirmAction: (message: string) => {
    confirmState.calls.push(message);
    return Promise.resolve(confirmState.result);
  },
}));

const HTML = '<!doctype html><html><body>app</body></html>';
const TOOL_INPUT = { city: 'Lisbon' };
const TOOL_RESULT = {
  content: [{ type: 'text', text: 'sunny' }],
  isError: false,
};

function renderFrame(extraProps: Partial<ThirdPartyAppFrameProps> = {}) {
  const base: ThirdPartyAppFrameProps = {
    html: HTML,
    csp: null,
    toolInput: TOOL_INPUT,
    toolResult: TOOL_RESULT,
    title: 'Weather app',
    displayMode: 'inline',
  };
  const utils = render(<ThirdPartyAppFrame {...base} {...extraProps} />);
  const frame = screen.getByTitle('Weather app') as HTMLIFrameElement;
  const postMessage = vi.spyOn(frame.contentWindow as Window, 'postMessage');
  const dispatch = (
    data: unknown,
    source: MessageEventSource | null = frame.contentWindow,
  ) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data, source }));
    });
  const rerenderFrame = (next: Partial<ThirdPartyAppFrameProps>) =>
    utils.rerender(<ThirdPartyAppFrame {...base} {...extraProps} {...next} />);
  return { ...utils, frame, postMessage, dispatch, rerenderFrame };
}

function initialize(dispatch: (data: unknown) => void) {
  dispatch({
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/initialize',
    params: { protocolVersion: '2026-01-26' },
  });
}

describe('buildMcpAppCsp', () => {
  it('grants no network access at all with csp null', () => {
    expect(buildMcpAppCsp(null)).toBe(
      [
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        'img-src data:',
        'font-src data:',
        'media-src data:',
        "connect-src 'none'",
        "frame-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; '),
    );
  });

  it('builds the policy from the csp lists', () => {
    const csp: ToolCallMcpAppCsp = {
      connectDomains: ['https://api.example.test'],
      resourceDomains: [
        'https://cdn.example.test:8443',
        'wss://realtime.example.test',
      ],
      frameDomains: ['https://embed.example.test'],
      baseUriDomains: ['https://base.example.test'],
    };
    expect(buildMcpAppCsp(csp)).toBe(
      [
        "default-src 'none'",
        "script-src 'unsafe-inline' https://cdn.example.test:8443 wss://realtime.example.test",
        "style-src 'unsafe-inline' https://cdn.example.test:8443 wss://realtime.example.test",
        'img-src data: https://cdn.example.test:8443 wss://realtime.example.test',
        'font-src data: https://cdn.example.test:8443 wss://realtime.example.test',
        'media-src data: https://cdn.example.test:8443 wss://realtime.example.test',
        'connect-src https://api.example.test',
        'frame-src https://embed.example.test',
        'base-uri https://base.example.test',
        "form-action 'none'",
      ].join('; '),
    );
  });

  it('drops entries that do not match the origin pattern', () => {
    const csp = {
      connectDomains: [
        'https://ok.example.test',
        "'none'",
        'javascript:alert(1)',
        'https://bad host.example.test',
        'ftp://nope.example.test',
        'https://',
        42,
        'HTTPS://UPPER.example.test',
      ],
    } as unknown as ToolCallMcpAppCsp;
    expect(buildMcpAppCsp(csp)).toContain(
      'connect-src https://ok.example.test;',
    );
    expect(buildMcpAppCsp(csp)).not.toContain('javascript');
    expect(buildMcpAppCsp(csp)).not.toContain('UPPER');
  });
});

describe('buildOuterFrameDocument', () => {
  it('puts the CSP meta first and embeds the view in one sandboxed child frame', () => {
    const doc = buildOuterFrameDocument(
      "default-src 'none'",
      '<p>hi "there" &</p>',
    );
    expect(doc.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(
      true,
    );
    expect(doc).toContain('content="default-src \'none\'"');
    // The view html is embedded escaped as the child srcdoc.
    expect(doc).toContain('srcdoc="<p>hi &quot;there&quot; &amp;</p>"');
    const child = doc.match(
      /<iframe id="carapa-mcp-app-view" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="[^"]*"><\/iframe>/,
    );
    expect(child).not.toBeNull();
    // The relay script checks event.source on both sides.
    expect(doc).toContain('event.source === window.parent');
    expect(doc).toContain('event.source === child.contentWindow');
  });
});

describe('ThirdPartyAppFrame', () => {
  beforeEach(() => {
    platform.native = false;
    confirmState.result = true;
    confirmState.calls.length = 0;
    vi.restoreAllMocks();
  });

  it('renders the board-written outer frame sandboxed with allow-scripts only', () => {
    const { frame } = renderFrame();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.getAttribute('srcdoc')).toContain(
      '<meta http-equiv="Content-Security-Policy"',
    );
  });

  it('answers ui/initialize inline with both display modes, maxHeight 600 and openLinks capability', () => {
    const { postMessage, dispatch } = renderFrame();
    initialize(dispatch);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const [message, targetOrigin] = postMessage.mock.calls[0]!;
    expect(targetOrigin).toBe('*');
    expect(message).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'carapa-board', version: expect.any(String) },
        hostCapabilities: { openLinks: true },
        hostContext: {
          displayMode: 'inline',
          availableDisplayModes: ['inline', 'fullscreen'],
          containerDimensions: { maxHeight: MAX_INLINE_FRAME_HEIGHT },
        },
      },
    });
  });

  it('answers ui/initialize in the tab with the fixed height and fullscreen mode', () => {
    const { postMessage, dispatch } = renderFrame({
      displayMode: 'fullscreen',
      containerHeight: 700,
    });
    initialize(dispatch);
    const [message] = postMessage.mock.calls[0]!;
    expect(message.result.hostContext.displayMode).toBe('fullscreen');
    expect(message.result.hostContext.containerDimensions).toEqual({
      height: 700,
    });
  });

  it('sends tool-input then tool-result once after initialized', async () => {
    const { postMessage, dispatch } = renderFrame();
    initialize(dispatch);
    dispatch({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
    const [, toolInputMessage, toolResultMessage] = postMessage.mock.calls.map(
      ([message]) => message,
    );
    expect(toolInputMessage).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: TOOL_INPUT },
    });
    expect(toolResultMessage).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: TOOL_RESULT,
    });
    dispatch({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    expect(postMessage).toHaveBeenCalledTimes(3);
  });

  it('clamps inline size-changed to 120-600 px and ignores it in the tab', () => {
    const { frame, dispatch, rerenderFrame } = renderFrame();
    dispatch({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 500 },
    });
    expect(frame.style.height).toBe('500px');
    dispatch({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 10 },
    });
    expect(frame.style.height).toBe(`${MIN_INLINE_FRAME_HEIGHT}px`);
    dispatch({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 99999 },
    });
    expect(frame.style.height).toBe(`${MAX_INLINE_FRAME_HEIGHT}px`);

    rerenderFrame({ displayMode: 'fullscreen', containerHeight: 700 });
    expect(frame.style.height).toBe('700px');
    dispatch({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 300 },
    });
    expect(frame.style.height).toBe('700px');
  });

  it('answers tools/call, resources/read, ui/message and unknown methods with -32601', () => {
    const { postMessage, dispatch } = renderFrame();
    initialize(dispatch);
    for (const [id, method] of [
      [7, 'tools/call'],
      [8, 'resources/read'],
      [9, 'ui/message'],
      [10, 'ui/update-model-context'],
      [11, 'sampling/createMessage'],
      [12, 'totally/unknown'],
    ] as const) {
      dispatch({ jsonrpc: '2.0', id, method, params: {} });
    }
    expect(postMessage).toHaveBeenCalledTimes(7);
    for (const [message] of postMessage.mock.calls.slice(1)) {
      expect(message).toMatchObject({
        jsonrpc: '2.0',
        error: { code: -32601 },
      });
    }
    expect(postMessage.mock.calls.slice(1).map(([m]) => m.id)).toEqual([
      7, 8, 9, 10, 11, 12,
    ]);
  });

  it('ignores messages from any window other than the outer frame', () => {
    const { postMessage, dispatch } = renderFrame();
    dispatch({ jsonrpc: '2.0', id: 1, method: 'ui/initialize' }, window);
    dispatch({ jsonrpc: 'not-2.0', method: 'ui/initialize', id: 2 });
    expect(postMessage).not.toHaveBeenCalled();
  });

  describe('ui/open-link', () => {
    it('opens nothing before the user confirms, then opens a new tab with noopener,noreferrer and answers success', async () => {
      const openSpy = vi
        .spyOn(window, 'open')
        .mockReturnValue(null as unknown as Window);
      const { postMessage, dispatch } = renderFrame();
      initialize(dispatch);
      confirmState.result = false;
      dispatch({
        jsonrpc: '2.0',
        id: 20,
        method: 'ui/open-link',
        params: { url: 'https://example.test/page' },
      });
      await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
      expect(confirmState.calls[0]).toContain('https://example.test/page');
      expect(openSpy).not.toHaveBeenCalled();
      expect(postMessage.mock.calls[1]![0]).toMatchObject({
        id: 20,
        error: expect.objectContaining({ code: -32603 }),
      });

      confirmState.result = true;
      dispatch({
        jsonrpc: '2.0',
        id: 21,
        method: 'ui/open-link',
        params: { url: 'https://example.test/other' },
      });
      await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
      expect(openSpy).toHaveBeenCalledWith(
        'https://example.test/other',
        '_blank',
        'noopener,noreferrer',
      );
      expect(postMessage.mock.calls[2]![0]).toEqual({
        jsonrpc: '2.0',
        id: 21,
        result: {},
      });
    });

    it('refuses javascript:, data: and http: URLs without asking', async () => {
      const openSpy = vi
        .spyOn(window, 'open')
        .mockReturnValue(null as unknown as Window);
      const { postMessage, dispatch } = renderFrame();
      initialize(dispatch);
      for (const [id, url] of [
        [30, 'javascript:alert(1)'],
        [31, 'data:text/html,<b>x</b>'],
        [32, 'http://insecure.example.test/'],
        [33, 'not a url'],
      ] as const) {
        dispatch({
          jsonrpc: '2.0',
          id,
          method: 'ui/open-link',
          params: { url },
        });
      }
      await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(5));
      for (const [message] of postMessage.mock.calls.slice(1)) {
        expect(message).toMatchObject({
          error: expect.objectContaining({ code: -32602 }),
        });
      }
      expect(confirmState.calls).toHaveLength(0);
      expect(openSpy).not.toHaveBeenCalled();
    });
  });

  describe('ui/request-display-mode', () => {
    it('fullscreen inline moves the view to the workspace tab and answers fullscreen', () => {
      const onRequestFullscreen = vi.fn();
      const { postMessage, dispatch } = renderFrame({ onRequestFullscreen });
      initialize(dispatch);
      dispatch({
        jsonrpc: '2.0',
        id: 40,
        method: 'ui/request-display-mode',
        params: { mode: 'fullscreen' },
      });
      expect(onRequestFullscreen).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(postMessage.mock.calls[1]![0]).toEqual({
        jsonrpc: '2.0',
        id: 40,
        result: { mode: 'fullscreen' },
      });
    });

    it('inline while in the tab answers the current mode and moves nothing', () => {
      const onRequestFullscreen = vi.fn();
      const { postMessage, dispatch } = renderFrame({
        displayMode: 'fullscreen',
        containerHeight: 700,
        onRequestFullscreen,
      });
      initialize(dispatch);
      dispatch({
        jsonrpc: '2.0',
        id: 41,
        method: 'ui/request-display-mode',
        params: { mode: 'inline' },
      });
      expect(onRequestFullscreen).not.toHaveBeenCalled();
      expect(postMessage.mock.calls[1]![0]).toEqual({
        jsonrpc: '2.0',
        id: 41,
        result: { mode: 'fullscreen' },
      });
    });
  });

  it('pushes host-context-changed with the new height after initialized in the tab', async () => {
    const { postMessage, dispatch, rerenderFrame } = renderFrame({
      displayMode: 'fullscreen',
      containerHeight: 700,
    });
    initialize(dispatch);
    dispatch({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
    postMessage.mockClear();

    rerenderFrame({ containerHeight: 500 });
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0]![0]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { containerDimensions: { height: 500 } },
    });
  });
});

describe('ThirdPartyAppFrame host methods', () => {
  beforeEach(() => {
    platform.native = false;
    vi.restoreAllMocks();
  });

  const request = (id: number, method: string, params: unknown) => ({
    jsonrpc: '2.0',
    id,
    method,
    params,
  });

  it('advertises only the capabilities whose handler is given', () => {
    const none = renderFrame();
    initialize(none.dispatch);
    expect(none.postMessage.mock.calls[0]![0].result.hostCapabilities).toEqual({
      openLinks: true,
    });
    none.unmount();

    const all = renderFrame({
      onCallTool: vi.fn(),
      onInsertMessage: vi.fn(),
      onUpdateModelContext: vi.fn(),
    });
    initialize(all.dispatch);
    expect(all.postMessage.mock.calls[0]![0].result.hostCapabilities).toEqual({
      openLinks: true,
      serverTools: {},
      message: {},
      updateModelContext: {},
    });
  });

  it('tools/call answers the result, or -32000 with the fixed code only', async () => {
    const onCallTool = vi
      .fn()
      .mockResolvedValueOnce({ result: { content: [{ type: 'text' }] } })
      .mockResolvedValueOnce({ error: 'tool_not_allowed' });
    const { postMessage, dispatch } = renderFrame({ onCallTool });
    dispatch(request(1, 'tools/call', { name: 'save', arguments: { a: 1 } }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(onCallTool).toHaveBeenCalledWith('save', { a: 1 });
    expect(postMessage.mock.calls[0]![0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text' }] },
    });

    dispatch(request(2, 'tools/call', { name: 'save' }));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    expect(onCallTool).toHaveBeenLastCalledWith('save', {});
    expect(postMessage.mock.calls[1]![0]).toEqual({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32000, message: 'tool_not_allowed' },
    });
  });

  it('tools/call refuses a missing name or non-object arguments with -32602', () => {
    const onCallTool = vi.fn();
    const { postMessage, dispatch } = renderFrame({ onCallTool });
    dispatch(request(1, 'tools/call', { arguments: {} }));
    dispatch(request(2, 'tools/call', { name: 'x', arguments: [] }));
    dispatch(request(3, 'tools/call', { name: 'x', arguments: 'a' }));
    expect(onCallTool).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.map(([m]) => m.error.code)).toEqual([
      -32602, -32602, -32602,
    ]);
  });

  it('resources/read stays -32601 even with every handler', () => {
    const { postMessage, dispatch } = renderFrame({
      onCallTool: vi.fn(),
      onInsertMessage: vi.fn(),
      onUpdateModelContext: vi.fn(),
    });
    dispatch(request(1, 'resources/read', { uri: 'ui://x' }));
    expect(postMessage.mock.calls[0]![0]).toMatchObject({
      id: 1,
      error: { code: -32601 },
    });
  });

  it('ui/message hands text blocks to the composer and answers {}', () => {
    const onInsertMessage = vi.fn().mockReturnValue(true);
    const { postMessage, dispatch } = renderFrame({ onInsertMessage });
    dispatch(
      request(1, 'ui/message', {
        role: 'user',
        content: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' },
        ],
      }),
    );
    expect(onInsertMessage).toHaveBeenCalledWith('first\nsecond');
    expect(postMessage.mock.calls[0]![0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {},
    });
  });

  it('ui/message answers -32602 for non-text blocks, other roles, empty or over-long text', () => {
    const onInsertMessage = vi.fn().mockReturnValue(true);
    const { postMessage, dispatch } = renderFrame({ onInsertMessage });
    const text = (value: string) => ({ type: 'text', text: value });
    const bad = [
      { role: 'user', content: [{ type: 'image', data: 'x' }] },
      { role: 'user', content: [text('ok'), { type: 'resource' }] },
      { role: 'assistant', content: [text('ok')] },
      { role: 'user', content: [] },
      { role: 'user', content: [text('  ')] },
      { role: 'user', content: 'plain' },
      { role: 'user', content: [text('a'.repeat(8001))] },
      {
        role: 'user',
        content: [text('a'.repeat(4000)), text('b'.repeat(4001))],
      },
    ];
    bad.forEach((params, i) => dispatch(request(i, 'ui/message', params)));
    expect(onInsertMessage).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.map(([m]) => m.error.code)).toEqual(
      bad.map(() => -32602),
    );
    dispatch(
      request(99, 'ui/message', {
        role: 'user',
        content: [text('a'.repeat(8000))],
      }),
    );
    expect(onInsertMessage).toHaveBeenCalledTimes(1);
  });

  it('ui/message answers -32603 when the conversation is not open', () => {
    const onInsertMessage = vi.fn().mockReturnValue(false);
    const { postMessage, dispatch } = renderFrame({ onInsertMessage });
    dispatch(
      request(1, 'ui/message', {
        role: 'user',
        content: [{ type: 'text', text: 'hi' }],
      }),
    );
    expect(postMessage.mock.calls[0]![0]).toMatchObject({
      id: 1,
      error: { code: -32603 },
    });
  });

  it('ui/update-model-context publishes structuredContent, ignores content, and clears on empty', () => {
    const onUpdateModelContext = vi.fn();
    const { postMessage, dispatch } = renderFrame({
      displayMode: 'fullscreen',
      onUpdateModelContext,
    });
    dispatch(
      request(1, 'ui/update-model-context', {
        content: [{ type: 'text', text: 'free text is ignored' }],
        structuredContent: { pageId: 'p1', blocks: 3, dirty: true },
      }),
    );
    expect(onUpdateModelContext).toHaveBeenLastCalledWith({
      pageId: 'p1',
      blocks: 3,
      dirty: true,
    });
    for (const [id, params] of [
      [2, { structuredContent: {} }],
      [3, { structuredContent: null }],
      [4, { content: [{ type: 'text', text: 'only text' }] }],
    ] as const) {
      dispatch(request(id, 'ui/update-model-context', params));
      expect(onUpdateModelContext).toHaveBeenLastCalledWith(null);
    }
    expect(postMessage.mock.calls.map(([m]) => m.result)).toEqual([
      {},
      {},
      {},
      {},
    ]);
  });

  it('ui/update-model-context answers -32602 for out-of-bounds fields', () => {
    const onUpdateModelContext = vi.fn();
    const { postMessage, dispatch } = renderFrame({ onUpdateModelContext });
    const bad = [
      { structuredContent: 'text' },
      { structuredContent: ['a'] },
      { structuredContent: { 'bad key': 1 } },
      { structuredContent: { nested: { a: 1 } } },
      { structuredContent: { long: 'x'.repeat(257) } },
      { structuredContent: { n: Number.POSITIVE_INFINITY } },
      {
        structuredContent: Object.fromEntries(
          Array.from({ length: 21 }, (_, i) => [`k${i}`, i]),
        ),
      },
      { structuredContent: { list: Array(51).fill(1) } },
    ];
    bad.forEach((params, i) =>
      dispatch(request(i, 'ui/update-model-context', params)),
    );
    expect(onUpdateModelContext).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.map(([m]) => m.error.code)).toEqual(
      bad.map(() => -32602),
    );
  });

  it('clears the published context when the view initializes again', () => {
    const onUpdateModelContext = vi.fn();
    const { dispatch } = renderFrame({ onUpdateModelContext });
    initialize(dispatch);
    expect(onUpdateModelContext).toHaveBeenCalledWith(null);
  });

  it('without the update handler (inline) ui/update-model-context stays -32601', () => {
    const { postMessage, dispatch } = renderFrame({
      onCallTool: vi.fn(),
      onInsertMessage: vi.fn(),
    });
    dispatch(
      request(1, 'ui/update-model-context', { structuredContent: { a: 1 } }),
    );
    expect(postMessage.mock.calls[0]![0]).toMatchObject({
      error: { code: -32601 },
    });
  });
});
