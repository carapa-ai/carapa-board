import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import {
  DOCUMENT_ROOT_TAGS,
  ITEM_TAGS,
  parseSourceMap,
  sourceChain,
  TABLE_PART_TAGS,
  type HtmlSourceMap,
  type SourceElement,
  type SourceRange,
} from './html-source-map';

/**
 * Byte-preserving edits of an HTML draft. Every function takes the draft, an
 * element of the source map built from that same draft, and returns the draft
 * with only the targeted source ranges replaced; nothing is ever produced by
 * serializing a parsed tree or the frame's DOM. Offsets of the map index the
 * draft with `\r\n` and `\r` read as `\n`; they are translated back here, so a
 * CRLF file keeps its line endings outside the edited spot.
 */
export type PatchResult =
  | { ok: true; text: string }
  | { ok: false; reason: string };

interface Replacement extends SourceRange {
  text: string;
}

const STRUCTURE_CHANGED =
  'The element’s structure changed. Use Source for this edit.';

export function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/ /g, '&nbsp;');
}

export function escapeAttribute(value: string, quote: '"' | "'"): string {
  const escaped = value.replace(/&/g, '&amp;');
  return quote === '"'
    ? escaped.replace(/"/g, '&quot;')
    : escaped.replace(/'/g, '&#39;');
}

/** raw[i]: index in `draft` of character i of the normalized text. */
function rawOffsets(draft: string): number[] {
  const raw: number[] = [];
  for (let i = 0; i < draft.length; i++) {
    raw.push(i);
    if (draft[i] === '\r' && draft[i + 1] === '\n') i++;
  }
  raw.push(draft.length);
  return raw;
}

/** The exact source bytes of `element`'s outer HTML (line endings as in `draft`). */
export function outerSource(draft: string, element: SourceElement): string {
  const raw = rawOffsets(draft);
  return draft.slice(raw[element.outer.start], raw[element.outer.end]);
}

/** `outerSource` ranges, as indexes into `draft`, of every mapped element by id. */
export function outerRanges(
  draft: string,
  map: HtmlSourceMap,
): Record<string, [start: number, end: number]> {
  const raw = rawOffsets(draft);
  const ranges: Record<string, [number, number]> = {};
  for (const [id, { outer }] of map.byId)
    ranges[id] = [raw[outer.start]!, raw[outer.end]!];
  return ranges;
}

function apply(draft: string, replacements: Replacement[]): PatchResult {
  const raw = rawOffsets(draft);
  let text = draft;
  for (const r of [...replacements].sort((a, b) => b.start - a.start)) {
    const start = raw[r.start];
    const end = raw[r.end];
    if (start === undefined || end === undefined || start > end)
      return { ok: false, reason: STRUCTURE_CHANGED };
    text = text.slice(0, start) + r.text + text.slice(end);
  }
  return { ok: true, text };
}

/**
 * Where the caret was in an edited element, as the frame reports it: the index
 * of a text node in `texts` and a character offset in its edited value.
 */
export interface TextCaret {
  index: number;
  offset: number;
}

/** The caret is an integer position inside one of the reported texts. */
function validCaret(caret: TextCaret, values: readonly string[]): boolean {
  const value = values[caret.index];
  return (
    value !== undefined &&
    Number.isInteger(caret.index) &&
    Number.isInteger(caret.offset) &&
    caret.offset >= 0 &&
    caret.offset <= value.length
  );
}

/** `value` escaped, with a `<br>` written at `offset`. */
const withBreak = (value: string, offset: number): string =>
  `${escapeText(value.slice(0, offset))}<br>${escapeText(value.slice(offset))}`;

/**
 * Writes the text nodes of `element` the frame reports (`texts`, in document
 * order, with the frame's `shape`) back to the draft. The element must still
 * have the shape the parent's own parse gives it; only text nodes whose
 * decoded value changed are replaced, escaped, never parsed as HTML. With a
 * `caret`, the text node it points into is also split there around a `<br>`
 * the parent writes itself; a caret outside the reported texts is refused.
 */
export function patchText(
  draft: string,
  element: SourceElement,
  shape: string,
  texts: readonly string[],
  caret: TextCaret | null = null,
): PatchResult {
  const content = element.content();
  if (!content) return { ok: false, reason: STRUCTURE_CHANGED };
  if (content.emptyAt !== undefined) {
    // An empty element has no text node to replace: nothing typed changes
    // nothing, a first text goes between its start and end tag (with a break
    // at the caret when one is reported).
    const typed = shape === 'T' && texts.length === 1 ? texts[0]! : null;
    if (typed === null && (shape !== '' || texts.length > 0))
      return { ok: false, reason: STRUCTURE_CHANGED };
    if (caret && (typed === null || !validCaret(caret, [typed])))
      return { ok: false, reason: STRUCTURE_CHANGED };
    const written =
      typed && caret
        ? withBreak(typed, caret.offset)
        : typed && escapeText(typed);
    return apply(
      draft,
      written
        ? [{ start: content.emptyAt, end: content.emptyAt, text: written }]
        : [],
    );
  }
  // Clearing the only text node leaves the frame with no node at all.
  const cleared = shape === '' && content.shape === 'T' && texts.length === 0;
  const values = cleared ? [''] : texts;
  if (
    (!cleared && shape !== content.shape) ||
    values.length !== content.texts.length
  )
    return { ok: false, reason: STRUCTURE_CHANGED };
  if (caret && (cleared || !validCaret(caret, values)))
    return { ok: false, reason: STRUCTURE_CHANGED };
  const replacements: Replacement[] = [];
  content.texts.forEach((node, i) => {
    if (caret && i === caret.index)
      replacements.push({ ...node, text: withBreak(values[i]!, caret.offset) });
    else if (values[i] !== node.value)
      replacements.push({ ...node, text: escapeText(values[i]!) });
  });
  return apply(draft, replacements);
}

/**
 * Sets attributes of the element's start tag in one pass (offsets of one
 * element must not be reused after a patch). An existing value is replaced in
 * its quote style (an unquoted value becomes double-quoted); a missing
 * attribute is inserted before the end of the tag, double-quoted.
 */
export function patchAttributes(
  draft: string,
  element: SourceElement,
  values: ReadonlyArray<readonly [name: string, value: string]>,
): PatchResult {
  const normalized = draft.replace(/\r\n?/g, '\n');
  const replacements: Replacement[] = [];
  let inserted = '';
  for (const [name, value] of values) {
    const attr = element.attrs.get(name);
    if (!attr) {
      // Nothing typed for an attribute the tag does not have.
      if (value !== '') inserted += ` ${name}="${escapeAttribute(value, '"')}"`;
      continue;
    }
    if (attr.value === value) continue;
    const source = normalized.slice(attr.start, attr.end);
    const head = /^[^\s/>=]+(\s*=\s*)?/.exec(source);
    if (!head) return { ok: false, reason: STRUCTURE_CHANGED };
    const open = head[1] ? source[head[0].length] : undefined;
    if (open === '"' || open === "'") {
      const closed =
        source.length > head[0].length + 1 && source.endsWith(open);
      replacements.push({
        start: attr.start + head[0].length + 1,
        end: closed ? attr.end - 1 : attr.end,
        text: escapeAttribute(value, open),
      });
    } else {
      replacements.push({
        start: head[1] ? attr.start + head[0].length : attr.end,
        end: attr.end,
        text: `${head[1] ? '' : '='}"${escapeAttribute(value, '"')}"`,
      });
    }
  }
  if (inserted) {
    // Before `>` or `/>`; a `/` that is part of an unquoted value stays put.
    let at = element.startTag.end - 1;
    const lastAttrEnd = Math.max(
      element.startTag.start,
      ...Array.from(element.attrs.values(), (a) => a.end),
    );
    if (normalized[at - 1] === '/' && lastAttrEnd <= at - 1) at -= 1;
    const text = /\s/.test(normalized[at - 1] ?? '')
      ? inserted.slice(1)
      : inserted;
    replacements.push({ start: at, end: at, text });
  }
  return apply(draft, replacements);
}

export const canDeleteElement = (element: SourceElement): boolean =>
  element.tag !== 'html' && element.tag !== 'head' && element.tag !== 'body';

/** Removes the element's outer HTML; surrounding whitespace stays. */
export function deleteElement(
  draft: string,
  element: SourceElement,
): PatchResult {
  if (!canDeleteElement(element))
    return { ok: false, reason: `<${element.tag}> cannot be deleted.` };
  return apply(draft, [{ ...element.outer, text: '' }]);
}

/**
 * Key, in `after` (the draft once `element` was deleted from `draft`), of the
 * element to select next: the deleted element's next sibling, else its
 * previous one, else its parent (siblings share the nearest mapped parent and
 * the same <head> or <body>). Each is found in `after` by tag and start
 * offset, which a delete moves by the removed length only for what follows it,
 * so a key that changes because the parser's implied wrapper went too (the
 * `<tbody>` of a last row) still resolves. `null` when none is found.
 */
export function keyAfterDelete(
  draft: string,
  element: SourceElement,
  after: string,
): string | null {
  const before = parseSourceMap(draft);
  const kept = [...parseSourceMap(after).byId.values()];
  const removed = element.outer.end - element.outer.start;
  // Without <html>, <head> or <body> tags every top-level element has no
  // parent: only those in the deleted element's own head or body are siblings.
  const branch = `/${element.key.split('/').slice(1, 3).join('/')}/`;
  const siblings = [...before.byId.values()].filter(
    (el) => el.parent === element.parent && el.key.startsWith(branch),
  );
  const at = siblings.findIndex((el) => el.id === element.id);
  const parent = element.parent ? before.byId.get(element.parent) : undefined;
  for (const el of [siblings[at + 1], siblings[at - 1], parent]) {
    if (!el) continue;
    const start =
      el.outer.start >= element.outer.end
        ? el.outer.start - removed
        : el.outer.start;
    const found = kept.find((k) => k.tag === el.tag && k.outer.start === start);
    if (found) return found.key;
  }
  return null;
}

export const canInsertAfter = (element: SourceElement): boolean =>
  ITEM_TAGS.has(element.tag);

export type InsertResult =
  | { ok: true; text: string; openKey: string }
  | { ok: false; reason: string };

const isCell = (element: SourceElement) =>
  element.tag === 'td' || element.tag === 'th';

/**
 * Key, in `draft`, of the `<td>` / `<th>` that follows the cell `key` in its
 * source row (a `colspan` cell counts once), or `null` for the last cell, for
 * a row the source does not contain (the parser implied it) and for any
 * element that is not a cell.
 */
export function nextCellKey(draft: string, key: string): string | null {
  const map = parseSourceMap(draft);
  const element = map.byKey.get(key);
  if (!element || !isCell(element) || !element.parent) return null;
  if (map.byId.get(element.parent)?.tag !== 'tr') return null;
  const cells = [...map.byId.values()].filter(
    (el) => el.parent === element.parent && isCell(el),
  );
  return cells[cells.indexOf(element) + 1]?.key ?? null;
}

/**
 * How `element` sits on its source line: `ownLine` when only whitespace
 * precedes it (then `indent` is that whitespace), and the line ending used
 * there (the one before this line, else the first of the draft).
 */
function lineLayout(
  draft: string,
  raw: readonly number[],
  normalized: string,
  element: SourceElement,
): { ownLine: boolean; indent: string; eol: string } {
  const lineStart = normalized.lastIndexOf('\n', element.outer.start - 1) + 1;
  const indent = normalized.slice(lineStart, element.outer.start);
  const breakAt = lineStart > 0 ? lineStart - 1 : normalized.indexOf('\n');
  const rawBreak = breakAt < 0 ? -1 : raw[breakAt]!;
  const eol =
    rawBreak < 0
      ? '\n'
      : draft[rawBreak] === '\r' && draft[rawBreak + 1] === '\n'
        ? '\r\n'
        : draft[rawBreak]!;
  return { ownLine: /^[ \t\f]*$/.test(indent), indent, eol };
}

/** Key, in `draft`, of the `tag` element whose outer HTML starts at `start`. */
function elementKeyAt(
  draft: string,
  start: number,
  tag: string,
): string | undefined {
  return [...parseSourceMap(draft).byId.values()].find(
    (el) => el.outer.start === start && el.tag === tag,
  )?.key;
}

/**
 * Adds the element that follows `key`'s element in `draft`: an empty copy of a
 * `<p>` or `<li>`, or, for a `<td>` / `<th>`, a copy of its row with every
 * cell emptied. Start tags are copied from the source without their `id`; an
 * end tag is always written. On its own source line the new element goes on a
 * new line with the same indentation and the line ending used there; otherwise
 * it follows directly. `openKey` is the key, in the returned draft, of the
 * element to edit next (the new element, or the first cell of the new row).
 * Refuses (and says why) when the source lacks a tag the copy needs, or the
 * table uses `rowspan`, which a copied row would break.
 */
export function insertAfterElement(draft: string, key: string): InsertResult {
  const map = parseSourceMap(draft);
  const element = map.byKey.get(key);
  if (!element || !canInsertAfter(element))
    return { ok: false, reason: STRUCTURE_CHANGED };
  const refuse = (what: string, why: string): InsertResult => ({
    ok: false,
    reason: `Cannot add ${what}: ${why}. Use Source for this edit.`,
  });
  const raw = rawOffsets(draft);
  const source = (start: number, end: number) =>
    draft.slice(raw[start], raw[end]);
  const normalized = draft.replace(/\r\n?/g, '\n');
  const normalizedLength = (text: string) =>
    text.replace(/\r\n?/g, '\n').length;
  const startTagCopy = (el: SourceElement) => {
    const { start, end } = el.startTag;
    const id = el.attrs.get('id');
    if (!id) return source(start, end);
    let from = id.start;
    while (from > start && /\s/.test(normalized[from - 1]!)) from--;
    return source(start, from) + source(id.end, end);
  };

  let unit = element;
  let markup: string;
  let openOffset = 0;
  let openTag = element.tag;
  if (!isCell(element)) {
    if (!element.endTag)
      return refuse(`a <${element.tag}>`, 'it has no end tag in the source');
    markup = `${startTagCopy(element)}</${element.tag}>`;
  } else {
    const row = element.parent ? map.byId.get(element.parent) : undefined;
    if (row?.tag !== 'tr')
      return refuse('a row', 'the row has no start tag in the source');
    const cells = [...map.byId.values()].filter(
      (el) => el.parent === row.id && isCell(el),
    );
    if (!row.endTag || cells.some((cell) => !cell.endTag))
      return refuse(
        'a row',
        'the row or one of its cells has no end tag in the source',
      );
    const table = sourceChain(map, row)
      .reverse()
      .find((el) => el.tag === 'table');
    if (
      table &&
      [...map.byId.values()].some(
        (el) =>
          isCell(el) &&
          el.attrs.has('rowspan') &&
          sourceChain(map, el).includes(table),
      )
    )
      return refuse('a row', 'the table uses rowspan');
    unit = row;
    markup = startTagCopy(row);
    let position = row.startTag.end;
    for (const cell of cells) {
      markup += source(position, cell.startTag.start);
      if (cell === cells[0]) {
        openOffset = normalizedLength(markup);
        openTag = cell.tag;
      }
      markup +=
        startTagCopy(cell) + source(cell.endTag!.start, cell.endTag!.end);
      position = cell.endTag!.end;
    }
    markup += source(position, row.endTag.end);
  }

  const { ownLine, indent, eol } = lineLayout(draft, raw, normalized, unit);
  const at = unit.outer.end;
  const result = apply(draft, [
    { start: at, end: at, text: (ownLine ? eol + indent : '') + markup },
  ]);
  if (!result.ok) return result;
  const openStart = at + (ownLine ? 1 + indent.length : 0) + openOffset;
  const openedKey = elementKeyAt(result.text, openStart, openTag);
  return openedKey
    ? { ok: true, text: result.text, openKey: openedKey }
    : { ok: false, reason: STRUCTURE_CHANGED };
}

const PASTE_ANCHOR_TAGS: ReadonlySet<string> = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
]);

