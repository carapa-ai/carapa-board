/**
 * Rendering and static-safety checks for the MCP Apps lanes view
 * (src/mcp/apps/lanes-view.ts). The view source is executed against a
 * linkedom document with a mocked `window.parent`, so the tests exercise the
 * exact script a host would run in the sandboxed iframe.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'crypto';
import { parseHTML } from 'linkedom';

import { clientSupportsMcpApps, MCP_APPS_EXTENSION_ID } from './index.js';
import {
  LANES_RESOURCE_URI,
  LANES_STAGES_META_KEY,
  LANES_STAGE_ORDER_META_KEY,
  LANES_TASK_PROJECTS_META_KEY,
  LANES_PROJECT_STAGES_META_KEY,
  LANES_ARCHIVED_TASK_IDS_META_KEY,
  LANES_STAGE_TOTALS_META_KEY,
  LANES_VIEW_HTML,
  LANES_VIEW_MAX_HEIGHT,
  MCP_APP_MIME_TYPE,
} from './lanes-view.js';

function extractInlineScript(html: string): string {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('view has no inline script');
  return match[1];
}

interface ViewHarness {
  document: any;
  sent: any[];
  post: (data: unknown) => void;
  /** A bubbling, cancelable DOM event with a stubbed dataTransfer. */
  event: (type: string) => any;
}

function runView(
  options: { moveTimeoutMs?: number; errorLineMs?: number } = {},
): ViewHarness {
  const dom: any = parseHTML(LANES_VIEW_HTML);
  const { document } = dom;
  const sent: any[] = [];
  const listeners: Array<(event: { data: unknown }) => void> = [];
  const fakeWindow: any = {
    parent: { postMessage: (message: unknown) => sent.push(message) },
    addEventListener: (
      _type: string,
      listener: (event: { data: unknown }) => void,
    ) => listeners.push(listener),
  };
  // Timing hooks the inline script reads off window (defaults 10s / 6s).
  if (options.moveTimeoutMs !== undefined)
    fakeWindow.LANES_MOVE_TIMEOUT_MS = options.moveTimeoutMs;
  if (options.errorLineMs !== undefined)
    fakeWindow.LANES_ERROR_LINE_MS = options.errorLineMs;
  const script = extractInlineScript(LANES_VIEW_HTML);
  new Function('window', 'document', script)(fakeWindow, document);
  const EventCtor = dom.window?.Event ?? dom.Event;
  return {
    document,
    sent,
    post: (data) => {
      for (const listener of listeners) listener({ data });
    },
    event: (type) => {
      const ev = new EventCtor(type, { bubbles: true, cancelable: true });
      ev.dataTransfer = {
        setData: () => {},
        effectAllowed: '',
        dropEffect: '',
      };
      return ev;
    },
  };
}

function toolResult(callToolResult: unknown) {
  // Per the MCP Apps spec, the notification's params are the CallToolResult.
  return {
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: callToolResult,
  };
}

function textResult(text: string, isError = false) {
  return { isError, content: [{ type: 'text', text }] };
}

// Stage list with types for the drag-and-drop tests: two done stages so a
// done -> done drop can be exercised.
const DND_STAGES_META = [
  { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
  { id: 'review', title: 'Review', type: 'review', color: '#F59E02' },
  { id: 'completed', title: 'Completed', type: 'done', color: '#22C55E' },
  { id: 'deploy', title: 'Deploy', type: 'done', color: '#8B5CF6' },
];

function postBoard(
  h: ViewHarness,
  payload: unknown[],
  totals: Record<string, number> = {},
  stages: unknown = DND_STAGES_META,
  extraMeta: Record<string, unknown> = {},
) {
  h.post(
    toolResult({
      ...textResult(JSON.stringify(payload)),
      _meta: {
        [LANES_STAGES_META_KEY]: stages,
        [LANES_STAGE_TOTALS_META_KEY]: totals,
        ...extraMeta,
      },
    }),
  );
}

describe('lanes view handshake', () => {
  const allowed = new Set([
    'ui/initialize',
    'ui/notifications/initialized',
    'ui/notifications/size-changed',
    'ui/message',
  ]);

  test('sends a spec-shaped ui/initialize and only the allowed methods', () => {
    const { sent } = runView();
    const init = sent.find((m) => m.method === 'ui/initialize');
    expect(init).toBeDefined();
    expect(init.jsonrpc).toBe('2.0');
    expect(init.params.protocolVersion).toBe('2026-01-26');
    expect(init.params.appInfo).toEqual({
      name: 'carapa-board-lanes',
      version: '1.0.0',
    });
    // Inline-only view: declares the inline display mode.
    expect(init.params.appCapabilities.availableDisplayModes).toEqual([
      'inline',
    ]);
    for (const m of sent) expect(allowed.has(m.method)).toBe(true);
  });

  test('announces initialized only after a successful initialize response, applying host variables', () => {
    const { document, sent, post } = runView();
    const init = sent.find((m) => m.method === 'ui/initialize');
    // Not announced before the host responds.
    expect(sent.some((m) => m.method === 'ui/notifications/initialized')).toBe(
      false,
    );

    post({
      jsonrpc: '2.0',
      id: init.id,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'test-host', version: '1.0.0' },
        hostCapabilities: {},
        hostContext: {
          theme: 'dark',
          styles: {
            variables: {
              '--color-text-primary': 'rgb(10, 20, 30)',
              '--color-background-primary': 'rgb(1, 2, 3)',
              'not-a-custom-property': 'ignored',
            },
          },
        },
      },
    });

    expect(sent.some((m) => m.method === 'ui/notifications/initialized')).toBe(
      true,
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--color-text-primary')).toBe(
      'rgb(10, 20, 30)',
    );
    expect(style.getPropertyValue('--color-background-primary')).toBe(
      'rgb(1, 2, 3)',
    );
    // Only custom-property names are applied.
    expect(style.getPropertyValue('not-a-custom-property')).toBeFalsy();
    for (const m of sent) expect(allowed.has(m.method)).toBe(true);
  });

  test('never announces initialized when the host responds with an error', () => {
    const { sent, post } = runView();
    const init = sent.find((m) => m.method === 'ui/initialize');
    post({
      jsonrpc: '2.0',
      id: init.id,
      error: { code: -32600, message: 'rejected' },
    });
    expect(sent.some((m) => m.method === 'ui/notifications/initialized')).toBe(
      false,
    );
    for (const m of sent) expect(allowed.has(m.method)).toBe(true);
  });
});

