import { sha256Hex } from '../lib/hash.js';
import { z } from 'zod';
import { getSandboxClient, type SandboxClient } from '../lib/mcp-client.js';
import { isRecord } from '../lib/type-guards.js';
import { resolveEffectiveSandbox } from './effective-settings.js';
import {
  getGroupEntryByFolder,
  applyGroupUpdateInMemory,
} from '../state-manager.js';
import { updateProjectAppPublication } from '../db.js';
import { projectChanges } from '../lib/project-changes.js';
import type { RegisteredGroup, AppPublicationSettings } from '../types.js';

export const appPublicationInput = z
  .object({
    enabled: z.boolean(),
    targetPort: z
      .number()
      .int()
      .min(1024)
      .max(65535)
      .refine(
        (port) => port !== 2222,
        'The managed SSH port cannot be published as an app',
      )
      .optional(),
    hostname: z
      .string()
      .max(253)
      .trim()
      .toLowerCase()
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
        'Enter a hostname without a scheme or path',
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => !value.enabled || value.targetPort !== undefined,
    'An app port is required',
  );
export interface AppPublicationStatus {
  enabled: boolean;
  ready: boolean;
  targetPort?: number;
  hostname?: string;
  url?: string;
  ingressUrl?: string;
  host?: string;
  port?: number;
}
function appPublicationTarget(group: RegisteredGroup) {
  const effective = resolveEffectiveSandbox(group);
  return {
    stack: effective.stack,
    instance: effective.instance,
    service: effective.service,
    id: `board-${sha256Hex(group.folder).slice(0, 24)}`,
  };
}
async function command(
  client: Pick<SandboxClient, 'sandboxPublishApp'>,
  binding: AppPublicationSettings['binding'],
  action: 'status' | 'publish' | 'unpublish',
  input?: z.infer<typeof appPublicationInput>,
  aliases?: string[],
): Promise<AppPublicationStatus> {
  const result = await client.sandboxPublishApp(binding.stack, {
    instance: binding.instance,
    id: binding.id,
    action,
    service: binding.service,
    ...(action === 'publish'
      ? { targetPort: input!.targetPort, hostname: input!.hostname, aliases }
      : {}),
  });
  if (result.isError)
    throw new Error(result.stdout || 'CarapaBox app publishing failed');
  const status = JSON.parse(result.stdout);
  if (typeof status.enabled !== 'boolean' || typeof status.ready !== 'boolean')
    throw new Error('Invalid CarapaBox publication response');
  return status;
}
export async function getAppPublication(
  group: RegisteredGroup,
  client: Pick<SandboxClient, 'sandboxPublishApp'> = getSandboxClient(),
) {
  const saved = group.settings?.appPublication;
  if (!saved) return { enabled: false, ready: false };
  return command(client, saved.binding, 'status');
}

export interface AppTabUrl {
  url?: string;
  source?: 'publication' | 'sandbox';
}

/**
 * The URL the App workspace tab frames for a project: the publication `url`
 * when the publication is enabled and ready with a `url`; otherwise the `url`
 * of the `sandbox_ps(effective.instance)` entry whose `stack` and `instance`
 * equal the effective sandbox's (the stack's own host-nginx web route, present
 * only while its `nginx` service publishes port 80); otherwise none. A failed
 * or unparseable `sandbox_ps` call means "no site URL" and never fails the
 * caller.
 */
export async function getAppTabUrl(
  group: RegisteredGroup,
  publication?: AppPublicationStatus,
  client: Pick<
    SandboxClient,
    'sandboxPublishApp' | 'sandboxPs'
  > = getSandboxClient(),
): Promise<AppTabUrl> {
  const status = publication ?? (await getAppPublication(group, client));
  if (status.enabled && status.ready && status.url)
    return { url: status.url, source: 'publication' };
  const effective = resolveEffectiveSandbox(group);
  try {
    const result = await client.sandboxPs(effective.instance);
    if (result.isError) return {};
    const entries: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(entries)) return {};
    const entry = entries.find(
      (candidate: unknown) =>
        isRecord(candidate) &&
        candidate.stack === effective.stack &&
        candidate.instance === effective.instance &&
        typeof candidate.url === 'string' &&
        candidate.url.length > 0,
    );
    if (!isRecord(entry)) return {};
    return { url: entry.url as string, source: 'sandbox' };
  } catch {
    return {};
  }
}

const pending = new Map<string, Promise<unknown>>();
export async function setAppPublication(
  group: RegisteredGroup,
  raw: unknown,
  client: Pick<SandboxClient, 'sandboxPublishApp'> = getSandboxClient(),
) {
  const input = appPublicationInput.parse(raw);
  const operation = async () => {
    const current = getGroupEntryByFolder(group.folder);
    if (!current) throw new Error('Project not found');
    const previous = current.group.settings?.appPublication;
    const binding = input.enabled
      ? appPublicationTarget(current.group)
      : previous?.binding;
    if (!binding) return { enabled: false, ready: false };
    if (
      input.enabled &&
      previous?.enabled &&
      JSON.stringify(previous.binding) !== JSON.stringify(binding)
    ) {
      await command(client, previous.binding, 'unpublish');
    }
    // Persist the desired setting and binding before contacting Box. A failed
    // request remains discoverable/revocable after a connection loss or restart.
    const save = async (enabled: boolean) => {
      const saved: AppPublicationSettings = {
        ...(input.enabled ? {} : previous),
        ...input,
        enabled,
        binding,
      };
      await updateProjectAppPublication(group.folder, saved);
      const latest = getGroupEntryByFolder(group.folder);
      if (!latest) throw new Error('Project disappeared while publishing');
      const settings = { ...latest.group.settings, appPublication: saved };
      latest.group.settings = settings;
      applyGroupUpdateInMemory(latest.jid, { settings });
    };
    // Keep enabled until revocation is acknowledged so a failed disable cannot
    // allow a sandbox identity change to orphan a still-live route.
    await save(input.enabled || previous?.enabled === true);
    // The admin's proxy aliases come from project settings, never from the
    // caller, so an app can use them without claiming other projects' names.
    const result = await command(
      client,
      binding,
      input.enabled ? 'publish' : 'unpublish',
      input,
      resolveEffectiveSandbox(current.group).proxyHostnameAliases,
    );
    if (!input.enabled) await save(false);
    else projectChanges.emit('changed'); // Refresh the URL after Box acknowledges publication.
    return result;
  };
  const previous = pending.get(group.folder) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  pending.set(group.folder, next);
  try {
    return await next;
  } finally {
    if (pending.get(group.folder) === next) pending.delete(group.folder);
  }
}