const PASTE_UNSUPPORTED =
  'Formatted paste works in paragraphs, headings and list items. Use Source for this edit.';

/** Elements that are only valid inside a list or a table. */
const PASTE_PARTS: ReadonlySet<string> = new Set([
  'li',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
]);

const startTagName = (markup: string) =>
  /^<([a-z][a-z0-9]*)/i.exec(markup)?.[1]?.toLowerCase();

/** Whether the HTML has a text node with a non-whitespace character. */
export function hasText(html: string): boolean {
  const some = (nodes: DefaultTreeAdapterMap['childNode'][]): boolean =>
    nodes.some((node) =>
      node.nodeName === '#text'
        ? /\S/.test((node as DefaultTreeAdapterMap['textNode']).value)
        : 'childNodes' in node && some(node.childNodes),
    );
  return some(parseFragment(html).childNodes);
}

/**
 * Writes `markup` (one string per top-level element, built by the caller, see
 * `pastedMarkup`) after the element `key` in `draft`, or in its place. A `<p>`,
 * heading, `<blockquote>` or `<pre>` is the anchor itself; so is an `<li>`
 * when every pasted element is an `<li>`, otherwise its list is. Any other
 * element is refused. `replace` is allowed only for an anchor without text.
 * Layout follows `insertAfterElement`: on its own line, each element goes on
 * its own line with the anchor's indentation and line ending. Bytes outside the
 * inserted span (and the replaced anchor) stay identical. `openKey` is the key,
 * in the returned draft, of the first inserted element.
 */
