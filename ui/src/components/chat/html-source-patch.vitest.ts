import { describe, expect, it } from 'vitest';
import { parseSourceMap, type SourceElement } from './html-source-map';
import {
  deleteElement,
  indentListItem,
  insertCopyAfter,
  insertPastedElements,
  moveElementAfter,
  outdentListItem,
  patchAttributes,
  patchText,
  type PatchResult,
} from './html-source-patch';

const FIXTURE = [
  '<!doctype html>',
  '<h1 id="title" onclick="x()">Fixture page</h1>',
  '<p id="intro">Fish &amp; chips with <strong>bold</strong> text.</p>',
  "<p><a id='link' href='https://example.com/old'>Old link</a></p>",
  '<img id="pic" src="data:,x" alt=old>',
  '<img id="bare" src="a"/>',
  '<table><tr><td id="cell">Cell</td></tr></table>',
].join('\n');

function find(html: string, id: string): SourceElement {
  const map = parseSourceMap(html);
  const found = [...map.byId.values()].find(
    (el) =>
      html.slice(el.startTag.start, el.startTag.end).includes(`id="${id}"`) ||
      html.slice(el.startTag.start, el.startTag.end).includes(`id='${id}'`),
  );
  if (!found) throw new Error(id);
  return found;
}

const text = (result: PatchResult) => {
  if (!result.ok) throw new Error(result.reason);
  return result.text;
};

describe('html source patches', () => {
  it('replaces only the changed text node, escaped', () => {
    const h1 = find(FIXTURE, 'title');
    expect(text(patchText(FIXTURE, h1, 'T', ['New <b>& title</b>']))).toBe(
      FIXTURE.replace(
        'Fixture page',
        'New &lt;b&gt;&amp;&nbsp;title&lt;/b&gt;',
      ),
    );
    const intro = find(FIXTURE, 'intro');
    expect(
      text(
        patchText(FIXTURE, intro, 'T<strong>T</>T', [
          'Fish & crisps with ',
          'bold',
          ' text.',
        ]),
      ),
    ).toBe(FIXTURE.replace('chips', 'crisps'));
  });

  it('keeps CRLF line endings outside the edit', () => {
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    expect(text(patchText(crlf, find(crlf, 'title'), 'T', ['Hi']))).toBe(
      crlf.replace('Fixture page', 'Hi'),
    );
  });

  it('rejects a changed structure', () => {
    const intro = find(FIXTURE, 'intro');
    expect(patchText(FIXTURE, intro, 'T', ['Y']).ok).toBe(false);
    expect(patchText(FIXTURE, intro, 'T<em>T</>T', ['a', 'b', 'c']).ok).toBe(
      false,
    );
    expect(patchText(FIXTURE, find(FIXTURE, 'title'), 'T', ['a', 'b']).ok).toBe(
      false,
    );
    const stray = '<p id="x">ab</span>cd</p>';
    expect(patchText(stray, find(stray, 'x'), 'T', ['abXcd']).ok).toBe(false);
    expect(patchText(FIXTURE, find(FIXTURE, 'pic'), 'T', ['a']).ok).toBe(false);
  });

  it('replaces attribute values in their quote style and inserts missing ones', () => {
    expect(
      text(
        patchAttributes(FIXTURE, find(FIXTURE, 'link'), [
          ['href', "https://e.com/?a=1&b='2'"],
        ]),
      ),
    ).toBe(
      FIXTURE.replace(
        'https://example.com/old',
        'https://e.com/?a=1&amp;b=&#39;2&#39;',
      ),
    );
    expect(
      text(
        patchAttributes(FIXTURE, find(FIXTURE, 'pic'), [
          ['src', 'data:,x'],
          ['alt', 'a "b" & c'],
        ]),
      ),
    ).toBe(FIXTURE.replace('alt=old', 'alt="a &quot;b&quot; &amp; c"'));
    expect(
      text(
        patchAttributes(FIXTURE, find(FIXTURE, 'bare'), [
          ['alt', 'x'],
          ['title', 'y'],
        ]),
      ),
    ).toBe(FIXTURE.replace('src="a"/>', 'src="a" alt="x" title="y"/>'));
  });

  it('deletes the outer HTML only', () => {
    expect(text(deleteElement(FIXTURE, find(FIXTURE, 'cell')))).toBe(
      FIXTURE.replace('<td id="cell">Cell</td>', ''),
    );
    const body = [
      ...parseSourceMap('<body><p>x</p></body>').byId.values(),
    ].find((el) => el.tag === 'body')!;
    expect(deleteElement('<body><p>x</p></body>', body).ok).toBe(false);
  });
});

