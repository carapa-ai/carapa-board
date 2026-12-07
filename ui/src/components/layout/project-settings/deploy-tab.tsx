import { useTranslation } from 'react-i18next';
import { Select, SelectItem } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { TabsContent } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import type { Project, StageDefinition } from '@/types';
import { isStageAlternativeId } from '@/lib/stages';
import { AppPublishingSettings } from '../app-publishing-settings';
import { SettingsSection, TAB_CONTENT_CLASS, type FormProps } from './shared';

interface DeployTabProps extends FormProps {
  project: Project | undefined;
  sandboxDraftChanged: boolean;
  canEditDeployService: boolean;
  /** Effective draft stages (own or inherited/default), so projects without a stage override still list stages. */
  draftEffectiveStages: StageDefinition[];
}

export function DeployTab({
  form,
  setForm,
  project,
  sandboxDraftChanged,
  canEditDeployService,
  draftEffectiveStages,
}: DeployTabProps) {
  const { t } = useTranslation('project-settings');
  return (
    <TabsContent
      value="deploy"
      data-ui="project-settings-tab-deploy"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        <SettingsSection name="deploy" title={t('deploy.title')}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-deploy-service"
              >
                {t('deploy.service.label')}
              </label>
              <Input
                id="settings-deploy-service"
                placeholder="carapa-board"
                disabled={!canEditDeployService}
                value={form.deployService ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    deployService: e.target.value,
                  })
                }
              />
              <p className="text-xs text-muted-foreground">
                {t('deploy.service.hint')}
              </p>
              {!canEditDeployService && (
                <p className="text-xs text-muted-foreground">
                  {t('deploy.service.adminOnly')}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-deploy-stage"
              >
                {t('deploy.stage.label')}
              </label>
              <Select
                id="settings-deploy-stage"
                className="w-full"
                value={form.deployStage ?? ''}
                onValueChange={(nextValue) =>
                  setForm({
                    ...form,
                    deployStage: nextValue,
                  })
                }
              >
                <SelectItem value="">{t('deploy.stage.default')}</SelectItem>
                {draftEffectiveStages
                  .filter((s) => !s.inactive && !isStageAlternativeId(s.id))
                  .map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.title}
                    </SelectItem>
                  ))}
              </Select>
              <p className="text-xs text-muted-foreground">
                {t('deploy.stage.hint')}
              </p>
            </div>
          </div>

          <div className="flex items-start space-x-2 pt-1">
            <Checkbox
              id="settings-graceful-deploy"
              checked={form.gracefulDeploy ?? false}
              onCheckedChange={(checked) =>
                setForm({
                  ...form,
                  gracefulDeploy: checked === true,
                })
              }
            />
            <div>
              <label
                htmlFor="settings-graceful-deploy"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                {t('deploy.graceful.label')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('deploy.graceful.hint')}
              </p>
            </div>
          </div>
        </SettingsSection>

        <AppPublishingSettings
          project={project}
          disabled={sandboxDraftChanged}
        />
      </div>
    </TabsContent>
  );
}
