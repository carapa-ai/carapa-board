import { Select, SelectItem } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  effectiveStageDefault,
  canHaveStageAlternatives,
  variantLabel,
} from '@/lib/ab';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { confirmAction } from '@/components/confirm-dialog';
import { TabsContent } from '@/components/ui/tabs';
import { Plus, X } from 'lucide-react';
import { StageEditor } from '@/components/settings/stage-editor';
import { StageRuntimeLabel } from '@/components/settings/stage-runtime-label';
import { getEffectiveProjectStages, isStageAlternativeId } from '@/lib/stages';
import type { fetchProjectAvailableAiUsers, RuntimeCatalog } from '@/lib/api';
import type {
  Project,
  StageDefinition,
  StageMigration,
  StageOccupancy,
} from '@/types';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import {
  AppliesImmediately,
  SettingsSection,
  TAB_CONTENT_CLASS,
  type FormProps,
} from './shared';

interface BoardTabProps extends FormProps {
  project: Project | undefined;
  /** Stages are only configurable while kanban mode is enabled. */
  kanbanEnabled: boolean;
  parentId: string | null;
  draftInheritsStages: boolean;
  draftParentChanged: boolean;
  draftParentStages: StageDefinition[];
  draftEffectiveStages: StageDefinition[];
  savedEffectiveStages: StageDefinition[];
  stageOccupancy: StageOccupancy[] | undefined;
  stageOccupancyPending: boolean;
  stageOccupancyError: boolean;
  refetchStageOccupancy: () => Promise<unknown>;
  openRemovalStageId: string | undefined;
  setOpenRemovalStageId: (stageId: string | undefined) => void;
  conflictProspectiveStages: StageDefinition[] | null;
  setConflictProspectiveStages: (stages: StageDefinition[] | null) => void;
  conflictDraftInherited: boolean;
  setConflictDraftInherited: (inherited: boolean) => void;
  stageMigrations: StageMigration[];
  setStageMigrations: Dispatch<SetStateAction<StageMigration[]>>;
  runtimeCatalog: RuntimeCatalog | undefined;
  availableAiUsers: Awaited<ReturnType<typeof fetchProjectAvailableAiUsers>>;
  onStageSuffixInvalidChange: (invalid: boolean) => void;
  /** Saves the removal of this project's own stage list; rejects when refused. */
  onInheritFromParent: () => Promise<void>;
}

