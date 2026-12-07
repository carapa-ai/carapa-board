import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import {
  getDefaultRuntimeSelection,
  getRuntimeCatalog,
  getRuntimeDefaultOverridesState,
  reloadChatAgents,
  resolveKanbanRuntimeSelection,
  resolveUserRuntimeDefaults,
  setRuntimeDefaultOverrides,
} from './chat-agents.js';
import { recordProviderAccounts } from './runtime-availability.js';

const account = (provider: string, state = 'connected') => ({
  provider,
  state,
  scope: 'shared',
});
const sel = (harnessId: string, modelId: string) => ({ harnessId, modelId });
const CODEX = sel('codex', 'gpt-6.2-sol');
const LUNA = sel('direct', 'gpt-6-luna');

// The first-run catalog plus Claude models and an Anthropic API relay route.
const catalog = {
  version: 2,
  connections: {
    'codex-relay': { baseUrl: 'http://api-relay:8080/codex' },
    'anthropic-relay': { baseUrl: 'http://api-relay:8080/anthropic-api' },
  },
  harnesses: {
    direct: { label: 'Direct', kind: 'direct' },
    codex: {
      label: 'Codex',
      kind: 'cli',
      agentCmd: 'codex',
      discover: { account: 'codex' },
    },
    claude: { label: 'Claude', kind: 'cli', agentCmd: 'claude' },
  },
  models: {
    'gpt-6.2-sol': {
      label: 'Sol',
      bindings: {
        codex: {},
        direct: { connection: 'codex-relay', model: 'gpt-6.2-sol' },
      },
    },
    'gpt-6-luna': {
      label: 'Luna',
      bindings: { direct: { connection: 'codex-relay', model: 'gpt-6-luna' } },
    },
    haiku: { label: 'Haiku', bindings: { claude: { model: 'haiku' } } },
    sonnet: { label: 'Sonnet', bindings: { claude: { model: 'sonnet' } } },
    opus: { label: 'Opus', bindings: { claude: { model: 'opus' } } },
    'claude-direct': {
      label: 'Claude API',
      bindings: { direct: { connection: 'anthropic-relay', model: 'claude' } },
    },
    auto: {
      label: 'Auto',
      auto: true,
      bindings: {
        claude: {
          tiers: { fast: 'haiku', balanced: 'sonnet', frontier: 'opus' },
        },
      },
    },
  },
  defaults: {
    chat: CODEX,
    reflector: LUNA,
    observer: LUNA,
    kanban: { fallback: CODEX, stages: { review: sel('claude', 'opus') } },
  },
};

const file = path.join(DATA_DIR, 'board_agents.jsonc');
const replaced = () =>
  Object.fromEntries(
    getRuntimeDefaultOverridesState().automaticDefaults.map((item) => [
      item.path,
      item,
    ]),
  );

describe('default models follow the connected providers', () => {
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

  test('rule 6: nothing is replaced before a listing was fetched', () => {
    expect(getDefaultRuntimeSelection('chat')).toEqual(CODEX);
    expect(replaced()).toEqual({});
  });

  test('rule 4: a role without a candidate keeps its configured selection', () => {
    recordProviderAccounts([]);
    expect(getDefaultRuntimeSelection('chat')).toEqual(CODEX);
    expect(replaced()).toEqual({});
  });

  test('rules 1 to 3: only Claude connected replaces the roles that have a candidate', () => {
    recordProviderAccounts([account('anthropic')]);
    // Auto's balanced tier names sonnet; haiku comes first in picker order.
    const claude = sel('claude', 'sonnet');
    expect(getDefaultRuntimeSelection('chat')).toEqual(claude);
    expect(getDefaultRuntimeSelection('kanban')).toEqual(claude);
    expect(
      resolveKanbanRuntimeSelection([], 'review', 'review').selection,
    ).toEqual(sel('claude', 'opus'));
    // No available Direct runtime: the background roles stay as configured.
    expect(getRuntimeCatalog().defaults.observer).toEqual(LUNA);
    expect(getRuntimeCatalog().defaults.reflector).toEqual(LUNA);
    const state = getRuntimeDefaultOverridesState();
    expect(Object.keys(replaced())).toEqual(['chat', 'kanban.fallback']);
    expect(replaced().chat).toMatchObject({
      configured: CODEX,
      provider: 'codex',
      replacement: claude,
    });
    // The file plus override merge is unchanged and nothing is stored.
    expect(state.effectiveDefaults.chat).toEqual(CODEX);
    expect(state.overrides).toEqual({});
  });

  test('rule 2: a Direct role keeps the Direct kind, other roles take harness order', () => {
    recordProviderAccounts([account('anthropic-api')]);
    const direct = sel('direct', 'claude-direct');
    expect(getRuntimeCatalog().defaults.observer).toEqual(direct);
    expect(getRuntimeCatalog().defaults.reflector).toEqual(direct);
    expect(getDefaultRuntimeSelection('chat')).toEqual(direct);
  });

  test('rules 5 and 6: connecting the configured provider, or an expired sign-in, restores the configured defaults', () => {
    recordProviderAccounts([account('anthropic'), account('codex')]);
    expect(getDefaultRuntimeSelection('chat')).toEqual(CODEX);
    expect(replaced()).toEqual({});
    recordProviderAccounts([account('codex', 'loginRequired')]);
    expect(getDefaultRuntimeSelection('chat')).toEqual(CODEX);
    // Only the Claude review stage lacks its account.
    expect(Object.keys(replaced())).toEqual(['kanban.stages.review']);
  });

  test('an override on an unavailable runtime is replaced, one on an available runtime is used', () => {
    recordProviderAccounts([account('codex')]);
    setRuntimeDefaultOverrides({ chat: sel('claude', 'opus') });
    expect(getDefaultRuntimeSelection('chat')).toEqual(
      sel('direct', 'gpt-6.2-sol'),
    );
    expect(replaced().chat?.configured).toEqual(sel('claude', 'opus'));
    setRuntimeDefaultOverrides({ chat: sel('direct', 'gpt-6-luna') });
    expect(getDefaultRuntimeSelection('chat')).toEqual(
      sel('direct', 'gpt-6-luna'),
    );
    expect(replaced().chat).toBeUndefined();
    setRuntimeDefaultOverrides({});
  });

  test('rule 7: an unavailable personal default is ignored and stays saved', () => {
    recordProviderAccounts([account('codex')]);
    const saved = { chat: sel('claude', 'opus') };
    const { overrides, usable } = resolveUserRuntimeDefaults(saved);
    expect(overrides).toEqual(saved);
    expect(usable.chat).toBeUndefined();
    expect(resolveUserRuntimeDefaults({ chat: CODEX }).usable.chat).toEqual(
      CODEX,
    );
  });
});
