/**
 * Name why a run's sandbox went away. Box records each container's last death
 * as `lastExit` on its `sandbox_ps` service entry (in memory only, so it may
 * be missing after a Box restart); this turns it into the error text for a run
 * whose directory disappeared.
 */

import { withTimeout } from '../lib/async.js';
import type { SandboxClient } from '../lib/mcp-client.js';
import { isRecord } from '../lib/type-guards.js';
import { SANDBOX_OOM_MESSAGE_PREFIX } from '../modules/kanban/failure-class.js';

/** The lookup is a courtesy: never let it hold up a failing run for longer. */
export const SANDBOX_DEATH_LOOKUP_TIMEOUT_MS = 3_000;

export interface LostSandboxTarget {
  stack: string;
  service: string;
  instance: string;
  /** Epoch ms when this run started; an earlier death is not its cause. */
  runStartedAt: number;
}

interface LastExit {
  at: number;
  exitCode: number | null;
  oomKilled: boolean;
}

function parseLastExit(value: unknown): LastExit | null {
  if (!isRecord(value) || typeof value.at !== 'string') return null;
  const at = Date.parse(value.at);
  if (Number.isNaN(at)) return null;
  return {
    at,
    exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
    oomKilled: value.oomKilled === true,
  };
}

/** `lastExit` of the target's agent service in a `sandbox_ps` response. */
function findLastExit(raw: string, target: LostSandboxTarget): LastExit | null {
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    if (!isRecord(entry) || entry.instance !== target.instance) continue;
    if ((entry.stack ?? entry.name) !== target.stack) continue;
    if (!Array.isArray(entry.services)) continue;
    for (const svc of entry.services) {
      if (!isRecord(svc) || svc.service !== target.service) continue;
      return parseLastExit(svc.lastExit);
    }
  }
  return null;
}

function clockTime(at: number): string {
  return `${new Date(at).toISOString().slice(11, 19)} UTC`;
}

/**
 * The cause of a lost run directory, in plain words, or `null` when Box has no
 * death recorded inside the run's lifetime or cannot be asked. Never throws.
 */
export async function describeSandboxDeath(
  client: Pick<SandboxClient, 'sandboxPs'>,
  target: LostSandboxTarget,
): Promise<string | null> {
  try {
    const ps = await withTimeout(
      client.sandboxPs(target.instance),
      SANDBOX_DEATH_LOOKUP_TIMEOUT_MS,
    );
    if (ps.isError) return null;
    const exit = findLastExit(ps.stdout, target);
    if (!exit || exit.at < target.runStartedAt) return null;
    const time = clockTime(exit.at);
    if (exit.oomKilled) {
      return (
        `${SANDBOX_OOM_MESSAGE_PREFIX} at ${time}; the run directory was lost ` +
        'when it restarted. A command in this run probably used too much memory.'
      );
    }
    const code = exit.exitCode === null ? '' : ` (exit code ${exit.exitCode})`;
    return `Sandbox container stopped${code} at ${time} and restarted; the run directory was lost.`;
  } catch {
    return null;
  }
}
