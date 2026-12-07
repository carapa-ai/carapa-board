import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isPathInside } from '../../lib/path-containment.js';

const LIST_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Symlink/type safety for the agent-writable `transcripts/` tree and its
 * `archive/` bundles. Agents can plant symlinks (as the archive file itself or
 * as members of a tarball), so every archive is checked before it is
 * extracted or read and every extracted tree is checked before anything is
 * copied into it.
 */

/**
 * Require `p` to be a regular file (not a symlink) whose parent directory
 * resolves, symlinks included, to somewhere inside `root`. Throws otherwise.
 */
function assertRegularFileInside(root: string, p: string): void {
  const stat = fs.lstatSync(p);
  if (!stat.isFile()) {
    throw new Error(`not a regular file: ${p}`);
  }
  assertParentInside(root, p);
}

/** Require the parent directory of `p` to resolve inside `root`. */
function assertParentInside(root: string, p: string): void {
  const realRoot = fs.realpathSync(root);
  const realParent = fs.realpathSync(path.dirname(p));
  if (!isPathInside(realRoot, realParent)) {
    throw new Error(`path escapes ${root}: ${p}`);
  }
}

/** Non-throwing form of {@link assertRegularFileInside}. */
export function isRegularFileInside(root: string, p: string): boolean {
  try {
    assertRegularFileInside(root, p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reject a `tar -tv` listing that contains anything other than regular files
 * (symlinks, hardlinks, devices, FIFOs, directories). The single top-level
 * `./` directory entry written by `tar -c ... .` is tolerated.
 */
export function assertRegularArchiveMembers(verboseListing: string): void {
  for (const line of verboseListing.split('\n')) {
    if (!line.trim()) continue;
    const type = line[0];
    if (type === '-') continue;
    if (type === 'd' && /\s\.\/?$/.test(line)) continue;
    throw new Error(
      `archive contains a non-regular member: ${line.slice(0, 200)}`,
    );
  }
}

/**
 * End-anchored tail of a `tar -tv` member line with the member name already
 * stripped: `<size> <YYYY-MM-DD> <HH:MM[:SS]>`. tar always prints the size
 * immediately before the date-time, so the size is the last digit run of the
 * de-named line — independent of how wide the owner field is (a planted
 * uname/gname may contain spaces and digits, and busybox verbose listings
 * print it verbatim even with `--numeric-owner`).
 */
const VERBOSE_SIZE_TAIL =
  /(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s*$/;

/** A bundle member that will be extracted declares more than the per-member cap. */
export class ArchiveMemberTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveMemberTooLargeError';
  }
}

/** One member of a `tar -tv` listing, lined up with its raw `tar -t` name. */
export interface VerboseArchiveMember {
  /** Raw `tar -t` line: the member name as listed. */
  name: string;
  /** Declared size in bytes. */
  size: number;
  /** The full verbose listing line (for error messages). */
  line: string;
}

/**
 * Line up a `tar -tv` listing with the raw `tar -t` names of the same bundle
 * (same order) and parse each member's declared size. Each verbose line must
 * end with its member's name, so a planted name cannot shift the size parse.
 * Throws when a line does not line up or its size cannot be parsed (fail
 * closed).
 */
export function parseVerboseMembers(
  verboseListing: string,
  memberNames: readonly string[],
): VerboseArchiveMember[] {
  const lines = verboseListing.split('\n').filter((line) => line.trim());
  if (lines.length !== memberNames.length) {
    throw new Error('archive verbose listing does not match its member list');
  }
  return lines.map((line, i) => {
    const name = memberNames[i];
    if (!line.endsWith(name)) {
      throw new Error(
        `cannot parse archive member line: ${line.slice(0, 200)}`,
      );
    }
    const match = VERBOSE_SIZE_TAIL.exec(
      line.slice(0, line.length - name.length),
    );
    if (!match) {
      throw new Error(
        `cannot parse archive member size: ${line.slice(0, 200)}`,
      );
    }
    return { name, size: Number(match[1]), line };
  });
}

/**
 * Refuse a `tar -tv` listing whose declared member sizes exceed the caps: a
 * planted gzip bomb must not fill the board's temp volume when the bundle is
 * unpacked. `memberNames` are the raw lines of the same bundle's `tar -t`
 * listing, in the same order.
 *
 * The total cap always covers every member. The per-member cap covers every
 * member unless `capsMember` is given, which limits it to the members the
 * caller will actually extract (given by raw listing name).
 */
export function assertArchiveMemberSizes(
  verboseListing: string,
  memberNames: readonly string[],
  memberCapBytes: number,
  totalCapBytes: number,
  capsMember: (name: string) => boolean = () => true,
): void {
  let total = 0;
  for (const member of parseVerboseMembers(verboseListing, memberNames)) {
    if (member.size > memberCapBytes && capsMember(member.name)) {
      throw new ArchiveMemberTooLargeError(
        `archive member declares ${member.size} bytes, over the ${memberCapBytes} cap: ${member.line.slice(0, 200)}`,
      );
    }
    total += member.size;
    if (total > totalCapBytes) {
      throw new Error(
        `archive declares ${total} bytes in total, over the ${totalCapBytes} cap`,
      );
    }
  }
}

/** Refuse a tarball that holds anything but regular files (before extracting). */
export function assertRegularArchive(tarPath: string): void {
  assertRegularArchiveMembers(
    execFileSync('tar', ['--numeric-owner', '-tvzf', tarPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: LIST_MAX_BUFFER,
    }),
  );
}

/**
 * After `tar -x` into `dir`, refuse anything that is not a plain regular file
 * with a single link. Must run before any copy into `dir`.
 */
export function assertExtractedTreeRegular(dir: string): void {
  for (const entry of fs.readdirSync(dir)) {
    const stat = fs.lstatSync(path.join(dir, entry));
    if (!stat.isFile() || stat.nlink > 1) {
      throw new Error(
        `extracted archive member is not a regular file: ${entry}`,
      );
    }
  }
}
