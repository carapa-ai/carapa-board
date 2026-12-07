import type { WorkspaceViewContextFields } from '../types.js';

// Mirrors the server's workspace view context limits; the App tab tests check parity.
export function validAppViewFields(
  value: unknown,
  plugin: 'app' | 'mcp-app' = 'app',
): value is WorkspaceViewContextFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (keys.length > 20) return false;
  const validString = (v: unknown) =>
    typeof v === 'string' && v.length <= 256 && !v.includes('\0');
  const validItem = (v: unknown) =>
    validString(v) || (typeof v === 'number' && Number.isFinite(v));
  for (const key of keys) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key)) return false;
    const v = fields[key];
    if (typeof v === 'boolean' || validItem(v)) continue;
    if (!Array.isArray(v) || v.length > 50 || !v.every(validItem)) return false;
  }
  return (
    new TextEncoder().encode(JSON.stringify({ plugin, fields })).length <= 4096
  );
}

/**
 * The optional top-level `capabilities` of a `carapa:view-context` message:
 * an array of at most 10 strings of at most 40 chars each. Anything else is
 * ignored on its own (the rest of the message is still handled). The value is
 * remembered per frame document and never published.
 */
export function validAppCapabilities(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 10 &&
    value.every((item) => typeof item === 'string' && item.length <= 40)
  );
}
