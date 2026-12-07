import type { RuntimeCatalog, RuntimeSelection } from '@/lib/api';

type CatalogBinding = RuntimeCatalog['models'][number]['bindings'][number];

/** The server marks a binding with `needsProviderAccount` when it cannot run. */
export const isBindingUnavailable = (binding: CatalogBinding): boolean =>
  binding.needsProviderAccount !== undefined;

/**
 * Why the selection's binding cannot run: the provider id of the account it
 * needs, or null when it has no endpoint. Undefined when it can run or the
 * catalog does not list it.
 */
export const selectionNeedsProviderAccount = (
  catalog: RuntimeCatalog,
  selection: Pick<RuntimeSelection, 'harnessId' | 'modelId'>,
): string | null | undefined =>
  catalog.models
    .find((model) => model.id === selection.modelId)
    ?.bindings.find((binding) => binding.harnessId === selection.harnessId)
    ?.needsProviderAccount;

/** True when the catalog lists the selection's binding and it cannot run. */
export const isSelectionUnavailable = (
  catalog: RuntimeCatalog,
  selection: Pick<RuntimeSelection, 'harnessId' | 'modelId'>,
): boolean => selectionNeedsProviderAccount(catalog, selection) !== undefined;

/**
 * True when the runtime a submission would run on cannot run: its runtime
 * selection when it carries one, otherwise the binding behind its agent command.
 */
export function isSubmissionRuntimeUnavailable(
  catalog: RuntimeCatalog,
  selection: Pick<RuntimeSelection, 'harnessId' | 'modelId'> | null | undefined,
  agentCmd: string | undefined,
): boolean {
  if (selection) return isSelectionUnavailable(catalog, selection);
  return (
    !!agentCmd &&
    catalog.models.some((model) =>
      model.bindings.some(
        (binding) =>
          binding.runtimeId === agentCmd && isBindingUnavailable(binding),
      ),
    )
  );
}

/**
 * Drop bindings whose provider account is not connected, and the models and
 * harnesses left without a binding. `keep` stays listed so a stored selection
 * remains visible. A catalog with nothing unavailable is returned unchanged.
 */
export function restrictCatalogToAvailable(
  catalog: RuntimeCatalog | undefined,
  keep?: Pick<RuntimeSelection, 'harnessId' | 'modelId'> | null,
): RuntimeCatalog | undefined {
  if (
    !catalog ||
    !catalog.models.some((model) => model.bindings.some(isBindingUnavailable))
  )
    return catalog;
  const kept = (harnessId: string, modelId: string) =>
    keep?.harnessId === harnessId && keep.modelId === modelId;
  const models = catalog.models
    .map((model) => ({
      ...model,
      bindings: model.bindings.filter(
        (binding) =>
          !isBindingUnavailable(binding) || kept(binding.harnessId, model.id),
      ),
    }))
    .filter((model) => model.bindings.length > 0);
  const harnessIds = new Set(
    models.flatMap((model) => model.bindings.map((item) => item.harnessId)),
  );
  return {
    ...catalog,
    harnesses: catalog.harnesses.filter((item) => harnessIds.has(item.id)),
    models,
    presets: catalog.presets.filter(
      (item) =>
        !isSelectionUnavailable(catalog, item.selection) ||
        kept(item.selection.harnessId, item.selection.modelId),
    ),
  };
}

/**
 * True when a provider listing is known and no catalog runtime can run, so
 * the chat shows the welcome panel instead of the composer.
 */
export function noRuntimeAvailable(catalog: RuntimeCatalog | undefined) {
  return (
    !!catalog?.providerListingKnown &&
    !catalog.models.some((model) =>
      model.bindings.some((binding) => !isBindingUnavailable(binding)),
    )
  );
}

/**
 * The first of `preferred` (in priority order) whose binding is in the catalog
 * and can run; otherwise the first available runtime in picker order (harness
 * order, then catalog model order); null when none can run.
 */
export function pickAvailableSelection(
  catalog: RuntimeCatalog,
  preferred: RuntimeSelection[],
): RuntimeSelection | null {
  const runs = (selection: RuntimeSelection) =>
    catalog.models
      .find((model) => model.id === selection.modelId)
      ?.bindings.some(
        (binding) =>
          binding.harnessId === selection.harnessId &&
          !isBindingUnavailable(binding),
      );
  const match = preferred.find(runs);
  if (match) return match;
  for (const harness of catalog.harnesses) {
    const model = catalog.models.find((item) =>
      item.bindings.some(
        (candidate) =>
          candidate.harnessId === harness.id &&
          !isBindingUnavailable(candidate),
      ),
    );
    if (model) return { harnessId: harness.id, modelId: model.id };
  }
  return null;
}
