/**
 * Read one file that an agent of a project names, for a plugin MCP tool.
 * Only two kinds of path are served, both of the calling project: an upload
 * given as the path the agent sees in `[Attached files]` blocks, and
 * `artifacts/<relative path>`. Everything else is refused, never read.
 *
 * A run's prompt names the run-local copy of each attachment
 * (`/workspace/ipc/runs/<run id>/<stored name>`, see `stageRunAttachments`),
 * so that path is accepted too. It only names the upload: the bytes are read
 * from the project's own upload directory, never from the run directory.
 */
import { DATA_DIR } from '../../config.js';
import { GroupFsError } from '../../lib/group-fs.js';
import {
  effectiveContainerUploadDir,
  effectiveProjectUploadDir,
} from '../../sandbox/effective-settings.js';
import { getGroupByFolder } from '../../state-manager.js';
import { readArtifactFile } from './artifacts.js';
import {
  readUploadFile,
  resolveProjectAttachmentPath,
} from './attachment-paths.js';

export type ProjectFileRead =
  | { ok: true; data: Buffer; name: string; source: 'upload' | 'artifact' }
  | { ok: false; reason: 'refused' | 'not_found' | 'too_large' };

const REFUSED: ProjectFileRead = { ok: false, reason: 'refused' };
const NOT_FOUND: ProjectFileRead = { ok: false, reason: 'not_found' };
const TOO_LARGE: ProjectFileRead = { ok: false, reason: 'too_large' };

const ARTIFACTS_PREFIX = 'artifacts/';

/** Run-local attachment copy as `stageRunAttachments` writes it into a prompt. */
const RUN_COPY_RE = /^\/workspace\/ipc\/runs\/run-[A-Za-z0-9-]+\/([^/]+)$/;

/** A file read that ends as a result: a size or link refusal, not a crash. */
function readFailure(err: unknown): ProjectFileRead {
  if (err instanceof GroupFsError) {
    return err.code === 'too_large' ? TOO_LARGE : REFUSED;
  }
  throw err;
}

/**
 * Read the file `filePath` of project `groupFolder`, at most `maxBytes` bytes:
 * its own upload (`<container upload dir>/<stored name>`) or its own artifact
 * (`artifacts/<relative path>`). Another project's upload or artifact, `..`,
 * other absolute paths, links and URLs give a refusal.
 */
export async function readProjectFile(
  groupFolder: string,
  filePath: string,
  maxBytes: number,
): Promise<ProjectFileRead> {
  const group = getGroupByFolder(groupFolder);
  if (!group || typeof filePath !== 'string' || filePath.includes('\0')) {
    return REFUSED;
  }

  const containerPrefix = `${effectiveContainerUploadDir(group)}/`;
  const name = filePath.startsWith(containerPrefix)
    ? filePath.slice(containerPrefix.length)
    : RUN_COPY_RE.exec(filePath)?.[1];
  if (name !== undefined) {
    if (name.includes('/') || name === '.' || name === '..') return REFUSED;
    const uploadDir = effectiveProjectUploadDir(group, DATA_DIR);
    const resolved = resolveProjectAttachmentPath(
      group,
      `${uploadDir}/${name}`,
    );
    if (!resolved) return REFUSED;
    try {
      const data = await readUploadFile(uploadDir, name, maxBytes);
      return data ? { ok: true, data, name, source: 'upload' } : NOT_FOUND;
    } catch (err) {
      return readFailure(err);
    }
  }

  if (filePath.startsWith(ARTIFACTS_PREFIX)) {
    const segments = filePath.slice(ARTIFACTS_PREFIX.length).split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..')) {
      return REFUSED;
    }
    try {
      const data = await readArtifactFile(groupFolder, segments, maxBytes);
      return data
        ? {
            ok: true,
            data,
            name: segments[segments.length - 1],
            source: 'artifact',
          }
        : NOT_FOUND;
    } catch (err) {
      return readFailure(err);
    }
  }

  return REFUSED;
}
