import { Trans, useTranslation } from 'react-i18next';
import { Select, SelectItem } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { TabsContent } from '@/components/ui/tabs';
import type { Project } from '@/types';
import { hasNoSelectedMode, lastAvailableMode } from '@/lib/modes';
import { normalizePrivacyMode, type PrivacyMode } from '@/lib/privacy-mode';
import {
  SettingsSection,
  TAB_CONTENT_CLASS,
  type AppConfig,
  type FormProps,
  type ProjectSandbox,
} from './shared';

const PRIVACY_MODE_OPTIONS: { value: PrivacyMode; key: string }[] = [
  { value: 'off', key: 'off' },
  { value: 'local_memory', key: 'localMemory' },
  { value: 'strict', key: 'strict' },
];

interface GeneralTabProps extends FormProps {
  project: Project | undefined;
  projects: Project[] | undefined;
  project_id: string | null;
  config: AppConfig | undefined;
  projectName: string;
  setProjectName: (name: string) => void;
  group_folder: string;
  setProjectFolder: (folder: string) => void;
  parentId: string | null;
  setParentId: (parentId: string | null) => void;
  inheritedEffectiveSandbox: ProjectSandbox;
  canEditPrivacyMode: boolean;
  privacyModeError: string | null;
  clearPrivacyModeError: () => void;
}

