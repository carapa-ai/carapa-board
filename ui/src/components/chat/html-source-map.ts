import i18next from 'i18next';
import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type ParsedElement = DefaultTreeAdapterMap['element'];

/** Attribute that carries a {@link SourceElement} id in the rendered copy. */
export const SOURCE_ID_ATTRIBUTE = 'data-carapa-source-id';

export interface SourceRange {
  start: number;
  end: number;
}

/** An attribute as written in the start tag, with its decoded value. */
export interface SourceAttribute extends SourceRange {
  value: string;
}

/** A text node: its raw source range and its decoded value. */
export interface SourceText extends SourceRange {
  value: string;
}

/**
 * What in-place text editing sees of an element: its text nodes in document
 * order (nested ones included) and a `shape` that also records the inline
 * elements between them. The frame builds the same shape from its DOM.
 */
export interface SourceContent {
  shape: string;
  texts: SourceText[];
  /**
   * Set for an empty element (no child nodes, end tag in the source): the
   * offset between its start and end tag, where a first text is written.
   */
  emptyAt?: number;
}

/**
 * Paragraph, list item and table cells: editable in place while empty, and
 * Enter at the end of their text adds the next element.
 */
export const ITEM_TAGS: ReadonlySet<string> = new Set(['p', 'li', 'td', 'th']);

/** Inline elements that may sit inside an element edited in place. */
export const INLINE_TAGS: ReadonlySet<string> = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'font',
  'i',
  'img',
  'ins',
  'kbd',
  'label',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'time',
  'tt',
  'u',
  'var',
  'wbr',
]);

/** Elements whose text is raw, preformatted or not rendered as page text. */
export const NON_EDITABLE_TAGS: ReadonlySet<string> = new Set([
  'html',
  'head',
  'body',
  'script',
  'style',
  'noscript',
  'template',
  'textarea',
  'title',
  'pre',
  'listing',
  'plaintext',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
]);

/** The document's own elements: never moved and never a place to drop at. */
export const DOCUMENT_ROOT_TAGS: ReadonlySet<string> = new Set([
  'html',
  'head',
  'body',
]);

/** Table parts between a table and its rows: not moved, never a drop place. */
export const TABLE_PART_TAGS: ReadonlySet<string> = new Set([
  'caption',
  'colgroup',
  'col',
  'thead',
  'tbody',
  'tfoot',
]);

/** An element that has a start tag in the source. Offsets index the draft. */
export interface SourceElement {
  /** Position in document order among all parsed elements, as a string. */
  id: string;
  tag: string;
  /** Id of the nearest ancestor that has a source location. */
  parent: string | null;
  /**
   * Tag and child-index path from the root: stable across edits that leave
   * the element in place, unlike `id`.
   */
  key: string;
  /** Outer HTML. */
  outer: SourceRange;
  startTag: SourceRange;
  endTag: SourceRange | null;
  /** Attributes of the start tag by lower-case name. */
  attrs: ReadonlyMap<string, SourceAttribute>;
  /**
   * Text content for in-place editing; `null` unless the element holds only
   * text and inline elements, with at least one text node. Computed on demand.
   */
  content: () => SourceContent | null;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
}

export interface HtmlSourceMap {
  byId: ReadonlyMap<string, SourceElement>;
  byKey: ReadonlyMap<string, SourceElement>;
  /** Tag names of every parsed element in document order (see annotate). */
  tags: readonly string[];
}

const isElement = (node: object): node is ParsedElement => 'tagName' in node;

function describeContent(
  element: ParsedElement,
  source: string,
): SourceContent | null {
  if (NON_EDITABLE_TAGS.has(element.tagName)) return null;
  const loc = element.sourceCodeLocation;
  if (element.childNodes.length === 0 && ITEM_TAGS.has(element.tagName))
    return loc?.startTag &&
      loc.endTag &&
      loc.endTag.startOffset === loc.startTag.endOffset
      ? { shape: '', texts: [], emptyAt: loc.startTag.endOffset }
      : null;
  const texts: SourceText[] = [];
  let shape = '';
  const walk = (parent: ParsedElement): boolean => {
    for (const child of parent.childNodes) {
      if (isElement(child)) {
        if (!INLINE_TAGS.has(child.tagName)) return false;
        shape += `<${child.tagName}>`;
        if (!walk(child)) return false;
        shape += '</>';
      } else if (child.nodeName === '#text') {
        const at = child.sourceCodeLocation;
        // A range that spans markup the parser dropped (a stray end tag) would
        // delete those bytes when rewritten.
        if (
          !at ||
          /<[a-zA-Z/!?]/.test(source.slice(at.startOffset, at.endOffset))
        )
          return false;
        texts.push({
          start: at.startOffset,
          end: at.endOffset,
          value: (child as DefaultTreeAdapterMap['textNode']).value,
        });
        shape += 'T';
      }
    }
    return true;
  };
  return walk(element) && texts.length > 0 ? { shape, texts } : null;
}

