import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getGroupDir } from '../../group-dir.js';
import {
  type PinnedDir,
  lstatAtSync,
  mkdirAtSync,
  openDirAtSync,
  openGroupDirSync,
  readdirAtSync,
  readFileAt,
  removeAtSync,
  renameAtSync,
  writeFileAt,
} from '../../lib/group-fs.js';
import {
  ArchiveMemberTooLargeError,
  assertArchiveMemberSizes,
  assertRegularArchiveMembers,
  parseVerboseMembers,
} from './archive-safety.js';
import {
  PinnedArchive,
  TAR_OUTPUT_CAP_BYTES,
  archiveMemberSizeCapBytes,
  archiveTotalSizeCapBytes,
  copyPinnedArchiveWithout,
  makeBoardTranscriptTempDir,
  readPinnedArchiveMemberHead,
  runTar,
  stripMemberPrefix,
} from './archive-tar.js';
import { deterministicNativeConversationId } from './native-session-import.js';
import {
  TRANSCRIPT_READ_LIMIT_BYTES,
  withTranscriptLocks,
} from './transcript-append-service.js';

/**
 * Per-run artifacts kept under a group's `session-transcripts/`: board-run
 * copies (`persistPerRunTranscript`) and imported native V1 pairs
 * (`installNativeV1Pair`). Names are always `<runId><suffix>`.
 */
export const SESSION_TRANSCRIPT_ARTIFACT_SUFFIXES = [
  '.jsonl',
  '.jsonl.transcript-index.json',
  '.prompt.txt',
  '.system.txt',
  '.agy-sdk.raw.jsonl',
  '.acp.raw.jsonl',
  '.codex.raw.jsonl',
  '.omp.raw.jsonl',
  '.opencode.raw.jsonl',
  '.pi.raw.jsonl',
  '.v1.jsonl',
  '.v1.meta.json',
] as const;

/** Staging area inside the pinned `session-transcripts/` for artifacts being deleted. */
const STAGING_DIR = '.staged-deletions';

/** Weekly bundles of archived run artifacts inside `session-transcripts/`. */
const ARCHIVE_DIR = 'archive';

/** Imported native runs are named `external-<source>-<sessionId>-<turnId>`. */
const EXTERNAL_RUN_PREFIX = 'external-';
const V1_EVENTS_SUFFIX = '.v1.jsonl';
const V1_MANIFEST_SUFFIX = '.v1.meta.json';
/** The manifest is a single small JSON object. */
const MANIFEST_READ_CAP_BYTES = 1024 * 1024;
/**
 * Head cap when reading an oversized pair member during discovery: the
 * `session` event leads a V1 events file, so a bounded head attributes the
 * pair without unpacking or buffering the member.
 */
const PAIR_HEAD_CAP_BYTES = 1024 * 1024;

/**
 * The manifest harness of an imported pair is the native source
 * (`<provider>-native`, or `codex-vscode` for the VS Code Codex extension),
 * while the importer derives the conversation id from the bare provider.
 */
function providerOfImportedHarness(harness: string): string {
  if (harness === 'codex-vscode') return 'codex';
  if (harness.endsWith('-native')) {
    return harness.slice(0, harness.length - '-native'.length);
  }
  return harness;
}

/**
 * Remove the staging directory and its parent when they are empty (rmdir
 * fails on a non-empty directory, so a concurrent delete's staging tree is
 * left alone). Best-effort: failures are ignored.
 */
function pruneEmptyStaging(transcripts: PinnedDir, stageRel: string): void {
  try {
    removeAtSync(transcripts, stageRel);
  } catch {
    /* not empty or already gone */
  }
  try {
    removeAtSync(transcripts, STAGING_DIR);
  } catch {
    /* not empty or already gone */
  }
}

