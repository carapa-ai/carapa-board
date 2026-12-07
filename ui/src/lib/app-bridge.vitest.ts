// @vitest-environment-options {"url":"https://app.example.test/child?x=1#h"}
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validAppViewFields } from './app-view-context';

/**
 * jsdom tests for the drop-in App tab bridge (`ui/public/app-bridge.js`): the
 * script is dependency-free plain JS, so it is read from `public/` and
 * evaluated in this jsdom window with a faked `window.parent` (the board frame)
 * and a faked `document.currentScript` pointing at the board origin.
 */

const BOARD_ORIGIN = 'https://board.example.test';
const bridgeCode = fs.readFileSync(
  path.resolve(import.meta.dirname, '../../public/app-bridge.js'),
  'utf8',
);

interface Posted {
  data: Record<string, any>;
  origin: string;
}

function loadBridge({ framed = true }: { framed?: boolean } = {}) {
  const posted: Posted[] = [];
  const fakeParent = {
    postMessage: vi.fn((data: unknown, origin: string) => {
      posted.push({ data: data as Record<string, any>, origin });
    }),
  };
  const scriptEl = document.createElement('script');
  scriptEl.src = `${BOARD_ORIGIN}/app-bridge.js`;
  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    get: () => scriptEl,
  });
  const parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  Object.defineProperty(window, 'parent', {
    configurable: true,
    value: framed ? fakeParent : window,
  });
  // jsdom's readyState is 'complete', so the bridge posts once right away.
  window.eval(bridgeCode);
  delete (document as { currentScript?: unknown }).currentScript;
  if (parentDescriptor)
    Object.defineProperty(window, 'parent', parentDescriptor);
  return {
    posted,
    fakeParent,
    clear: () => {
      posted.length = 0;
    },
  };
}

function sendToBridge(parent: unknown, data: unknown, origin = BOARD_ORIGIN) {
  const event = new Event('message');
  Object.defineProperty(event, 'data', { value: data });
  Object.defineProperty(event, 'source', { value: parent });
  Object.defineProperty(event, 'origin', { value: origin });
  window.dispatchEvent(event);
}

function viewContexts(posted: Posted[]) {
  return posted
    .map((p) => p.data)
    .filter((d) => d && d.type === 'carapa:view-context');
}

function lastViewContext(posted: Posted[]) {
  const contexts = viewContexts(posted);
  return contexts[contexts.length - 1];
}

function enterPickMode(parent: unknown) {
  sendToBridge(parent, { type: 'carapa:pick-element', active: true });
}

function click(el: Element) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('style');
  document
    .querySelectorAll('[data-carapa-pick-overlay], [data-carapa-pick-marker]')
    .forEach((el) => el.remove());
  delete (window as { carapaViewContext?: unknown }).carapaViewContext;
  document.head.querySelector('meta[name="carapa-app-bridge"]')?.remove();
});

