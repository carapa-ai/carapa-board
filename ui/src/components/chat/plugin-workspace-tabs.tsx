import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { TabsContent, TabsTrigger } from '@/components/ui/tabs';
import { useAppConfig } from '@/hooks/use-app-config';
import {
  getPluginUis,
  type PluginUser,
  type PluginWorkspaceTab,
} from '@/lib/plugin-ui';
import { WorkspaceViewHostContext } from '@/lib/workspace-view-context';
import type { Project } from '@/types';

/** Tab values the chat workspace pane owns; plugin tabs may not reuse them. */
export const CHAT_CORE_TAB_IDS: readonly string[] = [
  'preview',
  'files',
  'changes',
  'browser',
  'app',
  'bash',
];

/** Tab values the objective workspace pane owns; plugin tabs may not reuse them. */
export const OBJECTIVE_CORE_TAB_IDS: readonly string[] = [
  'preview',
  'dashboard',
  'runs',
  'events',
  'files',
  'browser',
  'bash',
  'changes',
];

export interface ResolvedPluginTab {
  plugin: string;
  tab: PluginWorkspaceTab;
}

const reportedConflicts = new Set<string>();

/**
 * Workspace tabs of enabled plugins whose `isVisible` holds, in plugin-name
 * order. A tab id equal to a core id or to an id of an earlier tab is skipped
 * with one `console.error`. `ready` is false until `/api/config` has loaded,
 * i.e. until a requested plugin tab can be judged missing.
 */
export function usePluginWorkspaceTabs(
  coreTabIds: readonly string[],
  project: Project | undefined,
  user: PluginUser | null,
): { tabs: ResolvedPluginTab[]; ready: boolean } {
  const { data: config } = useAppConfig();
  const userId = user?.id;
  const userRole = user?.role;
  return useMemo(() => {
    if (!config) return { tabs: [], ready: false };
    const pluginUser =
      userId === undefined ? null : { id: userId, role: userRole! };
    const used = new Set(coreTabIds);
    const tabs: ResolvedPluginTab[] = [];
    for (const plugin of getPluginUis()) {
      if (!plugin.workspaceTabs) continue;
      if (plugin.isEnabled && !plugin.isEnabled(config)) continue;
      for (const tab of plugin.workspaceTabs) {
        if (used.has(tab.id)) {
          const key = `${plugin.name}:${tab.id}`;
          if (!reportedConflicts.has(key)) {
            reportedConflicts.add(key);
            console.error(
              `[plugin-ui] plugin "${plugin.name}": workspace tab id "${tab.id}" is already used; skipped`,
            );
          }
          continue;
        }
        used.add(tab.id);
        if (tab.isVisible({ project, user: pluginUser })) {
          tabs.push({ plugin: plugin.name, tab });
        }
      }
    }
    return { tabs, ready: true };
  }, [config, coreTabIds, project, userId, userRole]);
}

/** True when an enabled or disabled plugin declares workspace tab `id` (not a core id). */
export function isPluginWorkspaceTabId(
  id: string,
  coreTabIds: readonly string[],
): boolean {
  return (
    !coreTabIds.includes(id) &&
    getPluginUis().some((plugin) =>
      plugin.workspaceTabs?.some((tab) => tab.id === id),
    )
  );
}

function PluginTabTrigger({ plugin, tab }: ResolvedPluginTab) {
  const { t } = useTranslation(`plugin-${plugin}`);
  return <TabsTrigger value={tab.id}>{t(tab.label)}</TabsTrigger>;
}

export function PluginWorkspaceTriggers({
  tabs,
}: {
  tabs: ResolvedPluginTab[];
}) {
  return (
    <>
      {tabs.map(({ plugin, tab }) => (
        <PluginTabTrigger key={tab.id} plugin={plugin} tab={tab} />
      ))}
    </>
  );
}

export function PluginWorkspaceContents({
  tabs,
  projectId,
  project,
  activeTab,
  conversationId,
}: {
  tabs: ResolvedPluginTab[];
  projectId: string;
  project: Project | undefined;
  activeTab: string;
  /** Conversation the pane's composer belongs to; bound into plugin view contexts. */
  conversationId?: string | null;
}) {
  return (
    <>
      {tabs.map(({ plugin, tab: { id, Component } }) => (
        <TabsContent
          key={id}
          value={id}
          forceMount
          data-ui={`plugin-tab-${plugin}-${id}`}
          className="absolute inset-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <WorkspaceViewHostContext.Provider
            value={{ plugin, conversationId: conversationId ?? null }}
          >
            <Component
              projectId={projectId}
              project={project}
              active={activeTab === id}
            />
          </WorkspaceViewHostContext.Provider>
        </TabsContent>
      ))}
    </>
  );
}
