/**
 * Storage step of a chat attachment, shared by the upload route and by
 * agent-to-agent asks: the bytes go to the project's IPC upload directory (the
 * agent container reads them from there) and, with a conversation, into the
 * durable artifact tree as well.
 */
import { randomUUID } from 'crypto';
import path from 'path';
import { DATA_DIR } from '../../config.js';
import { GroupFsError, removeAt, writeFileAt } from '../../lib/group-fs.js';
import { openIpcDir } from '../../lib/ipc-fs.js';
import { logger } from '../../logger.js';
import {
  effectiveContainerUploadDir,
  effectiveProjectUploadDir,
} from '../../sandbox/effective-settings.js';
import type { RegisteredGroup } from '../../types.js';
import { broadcast } from '../../ws-events.js';
import { deleteArtifactByPath, writeArtifactFile } from './artifacts.js';

export interface StoredUpload {
  containerPath: string;
  browserUrl: string;
  /** The sanitised file name. */
  originalName: string;
  absolutePath: string;
  /** Name inside the upload directory. */
  storedName: string;
}

/** The upload directory is a link, FIFO or otherwise not a plain directory. */
export class UploadDirRefusedError extends Error {
  constructor() {
    super(
      'Upload refused: the project upload directory is not a plain directory',
    );
    this.name = 'UploadDirRefusedError';
  }
}

const REFUSED_CODES: ReadonlySet<string> = new Set([
  'symlink',
  'not_directory',
  'invalid_path',
  'not_regular_file',
]);

export async function storeProjectUpload(
  group: RegisteredGroup,
  upload: {
    filename: string;
    buffer: Buffer;
    conversationId?: string | null;
    mimetype?: string | null;
  },
): Promise<StoredUpload> {
  // Sanitise filename — strip path traversal
  const safeName = path
    .basename(upload.filename)
    .replace(/[^a-zA-Z0-9._\-]/g, '_');
  const storedName = `${Date.now()}-${randomUUID().slice(0, 8)}-${safeName}`;

  const uploadDir = effectiveProjectUploadDir(group, DATA_DIR);
  const filePath = path.join(uploadDir, storedName);
  // The agent owns this directory: write through a descriptor pinned below the
  // trusted IPC anchor so a planted link is refused, never followed.
  try {
    const dir = await openIpcDir(uploadDir, { create: true });
    if (!dir) throw new GroupFsError('not_directory', uploadDir);
    try {
      await writeFileAt(dir, storedName, upload.buffer);
    } finally {
      await dir.close();
    }
  } catch (err) {
    if (err instanceof GroupFsError && REFUSED_CODES.has(err.code)) {
      logger.warn(
        { project: group.folder, code: err.code },
        'Refusing upload: unsafe project upload directory',
      );
      throw new UploadDirRefusedError();
    }
    throw err;
  }

  const containerPath = `${effectiveContainerUploadDir(group)}/${storedName}`;
  const browserUrl = `/uploads/${group.folder}/${storedName}`;
  logger.info({ project: group.folder, file: storedName }, 'File uploaded');

  // Keep conversation attachments in the durable artifact tree as well as
  // the IPC upload directory used by the agent. Artifact persistence is
  // best-effort so a thumbnail/sidecar failure never blocks the chat upload.
  if (upload.conversationId) {
    try {
      await writeArtifactFile(
        group.folder,
        `upload/${upload.conversationId}/${storedName}`,
        upload.buffer,
        {
          mimetype: upload.mimetype ?? null,
          caption: safeName,
          source: 'uploaded',
        },
      );
      broadcast({
        type: 'artifacts_changed',
        payload: { folder: group.folder },
      });
    } catch (err) {
      logger.warn(
        { err, conversation_id: upload.conversationId },
        'Failed to save chat attachment as artifact',
      );
    }
  }

  return {
    containerPath,
    browserUrl,
    originalName: safeName,
    absolutePath: filePath,
    storedName,
  };
}

/** The `[Attached files]` block a run prompt uses to find its uploads. */
export function attachedFilesBlock(uploads: StoredUpload[]): string {
  return `[Attached files]\n${uploads
    .map((upload) => `- ${upload.originalName}: ${upload.containerPath}`)
    .join('\n')}`;
}

/** Remove one stored file through a pinned directory; a refused or missing dir is skipped. */
async function removeStoredUpload(upload: StoredUpload): Promise<void> {
  try {
    const dir = await openIpcDir(path.dirname(upload.absolutePath));
    if (!dir) return;
    try {
      await removeAt(dir, upload.storedName);
    } finally {
      await dir.close();
    }
  } catch {
    // best effort
  }
}

/** Best-effort removal of uploads stored for a call that then failed. */
export async function discardStoredUploads(
  folder: string,
  uploads: StoredUpload[],
  conversationId?: string,
): Promise<void> {
  await Promise.all(
    uploads.map(async (upload) => {
      await removeStoredUpload(upload);
      if (conversationId) {
        await deleteArtifactByPath(
          folder,
          `upload/${conversationId}/${upload.storedName}`,
        ).catch(() => {});
      }
    }),
  );
}