export function BoardTab({
  form,
  setForm,
  project,
  kanbanEnabled,
  parentId,
  draftInheritsStages,
  draftParentChanged,
  draftParentStages,
  draftEffectiveStages,
  savedEffectiveStages,
  stageOccupancy,
  stageOccupancyPending,
  stageOccupancyError,
  refetchStageOccupancy,
  openRemovalStageId,
  setOpenRemovalStageId,
  conflictProspectiveStages,
  setConflictProspectiveStages,
  conflictDraftInherited,
  setConflictDraftInherited,
  stageMigrations,
  setStageMigrations,
  runtimeCatalog,
  availableAiUsers,
  onStageSuffixInvalidChange,
  onInheritFromParent,
}: BoardTabProps) {
  const { t } = useTranslation('project-agents');
  const [inheriting, setInheriting] = useState(false);
  const [inheritError, setInheritError] = useState<string | null>(null);
  // Offered while the saved project owns a stage list that sits on a parent.
  const canInheritFromParent =
    !!project?.parentId &&
    !!project.settings?.stages?.length &&
    !draftParentChanged;

  const inheritFromParent = async () => {
    const parentStageIds = new Set(draftParentStages.map((stage) => stage.id));
    const disappearing = savedEffectiveStages.filter(
      (stage) =>
        !parentStageIds.has(stage.id) && !isStageAlternativeId(stage.id),
    );
    const confirmed = await confirmAction(
      `${t('board.stages.confirm.message')}${
        disappearing.length
          ? ` ${t('board.stages.confirm.disappearing', {
              stages: disappearing
                .map((stage) => `${stage.title} (${stage.id})`)
                .join(', '),
            })}`
          : ''
      }`,
      {
        title: t('board.stages.confirm.title'),
        confirmLabel: t('board.stages.confirm.confirm'),
      },
    );
    if (!confirmed) return;
    setInheriting(true);
    setInheritError(null);
    try {
      await onInheritFromParent();
    } catch (error) {
      setInheritError(error instanceof Error ? error.message : String(error));
    } finally {
      setInheriting(false);
    }
  };

  return (
    <TabsContent
      value="board"
      data-ui="project-settings-tab-board"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        {kanbanEnabled && (
          <SettingsSection name="stages" title={t('board.stages.title')}>
            {project?.parentId && draftInheritsStages && !draftParentChanged ? (
              <div className="space-y-4">
                <div className="rounded-md border border-border bg-muted/40 p-3">
                  <p className="text-sm font-medium">
                    {t('board.stages.inheritedTitle')}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('board.stages.inheritedHint')}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() =>
                      setForm({
                        ...form,
                        stages: getEffectiveProjectStages(project).map(
                          (stage) => ({ ...stage }),
                        ),
                      })
                    }
                  >
                    {t('board.stages.override')}
                  </Button>
                </div>
                <div className="space-y-2">
                  {draftEffectiveStages.map((stage) => {
                    const alternatives = canHaveStageAlternatives(stage)
                      ? (project.inheritedStageAlternatives?.filter((alt) =>
                          alt.id.startsWith(`${stage.id}.`),
                        ) ?? [])
                      : [];
                    const defaultSuffix = effectiveStageDefault(
                      project,
                      stage.id,
                      form.stageVariantDefaults,
                    );
                    const inherited = !Object.hasOwn(
                      form.stageVariantDefaults ?? {},
                      stage.id,
                    );
                    const setDefault = (suffix: string) =>
                      setForm((current) => ({
                        ...current,
                        stageVariantDefaults: {
                          ...current.stageVariantDefaults,
                          [stage.id]: suffix,
                        },
                      }));
                    return (
                      <div key={stage.id}>
                        <div
                          data-ui="inherited-project-stage"
                          data-stage-id={stage.id}
                          className="flex items-center gap-2 rounded-md border border-border bg-muted/20 p-2 text-sm"
                        >
                          <span
                            className="size-3 shrink-0 rounded-full"
                            style={{ backgroundColor: stage.color }}
                          />
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {stage.title}
                          </span>
                          <StageRuntimeLabel
                            selection={stage.runtimeSelection}
                            catalog={runtimeCatalog}
                          />
                          <span className="shrink-0 text-xs uppercase text-muted-foreground">
                            {stage.type}
                          </span>
                          {Object.hasOwn(
                            form.stageVariantDefaults ?? {},
                            stage.id,
                          ) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              data-ui="stage-default-reset-to-parent"
                              data-stage-id={stage.id}
                              onClick={() => {
                                const next = { ...form.stageVariantDefaults };
                                delete next[stage.id];
                                setForm((current) => ({
                                  ...current,
                                  stageVariantDefaults: next,
                                }));
                              }}
                            >
                              {t('board.stages.resetDefault')}
                            </Button>
                          )}
                        </div>
                        {alternatives.length > 0 && (
                          <div
                            data-ui="stage-alternative-base"
                            data-stage-id={stage.id}
                            className="ml-5 flex items-center gap-2 border-l px-3 py-2 text-xs"
                          >
                            <span className="flex flex-1 items-center gap-2">
                              <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                {variantLabel('a')}
                              </span>
                              <span>{stage.id}</span>
                            </span>
                            <StageRuntimeLabel
                              selection={stage.runtimeSelection}
                              catalog={runtimeCatalog}
                            />
                            {defaultSuffix === null && inherited && (
                              <span data-ui="stage-default-inherited-marker">
                                {t('board.stages.defaultInherited')}
                              </span>
                            )}
                            <label className="flex items-center gap-1">
                              <Checkbox
                                data-ui="stage-alternative-default-toggle"
                                data-stage-id={stage.id}
                                checked={defaultSuffix === null}
                                onCheckedChange={(value) => {
                                  // A stage always has a default: only checking A does anything.
                                  if (value === true) setDefault('a');
                                }}
                              />
                              {t('board.stages.default')}
                            </label>
                          </div>
                        )}
                        {alternatives.map((alt) => {
                          const suffix = alt.id.slice(stage.id.length + 1);
                          const checked = defaultSuffix === suffix;
                          return (
                            <div
                              key={alt.id}
                              data-ui="inherited-stage-alternative"
                              data-stage-id={alt.id}
                              className="ml-5 flex items-center gap-2 border-l px-3 py-2 text-xs"
                            >
                              <span className="flex-1">{alt.id}</span>
                              <StageRuntimeLabel
                                selection={alt.runtimeSelection}
                                catalog={runtimeCatalog}
                              />
                              {checked && inherited && (
                                <span data-ui="stage-default-inherited-marker">
                                  {t('board.stages.defaultInherited')}
                                </span>
                              )}
                              <label className="flex items-center gap-1">
                                <Checkbox
                                  data-ui="stage-alternative-default-toggle"
                                  data-stage-id={alt.id}
                                  checked={checked}
                                  onCheckedChange={(value) =>
                                    setDefault(value === true ? suffix : 'a')
                                  }
                                />
                                {t('board.stages.default')}
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {canInheritFromParent && (
                  <div
                    data-ui="inherit-parent-stages"
                    className="rounded-md border border-border bg-muted/40 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="text-sm font-medium">
                        {t('board.stages.ownTitle')}
                      </p>
                      <AppliesImmediately />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('board.stages.ownHint')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={inheriting}
                      onClick={() => void inheritFromParent()}
                    >
                      {t('board.stages.inherit')}
                    </Button>
                    {inheritError && (
                      <p
                        role="alert"
                        data-ui="inherit-parent-stages-error"
                        className="mt-2 text-xs text-destructive"
                      >
                        {inheritError}
                      </p>
                    )}
                  </div>
                )}
                <StageEditor
                  defaults={form.stageVariantDefaults}
                  onDefaultsChange={(defaults) =>
                    setForm((current) => ({
                      ...current,
                      stageVariantDefaults: defaults,
                    }))
                  }
                  stages={
                    draftInheritsStages
                      ? savedEffectiveStages
                      : (form.stages ?? savedEffectiveStages)
                  }
                  occupancy={stageOccupancy ?? []}
                  occupancyStatus={
                    stageOccupancyPending
                      ? 'loading'
                      : stageOccupancyError
                        ? 'error'
                        : 'ready'
                  }
                  onRetryOccupancy={() => {
                    void refetchStageOccupancy();
                  }}
                  openRemovalStageId={openRemovalStageId}
                  openRemovalPipeline={conflictProspectiveStages ?? undefined}
                  onRemovalStageConsumed={() =>
                    setOpenRemovalStageId(undefined)
                  }
                  onRemovalApplied={() => {
                    setConflictProspectiveStages(null);
                    setConflictDraftInherited(false);
                  }}
                  onRemovalCancelled={() => {
                    if (conflictProspectiveStages) {
                      setForm({
                        ...form,
                        stages: conflictDraftInherited
                          ? []
                          : conflictProspectiveStages,
                      });
                      setConflictProspectiveStages(null);
                      setConflictDraftInherited(false);
                    }
                  }}
                  resetStages={parentId ? draftParentStages : undefined}
                  resetLabel={
                    parentId
                      ? t('board.stages.resetToParent')
                      : t('board.stages.reset')
                  }
                  stageMigrations={stageMigrations}
                  onStageMigrationsChange={setStageMigrations}
                  runtimeCatalog={runtimeCatalog}
                  availableAiUsers={availableAiUsers}
                  onSuffixInvalidChange={onStageSuffixInvalidChange}
                  onChange={(stages: StageDefinition[]) => {
                    const inheritedTarget =
                      conflictProspectiveStages ?? draftParentStages;
                    // Compare base stages only: alternatives are run config and
                    // must not turn an unchanged inherited pipeline into a copy.
                    const rowStages = stages.filter(
                      (stage) => !isStageAlternativeId(stage.id),
                    );
                    const shouldKeepInherited =
                      (conflictDraftInherited || draftParentChanged) &&
                      rowStages.length === inheritedTarget.length &&
                      rowStages.every(
                        (stage, index) =>
                          stage.id === inheritedTarget[index]?.id,
                      );
                    setForm((current) => ({
                      ...current,
                      stages: shouldKeepInherited ? [] : stages,
                    }));
                    setStageMigrations((migrations) =>
                      migrations.filter(
                        (migration) =>
                          !stages.some(
                            (stage) => stage.id === migration.sourceStageId,
                          ) &&
                          stages.some(
                            (stage) =>
                              stage.id === migration.destinationStageId,
                          ),
                      ),
                    );
                  }}
                />
              </div>
            )}
          </SettingsSection>
        )}

        <SettingsSection
          name="custom-values"
          title={t('board.customValues.title')}
          description={
            <Trans
              i18nKey="board.customValues.description"
              ns="project-agents"
              components={{ code: <code /> }}
            />
          }
        >
          <div className="space-y-2">
            {(form.custom_values ?? []).map((cv, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  placeholder={t('board.customValues.keyPlaceholder')}
                  className="flex-1"
                  value={cv.key}
                  onChange={(e) => {
                    const updated = [...(form.custom_values ?? [])];
                    updated[i] = { ...updated[i], key: e.target.value };
                    setForm({ ...form, custom_values: updated });
                  }}
                />
                <Input
                  placeholder={t('board.customValues.labelPlaceholder')}
                  className="flex-1"
                  value={cv.label ?? ''}
                  onChange={(e) => {
                    const updated = [...(form.custom_values ?? [])];
                    updated[i] = {
                      ...updated[i],
                      label: e.target.value || undefined,
                    };
                    setForm({ ...form, custom_values: updated });
                  }}
                />
                <Select
                  aria-label={t('board.customValues.typeAria')}
                  value={cv.type ?? 'text'}
                  onValueChange={(nextValue) => {
                    const updated = [...(form.custom_values ?? [])];
                    updated[i] = {
                      ...updated[i],
                      type: nextValue as 'text' | 'number',
                    };
                    setForm({ ...form, custom_values: updated });
                  }}
                >
                  <SelectItem value="text">
                    {t('board.customValues.types.text')}
                  </SelectItem>
                  <SelectItem value="number">
                    {t('board.customValues.types.number')}
                  </SelectItem>
                </Select>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={
                    cv.key
                      ? t('board.customValues.removeAria', { key: cv.key })
                      : t('board.customValues.removeAriaUnnamed')
                  }
                  className="flex-shrink-0"
                  onClick={() => {
                    const updated = (form.custom_values ?? []).filter(
                      (_, j) => j !== i,
                    );
                    setForm({
                      ...form,
                      custom_values: updated,
                    });
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setForm({
                  ...form,
                  custom_values: [
                    ...(form.custom_values ?? []),
                    { key: '', type: 'text' },
                  ],
                })
              }
            >
              <Plus className="size-3.5 mr-1" />
              {t('board.customValues.add')}
            </Button>
          </div>

          <div className="border-t border-border pt-4 space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-card-template"
            >
              {t('board.cardTemplate.label')}
            </label>
            <Textarea
              id="settings-card-template"
              placeholder="<b>{{score}}</b>/10 — {{summary}}" // i18n-ignore: sample template code
              value={form.cardTemplate ?? ''}
              onChange={(e) =>
                setForm({ ...form, cardTemplate: e.target.value })
              }
              rows={3}
            />
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="board.cardTemplate.hint"
                ns="project-agents"
                values={{ placeholder: '{{key}}' }}
                components={{ code: <code /> }}
              />
            </p>
          </div>
        </SettingsSection>
      </div>
    </TabsContent>
  );
}