export function insertPastedElements(
  draft: string,
  key: string,
  markup: readonly string[],
  mode: 'after' | 'replace',
): InsertResult {
  const map = parseSourceMap(draft);
  const element = map.byKey.get(key);
  const firstTag = startTagName(markup[0] ?? '');
  if (!element || !firstTag) return { ok: false, reason: STRUCTURE_CHANGED };
  const refuse = (reason: string): InsertResult => ({ ok: false, reason });

  let anchor: SourceElement | undefined;
  if (PASTE_ANCHOR_TAGS.has(element.tag)) anchor = element;
  else if (element.tag === 'li') {
    const list = element.parent ? map.byId.get(element.parent) : undefined;
    anchor = markup.every((m) => startTagName(m) === 'li')
      ? element
      : list?.tag === 'ul' || list?.tag === 'ol'
        ? list
        : undefined;
  }
  if (!anchor) return refuse(PASTE_UNSUPPORTED);
  // Items go only among items; parts of a table never go anywhere here.
  if (
    markup.some((m) => {
      const tag = startTagName(m);
      return (
        tag &&
        PASTE_PARTS.has(tag) &&
        !(tag === 'li' && anchor === element && element.tag === 'li')
      );
    })
  )
    return refuse(
      'The pasted list items or table parts have no list or table around them. Use Source for this edit.',
    );
  if (!anchor.endTag)
    return refuse(
      `Cannot paste at a <${anchor.tag}>: it has no end tag in the source. Use Source for this edit.`,
    );
  const raw = rawOffsets(draft);
  const normalized = draft.replace(/\r\n?/g, '\n');
  if (
    mode === 'replace' &&
    hasText(normalized.slice(anchor.outer.start, anchor.outer.end))
  )
    return refuse(
      `Cannot replace a <${anchor.tag}> that has text. Use Source for this edit.`,
    );

  const { ownLine, indent, eol } = lineLayout(draft, raw, normalized, anchor);
  const separator = ownLine ? eol + indent : '';
  const replace = mode === 'replace';
  const at = replace ? anchor.outer.start : anchor.outer.end;
  const written = markup.map(
    (m, i) => (replace && i === 0 ? '' : separator) + m,
  );
  const result = apply(draft, [
    { start: at, end: replace ? anchor.outer.end : at, text: written.join('') },
  ]);
  if (!result.ok) return result;
  const openStart = replace ? at : at + (ownLine ? 1 + indent.length : 0);
  const openKey = elementKeyAt(result.text, openStart, firstTag);
  return openKey
    ? { ok: true, text: result.text, openKey }
    : { ok: false, reason: STRUCTURE_CHANGED };
}

