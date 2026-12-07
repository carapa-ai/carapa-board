import { describe, expect, test } from 'bun:test';
import {
  summarizeProviderAccounts,
  unavailableRequirement,
} from './runtime-availability.js';
import type { ChatAgentOption } from './chat-agents.js';

const direct = (baseUrl?: string, extra: Partial<ChatAgentOption> = {}) =>
  ({
    id: 'direct:m',
    label: 'Direct',
    harnessId: 'direct',
    harnessKind: 'direct',
    modelId: 'm',
    baseUrl,
    ...extra,
  }) as ChatAgentOption;
const cli = (harnessId: string, extra: Partial<ChatAgentOption> = {}) =>
  ({
    id: `${harnessId}:m`,
    label: harnessId,
    harnessId,
    harnessKind: 'cli',
    modelId: 'm',
    agentCmd: harnessId,
    ...extra,
  }) as ChatAgentOption;

const none = summarizeProviderAccounts([]);
const codex = summarizeProviderAccounts([
  { provider: 'codex', state: 'connected', scope: 'shared' },
]);
const CODEX_URL = 'http://api-relay:8080/codex';

describe('runtime availability', () => {
  test('rule 1: gating off leaves every runtime available', () => {
    expect(
      unavailableRequirement(direct(CODEX_URL), none, { gating: false }),
    ).toBeNull();
  });

  test('rule 2: no listing fetched leaves every runtime available', () => {
    expect(unavailableRequirement(direct(CODEX_URL), null)).toBeNull();
  });

  test('rule 3: a local runtime is available', () => {
    expect(
      unavailableRequirement(direct(CODEX_URL, { locality: 'local' }), none),
    ).toBeNull();
  });

  test('rule 4: an api-relay account route needs its provider, other endpoints do not', () => {
    expect(unavailableRequirement(direct(CODEX_URL), none)).toEqual({
      provider: 'codex',
    });
    expect(unavailableRequirement(direct(CODEX_URL), codex)).toBeNull();
    expect(
      unavailableRequirement(direct('http://api-relay:8080/laya'), none),
    ).toBeNull();
    expect(
      unavailableRequirement(direct('https://example.test/codex'), none),
    ).toBeNull();
  });

  test('rule 5: a Direct harness without an endpoint is never available', () => {
    expect(unavailableRequirement(direct(), codex)).toEqual({ provider: null });
  });

  test('rule 6: a CLI harness without an endpoint needs discover.account, else its harness provider', () => {
    expect(unavailableRequirement(cli('codex'), none)).toEqual({
      provider: 'codex',
    });
    expect(unavailableRequirement(cli('codex'), codex)).toBeNull();
    expect(
      unavailableRequirement(cli('acp', { discoverAccount: 'xai' }), codex),
    ).toEqual({ provider: 'xai' });
    expect(unavailableRequirement(cli('unknown'), none)).toBeNull();
  });

  test('an account in loginRequired still counts', () => {
    const expired = summarizeProviderAccounts([
      { provider: 'codex', state: 'loginRequired', scope: 'shared' },
    ]);
    expect(unavailableRequirement(direct(CODEX_URL), expired)).toBeNull();
  });
});
