import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SettingsTabNavigation,
  type SettingsTabGroup,
} from '@/components/layout/settings-tab-navigation';

// Tabs in display order, grouped for the desktop rail. On narrow viewports the
// groups collapse (`display: contents`) into one scrollable strip.
const NAV_GROUPS = [
  {
    key: 'project',
    tabs: ['general', 'agents', 'prompts', 'board', 'memory'],
  },
  {
    key: 'codeRuntime',
    tabs: ['repository', 'sandbox', 'deploy', 'integrations'],
  },
  { key: 'personal', tabs: ['preferences'] },
] as const;

interface ProjectSettingsTabNavigationProps {
  activeTab: string;
  showDanger: boolean;
  /** Tabs of modes that are switched off are dimmed and carry an "Off" cue. */
  offTabs: ReadonlySet<string>;
  /** Tabs with draft edits that the footer Save button has not saved yet. */
  dirtyTabs: ReadonlySet<string>;
  /** Tabs holding a validation error that blocks Save. */
  errorTabs: ReadonlySet<string>;
}

/**
 * Thin wrapper over the shared SettingsTabNavigation: resolves the labels and
 * state cues from the project-settings namespace and keeps the exact
 * `project-settings-*` data-ui markers.
 */
export function ProjectSettingsTabNavigation({
  activeTab,
  showDanger,
  offTabs,
  dirtyTabs,
  errorTabs,
}: ProjectSettingsTabNavigationProps) {
  const { t } = useTranslation('project-settings');
  const groups = useMemo<SettingsTabGroup[]>(
    () =>
      NAV_GROUPS.map((group) => ({
        key: group.key,
        label: t(`dialog.nav.${group.key}`),
        tabs: group.tabs.map((tab) => {
          const off = offTabs.has(tab);
          return {
            value: tab,
            label: t(`dialog.tabs.${tab}`),
            offLabel: off ? t('dialog.nav.off') : undefined,
            offHint: off ? t(`dialog.nav.${tab}Off`) : undefined,
            dirty: dirtyTabs.has(tab),
            error: errorTabs.has(tab),
          };
        }),
      })),
    [t, offTabs, dirtyTabs, errorTabs],
  );

  return (
    <SettingsTabNavigation
      groups={groups}
      dangerItem={
        showDanger
          ? { value: 'danger', label: t('dialog.tabs.danger') }
          : undefined
      }
      activeTab={activeTab}
      dataUiPrefix="project-settings"
      unsavedHint={t('dialog.nav.unsaved')}
      errorHint={t('dialog.nav.error')}
    />
  );
}