export type ListMove = 'indent' | 'outdent';

const isList = (element: SourceElement | undefined): element is SourceElement =>
  element?.tag === 'ul' || element?.tag === 'ol';

/**
 * Where a moved list item is cut out: from the line break before it when only
 * whitespace precedes it on its line (so no blank line is left), else from its
 * own start.
 */
function lineBreakBefore(normalized: string, start: number): number {
  const lineStart = normalized.lastIndexOf('\n', start - 1) + 1;
  return lineStart > 0 && /^[ \t\f]*$/.test(normalized.slice(lineStart, start))
    ? lineStart - 1
    : start;
}

const refuseMove = (move: ListMove, why: string) =>
  ({
    ok: false,
    reason: `Cannot ${move} the list item: ${why}. Use Source for this edit.`,
  }) as const;

/**
 * The moves of a list item share their checks and their context: a `<li>`
 * that has an end tag, in a `<ul>` / `<ol>` that has one, written in the
 * source.
 */
function moveContext(draft: string, key: string, move: ListMove) {
  const map = parseSourceMap(draft);
  const item = map.byKey.get(key);
  if (!item || item.tag !== 'li')
    return { ok: false, reason: STRUCTURE_CHANGED } as const;
  const list = item.parent ? map.byId.get(item.parent) : undefined;
  if (!isList(list)) return refuseMove(move, 'its list is not in the source');
  if (!item.endTag || !list.endTag)
    return refuseMove(
      move,
      'the item or its list has no end tag in the source',
    );
  const raw = rawOffsets(draft);
  return {
    ok: true,
    map,
    item,
    itemEnd: item.endTag,
    list,
    listEnd: list.endTag,
    raw,
    normalized: draft.replace(/\r\n?/g, '\n'),
    source: (start: number, end: number) => draft.slice(raw[start], raw[end]),
  } as const;
}