/** `tar -t` listing parse: member names with any `./` prefix stripped. */
function parseMemberNames(listing: string | Buffer): string[] {
  return listing
    .toString('utf8')
    .split('\n')
    .map((line) => line.replace(/^\.\//, ''))
    .filter(Boolean);
}

/** List member names without extracting the agent-writable bundle. */
async function listRawMemberNames(archive: PinnedArchive): Promise<string[]> {
  return (await archive.run(['-tzf', '-'], TAR_OUTPUT_CAP_BYTES))
    .toString('utf8')
    .split('\n')
    .filter(Boolean);
}

/**
 * Refuse a bundle that holds non-regular members, or whose declared sizes
 * exceed the caps, before any member is unpacked. `capsMember` limits the
 * per-member cap to the members the caller will actually extract (given by
 * raw listing name); the regular-file checks and the total cap always cover
 * the whole bundle.
 */
async function assertExtractableVerbose(
  archive: PinnedArchive,
  rawNames: readonly string[],
  capsMember: (name: string) => boolean = () => true,
): Promise<void> {
  const verbose = (
    await archive.run(['--numeric-owner', '-tvzf', '-'], TAR_OUTPUT_CAP_BYTES)
  ).toString('utf8');
  assertRegularArchiveMembers(verbose);
  assertArchiveMemberSizes(
    verbose,
    rawNames,
    archiveMemberSizeCapBytes(),
    archiveTotalSizeCapBytes(),
    capsMember,
  );
}

/**
 * Whether an imported `external-*` V1 pair (manifest + events) was imported
 * into `conversationId`. The pair itself records its harness and session id,
 * and the importer derives the conversation id deterministically from exactly
 * those two values. A pair that cannot be read is not attributed (returns
 * false), never misattributed to the wrong conversation.
 */
function pairBelongsToConversation(
  manifest: Uint8Array | null,
  events: Uint8Array | null,
  conversationId: string,
): boolean {
  try {
    if (!manifest || !events) return false;
    const harness = (
      JSON.parse(Buffer.from(manifest).toString('utf8')) as {
        harness?: unknown;
      }
    ).harness;
    if (typeof harness !== 'string' || !harness) return false;
    for (const line of Buffer.from(events).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let event: { type?: unknown; id?: unknown };
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === 'session' && typeof event.id === 'string') {
        const provider = providerOfImportedHarness(harness) as Parameters<
          typeof deterministicNativeConversationId
        >[0];
        return (
          deterministicNativeConversationId(provider, event.id) ===
          conversationId
        );
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** Whether the live `external-*` pair `runId` was imported into `conversationId`. */
async function importedPairBelongsTo(
  dir: PinnedDir,
  runId: string,
  conversationId: string,
): Promise<boolean> {
  return pairBelongsToConversation(
    (
      await readFileAt(dir, `${runId}${V1_MANIFEST_SUFFIX}`, {
        maxBytes: MANIFEST_READ_CAP_BYTES,
      })
    )?.data ?? null,
    (
      await readFileAt(dir, `${runId}${V1_EVENTS_SUFFIX}`, {
        maxBytes: TRANSCRIPT_READ_LIMIT_BYTES,
      })
    )?.data ?? null,
    conversationId,
  );
}

/**
 * Imported run ids inside one weekly archive bundle. The bundle is checked
 * first (regular members, total declared size under the cap); pair members are
 * then read as bounded heads straight from the archive stream (`tar -xzOf`),
 * so nothing is extracted to disk and an unrelated large member is never
 * unpacked or buffered — the per-member cap is applied only to a pair that
 * turns out to belong to the conversation, and such a pair over the cap is
 * refused (fail closed, as the erase would). A pair that cannot be read is
 * skipped (never attributed to the wrong conversation).
 */
async function findImportedRunIdsInBundle(
  archive: PinnedArchive,
  conversationId: string,
): Promise<string[]> {
  // Cheap pre-filter: a bundle without imported pairs needs no check and is
  // never read.
  const rawNames = await listRawMemberNames(archive);
  const members = parseMemberNames(rawNames.join('\n'));
  const candidates = members
    .filter(
      (name) =>
        name.startsWith(EXTERNAL_RUN_PREFIX) && name.endsWith(V1_EVENTS_SUFFIX),
    )
    .map((name) => name.slice(0, -V1_EVENTS_SUFFIX.length));
  if (candidates.length === 0) return [];
  // Whole-bundle safety: regular members and the total size cap. The
  // per-member cap is deliberately not applied to the whole bundle here —
  // only to the pairs that belong to the conversation, below.
  const verbose = (
    await archive.run(['--numeric-owner', '-tvzf', '-'], TAR_OUTPUT_CAP_BYTES)
  ).toString('utf8');
  assertRegularArchiveMembers(verbose);
  assertArchiveMemberSizes(
    verbose,
    rawNames,
    archiveMemberSizeCapBytes(),
    archiveTotalSizeCapBytes(),
    () => false,
  );
  const sizes = new Map(
    parseVerboseMembers(verbose, rawNames).map((member) => [
      member.name,
      member.size,
    ]),
  );
  const memberCap = archiveMemberSizeCapBytes();
  const runIds: string[] = [];
  for (const runId of candidates) {
    const eventsRaw = rawNames.find(
      (raw) => stripMemberPrefix(raw) === `${runId}${V1_EVENTS_SUFFIX}`,
    );
    if (!eventsRaw) continue;
    const manifestRaw = rawNames.find(
      (raw) => stripMemberPrefix(raw) === `${runId}${V1_MANIFEST_SUFFIX}`,
    );
    const manifest = manifestRaw
      ? await readPinnedArchiveMemberHead(
          archive,
          manifestRaw,
          MANIFEST_READ_CAP_BYTES,
        )
      : null;
    const size = sizes.get(eventsRaw) ?? 0;
    // A pair within the cap is read whole (as before); an oversized pair only
    // as a bounded head, enough for its leading session line.
    const events = await readPinnedArchiveMemberHead(
      archive,
      eventsRaw,
      size > 0 && size <= memberCap ? size : PAIR_HEAD_CAP_BYTES,
    );
    if (
      !pairBelongsToConversation(
        manifest && !manifest.truncated ? manifest.data : null,
        events.data,
        conversationId,
      )
    ) {
      continue;
    }
    if (size > memberCap) {
      // The conversation's own artifact is over the per-member cap: refuse,
      // exactly as the bundle scrub would when erasing it.
      throw new ArchiveMemberTooLargeError(
        `archive member declares ${size} bytes, over the ${memberCap} cap: ${eventsRaw}`,
      );
    }
    runIds.push(runId);
  }
  return runIds;
}

/**
 * Imported run ids inside the weekly `session-transcripts/archive/*.tar.gz`
 * bundles. The maintenance command moves aged artifacts there, so a
 * telemetry-free imported pair may survive only as an archive member.
 */
async function findImportedSessionRunIdsInArchives(
  transcripts: PinnedDir,
  conversationId: string,
): Promise<string[]> {
  const archiveDir = openDirAtSync(transcripts, ARCHIVE_DIR);
  if (!archiveDir) return [];
  try {
    const runIds: string[] = [];
    for (const name of readdirAtSync(archiveDir) ?? []) {
      if (!name.endsWith('.tar.gz')) continue;
      const archive = PinnedArchive.openSync(archiveDir, name);
      if (!archive) continue;
      try {
        runIds.push(
          ...(await findImportedRunIdsInBundle(archive, conversationId)),
        );
      } finally {
        archive.closeSync();
      }
    }
    return runIds;
  } finally {
    archiveDir.closeSync();
  }
}

/**
 * Run ids of the imported native V1 pairs that belong to `conversationId`,
 * both live in `session-transcripts/` and archived in its weekly bundles.
 * Runs with usage/metrics/model telemetry get an `external_run_costs` row,
 * but a telemetry-free imported run does not, so its pair is discovered here
 * instead. This scans all weekly bundles without a date bound; a pair that
 * cannot be read is skipped (never attributed to the wrong conversation).
 */
export async function findImportedSessionRunIds(
  groupFolder: string,
  conversationId: string,
): Promise<string[]> {
  const dir = openGroupDirSync(groupFolder, 'session-transcripts');
  if (!dir) return [];
  try {
    const runIds: string[] = [];
    for (const name of readdirAtSync(dir) ?? []) {
      if (!name.startsWith(EXTERNAL_RUN_PREFIX)) continue;
      if (!name.endsWith(V1_EVENTS_SUFFIX)) continue;
      const runId = name.slice(0, -V1_EVENTS_SUFFIX.length);
      if (await importedPairBelongsTo(dir, runId, conversationId)) {
        runIds.push(runId);
      }
    }
    for (const runId of await findImportedSessionRunIdsInArchives(
      dir,
      conversationId,
    )) {
      if (!runIds.includes(runId)) runIds.push(runId);
    }
    return runIds;
  } finally {
    dir.closeSync();
  }
}

/**
 * Rewrite one weekly bundle in `session-transcripts/archive/` without the
 * given runs' members, preserving every other member. Removes the bundle when
 * nothing else remains. Throws (fails closed) when the bundle is not a plain
 * regular file in the pinned archive directory or cannot be listed; matching
 * bundles also fail on unsafe members, on an erased member over the per-member
 * cap, if the rewrite fails, or if the rewritten bundle does not hold exactly
 * the surviving members. A failed scrub leaves the original bundle in place,
 * because the rebuilt bundle replaces it atomically only on success.
 *
 * tar reads the bundle from a pinned descriptor. The members that stay are
 * never unpacked or buffered: the bundle is streamed through
 * `gzip -dc | in-process tar filter | gzip -c` into board temp space, so the
 * per-member cap applies to the erased members only and an unrelated large
 * member is carried over byte for byte. The caller holds the bundle's
 * transcript lock across the entire rewrite.
 */
async function scrubArchiveBundle(
  archiveDir: PinnedDir,
  bundleName: string,
  runIds: readonly string[],
): Promise<void> {
  const archive = PinnedArchive.openSync(archiveDir, bundleName);
  if (!archive) return;
  try {
    const rawNames = await listRawMemberNames(archive);
    const members = parseMemberNames(rawNames.join('\n'));
    const targets = new Set<string>();
    for (const runId of runIds) {
      for (const suffix of SESSION_TRANSCRIPT_ARTIFACT_SUFFIXES) {
        const name = `${runId}${suffix}`;
        if (members.includes(name)) targets.add(name);
      }
    }
    if (targets.size === 0) return;
    const isTarget = (rawName: string) =>
      targets.has(stripMemberPrefix(rawName));
    await assertExtractableVerbose(archive, rawNames, isTarget);
    const expected = rawNames
      .filter((rawName) => !isTarget(rawName))
      .map(stripMemberPrefix)
      .filter(Boolean)
      .sort();
    if (expected.length === 0) {
      removeAtSync(archiveDir, bundleName);
      return;
    }
    const work = await makeBoardTranscriptTempDir('erase-');
    try {
      // Raw target names (deduplicated): the filter drops every member of a
      // listed name, and the rebuilt bundle is verified against the survivors.
      const rebuilt = path.join(work, 'bundle.tar.gz');
      await copyPinnedArchiveWithout(
        archive,
        [...new Set(rawNames.filter(isTarget))],
        rebuilt,
      );
      const written = parseMemberNames(
        await runTar(['-tzf', rebuilt], 'ignore', TAR_OUTPUT_CAP_BYTES),
      ).sort();
      if (
        written.length !== expected.length ||
        written.some((name, i) => name !== expected[i])
      ) {
        throw new Error(
          `repacked bundle does not match its members: ${bundleName}`,
        );
      }
      // Never truncate the bundle in place: it may be the only copy of other
      // runs' artifacts. The atomic write replaces it only now.
      await writeFileAt(archiveDir, bundleName, fs.createReadStream(rebuilt));
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true });
    }
  } finally {
    archive.closeSync();
  }
}

/**
 * Scrub the given runs' members from every weekly bundle in
 * `session-transcripts/archive/`. Throws on the first bundle that cannot be
 * safely scrubbed, so the caller never reports success while an archived copy
 * survives. Empty targets skip archives; a lower bound skips earlier dated
 * weeks, while other bundle names remain eligible. Each bundle is locked
 * separately, from before opening it until its replacement is complete.
 */
async function scrubArchiveBundles(
  transcripts: PinnedDir,
  transcriptDir: string,
  runIds: readonly string[],
  minWeek?: string | null,
): Promise<void> {
  if (runIds.length === 0) return;
  const archiveDir = openDirAtSync(transcripts, ARCHIVE_DIR);
  if (!archiveDir) return;
  try {
    const bundles = (readdirAtSync(archiveDir) ?? [])
      .filter((name) => name.endsWith('.tar.gz'))
      .sort();
    for (const bundleName of bundles) {
      const match = /^week-of-(\d{4}-\d{2}-\d{2})\.tar\.gz$/.exec(bundleName);
      if (minWeek && match && match[1] < minWeek) continue;
      await withTranscriptLocks(
        [path.join(transcriptDir, ARCHIVE_DIR, bundleName)],
        () => scrubArchiveBundle(archiveDir, bundleName, runIds),
      );
    }
  } finally {
    archiveDir.closeSync();
  }
}

export interface StagedSessionTranscriptArtifacts {
  /** Names moved into the staging directory, in move order. */
  readonly stagedNames: string[];
  /** Remove the staging tree for good. Throws when it cannot be removed. */
  commit(): void;
  /** Rename the staged artifacts back. Returns the first restore error, if any. */
  restore(): Error | null;
  close(): void;
}

function restoreStaged(
  transcripts: PinnedDir,
  stage: PinnedDir | null,
  stagedNames: readonly string[],
): Error | null {
  let firstError: Error | null = null;
  if (!stage) return firstError;
  for (const name of [...stagedNames].reverse()) {
    try {
      if (lstatAtSync(stage, name)) {
        renameAtSync(stage, name, transcripts, name);
      }
    } catch (err) {
      firstError ??= err instanceof Error ? err : new Error(String(err));
    }
  }
  return firstError;
}

/**
 * Move the given runs' live `session-transcripts/` artifacts into a uniquely
 * named staging directory inside the pinned `session-transcripts/` directory,
 * and scrub the runs' members from the weekly bundles in
 * `session-transcripts/archive/`, so the caller can either commit the
 * deletion or rename the live artifacts back. Returns null when the group has
 * no `session-transcripts/` directory (nothing to stage). Throws — after
 * restoring whatever was already staged — when an artifact is not a plain
 * file, cannot be moved, or an archive bundle cannot be safely scrubbed.
 *
 * `session-transcripts/` is agent-writable: every entry is named through the
 * pinned directory, so a swapped directory or planted link cannot redirect a
 * rename outside the group.
 */
export async function stageSessionTranscriptArtifacts(
  groupFolder: string,
  runIds: readonly string[],
  minWeek?: string | null,
): Promise<StagedSessionTranscriptArtifacts | null> {
  const transcripts = openGroupDirSync(groupFolder, 'session-transcripts');
  if (!transcripts) return null;
  const transcriptDir = path.join(
    getGroupDir(groupFolder),
    'session-transcripts',
  );
  const stageRel = path.posix.join(STAGING_DIR, randomUUID());
  let stage: PinnedDir | null = null;
  const stagedNames: string[] = [];
  try {
    for (const runId of runIds) {
      for (const suffix of SESSION_TRANSCRIPT_ARTIFACT_SUFFIXES) {
        const name = `${runId}${suffix}`;
        const stat = lstatAtSync(transcripts, name);
        if (!stat) continue;
        if (!stat.isFile()) {
          throw new Error(
            `Session transcript artifact is not a file: ${path.join(transcriptDir, name)}`,
          );
        }
        stage ??= mkdirAtSync(transcripts, stageRel);
        renameAtSync(transcripts, name, stage, name);
        stagedNames.push(name);
      }
    }
    // Archived copies of these runs' artifacts hold the same content, so the
    // weekly bundles are scrubbed in the same operation. A scrub failure
    // throws and is handled like a staging failure below (staged files are
    // restored), so the caller never reports success while a copy survives.
    await scrubArchiveBundles(transcripts, transcriptDir, runIds, minWeek);
  } catch (err) {
    const restoreError = restoreStaged(transcripts, stage, stagedNames);
    if (stage) pruneEmptyStaging(transcripts, stageRel);
    stage?.closeSync();
    transcripts.closeSync();
    throw restoreError ?? err;
  }
  return {
    stagedNames,
    commit() {
      if (stagedNames.length > 0) {
        removeAtSync(transcripts, stageRel, { recursive: true });
      }
      pruneEmptyStaging(transcripts, stageRel);
    },
    restore() {
      const restoreError = restoreStaged(transcripts, stage, stagedNames);
      if (stage) pruneEmptyStaging(transcripts, stageRel);
      return restoreError;
    },
    close() {
      stage?.closeSync();
      transcripts.closeSync();
    },
  };
}

/**
 * Permanently erase the `session-transcripts/` artifacts of the given runs
 * (imported V1 pairs and board-run copies): the live files plus their members
 * in the weekly `session-transcripts/archive/*.tar.gz` bundles. Other runs'
 * artifacts are untouched. Throws — after restoring whatever was staged —
 * when an artifact or archive member cannot be erased, so a caller never
 * reports success while the content survives.
 */
export async function eraseSessionTranscriptArtifacts(
  groupFolder: string,
  runIds: readonly string[],
  minWeek?: string | null,
): Promise<void> {
  const staged = await stageSessionTranscriptArtifacts(
    groupFolder,
    runIds,
    minWeek,
  );
  if (!staged) return;
  try {
    staged.commit();
  } catch (err) {
    const restoreError = staged.restore();
    staged.close();
    throw restoreError ?? err;
  }
  staged.close();
}
