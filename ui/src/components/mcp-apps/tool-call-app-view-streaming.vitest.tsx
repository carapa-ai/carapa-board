// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MarkdownContent,
  MarkdownMcpAppViewContext,
} from '@/components/markdown-content';

const api = vi.hoisted(() => ({ fetched: [] as string[] }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  fetchToolCallMcpApp: (_project: string, _conv: string, toolId: string) => {
    api.fetched.push(toolId);
    return Promise.resolve({
      title: `notes · ${toolId}`,
      html: '<!doctype html><html><body>view</body></html>',
      csp: null,
      prefersBorder: true,
      toolInput: {},
      toolResult: { content: [] },
    });
  },
}));

const context = {
  projectId: 'p',
  conversationId: 'c-streaming',
  openInWorkspace: () => {},
};

const request = (id: string) =>
  `\n\n<!-- carapa-tool:request tool-id="${id}" -->\n> **notes/open** \`${id}\`\n`;
const result = (id: string) =>
  `\n\n<!-- carapa-tool:result tool-id="${id}" mcp-app="1" -->\n> done\n`;

const answer = (text: string) => (
  <MarkdownMcpAppViewContext.Provider value={context}>
    <MarkdownContent>{text}</MarkdownContent>
  </MarkdownMcpAppViewContext.Provider>
);
const blocks = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-ui="mcp-app-block"]')].map((block) => ({
    id: block.getAttribute('data-tool-call-id'),
    frame: block.querySelector('iframe'),
  }));

describe('MCP App view while the answer streams', () => {
  afterEach(() => {
    cleanup();
    api.fetched.length = 0;
  });

  it('shows the view mid-stream and keeps every frame mounted as more arrives', async () => {
    const calls = request('a') + request('b');
    const { container, rerender } = render(answer(`Intro${calls}`));
    expect(blocks(container)).toEqual([]);

    // B finishes first: its view appears while the answer is still streaming.
    rerender(answer(`Intro${calls}${result('b')}`));
    await waitFor(() => expect(blocks(container)[0]?.frame).toBeTruthy());
    const frameB = blocks(container)[0].frame;
    expect(blocks(container).map((b) => b.id)).toEqual(['b']);

    // Later text does not reload it.
    rerender(answer(`Intro${calls}${result('b')}\n\nStill writing…`));
    expect(blocks(container)[0].frame).toBe(frameB);

    // A (earlier in the request order) finishes later: B's frame survives.
    rerender(
      answer(
        `Intro${calls}${result('b')}${result('a')}\n\nStill writing… done`,
      ),
    );
    await waitFor(() => expect(blocks(container)).toHaveLength(2));
    expect(blocks(container).map((b) => b.id)).toEqual(['a', 'b']);
    expect(blocks(container)[1].frame).toBe(frameB);
    expect(api.fetched.sort()).toEqual(['a', 'b']);
  });

  it('does not request a view again when the transcript replaces the live answer', async () => {
    const text = `Intro${request('z')}${result('z')}\n\nDone.`;
    const live = render(answer(text));
    await waitFor(() => expect(blocks(live.container)[0]?.frame).toBeTruthy());
    live.unmount();

    const reloaded = render(answer(text));
    await waitFor(() =>
      expect(blocks(reloaded.container)[0]?.frame).toBeTruthy(),
    );
    expect(api.fetched).toEqual(['z']);
  });
});