describe('lanes view rendering', () => {
  test('renders untrusted titles as text only — no img/script/on-attributes created', () => {
    const { document, post } = runView();
    const payload = [
      {
        id: 'task-1',
        title: '<img src=x onerror=alert(1)></script>',
        status: 'in_progress',
        phase: 'running',
      },
    ];
    post(toolResult(textResult(JSON.stringify(payload))));
    expect(document.querySelectorAll('img')).toHaveLength(0);
    // Exactly the one original inline script, nothing injected.
    expect(document.querySelectorAll('script')).toHaveLength(1);
    const title = document.querySelector('.task-title');
    expect(title.textContent).toBe('<img src=x onerror=alert(1)></script>');
    // The full (untrusted) title is exposed via the title attribute only.
    expect(title.getAttribute('title')).toBe(
      '<img src=x onerror=alert(1)></script>',
    );
    for (const el of document.querySelectorAll('*')) {
      for (const attr of Array.from<any>(el.attributes ?? [])) {
        expect(String(attr.name).toLowerCase().startsWith('on')).toBe(false);
      }
    }
  });

  test('orders lanes by the board stage order from result _meta, unknown statuses last, falling back to input order', () => {
    const { document, post } = runView();
    // Tool results list tasks by stage-type weight (active first), not board
    // column order; the _meta stage order must win.
    const payload = [
      { id: 'a', title: 'Alpha', status: 'in_progress', phase: 'running' },
      { id: 'b', title: 'Beta', status: 'backlog', phase: 'idle' },
      { id: 'c', title: 'Gamma', status: 'completed', phase: 'done' },
      { id: 'd', title: 'Delta', status: 'retired_stage', phase: 'idle' },
      { id: 'e', title: 'Epsilon', status: 'backlog', phase: 'queued' },
    ];
    const boardOrder = ['backlog', 'in_progress', 'completed'];
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: { [LANES_STAGE_ORDER_META_KEY]: boardOrder },
      }),
    );
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(
      lanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['backlog', 'in_progress', 'completed', 'retired_stage']);
    const firstLaneTitles = Array.from<any>(
      lanes[0].querySelectorAll('.task .task-title'),
    ).map((n: any) => n.textContent);
    expect(firstLaneTitles).toEqual(['Beta', 'Epsilon']);
    // idle phases get no badge; only non-idle phases do.
    const badges = Array.from<any>(
      lanes[0].querySelectorAll('.phase-badge'),
    ).map((n: any) => n.textContent);
    expect(badges).toEqual(['queued']);
    expect(lanes[1].querySelector('.phase-badge').textContent).toBe('running');

    // Without the _meta stage order (or with a malformed one) the view falls
    // back to first-appearance order.
    post(toolResult(textResult(JSON.stringify(payload))));
    const fallbackLanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(
      fallbackLanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['in_progress', 'backlog', 'completed', 'retired_stage']);
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: { [LANES_STAGE_ORDER_META_KEY]: 'not-an-array' },
      }),
    );
    const malformedLanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(
      malformedLanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['in_progress', 'backlog', 'completed', 'retired_stage']);
  });

  test('reports size-changed as min(content height, LANES_VIEW_MAX_HEIGHT + outside elements), from the content wrapper', () => {
    const { document, sent, post } = runView();
    const payload = Array.from({ length: 30 }, (_, i) => ({
      id: `t${i}`,
      title: `A fairly long task title number ${i} that wraps over several lines in a narrow lane`,
      status: i % 2 ? 'backlog' : 'completed',
      phase: 'idle',
    }));
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGE_ORDER_META_KEY]: ['backlog', 'in_progress', 'completed'],
        },
      }),
    );
    const sizes = sent.filter(
      (m) => m.method === 'ui/notifications/size-changed',
    );
    expect(sizes.length).toBeGreaterThan(0);
    for (const m of sizes) {
      expect(typeof m.params.height).toBe('number');
      expect(m.params.height).toBeGreaterThanOrEqual(0);
    }
    const lanes = document.getElementById('lanes') as any;
    const lastHeight = () => {
      const list = sent.filter(
        (m) => m.method === 'ui/notifications/size-changed',
      );
      return list[list.length - 1].params.height;
    };
    // Any other message re-runs notifySize without re-rendering.
    const ping = () => post({ jsonrpc: '2.0', method: 'notifications/ping' });

    // A long board stops at the cap.
    lanes.getBoundingClientRect = () => ({ height: 5000 });
    ping();
    expect(lastHeight()).toBe(LANES_VIEW_MAX_HEIGHT);

    // A short board shrinks to fit.
    lanes.getBoundingClientRect = () => ({ height: 200 });
    ping();
    expect(lastHeight()).toBe(200);

    // Elements outside the scroll container (the archived note) add to the cap.
    post(
      toolResult({
        ...textResult(
          JSON.stringify([
            ...payload,
            {
              id: 'arch-1',
              title: 'Archived one',
              status: 'completed',
              phase: 'idle',
            },
          ]),
        ),
        _meta: {
          [LANES_STAGE_ORDER_META_KEY]: ['backlog', 'in_progress', 'completed'],
          [LANES_ARCHIVED_TASK_IDS_META_KEY]: ['arch-1'],
        },
      }),
    );
    const note = document.querySelector('.archived-note') as any;
    lanes.getBoundingClientRect = () => ({ height: 5000 });
    note.getBoundingClientRect = () => ({ height: 20 });
    ping();
    expect(lastHeight()).toBe(LANES_VIEW_MAX_HEIGHT + 20);
  });

  test('hides the archived tasks of _meta archivedTaskIds before grouping and counting, with a hidden-count line under the grid', () => {
    const { document, post } = runView();
    const live = Array.from({ length: 10 }, (_, i) => ({
      id: `task-live-${i}`,
      title: `Live task ${i}`,
      status: 'backlog',
      phase: 'idle',
    }));
    const archived = [
      {
        id: 'task-arch-1',
        title: 'Archived one',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-arch-2',
        title: 'Archived two',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-arch-3',
        title: 'Archived three',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-arch-4',
        title: 'Archived four',
        status: 'completed',
        phase: 'idle',
      },
    ];
    post(
      toolResult({
        ...textResult(JSON.stringify([...live, ...archived])),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog' },
            { id: 'completed', title: 'Completed' },
          ],
          [LANES_ARCHIVED_TASK_IDS_META_KEY]: archived.map((t) => t.id),
        },
      }),
    );
    // No archived card is rendered anywhere (only the first 8 cards of the
    // lane are shown, all of them live).
    const titles = Array.from<any>(
      document.querySelectorAll('.task .task-title'),
    ).map((n: any) => n.textContent);
    expect(titles).toEqual(live.slice(0, 8).map((t) => t.title));
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    // Lane counts exclude the archived tasks: the completed lane is empty.
    expect(
      lanes.map((n) => n.querySelector('.lane-count').textContent),
    ).toEqual(['10', '0']);
    expect(lanes[1].querySelector('.lane-empty').textContent).toBe('No tasks');
    // "+N more" also counts only visible tasks: 10 visible, 8 shown.
    expect(lanes[0].querySelectorAll('.task')).toHaveLength(8);
    expect(lanes[0].querySelector('.lane-more').textContent).toBe('+2 more');
    // The visually hidden summary counts only visible tasks.
    expect(document.querySelector('h2.sr-only').textContent).toBe(
      '10 tasks in 2 stages',
    );
    // One line under the grid, outside the scroll container.
    const note = document.querySelector('.archived-note') as any;
    expect(note.textContent).toBe('4 archived tasks hidden');
    expect(note.parentElement).toBe(document.getElementById('lanes'));
    // The grid itself sits inside the scroll container.
    expect(document.querySelector('.lanes-scroll > .board')).toBeTruthy();
  });

  test('shows no archived-note when archivedTaskIds is absent, empty or malformed', () => {
    const { document, post } = runView();
    const payload = [
      { id: 'a', title: 'Alpha', status: 'backlog', phase: 'idle' },
    ];
    post(toolResult(textResult(JSON.stringify(payload))));
    expect(document.querySelector('.archived-note')).toBeNull();
    expect(document.querySelectorAll('.task')).toHaveLength(1);
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: { [LANES_ARCHIVED_TASK_IDS_META_KEY]: [] },
      }),
    );
    expect(document.querySelector('.archived-note')).toBeNull();
    expect(document.querySelectorAll('.task')).toHaveLength(1);
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: { [LANES_ARCHIVED_TASK_IDS_META_KEY]: 'not-an-array' },
      }),
    );
    expect(document.querySelector('.archived-note')).toBeNull();
    expect(document.querySelectorAll('.task')).toHaveLength(1);
    expect(document.querySelector('.lanes-scroll > .board')).toBeTruthy();
  });

  test('renders every stage from the _meta stage list, including empty ones, with titles and counts', () => {
    const { document, post } = runView();
    const payload = [
      { id: 'task-1-aaa', title: 'Alpha', status: 'backlog', phase: 'idle' },
      {
        id: 'task-2-bbb',
        title: 'Beta',
        status: 'in_progress',
        phase: 'running',
      },
    ];
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGE_ORDER_META_KEY]: [
            'backlog',
            'in_progress',
            'review',
            'completed',
          ],
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog', color: '#8B8FA3' },
            { id: 'in_progress', title: 'In Progress', color: '#3B82F6' },
            { id: 'review', title: 'Review (inactive)' },
            { id: 'completed', title: 'Completed', color: '#22C55E' },
          ],
        },
      }),
    );
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(
      lanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['Backlog', 'In Progress', 'Review (inactive)', 'Completed']);
    // Counts are per lane and right-aligned in the header.
    expect(
      lanes.map((n) => n.querySelector('.lane-count').textContent),
    ).toEqual(['1', '1', '0', '0']);
    // Empty lanes say so in secondary text.
    expect(lanes[2].querySelector('.lane-empty').textContent).toBe('No tasks');
    expect(lanes[3].querySelector('.lane-empty').textContent).toBe('No tasks');
    expect(lanes[0].querySelector('.lane-empty')).toBeNull();
    // The stage color is applied to the header dot via a style property.
    expect(
      lanes[0]
        .querySelector('.lane-dot')
        .style.getPropertyValue('background-color'),
    ).toBe('#8B8FA3');
    // Cards show the short id (last '-' segment) in the meta row.
    expect(lanes[0].querySelector('.task-id').textContent).toBe('aaa');
    // Visually hidden summary sentence.
    const summary = document.querySelector('h2.sr-only');
    expect(summary.textContent).toBe('2 tasks in 4 stages');
  });

  test('appends statuses missing from the stage list as extra lanes titled with their id', () => {
    const { document, post } = runView();
    const payload = [
      { id: 'a', title: 'Alpha', status: 'retired_stage', phase: 'idle' },
      { id: 'b', title: 'Beta', status: 'backlog', phase: 'idle' },
    ];
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGE_ORDER_META_KEY]: ['backlog', 'completed'],
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog', color: '#8B8FA3' },
            { id: 'completed', title: 'Completed', color: '#22C55E' },
          ],
        },
      }),
    );
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(
      lanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['Backlog', 'Completed', 'retired_stage']);
  });

  test('collapses cards with an identical title into one card with a ×N badge', () => {
    const { document, post } = runView();
    const payload = Array.from({ length: 13 }, (_, i) => ({
      id: `task-1795960683823-watchdog${i}`,
      title: 'Watchdog: tmux/xterm bash-tab feature',
      status: 'failed',
      phase: 'idle',
    }));
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'failed', title: 'Failed', color: '#EF4444' },
          ],
        },
      }),
    );
    const lane = document.querySelector('.lane') as any;
    expect(lane.querySelectorAll('.task')).toHaveLength(1);
    expect(lane.querySelector('.task-title').textContent).toBe(
      'Watchdog: tmux/xterm bash-tab feature',
    );
    // The first task's short id, plus the collapse badge; header keeps the
    // real task count.
    expect(lane.querySelector('.task-id').textContent).toBe('watchdog0');
    expect(lane.querySelector('.dup-count').textContent).toBe('×13');
    expect(lane.querySelector('.lane-count').textContent).toBe('13');
  });

  test('bounds a lane to 8 cards after collapsing, then one "+N more" line', () => {
    const { document, post } = runView();
    const payload = Array.from({ length: 12 }, (_, i) => ({
      id: `task-x-${String(i).padStart(2, '0')}`,
      title: `Distinct task ${i}`,
      status: 'done',
      phase: 'idle',
    }));
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'done', title: 'Done', color: '#22C55E' },
          ],
        },
      }),
    );
    const lane = document.querySelector('.lane') as any;
    expect(lane.querySelectorAll('.task')).toHaveLength(8);
    expect(lane.querySelector('.lane-more').textContent).toBe('+4 more');
    expect(lane.querySelector('.lane-count').textContent).toBe('12');
  });

  test('shows a phase badge only for non-idle phases, with the project after a middle dot when taskProjects is present', () => {
    const { document, post } = runView();
    const payload = [
      {
        id: 'task-1-idle1',
        title: 'Idle one',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-2-run2',
        title: 'Running one',
        status: 'in_progress',
        phase: 'running',
      },
      {
        id: 'task-3-stall3',
        title: 'Stalled one',
        status: 'in_progress',
        phase: 'stalled',
      },
      {
        id: 'task-4-queue4',
        title: 'Queued one',
        status: 'backlog',
        phase: 'queued',
      },
    ];
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog', color: '#8B8FA3' },
            { id: 'in_progress', title: 'In Progress', color: '#3B82F6' },
          ],
          [LANES_TASK_PROJECTS_META_KEY]: {
            'task-1-idle1': 'carapa-board',
            'task-2-run2': 'carapa-wa-link',
          },
        },
      }),
    );
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    const backlog = lanes[0];
    // idle: no badge at all.
    expect(
      backlog.querySelectorAll('.task')[0].querySelector('.phase-badge'),
    ).toBeNull();
    expect(
      backlog.querySelectorAll('.task')[1].querySelector('.phase-badge')
        .textContent,
    ).toBe('queued');
    // running / stalled badges on the other lane.
    const inProgress = lanes[1];
    const badges = Array.from<any>(
      inProgress.querySelectorAll('.phase-badge'),
    ).map((n: any) => [n.textContent, n.className]);
    expect(badges).toEqual([
      ['running', 'phase-badge phase-running'],
      ['stalled', 'phase-badge phase-stalled'],
    ]);
    // Project id follows the short id after a middle dot when known.
    const firstMeta = backlog
      .querySelectorAll('.task')[0]
      .querySelector('.task-meta');
    expect(firstMeta.textContent).toBe('idle1 · carapa-board');
    const secondMeta = inProgress
      .querySelectorAll('.task')[0]
      .querySelector('.task-meta');
    expect(secondMeta.textContent).toBe('run2 · carapa-wa-link');
  });

  test('ignores a stage color that is not a #rrggbb string', () => {
    const { document, post } = runView();
    const payload = [
      { id: 'a', title: 'Alpha', status: 'backlog', phase: 'idle' },
    ];
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog', color: 'red' },
            { id: 'other', title: 'Other', color: '#12345' },
          ],
        },
      }),
    );
    for (const dot of Array.from<any>(document.querySelectorAll('.lane-dot'))) {
      expect(dot.style.getPropertyValue('background-color')).toBeFalsy();
    }
    // A valid color is applied through setProperty.
    post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: [
            { id: 'backlog', title: 'Backlog', color: '#8B8FA3' },
          ],
        },
      }),
    );
    expect(
      (document.querySelector('.lane-dot') as any).style.getPropertyValue(
        'background-color',
      ),
    ).toBe('#8B8FA3');
  });

  test('groups stages named like Object.prototype members without collisions', () => {
    // Stage ids are user-configurable and match /^[a-z][a-z0-9_]*$/, so
    // "constructor" is a valid custom stage (validateStages accepts it).
    const { document, post } = runView();
    const payload = [
      { id: 'a', title: 'Alpha', status: 'constructor', phase: 'idle' },
      { id: 'b', title: 'Beta', status: '__proto__', phase: 'running' },
      { id: 'c', title: 'Gamma', status: 'constructor', phase: 'queued' },
    ];
    post(toolResult(textResult(JSON.stringify(payload))));
    const lanes = Array.from<any>(document.querySelectorAll('.lane'));
    expect(lanes).toHaveLength(2);
    expect(lanes[0].querySelector('.lane-title').textContent).toBe(
      'constructor',
    );
    expect(lanes[1].querySelector('.lane-title').textContent).toBe('__proto__');
    const titles = Array.from<any>(
      lanes[0].querySelectorAll('.task .task-title'),
    ).map((n: any) => n.textContent);
    expect(titles).toEqual(['Alpha', 'Gamma']);
    expect(document.querySelector('.notice')).toBeNull();
  });

  test('isError and unparseable tool results show one fixed message', () => {
    const { document, post } = runView();
    post(toolResult(textResult('boom', true)));
    expect(document.querySelector('.notice').textContent).toBe(
      'No task data to display.',
    );
    expect(document.querySelectorAll('.task')).toHaveLength(0);

    post(toolResult(textResult('this is not json')));
    expect(document.querySelector('.notice').textContent).toBe(
      'No task data to display.',
    );
    expect(document.querySelectorAll('.task')).toHaveLength(0);

    post(toolResult(textResult(JSON.stringify({ not: 'an array' }))));
    expect(document.querySelector('.notice').textContent).toBe(
      'No task data to display.',
    );
  });
});

