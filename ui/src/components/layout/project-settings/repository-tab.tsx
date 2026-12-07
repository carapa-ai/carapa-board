import { Select, SelectItem } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TabsContent } from '@/components/ui/tabs';
import { GitBranch, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Trans, useTranslation } from 'react-i18next';
import { pushDefaultBranch } from '@/lib/api';
import { PluginSlot } from '@/components/plugin-slot';
import type { ProjectSettings } from '@/types';
import {
  AppliesImmediately,
  SettingsSection,
  TAB_CONTENT_CLASS,
  type AppConfig,
  type FormProps,
} from './shared';
import {
  defaultBranchError,
  releaseBranchError,
  repositoryUrlError,
} from './repository-validation';

interface RepositoryTabProps extends FormProps {
  project_id: string | null;
  config: AppConfig | undefined;
  savedProjectSettings: ProjectSettings | undefined;
  pushSettingsChanged: boolean;
  canEditRepository: boolean;
  isPushing: boolean;
  setIsPushing: (isPushing: boolean) => void;
  worktreeFilesText: string;
  setWorktreeFilesText: (text: string) => void;
}

export function RepositoryTab({
  form,
  setForm,
  project_id,
  config,
  savedProjectSettings,
  pushSettingsChanged,
  canEditRepository,
  isPushing,
  setIsPushing,
  worktreeFilesText,
  setWorktreeFilesText,
}: RepositoryTabProps) {
  const { t } = useTranslation('project-infra');
  const repositoryUrlProblem = repositoryUrlError(form.repositoryUrl);
  const defaultBranchProblem = defaultBranchError(form.defaultBranch);
  const releaseBranchProblem = releaseBranchError(
    form.releaseBranch,
    form.defaultBranch,
  );
  return (
    <TabsContent
      value="repository"
      data-ui="project-settings-tab-repository"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        <SettingsSection name="source" title={t('repository.sections.source')}>
          {!canEditRepository && (
            <p
              data-ui="project-settings-repository-owner-only"
              className="text-xs text-muted-foreground"
            >
              {t('repository.ownerOnly')}
            </p>
          )}
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="settings-repo">
              {t('repository.url.label')}
            </label>
            <Input
              id="settings-repo"
              placeholder="https://github.com/org/repo"
              value={form.repositoryUrl ?? ''}
              disabled={!canEditRepository}
              aria-invalid={repositoryUrlProblem ? true : undefined}
              aria-describedby={
                repositoryUrlProblem ? 'settings-repo-error' : undefined
              }
              onChange={(e) => {
                const repositoryUrl = e.target.value;
                setForm({
                  ...form,
                  repositoryUrl,
                  ...(!repositoryUrl.trim()
                    ? { issueImportEnabled: false }
                    : {}),
                });
              }}
            />
            {repositoryUrlProblem && (
              <p
                id="settings-repo-error"
                data-ui="project-settings-repository-url-error"
                className="text-xs text-destructive"
              >
                {repositoryUrlProblem}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-repo-location"
            >
              {t('repository.location.label')}
            </label>
            <PluginSlot
              name="project-settings.repository-location"
              config={config}
              props={{
                id: 'settings-repo-location',
                value: form.repositoryLocation ?? '',
                disabled: !canEditRepository,
                onChange: (repositoryLocation) =>
                  setForm({ ...form, repositoryLocation }),
              }}
            >
              <Input
                id="settings-repo-location"
                placeholder="/home/user/projects/my-repo"
                value={form.repositoryLocation ?? ''}
                disabled={!canEditRepository}
                onChange={(e) =>
                  setForm({
                    ...form,
                    repositoryLocation: e.target.value,
                  })
                }
              />
            </PluginSlot>
            <p className="text-xs text-muted-foreground">
              {t('repository.location.hint')}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-default-branch"
              >
                {t('repository.defaultBranch.label')}
              </label>
              <Input
                id="settings-default-branch"
                placeholder="develop"
                value={form.defaultBranch ?? ''}
                aria-invalid={defaultBranchProblem ? true : undefined}
                aria-describedby={
                  defaultBranchProblem
                    ? 'settings-default-branch-error'
                    : undefined
                }
                onChange={(e) =>
                  setForm({ ...form, defaultBranch: e.target.value })
                }
              />
              {defaultBranchProblem && (
                <p
                  id="settings-default-branch-error"
                  data-ui="project-settings-default-branch-error"
                  className="text-xs text-destructive"
                >
                  {defaultBranchProblem}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t('repository.defaultBranch.hint')}
              </p>
            </div>

            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-release-branch"
              >
                {t('repository.releaseBranch.label')}
              </label>
              <Input
                id="settings-release-branch"
                placeholder="main"
                value={form.releaseBranch ?? ''}
                aria-invalid={releaseBranchProblem ? true : undefined}
                aria-describedby={
                  releaseBranchProblem
                    ? 'settings-release-branch-error'
                    : undefined
                }
                onChange={(e) =>
                  setForm({ ...form, releaseBranch: e.target.value })
                }
              />
              {releaseBranchProblem && (
                <p
                  id="settings-release-branch-error"
                  data-ui="project-settings-release-branch-error"
                  className="text-xs text-destructive"
                >
                  {releaseBranchProblem}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t('repository.releaseBranch.hint')}
              </p>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection
          name="worktrees-checkout"
          title={t('repository.sections.worktreesCheckout')}
        >
          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-task-checkout-mode"
            >
              {t('repository.checkout.label')}
            </label>
            <Select
              id="settings-task-checkout-mode"
              className="w-full"
              value={form.taskCheckoutMode ?? 'shared'}
              onValueChange={(nextValue) =>
                setForm({
                  ...form,
                  taskCheckoutMode: nextValue as
                    | 'shared'
                    | 'branch'
                    | 'worktree',
                })
              }
            >
              <SelectItem value="shared">
                {t('repository.checkout.shared')}
              </SelectItem>
              <SelectItem value="branch">
                {t('repository.checkout.branch')}
              </SelectItem>
              <SelectItem value="worktree">
                {t('repository.checkout.worktree')}
              </SelectItem>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              {t('repository.checkout.hint')}
            </p>
          </div>

          {(form.taskCheckoutMode ?? 'shared') === 'worktree' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-parallel"
                >
                  {t('repository.maxParallel.label')}
                </label>
                <Input
                  id="settings-parallel"
                  type="number"
                  min={1}
                  max={10}
                  placeholder="1"
                  value={form.maxParallelWorktrees ?? ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      maxParallelWorktrees: e.target.value
                        ? parseInt(e.target.value, 10)
                        : null,
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  {t('repository.maxParallel.hint')}
                </p>
              </div>
            </div>
          )}

          {(form.taskCheckoutMode ?? 'shared') === 'worktree' && (
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-worktree-files"
              >
                {t('repository.worktreeFiles.label')}
              </label>
              <Input
                id="settings-worktree-files"
                placeholder=".env, config/local.php"
                value={worktreeFilesText}
                onChange={(e) => {
                  const text = e.target.value;
                  setWorktreeFilesText(text);
                  setForm((f) => ({
                    ...f,
                    worktreeFiles: text
                      .split(',')
                      .map((s: string) => s.trim())
                      .filter(Boolean),
                  }));
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t('repository.worktreeFiles.hint')}
              </p>
            </div>
          )}

          <div className="flex items-center space-x-2">
            <Checkbox
              id="settings-auto-push"
              checked={form.autoPushAfterMerge ?? false}
              onCheckedChange={(checked) =>
                setForm({ ...form, autoPushAfterMerge: !!checked })
              }
            />
            <label
              htmlFor="settings-auto-push"
              className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
            >
              {t('repository.autoPush')}
            </label>
          </div>

          <div className="space-y-2">
            <label
              className="text-sm font-medium"
              htmlFor="settings-task-merge-mode"
            >
              {t('repository.mergeMode.label')}
            </label>
            <Select
              id="settings-task-merge-mode"
              className="w-full"
              value={form.taskMergeMode ?? 'local'}
              onValueChange={(nextValue) =>
                setForm({
                  ...form,
                  taskMergeMode: nextValue as 'local' | 'pull_request',
                })
              }
            >
              <SelectItem value="local">
                {t('repository.mergeMode.local')}
              </SelectItem>
              <SelectItem value="pull_request">
                {t('repository.mergeMode.pullRequest')}
              </SelectItem>
            </Select>
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="repository.mergeMode.hint"
                ns="project-infra"
                components={{ code: <code /> }}
              />
            </p>
          </div>

          {/* Push to Remote */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2 border-t">
            <Button
              variant="outline"
              size="sm"
              disabled={
                !savedProjectSettings?.repositoryUrl ||
                pushSettingsChanged ||
                isPushing
              }
              onClick={async () => {
                if (!project_id) return;
                setIsPushing(true);
                try {
                  const result = await pushDefaultBranch(project_id);
                  if (result.ok) {
                    toast.success(t('repository.push.success'));
                  } else {
                    toast.error(
                      t('repository.push.failed', { error: result.output }),
                    );
                  }
                } catch (err: any) {
                  toast.error(
                    t('repository.push.failed', { error: err.message }),
                  );
                } finally {
                  setIsPushing(false);
                }
              }}
            >
              {isPushing ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <GitBranch className="h-4 w-4 mr-1" />
              )}
              {t('repository.push.button')}
            </Button>
            <span className="text-xs text-muted-foreground">
              {pushSettingsChanged
                ? t('repository.push.saveFirst')
                : t('repository.push.target', {
                    branch:
                      savedProjectSettings?.defaultBranch?.trim() || 'develop',
                  })}
            </span>
            <AppliesImmediately />
          </div>
        </SettingsSection>

        <SettingsSection
          name="code-intelligence-issues"
          title={t('repository.sections.codeIntelligence')}
        >
          <div className="flex items-start space-x-2 pt-1">
            <Checkbox
              id="settings-issue-import-enabled"
              checked={form.issueImportEnabled ?? false}
              disabled={!form.repositoryUrl?.trim()}
              onCheckedChange={(checked) =>
                setForm({
                  ...form,
                  issueImportEnabled: checked === true,
                })
              }
            />
            <div>
              <label
                htmlFor="settings-issue-import-enabled"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                {t('repository.issues.import')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('repository.issues.importHint')}
              </p>
            </div>
          </div>

          {form.issueImportEnabled && (
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-issue-write-back"
              >
                {t('repository.issues.writeBack.label')}
              </label>
              <Select
                id="settings-issue-write-back"
                className="w-full"
                value={form.issueWriteBack ?? 'off'}
                onValueChange={(nextValue) =>
                  setForm({
                    ...form,
                    issueWriteBack: nextValue as
                      | 'off'
                      | 'comment'
                      | 'comment_and_close',
                  })
                }
              >
                <SelectItem value="off">
                  {t('repository.issues.writeBack.off')}
                </SelectItem>
                <SelectItem value="comment">
                  {t('repository.issues.writeBack.comment')}
                </SelectItem>
                <SelectItem value="comment_and_close">
                  {t('repository.issues.writeBack.commentAndClose')}
                </SelectItem>
              </Select>
              <p className="text-xs text-muted-foreground">
                <Trans
                  i18nKey="repository.issues.writeBack.hint"
                  ns="project-infra"
                  components={{ code: <code /> }}
                />
              </p>
            </div>
          )}

          <PluginSlot
            name="project-settings.repository-fields"
            config={config}
            props={{ form, setForm }}
          />
        </SettingsSection>
      </div>
    </TabsContent>
  );
}
