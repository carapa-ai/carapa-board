import { isRecord } from './type-guards.js';

/**
 * Validation rules for UI language packs. Kept free of board config so
 * `scripts/i18n-check.ts` can apply the exact rules the server enforces.
 */

export const LOCALE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
export const LOCALE_NAMESPACE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const LOCALE_FILE_MAX_BYTES = 512 * 1024;
export const LOCALE_MAX_DEPTH = 8;
export const LOCALE_MANIFEST = 'manifest';

/** Reason the value is not a nested object of strings, or null when valid. */
export function describeLocaleContentError(
  value: unknown,
  depth = 1,
): string | null {
  if (!isRecord(value)) return 'expected a JSON object';
  if (depth > LOCALE_MAX_DEPTH) {
    return `nesting deeper than ${LOCALE_MAX_DEPTH} levels`;
  }
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'string') continue;
    if (isRecord(child)) {
      const reason = describeLocaleContentError(child, depth + 1);
      if (reason) return reason;
    } else {
      return `value of "${key}" is not a string`;
    }
  }
  return null;
}

/** Reason the manifest is invalid for its folder `code`, or null when valid. */
export function describeManifestError(
  manifest: unknown,
  code: string,
): string | null {
  if (!isRecord(manifest)) return 'manifest must be a JSON object';
  if (manifest.code !== code) {
    return `"code" must equal the folder name "${code}"`;
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    return '"name" must be a non-empty string';
  }
  for (const field of ['version', 'author']) {
    const value = manifest[field];
    if (value !== undefined && typeof value !== 'string') {
      return `"${field}" must be a string`;
    }
  }
  return null;
}
