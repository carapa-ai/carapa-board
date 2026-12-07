/**
 * Core document-conversion capability. An optional module or plugin registers
 * its implementation with setDocumentConverter(); core callers reach it through
 * convertDocumentToMarkdown() in document-conversion.ts, which adds the cache,
 * timeout and size cap.
 */

export type DocumentConverterInput = {
  buffer: Buffer;
  filename: string;
  mimetype?: string;
};

export type DocumentConverterOptions = {
  /** Run OCR on scanned pages and images. */
  ocr?: boolean;
  /** Aborted when the caller gives up (timeout); the converter should stop work. */
  signal?: AbortSignal;
};

/** Resolves the document as Markdown; rejects on failure or an unsupported type. */
export type DocumentConverter = (
  input: DocumentConverterInput,
  options?: DocumentConverterOptions,
) => Promise<{ markdown: string }>;

let converter: DocumentConverter | null = null;

/** Register the active converter, or null to disable document conversion. */
export function setDocumentConverter(next: DocumentConverter | null): void {
  converter = next;
}

/** Get the active converter, or null when no document converter is registered. */
export function getDocumentConverter(): DocumentConverter | null {
  return converter;
}
