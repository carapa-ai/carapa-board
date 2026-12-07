/**
 * Files an agent hands to another project (`ask_project_agent`, `create_task`):
 * the source is always the caller's own `artifacts/` directory, read without
 * following symlinks, and every entry is read before anything is written.
 */
import { z } from 'zod';
import { GroupFsError } from '../../lib/group-fs.js';
import { containerArtifactsDir } from '../image-generation/artifact-path.js';
import { readArtifactFile } from './artifacts.js';

export const MAX_HANDOFF_FILES = 10;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_TOTAL_FILE_BYTES = 50 * 1024 * 1024;

/** The optional `files` tool parameter; `description` is the tool-specific help text. */
export const handoffFilesSchema = (description: string) =>
  z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_HANDOFF_FILES)
    .optional()
    .describe(description);

export interface HandoffFile {
  name: string;
  buffer: Buffer;
}

/**
 * Read every file named by `entries` from the caller's artifacts. A refused
 * entry throws a message that names it.
 */
export async function readHandoffFiles(
  callerFolder: string,
  entries: string[],
): Promise<HandoffFile[]> {
  const containerPrefix = `${containerArtifactsDir(callerFolder)}/`;
  const files: HandoffFile[] = [];
  let total = 0;
  for (const entry of entries) {
    const refusal = (reason: string) =>
      new Error(`files entry "${entry}": ${reason}`);
    const rel = entry.startsWith('artifacts/')
      ? entry.slice('artifacts/'.length)
      : entry.startsWith(containerPrefix)
        ? entry.slice(containerPrefix.length)
        : null;
    if (rel === null) {
      throw refusal(
        'not a file of the calling project\'s artifacts (use "artifacts/<path>")',
      );
    }
    const segments = rel.split('/');
    if (segments.some((s) => !s || s === '.' || s === '..')) {
      throw refusal('invalid path');
    }
    const remaining = MAX_TOTAL_FILE_BYTES - total;
    let buffer: Buffer | null;
    try {
      buffer = await readArtifactFile(
        callerFolder,
        segments,
        Math.min(MAX_FILE_BYTES, remaining),
      );
    } catch (err) {
      if (err instanceof GroupFsError && err.code === 'too_large') {
        throw refusal(
          remaining < MAX_FILE_BYTES
            ? 'exceeds the 50 MB limit per call'
            : 'exceeds the 25 MB limit per file',
        );
      }
      throw refusal(err instanceof Error ? err.message : String(err));
    }
    if (!buffer) throw refusal('not found, a symlink, or not a regular file');
    total += buffer.length;
    files.push({ name: segments[segments.length - 1], buffer });
  }
  return files;
}
