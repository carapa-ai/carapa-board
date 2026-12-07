import fs from 'node:fs/promises';
import path from 'node:path';

import { DATA_DIR } from '../config.js';
import {
  ContainedFileError,
  readContainedFile,
} from './read-contained-file.js';
import {
  LOCALE_CODE_PATTERN,
  LOCALE_FILE_MAX_BYTES,
  LOCALE_MANIFEST as MANIFEST,
  LOCALE_NAMESPACE_PATTERN,
  describeLocaleContentError,
  describeManifestError,
} from './locale-pack-rules.js';
import { isRecord } from './type-guards.js';

/**
 * UI language packs: untrusted folders an operator drops into
 * `<DATA_DIR>/locales/<code>/` (a `manifest.json` plus `<namespace>.json`
 * files). Everything is read from disk on each call, so a pack needs no
 * restart. Paths are built only from validated segments.
 */

export interface LocalePackInfo {
  code: string;
  name: string;
  version: string;
  author: string;
  namespaces: string[];
}

export type LocaleFileResult =
  | { status: 'ok'; value: Record<string, unknown> }
  | { status: 'missing' }
  | { status: 'invalid'; reason: string };

export const getLocalesRoot = (): string => path.join(DATA_DIR, 'locales');

/**
 * Read `<root>/<code>/<file>.json`. Symlinked folders or files, non-regular
 * files, unreadable and oversized files count as missing; malformed JSON or
 * non-string values are reported as invalid with a short reason.
 */
export async function readLocaleFile(
  code: string,
  file: string,
  root = getLocalesRoot(),
): Promise<LocaleFileResult> {
  if (!LOCALE_CODE_PATTERN.test(code) || !LOCALE_NAMESPACE_PATTERN.test(file)) {
    return { status: 'missing' };
  }
  const folder = path.join(root, code);
  const target = path.join(folder, `${file}.json`);
  let text: string;
  try {
    const [folderStat, fileStat] = await Promise.all([
      fs.lstat(folder),
      fs.lstat(target),
    ]);
    if (!folderStat.isDirectory() || !fileStat.isFile()) {
      return { status: 'missing' };
    }
    text = (
      await readContainedFile(root, target, LOCALE_FILE_MAX_BYTES)
    ).toString('utf8');
  } catch (err) {
    if (err instanceof ContainedFileError || (err as { code?: string }).code) {
      return { status: 'missing' };
    }
    throw err;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { status: 'invalid', reason: 'not valid JSON' };
  }
  const reason = file === MANIFEST ? null : describeLocaleContentError(value);
  if (reason) return { status: 'invalid', reason };
  return isRecord(value)
    ? { status: 'ok', value }
    : { status: 'invalid', reason: 'expected a JSON object' };
}

async function listNamespaces(code: string, root: string): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, code), {
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name.slice(0, -'.json'.length))
    .filter((name) => name !== MANIFEST && LOCALE_NAMESPACE_PATTERN.test(name))
    .sort();
}

/** Installed packs with a valid manifest. A missing locales folder is empty. */
export async function listLocalePacks(
  root = getLocalesRoot(),
): Promise<LocalePackInfo[]> {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const packs: LocalePackInfo[] = [];
  for (const entry of entries) {
    const code = entry.name;
    if (!entry.isDirectory() || !LOCALE_CODE_PATTERN.test(code)) continue;
    const manifest = await readLocaleFile(code, MANIFEST, root);
    if (
      manifest.status !== 'ok' ||
      describeManifestError(manifest.value, code)
    ) {
      continue;
    }
    const { name, version, author } = manifest.value as Record<string, string>;
    packs.push({
      code,
      name: name.trim(),
      version: version ?? '',
      author: author ?? '',
      namespaces: await listNamespaces(code, root).catch(() => []),
    });
  }
  return packs.sort((a, b) => a.code.localeCompare(b.code));
}
