import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  browserSessionFile,
  ensurePersistentBrowser,
  readBrowserActivity,
  readPersistentBrowsers,
  removeBrowserFiles,
  writeBrowserActivity,
  writeBrowserDescriptor,
} from './browser-sessions.js';

let dataDir: string;
let count = 0;
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-sessions-'));
});
afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function target(instance: string, conversationId = 'conv') {
  return {
    projectId: 'project',
    conversationId,
    stack: 'carapa-bot',
    service: 'agent',
    instance,
    workDir: '/workspace/project',
    worktree: null,
  };
}

/** Each test owns an instance, so planted entries never leak between cases. */
function fresh() {
  const instance = `inst-${++count}`;
  const sessions = path.join(
    dataDir,
    'ipc',
    `carapa-bot-${instance}`,
    'browser-sessions',
  );
  return { instance, sessions };
}

test('first writer wins, repairs keep identity and descriptors stay private', () => {
  const { instance, sessions } = fresh();
  const first = ensurePersistentBrowser(target(instance), dataDir);
  const second = ensurePersistentBrowser(target(instance), dataDir);
  expect(second.createdAt).toBe(first.createdAt);
  const file = browserSessionFile(first, dataDir);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);

  const repaired = ensurePersistentBrowser(
    { ...target(instance), useServiceWorkDir: true },
    dataDir,
  );
  expect(repaired.createdAt).toBe(first.createdAt);
  expect(repaired.useServiceWorkDir).toBe(true);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  writeBrowserDescriptor({ ...repaired, requestedUrl: 'http://x' }, dataDir);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(
    readPersistentBrowsers('carapa-bot', instance, dataDir)[0],
  ).toMatchObject({ requestedUrl: 'http://x' });
  writeBrowserActivity(repaired, { lastActivityAt: 5 }, dataDir);
  const activity = file.replace(/\.json$/, '.activity.json');
  expect(fs.statSync(activity).mode & 0o777).toBe(0o600);
  expect(readBrowserActivity(repaired, dataDir)).toEqual({ lastActivityAt: 5 });
  fs.writeFileSync(activity, '{not json');
  expect(readBrowserActivity(repaired, dataDir)).toBeNull();
  removeBrowserFiles(repaired, dataDir);
  expect(fs.readdirSync(sessions)).toEqual([]);
  removeBrowserFiles(repaired, dataDir);
  expect(fs.existsSync(sessions)).toBe(true);
});

test('missing folder lists empty; invalid JSON is skipped and refused on create', () => {
  const { instance, sessions } = fresh();
  expect(readPersistentBrowsers('carapa-bot', instance, dataDir)).toEqual([]);
  const good = ensurePersistentBrowser(target(instance, 'good'), dataDir);
  const bad = browserSessionFile(
    { ...good, id: `browser-${'0'.repeat(40)}` },
    dataDir,
  );
  fs.writeFileSync(bad, '{not json');
  expect(
    readPersistentBrowsers('carapa-bot', instance, dataDir).map((b) => b.id),
  ).toEqual([good.id]);

  const broken = browserSessionFile(good, dataDir);
  fs.writeFileSync(broken, '{not json');
  expect(() =>
    ensurePersistentBrowser(target(instance, 'good'), dataDir),
  ).toThrow('Refusing unsafe browser session descriptor');
  expect(fs.existsSync(sessions)).toBe(true);
});

test('a FIFO descriptor is skipped without blocking the listing', () => {
  const { instance, sessions } = fresh();
  const good = ensurePersistentBrowser(target(instance), dataDir);
  const fifo = path.join(sessions, `browser-${'a'.repeat(40)}.json`);
  if (spawnSync('mkfifo', [fifo]).status !== 0) return;
  expect(
    readPersistentBrowsers('carapa-bot', instance, dataDir).map((b) => b.id),
  ).toEqual([good.id]);
});

test('a linked browser-sessions folder is refused and never written through', () => {
  const { instance, sessions } = fresh();
  const outside = fs.mkdtempSync(path.join(dataDir, 'outside-'));
  fs.mkdirSync(path.dirname(sessions), { recursive: true });
  fs.symlinkSync(outside, sessions);
  expect(() => ensurePersistentBrowser(target(instance), dataDir)).toThrow();
  expect(fs.readdirSync(outside)).toEqual([]);
  expect(readPersistentBrowsers('carapa-bot', instance, dataDir)).toEqual([]);
});

test('a link planted at the descriptor name is refused and left unchanged', () => {
  const { instance, sessions } = fresh();
  const probe = ensurePersistentBrowser(target(instance), dataDir);
  const file = browserSessionFile(probe, dataDir);
  fs.rmSync(file);
  const victim = path.join(dataDir, `victim-${instance}.json`);
  fs.writeFileSync(victim, JSON.stringify(probe));
  fs.symlinkSync(victim, file);
  const before = fs.readFileSync(victim, 'utf8');
  expect(() => ensurePersistentBrowser(target(instance), dataDir)).toThrow();
  expect(fs.readFileSync(victim, 'utf8')).toBe(before);
  expect(readPersistentBrowsers('carapa-bot', instance, dataDir)).toEqual([]);
  expect(fs.existsSync(sessions)).toBe(true);
});

test('descriptor, activity and removal helpers never act through a linked folder', () => {
  const { instance, sessions } = fresh();
  const browser = ensurePersistentBrowser(target(instance), dataDir);
  const outside = fs.mkdtempSync(path.join(dataDir, 'outside-'));
  for (const name of [`${browser.id}.json`, `${browser.id}.activity.json`])
    fs.writeFileSync(path.join(outside, name), 'keep');
  fs.rmSync(sessions, { recursive: true });
  fs.symlinkSync(outside, sessions);
  expect(() => writeBrowserDescriptor(browser, dataDir)).toThrow(
    'Refusing unsafe browser session descriptor',
  );
  expect(() => writeBrowserActivity(browser, { a: 1 }, dataDir)).toThrow();
  expect(readBrowserActivity(browser, dataDir)).toBeNull();
  removeBrowserFiles(browser, dataDir);
  expect(fs.readdirSync(outside).sort()).toEqual([
    `${browser.id}.activity.json`,
    `${browser.id}.json`,
  ]);
  for (const name of fs.readdirSync(outside))
    expect(fs.readFileSync(path.join(outside, name), 'utf8')).toBe('keep');
});

test('a link planted at the activity name is replaced, never written through', () => {
  const { instance } = fresh();
  const browser = ensurePersistentBrowser(target(instance), dataDir);
  const activity = browserSessionFile(browser, dataDir).replace(
    /\.json$/,
    '.activity.json',
  );
  const victim = path.join(dataDir, `activity-victim-${instance}.json`);
  fs.writeFileSync(victim, 'keep');
  fs.symlinkSync(victim, activity);
  expect(readBrowserActivity(browser, dataDir)).toBeNull();
  writeBrowserActivity(browser, { lastActivityAt: 1 }, dataDir);
  expect(fs.readFileSync(victim, 'utf8')).toBe('keep');
  expect(fs.lstatSync(activity).isFile()).toBe(true);
  expect(readBrowserActivity(browser, dataDir)).toEqual({ lastActivityAt: 1 });
});