export function GeneralTab({
  form,
  setForm,
  project,
  projects,
  project_id,
  config,
  projectName,
  setProjectName,
  group_folder,
  setProjectFolder,
  parentId,
  setParentId,
  inheritedEffectiveSandbox,
  canEditPrivacyMode,
  privacyModeError,
  clearPrivacyModeError,
}: GeneralTabProps) {
  const { t } = useTranslation('project-settings');
  const privacyLabel = (option: (typeof PRIVACY_MODE_OPTIONS)[number]) =>
    t(`general.privacy.options.${option.key}.label`);
  const privacyMode = normalizePrivacyMode(form.privacyMode);
  const privacyOption =
    PRIVACY_MODE_OPTIONS.find((option) => option.value === privacyMode) ??
    PRIVACY_MODE_OPTIONS[0];
  const effectivePrivacyMode = project?.settings?.effectivePrivacyMode;
  const effectiveOption = PRIVACY_MODE_OPTIONS.find(
    (option) => option.value === effectivePrivacyMode,
  );
  const formModes = { settings: form };
  const lastMode = lastAvailableMode(formModes, config);
  const noModeSelected = hasNoSelectedMode(formModes, config);
  const inheritedFrom = project?.settings?.privacyModeInheritedFrom;
  return (
    <TabsContent
      value="general"
      data-ui="project-settings-tab-general"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        <SettingsSection name="identity" title={t('general.identity.title')}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-project-name"
              >
                {t('general.identity.projectName')}
              </label>
              <Input
                id="settings-project-name"
                placeholder={t('general.identity.projectNamePlaceholder')}
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-project-folder"
              >
                {t('general.identity.folderSlug')}
              </label>
              <Input
                id="settings-project-folder"
                placeholder={t('general.identity.folderSlugPlaceholder')}
                value={group_folder}
                onChange={(e) => setProjectFolder(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t('general.identity.folderSlugHint')}
              </p>
            </div>
          </div>
          <div className="flex items-start space-x-2 pt-1">
            <Checkbox
              id="settings-code-enabled"
              checked={form.codeEnabled ?? !project?.isMain}
              onCheckedChange={(checked) =>
                setForm({ ...form, codeEnabled: checked === true })
              }
            />
            <div>
              <label
                htmlFor="settings-code-enabled"
                className="text-sm font-medium leading-none"
              >
                {t('general.identity.codeProject')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('general.identity.codeProjectHint')}
              </p>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection name="hierarchy" title={t('general.hierarchy.title')}>
          <div className="flex items-start space-x-2 pt-1">
            <Checkbox
              id="settings-is-parent"
              checked={form.isParent ?? false}
              onCheckedChange={(checked) =>
                setForm({
                  ...form,
                  isParent: !!checked,
                  ...(!checked && form.sandboxOwnership === 'shared'
                    ? { sandboxOwnership: 'standalone' as const }
                    : {}),
                })
              }
            />
            <div>
              <label
                htmlFor="settings-is-parent"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                {t('general.hierarchy.parentCoordinator')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('general.hierarchy.parentCoordinatorHint')}
              </p>
            </div>
          </div>

          {!form.isParent && (
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-parent-project"
              >
                {t('general.hierarchy.parentProject')}
              </label>
              <Select
                id="settings-parent-project"
                className="w-full"
                value={parentId ?? ''}
                onValueChange={(nextValue) => setParentId(nextValue || null)}
              >
                <SelectItem value="">{t('general.hierarchy.none')}</SelectItem>
                {parentId &&
                  !(projects ?? []).some((p) => p.id === parentId) && (
                    <SelectItem value={parentId}>
                      {t('general.hierarchy.notVisible', {
                        name:
                          inheritedEffectiveSandbox?.ownerProjectId ?? parentId,
                      })}
                    </SelectItem>
                  )}
                {(projects ?? [])
                  .filter((p) => p.id !== project_id && p.settings?.isParent)
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
              </Select>
              <p className="text-xs text-muted-foreground">
                {t('general.hierarchy.assignParentHint')}
              </p>
            </div>
          )}
        </SettingsSection>

        <SettingsSection
          name="privacy"
          title={t('general.privacy.title')}
          description={t('general.privacy.description')}
        >
          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-privacy-mode"
            >
              {t('general.privacy.mode')}
            </label>
            {canEditPrivacyMode ? (
              <Select
                id="settings-privacy-mode"
                className="w-full"
                value={privacyMode}
                onValueChange={(nextValue) => {
                  const next = nextValue as PrivacyMode;
                  clearPrivacyModeError();
                  setForm({
                    ...form,
                    privacyMode: next === 'off' ? null : next,
                  });
                }}
              >
                {PRIVACY_MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {privacyLabel(option)}
                  </SelectItem>
                ))}
              </Select>
            ) : (
              <p
                id="settings-privacy-mode"
                data-ui="project-settings-privacy-mode-readonly"
                className="text-sm"
              >
                {privacyLabel(privacyOption)}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {t(`general.privacy.options.${privacyOption.key}.description`)}
            </p>
            {!canEditPrivacyMode && (
              <p className="text-xs text-muted-foreground">
                {t('general.privacy.adminOnly')}
              </p>
            )}
            {effectivePrivacyMode &&
              effectivePrivacyMode !== privacyMode &&
              inheritedFrom && (
                <p
                  data-ui="project-settings-privacy-mode-effective"
                  className="text-xs text-muted-foreground"
                >
                  {t('general.privacy.effective', {
                    mode: effectiveOption
                      ? privacyLabel(effectiveOption)
                      : effectivePrivacyMode,
                    source: inheritedFrom,
                  })}
                </p>
              )}
            {privacyModeError && (
              <p
                role="alert"
                data-ui="project-settings-privacy-mode-error"
                className="text-xs text-destructive"
              >
                {privacyModeError}
              </p>
            )}
          </div>
        </SettingsSection>

        {/* Modes disabled at the backend (ENABLE_KANBAN/ENABLE_CHAT/ENABLE_OBJECTIVES=false)
                      are hidden here. Their existing value in `form.enabledModes` is left
                      untouched so re-enabling the env flag later restores the user's choice. */}
        {(config?.enableKanban ||
          config?.enableChat ||
          config?.enableObjectives) && (
          <div className="border border-border p-4 rounded-md space-y-2 mt-2 bg-muted/20">
            <label className="text-sm font-semibold text-foreground">
              {t('general.modes.title')}
            </label>
            <p className="text-xs text-muted-foreground">
              {t('general.modes.description')}
            </p>
            {(lastMode || noModeSelected) && (
              <p
                data-ui="project-modes-minimum-hint"
                className="text-xs text-muted-foreground"
              >
                {noModeSelected
                  ? t('dialog.saveBlocked.noMode')
                  : t('general.modes.minimumHint')}
              </p>
            )}
            <div className="flex flex-wrap gap-4 pt-1">
              {config?.enableChat && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="mode-chat"
                    disabled={lastMode === 'chat'}
                    checked={(form.enabledModes ?? ['kanban', 'chat']).includes(
                      'chat',
                    )}
                    onCheckedChange={(checked) => {
                      const current = form.enabledModes ?? ['kanban', 'chat'];
                      const updated = checked
                        ? [...current, 'chat']
                        : current.filter((m) => m !== 'chat');
                      setForm({ ...form, enabledModes: updated });
                    }}
                  />
                  <label
                    htmlFor="mode-chat"
                    className="text-sm font-medium leading-none"
                  >
                    {t('layout:modes.chat')}
                  </label>
                </div>
              )}
              {config?.enableKanban && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="mode-kanban"
                    disabled={lastMode === 'kanban'}
                    checked={(form.enabledModes ?? ['kanban', 'chat']).includes(
                      'kanban',
                    )}
                    onCheckedChange={(checked) => {
                      const current = form.enabledModes ?? ['kanban', 'chat'];
                      const updated = checked
                        ? [...current, 'kanban']
                        : current.filter((m) => m !== 'kanban');
                      setForm({ ...form, enabledModes: updated });
                    }}
                  />
                  <label
                    htmlFor="mode-kanban"
                    className="text-sm font-medium leading-none"
                  >
                    {t('layout:modes.kanban')}
                  </label>
                </div>
              )}
              {config?.enableObjectives && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="mode-objectives"
                    disabled={lastMode === 'objectives'}
                    checked={(form.enabledModes ?? ['kanban', 'chat']).includes(
                      'objectives',
                    )}
                    onCheckedChange={(checked) => {
                      const current = form.enabledModes ?? ['kanban', 'chat'];
                      const updated = checked
                        ? [...current, 'objectives']
                        : current.filter((m) => m !== 'objectives');
                      setForm({ ...form, enabledModes: updated });
                    }}
                  />
                  <label
                    htmlFor="mode-objectives"
                    className="text-sm font-medium leading-none"
                  >
                    {t('layout:modes.objectives')}
                  </label>
                </div>
              )}
            </div>
            {config?.enableObjectives &&
              (form.enabledModes ?? ['kanban', 'chat']).includes(
                'objectives',
              ) && (
                <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                  <Trans
                    i18nKey="general.modes.objectivesWarning"
                    ns="project-settings"
                    components={{
                      code: (
                        <code className="font-mono text-[11px] bg-muted px-1 rounded" />
                      ),
                    }}
                  />
                </p>
              )}
          </div>
        )}
      </div>
    </TabsContent>
  );
}
