#!/usr/bin/env bun
/** Publish a release APK for the board to serve. See docs/android-app-install.md. */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { publishAndroidApp } from '../src/lib/android-app.js';

const USAGE =
  'Usage: bun scripts/publish-android-apk.ts --apk <file> --version-code <n> --version-name <s> --commit <sha> --dir <dir>';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    apk: { type: 'string' },
    'version-code': { type: 'string' },
    'version-name': { type: 'string' },
    commit: { type: 'string' },
    dir: { type: 'string' },
  },
  strict: true,
});
const versionCode = values['version-code'];
if (
  !values.apk ||
  versionCode === undefined ||
  !values['version-name'] ||
  !values.commit ||
  !values.dir
) {
  fail(USAGE);
}
if (!/^[0-9]{1,10}$/.test(versionCode)) {
  fail('versionCode must be an integer from 1 to 2147483647');
}

try {
  const release = publishAndroidApp({
    apkPath: path.resolve(values.apk),
    versionCode: Number(versionCode),
    versionName: values['version-name'],
    commit: values.commit,
    dir: path.resolve(values.dir),
  });
  console.log(
    `Published ${release.file} (${release.size} bytes) to ${values.dir}`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
