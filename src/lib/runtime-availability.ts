/**
 * Which catalog runtimes can run with the provider accounts that are
 * connected. A fresh install lists Direct LLM and Codex before any account
 * exists; a message to either only fails at the relay with
 * "No credentials configured for <provider>". This module decides, from the
 * latest CarapaBox provider-accounts listing, which bindings are offered.
 *
 * The decision per runtime (one catalog harness + model binding), in order:
 * 1. `PROVIDER_ACCOUNT_GATING=false`: available.
 * 2. No listing fetched since the board started: available. After one fetch
 *    the last listing stays in use while Box is unreachable.
 * 3. Local runtime: available.
 * 4. Endpoint resolved: on the api-relay host under an account route it needs
 *    that provider; any other endpoint is available.
 * 5. No endpoint, Direct harness: not available (it cannot run).
 * 6. No endpoint, CLI harness: needs the harness's `discover.account`, else
 *    `HARNESS_PROVIDER[harnessId]`; available when neither names a provider.
 * A needed provider is satisfied by any account of it, in any state: an
 * expired sign-in keeps the Kanban hold and notification, nothing is hidden.
 */
import {
  PRIVACY_LOCAL_ENDPOINT_PREFIXES,
  PROVIDER_ACCOUNT_GATING,
} from '../config.js';
import { HARNESS_PROVIDER } from '../modules/provider-usage/capacity.js';
import {
  AUTO_MODEL_ID,
  directRuntimeBaseUrl,
  getAutoCandidates,
  getChatAgents,
  getRuntimeCatalog,
  getRuntimeLocality,
  isDirectRuntime,
  setRuntimeAvailabilityProbe,
  type ChatAgentOption,
  type RuntimeCatalog,
} from './chat-agents.js';
import { runtimeChanges } from './runtime-changes.js';

/** Host of the api-relay that serves the provider-account routes. */
const RELAY_HOST = 'api-relay';

/**
 * First path segments of the relay routes that carry a provider account; each
 * is named after the provider. Other relay routes (for example `/laya`) need
 * no account.
 */
export const PROVIDER_ACCOUNT_ROUTES: readonly string[] = [
  'codex',
  'anthropic',
  'anthropic-api',
  'openai',
  'google',
  'openrouter',
  'mistral-eu',
  'mistral-vibe',
  'nvidia',
];

/** Accounts that do not serve a chat runtime: source-control integrations. */
const INTEGRATION_PROVIDERS = new Set(['gitlab', 'github']);

export interface ProviderListing {
  /** Providers with at least one account, in any state. */
  providers: ReadonlySet<string>;
  /** An account that is not project-scoped and not a source-control integration. */
  hasRuntimeAccount: boolean;
}

/** `provider` is null when the runtime cannot run at all (no endpoint). */
export interface RuntimeRequirement {
  provider: string | null;
}

/** Summarize the `accounts` of a provider-accounts listing. */
export function summarizeProviderAccounts(accounts: unknown): ProviderListing {
  const providers = new Set<string>();
  let hasRuntimeAccount = false;
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (typeof account?.provider !== 'string') continue;
    providers.add(account.provider);
    if (
      account.scope !== 'project' &&
      !INTEGRATION_PROVIDERS.has(account.provider)
    )
      hasRuntimeAccount = true;
  }
  return { providers, hasRuntimeAccount };
}

/** The provider an api-relay endpoint needs; null for any other endpoint. */
function relayAccountProvider(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    return null;
  }
  if (url.hostname !== RELAY_HOST) return null;
  const route = url.pathname.split('/').find(Boolean);
  return route && PROVIDER_ACCOUNT_ROUTES.includes(route) ? route : null;
}

/**
 * What a runtime needs before it can run (rules 3 to 6), or null when it needs
 * no provider account.
 */
export function runtimeRequirement(
  agent: ChatAgentOption,
  localPrefixes: readonly string[] = PRIVACY_LOCAL_ENDPOINT_PREFIXES,
): RuntimeRequirement | null {
  if (getRuntimeLocality(agent, localPrefixes) === 'local') return null;
  const endpoint = directRuntimeBaseUrl(agent);
  if (endpoint) {
    const provider = relayAccountProvider(endpoint);
    return provider ? { provider } : null;
  }
  if (isDirectRuntime(agent)) return { provider: null };
  const provider =
    agent.discoverAccount ??
    (agent.harnessId && Object.hasOwn(HARNESS_PROVIDER, agent.harnessId)
      ? HARNESS_PROVIDER[agent.harnessId]
      : undefined);
  return provider ? { provider } : null;
}

/**
 * The requirement that keeps a runtime from being offered (rules 1 and 2
 * applied), or null when it is available.
 */
export function unavailableRequirement(
  agent: ChatAgentOption,
  listing: ProviderListing | null,
  options: { gating?: boolean; localPrefixes?: readonly string[] } = {},
): RuntimeRequirement | null {
  if (!(options.gating ?? PROVIDER_ACCOUNT_GATING) || !listing) return null;
  const need = runtimeRequirement(agent, options.localPrefixes);
  if (!need) return null;
  return need.provider === null || !listing.providers.has(need.provider)
    ? need
    : null;
}

