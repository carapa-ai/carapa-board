/** Workspace-tab helpers for third-party MCP App views of conversation tool calls. */

/** `PreviewTab.kind` of a tool-call MCP App workspace tab. */
export const MCP_APP_TAB_KIND = 'mcp-app';

/** Workspace-tab id of one tool call's app view: `mcp-app:<conversationId>:<toolId>`. */
export function mcpAppTabId(conversationId: string, toolId: string): string {
  return `mcp-app:${conversationId}:${toolId}`;
}

/**
 * Parse a workspace-tab id back into its conversation and tool call. The
 * conversation id never contains `:` (UUID), so the first colon after the
 * prefix splits the two; the tool id is the remainder and may contain colons.
 */
export function parseMcpAppTabId(
  id: string,
): { conversationId: string; toolId: string } | null {
  const prefix = `${MCP_APP_TAB_KIND}:`;
  if (!id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  const separator = rest.indexOf(':');
  if (separator <= 0) return null;
  const conversationId = rest.slice(0, separator);
  const toolId = rest.slice(separator + 1);
  if (!toolId) return null;
  return { conversationId, toolId };
}
