import { useRef, useState } from 'react';
import i18next from 'i18next';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TabsContent } from '@/components/ui/tabs';
import { Loader2, Link as LinkIcon, Smartphone } from 'lucide-react';
import { useStore } from '@/store';
import { formatRelativeTime } from '@/lib/utils';
import { testBrainConnection, type BrainConnectionTestResult } from '@/lib/api';
import type { useUnlinkWhatsAppGroup } from '@/hooks/use-projects';
import type { Project } from '@/types';
import {
  SettingsSection,
  TAB_CONTENT_CLASS,
  type AppConfig,
  type FormProps,
} from './shared';
import { confirmAction } from '@/components/confirm-dialog';
import { PluginSlot } from '@/components/plugin-slot';
import { ProjectIntegrationsSection } from './project-integrations-section';

type BrainTestState = BrainConnectionTestResult | { result: 'request-failed' };

function brainTestMessage(test: BrainTestState, container?: string): string {
  const t = i18next.getFixedT(null, 'project-infra');
  switch (test.result) {
    case 'accepted':
      return t('integrations.brain.test.accepted');
    case 'rejected':
      return t('integrations.brain.test.rejected', { status: test.status });
    case 'error':
      return t('integrations.brain.test.error', { status: test.status });
    case 'no-container':
      return t('integrations.brain.test.noContainer');
    case 'no-token':
      return t('integrations.brain.test.noToken');
    case 'not-found':
      return container?.trim()
        ? t('integrations.brain.test.notFoundNamed', {
            name: container.trim(),
          })
        : t('integrations.brain.test.notFound');
    case 'no-endpoint':
      return t('integrations.brain.test.noEndpoint');
    case 'discovery-failed':
      return t('integrations.brain.test.discoveryFailed');
    case 'unreachable':
      return test.code
        ? t('integrations.brain.test.unreachableCode', { code: test.code })
        : t('integrations.brain.test.unreachable');
    case 'request-failed':
      return t('integrations.brain.test.requestFailed');
    default: {
      const unhandled: never = test;
      return unhandled;
    }
  }
}

interface IntegrationsTabProps extends FormProps {
  project: Project | undefined;
  project_id: string | null;
  config: AppConfig | undefined;
  unlinkMutation: ReturnType<typeof useUnlinkWhatsAppGroup>;
}

export function IntegrationsTab({
  form,
  setForm,
  project,
  project_id,
  config,
  unlinkMutation,
}: IntegrationsTabProps) {
  const { t } = useTranslation('project-infra');
  const [brainTest, setBrainTest] = useState<BrainTestState | 'testing' | null>(
    null,
  );
  const brainTestSeq = useRef(0);

  // Reset when the container or token is edited so a stale result never sticks.
  const clearBrainTest = () => {
    brainTestSeq.current++;
    setBrainTest(null);
  };

  const runBrainTest = async () => {
    const brainAuthToken = form.brainAuthToken?.trim();
    if (!project_id || !brainAuthToken) return;
    const seq = ++brainTestSeq.current;
    setBrainTest('testing');
    let result: BrainTestState;
    try {
      result = await testBrainConnection(project_id, {
        brainContainer: form.brainContainer,
        brainAuthToken,
      });
    } catch {
      result = { result: 'request-failed' };
    }
    if (seq === brainTestSeq.current) setBrainTest(result);
  };

  return (
    <TabsContent
      value="integrations"
      data-ui="project-settings-tab-integrations"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-4">
        {config?.enableWhatsApp && (
          <SettingsSection
            name="whatsapp"
            title="WhatsApp"
            appliesImmediately
            description={t('integrations.whatsapp.description')}
          >
            {project?.jid ? (
              <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Smartphone className="size-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span className="text-sm font-mono truncate text-muted-foreground">
                    {project.jid.split('@')[0]}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0 ml-2"
                  onClick={async () => {
                    const confirmed = await confirmAction(
                      t('integrations.whatsapp.disconnectBody'),
                      {
                        title: t('integrations.whatsapp.disconnectTitle'),
                        confirmLabel: t('integrations.whatsapp.disconnect'),
                        destructive: true,
                      },
                    );
                    if (confirmed) {
                      await unlinkMutation.mutateAsync(project.jid!);
                    }
                  }}
                  disabled={unlinkMutation.isPending}
                >
                  {unlinkMutation.isPending ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    t('integrations.whatsapp.disconnect')
                  )}
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!project_id) return;
                  useStore
                    .getState()
                    .setLinkProjectToWhatsAppProjectId(project_id);
                  useStore.getState().setLinkProjectToWhatsAppDialogOpen(true);
                }}
              >
                <LinkIcon className="size-3.5 mr-1.5" />
                {t('integrations.whatsapp.link')}
              </Button>
            )}
          </SettingsSection>
        )}

        <SettingsSection name="brain" title="Brain">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-brain-container"
              >
                {t('integrations.brain.container.label')}
              </label>
              <Input
                id="settings-brain-container"
                placeholder="carapa-brain-main-agent-1"
                value={form.brainContainer ?? ''}
                onChange={(e) => {
                  clearBrainTest();
                  setForm({
                    ...form,
                    brainContainer: e.target.value,
                  });
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t('integrations.brain.container.hint')}
              </p>
            </div>
            {form.brainContainer && (
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="settings-brain-auth-token"
                >
                  {t('integrations.brain.token.label')}
                </label>
                <Input
                  id="settings-brain-auth-token"
                  type="password"
                  placeholder={
                    form.brainAuthTokenSet
                      ? t('integrations.configuredPlaceholder')
                      : t('integrations.brain.token.placeholder')
                  }
                  value={form.brainAuthToken ?? ''}
                  onChange={(e) => {
                    clearBrainTest();
                    setForm({
                      ...form,
                      brainAuthToken: e.target.value,
                    });
                  }}
                  onBlur={() => void runBrainTest()}
                />
                <p className="text-xs text-muted-foreground">
                  {t('integrations.brain.token.hint')}
                </p>
                {brainTest && (
                  <p
                    className={`text-xs ${
                      brainTest === 'testing'
                        ? 'text-muted-foreground'
                        : brainTest.result === 'accepted'
                          ? 'text-green-700 dark:text-green-400'
                          : 'text-destructive'
                    }`}
                    data-ui="brain-connection-test-result"
                  >
                    {brainTest === 'testing'
                      ? t('integrations.brain.testing')
                      : brainTestMessage(brainTest, form.brainContainer)}
                  </p>
                )}
                {form.brainAuthRejected && !brainTest && (
                  <p
                    className="text-xs text-destructive"
                    data-ui="brain-auth-rejected-warning"
                  >
                    {t('integrations.brain.authRejected', {
                      status: form.brainAuthRejected.status,
                      when: formatRelativeTime(form.brainAuthRejected.at),
                    })}
                  </p>
                )}
              </div>
            )}
          </div>
        </SettingsSection>

        {project_id && <ProjectIntegrationsSection projectId={project_id} />}

        <PluginSlot
          name="project-settings.integrations-fields"
          config={config}
          props={{ form, setForm }}
        />
      </div>
    </TabsContent>
  );
}
