import { CARAPA_BOX_URL, CARAPA_BOX_API_TOKEN } from '../config.js';
import { logger } from '../logger.js';
import type { RegisteredGroup } from '../types.js';
import { resolveEffectiveSandbox } from './effective-settings.js';
import { callBoxTool } from '../modules/boxes/connections.js';
import { routeSandboxCall } from '../modules/boxes/routing.js';

/**
 * Push/clear a per-project service token in carapa-box's relay-token store
 * out-of-band, so the api-relay picks up a changed token WITHOUT restarting the
 * sandbox (register.ts only writes the store at sandbox_start; this is the
 * second writer). The relay refreshes via its negative-cache expiry / 401
 * self-heal, so an already-running agent gets the new token on its next call.
 *
 * The store key MUST match what register.ts uses at sandbox_start:
 *   projectName = `${stack}-${instance}`
 *   key         = `${projectName}-${service}-1`  (real agent container hostname)
 * — which is also the candidate the relay derives from the agent's
 * agent_egress_<project> hostname, so a GET by the relay finds what we POST.
 *
 * `instance` resolves the same way the runtime launches the sandbox: a valid
 * `defaultSandboxInstance` override, else the group folder (see
 * process.ts launchAgent / sandboxInstanceName).
 */
function relayTokenKey(group: RegisteredGroup): string {
  const { stack, service, instance } = resolveEffectiveSandbox(group);
  return `${stack}-${instance}-${service}-1`;
}

/**
 * Boxes connected over the hub WebSocket cannot be reached over REST: write
 * through their `sandbox_relay_token` tool instead. Returns null when the
 * project lives on the HTTP-reachable box.
 */
async function callRelayTokenTool(
  group: RegisteredGroup,
  name: string,
  service: string,
  method: 'POST' | 'DELETE',
  value?: string,
): Promise<boolean | null> {
  const { instance } = resolveEffectiveSandbox(group);
  const boxId = routeSandboxCall('sandbox_relay_token', { instance });
  if (!boxId) return null;
  try {
    const result = (await callBoxTool(boxId, 'sandbox_relay_token', {
      name,
      ...(service ? { service } : {}),
      ...(method === 'DELETE' ? { clear: true } : { value }),
    })) as { isError?: boolean };
    if (result.isError) {
      logger.warn({ name, service, boxId }, 'relay-token sync to box failed');
      return false;
    }
    return true;
  } catch (err) {
    logger.warn(
      { name, service, boxId, err: String(err) },
      'relay-token sync to box errored',
    );
    return false;
  }
}