describe('lanes view stage totals', () => {
  test('headers show the stageTotals, "+N more" uses total minus shown, unloaded lanes say "N tasks not loaded"', () => {
    const h = runView();
    // 64 tasks in the done stage, but the result was cut at 50.
    const payload = Array.from({ length: 50 }, (_, i) => ({
      id: `task-1795962876377-${String(i).padStart(4, '0')}`,
      title: `Task ${i}`,
      status: 'completed',
      phase: 'idle',
    }));
    postBoard(h, payload, { backlog: 0, review: 5, completed: 64, deploy: 0 });
    const lanes = () => Array.from<any>(h.document.querySelectorAll('.lane'));
    expect(
      lanes().map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['Backlog', 'Review', 'Completed', 'Deploy']);
    // The header shows the real total, not the loaded count.
    expect(
      lanes().map((n) => n.querySelector('.lane-count').textContent),
    ).toEqual(['0', '5', '64', '0']);
    expect(lanes()[0].querySelector('.lane-empty').textContent).toBe(
      'No tasks',
    );
    // A lane with a total but no loaded tasks says so instead of "No tasks".
    expect(lanes()[1].querySelector('.lane-list')).toBeNull();
    expect(lanes()[1].querySelector('.lane-not-loaded').textContent).toBe(
      '5 tasks not loaded',
    );
    expect(lanes()[3].querySelector('.lane-empty').textContent).toBe(
      'No tasks',
    );
    // 64 total, 8 cards shown: "+N more" uses total - shown.
    expect(lanes()[2].querySelectorAll('.task')).toHaveLength(8);
    expect(lanes()[2].querySelector('.lane-more').textContent).toBe('+56 more');
  });

  test('a singular not-loaded total reads "1 task not loaded"; malformed totals are ignored', () => {
    const h = runView();
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'A',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { review: 1 },
    );
    let lanes = Array.from<any>(h.document.querySelectorAll('.lane'));
    expect(lanes[1].querySelector('.lane-not-loaded').textContent).toBe(
      '1 task not loaded',
    );
    // Without a usable stageTotals map the header falls back to the loaded count.
    h.post(
      toolResult({
        ...textResult(
          JSON.stringify([
            {
              id: 'task-1795962876377-abc123',
              title: 'A',
              status: 'backlog',
              phase: 'idle',
            },
          ]),
        ),
        _meta: {
          [LANES_STAGES_META_KEY]: DND_STAGES_META,
          [LANES_STAGE_TOTALS_META_KEY]: 'not-an-object',
        },
      }),
    );
    lanes = Array.from<any>(h.document.querySelectorAll('.lane'));
    expect(
      lanes.map((n) => n.querySelector('.lane-count').textContent),
    ).toEqual(['1', '0', '0', '0']);
    expect(lanes[1].querySelector('.lane-empty').textContent).toBe('No tasks');
  });

  test('stageTotals count visible tasks only: archived tasks in the result are hidden and never counted, even when the limit cuts one', () => {
    const h = runView();
    // The server counts only non-archived tasks, even when
    // include_archived=true surfaced archived ones in the result, so the
    // view uses the totals as they are.
    const payload = [
      {
        id: 'task-1795962876377-live01',
        title: 'Live one',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-1795962876378-arch01',
        title: 'Archived one',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-1795962876379-arch02',
        title: 'Archived two',
        status: 'backlog',
        phase: 'idle',
      },
      {
        id: 'task-1795962876380-arch03',
        title: 'Archived three',
        status: 'completed',
        phase: 'idle',
      },
    ];
    h.post(
      toolResult({
        ...textResult(JSON.stringify(payload)),
        _meta: {
          [LANES_STAGES_META_KEY]: DND_STAGES_META,
          [LANES_STAGE_TOTALS_META_KEY]: { backlog: 1, completed: 0 },
          [LANES_ARCHIVED_TASK_IDS_META_KEY]: [
            'task-1795962876378-arch01',
            'task-1795962876379-arch02',
            'task-1795962876380-arch03',
          ],
        },
      }),
    );
    let lanes = Array.from<any>(h.document.querySelectorAll('.lane'));
    // Backlog: the total counts only the one visible task.
    expect(lanes[0].querySelector('.lane-count').textContent).toBe('1');
    expect(lanes[0].querySelectorAll('.task')).toHaveLength(1);
    expect(lanes[0].querySelector('.lane-more')).toBeNull();
    // Completed: all its tasks are archived, so the lane is empty and says
    // "No tasks", not "0 tasks not loaded".
    expect(lanes[2].querySelector('.lane-count').textContent).toBe('0');
    expect(lanes[2].querySelectorAll('.task')).toHaveLength(0);
    expect(lanes[2].querySelector('.lane-not-loaded')).toBeNull();
    expect(lanes[2].querySelector('.lane-empty').textContent).toBe('No tasks');
    // The hidden-count line still reports all three archived tasks.
    expect(h.document.querySelector('.archived-note').textContent).toBe(
      '3 archived tasks hidden',
    );

    // A limit that cuts an archived task: the loaded result holds two
    // visible and one archived task, the server total counts all three
    // visible tasks, so the header shows 3 and "+1 more".
    h.post(
      toolResult({
        ...textResult(
          JSON.stringify([
            {
              id: 'task-1795962876377-live01',
              title: 'Live one',
              status: 'backlog',
              phase: 'idle',
            },
            {
              id: 'task-1795962876377-live02',
              title: 'Live two',
              status: 'backlog',
              phase: 'idle',
            },
            {
              id: 'task-1795962876378-arch01',
              title: 'Archived one',
              status: 'backlog',
              phase: 'idle',
            },
          ]),
        ),
        _meta: {
          [LANES_STAGES_META_KEY]: DND_STAGES_META,
          [LANES_STAGE_TOTALS_META_KEY]: { backlog: 3 },
          [LANES_ARCHIVED_TASK_IDS_META_KEY]: ['task-1795962876378-arch01'],
        },
      }),
    );
    lanes = Array.from<any>(h.document.querySelectorAll('.lane'));
    expect(lanes[0].querySelector('.lane-count').textContent).toBe('3');
    expect(lanes[0].querySelectorAll('.task')).toHaveLength(2);
    expect(lanes[0].querySelector('.lane-more').textContent).toBe('+1 more');
    expect(h.document.querySelector('.archived-note').textContent).toBe(
      '1 archived task hidden',
    );
  });

  test('a stage whose tasks are all cut by the limit still gets a lane saying "N tasks not loaded" (also when it has no stage entry at all)', () => {
    const h = runView();
    // Empty result (limit 0): the stage list still arrives, and a total for
    // a stage with no stage entry (a whole project cut by the limit) still
    // gets its own lane.
    postBoard(h, [], { backlog: 64, released: 5 });
    const lanes = Array.from<any>(h.document.querySelectorAll('.lane'));
    expect(
      lanes.map((n) => n.querySelector('.lane-title').textContent),
    ).toEqual(['Backlog', 'Review', 'Completed', 'Deploy', 'released']);
    expect(
      lanes.map((n) => n.querySelector('.lane-count').textContent),
    ).toEqual(['64', '0', '0', '0', '5']);
    expect(lanes[0].querySelectorAll('.task')).toHaveLength(0);
    expect(lanes[0].querySelector('.lane-not-loaded').textContent).toBe(
      '64 tasks not loaded',
    );
    expect(lanes[4].querySelector('.lane-not-loaded').textContent).toBe(
      '5 tasks not loaded',
    );
    expect(lanes[1].querySelector('.lane-empty').textContent).toBe('No tasks');
  });
});

