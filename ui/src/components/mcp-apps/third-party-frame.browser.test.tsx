// @ts-nocheck
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  acquireRecordedSession,
  allocateBrowserTestRuntime,
  runBrowserCli,
  waitForViteReady,
} from '../../test-utils/browser-runtime';

const hasPlaywrightCli = Bun.which('playwright-cli') !== null;
const runtime = hasPlaywrightCli
  ? await allocateBrowserTestRuntime('third-party-frame')
  : undefined;
const { port, url } = runtime ?? { port: 0, url: '' };
let vite: Bun.Subprocess;
let releaseRecordedSession: () => void = () => {};

async function cli(...args: string[]) {
  return runBrowserCli(runtime, args);
}

const describeBrowser = hasPlaywrightCli ? describe : describe.skip;

/** CSP violation directives: Chrome reports e.g. `script-src-elem` for element loads. */
function hasViolation(
  violations: { directive: string; blocked: string }[],
  directive: string,
  blocked: string,
) {
  return violations.some(
    (v) =>
      (v.directive === directive || v.directive.startsWith(`${directive}-`)) &&
      v.blocked === blocked,
  );
}

const TOOL_INPUT = { city: 'Lisbon' };
const TOOL_RESULT = {
  content: [{ type: 'text', text: 'sunny' }],
  isError: false,
};

/**
 * Fixture third-party view. It runs the full host handshake through the relay
 * frame, probes network/DOM isolation, tries to spoof the host with a message
 * posted straight to the top window, and reports everything back to the host
 * page over postMessage (`test/report`).
 */
function fixtureView(opts: { allowedFetch?: string; allowedImg?: string }) {
  const allowedFetchLine = opts.allowedFetch
    ? `report.probes.fetchAllowed = await tryFetch(${JSON.stringify(opts.allowedFetch)});`
    : '';
  const allowedImgLine = opts.allowedImg
    ? `var imgOk = new Image(); imgOk.src = ${JSON.stringify(opts.allowedImg)}; report.probes.imgAllowed = imgOk.src;`
    : '';
  return (
    `<!doctype html><html><body><div id="fixture">fixture-root</div><script>
(async function () {
  var report = { violations: [], probes: {}, handshake: {}, spoofed: [] };
  function post() {
    window.parent.postMessage({ jsonrpc: '2.0', method: 'test/report', params: report }, '*');
  }
  document.addEventListener('securitypolicyviolation', function (e) {
    report.violations.push({ directive: e.violatedDirective, blocked: e.blockedURI });
  });
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.id === 4242 || d.id === 777) { report.spoofed.push(d); return; }
    if (d.id === 1) {
      report.handshake.initialize = d.result || d.error;
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    }
    if (d.method === 'ui/notifications/tool-input') report.handshake.toolInput = d.params;
    if (d.method === 'ui/notifications/tool-result') report.handshake.toolResult = d.params;
  });
  window.parent.postMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26' } }, '*');
  try { window.top.postMessage({ jsonrpc: '2.0', id: 4242, method: 'ui/initialize' }, '*'); } catch (e) {}
  async function tryFetch(u) {
    try { await fetch(u); return 'resolved'; } catch (e) { return 'rejected:' + (e && e.name); }
  }
  report.probes.fetchBlocked = await tryFetch('https://blocked.example.test/api');
  report.probes.fetchOther = await tryFetch('https://other.example.test/api');
  ${allowedFetchLine}
  var img = new Image(); img.src = 'https://img-blocked.example.test/x.png'; report.probes.imgBlocked = img.src;
  var img2 = new Image(); img2.src = 'https://img-other.example.test/x.png'; report.probes.imgOther = img2.src;
  ${allowedImgLine}
  var s = document.createElement('script'); s.src = 'https://script-blocked.example.test/lib.js'; document.body.appendChild(s); report.probes.scriptBlocked = s.src;
  var form = document.createElement('form'); form.action = 'https://form.example.test/submit'; form.method = 'post'; document.body.appendChild(form);
  try { form.submit(); report.probes.formSubmit = 'called'; } catch (e) { report.probes.formSubmit = 'threw:' + e.name; }
  try { window.top.location.href = 'https://evil.example.test/'; report.probes.topNav = 'set-no-throw'; } catch (e) { report.probes.topNav = 'threw:' + e.name; }
  try { void window.top.document; report.probes.topDoc = 'read'; } catch (e) { report.probes.topDoc = 'threw:' + e.name; }
  try { void window.parent.parent.document; report.probes.grandparentDoc = 'read'; } catch (e) { report.probes.grandparentDoc = 'threw:' + e.name; }
  report.probes.cookie = (function () { try { return document.cookie; } catch (e) { return 'threw:' + e.name; } })();
  try { window.localStorage.getItem('x'); report.probes.localStorage = 'read'; } catch (e) { report.probes.localStorage = 'threw:' + e.name; }
  setTimeout(post, 700);
})();
</` + `script></body></html>`
  );
}