describe('insertPastedElements', () => {
  const keyOf = (draft: string, tag: string, nth = 0) =>
    [...parseSourceMap(draft).byKey.values()].filter((el) => el.tag === tag)[
      nth
    ]!.key;
  const paste = (
    draft: string,
    tag: string,
    markup: string[],
    mode: 'after' | 'replace',
    nth = 0,
  ) => insertPastedElements(draft, keyOf(draft, tag, nth), markup, mode);

  it('writes each element on its own indented CRLF line after a paragraph', () => {
    const draft = '<body>\r\n  <p>one</p>\r\n  <p>two</p>\r\n</body>';
    const result = paste(
      draft,
      'p',
      ['<h2>A</h2>', '<ul><li>b</li></ul>'],
      'after',
    );
    expect(result).toMatchObject({
      ok: true,
      text: '<body>\r\n  <p>one</p>\r\n  <h2>A</h2>\r\n  <ul><li>b</li></ul>\r\n  <p>two</p>\r\n</body>',
    });
    if (result.ok)
      expect(parseSourceMap(result.text).byKey.get(result.openKey)?.tag).toBe(
        'h2',
      );
  });

  it('follows directly when the anchor shares its line', () => {
    const result = paste(
      '<div><p>a</p><p>b</p></div>',
      'p',
      ['<h1>X</h1>'],
      'after',
    );
    expect(result).toMatchObject({
      ok: true,
      text: '<div><p>a</p><h1>X</h1><p>b</p></div>',
    });
  });

  it('replaces an empty paragraph and refuses one with text', () => {
    const draft = '<div>\n  <p> </p>\n  <p>text</p>\n</div>';
    expect(
      paste(draft, 'p', ['<h2>A</h2>', '<p>B</p>'], 'replace'),
    ).toMatchObject({
      ok: true,
      text: '<div>\n  <h2>A</h2>\n  <p>B</p>\n  <p>text</p>\n</div>',
    });
    expect(paste(draft, 'p', ['<p>B</p>'], 'replace', 1)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('has text'),
    });
  });

  it('anchors a list item itself for list items, else its list', () => {
    const draft = '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>';
    expect(paste(draft, 'li', ['<li>x</li>'], 'after')).toMatchObject({
      ok: true,
      text: '<ul>\n  <li>a</li>\n  <li>x</li>\n  <li>b</li>\n</ul>',
    });
    expect(paste(draft, 'li', ['<p>x</p>'], 'after')).toMatchObject({
      ok: true,
      text: '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>\n<p>x</p>',
    });
  });

  it('refuses cells, stray list items and elements without an end tag', () => {
    const reason =
      'Formatted paste works in paragraphs, headings and list items. Use Source for this edit.';
    expect(
      paste('<table><tr><td>a</td></tr></table>', 'td', ['<p>x</p>'], 'after'),
    ).toEqual({ ok: false, reason });
    expect(paste('<p>a</p>', 'p', ['<li>x</li>'], 'after')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no list or table around'),
    });
    expect(paste('<p>open', 'p', ['<p>x</p>'], 'after')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no end tag'),
    });
  });
});

