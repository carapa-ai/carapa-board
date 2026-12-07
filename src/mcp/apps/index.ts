/**
 * MCP Apps support (extension `io.modelcontextprotocol/ui`, spec 2026-01-26)
 * for the board's MCP servers.
 *
 * First slice: a host that declares the extension in its initialize
 * capabilities gets one extra resource, `ui://carapa-board/lanes`, and
 * `list_tasks` gains `_meta.ui.resourceUri` pointing at it, so the host
 * renders the returned tasks as stage lanes inside the chat. The view is
 * read-only: it never sends a tool call, resource read or any other callback.
 *
 * Everything is registered before `connect` and stays disabled unless the
 * per-session gate in `createMcpHandler` turns UI mode on after initialize,
 * so clients without the extension see a byte-identical `tools/list`, no
 * `ui://` resource and unchanged tool output.
 */
import type {
  McpServer,
  RegisteredResource,
  RegisteredTool,
} from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  LANES_RESOURCE_URI,
  LANES_VIEW_HTML,
  MCP_APP_MIME_TYPE,
} from './lanes-view.js';

/** Extension key hosts declare in `capabilities.extensions`. */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/**
 * True only when the client's initialize capabilities declare the MCP Apps
 * extension as an object whose `mimeTypes` array contains our mime type.
 * Anything else — missing, `{}`, non-array, other types — is off. The read is
 * synchronous and never throws.
 */
export function clientSupportsMcpApps(clientCapabilities: unknown): boolean {
  try {
    if (!clientCapabilities || typeof clientCapabilities !== 'object')
      return false;
    const extensions = (clientCapabilities as { extensions?: unknown })
      .extensions;
    if (!extensions || typeof extensions !== 'object') return false;
    const ui = (extensions as Record<string, unknown>)[MCP_APPS_EXTENSION_ID];
    if (!ui || typeof ui !== 'object') return false;
    const mimeTypes = (ui as { mimeTypes?: unknown }).mimeTypes;
    return Array.isArray(mimeTypes) && mimeTypes.includes(MCP_APP_MIME_TYPE);
  } catch {
    return false;
  }
}

export interface LanesViewHandle {
  /** Turn UI mode on/off for this session. No-op when the state is unchanged. */
  setUiMode(on: boolean): void;
  /** Whether this session currently has UI mode on. */
  isUiMode(): boolean;
}

const lanesViewHandles = new WeakMap<McpServer, LanesViewHandle>();

/** The handle created by {@link registerLanesView} for this server, if any. */
export function getLanesViewHandle(
  server: McpServer,
): LanesViewHandle | undefined {
  return lanesViewHandles.get(server);
}

/**
 * Register the lanes view resource on a fresh server, disabled. Must be
 * called before `server.connect(...)`: `registerCapabilities` throws after
 * connect. The per-session gate enables it only for MCP Apps hosts.
 *
 * @param listTasksTool the registered `list_tasks` tool whose `_meta` gains
 *   `ui.resourceUri` in UI mode (merged with any existing `_meta`).
 */
export function registerLanesView(
  server: McpServer,
  listTasksTool?: RegisteredTool,
): LanesViewHandle {
  const resource: RegisteredResource = server.registerResource(
    'carapa-board-lanes',
    LANES_RESOURCE_URI,
    {
      title: 'CarapaBoard task lanes',
      description:
        'Read-only kanban lanes for list_tasks, rendered inline by MCP Apps hosts.',
      mimeType: MCP_APP_MIME_TYPE,
    },
    (uri) => ({
      contents: [
        {
          uri: uri.toString(),
          mimeType: MCP_APP_MIME_TYPE,
          text: LANES_VIEW_HTML,
        },
      ],
    }),
  );
  resource.disable();

  let uiMode = false;
  const handle: LanesViewHandle = {
    setUiMode(on) {
      if (on === uiMode) return;
      uiMode = on;
      if (on) {
        resource.enable();
        if (listTasksTool) {
          listTasksTool.update({
            _meta: {
              ...(listTasksTool._meta ?? {}),
              ui: { resourceUri: LANES_RESOURCE_URI },
            },
          });
        }
      } else {
        resource.disable();
        if (listTasksTool?._meta) {
          const meta = { ...listTasksTool._meta };
          delete meta.ui;
          listTasksTool.update({ _meta: meta });
        }
      }
    },
    isUiMode() {
      return uiMode;
    },
  };
  lanesViewHandles.set(server, handle);
  return handle;
}