let currentListing: ProviderListing | null = null;
let computed: {
  agents: ChatAgentOption[];
  listing: ProviderListing | null;
  unavailable: Map<string, RuntimeRequirement>;
} | null = null;

const bindingKey = (harnessId: string, modelId: string) =>
  `${harnessId}\0${modelId}`;

/** Unavailable bindings keyed by harness and model, recomputed when the catalog or listing changed. */
function unavailableBindings(): Map<string, RuntimeRequirement> {
  const agents = getChatAgents();
  if (
    computed &&
    computed.agents === agents &&
    computed.listing === currentListing
  )
    return computed.unavailable;
  const unavailable = new Map<string, RuntimeRequirement>();
  for (const agent of agents) {
    const need = unavailableRequirement(agent, currentListing);
    if (need && agent.harnessId && agent.modelId)
      unavailable.set(bindingKey(agent.harnessId, agent.modelId), need);
  }
  computed = { agents, listing: currentListing, unavailable };
  return unavailable;
}

/** What the catalog endpoint reports about availability, Auto's derived availability included. */
const snapshotSignature = () => {
  const catalog = getRuntimeCatalogWithAvailability();
  return JSON.stringify([
    catalog.providerListingKnown,
    catalog.providerAccountConnected,
    catalog.models.map((model) =>
      model.bindings.map((binding) => [
        model.id,
        binding.harnessId,
        // Wrapped so "no endpoint" (null) differs from "available" (undefined).
        binding.needsProviderAccount === undefined
          ? false
          : [binding.needsProviderAccount],
      ]),
    ),
  ]);
};

/** What clients last learned about availability; null until the first change check. */
let publishedSignature: string | null = null;

/** Tell clients (`runtime_catalog_changed`) when the catalog endpoint's availability data changed. */
function publishIfChanged(): void {
  const signature = snapshotSignature();
  if (publishedSignature !== null && signature !== publishedSignature)
    runtimeChanges.emit('catalog');
  publishedSignature = signature;
}

// A reload can change a binding's endpoint, and so its availability, while the
// public catalog stays the same and the reload itself publishes nothing.
runtimeChanges.on('catalogReloaded', publishIfChanged);

/**
 * Record the accounts of a provider-accounts listing as the current state and
 * publish the change this makes to what the catalog endpoint reports.
 */
export function recordProviderAccounts(accounts: unknown): void {
  publishedSignature ??= snapshotSignature();
  currentListing = summarizeProviderAccounts(accounts);
  publishIfChanged();
}

type CatalogBinding = RuntimeCatalog['models'][number]['bindings'][number];
type RuntimeCatalogBinding = CatalogBinding & {
  /**
   * Present when the binding cannot run: the provider account it needs, or
   * null when it has no endpoint. Readable by every user, so it names no account.
   */
  needsProviderAccount?: string | null;
};
export interface RuntimeCatalogResponse extends Omit<RuntimeCatalog, 'models'> {
  models: Array<
    Omit<RuntimeCatalog['models'][number], 'bindings'> & {
      bindings: RuntimeCatalogBinding[];
    }
  >;
  /** A provider-accounts listing has been fetched since the board started. */
  providerListingKnown: boolean;
  /** The listing holds a runtime account (not project-scoped, not gitlab or github). */
  providerAccountConnected: boolean;
}

/** The requirement keeping a binding from running; Auto is unavailable when a tier candidate is. */
function bindingRequirement(
  harnessId: string,
  modelId: string,
): RuntimeRequirement | undefined {
  const unavailable = unavailableBindings();
  if (modelId !== AUTO_MODEL_ID)
    return unavailable.get(bindingKey(harnessId, modelId));
  // Auto may route a request to any tier candidate: one that cannot run hides it.
  for (const candidate of getAutoCandidates(harnessId)) {
    const need = unavailable.get(
      bindingKey(candidate.harnessId, candidate.modelId),
    );
    if (need) return need;
  }
  return undefined;
}

// Default resolution replaces a default whose runtime is unavailable here.
setRuntimeAvailabilityProbe({
  token: () => currentListing,
  requirement: (harnessId, modelId) =>
    bindingRequirement(harnessId, modelId) ?? null,
});

/** The runtime catalog with each unavailable binding marked. */
export function getRuntimeCatalogWithAvailability(): RuntimeCatalogResponse {
  const catalog = getRuntimeCatalog();
  return {
    ...catalog,
    models: catalog.models.map((model) => ({
      ...model,
      bindings: model.bindings.map((binding) => {
        const need = bindingRequirement(binding.harnessId, model.id);
        return need
          ? { ...binding, needsProviderAccount: need.provider }
          : binding;
      }),
    })),
    providerListingKnown: currentListing !== null,
    providerAccountConnected: currentListing?.hasRuntimeAccount ?? false,
  };
}
