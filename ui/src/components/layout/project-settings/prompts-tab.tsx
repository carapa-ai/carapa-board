import { useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { TabsContent } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import {
  Plus,
  X,
  Loader2,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { regenerateProjectPrompt } from '@/lib/api';
import type { ChatModeDefinition } from '@/types';
import {
  AppliesImmediately,
  SettingsSection,
  TAB_CONTENT_CLASS,
  type FormProps,
} from './shared';
import {
  chatModeIdError,
  isValidChatModeId,
  isValidChatModeLabel,
  serializeChatModePrompts,
} from './chat-mode-validation';

const DEFAULT_CHAT_MODE_OPTIONS: ChatModeDefinition[] = [
  { id: 'ask', label: 'Ask' },
  { id: 'plan', label: 'Plan' },
  { id: 'code', label: 'Code' },
  { id: 'debug', label: 'Debug' },
];

interface PromptsTabProps extends FormProps {
  project_id: string | null;
  savedProjectIsParent: boolean;
  savedProjectUsesRepositoryPrompt: boolean;
  regenerating: boolean;
  setRegenerating: (regenerating: boolean) => void;
}

export function PromptsTab({
  form,
  setForm,
  project_id,
  savedProjectIsParent,
  savedProjectUsesRepositoryPrompt,
  regenerating,
  setRegenerating,
}: PromptsTabProps) {
  const { t } = useTranslation('project-agents');
  const chatModes = form.chatModes?.length
    ? form.chatModes
    : DEFAULT_CHAT_MODE_OPTIONS;
  const modeIdError = chatModeIdError(form.chatModes);
  // Each row owns its prompt by position, independent of its (possibly empty
  // or duplicated) id while being edited. form.chatModePrompts is re-serialized
  // under the final ids on every edit. If the form was replaced from outside
  // (project load/reset, or the empty list falling back to the default modes),
  // the remembered rows no longer match it and are re-derived from
  // form.chatModePrompts.
  const ownedRef = useRef<{
    modes: ChatModeDefinition[];
    prompts: Record<string, string> | undefined;
    rows: (string | undefined)[];
  } | null>(null);
  const owned = ownedRef.current;
  const rowPrompts =
    owned && owned.modes === chatModes && owned.prompts === form.chatModePrompts
      ? owned.rows
      : chatModes.map((m) => form.chatModePrompts?.[m.id]);
  // Collapsed by default; a row opens when the user expands it, adds a mode,
  // or when the row is invalid. `committedModesRef` lets an outside form
  // replacement (project load/reset) restart the collapsed state without
  // letting our own commits reset it.
  const committedModesRef = useRef<ChatModeDefinition[] | null>(null);
  const lastModesRef = useRef(chatModes);
  const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
  if (lastModesRef.current !== chatModes) {
    const replacedFromOutside = committedModesRef.current !== chatModes;
    lastModesRef.current = chatModes;
    if (replacedFromOutside) setExpandedRows(new Set());
  }
  const commit = (
    modes: ChatModeDefinition[],
    rows: (string | undefined)[],
  ) => {
    const prompts = serializeChatModePrompts(modes, rows);
    ownedRef.current = { modes, prompts, rows };
    committedModesRef.current = modes;
    setForm({ ...form, chatModes: modes, chatModePrompts: prompts });
  };
  const rowInvalid = (idx: number, mode: ChatModeDefinition) =>
    !isValidChatModeId(mode.id) ||
    chatModes.some((m, i) => i !== idx && m.id === mode.id) ||
    !isValidChatModeLabel(mode.label);
  const isRowExpanded = (idx: number) =>
    expandedRows.has(idx) || rowInvalid(idx, chatModes[idx]);
  const toggleRow = (idx: number) =>
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  const removeRow = (idx: number) =>
    setExpandedRows((prev) => {
      const next = new Set<number>();
      prev.forEach((i) => {
        if (i < idx) next.add(i);
        else if (i > idx) next.add(i - 1);
      });
      return next;
    });

  return (
    <TabsContent
      value="prompts"
      data-ui="project-settings-tab-prompts"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        {savedProjectIsParent && project_id && (
          <div
            data-ui="project-prompt-regeneration"
            className="rounded-md border bg-muted/30 p-3"
          >
            <div className="space-y-2">
              <div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 className="text-sm font-semibold">
                    {t('prompts.regenerate.title')}
                  </h3>
                  <AppliesImmediately />
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  <Trans
                    i18nKey="prompts.regenerate.hint"
                    ns="project-agents"
                    components={{ code: <code /> }}
                  />
                </p>
              </div>
              {savedProjectUsesRepositoryPrompt ? (
                <p className="text-xs text-muted-foreground">
                  {t('prompts.regenerate.repositoryBacked')}
                </p>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={regenerating}
                  onClick={async () => {
                    setRegenerating(true);
                    try {
                      await regenerateProjectPrompt(project_id);
                      toast.success(t('prompts.regenerate.success'));
                    } catch (err: any) {
                      toast.error(
                        t('prompts.regenerate.failed', {
                          message: err.message,
                        }),
                      );
                    } finally {
                      setRegenerating(false);
                    }
                  }}
                >
                  {regenerating ? (
                    <Loader2 className="h-3 w-3 animate-spin mr-1" />
                  ) : (
                    <RefreshCw className="h-3 w-3 mr-1" />
                  )}
                  {t('prompts.regenerate.button')}
                </Button>
              )}
            </div>
          </div>
        )}
        <SettingsSection
          name="agent-prompts"
          title={t('prompts.agentPrompts.title')}
        >
          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-worker-prompt"
            >
              {t('prompts.agentPrompts.worker')}
            </label>
            <Textarea
              id="settings-worker-prompt"
              placeholder={t('prompts.agentPrompts.workerPlaceholder')}
              value={form.workerPrompt ?? ''}
              onChange={(e) =>
                setForm({ ...form, workerPrompt: e.target.value })
              }
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              {t('prompts.agentPrompts.workerHint')}
            </p>
          </div>

          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-system-prompt"
            >
              {t('prompts.agentPrompts.system')}
            </label>
            <Textarea
              id="settings-system-prompt"
              placeholder={t('prompts.agentPrompts.systemPlaceholder')}
              value={form.systemPrompt ?? ''}
              onChange={(e) =>
                setForm({ ...form, systemPrompt: e.target.value })
              }
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="prompts.agentPrompts.systemHint"
                ns="project-agents"
                components={{ code: <code /> }}
              />
            </p>
          </div>
        </SettingsSection>

        <SettingsSection
          name="chat-modes"
          title={t('prompts.chatModes.title')}
          description={
            <Trans
              i18nKey="prompts.chatModes.description"
              ns="project-agents"
              components={{ code: <code /> }}
            />
          }
        >
          {chatModes.map((mode, idx) => {
            const expanded = isRowExpanded(idx);
            const invalid = rowInvalid(idx, mode);
            const hasCustomPrompt = Boolean(rowPrompts[idx]);
            const name = mode.label || mode.id;
            return (
              <div
                key={idx}
                data-ui="chat-mode-row"
                className="rounded-md border border-border"
              >
                <div className="flex items-center gap-2 px-3 py-2">
                  <button
                    type="button"
                    data-ui="chat-mode-toggle"
                    aria-expanded={expanded}
                    aria-label={t('prompts.chatModes.toggleAria', { name })}
                    onClick={() => toggleRow(idx)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {expanded ? (
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 truncate text-sm font-medium">
                      {mode.label || mode.id}
                    </span>
                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                      {mode.id}
                    </span>
                    {hasCustomPrompt && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {t('prompts.chatModes.customPrompt')}
                      </span>
                    )}
                    {invalid && (
                      <span
                        data-ui="chat-mode-invalid-cue"
                        className="shrink-0 text-xs text-destructive"
                      >
                        {t('prompts.chatModes.invalidCue')}
                      </span>
                    )}
                  </button>
                  <Tooltip content={t('prompts.chatModes.remove')}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0"
                      onClick={() => {
                        removeRow(idx);
                        commit(
                          chatModes
                            .filter((_, i) => i !== idx)
                            .map((m) => ({ ...m })),
                          rowPrompts.filter((_, i) => i !== idx),
                        );
                      }}
                      aria-label={t('prompts.chatModes.removeAria', {
                        name,
                      })}
                    >
                      <X className="size-4" />
                    </Button>
                  </Tooltip>
                </div>
                {expanded && (
                  <div
                    data-ui="chat-mode-editor"
                    className="space-y-2 border-t border-border px-3 py-3"
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Input
                        placeholder={t('prompts.chatModes.idPlaceholder')}
                        aria-label={t('prompts.chatModes.idAria', { name })}
                        aria-invalid={
                          !isValidChatModeId(mode.id) ||
                          chatModes.some(
                            (m, i) => i !== idx && m.id === mode.id,
                          )
                            ? true
                            : undefined
                        }
                        value={mode.id}
                        onChange={(e) => {
                          const nextId = e.target.value
                            .toLowerCase()
                            .replace(/[^a-z0-9_-]/g, '');
                          commit(
                            chatModes.map((m, i) =>
                              i === idx ? { ...m, id: nextId } : { ...m },
                            ),
                            rowPrompts,
                          );
                        }}
                      />
                      <Input
                        placeholder={t('prompts.chatModes.labelPlaceholder')}
                        aria-label={t('prompts.chatModes.labelAria', { name })}
                        aria-invalid={
                          isValidChatModeLabel(mode.label) ? undefined : true
                        }
                        value={mode.label}
                        onChange={(e) => {
                          commit(
                            chatModes.map((m, i) =>
                              i === idx
                                ? { ...m, label: e.target.value }
                                : { ...m },
                            ),
                            rowPrompts,
                          );
                        }}
                      />
                    </div>
                    <Textarea
                      placeholder={t('prompts.chatModes.promptPlaceholder', {
                        id: mode.id,
                      })}
                      rows={4}
                      value={rowPrompts[idx] ?? ''}
                      onChange={(e) =>
                        commit(
                          chatModes.map((m) => ({ ...m })),
                          rowPrompts.map((v, i) =>
                            i === idx ? e.target.value : v,
                          ),
                        )
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              const baseId = 'mode';
              let n = 1;
              let nextId = `${baseId}-${n}`;
              const used = new Set(chatModes.map((m) => m.id.toLowerCase()));
              while (used.has(nextId)) {
                n += 1;
                nextId = `${baseId}-${n}`;
              }
              setExpandedRows((prev) => new Set(prev).add(chatModes.length));
              commit(
                [
                  ...chatModes.map((m) => ({ ...m })),
                  { id: nextId, label: t('prompts.chatModes.newModeLabel') },
                ],
                [...rowPrompts, undefined],
              );
            }}
          >
            <Plus className="size-3.5 mr-1" />
            {t('prompts.chatModes.add')}
          </Button>
          {modeIdError && (
            <p
              role="alert"
              data-ui="chat-mode-id-error"
              className="text-xs text-destructive"
            >
              {modeIdError}
            </p>
          )}
        </SettingsSection>

        <SettingsSection
          name="starter-prompts"
          title={t('prompts.starter.title')}
          description={t('prompts.starter.description')}
        >
          <div className="space-y-2">
            {(form.starterPrompts ?? []).map((sp, i) => {
              const prompts = form.starterPrompts ?? [];
              const move = (from: number, to: number) => {
                const updated = [...prompts];
                const [item] = updated.splice(from, 1);
                updated.splice(to, 0, item);
                setForm({ ...form, starterPrompts: updated });
              };
              return (
                <div key={i} className="flex items-start gap-2">
                  <div className="flex flex-col gap-0.5 self-center">
                    <Tooltip content={t('prompts.starter.moveUp')}>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={i === 0}
                        onClick={() => move(i, i - 1)}
                        aria-label={t('prompts.starter.moveUp')}
                      >
                        <ChevronUp className="size-3.5" />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t('prompts.starter.moveDown')}>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={i === prompts.length - 1}
                        onClick={() => move(i, i + 1)}
                        aria-label={t('prompts.starter.moveDown')}
                      >
                        <ChevronDown className="size-3.5" />
                      </Button>
                    </Tooltip>
                  </div>
                  <div className="flex flex-col gap-1 flex-1">
                    <Input
                      placeholder={t('prompts.starter.labelPlaceholder')}
                      value={sp.label}
                      onChange={(e) => {
                        const updated = [...prompts];
                        updated[i] = {
                          ...updated[i],
                          label: e.target.value,
                        };
                        setForm({ ...form, starterPrompts: updated });
                      }}
                    />
                    <Textarea
                      placeholder={t('prompts.starter.promptPlaceholder')}
                      rows={2}
                      value={sp.prompt}
                      onChange={(e) => {
                        const updated = [...prompts];
                        updated[i] = {
                          ...updated[i],
                          prompt: e.target.value,
                        };
                        setForm({ ...form, starterPrompts: updated });
                      }}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 flex-shrink-0 mt-1"
                    aria-label={t('prompts.starter.removeAria', {
                      number: i + 1,
                    })}
                    onClick={() => {
                      const updated = prompts.filter((_, j) => j !== i);
                      setForm({
                        ...form,
                        starterPrompts: updated,
                      });
                    }}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              );
            })}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setForm({
                  ...form,
                  starterPrompts: [
                    ...(form.starterPrompts ?? []),
                    { label: '', prompt: '' },
                  ],
                })
              }
            >
              <Plus className="size-3.5 mr-1" />
              {t('prompts.starter.add')}
            </Button>
          </div>
        </SettingsSection>
      </div>
    </TabsContent>
  );
}
