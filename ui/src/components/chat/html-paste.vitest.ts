import { describe, expect, it } from 'vitest';
import { pastedMarkup } from './html-paste';

function paste(input: { html?: string; text?: string }) {
  const result = pastedMarkup(input);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe('pastedMarkup', () => {
  it('rebuilds a Word table without classes, styles, media or scripts', () => {
    const result = paste({
      html:
        '<table class="MsoTableGrid" style="border:1px"><tr><td><p class="MsoNormal"><b>Art. 1</b></p></td><td>Text</td></tr></table>' +
        '<img src="x.png"><script>alert(1)</script>',
    });
    // parse5 adds the implied <tbody>.
    expect(result.markup).toEqual([
      '<table><tbody><tr><td><p><b>Art. 1</b></p></td><td>Text</td></tr></tbody></table>',
    ]);
    expect(result.nodes).toBe(1);
    expect(result.droppedMedia).toBe(1);
  });

  it('unwraps unknown wrappers and wraps loose text in a paragraph', () => {
    const result = paste({
      html: '<b id="docs-internal-guid-1" style="font-weight:normal"><p>Hi</p><p><span>Hello</span> <o:p>world</o:p></p></b>loose <i>text</i><p>&nbsp;</p><div><h2>Title</h2></div>',
    });
    expect(result.markup).toEqual([
      '<p>Hi</p>',
      '<p>Hello world</p>',
      '<p>loose <i>text</i></p>',
      '<h2>Title</h2>',
    ]);
  });

  it('converts Markdown text with a GFM table and no raw HTML', () => {
    const result = paste({
      text: '## Title\n\n- one\n- two\n\n**bold** ~~gone~~ <b>raw</b>\n\n| A | B |\n|---|---|\n| 1 | 2 |\n',
    });
    const markup = result.markup.join('');
    expect(markup).toContain('<h2>Title</h2>');
    expect(markup).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(markup).toContain('<strong>bold</strong>');
    expect(markup).toContain('<del>gone</del>');
    expect(markup).toContain('&lt;b&gt;raw&lt;/b&gt;');
    expect(markup).toMatch(
      /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/,
    );
  });

  it('drops unsafe hrefs and escapes allowed ones', () => {
    expect(
      paste({ html: '<a href="javascript:alert(1)">x</a>' }).markup,
    ).toEqual(['<p><a>x</a></p>']);
    expect(
      paste({ html: '<a href="jav&#x09;ascript:alert(1)">x</a>' }).markup,
    ).toEqual(['<p><a>x</a></p>']);
    expect(
      paste({ html: '<a href="https://a.test/?q=\'&quot;<&amp;">x</a>' })
        .markup,
    ).toEqual(['<p><a href="https://a.test/?q=\'&quot;&lt;&amp;">x</a></p>']);
  });

  it('keeps colspan and rowspan only as integers 1-50', () => {
    const result = paste({
      html: '<table><tr><td colspan="2" rowspan="x" onclick="y()">a</td><td colspan="99">b</td></tr></table>',
    });
    expect(result.markup[0]).toContain('<td colspan="2">a</td><td>b</td>');
  });

  it('refuses empty and oversized input', () => {
    expect(pastedMarkup({ html: '<p>&nbsp;</p><script>x</script>' })).toEqual({
      ok: false,
      reason: 'Nothing to paste.',
    });
    expect(pastedMarkup({ text: 'x'.repeat(500 * 1024 + 1) }).ok).toBe(false);
  });
});
