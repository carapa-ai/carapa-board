import { MAX_UPLOAD_SERVE_BYTES } from './file-content.js';
import { readFileAt } from './group-fs.js';
import { openIpcDir } from './ipc-fs.js';
import path from 'node:path';

/**
 * Read a validated attachment through a pinned directory: every segment below
 * `DATA_DIR/ipc` is opened with O_NOFOLLOW, so a link planted at the upload
 * directory or the file (sandbox-writable) is refused instead of read. Throws
 * when the file is missing, a link, not a regular file, over
 * `MAX_UPLOAD_SERVE_BYTES` or outside `DATA_DIR/ipc`.
 */
export async function readAttachmentFile(filePath: string): Promise<Buffer> {
  const dir = await openIpcDir(path.dirname(filePath));
  if (!dir) throw new Error('Attachment is missing');
  try {
    const read = await readFileAt(dir, path.basename(filePath), {
      maxBytes: MAX_UPLOAD_SERVE_BYTES,
    });
    if (!read) throw new Error('Attachment is missing');
    return read.data;
  } finally {
    await dir.close();
  }
}
