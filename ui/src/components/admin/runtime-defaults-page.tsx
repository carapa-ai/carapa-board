import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { RuntimePicker } from '@/components/chat/runtime-picker';
import { useRuntimePickerLabels } from '@/components/board/runtime-picker-labels';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  fetchRuntimeCatalog,
  fetchRuntimeDefaults,
  RuntimeDefaultsValidationError,
  saveRuntimeDefaults,
  type RuntimeCatalog,
  type RuntimeDefaultsState,
  type RuntimeDefaultOverrides,
  type RuntimeSelection,
} from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

const roles = [
  'observer',
  'curator',
  'reflector',
  'transcription',
  'imageOcr',
  'peekFiles',
  'commitMessage',
  'auditMemories',
  'publicSafetyJudge',
] as const;
type Role = 'chat' | (typeof roles)[number];

export function RuntimeDefaultsPage() {
  const { t } = useTranslation('admin');
  const state = useQuery({
    queryKey: queryKeys.admin.runtimeDefaults,
    queryFn: fetchRuntimeDefaults,
  });
  const catalog = useQuery({
    queryKey: queryKeys.runtimeCatalog,
    queryFn: fetchRuntimeCatalog,
  });
  if (state.isError || catalog.isError)
    return (
      <p role="alert" className="p-4">
        {t('runtimeDefaults.loadError')}
      </p>
    );
  if (!state.data || !catalog.data)
    return <p className="p-4">{t('runtimeDefaults.loading')}</p>;
  return (
    <RuntimeDefaultsForm
      initial={state.data}
      catalog={catalog.data}
      refreshing={state.isFetching}
    />
  );
}

