import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TabsContent } from '@/components/ui/tabs';
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import type { Project, RepositoryDiscoveryReport } from '@/types';
import { discoveryReportSummary } from '@/lib/repository-discovery';
import { SandboxSshSettings } from '../sandbox-ssh';
import {
  SettingsSection,
  TAB_CONTENT_CLASS,
  type AppConfig,
  type FormProps,
  type ProjectSandbox,
} from './shared';

interface SandboxTabProps extends FormProps {
  project: Project | undefined;
  config: AppConfig | undefined;
  group_folder: string;
  inheritedSandbox: boolean;
  canEditRepository: boolean;
  canEditSandboxBinding: boolean;
  canEditMounts: boolean;
  sandboxOwner: Project | undefined;
  inheritedEffectiveSandbox: ProjectSandbox;
  sandboxDraftChanged: boolean;
  hostWorkspaceLocation: string;
  containerWorkspaceRoot: string;
  workspaceRootsText: string;
  setWorkspaceRootsText: (text: string) => void;
  proxyHostnameAliasesText: string;
  setProxyHostnameAliasesText: (text: string) => void;
  extraMountsText: string;
  setExtraMountsText: (text: string) => void;
  discoveringRepositories: boolean;
  discoveryMaxDepth: number;
  setDiscoveryMaxDepth: (depth: number) => void;
  discoveryExclusions: string;
  setDiscoveryExclusions: (exclusions: string) => void;
  discoveryReport: RepositoryDiscoveryReport | null;
  discoveryAvailability: { enabled: boolean; reason?: string };
  handleRepositoryDiscovery: () => void;
}

