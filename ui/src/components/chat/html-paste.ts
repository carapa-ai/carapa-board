import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { micromark } from 'micromark';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { escapeAttribute, escapeText } from './html-source-patch';

/**
 * Turns pasted HTML or Markdown into markup for a user's HTML file. The markup
 * is rebuilt from a parse of the input: element names come from an allowlist,
 * text and attribute values are escaped, and nothing from the input is copied
 * through as a string.
 */
type ChildNode = DefaultTreeAdapterMap['childNode'];
type ParsedElement = DefaultTreeAdapterMap['element'];

const MAX_PASTE_BYTES = 500 * 1024;

const tagSet = (names: string) => new Set(names.split(' '));

/** Kept elements that are not part of a line of text. */
const BLOCK_TAGS = tagSet(
  'p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre table caption thead tbody tfoot tr th td hr',
);
const INLINE_TAGS = tagSet('strong b em i u s del a br sup sub code');
const VOID_TAGS = tagSet('br hr');
/** Elements whose whitespace-only text nodes are layout, not content. */
const LAYOUT_TAGS = tagSet('ul ol table thead tbody tfoot tr');
/** Removed together with their content. */
const DROPPED_TAGS = tagSet(
  'script style template iframe object embed svg math head meta link title noscript',
);
/** Removed and counted. */
const MEDIA_TAGS = tagSet('img picture video audio');

const SAFE_SCHEMES = tagSet('http https mailto tel');

/** http, https, mailto, tel, relative or `#…`. */
function safeHref(href: string): boolean {
  // Browsers ignore control characters and spaces inside a URL scheme.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(
    // eslint-disable-next-line no-control-regex
    href.replace(/[\u0000- ]/g, ''),
  )?.[1];
  return scheme === undefined || SAFE_SCHEMES.has(scheme.toLowerCase());
}

const attribute = (name: string, value: string) =>
  ` ${name}="${escapeAttribute(value, '"').replace(/</g, '&lt;')}"`;

function attributes(element: ParsedElement): string {
  const get = (name: string) =>
    element.attrs.find((attr) => attr.name === name)?.value.trim();
  if (element.tagName === 'a') {
    const href = get('href');
    return href && safeHref(href) ? attribute('href', href) : '';
  }
  if (element.tagName !== 'th' && element.tagName !== 'td') return '';
  let written = '';
  for (const name of ['colspan', 'rowspan']) {
    const value = get(name);
    const count = value && /^\d+$/.test(value) ? Number(value) : 0;
    if (count >= 1 && count <= 50) written += attribute(name, String(count));
  }
  return written;
}

interface Piece {
  block: boolean;
  html: string;
  /** Holds a non-whitespace character of text. */
  text: boolean;
}

interface Walk {
  droppedMedia: number;
}

function render(node: ChildNode, walk: Walk, pre: boolean): Piece[] {
  if (node.nodeName === '#text') {
    const raw = (node as DefaultTreeAdapterMap['textNode']).value;
    const value = pre ? raw : raw.replace(/[ \t\r\n\f]+/g, ' ');
    return value
      ? [{ block: false, html: escapeText(value), text: /\S/.test(value) }]
      : [];
  }
  if (!('tagName' in node)) return [];
  const tag = node.tagName.toLowerCase();
  if (DROPPED_TAGS.has(tag)) return [];
  if (MEDIA_TAGS.has(tag)) {
    walk.droppedMedia++;
    return [];
  }
  const inner = node.childNodes
    .filter(
      (child) =>
        !LAYOUT_TAGS.has(tag) ||
        child.nodeName !== '#text' ||
        /\S/.test((child as DefaultTreeAdapterMap['textNode']).value),
    )
    .flatMap((child) => render(child, walk, pre || tag === 'pre'));
  // Unwrap unknown elements, and inline ones that hold blocks (Google Docs
  // wraps its whole clip in a <b>).
  if (
    (!BLOCK_TAGS.has(tag) && !INLINE_TAGS.has(tag)) ||
    (INLINE_TAGS.has(tag) && inner.some((piece) => piece.block))
  )
    return inner;
  const text = inner.some((piece) => piece.text);
  // An empty paragraph is what Word writes between blocks.
  if (tag === 'p' && !text) return [];
  const html = VOID_TAGS.has(tag)
    ? `<${tag}>`
    : `<${tag}${attributes(node)}>${inner.map((piece) => piece.html).join('')}</${tag}>`;
  return [{ block: BLOCK_TAGS.has(tag), html, text }];
}

/**
 * The markup to paste, one string per top-level element; loose inline content
 * is wrapped in `<p>`. `html` wins over `text`, which is read as Markdown (GFM,
 * raw HTML in it not allowed). Images and other media are dropped and counted.
 */
export function pastedMarkup(input: { html?: string; text?: string }):
  | {
      ok: true;
      nodes: number;
      droppedMedia: number;
      markup: string[];
    }
  | { ok: false; reason: string } {
  const html = input.html?.trim() ? input.html : undefined;
  const raw = html ?? input.text ?? '';
  if (new TextEncoder().encode(raw).length > MAX_PASTE_BYTES)
    return { ok: false, reason: 'The pasted content is too large.' };
  const source =
    html ??
    micromark(raw, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });

  const walk: Walk = { droppedMedia: 0 };
  const markup: string[] = [];
  let loose: Piece[] = [];
  const flush = () => {
    if (loose.some((piece) => piece.text))
      markup.push(
        `<p>${loose
          .map((piece) => piece.html)
          .join('')
          .trim()}</p>`,
      );
    loose = [];
  };
  for (const piece of parseFragment(source).childNodes.flatMap((node) =>
    render(node, walk, false),
  )) {
    if (piece.block) {
      flush();
      markup.push(piece.html);
    } else loose.push(piece);
  }
  flush();
  return markup.length > 0
    ? {
        ok: true,
        nodes: markup.length,
        droppedMedia: walk.droppedMedia,
        markup,
      }
    : { ok: false, reason: 'Nothing to paste.' };
}
