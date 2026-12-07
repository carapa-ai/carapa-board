import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { RuntimePicker } from '@/components/chat/runtime-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import {
  fetchAccountRuntimeDefaults,
  fetchRuntimeCatalog,
  RuntimeDefaultsValidationError,
  saveAccountRuntimeDefaults,
  type AccountRuntimeDefaultsState,
  type RuntimeCatalog,
  type RuntimeSelection,
  type UserRuntimeDefaults,
} from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

type Role = 'chat' | 'commitMessage' | 'transcription' | 'peekFiles';
const ROLES: readonly Role[] = [
  'chat',
  'commitMessage',
  'transcription',
  'peekFiles',
];

/** Copy of the overrides without the entries the server reported as stale. */
function withoutStale(
  overrides: UserRuntimeDefaults,
  stale: string[],
): UserRuntimeDefaults {
  const next = structuredClone(overrides);
  for (const path of stale) {
    if (path === 'kanban.fallback') delete next.kanban?.fallback;
    else if (path.startsWith('kanban.stages.'))
      delete next.kanban?.stages?.[path.slice('kanban.stages.'.length)];
    else if ((ROLES as readonly string[]).includes(path))
      delete next[path as Role];
    else if (path === 'kanban') delete next.kanban;
  }
  return next;
}

/**
 * Drop empty `kanban` containers so clearing the last Kanban override leaves
 * no `{ kanban: { stages: {} } }` shell behind; that shell would otherwise
 * compare dirty against a clean baseline.
 */
function normalizeOverrides(
  overrides: UserRuntimeDefaults,
): UserRuntimeDefaults {
  const next = structuredClone(overrides);
  if (next.kanban) {
    if (next.kanban.stages && Object.keys(next.kanban.stages).length === 0)
      delete next.kanban.stages;
    if (next.kanban.fallback === undefined && !next.kanban.stages)
      delete next.kanban;
  }
  return next;
}

// Structural equality for the overrides blob (plain JSON-shaped data).
function sameOverrides(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((entry, index) => sameOverrides(entry, b[index]))
    );
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((key) => sameOverrides(aRecord[key], bRecord[key]))
    );
  }
  return false;
}

/** Quiet heading above each group of runtime rows. */
const SECTION_HEADING_CLASS =
  'text-xs font-semibold uppercase tracking-wider text-muted-foreground';

interface RuntimeDefaultsCardProps {
  /** Reports whether the defaults draft has unsaved edits. */
  onDirtyChange?: (dirty: boolean) => void;
}

