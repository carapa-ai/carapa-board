import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { DATA_DIR } from '../../config.js';
import {
  openFileAt,
  openFileAtSync,
  type PinnedDir,
} from '../../lib/group-fs.js';
import {
  assertArchiveMemberSizes,
  assertRegularArchiveMembers,
} from './archive-safety.js';
import {
  filterTarStream,
  readTarMemberHeadFromStream,
} from './archive-tar-stream.js';
import { TRANSCRIPT_READ_LIMIT_BYTES } from './transcript-append-service.js';

/**
 * Archive bundles live in the agent-writable `transcripts/archive/`. tar opens
 * and writes by path, so it must never read from, extract into or build inside
 * that directory: a swapped directory would let agent-authored members land
 * anywhere. Instead tar reads the bundle from a descriptor pinned with
 * `openFileAt` (stdin) and unpacks/packs only in board-owned temp space.
 */

/** Cap on tar output captured in memory (matches the largest extracted transcript). */
export const TAR_OUTPUT_CAP_BYTES = 64 * 1024 * 1024;

/**
 * Extraction caps for a bundle in the agent-writable `archive/`: no single
 * member may declare more than the transcript read limit, and the whole bundle
 * no more than a bounded multiple of it, so a planted gzip bomb cannot fill
 * the board's temp volume when it is unpacked. Read at call time because this
 * module sits in an import cycle with `transcript-append-service`.
 */
export function archiveMemberSizeCapBytes(): number {
  return TRANSCRIPT_READ_LIMIT_BYTES;
}
export function archiveTotalSizeCapBytes(): number {
  return 16 * TRANSCRIPT_READ_LIMIT_BYTES;
}

/** Board-owned temp space for archive extraction and bundling. */
export function boardTranscriptTempRoot(): string {
  return path.join(DATA_DIR, 'tmp', 'transcripts');
}

/** Fresh unique directory in {@link boardTranscriptTempRoot}. Remove it in `finally`. */
export async function makeBoardTranscriptTempDir(
  prefix: string,
): Promise<string> {
  const root = boardTranscriptTempRoot();
  await fsp.mkdir(root, { recursive: true });
  return fsp.mkdtemp(path.join(root, prefix));
}

function tarFailure(
  status: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): Error {
  return new Error(
    `tar exited with ${status ?? signal}${stderr ? `: ${stderr.trim().slice(0, 500)}` : ''}`,
  );
}

/** Run tar with `stdin` as its standard input; resolves with captured stdout. */
export function runTar(
  args: string[],
  stdin: number | 'ignore',
  maxOutputBytes = TAR_OUTPUT_CAP_BYTES,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', args, { stdio: [stdin, 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let exceeded = false;
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxOutputBytes) {
        exceeded = true;
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      if (exceeded) {
        reject(new Error(`tar output exceeds ${maxOutputBytes} bytes`));
      } else if (status !== 0) {
        reject(tarFailure(status, signal, stderr));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
  });
}