/** The end of `from..to` without trailing whitespace. */
function trimEnd(normalized: string, from: number, to: number): number {
  let end = to;
  while (end > from && /\s/.test(normalized[end - 1]!)) end--;
  return end;
}

/**
 * Moves the `<li>` at `key` into a nested list at the end of the `<li>` before
 * it: appended to the `<ul>` / `<ol>` that item already ends with, else into a
 * new list of the item's own list tag without attributes. The item's source
 * (start tag to end tag) moves unchanged; everything else outside the cut and
 * the written spot stays identical. `openKey` is the moved item's key in the
 * returned draft. Refuses the first item and any `<li>`, list or previous item
 * without an end tag.
 */
export function indentListItem(draft: string, key: string): InsertResult {
  const ctx = moveContext(draft, key, 'indent');
  if (!ctx.ok) return ctx;
  const { map, item, list, normalized, source } = ctx;
  const siblings = [...map.byId.values()].filter(
    (el) =>
      el.parent === list.id &&
      el.tag === 'li' &&
      el.outer.end <= item.outer.start,
  );
  const previous = siblings[siblings.length - 1];
  if (!previous) return refuseMove('indent', 'it is the first item');
  if (!previous.endTag)
    return refuseMove(
      'indent',
      'the item before it has no end tag in the source',
    );

  const children = [...map.byId.values()].filter(
    (el) => el.parent === previous.id,
  );
  const last = children[children.length - 1];
  const nested =
    isList(last) &&
    last.endTag &&
    /^\s*$/.test(normalized.slice(last.outer.end, previous.endTag.start))
      ? last
      : undefined;
  if (isList(last) && !last.endTag && !nested)
    return refuseMove(
      'indent',
      'the list inside the item before it has no end tag',
    );

  const moved = source(item.outer.start, item.outer.end);
  let at: number;
  let written: string;
  let skipped: number;
  if (nested) {
    // After the last content of that list, laid out like its last item.
    at = trimEnd(normalized, nested.startTag.end, nested.endTag!.start);
    const sibling = [...map.byId.values()]
      .filter((el) => el.parent === nested.id)
      .at(-1);
    const layout = sibling
      ? lineLayout(draft, ctx.raw, normalized, sibling)
      : null;
    written = (layout?.ownLine ? layout.eol + layout.indent : '') + moved;
    skipped = layout?.ownLine ? 1 + layout.indent.length : 0;
  } else {
    at = previous.endTag.start;
    written = `<${list.tag}>${moved}</${list.tag}>`;
    skipped = list.tag.length + 2;
  }
  const cut = lineBreakBefore(normalized, item.outer.start);
  const result = apply(draft, [
    { start: at, end: at, text: written },
    { start: cut, end: item.outer.end, text: '' },
  ]);
  if (!result.ok) return result;
  const openKey = elementKeyAt(result.text, at + skipped, 'li');
  return openKey
    ? { ok: true, text: result.text, openKey }
    : { ok: false, reason: STRUCTURE_CHANGED };
}

