import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { clearDocumentConversionCache } from '../../lib/document-conversion.js';
import { setDocumentConverter } from '../../lib/document-converter.js';
import { initDatabase } from '../../db.js';
import { logger } from '../../logger.js';
import { ipcRoot } from '../../lib/ipc-fs.js';
import { effectiveProjectUploadDir } from '../../sandbox/effective-settings.js';
import {
  getGroupByFolder,
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../state-manager.js';
import { runDirectLlm } from './direct-llm.js';
import type { ChatMessageAttachment } from './types.js';

const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const folder = `direct-llm-attach-${suffix}`;
const jid = `${folder}@web`;
const otherStack = path.join(ipcRoot(), `attach-other-${suffix}`);
const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-ffmpeg-'));
const ffmpegLog = path.join(fakeBin, 'args.log');
const realFetch = globalThis.fetch;
const realPath = process.env.PATH;
const PNG = Buffer.from('iVBORw0KGgo=', 'base64');

let uploads = '';
let server: ReturnType<typeof Bun.serve>;
let requests: any[] = [];
let rejectImages = false;
let warn: ReturnType<typeof spyOn>;

const img = (p: string): ChatMessageAttachment => ({
  type: 'image',
  mimetype: 'image/png',
  filename: path.basename(p),
  url: '/x',
  path: p,
});
const vid = (p: string): ChatMessageAttachment => ({
  type: 'video',
  mimetype: 'video/mp4',
  filename: path.basename(p),
  url: '/x',
  path: p,
});

/** Run one turn; `history` attachments ride an earlier user message. */
async function turn(
  history: ChatMessageAttachment[],
  current: ChatMessageAttachment[] = [],
) {
  globalThis.fetch = realFetch;
  return runDirectLlm(
    'system',
    'now',
    'test-model',
    () => {},
    current,
    [
      {
        id: 'm1',
        role: 'user',
        content: 'earlier',
        attachments: history,
      } as any,
    ],
    {
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      allowedToolNames: [],
      disableSteering: true,
    },
    undefined,
    undefined,
    undefined,
    folder,
  );
}

const doc = (p: string): ChatMessageAttachment => ({
  type: 'document',
  mimetype:
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  filename: path.basename(p),
  url: '/x',
  path: p,
});

const textParts = () =>
  requests
    .at(-1)
    .messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
    .filter((p: any) => p.type === 'text')
    .map((p: any) => p.text as string);

const imageUrls = () =>
  requests
    .at(-1)
    .messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
    .filter((p: any) => p.type === 'image_url')
    .map((p: any) => p.image_url.url as string);
const skipped = () =>
  warn.mock.calls.filter(
    (c: unknown[]) =>
      typeof c[1] === 'string' && c[1].startsWith('Skipped attachment'),
  );

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
  await registerGroup(jid, {
    jid,
    name: folder,
    folder,
    trigger: `@${folder}`,
    added_at: new Date().toISOString(),
    settings: { defaultSandboxInstance: `attach-${suffix}` },
  });
  uploads = effectiveProjectUploadDir(getGroupByFolder(folder)!, DATA_DIR);
  fs.mkdirSync(uploads, { recursive: true });
  fs.mkdirSync(otherStack, { recursive: true });

  // Records its arguments and writes one frame where ffmpeg would.
  const script = path.join(fakeBin, 'ffmpeg');
  fs.writeFileSync(
    script,
    `#!/bin/sh
printf '%s\\n' "$@" >> "${ffmpegLog}"
for a; do last="$a"; done
printf 'jpg' > "$(printf '%s' "$last" | sed 's/%03d/001/')"
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${fakeBin}:${realPath}`;

  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req) => {
      const body = await req.json();
      requests.push(body);
      if (rejectImages && JSON.stringify(body).includes('image_url')) {
        return new Response('{"error":{"message":"no vision"}}', {
          status: 415,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  warn = spyOn(logger, 'warn');
});

afterAll(async () => {
  warn.mockRestore();
  server.stop(true);
  process.env.PATH = realPath;
  await unregisterGroup(jid);
  fs.rmSync(path.dirname(uploads), { recursive: true, force: true });
  fs.rmSync(otherStack, { recursive: true, force: true });
  fs.rmSync(fakeBin, { recursive: true, force: true });
  setDocumentConverter(null);
  clearDocumentConversionCache();
});

beforeEach(() => {
  setDocumentConverter(null);
  clearDocumentConversionCache();
  requests = [];
  rejectImages = false;
  warn.mockClear();
  fs.rmSync(ffmpegLog, { force: true });
});

describe('direct LLM attachment paths', () => {
  test('history and fresh images from the project upload dir reach the model in both stored name forms', async () => {
    const upload = path.join(uploads, '1-abcdef01-a.png');
    const whatsapp = path.join(uploads, '2-b.png');
    fs.writeFileSync(upload, PNG);
    fs.writeFileSync(whatsapp, PNG);
    await turn([img(upload), img(whatsapp)], [img(upload)]);
    expect(imageUrls()).toHaveLength(3);
    expect(skipped()).toHaveLength(0);
  });

  test('history images outside the upload dir or behind a link are skipped and the turn completes', async () => {
    const foreign = path.join(otherStack, '1-abcdef01-secret.png');
    const secretDir = path.join(otherStack, 'dir');
    fs.writeFileSync(foreign, PNG);
    fs.mkdirSync(secretDir);
    const linked = path.join(uploads, '3-linked.png');
    fs.symlinkSync(foreign, linked);
    const result = await turn([
      img(foreign),
      img(linked),
      img(path.join(secretDir, '..', 'x.png')),
      img('/etc/hostname'),
      img('relative.png'),
    ]);
    expect(result.result).toBe('ok');
    expect(imageUrls()).toHaveLength(0);
    expect(skipped()).toHaveLength(5);
  });

  test('a video is copied into a temp dir and ffmpeg never sees the stored path', async () => {
    const video = path.join(uploads, '4-clip.mp4');
    fs.writeFileSync(video, 'not really a video');
    const foreign = path.join(otherStack, '5-clip.mp4');
    fs.writeFileSync(foreign, 'not really a video');

    await turn([vid(video), vid(foreign)]);

    expect(imageUrls()).toHaveLength(1);
    expect(skipped()).toHaveLength(1);
    const args = fs.readFileSync(ffmpegLog, 'utf8').trim().split('\n');
    expect(args.filter((a) => a.includes('clip.mp4'))).toEqual([]);
    const input = args[args.indexOf('-i') + 1];
    expect(path.dirname(input).startsWith(os.tmpdir())).toBe(true);
    expect(fs.existsSync(input)).toBe(false); // temp dir removed after use
  });

  test('document attachments say content is unavailable without a converter and skip foreign paths', async () => {
    const file = path.join(uploads, '6-report.docx');
    fs.writeFileSync(file, 'docx bytes');
    const foreign = path.join(otherStack, '7-secret.docx');
    fs.writeFileSync(foreign, 'secret');
    await turn([doc(file), doc(foreign)]);
    expect(textParts()).toContain(
      '[Document: 6-report.docx — content not available]',
    );
    expect(textParts().join('\n')).not.toContain('secret.docx');
    expect(skipped()).toHaveLength(1);
  });

  test('a registered converter supplies the text part once per document, capped, and failure falls back', async () => {
    const file = path.join(uploads, '8-big.docx');
    const broken = path.join(uploads, '9-broken.docx');
    fs.writeFileSync(file, 'docx bytes');
    fs.writeFileSync(broken, 'broken bytes');
    let calls = 0;
    setDocumentConverter(async ({ filename }) => {
      calls++;
      if (filename.includes('broken')) throw new Error('boom');
      return { markdown: 'y'.repeat(50_000) };
    });
    await turn([doc(file), doc(broken)]);
    const converted = textParts().find((t: string) =>
      t.startsWith('[Document: 8-big'),
    );
    expect(converted).toContain('[truncated: 40000 of 50000 chars]');
    expect(textParts()).toContain(
      '[Document: 9-broken.docx — content not available]',
    );
    expect(calls).toBe(2);
    await turn([doc(file)]);
    expect(calls).toBe(2); // the second identical turn hits the cache
  });

  test('a rejected image retry keeps the document text for the current and a history message', async () => {
    const image = path.join(uploads, '10-pic.png');
    const histDoc = path.join(uploads, '11-hist.docx');
    const curDoc = path.join(uploads, '12-cur.docx');
    fs.writeFileSync(image, PNG);
    fs.writeFileSync(histDoc, 'docx bytes');
    fs.writeFileSync(curDoc, 'docx bytes 2');
    rejectImages = true;
    await turn([img(image), doc(histDoc)], [img(image), doc(curDoc)]);
    expect(requests.length).toBeGreaterThan(1);
    expect(imageUrls()).toEqual([]);
    expect(textParts()).toContain(
      '[Document: 11-hist.docx — content not available]',
    );
    expect(textParts()).toContain(
      '[Document: 12-cur.docx — content not available]',
    );
  });
});
