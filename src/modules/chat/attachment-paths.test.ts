import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { readAttachmentFile } from '../../lib/attachment-file.js';
import { GroupFsError } from '../../lib/group-fs.js';
import { ipcRoot } from '../../lib/ipc-fs.js';
import { effectiveProjectUploadDir } from '../../sandbox/effective-settings.js';
import type { RegisteredGroup } from '../../types.js';
import {
  openUploadFile,
  readUploadFile,
  resolveProjectAttachmentPath,
} from './attachment-paths.js';

const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const stackDir = path.join(ipcRoot(), `attach-paths-${suffix}`);
const outside = path.join(DATA_DIR, `attach-paths-outside-${suffix}`);
const uploads = path.join(stackDir, 'uploads');
const NAME = '1-abcdef01-a.txt';

async function codeOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    return err instanceof GroupFsError ? err.code : 'other';
  }
}

beforeAll(() => {
  fs.mkdirSync(uploads, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(uploads, NAME), 'inside');
  fs.writeFileSync(path.join(outside, NAME), 'outside');
});

afterAll(() => {
  fs.rmSync(stackDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('readUploadFile / openUploadFile', () => {
  test('return the bytes of a regular file', async () => {
    expect((await readUploadFile(uploads, NAME, 1024))?.toString()).toBe(
      'inside',
    );
    const opened = await openUploadFile(uploads, NAME);
    expect(opened?.stat.size).toBe(6);
    await opened?.handle.close();
  });

  test('return null for a missing directory or file', async () => {
    expect(await readUploadFile(path.join(stackDir, 'none'), NAME, 1024)).toBe(
      null,
    );
    expect(await openUploadFile(path.join(stackDir, 'none'), NAME)).toBe(null);
    expect(await readUploadFile(uploads, 'missing.txt', 1024)).toBe(null);
    expect(await openUploadFile(uploads, 'missing.txt')).toBe(null);
  });

  test('refuse a linked upload directory and a linked nested folder', async () => {
    const linked = path.join(stackDir, 'linked');
    fs.mkdirSync(linked);
    fs.symlinkSync(outside, path.join(linked, 'uploads'));
    expect(
      await codeOf(() =>
        readUploadFile(path.join(linked, 'uploads'), NAME, 1024),
      ),
    ).toBe('symlink');
    expect(
      await codeOf(() => openUploadFile(path.join(linked, 'uploads'), NAME)),
    ).toBe('symlink');

    const shared = path.join(stackDir, 'shared', 'uploads');
    fs.mkdirSync(shared, { recursive: true });
    fs.symlinkSync(outside, path.join(shared, 'folder'));
    expect(
      await codeOf(() =>
        readUploadFile(path.join(shared, 'folder'), NAME, 1024),
      ),
    ).toBe('symlink');
  });

  test('refuse a leaf link, a FIFO and an oversized file', async () => {
    fs.symlinkSync(path.join(outside, NAME), path.join(uploads, 'leaf.txt'));
    expect(
      await codeOf(() => readUploadFile(uploads, 'leaf.txt', 1024)),
    ).not.toBe(null);

    const fifo = path.join(uploads, 'pipe.txt');
    if (spawnSync('mkfifo', [fifo]).status === 0) {
      expect(
        await codeOf(() => readUploadFile(uploads, 'pipe.txt', 1024)),
      ).toBe('not_regular_file');
    }

    expect(await codeOf(() => readUploadFile(uploads, NAME, 3))).toBe(
      'too_large',
    );
  });

  test('refuse a directory outside the IPC root', async () => {
    expect(await codeOf(() => readUploadFile(outside, NAME, 1024))).toBe(
      'invalid_path',
    );
  });
});

describe('readAttachmentFile', () => {
  test('reads a regular upload and reports a missing one', async () => {
    expect(
      (await readAttachmentFile(path.join(uploads, NAME))).toString(),
    ).toBe('inside');
    await expect(
      readAttachmentFile(path.join(uploads, 'nope.txt')),
    ).rejects.toThrow('Attachment is missing');
    await expect(
      readAttachmentFile(path.join(stackDir, 'none', NAME)),
    ).rejects.toThrow('Attachment is missing');
  });

  test('refuses a linked directory and a path outside the IPC root', async () => {
    const linkedDir = path.join(stackDir, 'linked-dir');
    fs.symlinkSync(outside, linkedDir);
    await expect(
      readAttachmentFile(path.join(linkedDir, NAME)),
    ).rejects.toBeInstanceOf(GroupFsError);
    await expect(
      readAttachmentFile(path.join(outside, NAME)),
    ).rejects.toBeInstanceOf(GroupFsError);
  });
});

describe('resolveProjectAttachmentPath', () => {
  const group = {
    jid: `attach-${suffix}@web`,
    name: 'attach',
    folder: `attach-${suffix}`,
    trigger: '@attach',
    added_at: new Date().toISOString(),
    settings: { defaultSandboxInstance: `attach-${suffix}` },
  } as RegisteredGroup;
  const projectUploads = effectiveProjectUploadDir(group, DATA_DIR);

  afterAll(() => {
    fs.rmSync(path.dirname(projectUploads), { recursive: true, force: true });
  });

  test('accepts both stored name forms, refuses other dirs, links, directories and separators', () => {
    fs.mkdirSync(projectUploads, { recursive: true });
    const stored = ['1-abcdef01-a.png', '2-whatsapp.png'].map((name) => {
      fs.writeFileSync(path.join(projectUploads, name), 'x');
      return path.join(projectUploads, name);
    });
    for (const file of stored) {
      expect(resolveProjectAttachmentPath(group, file)).toBe(file);
    }

    fs.symlinkSync(
      path.join(outside, NAME),
      path.join(projectUploads, 'l.png'),
    );
    fs.mkdirSync(path.join(projectUploads, 'sub.d'));
    for (const refused of [
      path.join(outside, NAME),
      path.join(uploads, NAME),
      path.join(projectUploads, 'l.png'),
      path.join(projectUploads, 'sub.d'),
      path.join(projectUploads, 'missing.png'),
      path.join(projectUploads, 'sub.d', 'a.png'),
      `${projectUploads}/../${NAME}`,
      path.join(projectUploads, '..'),
      'relative.png',
    ]) {
      expect(resolveProjectAttachmentPath(group, refused)).toBe(null);
    }
  });
});
