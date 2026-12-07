import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  getRuntimeDefaultOverrides,
  initDatabase,
  putRuntimeDefaultOverrides,
} from '../db.js';
import {
  directRuntimeBaseUrl,
  getRuntimeCatalog,
  getRuntimeDefaultOverridesState,
  getRuntimeLocality,
  isDirectRuntime,
  resolveRuntimeSelection,
  validateDefaultOverrides,
  reloadChatAgents,
  setRuntimeDefaultOverrides,
} from '../lib/chat-agents.js';
import { runtimeChanges } from '../lib/runtime-changes.js';
import { runtimeDefaultsRouter } from './runtime-defaults.js';

let server: Server;
let base: string;
let original: Record<string, unknown>;
const call = (role: string, method = 'GET', body?: unknown) =>
  fetch(`${base}/admin/runtime-defaults`, {
    method,
    headers: { 'content-type': 'application/json', 'x-role': role },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('board runtime defaults', () => {
  beforeAll(async () => {
    await initDatabase(':memory:');
    original = await getRuntimeDefaultOverrides();
    setRuntimeDefaultOverrides({});
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      if (req.headers['x-role'] !== 'agent')
        req.authUser = { role: req.headers['x-role'] };
      next();
    });
    app.use(runtimeDefaultsRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await putRuntimeDefaultOverrides(original);
    setRuntimeDefaultOverrides(original);
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });
  test('persists and hydrates sparse defaults, emits changes, rejects invalid and unauthorized writes', async () => {
    expect((await call('user')).status).toBe(403);
    expect((await call('agent', 'PUT', {})).status).toBe(403);
    const selection = getRuntimeCatalog().defaults.chat;
    const overrides = {
      chat: selection,
      kanban: { stages: { review: selection } },
    };
    let events = 0;
    const listener = () => {
      events++;
    };
    runtimeChanges.on('catalog', listener);
    try {
      expect((await call('admin', 'PUT', overrides)).status).toBe(200);
      expect(events).toBe(1);
      expect(await getRuntimeDefaultOverrides()).toEqual(overrides);
      reloadChatAgents();
      expect(getRuntimeCatalog().defaults.kanban.stages.review).toEqual(
        selection,
      );
      setRuntimeDefaultOverrides(await getRuntimeDefaultOverrides());
      const state = (await (await call('admin')).json()) as ReturnType<
        typeof getRuntimeDefaultOverridesState
      >;
      expect(state.effectiveDefaults.chat).toEqual(selection);
      expect(
        (
          await call('admin', 'PUT', {
            kanban: { stages: { 'Bad Stage': selection } },
          })
        ).status,
      ).toBe(400);
      const invalid = await call('admin', 'PUT', {
        chat: { ...selection, modelId: 'missing-model' },
        kanban: {
          stages: { review: { ...selection, modelId: 'missing-model' } },
        },
      });
      expect(invalid.status).toBe(400);
      expect(((await invalid.json()) as { paths: string[] }).paths).toEqual([
        'chat',
        'kanban.stages.review',
      ]);
      const agent = resolveRuntimeSelection(selection);
      const direct =
        isDirectRuntime(agent) &&
        !!agent.model &&
        !!directRuntimeBaseUrl(agent);
      for (const role of ['peekFiles', 'commitMessage', 'publicSafetyJudge']) {
        expect(validateDefaultOverrides({ [role]: selection }) === null).toBe(
          direct,
        );
      }
      expect(validateDefaultOverrides({ imageOcr: selection }) === null).toBe(
        direct && agent.image === true && getRuntimeLocality(agent) === 'local',
      );
      expect(
        validateDefaultOverrides({ transcription: selection }) === null,
      ).toBe(agent.audio === true);
      expect((await call('admin', 'PUT', { unknown: selection })).status).toBe(
        400,
      );
      setRuntimeDefaultOverrides({
        chat: { ...selection, modelId: 'missing-model' },
      });
      expect(getRuntimeDefaultOverridesState().staleOverrides).toEqual([
        'chat',
      ]);
      expect(getRuntimeCatalog().defaults.chat).toEqual(
        state.configDefaults.chat,
      );
      reloadChatAgents();
      expect(getRuntimeDefaultOverridesState().staleOverrides).toEqual([
        'chat',
      ]);
    } finally {
      runtimeChanges.off('catalog', listener);
    }
  });
});
