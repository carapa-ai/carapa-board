import type { ComponentType, Dispatch, ReactNode, SetStateAction } from 'react';
import type { AppConfig } from '@/components/layout/project-settings/shared';
import type { Project, ProjectSettings } from '@/types';

/**
 * Plugin UI: `plugins/<name>/ui/index.tsx` default-exports a `PluginUi`. It is
 * compiled into the web bundle at build time (docs/MODULES.md, "Plugin UI").
 */

/** Props each slot passes to the plugin components that contribute to it. */
export interface PluginSlotProps {
  'project-settings.repository-location': {
    id: string;
    value: string;
    disabled: boolean;
    onChange: (value: string) => void;
  };
  'project-settings.repository-fields': {
    form: ProjectSettings;
    setForm: Dispatch<SetStateAction<ProjectSettings>>;
  };
  'project-settings.integrations-fields': {
    form: ProjectSettings;
    setForm: Dispatch<SetStateAction<ProjectSettings>>;
  };
}

export type PluginSlotName = keyof PluginSlotProps;

export type PluginSlotComponentProps<K extends keyof PluginSlotProps> =
  PluginSlotProps[K] & { fallback?: ReactNode };

export interface PluginUser {
  id: string;
  role: string;
}

/** A tab a plugin adds to the chat and objective workspace panes. */
export interface PluginWorkspaceTab {
  /** Tab value; must not equal a core tab id or an id of an earlier plugin. */
  id: string;
  /** Translation key in the plugin's namespace `plugin-<name>`. */
  label: string;
  isVisible: (ctx: {
    project: Project | undefined;
    user: PluginUser | null;
  }) => boolean;
  Component: ComponentType<{
    projectId: string;
    project: Project | undefined;
    active: boolean;
  }>;
  /**
   * Optional. The host calls it just before selecting this tab, when an agent
   * asked to show it (`workspace_tab_show`): `params` is the plain JSON object
   * the tool passed, and the tab decides what it means. The call happens even
   * when the tab is not mounted (the workspace panel was closed), so a tab that
   * needs it to survive until it mounts also remembers the request itself. A tab
   * that ignores the request does nothing; one that does not know the params
   * ignores them.
   */
  onShowRequest?: (projectId: string, params: Record<string, unknown>) => void;
}

export interface PluginUi {
  /** Equals the plugin directory name. */
  name: string;
  /** Absent: always enabled. */
  isEnabled?: (config: AppConfig) => boolean;
  slots?: {
    [K in keyof PluginSlotProps]?: ComponentType<PluginSlotComponentProps<K>>;
  };
  workspaceTabs?: PluginWorkspaceTab[];
  /** Toolset name -> label shown in project settings. */
  toolsetLabels?: Record<string, string>;
  /**
   * Optional. The host calls it on logout and on every login (session-expiry
   * recovery included), next to the core per-user state reset, so the plugin
   * can drop session-scoped UI state such as drafts, the open view or a
   * selection. A throwing hook is caught and logged by the host.
   */
  resetSession?: () => void;
}

let pluginUis: PluginUi[] | undefined;

// Evaluated on first use, not at import: Vite resolves import.meta.glob, but
// `bun test` (which imports modules through the router) does not.
function loadPluginUis(): PluginUi[] {
  // Under vitest no plugin UI is registered, so tests do not depend on which
  // plugins are checked out.
  if (import.meta.env.MODE === 'test') return [];
  const modules = import.meta.glob<unknown>(
    [
      '../../../plugins/*/ui/index.{tsx,ts}',
      '!../../../plugins/app/ui/index.{tsx,ts}',
    ],
    { eager: true, import: 'default' },
  );
  const registered = new Map<string, PluginUi>();
  for (const [path, value] of Object.entries(modules)) {
    const directory = /\/plugins\/([^/]+)\/ui\/index\.tsx?$/.exec(path)?.[1];
    if (!directory || directory === 'app') continue;
    if (
      typeof value === 'object' &&
      value !== null &&
      (value as { name?: unknown }).name === directory
    ) {
      registered.set(directory, value as PluginUi);
    } else if (!registered.has(directory)) {
      console.error(
        `[plugin-ui] plugins/${directory}/ui: default export is not a PluginUi named "${directory}"; skipped`,
      );
    }
  }
  return [...registered.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Registered plugin UIs, sorted by name. */
export function getPluginUis(): PluginUi[] {
  return (pluginUis ??= loadPluginUis());
}

/**
 * Run the `resetSession` hook of every given plugin UI (default: all
 * registered). The host calls this on logout and on every login so no
 * per-user plugin state survives the session. A plugin without the hook is
 * skipped; a throwing hook is logged and does not block the rest.
 */
export function resetPluginSessions(
  plugins: readonly PluginUi[] = getPluginUis(),
): void {
  for (const plugin of plugins) {
    if (typeof plugin.resetSession !== 'function') continue;
    try {
      plugin.resetSession();
    } catch (error) {
      console.error(
        `[plugin-ui] resetSession of plugin "${plugin.name}" threw; skipped`,
        error,
      );
    }
  }
}

/** Label a registered plugin gives `toolset`, else the raw name. */
export function pluginToolsetLabel(toolset: string): string {
  for (const plugin of getPluginUis()) {
    const label = plugin.toolsetLabels?.[toolset];
    if (label) return label;
  }
  return toolset;
}
