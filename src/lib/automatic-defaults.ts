/**
 * Default models that follow the connected providers. A role whose configured
 * default (file default, then admin override) cannot run because its provider
 * account is not connected resolves to a replacement instead. Nothing is
 * stored: the result is recomputed from the availability snapshot and the
 * catalog, so the configured selection applies again as soon as it can run.
 *
 * Per role, the replacement is the first candidate by:
 * 1. a runtime on the configured harness;
 * 2. otherwise harnesses in catalog order;
 * 3. inside a harness, the model its Auto tier map names for `balanced`,
 *    otherwise the first model in picker order (see `pickerRank`).
 * A candidate is an available runtime that satisfies the role's constraint.
 * Every role except `chat` and `kanban.*` also needs the configured
 * selection's harness kind (Direct or CLI). No candidate: the role keeps its
 * configured selection.
 */
import type {
  AutoTierMaps,
  ChatAgentOption,
  RuntimeCatalog,
  RuntimeDefaultPolicy,
  RuntimeSelection,
} from './chat-agents.js';

/** What a runtime needs before it can run; `provider` is null when it cannot run at all. */
export interface UnavailableRuntime {
  provider: string | null;
}

/** The requirement keeping a selection from running, or null when it is available. */
export type SelectionRequirement = (
  harnessId: string,
  modelId: string,
) => UnavailableRuntime | null;

/** A role whose configured default was replaced. */
export interface AutomaticDefault {
  /** `chat`, `observer`, `kanban.fallback`, `kanban.stages.<stage>` and so on. */
  path: string;
  configured: RuntimeSelection;
  /** The provider account the configured runtime needs; null when it cannot run at all. */
  provider: string | null;
  replacement: RuntimeSelection;
}

export interface AutomaticDefaultsInput {
  defaults: RuntimeDefaultPolicy;
  catalog: Pick<RuntimeCatalog, 'harnesses' | 'models'>;
  autoTiers: AutoTierMaps;
  /** Resolve a selection to its runtime; throws when it does not resolve. */
  resolve: (selection: RuntimeSelection) => ChatAgentOption;
  requirement: SelectionRequirement;
  /** The role's constraint (see `roleConstraintError`); null when the agent satisfies it. */
  constraint: (path: string, agent: ChatAgentOption) => string | null;
}

const OPEN_ROLES = /^(chat|kanban\.)/;

/** The role paths of a policy that hold a selection. */
function rolePaths(
  defaults: RuntimeDefaultPolicy,
): Array<[string, RuntimeSelection]> {
  const paths: Array<[string, RuntimeSelection | undefined]> = [
    ['chat', defaults.chat],
    ['kanban.fallback', defaults.kanban.fallback],
    ...Object.entries(defaults.kanban.stages).map(
      ([stage, selection]): [string, RuntimeSelection] => [
        `kanban.stages.${stage}`,
        selection,
      ],
    ),
    ['observer', defaults.observer],
    ['curator', defaults.curator],
    ['reflector', defaults.reflector],
    ['transcription', defaults.transcription],
    ['imageOcr', defaults.imageOcr],
    ['peekFiles', defaults.peekFiles],
    ['commitMessage', defaults.commitMessage],
    ['auditMemories', defaults.auditMemories],
    ['publicSafetyJudge', defaults.publicSafetyJudge],
  ];
  return paths.filter((entry): entry is [string, RuntimeSelection] =>
    Boolean(entry[1]),
  );
}

/**
 * Where the runtime picker lists a binding within its harness: the harness's
 * own default (no declared `model`) first, then discovered models, then the
 * rest in catalog order (`ui/src/components/chat/runtime-picker.tsx`).
 */
function pickerRank(
  model: Pick<RuntimeCatalog['models'][number], 'discovered'>,
  binding: { model?: string },
): number {
  if (!binding.model) return 0;
  return model.discovered ? 1 : 2;
}

/**
 * The replacement for one role, or null when the role has none. The catalog
 * is walked once per call; roles are few and the caller memoizes the result.
 */
