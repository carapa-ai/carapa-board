import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { initDatabase } from '../../db.js';
import { ipcRoot } from '../../lib/ipc-fs.js';
import {
  effectiveContainerUploadDir,
  effectiveProjectUploadDir,
} from '../../sandbox/effective-settings.js';
import {
  getGroupByFolder,
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../state-manager.js';
import { groupArtifactsDir } from './artifacts.js';
import { readProjectFile } from './project-file-reader.js';

const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const mine = `pfr-mine-${suffix}`;
const other = `pfr-other-${suffix}`;
const outside = path.join(DATA_DIR, `pfr-outside-${suffix}`);
const NAME = '1-abcdef01-a.docx';

let myUploads = '';
let myContainerDir = '';
let otherUploads = '';

async function register(folder: string) {
  const jid = `${folder}@web`;
  await registerGroup(jid, {
    jid,
    name: folder,
    folder,
    trigger: `@${folder}`,
    added_at: new Date().toISOString(),
    settings: { defaultSandboxInstance: `pfr-${folder}` },
  });
  return getGroupByFolder(folder)!;
}

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
  const group = await register(mine);
  const otherGroup = await register(other);
  myUploads = effectiveProjectUploadDir(group, DATA_DIR);
  myContainerDir = effectiveContainerUploadDir(group);
  otherUploads = effectiveProjectUploadDir(otherGroup, DATA_DIR);
  fs.mkdirSync(myUploads, { recursive: true });
  fs.mkdirSync(otherUploads, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(myUploads, NAME), 'my upload');
  fs.writeFileSync(path.join(otherUploads, NAME), 'other upload');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  fs.symlinkSync(
    path.join(outside, 'secret.txt'),
    path.join(myUploads, '2-linked.txt'),
  );
  for (const folder of [mine, other]) {
    fs.mkdirSync(path.join(groupArtifactsDir(folder), 'sub'), {
      recursive: true,
    });
  }
  fs.writeFileSync(path.join(groupArtifactsDir(mine), 'sub/r.md'), 'my art');
  fs.writeFileSync(
    path.join(groupArtifactsDir(other), 'sub/r.md'),
    'other art',
  );
  fs.symlinkSync(
    path.join(outside, 'secret.txt'),
    path.join(groupArtifactsDir(mine), 'link.txt'),
  );
});

afterAll(async () => {
  for (const folder of [mine, other]) {
    await unregisterGroup(`${folder}@web`);
    fs.rmSync(groupArtifactsDir(folder), { recursive: true, force: true });
  }
  fs.rmSync(path.dirname(myUploads), { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('readProjectFile', () => {
  test('reads the project own upload and own artifact', async () => {
    const upload = await readProjectFile(
      mine,
      `${myContainerDir}/${NAME}`,
      1024,
    );
    expect(upload.ok && upload.data.toString()).toBe('my upload');
    // The run-local copy path a run's prompt shows reads the same own upload.
    const runCopy = await readProjectFile(
      mine,
      `/workspace/ipc/runs/run-1-abc123/${NAME}`,
      1024,
    );
    expect(runCopy.ok && runCopy.data.toString()).toBe('my upload');
    const artifact = await readProjectFile(mine, 'artifacts/sub/r.md', 1024);
    expect(artifact.ok && artifact.data.toString()).toBe('my art');
    expect(artifact.ok && artifact.source).toBe('artifact');
  });

  test('refuses other projects, traversal, absolute paths, links and URLs', async () => {
    const refused = [
      path.join(otherUploads, NAME),
      `${myContainerDir}/../${NAME}`,
      `${myContainerDir}/sub/${NAME}`,
      `${myContainerDir}/2-linked.txt`,
      `/workspace/ipc/runs/run-1-abc123/sub/${NAME}`,
      '/workspace/ipc/runs/run-1-abc123/..',
      `/workspace/ipc/runs/../uploads/${NAME}`,
      '/workspace/ipc/runs/run-1-abc123/2-linked.txt',
      `artifacts/../${NAME}`,
      'artifacts/sub/../../x',
      'artifacts/link.txt',
      'artifacts//sub/r.md',
      path.join(outside, 'secret.txt'),
      path.join(groupArtifactsDir(other), 'sub/r.md'),
      '/etc/hostname',
      'sub/r.md',
      'https://example.com/a.pdf',
      `file://${path.join(outside, 'secret.txt')}`,
    ];
    for (const p of refused) {
      const result = await readProjectFile(mine, p, 1024);
      expect({ p, ok: result.ok }).toEqual({ p, ok: false });
    }
    expect(
      (await readProjectFile('unknown-project', 'artifacts/x', 9)).ok,
    ).toBe(false);
  });

  test('reports missing and oversized files without bytes', async () => {
    expect(
      await readProjectFile(mine, `${myContainerDir}/9-missing.txt`, 1024),
    ).toEqual({ ok: false, reason: 'refused' });
    expect(await readProjectFile(mine, 'artifacts/nope.md', 1024)).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await readProjectFile(mine, 'artifacts/sub/r.md', 3)).toEqual({
      ok: false,
      reason: 'too_large',
    });
    expect(await readProjectFile(mine, `${myContainerDir}/${NAME}`, 3)).toEqual(
      { ok: false, reason: 'too_large' },
    );
  });
});