describe('list item indent and outdent', () => {
  const LIST =
    '<ul>\n  <li>A</li>\n  <li>B</li>\n  <li>C\n    <ul><li>C1</li><li>C2</li><li>C3</li></ul>\n  </li>\n</ul>';
  const keyOf = (draft: string, source: string) => {
    const at = draft.replace(/\r\n?/g, '\n').indexOf(source);
    return [...parseSourceMap(draft).byId.values()].find(
      (el) => el.outer.start === at && el.tag === 'li',
    )!.key;
  };
  const move = (
    fn: typeof indentListItem,
    draft: string,
    source: string,
  ): { text: string; open: string } => {
    const result = fn(draft, keyOf(draft, source));
    if (!result.ok) throw new Error(result.reason);
    const open = parseSourceMap(result.text).byKey.get(result.openKey)!;
    return {
      text: result.text,
      open: result.text.slice(open.outer.start, open.outer.end),
    };
  };

  it('indents into a new list of the same tag at the end of the previous item', () => {
    const { text, open } = move(indentListItem, LIST, '<li>B</li>');
    expect(text).toBe(
      '<ul>\n  <li>A<ul><li>B</li></ul></li>\n  <li>C\n    <ul><li>C1</li><li>C2</li><li>C3</li></ul>\n  </li>\n</ul>',
    );
    expect(open).toBe('<li>B</li>');
    const ordered = '<ol><li>a</li><li>b</li></ol>';
    expect(move(indentListItem, ordered, '<li>b</li>').text).toBe(
      '<ol><li>a<ol><li>b</li></ol></li></ol>',
    );
  });

  it('indents into the list the previous item already ends with', () => {
    const draft =
      '<ul>\n  <li>A\n    <ul>\n      <li>A1</li>\n    </ul>\n  </li>\n  <li>B</li>\n</ul>';
    expect(move(indentListItem, draft, '<li>B</li>').text).toBe(
      '<ul>\n  <li>A\n    <ul>\n      <li>A1</li>\n      <li>B</li>\n    </ul>\n  </li>\n</ul>',
    );
  });

  it('outdents after the parent item and takes the following items along', () => {
    const { text, open } = move(outdentListItem, LIST, '<li>C2</li>');
    expect(text).toBe(
      '<ul>\n  <li>A</li>\n  <li>B</li>\n  <li>C\n    <ul><li>C1</li></ul>\n  </li>\n  <li>C2<ul><li>C3</li></ul></li>\n</ul>',
    );
    expect(open).toBe('<li>C2<ul><li>C3</li></ul></li>');
  });

  it('removes a nested list that is left empty and keeps CRLF', () => {
    const draft =
      '<ul>\r\n  <li>A\r\n    <ul><li>A1</li></ul>\r\n  </li>\r\n</ul>';
    expect(move(outdentListItem, draft, '<li>A1</li>').text).toBe(
      '<ul>\r\n  <li>A\r\n  </li>\r\n  <li>A1</li>\r\n</ul>',
    );
  });

  it('removes the list of an outdented first item that has followers', () => {
    const draft = '<ul><li>C<ul><li>C1</li><li>C2</li></ul></li></ul>';
    expect(move(outdentListItem, draft, '<li>C1</li>').text).toBe(
      '<ul><li>C</li><li>C1<ul><li>C2</li></ul></li></ul>',
    );
  });

  it('refuses the first item, a top-level outdent and missing end tags', () => {
    const refused = (
      fn: typeof indentListItem,
      draft: string,
      source: string,
    ) => {
      const result = fn(draft, keyOf(draft, source));
      expect(result.ok).toBe(false);
      return result.ok ? '' : result.reason;
    };
    expect(refused(indentListItem, LIST, '<li>A</li>')).toContain('first item');
    expect(refused(outdentListItem, LIST, '<li>A</li>')).toContain('top-level');
    expect(refused(indentListItem, '<ul><li>a<li>b</ul>', '<li>b')).toContain(
      'no end tag',
    );
    expect(
      refused(indentListItem, '<ul><li>a<li>b</li></ul>', '<li>b</li>'),
    ).toContain('item before it has no end tag');
    expect(
      refused(
        outdentListItem,
        '<ul><li>a<ul><li>b</li></ul></ul>',
        '<li>b</li>',
      ),
    ).toContain('no end tag');
  });
});