export function SandboxTab({
  form,
  setForm,
  project,
  config,
  group_folder,
  inheritedSandbox,
  canEditRepository,
  canEditSandboxBinding,
  canEditMounts,
  sandboxOwner,
  inheritedEffectiveSandbox,
  sandboxDraftChanged,
  hostWorkspaceLocation,
  containerWorkspaceRoot,
  workspaceRootsText,
  setWorkspaceRootsText,
  proxyHostnameAliasesText,
  setProxyHostnameAliasesText,
  extraMountsText,
  setExtraMountsText,
  discoveringRepositories,
  discoveryMaxDepth,
  setDiscoveryMaxDepth,
  discoveryExclusions,
  setDiscoveryExclusions,
  discoveryReport,
  discoveryAvailability,
  handleRepositoryDiscovery,
}: SandboxTabProps) {
  const { t } = useTranslation('project-infra');
  // Effective override values as shown in the inputs below (inherited values
  // come from the sandbox owner when this project inherits its sandbox).
  const effectiveService = inheritedSandbox
    ? (inheritedEffectiveSandbox?.service ?? '')
    : (form.defaultSandboxService ?? '');
  const effectiveInstance = inheritedSandbox
    ? (inheritedEffectiveSandbox?.instance ?? '')
    : (form.defaultSandboxInstance ?? '');
  const effectiveRoots = inheritedSandbox
    ? (inheritedEffectiveSandbox?.workspaceRoots.slice(1).join(', ') ?? '')
    : workspaceRootsText;
  const effectiveMounts = inheritedSandbox
    ? (sandboxOwner?.settings?.extraMounts?.join(', ') ?? '')
    : extraMountsText;
  const effectiveAliases = inheritedSandbox
    ? (inheritedEffectiveSandbox?.proxyHostnameAliases.join(', ') ?? '')
    : proxyHostnameAliasesText;
  // The disclosure opens on its own when the project carries a non-default
  // override; until the user toggles it, the open state follows the draft.
  const hasOwnOverrides =
    !inheritedSandbox &&
    Boolean(
      form.defaultSandboxService?.trim() ||
      form.defaultSandboxInstance?.trim() ||
      form.workspacePath?.trim() ||
      workspaceRootsText.trim() ||
      extraMountsText.trim() ||
      (config?.enableNginxProxy && proxyHostnameAliasesText.trim()),
    );
  const [advancedToggled, setAdvancedToggled] = useState<boolean | null>(null);
  const advancedOpen = advancedToggled ?? hasOwnOverrides;
  const overrideSummaryParts: string[] = [];
  const addSummaryPart = (labelKey: string, value: string) => {
    if (value.trim()) {
      overrideSummaryParts.push(`${t(labelKey)}: ${value}`);
    }
  };
  addSummaryPart('sandbox.selection.service', effectiveService);
  addSummaryPart('sandbox.selection.instance', effectiveInstance);
  addSummaryPart('sandbox.paths.workspacePath', form.workspacePath ?? '');
  addSummaryPart('sandbox.paths.extraRoots', effectiveRoots);
  addSummaryPart('sandbox.paths.extraMounts', effectiveMounts);
  if (config?.enableNginxProxy) {
    addSummaryPart('sandbox.web.aliases', effectiveAliases);
  }
  const advancedSummary =
    overrideSummaryParts.length > 0
      ? overrideSummaryParts.join(' · ')
      : t('sandbox.advanced.defaultsSummary');
  const showSharedWorkspaceInputs =
    (form.isParent && form.sandboxOwnership === 'shared') || inheritedSandbox;
  return (
    <TabsContent
      value="sandbox"
      data-ui="project-settings-tab-sandbox"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        {inheritedSandbox && (
          <div className="rounded-md border bg-muted/30 p-3 text-sm">
            <Trans
              i18nKey="sandbox.inherited"
              ns="project-infra"
              values={{
                owner:
                  sandboxOwner?.name ??
                  inheritedEffectiveSandbox?.ownerProjectId,
              }}
              components={{ owner: <span className="font-medium" /> }}
            />
          </div>
        )}
        <SettingsSection
          name="sandbox-selection"
          title={t('sandbox.sections.selection')}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="settings-sandbox">
              {t('sandbox.selection.defaultSandbox')}
            </label>
            <Input
              id="settings-sandbox"
              placeholder="carapa-bot"
              value={
                inheritedSandbox
                  ? (inheritedEffectiveSandbox?.stack ?? '')
                  : (form.defaultSandbox ?? '')
              }
              disabled={inheritedSandbox || !canEditSandboxBinding}
              onChange={(e) =>
                setForm({ ...form, defaultSandbox: e.target.value })
              }
            />
            <p className="text-xs text-muted-foreground">
              {t('sandbox.selection.defaultSandboxHint')}
            </p>
          </div>

          <div className="flex items-center space-x-2 pt-1">
            <Checkbox
              id="settings-auto-start-stack"
              checked={
                inheritedSandbox
                  ? (inheritedEffectiveSandbox?.autoStart ?? true)
                  : (form.autoStartStack ?? true)
              }
              disabled={inheritedSandbox}
              onCheckedChange={(checked) =>
                setForm({ ...form, autoStartStack: !!checked })
              }
            />
            <div>
              <label
                htmlFor="settings-auto-start-stack"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                {t('sandbox.selection.autoStart')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('sandbox.selection.autoStartHint')}
              </p>
            </div>
          </div>
        </SettingsSection>

        <SandboxSshSettings
          project={project}
          disabled={inheritedSandbox || sandboxDraftChanged}
          saveFirst={sandboxDraftChanged}
        />

        {showSharedWorkspaceInputs && (
          <SettingsSection
            name="paths-mounts"
            title={t('sandbox.sections.pathsMounts')}
          >
            <div className="grid grid-cols-1 gap-4 rounded-md border p-3 sm:grid-cols-2">
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-shared-host-workspace"
                >
                  {t('sandbox.paths.hostWorkspace')}
                </label>
                <Input
                  id="settings-shared-host-workspace"
                  placeholder="/home/user/projects"
                  value={hostWorkspaceLocation}
                  disabled={inheritedSandbox || !canEditRepository}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      sharedWorkspaceHostLocation: e.target.value,
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  {inheritedSandbox
                    ? t('sandbox.paths.hostWorkspaceHintInherited')
                    : t('sandbox.paths.hostWorkspaceHint')}
                </p>
              </div>
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-shared-container-root"
                >
                  {t('sandbox.paths.containerRoot')}
                </label>
                <Input
                  id="settings-shared-container-root"
                  placeholder="/workspace"
                  value={containerWorkspaceRoot}
                  disabled={inheritedSandbox}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      sharedWorkspaceContainerRoot: e.target.value,
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  {inheritedSandbox
                    ? t('sandbox.paths.containerRootHintInherited')
                    : t('sandbox.paths.containerRootHint')}
                </p>
              </div>
            </div>
          </SettingsSection>
        )}

        <SettingsSection
          name="web-access"
          title={t('sandbox.sections.webAccess')}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="settings-web-root">
              {t('sandbox.web.rootPath')}
            </label>
            <Input
              id="settings-web-root"
              placeholder="public"
              value={
                inheritedSandbox
                  ? (inheritedEffectiveSandbox?.webRootPath ?? 'public')
                  : (form.webRootPath ?? '')
              }
              disabled={inheritedSandbox}
              onChange={(e) =>
                setForm({ ...form, webRootPath: e.target.value })
              }
            />
            <p className="text-xs text-muted-foreground">
              {t('sandbox.web.rootPathHint')}
            </p>
          </div>
        </SettingsSection>

        <div
          data-ui="sandbox-advanced-overrides"
          className="rounded-md border border-border"
        >
          <button
            type="button"
            data-ui="sandbox-advanced-toggle"
            aria-expanded={advancedOpen}
            aria-controls="sandbox-advanced-overrides-content"
            onClick={() => setAdvancedToggled(!advancedOpen)}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {advancedOpen ? (
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="shrink-0 text-sm font-semibold">
              {t('sandbox.advanced.title')}
            </span>
            <span
              data-ui="sandbox-advanced-summary"
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            >
              {advancedSummary}
            </span>
          </button>
          {advancedOpen && (
            <div
              id="sandbox-advanced-overrides-content"
              data-ui="sandbox-advanced-overrides-content"
              className="space-y-4 border-t border-border px-3 py-3"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="settings-sandbox-service"
                  >
                    {t('sandbox.selection.service')}
                  </label>
                  <Input
                    id="settings-sandbox-service"
                    placeholder="agent"
                    value={effectiveService}
                    disabled={inheritedSandbox || !canEditSandboxBinding}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        defaultSandboxService: e.target.value,
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('sandbox.selection.serviceHint')}
                  </p>
                </div>
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="settings-sandbox-instance"
                  >
                    {t('sandbox.selection.instance')}
                  </label>
                  <Input
                    id="settings-sandbox-instance"
                    placeholder={group_folder || 'project-folder'}
                    value={effectiveInstance}
                    disabled={inheritedSandbox || !canEditSandboxBinding}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        defaultSandboxInstance: e.target.value,
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {form.sandboxOwnership === 'shared'
                      ? t('sandbox.selection.instanceHintShared')
                      : t('sandbox.selection.instanceHintFixed')}
                  </p>
                  {!canEditSandboxBinding && (
                    <p className="text-xs text-muted-foreground">
                      {t('sandbox.selection.adminOnly')}
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-workspace-path"
                >
                  {t('sandbox.paths.workspacePath')}
                </label>
                <Input
                  id="settings-workspace-path"
                  placeholder={`/workspace/${group_folder || 'project-folder'}`}
                  value={form.workspacePath ?? ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      workspacePath: e.target.value,
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  <Trans
                    i18nKey="sandbox.paths.workspacePathHint"
                    ns="project-infra"
                    components={{ code: <code /> }}
                  />
                </p>
              </div>

              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-workspace-roots"
                >
                  {t('sandbox.paths.extraRoots')}
                </label>
                <Input
                  id="settings-workspace-roots"
                  placeholder="/workspace/shared"
                  value={effectiveRoots}
                  disabled={inheritedSandbox || !canEditMounts}
                  onChange={(e) => {
                    const text = e.target.value;
                    setWorkspaceRootsText(text);
                    setForm((f) => ({
                      ...f,
                      workspaceRoots: text
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }));
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {t('sandbox.paths.extraRootsHint')}
                  {!canEditMounts && ` ${t('sandbox.adminOnlyChange')}`}
                </p>
              </div>

              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-extra-mounts"
                >
                  {t('sandbox.paths.extraMounts')}
                </label>
                <Input
                  id="settings-extra-mounts"
                  placeholder="/home/me/reference-docs"
                  value={effectiveMounts}
                  disabled={inheritedSandbox || !canEditMounts}
                  onChange={(e) => {
                    const text = e.target.value;
                    setExtraMountsText(text);
                    setForm((f) => ({
                      ...f,
                      extraMounts: text
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }));
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  <Trans
                    i18nKey="sandbox.paths.extraMountsHint"
                    ns="project-infra"
                    values={{ folderPath: '/workspace/<folder name>' }}
                    components={{ code: <code /> }}
                  />
                  {!canEditMounts && ` ${t('sandbox.adminOnlyChange')}`}
                </p>
              </div>

              {config?.enableNginxProxy && (
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="settings-proxy-hostname-aliases"
                  >
                    {t('sandbox.web.aliases')}
                  </label>
                  <Input
                    id="settings-proxy-hostname-aliases"
                    placeholder="project.example.com, demo.example.com"
                    value={effectiveAliases}
                    disabled={inheritedSandbox}
                    onChange={(e) => {
                      const text = e.target.value;
                      setProxyHostnameAliasesText(text);
                      setForm({
                        ...form,
                        proxyHostnameAliases: text
                          .split(',')
                          .map((hostname) => hostname.trim())
                          .filter(Boolean),
                      });
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('sandbox.web.aliasesHint')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {form.isParent && (
          <SettingsSection
            name="child-projects"
            title={t('sandbox.sections.childProjects')}
          >
            {form.isParent && (
              <div className="flex items-start space-x-2 rounded-md border p-3">
                <Checkbox
                  id="settings-shared-sandbox-owner"
                  checked={form.sandboxOwnership === 'shared'}
                  disabled={!canEditSandboxBinding}
                  onCheckedChange={(checked) =>
                    setForm({
                      ...form,
                      sandboxOwnership: checked ? 'shared' : 'standalone',
                    })
                  }
                />
                <div>
                  <label
                    htmlFor="settings-shared-sandbox-owner"
                    className="text-sm font-medium"
                  >
                    {t('sandbox.children.ownShared')}
                  </label>
                  <p className="text-xs text-muted-foreground mt-1">
                    {t('sandbox.children.ownSharedHint')}
                  </p>
                </div>
              </div>
            )}

            {form.isParent && form.sandboxOwnership === 'shared' && (
              <div className="space-y-3 rounded-md border p-3">
                <div>
                  <h3 className="text-sm font-semibold">
                    {t('sandbox.children.discoveryTitle')}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {t('sandbox.children.discoveryHint')}
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[8rem_1fr]">
                  <div className="space-y-2">
                    <label
                      className="text-sm font-medium"
                      htmlFor="settings-discovery-depth"
                    >
                      {t('sandbox.children.maxDepth')}
                    </label>
                    <Input
                      id="settings-discovery-depth"
                      type="number"
                      min={1}
                      max={12}
                      value={discoveryMaxDepth}
                      onChange={(event) =>
                        setDiscoveryMaxDepth(
                          Math.max(
                            1,
                            Math.min(12, Number(event.target.value) || 1),
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <label
                      className="text-sm font-medium"
                      htmlFor="settings-discovery-exclusions"
                    >
                      {t('sandbox.children.excluded')}
                    </label>
                    <Input
                      id="settings-discovery-exclusions"
                      value={discoveryExclusions}
                      onChange={(event) =>
                        setDiscoveryExclusions(event.target.value)
                      }
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={
                    discoveringRepositories || !discoveryAvailability.enabled
                  }
                  onClick={handleRepositoryDiscovery}
                >
                  {discoveringRepositories ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  {t('sandbox.children.discover')}
                </Button>
                {!discoveryAvailability.enabled &&
                  discoveryAvailability.reason && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      {discoveryAvailability.reason}
                    </p>
                  )}
                {discoveryReport && (
                  <div className="space-y-2 rounded-md bg-muted/50 p-3 text-xs">
                    <p className="font-medium">
                      {discoveryReportSummary(discoveryReport)}
                    </p>
                    {(
                      [
                        'created',
                        'existing',
                        'ignored',
                        'ambiguous',
                        'missing',
                      ] as const
                    ).map(
                      (category) =>
                        discoveryReport[category].length > 0 && (
                          <div key={category}>
                            <p className="font-medium capitalize">
                              {t(`sandbox.children.categories.${category}`)}
                            </p>
                            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                              {discoveryReport[category].map((entry, index) => (
                                <li key={`${entry.relativePath}-${index}`}>
                                  <span className="text-foreground">
                                    {entry.name || entry.relativePath}
                                  </span>
                                  {entry.projectId
                                    ? ` (${entry.projectId})`
                                    : ''}
                                  {entry.reason ? ` — ${entry.reason}` : ''}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ),
                    )}
                  </div>
                )}
              </div>
            )}
          </SettingsSection>
        )}
      </div>
    </TabsContent>
  );
}
