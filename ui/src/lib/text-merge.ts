import { diffIndices } from 'node-diff3';

export interface MergedText {
  text: string;
  /** Moves an offset of `mine` to the same character of `text`. */
  mapOffset: (offset: number) => number;
}

/** Lines with their terminators, so line endings and a missing final newline
 *  stay as each side has them. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Base lines [from, to) replaced by `lines`; from === to is an insertion. */
interface Edit {
  from: number;
  to: number;
  lines: string[];
}

const editsOf = (base: string[], other: string[]): Edit[] =>
  diffIndices(base, other).map(
    ({ buffer1: [from, removed], buffer2Content }) => ({
      from,
      to: from + removed,
      lines: buffer2Content,
    }),
  );

const sameEdit = (x: Edit, y: Edit) =>
  x.from === y.from &&
  x.to === y.to &&
  x.lines.length === y.lines.length &&
  x.lines.every((line, index) => line === y.lines[index]);

/** Whether two edits touch the same base lines. Edits to neighbouring lines,
 *  or an insertion at the edge of a changed range, do not. */
function overlaps(x: Edit, y: Edit): boolean {
  if (x.from === x.to && y.from === y.to) return x.from === y.from;
  if (x.from === x.to) return y.from < x.from && x.from < y.to;
  if (y.from === y.to) return x.from < y.from && y.from < x.to;
  return x.from < y.to && y.from < x.to;
}

/**
 * Three-way line merge: `base` is what both sides started from, `mine` the
 * user's draft, `theirs` the new content on disk. Both sides' changes to the
 * base lines (from `diffIndices`) are applied together; null when they change
 * the same lines differently. Identical changes on both sides merge.
 */
export function mergeText(
  base: string,
  mine: string,
  theirs: string,
): MergedText | null {
  if (theirs === base || theirs === mine)
    return { text: mine, mapOffset: (offset) => offset };
  const baseLines = splitLines(base);
  const mineLines = splitLines(mine);
  const mineEdits = editsOf(baseLines, mineLines);
  const theirEdits = editsOf(baseLines, splitLines(theirs));
  const mergedLines: string[] = [];
  let position = 0;
  let i = 0;
  let j = 0;
  while (i < mineEdits.length || j < theirEdits.length) {
    const x = mineEdits[i];
    const y = theirEdits[j];
    let edit: Edit;
    if (x && y && overlaps(x, y)) {
      if (!sameEdit(x, y)) return null;
      edit = x;
      i++;
      j++;
    } else if (
      !y ||
      (x && (x.from < y.from || (x.from === y.from && x.from === x.to)))
    ) {
      edit = x!;
      i++;
    } else {
      edit = y;
      j++;
    }
    mergedLines.push(...baseLines.slice(position, edit.from), ...edit.lines);
    position = edit.to;
  }
  mergedLines.push(...baseLines.slice(position));
  const text = mergedLines.join('');
  // Where the user's lines went: lines before a changed chunk move by what the
  // chunks before them added or removed.
  const chunks = diffIndices(mineLines, mergedLines);
  const lineStarts = [0];
  for (const line of mineLines)
    lineStarts.push(lineStarts[lineStarts.length - 1]! + line.length);
  const mergedStarts = [0];
  for (const line of mergedLines)
    mergedStarts.push(mergedStarts[mergedStarts.length - 1]! + line.length);
  const mapOffset = (offset: number): number => {
    if (offset >= mine.length) return text.length;
    let line = lineStarts.findIndex((start) => start > offset) - 1;
    if (line < 0) line = mineLines.length - 1;
    const column = offset - lineStarts[line]!;
    let delta = 0;
    for (const {
      buffer1: [from, removed],
      buffer2: [to, added],
    } of chunks) {
      if (from + removed <= line) delta += added - removed;
      else if (from <= line) {
        // The line was replaced by the other side: stay in the replacement.
        if (added === 0) return mergedStarts[to]!;
        const target = to + Math.min(line - from, added - 1);
        return (
          mergedStarts[target]! +
          Math.min(column, mergedLines[target]!.replace(/\r?\n$/, '').length)
        );
      } else break;
    }
    return mergedStarts[line + delta]! + column;
  };
  return { text, mapOffset };
}
