/**
 * Containment for chat attachment file paths.
 *
 * `ChatMessageAttachment.path` arrives in a client-supplied request body, and
 * the board later reads that file into transcription and model prompts. Only
 * files the upload endpoint stored in the project's own upload directory may
 * be read back.
 */
import type { FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { lstatAtSync, openFileAt, readFileAt } from '../../lib/group-fs.js';
import { openIpcDir, openIpcDirSync } from '../../lib/ipc-fs.js';
import { logger } from '../../logger.js';
import { effectiveProjectUploadDir } from '../../sandbox/effective-settings.js';
import type { RegisteredGroup } from '../../types.js';

/** Shape of `${Date.now()}-${uuid8}-${safeName}` from the upload endpoint. */
const STORED_UPLOAD_NAME = /^\d+-[0-9a-f]{8}-[A-Za-z0-9._-]+$/;

/** One safe filename segment: what any board producer stores in the upload dir. */
const SAFE_STORED_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Shared check: `rawPath` is absolute, sits directly in the project's upload
 * directory, has a name accepted by `nameOk`, and is a regular file there (not
 * a link). The directory comparison is lexical on purpose: the upload
 * directory is agent-writable IPC, so a realpath of it would only follow
 * whatever the agent placed there.
 */
function resolveStoredAttachmentPath(
  group: RegisteredGroup,
  rawPath: string,
  nameOk: (name: string) => boolean,
): string | null {
  if (!path.isAbsolute(rawPath)) return null;
  const resolved = path.resolve(rawPath);
  if (
    path.dirname(resolved) !==
    path.resolve(effectiveProjectUploadDir(group, DATA_DIR))
  ) {
    return null;
  }
  if (!nameOk(path.basename(resolved))) return null;
  try {
    const dir = openIpcDirSync(path.dirname(resolved));
    if (!dir) return null;
    try {
      return lstatAtSync(dir, path.basename(resolved))?.isFile()
        ? resolved
        : null;
    } finally {
      dir.closeSync();
    }
  } catch {
    return null;
  }
}

/**
 * Return the resolved path when `rawPath` names a regular file that the upload
 * endpoint stored for `group`; otherwise null.
 */
export function resolveUploadedAttachmentPath(
  group: RegisteredGroup,
  rawPath: string,
): string | null {
  return resolveStoredAttachmentPath(group, rawPath, (name) =>
    STORED_UPLOAD_NAME.test(name),
  );
}

/**
 * Like {@link resolveUploadedAttachmentPath} for attachments already in a
 * transcript: the board also stores WhatsApp media (`<ms>-<name>`) and ask
 * handoff uploads in the project upload directory, so any single safe filename
 * segment is accepted. The security property is the directory, not the name.
 */
export function resolveProjectAttachmentPath(
  group: RegisteredGroup,
  rawPath: string,
): string | null {
  return resolveStoredAttachmentPath(
    group,
    rawPath,
    (name) => name !== '.' && name !== '..' && SAFE_STORED_NAME.test(name),
  );
}

/**
 * {@link resolveProjectAttachmentPath} for the model-context readers: with no
 * known group or a rejected path it logs a warning and returns null so the
 * caller skips that attachment instead of failing the turn.
 */
export function resolveProjectAttachmentPathOrWarn(
  group: RegisteredGroup | undefined,
  rawPath: string,
): string | null {
  const resolved = group ? resolveProjectAttachmentPath(group, rawPath) : null;
  if (!resolved) {
    logger.warn(
      { group: group?.folder, path: rawPath },
      'Skipped attachment outside the project upload directory',
    );
  }
  return resolved;
}

/**
 * Open the regular file `name` in the upload directory `uploadDir` through a
 * pinned directory: every segment below `DATA_DIR/ipc` is opened with
 * O_NOFOLLOW, so a linked `uploads` or `uploads/<folder>` (the sandbox can
 * plant one) is refused. Null when the directory or file is missing; a
 * `GroupFsError` propagates for a link, a non-regular file or a path outside
 * the IPC root. The caller closes the handle.
 */
export async function openUploadFile(
  uploadDir: string,
  name: string,
): Promise<{ handle: FileHandle; stat: Stats } | null> {
  const dir = await openIpcDir(uploadDir);
  if (!dir) return null;
  try {
    return await openFileAt(dir, name);
  } finally {
    await dir.close();
  }
}

/** {@link openUploadFile} that reads the bytes; `too_large` above `maxBytes`. */
export async function readUploadFile(
  uploadDir: string,
  name: string,
  maxBytes: number,
): Promise<Buffer | null> {
  const dir = await openIpcDir(uploadDir);
  if (!dir) return null;
  try {
    return (await readFileAt(dir, name, { maxBytes }))?.data ?? null;
  } finally {
    await dir.close();
  }
}