describe('lanes view drag and drop', () => {
  const lanes = (h: ViewHarness) =>
    Array.from<any>(h.document.querySelectorAll('.lane'));
  const moveMessages = (h: ViewHarness) =>
    h.sent.filter((m) => m.method === 'ui/message');

  test('every card is draggable; a drop on another allowed lane sends exactly one ui/message with ids only', () => {
    const h = runView();
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'Alpha',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-def456',
          title: 'Beta',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 2, review: 0, completed: 0, deploy: 0 },
    );
    const backlog = lanes(h)[0];
    const review = lanes(h)[1];
    const card = backlog.querySelector('.task') as any;
    expect(card.draggable).toBe(true);
    card.dispatchEvent(h.event('dragstart'));
    const over = h.event('dragover');
    review.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(review.classList.contains('drop-allowed')).toBe(true);
    review.dispatchEvent(h.event('drop'));
    const messages = moveMessages(h);
    expect(messages).toHaveLength(1);
    expect(messages[0].jsonrpc).toBe('2.0');
    expect(typeof messages[0].id).toBe('number');
    expect(messages[0].params).toEqual({
      role: 'user',
      content: {
        type: 'text',
        text: 'Move task task-1795962876377-abc123 to the review stage: call update_task with task_id "task-1795962876377-abc123" and status "review".',
      },
    });
    // No title or other free text leaked into the message.
    expect(messages[0].params.content.text).not.toContain('Alpha');
    expect(messages[0].params.content.text).not.toContain('Beta');
  });

  test('a drop on the same lane, or onto a done lane from a non-done lane, is disallowed and sends nothing', () => {
    const h = runView();
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'Alpha',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 1, review: 0, completed: 0, deploy: 0 },
    );
    const backlog = lanes(h)[0];
    const completed = lanes(h)[2];
    const card = backlog.querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    // Same lane: not allowed, not-allowed cursor, no highlight, no preventDefault.
    const sameOver = h.event('dragover');
    backlog.dispatchEvent(sameOver);
    expect(sameOver.defaultPrevented).toBe(false);
    expect(backlog.classList.contains('drop-disallowed')).toBe(true);
    expect(backlog.classList.contains('drop-allowed')).toBe(false);
    backlog.dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
    // Done lane from a non-done lane: same treatment, in a fresh drag.
    card.dispatchEvent(h.event('dragstart'));
    const doneOver = h.event('dragover');
    completed.dispatchEvent(doneOver);
    expect(doneOver.defaultPrevented).toBe(false);
    expect(completed.classList.contains('drop-disallowed')).toBe(true);
    expect(completed.classList.contains('drop-allowed')).toBe(false);
    completed.dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
  });

  test('a drop from a done lane onto another done lane is allowed', () => {
    const h = runView();
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'Done one',
          status: 'completed',
          phase: 'idle',
        },
      ],
      { backlog: 0, review: 0, completed: 1, deploy: 0 },
    );
    const completed = lanes(h)[2];
    const deploy = lanes(h)[3];
    const card = completed.querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    const over = h.event('dragover');
    deploy.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(deploy.classList.contains('drop-allowed')).toBe(true);
    deploy.dispatchEvent(h.event('drop'));
    const messages = moveMessages(h);
    expect(messages).toHaveLength(1);
    expect(messages[0].params.content.text).toBe(
      'Move task task-1795962876377-abc123 to the deploy stage: call update_task with task_id "task-1795962876377-abc123" and status "deploy".',
    );
  });

  test("the done-lane rule is resolved against the dragged task's own project stages", () => {
    const h = runView();
    // Cross-project listing: the merged stage list says 'review' is a review
    // stage, but proj-b defines 'review' as a done stage.
    const stages = [
      { id: 'backlog', title: 'Backlog', type: 'queue', color: '#8B8FA3' },
      { id: 'review', title: 'Review', type: 'review', color: '#F59E02' },
      { id: 'completed', title: 'Completed', type: 'done', color: '#22C55E' },
    ];
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-aaa111',
          title: 'A task',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-bbb222',
          title: 'B task',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876379-ccc333',
          title: 'A task two',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 3, review: 0, completed: 0 },
      stages,
      {
        [LANES_TASK_PROJECTS_META_KEY]: {
          'task-1795962876377-aaa111': 'proj-a',
          'task-1795962876378-bbb222': 'proj-b',
          'task-1795962876379-ccc333': 'proj-a',
        },
        [LANES_PROJECT_STAGES_META_KEY]: {
          'proj-a': [
            { id: 'backlog', title: 'Backlog', type: 'queue' },
            { id: 'review', title: 'Review', type: 'review' },
            { id: 'completed', title: 'Completed', type: 'done' },
          ],
          'proj-b': [
            { id: 'backlog', title: 'Backlog', type: 'queue' },
            { id: 'review', title: 'Review', type: 'done' },
            { id: 'completed', title: 'Completed', type: 'review' },
          ],
        },
      },
    );
    // proj-b's task: 'review' is a done stage for its own project, so a drop
    // from backlog onto review is disallowed and sends nothing (update_task
    // would reject that transition for proj-b).
    const bCard = lanes(h)[0].querySelectorAll('.task')[1] as any;
    expect(bCard.dataset.taskId).toBe('task-1795962876378-bbb222');
    bCard.dispatchEvent(h.event('dragstart'));
    const doneOver = h.event('dragover');
    lanes(h)[1].dispatchEvent(doneOver);
    expect(doneOver.defaultPrevented).toBe(false);
    expect(lanes(h)[1].classList.contains('drop-disallowed')).toBe(true);
    expect(lanes(h)[1].classList.contains('drop-allowed')).toBe(false);
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
    // The same task may drop onto 'completed': for proj-b that stage is not
    // done, so the merged done type must not apply.
    bCard.dispatchEvent(h.event('dragstart'));
    const okOver = h.event('dragover');
    lanes(h)[2].dispatchEvent(okOver);
    expect(okOver.defaultPrevented).toBe(true);
    expect(lanes(h)[2].classList.contains('drop-allowed')).toBe(true);
    lanes(h)[2].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(1);
    expect(moveMessages(h)[0].params.content.text).toBe(
      'Move task task-1795962876378-bbb222 to the completed stage: call update_task with task_id "task-1795962876378-bbb222" and status "completed".',
    );
    // Answer the request so the next drag is not ignored, then proj-a's
    // task: 'review' is a plain review stage for proj-a, so the drop is
    // allowed even though another project types it as done.
    h.post({ jsonrpc: '2.0', id: moveMessages(h)[0].id, result: {} });
    const aCard = lanes(h)[0].querySelectorAll('.task')[0] as any;
    expect(aCard.dataset.taskId).toBe('task-1795962876377-aaa111');
    aCard.dispatchEvent(h.event('dragstart'));
    const over2 = h.event('dragover');
    lanes(h)[1].dispatchEvent(over2);
    expect(over2.defaultPrevented).toBe(true);
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(2);
    expect(moveMessages(h)[1].params.content.text).toContain(
      'task-1795962876377-aaa111',
    );
    // And proj-a's remaining task onto the done lane 'completed' stays
    // refused: for proj-a that stage is done.
    h.post({ jsonrpc: '2.0', id: moveMessages(h)[1].id, result: {} });
    const aCard2 = lanes(h)[0].querySelectorAll('.task')[0] as any;
    expect(aCard2.dataset.taskId).toBe('task-1795962876379-ccc333');
    aCard2.dispatchEvent(h.event('dragstart'));
    const doneOver2 = h.event('dragover');
    lanes(h)[2].dispatchEvent(doneOver2);
    expect(doneOver2.defaultPrevented).toBe(false);
    lanes(h)[2].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(2);
  });

  test('a task id or stage id that fails its pattern, or is not in the result/stages, sends nothing', () => {
    const h = runView();
    // Task id "task-1" fails /^task-\d+-[a-z0-9]+$/.
    postBoard(
      h,
      [{ id: 'task-1', title: 'Odd id', status: 'backlog', phase: 'idle' }],
      { backlog: 1 },
    );
    let card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
    // A stage that is not in the stage list (extra lane from a retired status).
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'A',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-def456',
          title: 'B',
          status: 'retired_stage',
          phase: 'idle',
        },
      ],
      { backlog: 1, retired_stage: 1 },
    );
    const retired = lanes(h).find(
      (n) => n.querySelector('.lane-title').textContent === 'retired_stage',
    )!;
    card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    retired.dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
    // A task id that is no longer in the current result (a new result arrived
    // mid-drag) sends nothing.
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'A',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 1 },
    );
    card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    postBoard(
      h,
      [
        {
          id: 'task-1795962876379-zzz999',
          title: 'B',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 1 },
    );
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(0);
  });

  test('a collapsed ×N card moves only the task id it displays, and its badge says so in its tooltip', () => {
    const h = runView();
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-aaa111',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-bbb222',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876379-ccc333',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 3, review: 0, completed: 0, deploy: 0 },
    );
    const card = lanes(h)[0].querySelector('.task') as any;
    const badge = card.querySelector('.dup-count') as any;
    expect(badge.textContent).toBe('×3');
    expect(badge.getAttribute('title')).toContain('task-1795962876377-aaa111');
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    const messages = moveMessages(h);
    expect(messages).toHaveLength(1);
    expect(messages[0].params.content.text).toContain(
      'task-1795962876377-aaa111',
    );
    expect(messages[0].params.content.text).not.toContain('bbb222');
    expect(messages[0].params.content.text).not.toContain('ccc333');
    // The group is split, not moved whole: the source lane keeps a ×2 card
    // for the remaining tasks, the target gets a single card, and both
    // header counts adjusted by exactly one task.
    const backlog = lanes(h)[0];
    const review = lanes(h)[1];
    expect(backlog.querySelector('.lane-count').textContent).toBe('2');
    expect(review.querySelector('.lane-count').textContent).toBe('1');
    const sourceCard = backlog.querySelector('.task') as any;
    expect(backlog.querySelectorAll('.task')).toHaveLength(1);
    expect(sourceCard.querySelector('.dup-count').textContent).toBe('×2');
    expect(sourceCard.querySelector('.task-id').textContent).toBe('bbb222');
    expect(sourceCard.dataset.taskId).toBe('task-1795962876378-bbb222');
    const targetCard = review.querySelector('.task') as any;
    expect(review.querySelectorAll('.task')).toHaveLength(1);
    expect(targetCard.querySelector('.task-id').textContent).toBe('aaa111');
    expect(targetCard.dataset.taskId).toBe('task-1795962876377-aaa111');
    expect(targetCard.querySelector('.dup-count')).toBeNull();
    // A success response marks the single moved card in the target lane.
    h.post({ jsonrpc: '2.0', id: messages[0].id, result: {} });
    expect(targetCard.classList.contains('move-requested')).toBe(true);
    expect(targetCard.querySelector('.move-note').textContent).toBe(
      'Move requested',
    );
  });

  test('a failed move of a ×N card puts the original card back in place and restores the group and counts', () => {
    const h = runView({ errorLineMs: 10000 });
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-aaa111',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-bbb222',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876379-ccc333',
          title: 'Same title',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876380-ddd444',
          title: 'Other',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 4, review: 0, completed: 0, deploy: 0 },
    );
    const card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    const msg = moveMessages(h)[0];
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('3');
    expect(lanes(h)[1].querySelector('.lane-count').textContent).toBe('1');
    h.post({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32000, message: 'Message sending denied' },
    });
    // The move is undone in place: one ×3 card plus the other card are back
    // in backlog (the ×2 split card is re-joined), review is empty again.
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('4');
    expect(lanes(h)[1].querySelector('.lane-count').textContent).toBe('0');
    expect(lanes(h)[0].querySelectorAll('.task')).toHaveLength(2);
    const restored = lanes(h)[0].querySelector('.task') as any;
    expect(restored.querySelector('.dup-count').textContent).toBe('×3');
    expect(restored.dataset.taskId).toBe('task-1795962876377-aaa111');
    expect(lanes(h)[0].querySelector('.lane-more')).toBeNull();
    expect(lanes(h)[1].querySelectorAll('.task')).toHaveLength(0);
    expect(lanes(h)[1].querySelector('.lane-empty').textContent).toBe(
      'No tasks',
    );
    expect((h.document.querySelector('.move-error') as any).textContent).toBe(
      "Your client didn't accept the move request.",
    );
  });
});