function replacementFor(
  path: string,
  configured: RuntimeSelection,
  input: AutomaticDefaultsInput,
): RuntimeSelection | null {
  let kind: ChatAgentOption['harnessKind'];
  try {
    kind = input.resolve(configured).harnessKind;
  } catch {
    return null;
  }
  const candidates = new Map<string, Array<{ id: string; rank: number }>>();
  for (const model of input.catalog.models) {
    if (model.unavailable || model.id === 'auto') continue;
    for (const binding of model.bindings) {
      if (input.requirement(binding.harnessId, model.id)) continue;
      try {
        const agent = input.resolve({
          harnessId: binding.harnessId,
          modelId: model.id,
        });
        if (!OPEN_ROLES.test(path) && agent.harnessKind !== kind) continue;
        if (input.constraint(path, agent)) continue;
      } catch {
        continue;
      }
      const models = candidates.get(binding.harnessId) ?? [];
      models.push({ id: model.id, rank: pickerRank(model, binding) });
      candidates.set(binding.harnessId, models);
    }
  }
  const harnesses = [
    configured.harnessId,
    ...input.catalog.harnesses
      .map((harness) => harness.id)
      .filter((id) => id !== configured.harnessId),
  ];
  for (const harnessId of harnesses) {
    const entries = candidates.get(harnessId);
    if (!entries?.length) continue;
    // Array.prototype.sort is stable: catalog order breaks ties.
    const models = entries.sort((a, b) => a.rank - b.rank).map((e) => e.id);
    const balanced = input.autoTiers
      .get(harnessId)
      ?.tiers.balanced.find(
        (candidate) =>
          candidate.harnessId === harnessId &&
          models.includes(candidate.modelId),
      );
    return { harnessId, modelId: balanced?.modelId ?? models[0]! };
  }
  return null;
}

/**
 * The roles whose configured default cannot run, with their replacements.
 * Empty when everything configured can run (or availability is unknown).
 */
export function computeAutomaticDefaults(
  input: AutomaticDefaultsInput,
): AutomaticDefault[] {
  const result: AutomaticDefault[] = [];
  for (const [path, configured] of rolePaths(input.defaults)) {
    const need = input.requirement(configured.harnessId, configured.modelId);
    if (!need) continue;
    const replacement = replacementFor(path, configured, input);
    if (replacement)
      result.push({
        path,
        configured,
        provider: need.provider,
        replacement,
      });
  }
  return result;
}

/** `defaults` with each automatic replacement applied; the input is not modified. */
export function applyAutomaticDefaults(
  defaults: RuntimeDefaultPolicy,
  replaced: readonly AutomaticDefault[],
): RuntimeDefaultPolicy {
  const next = structuredClone(defaults);
  for (const { path, replacement } of replaced) {
    if (path === 'chat') next.chat = replacement;
    else if (path === 'kanban.fallback') next.kanban.fallback = replacement;
    else if (path.startsWith('kanban.stages.'))
      next.kanban.stages[path.slice('kanban.stages.'.length)] = replacement;
    else (next as unknown as Record<string, unknown>)[path] = replacement;
  }
  return next;
}

/** A role whose resolved default cannot run, with the provider it needs. */
export interface UnavailableDefault {
  /** Same role path as `AutomaticDefault.path`. */
  path: string;
  selection: RuntimeSelection;
  /** The provider account the selection needs; null when its binding has no endpoint. */
  provider: string | null;
}

/**
 * The roles of `defaults` (replacements already applied) whose selection
 * cannot run. Empty while availability is unknown or switched off.
 */
export function computeUnavailableDefaults(
  defaults: RuntimeDefaultPolicy,
  requirement: SelectionRequirement,
): UnavailableDefault[] {
  const result: UnavailableDefault[] = [];
  for (const [path, selection] of rolePaths(defaults)) {
    const need = requirement(selection.harnessId, selection.modelId);
    if (need) result.push({ path, selection, provider: need.provider });
  }
  return result;
}