describe('moveElementAfter', () => {
  const PAGE =
    '<h2>A</h2>\n<p>P1</p>\n<p>P2</p>\n<ul>\n  <li>L1</li>\n  <li>L2</li>\n</ul>\n<table>\n  <tbody>\n    <tr><td>r1</td></tr>\n    <tr><td>r2</td></tr>\n  </tbody>\n</table>';
  const keyOf = (draft: string, source: string) => {
    const at = draft
      .replace(/\r\n?/g, '\n')
      .indexOf(source.replace(/\r\n?/g, '\n'));
    return [...parseSourceMap(draft).byId.values()].find(
      (el) => el.outer.start === at && source.startsWith(`<${el.tag}`),
    )!.key;
  };
  const run = (draft: string, source: string, target: string) =>
    moveElementAfter(draft, keyOf(draft, source), keyOf(draft, target));
  const moved = (draft: string, source: string, target: string) => {
    const result = run(draft, source, target);
    if (!result.ok) throw new Error(result.reason);
    const open = parseSourceMap(result.text).byKey.get(result.openKey)!;
    expect(
      result.text
        .replace(/\r\n?/g, '\n')
        .slice(open.outer.start, open.outer.end),
    ).toBe(source.replace(/\r\n?/g, '\n'));
    return result.text;
  };

  it('moves whole lines down with the target indentation, leaving no empty line', () => {
    expect(moved(PAGE, '<h2>A</h2>', '<p>P1</p>')).toBe(
      PAGE.replace('<h2>A</h2>\n<p>P1</p>', '<p>P1</p>\n<h2>A</h2>'),
    );
    expect(moved(PAGE, '<li>L1</li>', '<li>L2</li>')).toBe(
      PAGE.replace(
        '  <li>L1</li>\n  <li>L2</li>',
        '  <li>L2</li>\n  <li>L1</li>',
      ),
    );
    expect(moved(PAGE, '<tr><td>r1</td></tr>', '<tr><td>r2</td></tr>')).toBe(
      PAGE.replace(
        '<tr><td>r1</td></tr>\n    <tr><td>r2</td></tr>',
        '<tr><td>r2</td></tr>\n    <tr><td>r1</td></tr>',
      ),
    );
  });

  it('moves up, and a multi-line element, keeping its own bytes and the line ending', () => {
    const list = '<ul>\r\n  <li>L1</li>\r\n  <li>L2</li>\r\n</ul>';
    const draft = `<h2>A</h2>\r\n<p>P1</p>\r\n${list}\r\n<p>P2</p>`;
    expect(moved(draft, list, '<h2>A</h2>')).toBe(
      `<h2>A</h2>\r\n${list}\r\n<p>P1</p>\r\n<p>P2</p>`,
    );
    expect(moved(draft, '<p>P2</p>', '<h2>A</h2>')).toBe(
      `<h2>A</h2>\r\n<p>P2</p>\r\n<p>P1</p>\r\n${list}`,
    );
  });

  it('moves inline elements on one line without touching other bytes', () => {
    const draft = '<p>a <b>x</b> <i>y</i> end</p>';
    expect(moved(draft, '<b>x</b>', '<i>y</i>')).toBe(
      '<p>a  <i>y</i><b>x</b> end</p>',
    );
    const cells = '<table><tr><td>1</td><td>2</td></tr></table>';
    expect(moved(cells, '<td>1</td>', '<td>2</td>')).toBe(
      '<table><tr><td>2</td><td>1</td></tr></table>',
    );
  });

  it('refuses targets that would break the structure or change nothing', () => {
    const reason = (source: string, target: string) => {
      const result = run(PAGE, source, target);
      expect(result.ok).toBe(false);
      return result.ok ? '' : result.reason;
    };
    expect(reason('<p>P1</p>', '<li>L1</li>')).toContain('Use Source');
    expect(reason('<li>L1</li>', '<p>P1</p>')).toContain('Use Source');
    expect(reason('<p>P2</p>', '<p>P1</p>')).toContain('already follows');
    expect(reason('<h2>A</h2>', '<h2>A</h2>')).toContain('Use Source');
    expect(
      reason('<ul>\n  <li>L1</li>\n  <li>L2</li>\n</ul>', '<li>L1</li>'),
    ).toContain('Use Source');
    expect(reason('<tr><td>r1</td></tr>', '<td>r2</td>')).toContain(
      'Use Source',
    );
    const body = PAGE.indexOf('<tbody>');
    const tbody = [...parseSourceMap(PAGE).byId.values()].find(
      (el) => el.tag === 'tbody' && el.outer.start === body,
    )!;
    expect(moveElementAfter(PAGE, tbody.key, keyOf(PAGE, '<p>P1</p>')).ok).toBe(
      false,
    );
  });

  it('refuses elements in head and elements without an end tag', () => {
    const head =
      '<head><title>T</title><meta charset="utf-8"></head><body><p>a</p><p>b</p></body>';
    expect(run(head, '<title>T</title>', '<p>a</p>').ok).toBe(false);
    expect(run(head, '<p>a</p>', '<meta charset="utf-8">').ok).toBe(false);
    expect(run('<p>a<p>b</p><p>c</p>', '<p>a', '<p>c</p>')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no end tag'),
    });
    expect(
      run('<div><p>a</p></div><p>c</p>', '<p>c</p>', '<p>a</p>'),
    ).toMatchObject({ ok: true });
  });

  it('refuses a move the parser would read differently', () => {
    const draft = '<p>a <b>x</b></p>\n<div>d</div>';
    expect(run(draft, '<div>d</div>', '<b>x</b>')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('read differently'),
    });
  });
});