describe('lanes view move feedback', () => {
  const lanes = (h: ViewHarness) =>
    Array.from<any>(h.document.querySelectorAll('.lane'));
  const moveMessages = (h: ViewHarness) =>
    h.sent.filter((m) => m.method === 'ui/message');
  const seed = (h: ViewHarness) =>
    postBoard(
      h,
      [
        {
          id: 'task-1795962876377-abc123',
          title: 'Alpha',
          status: 'backlog',
          phase: 'idle',
        },
        {
          id: 'task-1795962876378-def456',
          title: 'Beta',
          status: 'backlog',
          phase: 'idle',
        },
      ],
      { backlog: 2, review: 0, completed: 0, deploy: 0 },
    );

  test('a successful response keeps the card in the target lane marked "Move requested" and adjusts the counts', () => {
    const h = runView();
    seed(h);
    const card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    const msg = moveMessages(h)[0];
    // The card moved to the target lane and the counts adjusted.
    expect(lanes(h)[0].querySelectorAll('.task')).toHaveLength(1);
    expect(lanes(h)[1].querySelectorAll('.task')).toHaveLength(1);
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('1');
    expect(lanes(h)[1].querySelector('.lane-count').textContent).toBe('1');
    expect(lanes(h)[1].querySelector('.lane-empty')).toBeNull();
    h.post({ jsonrpc: '2.0', id: msg.id, result: {} });
    const moved = lanes(h)[1].querySelector('.task') as any;
    expect(moved.classList.contains('move-requested')).toBe(true);
    expect(moved.querySelector('.move-note').textContent).toBe(
      'Move requested',
    );
  });

  test('an error response reverts the card and shows the danger line, removed after 6 s', async () => {
    const h = runView({ errorLineMs: 40 });
    seed(h);
    const card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    const msg = moveMessages(h)[0];
    h.post({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32000, message: 'Message sending denied' },
    });
    // The card returned to its lane and the counts were restored.
    expect(lanes(h)[0].querySelectorAll('.task')).toHaveLength(2);
    expect(lanes(h)[1].querySelectorAll('.task')).toHaveLength(0);
    expect(lanes(h)[1].querySelector('.lane-empty').textContent).toBe(
      'No tasks',
    );
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('2');
    expect(lanes(h)[1].querySelector('.lane-count').textContent).toBe('0');
    const err = h.document.querySelector('.move-error') as any;
    expect(err.textContent).toBe("Your client didn't accept the move request.");
    expect(err.parentElement).toBe(h.document.getElementById('lanes'));
    await new Promise((r) => setTimeout(r, 70));
    expect(h.document.querySelector('.move-error')).toBeNull();
  });

  test('no response within 10 s reverts the card and shows the danger line', async () => {
    const h = runView({ moveTimeoutMs: 30, errorLineMs: 10000 });
    seed(h);
    const card = lanes(h)[0].querySelector('.task') as any;
    card.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 70));
    expect(lanes(h)[0].querySelectorAll('.task')).toHaveLength(2);
    expect(lanes(h)[1].querySelectorAll('.task')).toHaveLength(0);
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('2');
    expect((h.document.querySelector('.move-error') as any).textContent).toBe(
      "Your client didn't accept the move request.",
    );
  });

  test('a refused move only reverts its own card; an earlier accepted move stays in its lane', () => {
    const h = runView({ errorLineMs: 10000 });
    seed(h);
    // Alpha backlog -> review, acknowledged by the host.
    const alpha = lanes(h)[0].querySelectorAll('.task')[0] as any;
    alpha.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    h.post({ jsonrpc: '2.0', id: moveMessages(h)[0].id, result: {} });
    // Beta backlog -> review, refused by the host.
    const beta = lanes(h)[0].querySelectorAll('.task')[0] as any;
    beta.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(2);
    h.post({
      jsonrpc: '2.0',
      id: moveMessages(h)[1].id,
      error: { code: -32000, message: 'Message sending denied' },
    });
    // Only Beta returned to backlog; Alpha keeps its place, its note and the
    // counts reflect exactly one moved task.
    expect(lanes(h)[0].querySelectorAll('.task')).toHaveLength(1);
    expect(lanes(h)[1].querySelectorAll('.task')).toHaveLength(1);
    expect(lanes(h)[0].querySelector('.lane-count').textContent).toBe('1');
    expect(lanes(h)[1].querySelector('.lane-count').textContent).toBe('1');
    const moved = lanes(h)[1].querySelector('.task') as any;
    expect(moved.dataset.taskId).toBe('task-1795962876377-abc123');
    expect(moved.classList.contains('move-requested')).toBe(true);
    expect(moved.querySelector('.move-note').textContent).toBe(
      'Move requested',
    );
    const back = lanes(h)[0].querySelector('.task') as any;
    expect(back.dataset.taskId).toBe('task-1795962876378-def456');
    expect(back.classList.contains('move-requested')).toBe(false);
    expect((h.document.querySelector('.move-error') as any).textContent).toBe(
      "Your client didn't accept the move request.",
    );
  });

  test('at most one move request is pending at a time; further drags are ignored until it resolves', () => {
    const h = runView({ moveTimeoutMs: 10000, errorLineMs: 10000 });
    seed(h);
    const first = lanes(h)[0].querySelectorAll('.task')[0] as any;
    first.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(1);
    // While the request waits, another drag is ignored.
    const second = lanes(h)[0].querySelectorAll('.task')[0] as any;
    const blocked = h.event('dragstart');
    second.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);
    lanes(h)[1].dispatchEvent(h.event('dragover'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(1);
    // Once the first request succeeds, dragging works again.
    h.post({ jsonrpc: '2.0', id: moveMessages(h)[0].id, result: {} });
    const third = lanes(h)[0].querySelectorAll('.task')[0] as any;
    third.dispatchEvent(h.event('dragstart'));
    lanes(h)[1].dispatchEvent(h.event('drop'));
    expect(moveMessages(h)).toHaveLength(2);
  });
});

