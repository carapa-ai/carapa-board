/**
 * Core transcription capability. The optional whisper module registers its
 * implementation with setTranscriber(); core callers use getTranscriber().
 */

export type TranscribeOptions = {
  /** null explicitly suppresses the configured Whisper default. */
  language?: string | null;
  prompt?: string;
};

export type Transcriber = (
  buffer: Buffer,
  mimetype: string,
  filename?: string,
  options?: TranscribeOptions,
) => Promise<string>;

let transcriber: Transcriber | null = null;

/** Register the active transcriber, or null to disable transcription. */
export function setTranscriber(next: Transcriber | null): void {
  transcriber = next;
}

/** Get the active transcriber, or null when no transcription module is active. */
export function getTranscriber(): Transcriber | null {
  return transcriber;
}
