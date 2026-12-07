/**
 * Bounded access to the registered document converter: a timeout, an in-memory
 * LRU cache keyed by the document bytes and a per-document text cap. Every core
 * consumer (knowledge ingestion, WhatsApp attachments, Direct-LLM attachments)
 * goes through here. Direct-LLM rebuilds attachment content for history
 * messages on every turn, so without the cache a document would be converted
 * again each turn.
 */
import { logger } from '../logger.js';
import {
  getDocumentConverter,
  type DocumentConverterInput,
} from './document-converter.js';
import { sha256Hex } from './hash.js';

/** Timeout for conversions that sit on a chat turn. */
export const CHAT_CONVERSION_TIMEOUT_MS = 90_000;
/** Timeout for knowledge ingestion, which may convert large documents. */
export const KNOWLEDGE_CONVERSION_TIMEOUT_MS = 600_000;
/** Longest converted document text handed to a chat model, message or knowledge entry. */
export const DOCUMENT_MAX_CHARS = 40_000;

const CACHE_MAX_ENTRIES = 32;
const CACHE_MAX_CHARS = 8_000_000;

export class NoDocumentConverterError extends Error {
  constructor() {
    super('No document converter module is installed');
    this.name = 'NoDocumentConverterError';
  }
}

// Insertion order is recency order: a hit is re-inserted at the end.
const cache = new Map<string, string>();
let cachedChars = 0;

function cacheGet(key: string): string | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key: string, markdown: string): void {
  if (markdown.length > CACHE_MAX_CHARS) return;
  const previous = cache.get(key);
  if (previous !== undefined) {
    cachedChars -= previous.length;
    cache.delete(key);
  }
  cache.set(key, markdown);
  cachedChars += markdown.length;
  for (const [oldest, text] of cache) {
    if (cache.size <= CACHE_MAX_ENTRIES && cachedChars <= CACHE_MAX_CHARS)
      break;
    cache.delete(oldest);
    cachedChars -= text.length;
  }
}

/** Empty the conversion cache. */
export function clearDocumentConversionCache(): void {
  cache.clear();
  cachedChars = 0;
}

function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[truncated: ${maxChars} of ${text.length} chars]`;
}

export type ConvertDocumentOptions = {
  timeoutMs: number;
  /** Truncate the text beyond this many characters. */
  maxChars: number;
  ocr?: boolean;
};

/**
 * Convert a document with the registered converter. Rejects with
 * NoDocumentConverterError when none is registered, and with the converter's
 * error or a timeout error otherwise; failures are never cached.
 */
export async function convertDocumentToMarkdown(
  input: DocumentConverterInput,
  options: ConvertDocumentOptions,
): Promise<string> {
  const converter = getDocumentConverter();
  if (!converter) throw new NoDocumentConverterError();
  const ocr = options.ocr === true;
  const key = `${sha256Hex(input.buffer)}:ocr=${ocr ? 1 : 0}`;
  let markdown = cacheGet(key);
  if (markdown === undefined) {
    const controller = new AbortController();
    const timeout = new Error(
      `Document conversion timed out after ${options.timeoutMs} ms`,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(timeout);
        reject(timeout);
      }, options.timeoutMs);
    });
    try {
      const result = await Promise.race([
        converter(input, { ocr, signal: controller.signal }),
        timedOut,
      ]);
      markdown = result.markdown;
    } finally {
      clearTimeout(timer);
    }
    if (typeof markdown !== 'string') {
      throw new Error('Document converter returned no Markdown');
    }
    cacheSet(key, markdown);
  }
  return capText(markdown, options.maxChars);
}

/**
 * Chat-turn conversion: the capped Markdown, or null when no converter is
 * registered or it failed or timed out, so the caller keeps its fallback text.
 */
export async function convertDocumentForChat(
  input: DocumentConverterInput,
  timeoutMs = CHAT_CONVERSION_TIMEOUT_MS,
): Promise<string | null> {
  if (!getDocumentConverter()) return null;
  try {
    return await convertDocumentToMarkdown(input, {
      timeoutMs,
      maxChars: DOCUMENT_MAX_CHARS,
    });
  } catch (err) {
    logger.warn(
      { err, filename: input.filename },
      'Document conversion failed; using the fallback text',
    );
    return null;
  }
}