/**
 * Moves the `<li>` at `key`, which sits in a list inside another `<li>`, to
 * directly after that parent `<li>`. The items after it in its list move with
 * it, into a new nested list at the end of the moved item (same list tag, no
 * attributes), so the visual order stays. A list left empty is removed. Source
 * bytes of the moved items are unchanged. Refuses an item of a list that is not
 * inside an `<li>` and any `<li>` or list without an end tag.
 */
export function outdentListItem(draft: string, key: string): InsertResult {
  const ctx = moveContext(draft, key, 'outdent');
  if (!ctx.ok) return ctx;
  const { map, item, itemEnd, list, listEnd, normalized, source } = ctx;
  const parent = list.parent ? map.byId.get(list.parent) : undefined;
  if (parent?.tag !== 'li')
    return refuseMove('outdent', 'it is in a top-level list');
  if (!parent.endTag)
    return refuseMove(
      'outdent',
      'the item around its list has no end tag in the source',
    );

  // What follows the item in its list, up to the list's end tag.
  const followersEnd = trimEnd(normalized, item.outer.end, listEnd.start);
  const followers = followersEnd > item.outer.end;
  // Nothing stays in the list when only whitespace precedes the item.
  const alone = /^\s*$/.test(
    normalized.slice(list.startTag.end, item.outer.start),
  );
  const cutEnd = alone ? list.outer.end : followersEnd;
  const cutStart = lineBreakBefore(
    normalized,
    alone ? list.outer.start : item.outer.start,
  );
  const moved =
    source(item.outer.start, itemEnd.start) +
    (followers
      ? `<${list.tag}>${source(item.outer.end, followersEnd)}</${list.tag}>`
      : '') +
    source(itemEnd.start, item.outer.end);

  const { ownLine, indent, eol } = lineLayout(
    draft,
    ctx.raw,
    normalized,
    parent,
  );
  const at = parent.outer.end;
  const result = apply(draft, [
    { start: cutStart, end: cutEnd, text: '' },
    { start: at, end: at, text: (ownLine ? eol + indent : '') + moved },
  ]);
  if (!result.ok) return result;
  const openKey = elementKeyAt(
    result.text,
    at - (cutEnd - cutStart) + (ownLine ? 1 + indent.length : 0),
    'li',
  );
  return openKey
    ? { ok: true, text: result.text, openKey }
    : { ok: false, reason: STRUCTURE_CHANGED };
}

/** Elements that have no end tag by definition. */
const VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/**
 * What an element may be dropped after: a list item only after a list item, a
 * row after a row, a cell after a cell, any other element after any other
 * element. `null`: the element is not moved and is no place to drop at.
 */
function moveGroup(tag: string): 'li' | 'row' | 'cell' | 'other' | null {
  if (tag === 'li') return 'li';
  if (tag === 'tr') return 'row';
  if (tag === 'td' || tag === 'th') return 'cell';
  return DOCUMENT_ROOT_TAGS.has(tag) || TABLE_PART_TAGS.has(tag)
    ? null
    : 'other';
}

