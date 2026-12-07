import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORE_DIR } from '../config.js';

/** A self-hosted release APK that the board serves to its users. */
export interface AndroidAppRelease {
  file: string;
  versionCode: number;
  versionName: string;
  sha256: string;
  size: number;
  commit: string;
}

export const ANDROID_APP_DIR = path.join(STORE_DIR, 'android-app');

const MANIFEST_NAME = 'latest.json';
const APK_FILE_PATTERN = /^carapa-board-[0-9]{1,10}-[a-f0-9]{12}\.apk$/;
const VERSION_NAME_PATTERN = /^[0-9A-Za-z._-]{1,40}$/;
const COMMIT_PATTERN = /^[a-f0-9]{7,40}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_VERSION_CODE = 2147483647;

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * The published release, or null when `<dir>/latest.json` is missing, is not
 * valid, or does not describe a regular (non-symlink) APK of the stated size.
 * Read on every call; nothing is cached or hashed.
 */
export function readPublishedAndroidApp(
  dir: string = ANDROID_APP_DIR,
): AndroidAppRelease | null {
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(path.join(dir, MANIFEST_NAME), 'utf8'),
    );
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    const item = value as Record<string, unknown>;
    if (
      typeof item.file !== 'string' ||
      !APK_FILE_PATTERN.test(item.file) ||
      !isPositiveSafeInteger(item.versionCode) ||
      !isPositiveSafeInteger(item.size) ||
      typeof item.sha256 !== 'string' ||
      !SHA256_PATTERN.test(item.sha256) ||
      typeof item.versionName !== 'string' ||
      !VERSION_NAME_PATTERN.test(item.versionName) ||
      typeof item.commit !== 'string' ||
      !COMMIT_PATTERN.test(item.commit)
    ) {
      return null;
    }
    const stat = fs.lstatSync(path.join(dir, item.file));
    if (!stat.isFile() || stat.size !== item.size) return null;
    return {
      file: item.file,
      versionCode: item.versionCode,
      versionName: item.versionName,
      sha256: item.sha256,
      size: item.size,
      commit: item.commit,
    };
  } catch {
    return null;
  }
}

export interface PublishAndroidAppInput {
  apkPath: string;
  versionCode: number;
  versionName: string;
  commit: string;
  dir: string;
}

/**
 * Copy an APK into `dir` and make it the published release. The rename of
 * `latest.json` is the single commit point; nothing is created when an input
 * is invalid. A crash before the rename leaves an unreferenced APK that the
 * next publish removes.
 */
export function publishAndroidApp(
  input: PublishAndroidAppInput,
): AndroidAppRelease {
  const { apkPath, versionCode, versionName, commit, dir } = input;
  if (
    !Number.isInteger(versionCode) ||
    versionCode < 1 ||
    versionCode > MAX_VERSION_CODE
  ) {
    throw new Error(
      `versionCode must be an integer from 1 to ${MAX_VERSION_CODE}`,
    );
  }
  if (!VERSION_NAME_PATTERN.test(versionName)) {
    throw new Error('versionName must match ^[0-9A-Za-z._-]{1,40}$');
  }
  if (!COMMIT_PATTERN.test(commit)) {
    throw new Error('commit must match ^[a-f0-9]{7,40}$');
  }
  let apk: Buffer;
  try {
    if (!fs.statSync(apkPath).isFile()) throw new Error('not a file');
    apk = fs.readFileSync(apkPath);
  } catch {
    throw new Error(`APK is missing or not a readable file: ${apkPath}`);
  }
  if (apk.length === 0) throw new Error(`APK is empty: ${apkPath}`);

  const sha256 = createHash('sha256').update(apk).digest('hex');
  const release: AndroidAppRelease = {
    file: `carapa-board-${versionCode}-${sha256.slice(0, 12)}.apk`,
    versionCode,
    versionName,
    sha256,
    size: apk.length,
    commit,
  };

  fs.mkdirSync(dir, { recursive: true });
  const manifestPath = path.join(dir, MANIFEST_NAME);
  const temporaryApk = path.join(dir, `${release.file}.${process.pid}.tmp`);
  const temporaryManifest = `${manifestPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryApk, apk, { mode: 0o644 });
    fs.renameSync(temporaryApk, path.join(dir, release.file));
    fs.writeFileSync(
      temporaryManifest,
      `${JSON.stringify(release, null, 2)}\n`,
      {
        mode: 0o644,
      },
    );
    fs.renameSync(temporaryManifest, manifestPath);
  } catch (error) {
    fs.rmSync(temporaryApk, { force: true });
    fs.rmSync(temporaryManifest, { force: true });
    throw error;
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name !== release.file &&
      !entry.isDirectory() &&
      /^carapa-board-.*\.apk$/.test(entry.name)
    ) {
      fs.rmSync(path.join(dir, entry.name), { force: true });
    }
  }
  return release;
}