describe('app-bridge.js', () => {
  it('stays inactive when window.carapaViewContext already exists', () => {
    const existing = { set: vi.fn() };
    (window as any).carapaViewContext = existing;
    const { posted, fakeParent } = loadBridge();
    expect((window as any).carapaViewContext).toBe(existing);
    sendToBridge(fakeParent, { type: 'carapa:view-context-request' });
    expect(posted).toHaveLength(0);
  });

  it('stays inactive with the opt-out meta: no post, no answer, no pick mode', () => {
    const meta = document.createElement('meta');
    meta.name = 'carapa-app-bridge';
    meta.content = ' OFF ';
    document.head.appendChild(meta);
    const { posted, fakeParent } = loadBridge();
    sendToBridge(fakeParent, { type: 'carapa:view-context-request' });
    enterPickMode(fakeParent);
    expect(posted).toHaveLength(0);
    expect((window as any).carapaViewContext).toBeUndefined();
    expect(document.querySelector('[data-carapa-pick-overlay]')).toBeNull();
  });

  it('is a no-op outside a frame: set() does nothing and nothing is posted', () => {
    const { posted } = loadBridge({ framed: false });
    expect(posted).toHaveLength(0);
    const api = (window as any).carapaViewContext;
    expect(api).toBeTruthy();
    api.set({ selectedName: 'x' });
    api.set(null);
    expect(posted).toHaveLength(0);
  });

  it('posts the view context to the board origin only, with path, location and capabilities', () => {
    const { posted, fakeParent, clear } = loadBridge();
    // The initial post after load (jsdom readyState is already complete).
    expect(posted).toHaveLength(1);
    expect(posted[0].origin).toBe(BOARD_ORIGIN);
    const initial = posted[0].data;
    expect(initial.type).toBe('carapa:view-context');
    expect(initial.capabilities).toEqual(['pick-element']);
    expect(initial.fields.path).toBe('/child');
    expect(initial.location).toBe('/child?x=1#h');
    expect(initial.fields.capabilities).toBeUndefined();
    clear();
    // In answer to the board's request.
    sendToBridge(fakeParent, { type: 'carapa:view-context-request' });
    expect(posted).toHaveLength(1);
    expect(posted[0].data.type).toBe('carapa:view-context');
    expect(posted[0].origin).toBe(BOARD_ORIGIN);
    // Messages from another origin or another window are ignored.
    sendToBridge(
      fakeParent,
      { type: 'carapa:view-context-request' },
      'https://evil.test',
    );
    sendToBridge(window, { type: 'carapa:view-context-request' });
    expect(posted).toHaveLength(1);
    // A pathname longer than the 256-char field limit is omitted from
    // `fields.path` (never truncated to a wrong path); the message stays
    // valid, the board still accepts it and its capabilities, and the
    // complete value is in `location`.
    const longPath = `/${'p'.repeat(300)}`;
    window.history.replaceState(null, '', `${longPath}?q=1`);
    try {
      clear();
      sendToBridge(fakeParent, { type: 'carapa:view-context-request' });
      const view = lastViewContext(posted);
      expect(validAppViewFields(view.fields)).toBe(true);
      expect(view.fields.path).toBeUndefined();
      expect(view.location).toBe(`${longPath}?q=1`);
      expect(view.capabilities).toEqual(['pick-element']);
    } finally {
      window.history.replaceState(null, '', '/child?x=1#h');
    }
  });

  it('set() merges app fields, drops invalid keys and values, trims to the board limits; null clears', () => {
    const { posted, clear } = loadBridge();
    clear();
    (window as any).carapaViewContext.set({
      good: 'x',
      'bad key': 'v',
      long: 'y'.repeat(300),
      nested: { a: 1 },
      count: 3,
      flag: true,
      list: ['a', 2, 'z'.repeat(300), null],
    });
    (window as any).carapaViewContext.set({ good: 'y', extra: 'e' });
    const fields = lastViewContext(posted).fields;
    expect(fields.good).toBe('y');
    expect(fields.extra).toBe('e');
    expect(fields.long).toHaveLength(256);
    expect(fields['bad key']).toBeUndefined();
    expect(fields.nested).toBeUndefined();
    expect(fields.count).toBe(3);
    expect(fields.flag).toBe(true);
    expect(fields.list).toEqual(['a', 2, 'z'.repeat(256)]);
    expect(fields.path).toBe('/child');
    // At most 20 keys in the posted fields (path included).
    (window as any).carapaViewContext.set(
      Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, i])),
    );
    expect(
      Object.keys(lastViewContext(posted).fields).length,
    ).toBeLessThanOrEqual(20);
    // null clears the app fields; path stays.
    (window as any).carapaViewContext.set(null);
    const cleared = lastViewContext(posted).fields;
    expect(cleared).toEqual({ path: '/child' });
  });

  it('never lets set() spoof the reserved keys: fields.path stays the pathname', () => {
    const { posted, fakeParent, clear } = loadBridge();
    clear();
    (window as any).carapaViewContext.set({
      path: '/spoof',
      pickedName: 'fake',
      pickedSelector: '#fake',
      pickedTag: 'x',
      pickedId: 'fake',
      real: 'value',
    });
    const fields = lastViewContext(posted).fields;
    expect(fields.path).toBe('/child');
    expect(fields.pickedName).toBeUndefined();
    expect(fields.pickedSelector).toBeUndefined();
    expect(fields.pickedTag).toBeUndefined();
    expect(fields.pickedId).toBeUndefined();
    expect(fields.real).toBe('value');
    // Even after a real pick, a set() cannot overwrite the picked fields or path.
    document.body.innerHTML = `<button id="b" type="button">Target</button>`;
    clear();
    enterPickMode(fakeParent);
    click(document.getElementById('b')!);
    expect(lastViewContext(posted).fields.pickedSelector).toBe('#b');
    clear();
    (window as any).carapaViewContext.set({
      path: '/spoof',
      pickedName: 'fake',
    });
    const after = lastViewContext(posted).fields;
    expect(after.path).toBe('/child');
    expect(after.pickedName).toBe('Target');
    expect(after.pickedSelector).toBe('#b');
  });

  it('a click in pick mode picks the element, blocks the click and reports the picked fields', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `
      <div id="root">
        <a id="link" href="/next">Next page</a>
        <form id="form"><button type="submit">Go</button></form>
      </div>`;
    clear();
    enterPickMode(fakeParent);
    // Entering pick mode is reported back, so the board's toggle can follow.
    expect(posted.map((p) => p.data)).toContainEqual({
      type: 'carapa:pick-element-state',
      active: true,
    });
    expect(document.documentElement.style.cursor).toBe('crosshair');
    const overlay = document.querySelector(
      '[data-carapa-pick-overlay]',
    ) as HTMLElement;
    expect(overlay).toBeTruthy();
    expect(overlay.style.pointerEvents).toBe('none');
    // The outline overlay follows the hovered element.
    document
      .getElementById('link')!
      .dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    expect(overlay.style.display).toBe('block');
    // No app handler, link or form fires: every blocked event is cancelled
    // in the capture phase.
    const link = document.getElementById('link')!;
    const appClick = vi.fn();
    link.addEventListener('click', appClick);
    for (const type of [
      'pointerdown',
      'mousedown',
      'mouseup',
      'auxclick',
      'contextmenu',
    ]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(appClick).not.toHaveBeenCalled();
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    document.getElementById('form')!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    const key = new KeyboardEvent('keydown', {
      key: 'a',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    // The click picks the element under the pointer.
    clear();
    const clickEvent = click(link);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(appClick).not.toHaveBeenCalled();
    // Pick mode is left: overlay removed, cursor restored.
    expect(document.querySelector('[data-carapa-pick-overlay]')).toBeNull();
    expect(document.documentElement.style.cursor).toBe('');
    // The state message and the view context with the picked fields.
    expect(posted.map((p) => p.data)).toContainEqual({
      type: 'carapa:pick-element-state',
      active: false,
    });
    const view = lastViewContext(posted);
    expect(
      view.origin ??
        posted.find((p) => p.data.type === 'carapa:view-context')!.origin,
    ).toBe(BOARD_ORIGIN);
    expect(view.fields.pickedId).toBe('link');
    expect(view.fields.pickedSelector).toBe('#link');
    expect(view.fields.pickedTag).toBe('a');
    expect(view.fields.pickedName).toBe('Next page');
    expect(view.fields.path).toBe('/child');
    expect(view.capabilities).toEqual(['pick-element']);
    expect(posted.every((p) => p.origin === BOARD_ORIGIN)).toBe(true);
  });

  it('builds an nth-of-type path from the nearest unique id ancestor, or from body', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `
      <div id="root">
        <section><button type="button">A</button><button type="button">B</button></section>
      </div>
      <button type="button" id="outside">Outside</button>`;
    clear();
    enterPickMode(fakeParent);
    click(document.querySelectorAll('section button')[1]);
    expect(lastViewContext(posted).fields.pickedSelector).toBe(
      '#root > section:nth-of-type(1) > button:nth-of-type(2)',
    );
    expect(lastViewContext(posted).fields.pickedName).toBe('B');
    enterPickMode(fakeParent);
    click(document.getElementById('outside')!);
    expect(lastViewContext(posted).fields.pickedSelector).toBe('#outside');
    // Without any unique id ancestor: a path from body.
    document.body.innerHTML = `<div><p>one</p><p>two</p></div>`;
    enterPickMode(fakeParent);
    click(document.querySelectorAll('p')[1]);
    expect(lastViewContext(posted).fields.pickedSelector).toBe(
      'body > div:nth-of-type(1) > p:nth-of-type(2)',
    );
  });

  it('uses #id when it resolves to exactly the picked element and falls back to a verified path otherwise', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `
      <button id="über">One</button>
      <button id="--foo">Two</button>
      <button id="-5bad">Three</button>
      <button id="5bad">Four</button>
      <span id="dup">Dup A</span>
      <span id="dup">Dup B</span>`;
    clear();
    const pick = (el: Element) => {
      enterPickMode(fakeParent);
      click(el);
      return lastViewContext(posted).fields;
    };
    // Any id whose `#id` selector resolves to exactly the element (non-ASCII,
    // a leading `--`, ...).
    expect(pick(document.getElementById('über')!).pickedSelector).toBe('#über');
    expect(pick(document.getElementById('--foo')!).pickedSelector).toBe(
      '#--foo',
    );
    // Ids that do not parse as a selector: nth-of-type path from body;
    // pickedId is still sent.
    const bad = pick(document.getElementById('-5bad')!);
    expect(bad.pickedSelector).toBe('body > button:nth-of-type(3)');
    expect(bad.pickedId).toBe('-5bad');
    expect(pick(document.getElementById('5bad')!).pickedSelector).toBe(
      'body > button:nth-of-type(4)',
    );
    // A duplicate id is not unique: path from body as well.
    const dup = pick(document.querySelectorAll('#dup')[1]);
    expect(dup.pickedSelector).toBe('body > span:nth-of-type(2)');
    expect(dup.pickedId).toBe('dup');
    // An id containing a CSS escape (`\\61 ` parses as `a`): `#\\61 ` would
    // select the other element, so the path is used and it resolves to the
    // picked element.
    document.body.innerHTML = `<div id="a">A</div><div id="\\61 ">Esc</div>`;
    const escEl = document.querySelectorAll('div')[1];
    const esc = pick(escEl);
    expect(esc.pickedId).toBe('\\61 ');
    expect(esc.pickedSelector).toBe('body > div:nth-of-type(2)');
    const resolved = document.querySelectorAll(esc.pickedSelector);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toBe(escEl);
    // Ids with a quote, space or colon do not parse either: verified path.
    document.body.innerHTML = `<span id='q"uote'>Q</span><span id="sp ace">S</span><span id="co:lon">C</span>`;
    for (const [n, id] of [
      [1, 'q"uote'],
      [2, 'sp ace'],
      [3, 'co:lon'],
    ] as const) {
      const el = document.querySelectorAll('span')[n - 1];
      const fields = pick(el);
      expect(fields.pickedId).toBe(id);
      expect(fields.pickedSelector).toBe(`body > span:nth-of-type(${n})`);
      const matches = document.querySelectorAll(fields.pickedSelector);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toBe(el);
    }
    // The `#id` candidate includes the '#': a 256-char id would make a
    // 257-char selector that exceeds the pickedSelector limit (and would be
    // truncated into another element's id), so only ids up to 255 chars use
    // `#id`; pickedId still carries the full 256-char id.
    const id255 = 'i'.repeat(255);
    const id256 = 'j'.repeat(256);
    document.body.innerHTML = `<button id="${id255}">Ok</button><button id="${id256}">Long</button>`;
    expect(pick(document.querySelectorAll('button')[0]).pickedSelector).toBe(
      '#' + id255,
    );
    const longId = pick(document.querySelectorAll('button')[1]);
    expect(longId.pickedSelector).toBe('body > button:nth-of-type(2)');
    expect(longId.pickedId).toBe(id256);
  });

  it('takes pickedName from aria-label, aria-labelledby, label, alt, title, placeholder, then textContent', () => {
    const { posted, fakeParent, clear } = loadBridge();
    const cases: Array<[string, string, string]> = [
      [
        '<button aria-label="Close dialog">x</button>',
        'button',
        'Close dialog',
      ],
      [
        '<span id="lbl">Full name</span><button aria-labelledby="lbl other">x</button><span id="other">here</span>',
        'button',
        'Full name here',
      ],
      // An aria-labelledby target that is contenteditable contributes nothing.
      [
        '<div id="ce" contenteditable>editable secret</div><button aria-labelledby="ce">B</button>',
        'button',
        'B',
      ],
      [
        '<label for="email">Email address</label><input id="email">',
        '#email',
        'Email address',
      ],
      ['<label>User name<input></label>', 'input', 'User name'],
      ['<img alt="Sales chart">', 'img', 'Sales chart'],
      ['<button title="Save now">S</button>', 'button', 'Save now'],
      ['<input placeholder="Type here">', 'input', 'Type here'],
      ['<button>  Click   me  </button>', 'button', 'Click me'],
    ];
    for (const [html, target, expected] of cases) {
      document.body.innerHTML = html;
      clear();
      enterPickMode(fakeParent);
      click(document.body.querySelector(target)!);
      expect(lastViewContext(posted).fields.pickedName).toBe(expected);
    }
  });

  it('never uses the value or content of password, input, textarea, select or contenteditable', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `
      <label for="pw">Password</label>
      <input id="pw" type="password">
      <textarea id="ta">secret text</textarea>
      <select id="sel"><option>secret option</option></select>
      <div id="edit" contenteditable>editable secret</div>`;
    (document.getElementById('pw') as HTMLInputElement).value = 'hunter2';
    const serialized = () => JSON.stringify(posted);
    clear();
    enterPickMode(fakeParent);
    click(document.getElementById('pw')!);
    // A password field gets only its label text — never its value.
    expect(lastViewContext(posted).fields.pickedName).toBe('Password');
    expect(serialized()).not.toContain('hunter2');
    enterPickMode(fakeParent);
    click(document.getElementById('ta')!);
    expect(lastViewContext(posted).fields.pickedName).toBeUndefined();
    expect(serialized()).not.toContain('secret text');
    enterPickMode(fakeParent);
    click(document.getElementById('sel')!);
    expect(lastViewContext(posted).fields.pickedName).toBeUndefined();
    expect(serialized()).not.toContain('secret option');
    enterPickMode(fakeParent);
    click(document.getElementById('edit')!);
    expect(lastViewContext(posted).fields.pickedName).toBeUndefined();
    expect(serialized()).not.toContain('editable secret');
    // A password field ignores aria-labelledby entirely, and a <label>
    // wrapping a textarea never leaks the textarea's content.
    document.body.innerHTML = `
      <span id="pwlabel">Secret label</span>
      <input id="pw" type="password" aria-labelledby="pwlabel">
      <label>Wrap <textarea>textarea-secret</textarea><input id="pw2" type="password"></label>`;
    (document.getElementById('pw') as HTMLInputElement).value = 'hunter2';
    clear();
    enterPickMode(fakeParent);
    click(document.getElementById('pw')!);
    expect(lastViewContext(posted).fields.pickedName).toBeUndefined();
    expect(serialized()).not.toContain('Secret label');
    expect(serialized()).not.toContain('hunter2');
    enterPickMode(fakeParent);
    click(document.getElementById('pw2')!);
    expect(lastViewContext(posted).fields.pickedName).toBe('Wrap');
    expect(serialized()).not.toContain('textarea-secret');
  });

  it('caps pickedName at 80 chars and leaves pickedSelector out when longer than 256', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `<button>${'x'.repeat(200)}</button>`;
    clear();
    enterPickMode(fakeParent);
    click(document.querySelector('button')!);
    expect(lastViewContext(posted).fields.pickedName).toHaveLength(80);
    // A deep path without ids builds a selector longer than 256 chars.
    let html = '';
    for (let i = 0; i < 20; i++) html += '<div>';
    html += 'deep';
    document.body.innerHTML = html;
    enterPickMode(fakeParent);
    let el: Element = document.body;
    while (el.firstElementChild) el = el.firstElementChild;
    click(el);
    const fields = lastViewContext(posted).fields;
    expect(fields.pickedSelector).toBeUndefined();
    expect(fields.pickedTag).toBe('div');
    expect(fields.pickedName).toBe('deep');
  });

  it('Escape or active:false cancels without a pick; picked fields stay until the next pick or popstate', () => {
    const { posted, fakeParent, clear } = loadBridge();
    document.body.innerHTML = `<button id="b" type="button">Target</button>`;
    clear();
    // Escape cancels.
    enterPickMode(fakeParent);
    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(posted.map((p) => p.data)).toContainEqual({
      type: 'carapa:pick-element-state',
      active: false,
    });
    expect(viewContexts(posted)).toHaveLength(0);
    expect(document.querySelector('[data-carapa-pick-overlay]')).toBeNull();
    // A pick, then active:false on the next round cancels without a new pick,
    // and the previous picked fields stay in the view context.
    clear();
    enterPickMode(fakeParent);
    click(document.getElementById('b')!);
    expect(lastViewContext(posted).fields.pickedSelector).toBe('#b');
    (window as any).carapaViewContext.set({ page: 'home' });
    expect(lastViewContext(posted).fields.pickedSelector).toBe('#b');
    clear();
    enterPickMode(fakeParent);
    sendToBridge(fakeParent, { type: 'carapa:pick-element', active: false });
    expect(posted.map((p) => p.data)).toContainEqual({
      type: 'carapa:pick-element-state',
      active: false,
    });
    expect(viewContexts(posted)).toHaveLength(0);
    // popstate clears the picked fields and posts the plain view context.
    clear();
    window.dispatchEvent(new Event('popstate'));
    const fields = lastViewContext(posted).fields;
    expect(fields.pickedSelector).toBeUndefined();
    expect(fields.page).toBe('home');
  });

  it('a pick leaves a marker on the element; entering pick mode again or popstate removes it', () => {
    const { fakeParent } = loadBridge();
    document.body.innerHTML = `<button id="b" type="button">Target</button>`;
    const markers = () =>
      document.querySelectorAll('[data-carapa-pick-marker]');
    enterPickMode(fakeParent);
    click(document.getElementById('b')!);
    expect(markers()).toHaveLength(1);
    const marker = markers()[0] as HTMLElement;
    expect(marker.style.pointerEvents).toBe('none');
    expect(marker.parentNode).toBe(document.documentElement);
    // A cancel leaves the marker; re-entering pick mode removes it.
    enterPickMode(fakeParent);
    expect(markers()).toHaveLength(0);
    sendToBridge(fakeParent, { type: 'carapa:pick-element', active: false });
    click(document.getElementById('b')!);
    expect(markers()).toHaveLength(0);
    enterPickMode(fakeParent);
    click(document.getElementById('b')!);
    expect(markers()).toHaveLength(1);
    window.dispatchEvent(new Event('popstate'));
    expect(markers()).toHaveLength(0);
  });
});