/**
 * Whether the element is in `<head>`, also when the parser implied that tag:
 * `tags` lists the parsed elements in document order, `head` first.
 */
function inHead(map: HtmlSourceMap, element: SourceElement): boolean {
  const head = map.tags.indexOf('head');
  const body = map.tags.indexOf('body');
  const id = Number(element.id);
  return head >= 0 && id > head && (body < 0 || id < body);
}

/** The mapped element with the same parent that ends last before `element`. */
function previousSibling(
  map: HtmlSourceMap,
  element: SourceElement,
): SourceElement | undefined {
  let previous: SourceElement | undefined;
  for (const other of map.byId.values())
    if (
      other.parent === element.parent &&
      other.outer.end <= element.outer.start
    )
      previous = other;
  return previous;
}

/** What a group of {@link moveGroup} may follow, as words for a refusal. */
const COPY_PLACE = {
  li: 'a <li>',
  row: 'a <tr>',
  cell: 'a <td> or <th>',
  other: 'an element that is not a list item or a table part',
} as const;

const sourceLength = (element: SourceElement) =>
  element.outer.end - element.outer.start;

/**
 * The element written at `start` in `after` (the draft parsed again), or
 * `undefined` unless it reads back as a `tag` element of `length` characters
 * under the same kind of parent as `target` in `before` and, when `follows`,
 * right after an element like `target`. Shared by moves and pasted copies.
 */
function placedElement(
  before: HtmlSourceMap,
  after: HtmlSourceMap,
  target: SourceElement,
  start: number,
  tag: string,
  length: number,
  follows: boolean,
): SourceElement | undefined {
  const placed = [...after.byId.values()].find(
    (el) => el.outer.start === start && el.tag === tag,
  );
  if (!placed || sourceLength(placed) !== length) return undefined;
  const parentTag = (m: HtmlSourceMap, el: SourceElement) =>
    el.parent ? m.byId.get(el.parent)?.tag : undefined;
  if (parentTag(after, placed) !== parentTag(before, target)) return undefined;
  const sibling = follows ? previousSibling(after, placed) : undefined;
  return !follows ||
    (sibling &&
      sibling.tag === target.tag &&
      sourceLength(sibling) === sourceLength(target))
    ? placed
    : undefined;
}

/**
 * Moves the element at `key` to directly after the element at `targetKey`; its
 * source bytes (start tag to end tag) move unchanged. Allowed targets keep the
 * markup valid (see {@link moveGroup}); never the element itself, one of its
 * descendants or its previous sibling (a no-op), and nothing in `<head>`.
 * When the element is alone on its source lines, whole lines move and the
 * copy goes on a new line with the target's indentation and line ending (as in
 * `insertAfterElement`), leaving no empty line behind; otherwise the bytes are
 * cut out and written right after the target. Every other byte stays
 * identical. The result is parsed again and refused unless the element is
 * found right after the target under the same kind of parent, so a move the
 * parser would read differently is never written. Refuses a moved element or
 * target that has no end tag in the source. `openKey` is the moved element's
 * key in the returned draft.
 */
export function moveElementAfter(
  draft: string,
  key: string,
  targetKey: string,
): InsertResult {
  const map = parseSourceMap(draft);
  const element = map.byKey.get(key);
  const target = map.byKey.get(targetKey);
  if (!element || !target) return { ok: false, reason: STRUCTURE_CHANGED };
  const refuse = (why: string): InsertResult => ({
    ok: false,
    reason: `Cannot move the <${element.tag}>: ${why}. Use Source for this edit.`,
  });
  const group = moveGroup(element.tag);
  if (!group || inHead(map, element) || inHead(map, target))
    return refuse('this element cannot be moved');
  if (group !== moveGroup(target.tag))
    return refuse(`it cannot go after a <${target.tag}>`);
  if (sourceChain(map, target).includes(element))
    return refuse('it cannot go into itself');
  if (previousSibling(map, element) === target)
    return refuse('it already follows that element');
  for (const el of [element, target])
    if (!el.endTag && !VOID_TAGS.has(el.tag))
      return refuse(`the <${el.tag}> has no end tag in the source`);

  const raw = rawOffsets(draft);
  const normalized = draft.replace(/\r\n?/g, '\n');
  const own = lineLayout(draft, raw, normalized, element);
  const lineEnd = normalized.indexOf('\n', element.outer.end);
  const alone =
    own.ownLine &&
    /^[ \t\f]*$/.test(
      normalized.slice(element.outer.end, lineEnd < 0 ? undefined : lineEnd),
    );
  const lineStart = element.outer.start - own.indent.length;
  const cut: SourceRange = !alone
    ? element.outer
    : lineEnd >= 0
      ? { start: lineStart, end: lineEnd + 1 }
      : { start: Math.max(lineStart - 1, 0), end: normalized.length };
  const at = target.outer.end;
  if (at >= cut.start && at <= cut.end)
    return { ok: false, reason: STRUCTURE_CHANGED };

  const dest = lineLayout(draft, raw, normalized, target);
  const written =
    (dest.ownLine ? dest.eol + dest.indent : '') +
    draft.slice(raw[element.outer.start], raw[element.outer.end]);
  const result = apply(draft, [
    { ...cut, text: '' },
    { start: at, end: at, text: written },
  ]);
  if (!result.ok) return result;

  const start =
    (at > cut.end ? at - (cut.end - cut.start) : at) +
    (dest.ownLine ? 1 + dest.indent.length : 0);
  const after = parseSourceMap(result.text);
  const moved = placedElement(
    map,
    after,
    target,
    start,
    element.tag,
    sourceLength(element),
    true,
  );
  return moved && after.tags.length === map.tags.length
    ? { ok: true, text: result.text, openKey: moved.key }
    : refuse('the markup would be read differently there');
}

