/**
 * MCP Apps host protocol items (spec 2026-01-26) shared by the MCP App host
 * frames: protocol version, host info, JSON-RPC shapes and the style variables
 * sent to a view.
 */

/** MCP Apps protocol version this host speaks. */
export const PROTOCOL_VERSION = '2026-01-26';

/** hostInfo sent in the `ui/initialize` answer. */
export const HOST_INFO = { name: 'carapa-board', version: '1.0.0' } as const;

/** JSON-RPC 2.0 method not found, for every request the host does not serve. */
export const METHOD_NOT_FOUND = -32601;

export type JsonRpcMessage = {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

/**
 * Map the board's CSS custom properties and body font to the standardized
 * MCP Apps `styles.variables` names. Only non-empty strings are included; the
 * view falls back to its own defaults for missing ones.
 */
export function readStyleVariables(): Record<string, string> {
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const variables: Record<string, string> = {};
  const set = (name: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) variables[name] = trimmed;
  };
  set('--color-background-primary', root.getPropertyValue('--background'));
  set('--color-background-secondary', root.getPropertyValue('--card'));
  set('--color-text-primary', root.getPropertyValue('--foreground'));
  set('--color-text-secondary', root.getPropertyValue('--muted-foreground'));
  set('--color-border-primary', root.getPropertyValue('--border'));
  set('--border-radius-md', root.getPropertyValue('--radius'));
  set('--font-sans', body.fontFamily);
  return variables;
}

export function isJsonRpcMessage(data: unknown): data is JsonRpcMessage {
  return (
    !!data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    (data as { jsonrpc?: unknown }).jsonrpc === '2.0'
  );
}