/** Sync twin of {@link runTar}. */
function runTarSync(
  args: string[],
  stdin: number | 'ignore',
  maxOutputBytes = TAR_OUTPUT_CAP_BYTES,
): Buffer {
  const result = spawnSync('tar', args, {
    stdio: [stdin, 'pipe', 'pipe'],
    maxBuffer: maxOutputBytes,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw tarFailure(
      result.status,
      result.signal,
      result.stderr?.toString('utf8') ?? '',
    );
  }
  return result.stdout;
}

/**
 * One bundle held open by descriptor. Every tar run gets a fresh open file
 * description of the very same inode (`/proc/self/fd/<fd>`), so a check and a
 * later extraction cannot be redirected to another file by renaming the path.
 */
export class PinnedArchive {
  private constructor(
    private readonly fd: number,
    private readonly handle: fsp.FileHandle | null,
    readonly stat: fs.Stats,
  ) {}

  /** Null when the bundle does not exist; throws GroupFsError for a link or non-regular file. */
  static async open(
    dir: PinnedDir,
    name: string,
  ): Promise<PinnedArchive | null> {
    const opened = await openFileAt(dir, name);
    return opened
      ? new PinnedArchive(opened.handle.fd, opened.handle, opened.stat)
      : null;
  }

  static openSync(dir: PinnedDir, name: string): PinnedArchive | null {
    const opened = openFileAtSync(dir, name);
    return opened ? new PinnedArchive(opened.fd, null, opened.stat) : null;
  }

  /** A new descriptor on the bundle for a child's stdin. The caller closes it. */
  openStdin(): number {
    return fs.openSync(`/proc/self/fd/${this.fd}`, fs.constants.O_RDONLY);
  }

  async run(args: string[], maxOutputBytes?: number): Promise<Buffer> {
    const stdin = this.openStdin();
    try {
      return await runTar(args, stdin, maxOutputBytes);
    } finally {
      fs.closeSync(stdin);
    }
  }

  runSync(args: string[], maxOutputBytes?: number): Buffer {
    const stdin = this.openStdin();
    try {
      return runTarSync(args, stdin, maxOutputBytes);
    } finally {
      fs.closeSync(stdin);
    }
  }

  async close(): Promise<void> {
    if (this.handle) await this.handle.close().catch(() => {});
    else this.closeSync();
  }

  closeSync(): void {
    if (this.handle) return;
    try {
      fs.closeSync(this.fd);
    } catch {
      /* best effort */
    }
  }
}

/** Member names of a bundle exactly as `tar -t` prints them, listed from the pinned descriptor. */
export async function listRawArchiveMemberNames(
  archive: PinnedArchive,
): Promise<string[]> {
  return (await archive.run(['-tzf', '-']))
    .toString('utf8')
    .split('\n')
    .filter(Boolean);
}

/** Member names of a board-owned bundle file (e.g. one just built in temp space). */
export async function listTarFileMemberNames(
  bundlePath: string,
): Promise<string[]> {
  return parseMemberNames(await runTar(['-tzf', bundlePath], 'ignore'));
}

/** A raw `tar -t` member name without its `./` prefix. */
export function stripMemberPrefix(name: string): string {
  return name.replace(/^\.\//, '');
}

function parseMemberNames(listing: Buffer): string[] {
  return listing
    .toString('utf8')
    .split('\n')
    .map(stripMemberPrefix)
    .filter(Boolean);
}

/**
 * Refuse a bundle holding anything but regular files, or whose declared member
 * sizes exceed the extraction caps, before it is extracted. `capsMember` limits
 * the per-member cap to the members the caller will extract (the total cap
 * still covers the whole bundle). Types and sizes
 * come from the same `--numeric-owner -tvzf` listing (numeric owner keeps the
 * owner field a single token, so a planted uname with spaces cannot shift the
 * parsed size), so a planted bomb is refused before a single byte is unpacked.
 */
export async function assertPinnedArchiveExtractable(
  archive: PinnedArchive,
  capsMember?: (name: string) => boolean,
): Promise<void> {
  const listing = (
    await archive.run(['--numeric-owner', '-tvzf', '-'])
  ).toString('utf8');
  assertRegularArchiveMembers(listing);
  assertArchiveMemberSizes(
    listing,
    await listRawArchiveMemberNames(archive),
    archiveMemberSizeCapBytes(),
    archiveTotalSizeCapBytes(),
    capsMember,
  );
}

/**
 * Stream the bundle into `destFile` (board temp space) without the members
 * `rawNames` (raw `tar -t` names): `gzip -dc` into an in-process tar filter
 * into `gzip -c`. The filter runs in-process because busybox tar (the Docker
 * images are Alpine) has no `--delete`; nothing is unpacked or held in memory,
 * so a large member that stays in the bundle is carried through unchanged,
 * byte for byte. Rejects when any stage fails; the caller checks the result.
 */
export async function copyPinnedArchiveWithout(
  archive: PinnedArchive,
  rawNames: readonly string[],
  destFile: string,
): Promise<void> {
  const stdin = archive.openStdin();
  const stages: ChildProcess[] = [];
  try {
    const gunzip = spawn('gzip', ['-dc'], { stdio: [stdin, 'pipe', 'pipe'] });
    const gzip = spawn('gzip', ['-c'], { stdio: ['pipe', 'pipe', 'pipe'] });
    stages.push(gunzip, gzip);
    const exits = stages.map(
      (child) =>
        new Promise<void>((resolve, reject) => {
          let stderr = '';
          child.stderr?.on('data', (chunk: Buffer) => {
            if (stderr.length < 2000) stderr += chunk.toString('utf8');
          });
          child.once('error', reject);
          child.once('close', (status, signal) =>
            status === 0
              ? resolve()
              : reject(tarFailure(status, signal, stderr)),
          );
        }),
    );
    const filtered = filterTarStream(
      gunzip.stdout!,
      gzip.stdin!,
      new Set(rawNames),
    ).then(() => {
      gzip.stdin!.end();
    });
    await Promise.all([
      ...exits,
      filtered,
      pipeline(gzip.stdout!, fs.createWriteStream(destFile, { mode: 0o600 })),
    ]);
  } catch (err) {
    for (const child of stages) child.kill('SIGKILL');
    throw err;
  } finally {
    fs.closeSync(stdin);
  }
}

/** Result of {@link readPinnedArchiveMemberHead}. */
export interface PinnedArchiveMemberHead {
  /** The member's first bytes, at most `maxBytes`. */
  readonly data: Buffer;
  /** Whether the member holds more than `maxBytes` (the read stopped at the cap). */
  readonly truncated: boolean;
}

/**
 * Stream at most `maxBytes` of one member's content out of the pinned bundle
 * (`gzip -dc` plus an in-process tar read), reading straight from the archive
 * stream: nothing is extracted to disk and, past the cap, the read is
 * abandoned, so a large member is never fully unpacked or buffered. The name
 * comes from the agent-writable bundle's own listing and is matched literally
 * (never as a glob), which busybox tar cannot do with `--no-wildcards
 * --anchored`. Resolves with `truncated` when the member exceeds the cap;
 * rejects when the stream fails (e.g. the member is missing).
 */
export async function readPinnedArchiveMemberHead(
  archive: PinnedArchive,
  rawName: string,
  maxBytes: number,
): Promise<PinnedArchiveMemberHead> {
  const stdin = archive.openStdin();
  const child = spawn('gzip', ['-dc'], { stdio: [stdin, 'pipe', 'pipe'] });
  const exited = new Promise<void>((resolve, reject) => {
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('close', (status, signal) =>
      status === 0 ? resolve() : reject(tarFailure(status, signal, stderr)),
    );
  });
  // The read may abandon the stream at the cap; never leave the exit unobserved.
  exited.catch(() => {});
  try {
    const head = await readTarMemberHeadFromStream(
      child.stdout!,
      rawName,
      maxBytes,
    );
    if (!head.truncated) await exited;
    return head;
  } finally {
    child.kill('SIGKILL');
    fs.closeSync(stdin);
  }
}

/** Unpack a (previously checked with {@link assertPinnedArchiveExtractable}) bundle into the board temp directory `destDir`. */
export async function extractPinnedArchive(
  archive: PinnedArchive,
  destDir: string,
): Promise<void> {
  await archive.run(['-xzf', '-', '-C', destDir]);
}
