import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import { DATA_DIR } from '../../config.js';
import { logger } from '../../logger.js';
import {
  reloadChatAgents,
  setRuntimeDefaultOverrides,
} from '../../lib/chat-agents.js';
import { recordProviderAccounts } from '../../lib/runtime-availability.js';
import {
  observationGateReason,
  processAutomaticTranscriptMemory,
} from './tool-reflector.js';

const account = (provider: string, state = 'connected') => ({
  provider,
  state,
  scope: 'shared',
});

// The first-run shape: both memory roles on Direct through the Codex relay.
const catalog = {
  version: 2,
  connections: { 'codex-relay': { baseUrl: 'http://api-relay:8080/codex' } },
  harnesses: {
    direct: { label: 'Direct', kind: 'direct' },
    claude: { label: 'Claude', kind: 'cli', agentCmd: 'claude' },
  },
  models: {
    'gpt-6-luna': {
      label: 'Luna',
      bindings: { direct: { connection: 'codex-relay', model: 'gpt-6-luna' } },
    },
    sonnet: { label: 'Sonnet', bindings: { claude: { model: 'sonnet' } } },
  },
  defaults: {
    chat: { harnessId: 'claude', modelId: 'sonnet' },
    reflector: { harnessId: 'direct', modelId: 'gpt-6-luna' },
    observer: { harnessId: 'direct', modelId: 'gpt-6-luna' },
    kanban: { fallback: { harnessId: 'claude', modelId: 'sonnet' } },
  },
};
const file = `${DATA_DIR}/board_agents.jsonc`;

describe('automatic memory gate with the provider accounts', () => {
  beforeAll(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(catalog));
    reloadChatAgents();
    setRuntimeDefaultOverrides({});
  });
  afterAll(() => {
    fs.rmSync(file, { force: true });
    reloadChatAgents();
    setRuntimeDefaultOverrides({});
  });

  test('is open while availability is unknown', () => {
    expect(observationGateReason('gate-project')).toBeNull();
  });

  test('pauses automatic reflection, once-warned, while the provider is not connected', async () => {
    recordProviderAccounts([account('anthropic')]);
    expect(observationGateReason('gate-project')).toBe(
      'reflector_provider_not_connected',
    );
    // A manual or explicit review brings its own runtime.
    expect(
      observationGateReason('gate-project', { explicitReview: true }),
    ).toBeNull();
    const warn = spyOn(logger, 'warn');
    try {
      for (let i = 0; i < 2; i++)
        await processAutomaticTranscriptMemory(
          'gate-project',
          '/nonexistent/transcripts/chat-conv-1.output.jsonl',
        );
      const paused = warn.mock.calls.filter(
        ([fields]) =>
          (fields as { skip_reason?: string })?.skip_reason ===
          'reflector_provider_not_connected',
      );
      expect(paused).toHaveLength(1);
      expect(paused[0]![0]).toMatchObject({
        role: 'reflector',
        provider: 'codex',
      });
    } finally {
      warn.mockRestore();
    }
  });

  test('resumes without a restart when the provider connects, even with an expired sign-in', () => {
    recordProviderAccounts([account('anthropic'), account('codex')]);
    expect(observationGateReason('gate-project')).toBeNull();
    recordProviderAccounts([account('codex', 'loginRequired')]);
    expect(observationGateReason('gate-project')).toBeNull();
  });
});
