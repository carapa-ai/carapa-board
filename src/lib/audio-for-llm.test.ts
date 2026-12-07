import { describe, expect, spyOn, test } from 'bun:test';
import { logger } from '../logger.js';
import fs from 'node:fs';
import path from 'node:path';
import type { RegisteredGroup } from '../types.js';
import {
  isOllamaBackend,
  isValidWavBuffer,
  readOllamaAudioImages,
} from './audio-for-llm.js';
import { ipcRoot } from './ipc-fs.js';

describe('isOllamaBackend', () => {
  test('detects Ollama proxy URLs', () => {
    expect(isOllamaBackend('http://llama-proxy:11434/v1')).toBe(true);
    expect(isOllamaBackend('http://llama-proxy:8881/v1')).toBe(false);
  });
});

describe('isValidWavBuffer', () => {
  test('validates wav magic bytes', () => {
    const wav = Buffer.alloc(44);
    wav.write('RIFF', 0);
    wav.write('WAVE', 8);
    expect(isValidWavBuffer(wav)).toBe(true);
    expect(isValidWavBuffer(Buffer.from('not wav'))).toBe(false);
  });
});

describe('readOllamaAudioImages', () => {
  test('skips audio outside the project upload dir without reading it', async () => {
    const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    const group = {
      jid: `audio-${suffix}@web`,
      name: 'audio',
      folder: `audio-${suffix}`,
      trigger: '@audio',
      added_at: new Date().toISOString(),
      settings: { defaultSandboxInstance: `audio-${suffix}` },
    } as RegisteredGroup;
    const foreignDir = path.join(ipcRoot(), `audio-other-${suffix}`);
    const foreign = path.join(foreignDir, '1-abcdef01-v.wav');
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(foreign, 'RIFF');
    const warn = spyOn(logger, 'warn');
    try {
      const attachment = {
        type: 'audio' as const,
        mimetype: 'audio/wav',
        filename: 'v.wav',
        url: '/x',
        path: foreign,
      };
      expect(await readOllamaAudioImages([attachment], group)).toEqual([]);
      expect(await readOllamaAudioImages([attachment], undefined)).toEqual([]);
      expect(
        warn.mock.calls.filter((c) =>
          String(c[1]).startsWith('Skipped attachment'),
        ),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
      fs.rmSync(foreignDir, { recursive: true, force: true });
    }
  });
});