describe('lanes view static safety', () => {
  const html = LANES_VIEW_HTML;
  const script = extractInlineScript(html);

  test('is a self-contained document with a single inline script and no external refs', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toMatch(/\ssrc\s*=/i);
    expect(html).not.toMatch(/\shref\s*=/i);
  });

  test('contains none of the forbidden DOM sinks or on-attribute setters', () => {
    for (const sink of [
      'innerHTML',
      'outerHTML',
      'insertAdjacentHTML',
      'document.write',
      'eval(',
      'new Function',
    ]) {
      expect(html.toLowerCase()).not.toContain(sink.toLowerCase());
    }
    expect(/\bon[a-z]+\s*=/i.test(script)).toBe(false);
    expect(script).not.toContain('.href');
    expect(script).not.toMatch(/\.src\s*=/);
  });

  test('sends no forbidden protocol methods; ui/message is the only new outgoing method', () => {
    for (const method of [
      'tools/call',
      'resources/read',
      'ui/update-model-context',
      'ui/open-link',
    ]) {
      expect(html).not.toContain(method);
    }
    for (const method of [
      'ui/initialize',
      'ui/notifications/initialized',
      'ui/notifications/tool-result',
      'ui/message',
    ]) {
      expect(html).toContain(method);
    }
  });

  test('references the standardized host CSS variables with fallbacks', () => {
    for (const name of [
      'var(--color-text-primary,',
      'var(--color-background-primary,',
      'var(--color-border-primary,',
      'var(--font-sans,',
    ]) {
      expect(html).toContain(name);
    }
    // Nonstandard variable names are gone.
    expect(html).not.toContain('var(--foreground,');
    expect(html).not.toContain('var(--background,');
    expect(html).not.toContain('var(--muted-foreground,');
  });

  test('follows the host visual guidelines: no uppercase transform, the page never scrolls, sentence-case source', () => {
    // Never text-transform to uppercase, never let the page itself scroll
    // (only the lanes scroll container does), and never measure the document
    // instead of the content.
    expect(html.toLowerCase()).not.toContain('uppercase');
    expect(html).toMatch(/html, body \{ overflow: hidden; \}/);
    expect(html).not.toContain('overflow: auto');
    expect(script).not.toContain('scrollHeight');
    // The grid wraps lanes into rows with a 12px gap and 200px minimum.
    expect(html).toContain('repeat(auto-fit, minmax(200px, 1fr))');
    expect(html).toContain('gap: 12px');
    // Flat: the body itself paints no background box.
    expect(html).toMatch(/body \{[^}]*background: transparent/);
    // Phase badges use the dark stop of their own color family as text in
    // both themes, over a compatible light fill of the same family.
    const running = html.match(/\.phase-running \{([^}]*)\}/)![1];
    const stalled = html.match(/\.phase-stalled \{([^}]*)\}/)![1];
    expect(running).toContain('color: light-dark(#1e40af, #1e3a8a)');
    expect(running).toContain('background: light-dark(#dbeafe, #93c5fd)');
    expect(stalled).toContain('color: light-dark(#b91c1c, #7f1d1d)');
    expect(stalled).toContain('background: light-dark(#fee2e2, #fca5a5)');
  });

  test('drag-and-drop and move-feedback styles: info outline, not-allowed cursor, dashed card, 13px danger line', () => {
    // An allowed lane gets a 1px --color-border-info outline (with fallback)
    // during dragover; a disallowed lane the not-allowed cursor, no outline.
    const allowed = html.match(/\.lane\.drop-allowed \{([^}]*)\}/)![1];
    expect(allowed).toContain(
      'outline: 1px solid var(--color-border-info, light-dark(#3b82f6, #60a5fa))',
    );
    const disallowed = html.match(/\.lane\.drop-disallowed \{([^}]*)\}/)![1];
    expect(disallowed).toContain('cursor: not-allowed');
    expect(disallowed).not.toContain('outline');
    // A successfully moved card: dashed border plus a secondary-text note.
    const requested = html.match(/\.task\.move-requested \{([^}]*)\}/)![1];
    expect(requested).toContain(
      'border: 1px dashed var(--color-border-primary,',
    );
    const note = html.match(/\.move-note \{([^}]*)\}/)![1];
    expect(note).toContain('color: var(--color-text-secondary,');
    // The refusal line under the grid: 13px danger text.
    const errorLine = html.match(/\.move-error \{([^}]*)\}/)![1];
    expect(errorLine).toContain('font-size: 13px');
    expect(errorLine).toContain('color: var(--color-text-danger,');
    // The exact message texts live in the script.
    expect(script).toContain('Move requested');
    expect(script).toContain("Your client didn't accept the move request.");
    expect(script).toContain('Move task ');
    expect(script).toContain('ui/message');
  });

  test('the grid sits in a scroll container capped at LANES_VIEW_MAX_HEIGHT with inner scroll and a stable gutter', () => {
    const scroll = html.match(/\.lanes-scroll \{([^}]*)\}/)?.[1];
    expect(scroll).toBeDefined();
    expect(scroll).toContain(`max-height: ${LANES_VIEW_MAX_HEIGHT}px`);
    expect(scroll).toContain('overflow-y: auto');
    expect(scroll).toContain('scrollbar-gutter: stable');
    // The scroll container keeps the transparent background.
    expect(scroll).toContain('background: transparent');
    // The CSS and the script share the one exported constant.
    expect(script).toContain(`var MAX_HEIGHT = ${LANES_VIEW_MAX_HEIGHT};`);
    expect(LANES_VIEW_MAX_HEIGHT).toBe(600);
  });

  test('CSP meta pins the sha256 of the single inline script', () => {
    const csp = html.match(
      /http-equiv="Content-Security-Policy" content="([^"]+)"/,
    )?.[1];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    const hash = createHash('sha256').update(script, 'utf8').digest('base64');
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
  });
});

