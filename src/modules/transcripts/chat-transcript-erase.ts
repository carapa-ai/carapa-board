import fs from 'node:fs';
import path from 'node:path';

import { chatArchiveMemberNames, getGroupDir } from '../../group-dir.js';
import {
  type PinnedDir,
  openDirAt,
  openGroupDir,
  readdirAt,
  removeAt,
  writeFileAt,
} from '../../lib/group-fs.js';
import {
  PinnedArchive,
  assertPinnedArchiveExtractable,
  copyPinnedArchiveWithout,
  listRawArchiveMemberNames,
  listTarFileMemberNames,
  makeBoardTranscriptTempDir,
  stripMemberPrefix,
} from './archive-tar.js';
import {
  deleteTranscriptUnderLockAsync,
  withTranscriptLocks,
} from './transcript-append-service.js';

/**
 * Rewrite one daily bundle without the given member names. Removes the bundle
 * when nothing else remains. Throws (fails closed) when the bundle is not a
 * plain regular file in the pinned archive directory, cannot be listed, or,
 * when it contains a target, holds non-regular members, declares a target over
 * the member cap, cannot be rewritten, or the rewritten bundle does not hold
 * exactly the surviving members. The caller holds the bundle's lock.
 *
 * tar reads the bundle from a pinned descriptor. The members that stay are
 * never unpacked or buffered: the bundle is streamed through
 * `gzip -dc | in-process tar filter | gzip -c` into board temp space, so the
 * per-member cap applies to the targets only and an unrelated large member is
 * carried over byte for byte. The rebuilt bundle replaces the original
 * atomically, so a failed erase leaves the original in place.
 */
async function scrubBundle(
  aDir: PinnedDir,
  bundleName: string,
  memberNames: ReadonlySet<string>,
): Promise<void> {
  // Pin the agent-writable bundle; check safety only after a hit.
  const archive = await PinnedArchive.open(aDir, bundleName);
  if (!archive) return;
  try {
    const isTarget = (name: string) => memberNames.has(stripMemberPrefix(name));
    const rawNames = await listRawArchiveMemberNames(archive);
    const targets = rawNames.filter(isTarget);
    if (targets.length === 0) return;
    await assertPinnedArchiveExtractable(archive, isTarget);

    const expected = rawNames
      .filter((name) => !isTarget(name))
      .map(stripMemberPrefix)
      .filter(Boolean)
      .sort();
    if (expected.length === 0) {
      await removeAt(aDir, bundleName);
      return;
    }
    const work = await makeBoardTranscriptTempDir('erase-');
    try {
      // Raw target names (deduplicated): the filter drops every member of a
      // listed name, and the rebuilt bundle is verified against the survivors.
      const rebuilt = path.join(work, 'bundle.tar.gz');
      await copyPinnedArchiveWithout(archive, [...new Set(targets)], rebuilt);
      const written = (await listTarFileMemberNames(rebuilt)).sort();
      if (
        written.length !== expected.length ||
        written.some((name, i) => name !== expected[i])
      ) {
        throw new Error(
          `repacked bundle does not match its members: ${bundleName}`,
        );
      }
      // Never truncate the bundle in place: it may be the only copy of other
      // conversations' transcripts. The atomic write replaces it only now.
      await writeFileAt(aDir, bundleName, fs.createReadStream(rebuilt));
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true });
    }
  } finally {
    await archive.close();
  }
}

async function listBundles(aDir: PinnedDir | null): Promise<string[]> {
  if (!aDir) return [];
  return ((await readdirAt(aDir)) ?? [])
    .filter((file) => file.endsWith('.tar.gz'))
    .sort();
}

/**
 * Permanently erase the named transcript files: the live JSONL file(s) in
 * `transcripts/` plus every copy archived into `transcripts/archive/*.tar.gz`.
 * Other transcripts' files and archive members are left untouched. With a
 * lower bound, earlier date-named bundles are skipped; other bundles are listed
 * first and checked for extraction safety only if they contain a target.
 *
 * Throws if any live file or relevant bundle cannot be safely erased, so a caller never
 * reports success while content survives.
 */
export async function eraseTranscriptFiles(
  group_folder: string,
  names: readonly string[],
  minArchiveName?: string | null,
): Promise<void> {
  // `transcripts/` is agent-writable: pin it without following links.
  const tDir = await openGroupDir(group_folder, 'transcripts');
  if (!tDir) return;
  try {
    const tDirPath = path.join(getGroupDir(group_folder), 'transcripts');
    const memberNames = new Set(names);
    const livePaths = names.map((name) => path.join(tDirPath, name));
    const aDirPath = path.join(tDirPath, 'archive');
    let aDir: PinnedDir | null = null;
    try {
      // Hold the live-file locks AND every bundle lock for the whole erase,
      // taken in one sorted acquisition (the same order `archiveOldTranscripts`
      // uses for its sources + bundle, so the two cannot deadlock). The live
      // lock is what `restoreFromArchiveIfMissing*` takes before copying an
      // archived member back to its live path: releasing it before the bundles
      // are scrubbed would let a concurrent read resurrect the content. The
      // bundle locks stop a concurrent sweep from renaming a stale copy over a
      // scrubbed bundle. A bundle that appears between listing and locking is
      // picked up by retrying with it included; none can gain this
      // conversation's members while the live locks are held, because the
      // sweep needs those locks to archive them.
      for (;;) {
        aDir ??= await openDirAt(tDir, 'archive');
        const bundles = await listBundles(aDir);
        const done = await withTranscriptLocks(
          [...livePaths, ...bundles.map((name) => path.join(aDirPath, name))],
          async () => {
            aDir ??= await openDirAt(tDir, 'archive');
            const current = await listBundles(aDir);
            if (current.some((bundle) => !bundles.includes(bundle))) {
              return false;
            }
            // Live files. rm unlinks a planted symlink itself, never
            // following it.
            for (const livePath of livePaths) {
              await deleteTranscriptUnderLockAsync(livePath);
            }
            for (const bundle of bundles) {
              if (
                minArchiveName &&
                /^\d{4}-\d{2}-\d{2}\.tar\.gz$/.test(bundle) &&
                bundle < minArchiveName
              )
                continue;
              await scrubBundle(aDir!, bundle, memberNames);
            }
            return true;
          },
        );
        if (done) return;
      }
    } finally {
      await aDir?.close();
    }
  } finally {
    await tDir.close();
  }
}

/**
 * Permanently erase a chat conversation's transcript: the live JSONL file(s)
 * and index sidecar, plus every copy archived into
 * `transcripts/archive/*.tar.gz`. Other conversations' files and archive
 * members are left untouched.
 */
export async function eraseChatTranscript(
  group_folder: string,
  conversation_id: string,
  minArchiveName?: string | null,
): Promise<void> {
  await eraseTranscriptFiles(
    group_folder,
    chatArchiveMemberNames(conversation_id),
    minArchiveName,
  );
}