describe('insertCopyAfter', () => {
  const PAGE =
    '<section class="s">\n  <h2>S</h2>\n  <p>P</p>\n</section>\n<table>\n  <tbody>\n    <tr><td>a</td><td>b</td></tr>\n  </tbody>\n</table>';
  const keyOf = (source: string) => {
    const at = PAGE.indexOf(source);
    return [...parseSourceMap(PAGE).byId.values()].find(
      (el) => el.outer.start === at && source.startsWith(`<${el.tag}`),
    )!.key;
  };
  const copy = (target: string, source = target) =>
    insertCopyAfter(PAGE, keyOf(target), source, 'after');
  const section = PAGE.slice(0, PAGE.indexOf('</section>') + 10);
  const row = '<tr><td>a</td><td>b</td></tr>';

  it('duplicates a section on its own line with the same indentation', () => {
    const result = copy(section);
    if (!result.ok) throw new Error(result.reason);
    expect(result.text).toBe(PAGE.replace(section, `${section}\n${section}`));
    const open = parseSourceMap(result.text).byKey.get(result.openKey)!;
    expect(open.tag).toBe('section');
    expect(open.outer.start).toBe(section.length + 1);
  });

  it('puts a row after a row and a cell after a cell', () => {
    expect(copy(row)).toMatchObject({
      ok: true,
      text: PAGE.replace(row, `${row}\n    ${row}`),
    });
    expect(copy('<td>a</td>')).toMatchObject({
      ok: true,
      text: PAGE.replace('<td>a</td>', '<td>a</td><td>a</td>'),
    });
  });

  it('refuses another group and names both tags', () => {
    expect(copy('<p>P</p>', row)).toMatchObject({
      ok: false,
      reason:
        'A copied <tr> can only be pasted after a <tr>, not after a <p>. Use Source for this edit.',
    });
  });

  it('refuses a target without an end tag', () => {
    const draft = '<p>a<p>b</p>';
    const key = [...parseSourceMap(draft).byId.values()].find(
      (el) => el.outer.start === 0,
    )!.key;
    expect(insertCopyAfter(draft, key, '<p>c</p>', 'after')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no end tag'),
    });
  });
});