describe('clientSupportsMcpApps', () => {
  const ext = (value: unknown) => ({
    extensions: { [MCP_APPS_EXTENSION_ID]: value },
  });

  test('accepts only an object whose mimeTypes array contains the app mime type', () => {
    expect(clientSupportsMcpApps(ext({ mimeTypes: [MCP_APP_MIME_TYPE] }))).toBe(
      true,
    );
    expect(
      clientSupportsMcpApps(
        ext({ mimeTypes: ['text/html', MCP_APP_MIME_TYPE] }),
      ),
    ).toBe(true);
    expect(clientSupportsMcpApps(ext({}))).toBe(false);
    expect(clientSupportsMcpApps(ext({ mimeTypes: MCP_APP_MIME_TYPE }))).toBe(
      false,
    );
    expect(clientSupportsMcpApps(ext({ mimeTypes: ['text/html'] }))).toBe(
      false,
    );
    expect(clientSupportsMcpApps(ext('yes'))).toBe(false);
    expect(clientSupportsMcpApps(ext(42))).toBe(false);
    expect(clientSupportsMcpApps({ extensions: {} })).toBe(false);
    expect(clientSupportsMcpApps({})).toBe(false);
    expect(clientSupportsMcpApps(undefined)).toBe(false);
    expect(clientSupportsMcpApps(null)).toBe(false);
    expect(clientSupportsMcpApps('capabilities')).toBe(false);
    expect(clientSupportsMcpApps([])).toBe(false);
  });

  test('exposes the resource URI and mime type constants', () => {
    expect(LANES_RESOURCE_URI).toBe('ui://carapa-board/lanes');
    expect(MCP_APP_MIME_TYPE).toBe('text/html;profile=mcp-app');
  });
});
