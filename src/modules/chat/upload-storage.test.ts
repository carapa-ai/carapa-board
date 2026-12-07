import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR } from '../../config.js';
import { ipcRoot } from '../../lib/ipc-fs.js';
import { effectiveProjectUploadDir } from '../../sandbox/effective-settings.js';
import type { RegisteredGroup } from '../../types.js';
import {
  UploadDirRefusedError,
  discardStoredUploads,
  storeProjectUpload,
} from './upload-storage.js';

const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const created: string[] = [];

function makeGroup(kind: 'standalone' | 'shared'): RegisteredGroup {
  const folder = `upl-${kind}-${suffix}`;
  return {
    name: folder,
    folder,
    trigger: '',
    added_at: new Date().toISOString(),
    settings:
      kind === 'shared'
        ? { isParent: true, sandboxOwnership: 'shared' }
        : { defaultSandboxInstance: `upl-${suffix}` },
  };
}

/** The stack dir (`ipc/<stack>-<inst>`) holding the group's uploads. */
function stackDirOf(group: RegisteredGroup): string {
  const rel = path.relative(
    ipcRoot(),
    effectiveProjectUploadDir(group, DATA_DIR),
  );
  const stack = path.join(ipcRoot(), rel.split(path.sep)[0]!);
  created.push(stack);
  return stack;
}

const target = () => {
  const dir = fs.mkdtempSync(path.join(ipcRoot(), `upl-target-${suffix}-`));
  created.push(dir);
  return dir;
};

afterEach(() => {
  while (created.length) {
    fs.rmSync(created.pop()!, { recursive: true, force: true });
  }
});

describe('storeProjectUpload', () => {
  test('creates missing uploads (and the shared <folder>) and writes bytes', async () => {
    for (const kind of ['standalone', 'shared'] as const) {
      const group = makeGroup(kind);
      stackDirOf(group);
      const stored = await storeProjectUpload(group, {
        filename: 'a b.txt',
        buffer: Buffer.from('hello'),
      });
      expect(fs.readFileSync(stored.absolutePath, 'utf8')).toBe('hello');
      expect(stored.absolutePath).toBe(
        path.join(
          effectiveProjectUploadDir(group, DATA_DIR),
          stored.storedName,
        ),
      );
      expect(
        stored.absolutePath.includes(`${path.sep}${group.folder}${path.sep}`),
      ).toBe(kind === 'shared');
    }
  });

  test('a symlinked uploads dir is refused, again on retry, and nothing is written through it', async () => {
    const group = makeGroup('standalone');
    const stack = stackDirOf(group);
    const linkTarget = target();
    fs.mkdirSync(stack, { recursive: true });
    fs.symlinkSync(linkTarget, path.join(stack, 'uploads'));
    for (let i = 0; i < 2; i++) {
      const err = await storeProjectUpload(group, {
        filename: 'x.txt',
        buffer: Buffer.from('x'),
        conversationId: 'conv-1',
      }).catch((e) => e);
      expect(err).toBeInstanceOf(UploadDirRefusedError);
      expect(err.message).toBe(
        'Upload refused: the project upload directory is not a plain directory',
      );
    }
    expect(fs.readdirSync(linkTarget)).toEqual([]);
  });

  test('a symlinked uploads/<folder> of a shared owner is refused', async () => {
    const group = makeGroup('shared');
    const stack = stackDirOf(group);
    const linkTarget = target();
    fs.mkdirSync(path.join(stack, 'uploads'), { recursive: true });
    fs.symlinkSync(linkTarget, path.join(stack, 'uploads', group.folder));
    await expect(
      storeProjectUpload(group, {
        filename: 'x.txt',
        buffer: Buffer.from('x'),
      }),
    ).rejects.toBeInstanceOf(UploadDirRefusedError);
    expect(fs.readdirSync(linkTarget)).toEqual([]);
  });
});

describe('discardStoredUploads', () => {
  test('removes stored files; a dir swapped to a link removes nothing and does not throw', async () => {
    const group = makeGroup('standalone');
    const stack = stackDirOf(group);
    const first = await storeProjectUpload(group, {
      filename: 'a.txt',
      buffer: Buffer.from('a'),
    });
    await discardStoredUploads(group.folder, [first]);
    expect(fs.existsSync(first.absolutePath)).toBe(false);

    const second = await storeProjectUpload(group, {
      filename: 'b.txt',
      buffer: Buffer.from('b'),
    });
    const linkTarget = target();
    fs.writeFileSync(path.join(linkTarget, second.storedName), 'keep');
    fs.renameSync(path.join(stack, 'uploads'), path.join(stack, 'uploads.old'));
    fs.symlinkSync(linkTarget, path.join(stack, 'uploads'));
    await discardStoredUploads(group.folder, [second]);
    expect(
      fs.readFileSync(path.join(linkTarget, second.storedName), 'utf8'),
    ).toBe('keep');
  });
});
