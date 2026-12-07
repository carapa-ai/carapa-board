/**
 * The only module plugin UI (`plugins/<name>/ui/`) imports from the board UI,
 * by relative path (`../../../ui/src/plugin-host`). See docs/MODULES.md,
 * "Plugin UI". Keep this list small: everything exported here is a contract
 * with plugins.
 */
import { useContext, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { API_BASE_URL } from '@/lib/api-config';
import { Capacitor } from '@capacitor/core';
import {
  apiErrorFromResponse,
  apiFetch,
  fetchProjects,
  getNativeBinaryDataUrl,
  handleResponse,
  type ApiFetchOptions,
} from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useTheme, type ResolvedTheme } from '@/lib/theme';
import { queryKeys } from '@/lib/query-keys';
import {
  WorkspaceViewHostContext,
  publishWorkspaceViewContext,
  type WorkspaceViewContextInput,
} from '@/lib/workspace-view-context';
import type { PluginUser } from '@/lib/plugin-ui';
import type { AppConfig } from '@/components/layout/project-settings/shared';

export type {
  PluginUi,
  PluginSlotProps,
  PluginSlotComponentProps,
  PluginUser,
  PluginWorkspaceTab,
} from '@/lib/plugin-ui';
export type { AppConfig } from '@/components/layout/project-settings/shared';
export type { ResolvedTheme } from '@/lib/theme';
export type { Project, ProjectSettings } from '@/types';
export type { WorkspaceViewContextFields } from '@/types';
export { useQuery };
export { Input } from '@/components/ui/input';
export { Select, SelectItem } from '@/components/ui/select';
export { Checkbox } from '@/components/ui/checkbox';
export { Button } from '@/components/ui/button';
export { FieldRow } from '@/components/ui/field-row';
export { SearchInput } from '@/components/ui/search-input';
export {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover';
export { Tooltip } from '@/components/ui/tooltip';
export { formatExactTime, formatRelativeTime } from '@/lib/utils';
export { Textarea } from '@/components/ui/textarea';
export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
export {
  WorkspaceToolbar,
  WorkspaceToolbarRow,
} from '@/components/chat/workspace-toolbar';
export {
  ArrowLeft,
  Download,
  Forward,
  Link,
  Mail,
  Paperclip,
  RefreshCw,
  Send,
  SquarePen,
  Star,
} from 'lucide-react';
export { useQueryClient } from '@tanstack/react-query';
export { uiLocale } from '@/lib/i18n';
export { saveBlobAsFile, getNativeBinaryDataUrl } from '@/lib/api';

/** True only when `config` has the key `flag` with the value `true`. */
export function hasConfigFlag(
  config: AppConfig | undefined,
  flag: string,
): boolean {
  return (
    !!config && (config as unknown as Record<string, unknown>)[flag] === true
  );
}

/** GET `path` (for example `/api/<plugin>/items`) from the board API as JSON. */
export async function apiGetJson<T>(path: string): Promise<T> {
  return handleResponse<T>(await apiFetch(API_BASE_URL + path));
}

/** True when running inside the native (Capacitor) app. */
export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * Native app only: write the body of `response` (a binary download) to the
 * cache directory as `fileName` and open it with the system viewer for
 * `contentType`.
 */
export async function openNativeFile(
  response: Response,
  fileName: string,
  contentType: string,
): Promise<void> {
  const [{ Filesystem, Directory }, { FileOpener }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor-community/file-opener'),
  ]);
  const native = getNativeBinaryDataUrl(response);
  const blob = native ? null : await response.blob();
  const base64 =
    native?.base64 ||
    (await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(blob!);
    }));
  const file = await Filesystem.writeFile({
    path: `mail-${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
    data: base64,
    directory: Directory.Cache,
  });
  await FileOpener.open({ filePath: file.uri, contentType });
}

/**
 * Request `path` (for example `/api/<plugin>/items`) from the board API with
 * `init`. A non-OK response throws the board's API error (`errorMessage`, or
 * `Request failed`, is the fallback message). `allowRemoteRetry: false` pins
 * the request to its origin; `binaryResponse` reads a native response as binary.
 */
export async function apiRequest(
  path: string,
  init?: RequestInit,
  options: ApiFetchOptions & { errorMessage?: string } = {},
): Promise<Response> {
  const { errorMessage, ...fetchOptions } = options;
  const response = await apiFetch(API_BASE_URL + path, init, fetchOptions);
  if (!response.ok)
    throw await apiErrorFromResponse(
      response,
      errorMessage ?? 'Request failed',
    );
  return response;
}

/** `t` bound to the plugin's namespace `plugin-<pluginName>`. */
export function usePluginTranslation(pluginName: string) {
  const { t } = useTranslation(`plugin-${pluginName}`);
  return { t };
}

/** The signed-in user's `id` and `role`, or null when nobody is signed in. */
export function useAuthUser(): PluginUser | null {
  const user = useAuth((s) => s.user);
  return useMemo(
    () => (user ? { id: user.id, role: user.role } : null),
    [user],
  );
}

/**
 * The theme actually painted right now (`'light' | 'dark'`), resolved from the
 * stored appearance preference — including the OS preference changing live
 * while the preference is `'system'`. Re-renders on every theme change.
 */
export function useResolvedTheme(): ResolvedTheme {
  return useTheme().resolvedTheme;
}

/**
 * The signed-in user's project list, read through the shared `projects` query
 * cache (the same key the sidebar uses, so no extra request when it is loaded).
 * Pass `enabled: false` to skip fetching, for example while a dialog that
 * needs the list is closed.
 */
export function useProjects(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.projects.all,
    queryFn: fetchProjects,
    staleTime: Infinity,
    enabled: options.enabled ?? true,
  });
}

/**
 * App route that opens `conversationId` of `projectId` in the chat workspace,
 * for links to a conversation of another project.
 */
export function conversationRoute(
  projectId: string,
  conversationId: string,
): string {
  return `/chat/${encodeURIComponent(projectId)}?conversationId=${encodeURIComponent(conversationId)}`;
}

/**
 * Modes a project can render right now (global server flags AND the project's
 * `enabledModes`), in priority order. Use to check that a link into a mode —
 * for example `conversationRoute` — actually opens instead of redirecting.
 */
export { availableProjectModes } from '@/lib/modes';
export type { ProjectMode } from '@/lib/modes';
/**
 * The admin-bypass rule shared with the server: an admin passes membership
 * checks on their own and ownerless projects (their own main included), but on
 * a project owned by another user only that membership level counts. Plugin
 * visibility/write predicates must match the server, not grant every admin.
 */
export { adminBypassesProject } from '@/lib/project-code';

/** Server feature flags (`/api/config`), cached for the session. */
export { useAppConfig } from '@/hooks/use-app-config';

/**
 * The conversation whose composer sits beside the calling plugin's workspace
 * tab (null before a first conversation exists).
 */
export function useActiveConversationId(): string | null {
  return useContext(WorkspaceViewHostContext)?.conversationId ?? null;
}

/**
 * Publishes what the calling plugin's workspace tab currently shows, so the
 * next message sent in that conversation carries it as `workspaceViewContext`
 * (`{ plugin, fields }`; the `label` only feeds the composer chip). Pass
 * `null` — or unmount — to clear it. The plugin name is filled by the host
 * from the tab's plugin, never taken from the plugin.
 */
export function usePublishWorkspaceViewContext(
  value: WorkspaceViewContextInput | null,
): void {
  const plugin = useContext(WorkspaceViewHostContext)?.plugin ?? '';
  const serialized = JSON.stringify(value);
  useEffect(() => {
    publishWorkspaceViewContext(
      plugin,
      serialized === 'null'
        ? null
        : (JSON.parse(serialized) as WorkspaceViewContextInput),
    );
    return () => publishWorkspaceViewContext(plugin, null);
  }, [plugin, serialized]);
}