/**
 * Writes `source`, the outer HTML of an element copied earlier, directly after
 * the element at `key` (or in its place when `mode` is `replace`, only for an
 * element without text). It goes where the drag move would allow an element of
 * its tag (see {@link moveGroup}): the same group as `key`'s element, nothing
 * in `<head>`, and a target with an end tag. Layout is that of
 * {@link moveElementAfter}: on its own line with the target's indentation and
 * line ending when the target starts its line, otherwise right after it. Every
 * other byte stays identical. The result is parsed again and refused unless
 * the copy is found right after the target (or where it was) under the same
 * kind of parent with the same elements around it. `openKey` is the copy's key
 * in the returned draft. Refusals name both tags.
 */
export function insertCopyAfter(
  draft: string,
  key: string,
  source: string,
  mode: 'after' | 'replace',
): InsertResult {
  const map = parseSourceMap(draft);
  const target = map.byKey.get(key);
  const tag = startTagName(source);
  if (!target || !tag) return { ok: false, reason: STRUCTURE_CHANGED };
  const refuse = (why: string): InsertResult => ({
    ok: false,
    reason: `${why} Use Source for this edit.`,
  });
  const group = moveGroup(tag);
  if (group !== moveGroup(target.tag) || !group)
    return refuse(
      group
        ? `A copied <${tag}> can only be pasted after ${COPY_PLACE[group]}, not after a <${target.tag}>.`
        : `A copied <${tag}> cannot be pasted after a <${target.tag}>.`,
    );
  if (inHead(map, target))
    return refuse(`A copied <${tag}> cannot be pasted in <head>.`);
  if (!target.endTag && !VOID_TAGS.has(target.tag))
    return refuse(
      `A copied <${tag}> cannot be pasted at a <${target.tag}>: it has no end tag in the source.`,
    );

  const replace = mode === 'replace';
  const raw = rawOffsets(draft);
  const normalized = draft.replace(/\r\n?/g, '\n');
  if (
    replace &&
    hasText(normalized.slice(target.outer.start, target.outer.end))
  )
    return refuse(`Cannot replace a <${target.tag}> that has text.`);
  const { ownLine, indent, eol } = lineLayout(draft, raw, normalized, target);
  const lead = ownLine && !replace ? eol + indent : '';
  const at = replace ? target.outer.start : target.outer.end;
  const result = apply(draft, [
    { start: at, end: replace ? target.outer.end : at, text: lead + source },
  ]);
  if (!result.ok) return result;

  const after = parseSourceMap(result.text);
  const placed = placedElement(
    map,
    after,
    target,
    at + (lead ? 1 + indent.length : 0),
    tag,
    source.replace(/\r\n?/g, '\n').length,
    !replace,
  );
  // Elements before the copy, and after it or the replaced element, are the
  // same ones as before.
  const sameTags = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((name, i) => name === b[i]);
  const tagsFrom = (m: HtmlSourceMap, offset: number) => {
    const next = [...m.byId.values()].find((el) => el.outer.start >= offset);
    return next ? m.tags.slice(Number(next.id)) : [];
  };
  const upTo = Number(placed?.id);
  return placed &&
    sameTags(after.tags.slice(0, upTo), map.tags.slice(0, upTo)) &&
    sameTags(tagsFrom(after, placed.outer.end), tagsFrom(map, target.outer.end))
    ? { ok: true, text: result.text, openKey: placed.key }
    : refuse(
        `A copied <${tag}> would be read differently after a <${target.tag}>.`,
      );
}