function RuntimeDefaultsForm({
  initial,
  catalog,
  refreshing,
}: {
  initial: RuntimeDefaultsState;
  catalog: RuntimeCatalog;
  refreshing: boolean;
}) {
  const { t } = useTranslation('admin');
  const labels = useRuntimePickerLabels();
  const client = useQueryClient();
  const [draft, setDraft] = useState<RuntimeDefaultOverrides>(() =>
    structuredClone(initial.overrides),
  );
  const [stage, setStage] = useState('');
  const [addedStages, setAddedStages] = useState<string[]>([]);
  const [saved, setSaved] = useState(initial);
  const previous = useRef(initial);
  useEffect(() => {
    const old = previous.current;
    if (old === initial) return;
    previous.current = initial;
    setSaved(initial);
    setDraft((draft) => {
      const next = structuredClone(initial.overrides);
      const changed = (a: unknown, b: unknown) =>
        JSON.stringify(a) !== JSON.stringify(b);
      for (const role of ['chat', ...roles] as const) {
        if (changed(draft[role], old.overrides[role])) {
          if (draft[role]) next[role] = draft[role];
          else delete next[role];
        }
      }
      if (changed(draft.kanban?.fallback, old.overrides.kanban?.fallback)) {
        next.kanban ??= {};
        if (draft.kanban?.fallback)
          next.kanban.fallback = draft.kanban.fallback;
        else delete next.kanban.fallback;
      }
      const stages = new Set([
        ...Object.keys(old.overrides.kanban?.stages ?? {}),
        ...Object.keys(draft.kanban?.stages ?? {}),
      ]);
      for (const stage of stages) {
        const value = draft.kanban?.stages?.[stage];
        if (!changed(value, old.overrides.kanban?.stages?.[stage])) continue;
        next.kanban ??= {};
        next.kanban.stages ??= {};
        if (value) next.kanban.stages[stage] = value;
        else delete next.kanban.stages[stage];
      }
      return next;
    });
  }, [initial]);
  const save = useMutation({
    mutationFn: saveRuntimeDefaults,
    onSuccess: (next) => {
      const cached = client.setQueryData<RuntimeDefaultsState>(
        queryKeys.admin.runtimeDefaults,
        next,
      )!;
      previous.current = cached;
      setSaved(cached);
      setDraft(structuredClone(cached.overrides));
      void client.invalidateQueries({ queryKey: queryKeys.runtimeCatalog });
    },
  });
  const config = saved.configDefaults;
  const pathLabel = (path: string) => {
    if (path === 'chat') return t('runtimeDefaults.chat');
    if (path === 'kanban.fallback')
      return `${t('runtimeDefaults.kanban')}: ${t('runtimeDefaults.fallback')}`;
    if (path.startsWith('kanban.stages.'))
      return `${t('runtimeDefaults.kanban')}: ${path.slice('kanban.stages.'.length)}`;
    if ((roles as readonly string[]).includes(path))
      return t(`runtimeDefaults.roles.${path}`);
    return path;
  };
  const setRole = (role: Role, selection: RuntimeSelection | null) =>
    setDraft((old) => {
      const next = { ...old };
      if (selection) next[role] = selection;
      else delete next[role];
      return next;
    });
  const setKanban = (key: string | null, selection: RuntimeSelection | null) =>
    setDraft((old) => {
      const kanban = { ...old.kanban, stages: { ...old.kanban?.stages } };
      if (key === null) {
        if (selection) kanban.fallback = selection;
        else delete kanban.fallback;
      } else if (selection) kanban.stages[key] = selection;
      else delete kanban.stages[key];
      return { ...old, kanban };
    });
  const row = (
    path: string,
    label: string,
    override: RuntimeSelection | undefined,
    fallback: RuntimeSelection | undefined,
    change: (value: RuntimeSelection | null) => void,
  ) => {
    const stored = path.startsWith('kanban.stages.')
      ? saved.overrides.kanban?.stages?.[path.slice('kanban.stages.'.length)]
      : path === 'kanban.fallback'
        ? saved.overrides.kanban?.fallback
        : saved.overrides[path as Role];
    const stale =
      saved.staleOverrides.includes(path) &&
      JSON.stringify(stored) === JSON.stringify(override);
    // The role runs on a replacement while its configured runtime's provider is not connected.
    const configured = override && !stale ? override : fallback;
    const matches = (item: { configured: RuntimeSelection }) =>
      configured?.harnessId === item.configured.harnessId &&
      configured.modelId === item.configured.modelId;
    const automatic = saved.automaticDefaults.find(
      (item) => item.path === path && matches(item),
    );
    // A stage without its own default inherits the fallback's replacement.
    const shown =
      automatic ??
      (path.startsWith('kanban.stages.')
        ? saved.automaticDefaults.find(
            (item) => item.path === 'kanban.fallback' && matches(item),
          )
        : undefined);
    // Only a role that was not replaced can still be unable to run.
    const paused = automatic
      ? undefined
      : saved.unavailableDefaults.find(
          (item) =>
            item.path === path &&
            configured?.harnessId === item.selection.harnessId &&
            configured.modelId === item.selection.modelId,
        );
    const select = (value: RuntimeSelection | null) =>
      change(
        value
          ? {
              harnessId: value.harnessId,
              modelId: value.modelId,
              ...(value.reasoning ? { reasoning: value.reasoning } : {}),
            }
          : null,
      );
    return (
      <div
        data-ui="runtime-default-row"
        data-role={path}
        key={path}
        className="space-y-2 border-b py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-medium">{label}</span>{' '}
            <span className="text-xs text-muted-foreground">
              {override
                ? t('runtimeDefaults.override')
                : t('runtimeDefaults.config')}
            </span>{' '}
            {stale && override && (
              <span className="text-xs text-destructive">
                {t('runtimeDefaults.stale')}
              </span>
            )}
            {automatic && (
              <span
                data-ui="runtime-default-automatic"
                className="text-xs text-amber-700 dark:text-amber-400"
              >
                {automatic.provider
                  ? t('runtimeDefaults.automatic', {
                      provider: automatic.provider,
                    })
                  : t('runtimeDefaults.automaticNoEndpoint')}
              </span>
            )}
            {paused && (
              <span
                data-ui="runtime-default-paused"
                className="text-xs text-amber-700 dark:text-amber-400"
              >
                {paused.provider
                  ? t('runtimeDefaults.paused', { provider: paused.provider })
                  : t('runtimeDefaults.pausedNoEndpoint')}
              </span>
            )}
          </div>
          {override ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => change(null)}
            >
              {t('runtimeDefaults.reset')}
            </Button>
          ) : fallback ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => select(shown?.replacement ?? fallback)}
            >
              {t('runtimeDefaults.setOverride')}
            </Button>
          ) : null}
        </div>
        <RuntimePicker
          catalog={catalog}
          value={shown?.replacement ?? configured}
          allowClear={false}
          onChange={select}
          {...labels}
        />
      </div>
    );
  };
  const stages = [
    ...new Set([
      'active',
      'testing',
      'review',
      ...Object.keys(config.kanban.stages),
      ...Object.keys(draft.kanban?.stages ?? {}),
      ...addedStages,
    ]),
  ];
  return (
    <div data-ui="runtime-defaults" className="space-y-5 p-4">
      <section data-ui="runtime-defaults-chat">
        <h2 className="font-semibold">{t('runtimeDefaults.chat')}</h2>
        {row('chat', t('runtimeDefaults.chat'), draft.chat, config.chat, (v) =>
          setRole('chat', v),
        )}
      </section>
      <section data-ui="runtime-defaults-kanban">
        <h2 className="font-semibold">{t('runtimeDefaults.kanban')}</h2>
        {row(
          'kanban.fallback',
          t('runtimeDefaults.fallback'),
          draft.kanban?.fallback,
          config.kanban.fallback,
          (v) => setKanban(null, v),
        )}
        {stages.map((id) =>
          row(
            `kanban.stages.${id}`,
            id,
            draft.kanban?.stages?.[id],
            config.kanban.stages[id] ??
              draft.kanban?.fallback ??
              config.kanban.fallback,
            (v) => {
              setKanban(id, v);
              if (!v) setAddedStages((old) => old.filter((x) => x !== id));
            },
          ),
        )}
        <div className="flex flex-wrap gap-2 pt-3">
          <Input
            className="max-w-xs"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
            placeholder={t('runtimeDefaults.stagePlaceholder')}
            aria-label={t('runtimeDefaults.stagePlaceholder')}
          />
          <Button
            type="button"
            variant="outline"
            disabled={
              !/^[a-z][a-z0-9_]*$/.test(stage) || stages.includes(stage)
            }
            onClick={() => {
              setAddedStages((old) => [...old, stage]);
              const fallback = draft.kanban?.fallback ?? config.kanban.fallback;
              setKanban(stage, {
                harnessId: fallback.harnessId,
                modelId: fallback.modelId,
                ...(fallback.reasoning
                  ? { reasoning: fallback.reasoning }
                  : {}),
              });
              setStage('');
            }}
          >
            {t('runtimeDefaults.addStage')}
          </Button>
        </div>
      </section>
      <section data-ui="runtime-defaults-auxiliary">
        <h2 className="font-semibold">{t('runtimeDefaults.auxiliary')}</h2>
        {roles.map((role) =>
          row(
            role,
            t(`runtimeDefaults.roles.${role}`),
            draft[role],
            config[role],
            (v) => setRole(role, v),
          ),
        )}
      </section>
      <p className="text-sm text-muted-foreground">
        {t('runtimeDefaults.constraints')}
      </p>
      {save.error && (
        <div role="alert" className="space-y-1 text-destructive">
          <p>
            {save.error instanceof RuntimeDefaultsValidationError
              ? save.error.paths.length
                ? t('runtimeDefaults.invalidRoles', {
                    roles: save.error.paths.map(pathLabel).join(', '),
                  })
                : t('runtimeDefaults.invalidSelection')
              : t('runtimeDefaults.saveError')}
          </p>
          {save.error instanceof RuntimeDefaultsValidationError && (
            <>
              {save.error.paths.includes('transcription') && (
                <p>{t('runtimeDefaults.audioRequirement')}</p>
              )}
              {save.error.paths.includes('imageOcr') && (
                <p>{t('runtimeDefaults.imageRequirement')}</p>
              )}
              {save.error.paths.some((path) =>
                ['peekFiles', 'commitMessage', 'publicSafetyJudge'].includes(
                  path,
                ),
              ) && <p>{t('runtimeDefaults.directRequirement')}</p>}
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => save.mutate(draft)}
          disabled={save.isPending || refreshing || saved !== initial}
        >
          {t('runtimeDefaults.save')}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setDraft({});
            setAddedStages([]);
          }}
          disabled={save.isPending}
        >
          {t('runtimeDefaults.resetAll')}
        </Button>
      </div>
    </div>
  );
}