/** Mount the harness with the given props and collect the fixture's report. */
async function mountAndReport(props: Record<string, unknown>) {
  const output = await cli(
    'run-code',
    `async page => {
      await page.setContent('<div id="root"></div>');
      await page.addStyleTag({ url: '/src/global.css' });
      await page.evaluate(() => {
        window.__reports = [];
        window.addEventListener('message', (e) => {
          if (e.data && e.data.method === 'test/report') window.__reports.push(e.data.params);
        });
      });
      await page.evaluate(async (mountProps) => {
        const { mountThirdPartyFrameHarness } = await import('/src/components/mcp-apps/third-party-frame-browser-harness.tsx');
        mountThirdPartyFrameHarness(document.getElementById('root'), mountProps);
      }, ${JSON.stringify(props)});
      // A message posted to the board page from a window other than the outer
      // frame (here: the board page itself) must be ignored.
      await page.evaluate(() => {
        window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', id: 777, method: 'ui/initialize' }, source: window }));
      });
      await page.waitForFunction(() => window.__reports.length > 0, null, { timeout: 20000 });
      return await page.evaluate(() => ({
        reports: window.__reports,
        url: location.href,
        frameSandbox: document.querySelector('iframe[data-ui="mcp-app-third-party-frame"]')?.getAttribute('sandbox'),
        frameCount: document.querySelectorAll('iframe[data-ui="mcp-app-third-party-frame"]').length,
      }));
    }`,
  );
  return JSON.parse(output.match(/### Result\n(.*)\n/)![1]);
}

describeBrowser('third-party MCP App frame isolation', () => {
  beforeAll(async () => {
    releaseRecordedSession = await acquireRecordedSession(runtime);
    vite = Bun.spawn(
      [
        'npm',
        '--prefix',
        'ui',
        'run',
        'dev',
        '--',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--strictPort',
      ],
      { stdout: 'pipe', stderr: 'ignore' },
    );
    await waitForViteReady(vite);
    await cli('open', url);
  }, 180_000);

  afterAll(async () => {
    let cleanupError: unknown;
    try {
      if (!runtime.recorded) await cli('close');
    } catch (error) {
      cleanupError = error;
    } finally {
      try {
        vite?.kill();
        await vite?.exited;
      } finally {
        try {
          runtime.cleanup();
        } finally {
          releaseRecordedSession();
        }
      }
    }
    if (cleanupError) throw cleanupError;
  }, 30_000);

  it('csp null: the view has no network access, no board access, and spoofed messages are ignored', async () => {
    const result = await mountAndReport({
      html: fixtureView({}),
      csp: null,
      toolInput: TOOL_INPUT,
      toolResult: TOOL_RESULT,
      title: 'Fixture app',
      displayMode: 'inline',
    });
    expect(result.frameCount).toBe(1);
    expect(result.frameSandbox).toBe('allow-scripts');

    const [report] = result.reports;
    // The handshake through the relay frame works end to end.
    expect(report.handshake.initialize).toMatchObject({
      protocolVersion: '2026-01-26',
      hostCapabilities: { openLinks: true },
    });
    expect(report.handshake.initialize.hostContext).toMatchObject({
      displayMode: 'inline',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: { maxHeight: 600 },
    });
    expect(report.handshake.toolInput).toEqual({ arguments: TOOL_INPUT });
    expect(report.handshake.toolResult).toEqual(TOOL_RESULT);

    // No network access: every fetch/image/script is blocked and observed as a
    // CSP violation.
    expect(report.probes.fetchBlocked).not.toBe('resolved');
    expect(report.probes.fetchOther).not.toBe('resolved');
    const violations = report.violations;
    expect(
      hasViolation(
        violations,
        'connect-src',
        'https://blocked.example.test/api',
      ),
    ).toBe(true);
    expect(
      hasViolation(violations, 'connect-src', 'https://other.example.test/api'),
    ).toBe(true);
    expect(
      hasViolation(
        violations,
        'img-src',
        'https://img-blocked.example.test/x.png',
      ),
    ).toBe(true);
    expect(
      hasViolation(
        violations,
        'script-src',
        'https://script-blocked.example.test/lib.js',
      ),
    ).toBe(true);
    // The form submit and the top navigation never happened: the report
    // arrived, so the frame did not navigate away, and the board page is
    // still the vite origin.
    expect(report.probes.formSubmit).toBe('called');
    expect(new URL(result.url).origin).toBe(new URL(url).origin);

    // No access to the board page, its cookies or its storage (in the sandboxed
    // opaque origin even reading document.cookie throws).
    expect(report.probes.topDoc).toMatch(/^threw/);
    expect(report.probes.grandparentDoc).toMatch(/^threw/);
    expect(
      report.probes.cookie === '' || /^threw/.test(report.probes.cookie),
    ).toBe(true);
    expect(report.probes.localStorage).toMatch(/^threw/);

    // Messages posted to the board page from any window other than the outer
    // frame (the inner view via window.top, the board page itself) got no
    // answer.
    expect(report.spoofed).toEqual([]);
  }, 60_000);

  it('with connectDomains/resourceDomains: the listed origin passes the policy, others stay blocked', async () => {
    const result = await mountAndReport({
      html: fixtureView({
        allowedFetch: 'https://api.example.test/api',
        allowedImg: 'https://cdn.example.test/x.png',
      }),
      csp: {
        connectDomains: ['https://api.example.test'],
        resourceDomains: ['https://cdn.example.test'],
      },
      toolInput: TOOL_INPUT,
      toolResult: TOOL_RESULT,
      title: 'Fixture app',
      displayMode: 'inline',
    });
    const [report] = result.reports;
    // The handshake still works.
    expect(report.handshake.initialize).toMatchObject({
      protocolVersion: '2026-01-26',
    });
    expect(report.handshake.toolResult).toEqual(TOOL_RESULT);

    // The allowed connect origin is not blocked by the policy (the fetch
    // itself still fails: the origin does not exist), while other origins are
    // refused with a connect-src violation.
    expect(report.probes.fetchAllowed).not.toBe('resolved');
    expect(
      hasViolation(
        report.violations,
        'connect-src',
        'https://api.example.test/api',
      ),
    ).toBe(false);
    expect(
      hasViolation(
        report.violations,
        'connect-src',
        'https://blocked.example.test/api',
      ),
    ).toBe(true);
    // Same for images: the resource origin is allowed, others are not.
    expect(
      hasViolation(
        report.violations,
        'img-src',
        'https://cdn.example.test/x.png',
      ),
    ).toBe(false);
    expect(
      hasViolation(
        report.violations,
        'img-src',
        'https://img-blocked.example.test/x.png',
      ),
    ).toBe(true);
    // Scripts stay blocked: script-src only allows inline plus resource domains
    // — the listed resource domain IS in script-src, so a script from the
    // resource domain would be allowed by policy; the blocked one is not.
    expect(
      hasViolation(
        report.violations,
        'script-src',
        'https://script-blocked.example.test/lib.js',
      ),
    ).toBe(true);
  }, 60_000);
});