// A textarea reports line breaks as `\n`; source offsets must index its value.
const normalizeLineBreaks = (html: string) => html.replace(/\r\n?/g, '\n');

/**
 * The 1-based line and column of a source offset (as in `outer.start` and
 * `outer.end`), counted on the line-break-normalised text so a CRLF draft
 * gives the same numbers as its LF copy.
 */
export function sourcePoint(
  html: string,
  offset: number,
): { line: number; column: number } {
  const text = normalizeLineBreaks(html);
  const index = Math.min(Math.max(offset, 0), text.length);
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  return {
    line: before.split('\n').length,
    column: index - lineStart + 1,
  };
}

/**
 * Maps the elements of an HTML draft to their source offsets. Elements the
 * parser implies (`<tbody>`, or `<html>`, `<head>` and `<body>` of a
 * fragment) have no start tag in the source and get no entry. Malformed HTML
 * is mapped the way the parser recovers it.
 */
export function parseSourceMap(html: string): HtmlSourceMap {
  const text = normalizeLineBreaks(html);
  const document = parse(text, {
    sourceCodeLocationInfo: true,
    // Same tree as the inert DOMParser document the rendered copy is built from.
    scriptingEnabled: false,
  });
  const newlines: number[] = [];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1))
    newlines.push(i);
  const lineAt = (offset: number) => {
    let lo = 0;
    let hi = newlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newlines[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };

  const tags: string[] = [];
  const byId = new Map<string, SourceElement>();
  const byKey = new Map<string, SourceElement>();
  const stack = document.childNodes
    .filter(isElement)
    .map((node, index) => ({
      node,
      index,
      path: '',
      parent: null as string | null,
    }))
    .reverse();
  while (stack.length > 0) {
    const { node, index, path, parent } = stack.pop()!;
    const id = String(tags.length);
    const tag = node.tagName.toLowerCase();
    const key = `${path}/${index}:${tag}`;
    tags.push(tag);
    const loc = node.sourceCodeLocation;
    let nearest = parent;
    if (loc?.startTag) {
      const entry: SourceElement = {
        id,
        tag,
        parent,
        key,
        outer: { start: loc.startOffset, end: loc.endOffset },
        startTag: {
          start: loc.startTag.startOffset,
          end: loc.startTag.endOffset,
        },
        endTag: loc.endTag
          ? { start: loc.endTag.startOffset, end: loc.endTag.endOffset }
          : null,
        attrs: new Map(
          node.attrs.flatMap((attr) => {
            const at = loc.attrs?.[attr.name];
            return at
              ? [
                  [
                    attr.name,
                    {
                      start: at.startOffset,
                      end: at.endOffset,
                      value: attr.value,
                    },
                  ] as const,
                ]
              : [];
          }),
        ),
        content: () => describeContent(node, text),
        startLine: lineAt(loc.startOffset),
        endLine: lineAt(Math.max(loc.startOffset, loc.endOffset - 1)),
      };
      byId.set(id, entry);
      byKey.set(key, entry);
      nearest = id;
    }
    const children = node.childNodes.filter(isElement);
    for (let i = children.length - 1; i >= 0; i--)
      stack.push({ node: children[i]!, index: i, path: key, parent: nearest });
  }
  return { byId, byKey, tags };
}

/**
 * Gives every mapped element of `doc` (parsed from the same draft) its id, in
 * the rendered copy only. Any id the file brings itself is removed first. If
 * the DOM does not match the parser's tree element for element, nothing is
 * annotated and nothing becomes selectable.
 */
export function annotateSourceIds(doc: Document, map: HtmlSourceMap): void {
  for (const el of Array.from(doc.querySelectorAll(`[${SOURCE_ID_ATTRIBUTE}]`)))
    el.removeAttribute(SOURCE_ID_ATTRIBUTE);
  const elements: Element[] = [];
  const stack: Element[] = [doc.documentElement];
  while (stack.length > 0) {
    const el = stack.pop()!;
    elements.push(el);
    for (let i = el.children.length - 1; i >= 0; i--)
      stack.push(el.children[i]!);
  }
  if (
    elements.length !== map.tags.length ||
    elements.some((el, i) => el.localName.toLowerCase() !== map.tags[i])
  )
    return;
  elements.forEach((el, i) => {
    if (map.byId.has(String(i)))
      el.setAttribute(SOURCE_ID_ATTRIBUTE, String(i));
  });
}

/** Mapped ancestors of `element` and the element itself, outermost first. */
export function sourceChain(
  map: HtmlSourceMap,
  element: SourceElement,
): SourceElement[] {
  const chain: SourceElement[] = [];
  for (
    let current: SourceElement | undefined = element;
    current;
    current = current.parent ? map.byId.get(current.parent) : undefined
  )
    chain.unshift(current);
  return chain;
}

export function formatLineRange(element: SourceElement): string {
  return element.startLine === element.endLine
    ? i18next.t('chat-parts:selectedElement.line', { line: element.startLine })
    : i18next.t('chat-parts:selectedElement.lines', {
        start: element.startLine,
        end: element.endLine,
      });
}
