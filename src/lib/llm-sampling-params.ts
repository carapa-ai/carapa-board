/**
 * Optional sampling parameters that an OpenAI-compatible endpoint may reject as
 * unknown instead of ignoring them. llama.cpp's server and small proxies answer
 * `400 unknown parameter: presence_penalty`, which used to fail every request
 * against that endpoint (chat turns, reflector chunks alike).
 *
 * A rejection is remembered per endpoint+model for the process lifetime, so
 * later requests leave the parameter out from their first call on.
 */

const OPTIONAL_SAMPLING_PARAMS = [
  'presence_penalty',
  'frequency_penalty',
  'top_k',
  'top_p',
  'temperature',
] as const;

export type OptionalSamplingParam = (typeof OPTIONAL_SAMPLING_PARAMS)[number];

const KNOWN_PARAMS: ReadonlySet<string> = new Set(OPTIONAL_SAMPLING_PARAMS);

/**
 * Wordings that mark a request field as unknown rather than badly valued.
 * `unexpected` covers the schema style `('field' was unexpected)`.
 */
const REJECTION_WORDS =
  '(?:unknown|unrecognized|unsupported|unexpected|not\\s+support(?:ed)?)';

/** Words that may sit between a rejection and the field it is about. */
const FIELD_NOUNS = '(?:parameters?|params?|fields?|options?|arguments?)?';

/** Adverbs that may sit between a field and its rejection. */
const ADVERBS = '(?:currently\\s+|also\\s+|even\\s+|not\\s+)*';

/**
 * The two shapes a rejection takes: the field after the rejection
 * (`unknown parameter: presence_penalty`), and the field before it
 * (`temperature is not supported`, `top_p was unexpected`). Matching the shape
 * rather than the distance keeps a message about something else — `Unknown
 * model: gpt-5`, `Supported levels: low, high` — from being read as a rejection
 * of a field that merely appears nearby.
 */
const REJECTION_PATTERNS = [
  new RegExp(
    `\\b${REJECTION_WORDS}\\s+${FIELD_NOUNS}\\s*[:=]?\\s*["'\`]?([a-z][a-z0-9_]*)`,
    'gi',
  ),
  // The field may be re-named before the verb: `The temperature parameter is
  // not supported`.
  new RegExp(
    `\\b([a-z][a-z0-9_]*)\\b(?:\\s+${FIELD_NOUNS}\\b)*["'\`]?\\s+(?:is|are|was)\\s+${ADVERBS}${REJECTION_WORDS}\\b`,
    'gi',
  ),
] as const;

const NO_REJECTIONS: ReadonlySet<OptionalSamplingParam> = new Set();

/**
 * Providers state the rejection at the start of the body; reading further only
 * risks attributing an unrelated mention in a dump of the request.
 */
const SCAN_LIMIT = 4096;

/** Remembered rejections, keyed by endpoint+model, for the process lifetime. */
const rejections = new Map<string, Set<OptionalSamplingParam>>();

/** Trailing slashes are the same endpoint, so they share one record. */
const rejectionKey = (baseUrl: string, model: string) =>
  `${baseUrl.replace(/\/+$/, '')}\0${model}`;

/**
 * The optional sampling parameter the message rejects: the first one it links
 * to a rejection, so a message naming several fields resolves to a field the
 * provider actually named rather than to the order this module lists them in.
 */
function matchRejectedParam(text: string): OptionalSamplingParam | null {
  const bounded = text.slice(0, SCAN_LIMIT);
  for (const pattern of REJECTION_PATTERNS) {
    for (const match of bounded.matchAll(pattern)) {
      const name = match[1];
      if (KNOWN_PARAMS.has(name)) return name as OptionalSamplingParam;
    }
  }
  return null;
}

/**
 * Read the sampling parameter a provider rejected, e.g.
 * `unknown parameter: presence_penalty` or
 * `temperature is not supported by this endpoint`. An error is read from its
 * usual message surfaces, or the raw response body when the caller has one;
 * null when nothing names an optional sampling parameter, so unrelated 400s
 * (an invalid model, a rejected key) are never retried.
 */
export function parseRejectedSamplingParam(
  err: string | any,
): OptionalSamplingParam | null {
  const surfaces =
    typeof err === 'string'
      ? [err]
      : [
          err?.message,
          err?.error?.message,
          err?.response?.data?.error?.message,
        ];
  for (const surface of surfaces) {
    if (typeof surface !== 'string') continue;
    const param = matchRejectedParam(surface);
    if (param) return param;
  }
  return null;
}

/** Parameters this endpoint+model already rejected. */
function rejectedParams(
  baseUrl: string,
  model: string,
): ReadonlySet<OptionalSamplingParam> {
  return rejections.get(rejectionKey(baseUrl, model)) ?? NO_REJECTIONS;
}

/** Record a rejection; true when it is new, so callers warn exactly once. */
export function rememberRejectedSamplingParam(
  baseUrl: string,
  model: string,
  param: OptionalSamplingParam,
): boolean {
  const key = rejectionKey(baseUrl, model);
  let known = rejections.get(key);
  if (!known) {
    known = new Set();
    rejections.set(key, known);
  }
  if (known.has(param)) return false;
  known.add(param);
  return true;
}

/**
 * True when this request can still send the parameter: as its own field, or
 * through `extra_body`, which the OpenAI SDK forwards verbatim.
 */
export function sendsSamplingParam(
  request: any,
  param: OptionalSamplingParam,
): boolean {
  return (
    request?.[param] !== undefined || request?.extra_body?.[param] !== undefined
  );
}

/**
 * `options` without the sampling parameters this endpoint+model rejected, both
 * as their own fields and inside `extra_body`. The same object is returned
 * when nothing is remembered, so callers pay nothing on the common path.
 */
export function withoutRejectedSamplingParams<T extends object>(
  options: T,
  baseUrl: string,
  model: string,
): T {
  const rejected = rejectedParams(baseUrl, model);
  if (rejected.size === 0) return options;
  const copy: Record<string, unknown> = {
    ...(options as Record<string, unknown>),
  };
  for (const param of rejected) delete copy[param];
  const extraBody = copy.extra_body;
  if (extraBody && typeof extraBody === 'object') {
    const cleaned: Record<string, unknown> = {
      ...(extraBody as Record<string, unknown>),
    };
    let changed = false;
    for (const param of rejected) {
      if (param in cleaned) {
        delete cleaned[param];
        changed = true;
      }
    }
    if (changed) copy.extra_body = cleaned;
  }
  return copy as T;
}

/** Host-only label for logs: never carries credentials or paths from a URL. */
export function endpointHostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'invalid-url';
  }
}