export function RuntimeDefaultsCard({
  onDirtyChange,
}: RuntimeDefaultsCardProps) {
  const { t } = useTranslation('account-preferences');
  const defaults = useQuery({
    queryKey: queryKeys.accountRuntimeDefaults,
    queryFn: fetchAccountRuntimeDefaults,
  });
  const catalog = useQuery({
    queryKey: queryKeys.runtimeCatalog,
    queryFn: fetchRuntimeCatalog,
  });
  // Without loaded data the form would render empty pickers; saving from it
  // could overwrite the stored defaults.
  const loadFailed =
    (defaults.isError && !defaults.data) || (catalog.isError && !catalog.data);
  return (
    <Card data-ui="account-runtime-defaults">
      <CardContent className="p-6 space-y-6">
        <div className="space-y-1">
          <CardTitle className="text-base">
            {t('runtimeDefaults.title')}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('runtimeDefaults.description')}
          </p>
        </div>
        {loadFailed ? (
          <div
            role="alert"
            data-ui="account-runtime-defaults-load-error"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-4 text-sm"
          >
            <span className="text-destructive">
              {t('runtimeDefaults.loadError')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-ui="account-runtime-defaults-retry"
              onClick={() => {
                void defaults.refetch();
                void catalog.refetch();
              }}
            >
              {t('common:retry')}
            </Button>
          </div>
        ) : defaults.data && catalog.data ? (
          <DefaultsForm
            initial={defaults.data}
            catalog={catalog.data}
            onDirtyChange={onDirtyChange}
          />
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('runtimeDefaults.loading')}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function DefaultsForm({
  initial,
  catalog,
  onDirtyChange,
}: {
  initial: AccountRuntimeDefaultsState;
  catalog: RuntimeCatalog;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useTranslation('account-preferences');
  const client = useQueryClient();
  // Stale entries are dropped from the draft so one obsolete override cannot
  // block saving the others; they still count as dirty so saving clears them
  // from the stored defaults.
  const baseline = useMemo(
    () =>
      normalizeOverrides(
        withoutStale(initial.overrides, initial.staleOverrides),
      ),
    [initial],
  );
  const [draft, setDraft] = useState<UserRuntimeDefaults>(() =>
    normalizeOverrides(withoutStale(initial.overrides, initial.staleOverrides)),
  );
  const dirty =
    initial.staleOverrides.length > 0 || !sameOverrides(draft, baseline);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const save = useMutation({
    mutationFn: saveAccountRuntimeDefaults,
    onSuccess: (value) => {
      // Drop stale entries from the draft the same way the initial load does,
      // so the saved state reads back clean.
      setDraft(
        structuredClone(
          normalizeOverrides(
            withoutStale(value.overrides, value.staleOverrides),
          ),
        ),
      );
      client.setQueryData(queryKeys.accountRuntimeDefaults, value);
      void client.invalidateQueries({
        queryKey: queryKeys.accountRuntimeDefaults,
      });
      toast.success(t('runtimeDefaults.saved'));
    },
    onError: (error) => {
      // Validation problems render inline below; anything else gets a toast.
      if (!(error instanceof RuntimeDefaultsValidationError))
        toast.error(t('runtimeDefaults.saveError'));
    },
  });
  const setRole = (role: Role, selection: RuntimeSelection | null) =>
    setDraft((old) => {
      const next = { ...old };
      if (selection) next[role] = selection;
      else delete next[role];
      return next;
    });
  const setKanban = (
    stage: string | null,
    selection: RuntimeSelection | null,
  ) =>
    setDraft((old) => {
      const kanban = { ...old.kanban, stages: { ...old.kanban?.stages } };
      if (stage === null) {
        if (selection) kanban.fallback = selection;
        else delete kanban.fallback;
      } else if (selection) kanban.stages[stage] = selection;
      else delete kanban.stages[stage];
      return normalizeOverrides({ ...old, kanban });
    });
  const row = (
    path: string,
    label: string,
    value: RuntimeSelection | undefined,
    board: RuntimeSelection | undefined,
    change: (selection: RuntimeSelection | null) => void,
    hint?: string,
  ) => {
    const stale = initial.staleOverrides.includes(path) && !value;
    const customized = value !== undefined;
    return (
      <div
        key={path}
        data-ui="account-runtime-default-row"
        data-role={path}
        className="space-y-2 border-b py-3 last:border-b-0"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{label}</span>
            {customized ? (
              <Badge
                data-ui="account-runtime-default-custom"
                className="border-emerald-200 bg-emerald-100 px-1.5 py-0 text-[10px] text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300"
              >
                {t('runtimeDefaults.badgeCustom')}
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                data-ui="account-runtime-default-inherited"
                className="px-1.5 py-0 text-[10px]"
              >
                {t('runtimeDefaults.badgeBoardDefault')}
              </Badge>
            )}
          </div>
          {customized && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => change(null)}
            >
              {t('runtimeDefaults.clear')}
            </Button>
          )}
        </div>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        {stale && (
          <p role="alert" className="text-sm text-destructive">
            {t('runtimeDefaults.stale')}
          </p>
        )}
        {!customized && board && (
          <p className="text-xs text-muted-foreground">
            {t('runtimeDefaults.inherited', {
              harness: board.harnessId,
              model: board.modelId,
            })}
          </p>
        )}
        <RuntimePicker
          catalog={catalog}
          value={value ?? board}
          allowClear={false}
          onChange={(v) =>
            change(
              v
                ? {
                    harnessId: v.harnessId,
                    modelId: v.modelId,
                    ...(v.reasoning ? { reasoning: v.reasoning } : {}),
                  }
                : null,
            )
          }
        />
      </div>
    );
  };
  const pathLabel = (path: string) => {
    if (path === 'kanban.fallback') return t('runtimeDefaults.fallback');
    if (path.startsWith('kanban.stages.')) {
      const stage = path.slice('kanban.stages.'.length);
      return ['active', 'testing', 'review'].includes(stage)
        ? t(`runtimeDefaults.${stage}`)
        : stage;
    }
    return (ROLES as readonly string[]).includes(path)
      ? t(`runtimeDefaults.${path}`)
      : path;
  };
  const board = initial.boardDefaults;
  const stages = [
    ...new Set([
      'active',
      'testing',
      'review',
      ...Object.keys(draft.kanban?.stages ?? {}),
    ]),
  ];
  return (
    <div className="space-y-6">
      <section data-ui="account-runtime-defaults-section-chat">
        <h3 className={SECTION_HEADING_CLASS}>{t('runtimeDefaults.chat')}</h3>
        {row('chat', t('runtimeDefaults.chat'), draft.chat, board.chat, (v) =>
          setRole('chat', v),
        )}
      </section>
      <section data-ui="account-runtime-defaults-section-kanban">
        <h3 className={SECTION_HEADING_CLASS}>{t('runtimeDefaults.kanban')}</h3>
        {row(
          'kanban.fallback',
          t('runtimeDefaults.fallback'),
          draft.kanban?.fallback,
          board.kanban.fallback,
          (v) => setKanban(null, v),
        )}
        {stages.map((stage) =>
          row(
            `kanban.stages.${stage}`,
            ['active', 'testing', 'review'].includes(stage)
              ? t(`runtimeDefaults.${stage}`)
              : stage,
            draft.kanban?.stages?.[stage],
            board.kanban.stages[stage] ?? board.kanban.fallback,
            (v) => setKanban(stage, v),
          ),
        )}
      </section>
      <section data-ui="account-runtime-defaults-section-utilities">
        <h3 className={SECTION_HEADING_CLASS}>
          {t('runtimeDefaults.utilities')}
        </h3>
        {row(
          'commitMessage',
          t('runtimeDefaults.commitMessage'),
          draft.commitMessage,
          board.commitMessage,
          (v) => setRole('commitMessage', v),
          t('runtimeDefaults.hintDirect'),
        )}
        {row(
          'transcription',
          t('runtimeDefaults.transcription'),
          draft.transcription,
          board.transcription,
          (v) => setRole('transcription', v),
          t('runtimeDefaults.hintAudio'),
        )}
        {row(
          'peekFiles',
          t('runtimeDefaults.peekFiles'),
          draft.peekFiles,
          board.peekFiles,
          (v) => setRole('peekFiles', v),
          t('runtimeDefaults.hintDirect'),
        )}
      </section>
      {save.isError && (
        <div role="alert" className="space-y-1 text-sm text-destructive">
          <p>
            {save.error instanceof RuntimeDefaultsValidationError &&
            save.error.paths.length
              ? t('runtimeDefaults.invalidRoles', {
                  roles: save.error.paths.map(pathLabel).join(', '),
                })
              : t('runtimeDefaults.saveError')}
          </p>
          {save.error instanceof RuntimeDefaultsValidationError && (
            <>
              {save.error.paths.includes('transcription') && (
                <p>{t('runtimeDefaults.audioRequirement')}</p>
              )}
              {save.error.paths.some((path) =>
                ['peekFiles', 'commitMessage'].includes(path),
              ) && <p>{t('runtimeDefaults.directRequirement')}</p>}
            </>
          )}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          data-ui="account-runtime-defaults-reset"
          disabled={!dirty || save.isPending}
          onClick={() => setDraft(structuredClone(baseline))}
        >
          {t('actions.reset')}
        </Button>
        <Button
          type="button"
          data-ui="account-runtime-defaults-save"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate(draft)}
        >
          {save.isPending && <Loader2 className="mr-2 size-4 animate-spin" />}
          {t('runtimeDefaults.save')}
        </Button>
      </div>
    </div>
  );
}
