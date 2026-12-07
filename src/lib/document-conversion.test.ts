import { afterEach, describe, expect, test } from 'bun:test';
import {
  clearDocumentConversionCache,
  convertDocumentForChat,
  convertDocumentToMarkdown,
  NoDocumentConverterError,
} from './document-conversion.js';
import { setDocumentConverter } from './document-converter.js';

const doc = (text: string) => ({
  buffer: Buffer.from(text),
  filename: 'a.docx',
});

afterEach(() => {
  setDocumentConverter(null);
  clearDocumentConversionCache();
});

describe('convertDocumentToMarkdown', () => {
  test('rejects without a converter and chat conversion yields null', async () => {
    await expect(
      convertDocumentToMarkdown(doc('x'), { timeoutMs: 100, maxChars: 1000 }),
    ).rejects.toBeInstanceOf(NoDocumentConverterError);
    expect(await convertDocumentForChat(doc('x'))).toBeNull();
  });

  test('caches by bytes and ocr option, and never caches a failure', async () => {
    let calls = 0;
    let fail = true;
    setDocumentConverter(async () => {
      calls++;
      if (fail) throw new Error('boom');
      return { markdown: 'md' };
    });
    await expect(
      convertDocumentToMarkdown(doc('one'), { timeoutMs: 100, maxChars: 1000 }),
    ).rejects.toThrow('boom');
    fail = false;
    const opts = { timeoutMs: 100, maxChars: 1000 };
    expect(await convertDocumentToMarkdown(doc('one'), opts)).toBe('md');
    expect(await convertDocumentToMarkdown(doc('one'), opts)).toBe('md');
    expect(calls).toBe(2);
    await convertDocumentToMarkdown(doc('one'), { ...opts, ocr: true });
    await convertDocumentToMarkdown(doc('two'), opts);
    expect(calls).toBe(4);
  });

  test('evicts the least recently used entry beyond 32 documents', async () => {
    let calls = 0;
    setDocumentConverter(async () => {
      calls++;
      return { markdown: 'md' };
    });
    const opts = { timeoutMs: 100, maxChars: 1000 };
    for (let i = 0; i < 33; i++) {
      await convertDocumentToMarkdown(doc(`d${i}`), opts);
    }
    await convertDocumentToMarkdown(doc('d32'), opts);
    expect(calls).toBe(33);
    await convertDocumentToMarkdown(doc('d0'), opts);
    expect(calls).toBe(34);
  });

  test('truncates above the cap with a note and keeps the full text cached', async () => {
    setDocumentConverter(async () => ({ markdown: 'x'.repeat(100) }));
    const capped = await convertDocumentToMarkdown(doc('a'), {
      timeoutMs: 100,
      maxChars: 40,
    });
    expect(capped).toBe(`${'x'.repeat(40)}\n\n[truncated: 40 of 100 chars]`);
    expect(
      await convertDocumentToMarkdown(doc('a'), {
        timeoutMs: 100,
        maxChars: 1000,
      }),
    ).toHaveLength(100);
  });

  test('aborts a converter that never resolves after the timeout', async () => {
    let signal: AbortSignal | undefined;
    setDocumentConverter((_input, options) => {
      signal = options?.signal;
      return new Promise(() => {});
    });
    await expect(
      convertDocumentToMarkdown(doc('hang'), { timeoutMs: 20, maxChars: 1000 }),
    ).rejects.toThrow('timed out');
    expect(signal?.aborted).toBe(true);
    expect(await convertDocumentForChat(doc('hang'), 20)).toBeNull();
  });
});
