/**
 * Prompt-navigator index extraction for the conversation chat page.
 *
 * The rail shows one tick per user prompt and per invited-persona (`ai:`)
 * message of a conversation. Main-agent replies — including `ai-main:` —
 * are deliberately not ticks: in a main-persona chat every reply would
 * otherwise become one. The extraction runs on the same formatted + hydrated
 * entry list the transcript route serves, so `id`s match its entries.
 */
import {
  TOOL_ACTIVITY_SEGMENT,
  stripToolActivitySegments,
} from '../../stream/agent-display.js';
import type { PromptNavItem } from '../../types.js';

const PROMPT_PREVIEW_MAX_CHARS = 200;
const REPLY_PREVIEW_MAX_CHARS = 120;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;
}

/** Persona (invited AI user) message; excludes the main agent (`ai-main:`). */
export function isPersonaNavEntry(entry: unknown): boolean {
  const e = asRecord(entry);
  if (!e || e.role !== 'assistant') return false;
  const senderUserId = typeof e.senderUserId === 'string' ? e.senderUserId : '';
  const agentName = typeof e.agent_name === 'string' ? e.agent_name : '';
  if (senderUserId.startsWith('ai-main:') || agentName.startsWith('ai-main:'))
    return false;
  return senderUserId.startsWith('ai:') || agentName.startsWith('ai:');
}

/**
 * Best-effort plain text of a message: HTML comments and the listed simple
 * Markdown syntax are dropped, line breaks collapse to spaces.
 */
function plainText(text: string): string {
  const lines: string[] = [];
  let inFence = false;
  for (const rawLine of text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')) {
    if (/^\s*(?:```|~~~)/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    lines.push(
      inFence
        ? rawLine
        : rawLine
            .replace(/^\s{0,3}#{1,6}\s+/, '')
            .replace(/^\s*(?:>\s?)+/, '')
            .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''),
    );
  }
  return lines
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/\*(?=\S)([^*]+?)(?<=\S)\*/g, '$1')
    .replace(/(?<!\w)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whole message as plain text on one line, capped. */
function promptPreviewOf(content: unknown): string {
  if (typeof content !== 'string') return '';
  return plainText(stripToolActivitySegments(content)).slice(
    0,
    PROMPT_PREVIEW_MAX_CHARS,
  );
}

/**
 * Start of the main agent's final answer of a turn: the last non-empty text
 * block (text between tool activity segments) of its assistant entries.
 */
function finalAnswerPreview(
  entries: unknown[],
  from: number,
  to: number,
): string {
  for (let j = to - 1; j >= from; j--) {
    const candidate = asRecord(entries[j]);
    if (
      candidate?.role !== 'assistant' ||
      isPersonaNavEntry(candidate) ||
      typeof candidate.content !== 'string'
    ) {
      continue;
    }
    const blocks = candidate.content.split(TOOL_ACTIVITY_SEGMENT);
    for (let b = blocks.length - 1; b >= 0; b--) {
      const text = plainText(blocks[b]);
      if (text) return text.slice(0, REPLY_PREVIEW_MAX_CHARS);
    }
  }
  return '';
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * Build the prompt index of a formatted, hydrated transcript entry list,
 * oldest first. Turn boundaries are exactly the transcript route's: indices
 * of `role === 'user'` entries, plus index 0 when the first entry is not a
 * user entry (initial assistant block).
 */
export function extractPromptNavItems(entries: unknown[]): PromptNavItem[] {
  const items: PromptNavItem[] = [];
  if (entries.length === 0) return items;

  const turnBoundaries: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (asRecord(entries[i])?.role === 'user') turnBoundaries.push(i);
  }
  if (asRecord(entries[0])?.role !== 'user') turnBoundaries.unshift(0);

  let nextBoundary = 0;
  let turn = 0;
  const seenIds = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    while (
      nextBoundary < turnBoundaries.length &&
      turnBoundaries[nextBoundary] === i
    ) {
      turn = nextBoundary;
      nextBoundary += 1;
    }
    const entry = asRecord(entries[i]);
    if (!entry) continue;
    const id = str(entry.id);
    // Skip entries without an id, and companion rows that repeat an id
    // (e.g. `ai_user_attribution` markers trailing a persona message).
    if (!id || seenIds.has(id)) continue;
    const role = entry.role;
    const isPersona = role === 'assistant' && isPersonaNavEntry(entry);
    if (role !== 'user' && !isPersona) continue;
    seenIds.add(id);

    const item: PromptNavItem = {
      id,
      kind: isPersona ? 'persona' : 'user',
      turn,
      preview: promptPreviewOf(entry.content),
    };
    const senderName = str(entry.sender_name);
    if (senderName) item.senderName = senderName;
    const timestamp = str(entry.created_at);
    if (timestamp) item.timestamp = timestamp;

    if (!isPersona) {
      const turnEnd =
        nextBoundary < turnBoundaries.length
          ? turnBoundaries[nextBoundary]
          : entries.length;
      const replyPreview = finalAnswerPreview(entries, i + 1, turnEnd);
      if (replyPreview) item.replyPreview = replyPreview;
    }
    items.push(item);
  }
  return items;
}
