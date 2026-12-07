import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publishAndroidApp, readPublishedAndroidApp } from './android-app.js';

describe('self-hosted Android app publishing', () => {
  let root: string;
  let dir: string;
  let apk: string;

  const publish = (
    overrides: Partial<Parameters<typeof publishAndroidApp>[0]> = {},
  ) =>
    publishAndroidApp({
      apkPath: apk,
      versionCode: 19,
      versionName: '1.19',
      commit: 'abcdef012345',
      dir,
      ...overrides,
    });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'android-app-test-'));
    dir = path.join(root, 'published');
    apk = path.join(root, 'app-release.apk');
    fs.writeFileSync(apk, 'apk-bytes');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a published APK reads back as valid and replaces the previous one', () => {
    const release = publish();
    expect(release.file).toBe(
      `carapa-board-19-${release.sha256.slice(0, 12)}.apk`,
    );
    expect(readPublishedAndroidApp(dir)).toEqual(release);
    expect(release.size).toBe(9);

    fs.writeFileSync(apk, 'newer-apk-bytes');
    const next = publish({ versionCode: 20 });
    expect(readPublishedAndroidApp(dir)).toEqual(next);
    expect(fs.readdirSync(dir).sort()).toEqual(
      [next.file, 'latest.json'].sort(),
    );
  });

  test('the reader returns null for anything but a valid published release', () => {
    expect(readPublishedAndroidApp(dir)).toBeNull();
    const release = publish();
    const manifest = path.join(dir, 'latest.json');
    const original = fs.readFileSync(manifest, 'utf8');

    fs.writeFileSync(manifest, '{not json');
    expect(readPublishedAndroidApp(dir)).toBeNull();

    fs.writeFileSync(
      manifest,
      JSON.stringify({
        ...release,
        file: '../carapa-board-19-abcdef012345.apk',
      }),
    );
    expect(readPublishedAndroidApp(dir)).toBeNull();

    fs.writeFileSync(
      manifest,
      JSON.stringify({ ...release, size: release.size + 1 }),
    );
    expect(readPublishedAndroidApp(dir)).toBeNull();

    fs.writeFileSync(manifest, original);
    expect(readPublishedAndroidApp(dir)).toEqual(release);

    const file = path.join(dir, release.file);
    const target = path.join(root, 'target.apk');
    fs.renameSync(file, target);
    expect(readPublishedAndroidApp(dir)).toBeNull();

    fs.symlinkSync(target, file);
    expect(readPublishedAndroidApp(dir)).toBeNull();
  });

  test('publishing refuses invalid input and creates nothing', () => {
    const empty = path.join(root, 'empty.apk');
    fs.writeFileSync(empty, '');
    for (const overrides of [
      { apkPath: path.join(root, 'missing.apk') },
      { apkPath: empty },
      { versionCode: 0 },
      { versionCode: 2147483648 },
      { versionCode: 1.5 },
      { versionName: 'has space' },
      { versionName: '' },
      { commit: 'ABCDEF0' },
      { commit: 'abc12' },
    ]) {
      expect(() => publish(overrides)).toThrow();
    }
    expect(fs.existsSync(dir)).toBe(false);
  });
});