async function callRelayTokenApi(
  name: string,
  service: string,
  method: 'POST' | 'DELETE',
  token?: string,
): Promise<boolean> {
  if (!CARAPA_BOX_API_TOKEN) {
    logger.warn(
      { name, service },
      'relay-token sync skipped — CARAPA_BOX_API_TOKEN not configured',
    );
    return false;
  }
  const url = new URL(
    `/api/admin/relay-token/${encodeURIComponent(name)}`,
    CARAPA_BOX_URL,
  );
  url.searchParams.set('service', service);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${CARAPA_BOX_API_TOKEN}`,
        ...(token ? { 'Content-Type': 'application/json' } : {}),
      },
      body: token ? JSON.stringify({ token }) : undefined,
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      logger.warn(
        { name, service, method, status: res.status },
        'relay-token sync to carapa-box failed',
      );
      return false;
    }
    return true;
  } catch (err: any) {
    logger.warn(
      { name, service, method, error: err?.message ?? String(err) },
      'relay-token sync to carapa-box errored',
    );
    return false;
  }
}

type RelayWrite = {
  scope: string;
  method: 'POST' | 'DELETE';
  value?: string;
};

interface PendingRelayWrite {
  write: RelayWrite;
  resolvers: Array<(ok: boolean) => void>;
}

interface RelayWriteState {
  running: boolean;
  pending: PendingRelayWrite | null;
}

/**
 * Per-store-key latest-wins queue. Writes for one key (`${name}::${scope}`)
 * are serialized in this process: while a write is in flight a newer request
 * replaces any queued one, and when the in-flight write settles the latest
 * queued value is written. Different keys never wait on each other, and a
 * failed write does not block later writes for its key. This keeps rapid
 * settings saves from racing each other so the store converges on the latest
 * token instead of whichever write happens to land last.
 */
const relayWriteStates = new Map<string, RelayWriteState>();

async function drainRelayWrites(
  key: string,
  state: RelayWriteState,
  perform: (write: RelayWrite) => Promise<boolean>,
): Promise<void> {
  try {
    while (state.pending) {
      const { write, resolvers } = state.pending;
      state.pending = null;
      let ok = false;
      try {
        ok = await perform(write);
      } catch (err) {
        logger.warn(
          { key, err: String(err) },
          'relay-token write threw unexpectedly',
        );
      }
      for (const resolve of resolvers) resolve(ok);
    }
  } finally {
    state.running = false;
    if (!state.pending) relayWriteStates.delete(key);
  }
}

function enqueueRelayWrite(
  key: string,
  write: RelayWrite,
  perform: (write: RelayWrite) => Promise<boolean>,
): Promise<boolean> {
  let state = relayWriteStates.get(key);
  if (!state) {
    state = { running: false, pending: null };
    relayWriteStates.set(key, state);
  }
  return new Promise<boolean>((resolve) => {
    if (state.running) {
      // A write is in flight: queue this one, replacing any earlier queued
      // write so only the latest value is sent. Superseded callers settle
      // with the latest write's outcome.
      if (state.pending) {
        state.pending.write = write;
        state.pending.resolvers.push(resolve);
      } else {
        state.pending = { write, resolvers: [resolve] };
      }
      return;
    }
    state.running = true;
    state.pending = { write, resolvers: [resolve] };
    void drainRelayWrites(key, state, perform);
  });
}

/**
 * Sync a project's module relay token into carapa-box's relay-token store.
 * POSTs the token when non-empty, DELETEs it otherwise. Best-effort: logs and
 * returns false on failure (never throws into the settings route). Inherited
 * children leave the shared owner's relay token untouched. Writes for the
 * same store key are serialized with latest-wins (see enqueueRelayWrite).
 */
export async function syncRelayToken(
  group: RegisteredGroup,
  scope: string,
  token: string | undefined,
): Promise<boolean> {
  if (resolveEffectiveSandbox(group).inherited) return true;
  const name = relayTokenKey(group);
  const value = token || undefined;
  const method = value ? 'POST' : 'DELETE';
  return enqueueRelayWrite(
    `${name}::${scope}`,
    { scope, method, value },
    async (write) => {
      const viaHub = await callRelayTokenTool(
        group,
        name,
        write.scope,
        write.method,
        write.value,
      );
      if (viaHub !== null) return viaHub;
      if (write.method === 'POST') {
        return callRelayTokenApi(name, write.scope, 'POST', write.value);
      }
      return callRelayTokenApi(name, write.scope, 'DELETE');
    },
  );
}

/**
 * Push a freshly-minted per-group CARAPA_BOARD_API_TOKEN into carapa-box's
 * relay-token store so the running sandbox's api-relay picks it up WITHOUT
 * restarting the sandbox.
 *
 * The relay discovers per-client tokens via `resolvePerClientToken` (cache TTL
 * + 401 self-heal via `invalidatePerClientToken`), so an in-flight agent
 * transparently retries against the new token on its next call. This is the
 * hot-swap path used at board restart: we mint a new board token because the
 * in-memory map was wiped, but we MUST NOT call `sandboxStart` here because
 * that path always `stopStack`s first and would kill every running agent.
 *
 * Returns true on success; false on any failure (network, missing admin token,
 * non-2xx). Caller decides whether to fall back to a full sandbox restart.
 *
 * The service scope is left empty (= bare board token, not a module scope).
 */
export async function syncBoardRelayToken(
  group: RegisteredGroup,
  token: string,
): Promise<boolean> {
  if (!token) {
    logger.warn(
      { group: group.folder },
      'board relay-token sync skipped — empty token',
    );
    return false;
  }
  const name = relayTokenKey(group);
  return enqueueRelayWrite(
    `${name}::`,
    { scope: '', method: 'POST', value: token },
    async (write) => {
      const viaHub = await callRelayTokenTool(
        group,
        name,
        write.scope,
        write.method,
        write.value,
      );
      if (viaHub !== null) return viaHub;
      return callRelayTokenApi(name, write.scope, 'POST', write.value);
    },
  );
}
