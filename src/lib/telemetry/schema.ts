/**
 * Closed telemetry schema for the memory-recall metrics (docs/TELEMETRY.md).
 *
 * This module owns every event name, metric name, attribute key and attribute
 * type that may leave the process. Free strings are never allowed, so telemetry
 * cannot carry prompts, memory text, queries, file paths, URLs, project or
 * group names, user names, conversation/task/memory ids, model names or error
 * messages. The only identifier is the install ID, and it is never an event or
 * metric attribute (it travels only as the OTLP `service.instance.id` resource
 * attribute).
 *
 * Every attribute is one of:
 * - an enum with listed values,
 * - a boolean,
 * - a bounded integer (optionally bucketed to a multiple of `bucket`),
 * - a number rounded to one decimal.
 *
 * Any other key, or any value outside these types, is dropped by
 * {@link filterTelemetryEvent} before it reaches a sink, and each dropped key
 * increments the `carapa.telemetry.dropped_attributes` counter.
 */

export type TelemetryAttributeValue = string | number | boolean;

type EnumAttribute = { kind: 'enum'; values: readonly string[] };
type BooleanAttribute = { kind: 'boolean' };
type IntAttribute = { kind: 'int'; min: number; max: number; bucket?: number };
type DecimalAttribute = { kind: 'decimal1'; min: number; max: number };
type AttributeSpec =
  | EnumAttribute
  | BooleanAttribute
  | IntAttribute
  | DecimalAttribute;

export interface TelemetryEventSpec {
  /** OTLP counter metric name for the event count. */
  counter: string;
  attributes: Record<string, AttributeSpec>;
}

export const TELEMETRY_EVENTS = {
  /** One per chat turn whose memory-capsule build runs (engine not `off`). */
  memory_capsule: {
    counter: 'carapa.telemetry.memory_capsule',
    attributes: {
      engine: { kind: 'enum', values: ['llm', 'shadow', 'jev'] },
      selection_mode: {
        kind: 'enum',
        values: [
          'gated_out',
          'query_plan',
          'no_candidates',
          'jev',
          'llm',
          'lexical_fallback',
          'error',
        ],
      },
      gate_score: { kind: 'decimal1', min: 0, max: 2 },
      planned_queries: { kind: 'int', min: 0, max: 5 },
      candidates: { kind: 'int', min: 0, max: 1000 },
      injected: { kind: 'int', min: 0, max: 100 },
      injected_chars: { kind: 'int', min: 0, max: 100000, bucket: 100 },
      duration_ms: { kind: 'int', min: 0, max: 600000 },
    },
  },
  /** One per MCP `recall` tool call that is not a preview. */
  recall_tool: {
    counter: 'carapa.telemetry.recall_tool',
    attributes: {
      caller_kind: {
        kind: 'enum',
        values: [
          'chat',
          'task',
          'objective',
          'reflector',
          'brain',
          'agent',
          'external',
          'unknown',
        ],
      },
      results: { kind: 'int', min: 0, max: 1000 },
      objective_scoped: { kind: 'boolean' },
      duration_ms: { kind: 'int', min: 0, max: 600000 },
      outcome: { kind: 'enum', values: ['ok', 'error'] },
    },
  },
} as const satisfies Record<string, TelemetryEventSpec>;

export type TelemetryEventName = keyof typeof TELEMETRY_EVENTS;

/** Counter incremented once per attribute key dropped by the allowlist filter. */
export const DROPPED_ATTRIBUTES_COUNTER = 'carapa.telemetry.dropped_attributes';

/** OTLP histogram metric name for a numeric attribute of an event. */
export function histogramMetricName(
  event: TelemetryEventName,
  attribute: string,
): string {
  return `${TELEMETRY_EVENTS[event].counter}.${attribute}`;
}

export interface FilteredTelemetryEvent {
  /** Allowlisted attributes with their validated (and possibly rounded/bucketed) values. */
  attributes: Record<string, TelemetryAttributeValue>;
  /** Numeric attributes, exported as histogram values. */
  numeric: Record<string, number>;
  /** Enum and boolean attributes, exported as metric attributes. */
  categorical: Record<string, string | boolean>;
  /** Number of input keys dropped by the allowlist filter. */
  dropped: number;
}

function checkAttribute(
  spec: AttributeSpec,
  value: unknown,
): TelemetryAttributeValue | undefined {
  switch (spec.kind) {
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value)
        ? value
        : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'int': {
      if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
      // Bounds and integrality are validated on the original value, before
      // any bucketing: an out-of-range number is dropped, never clamped.
      if (!Number.isInteger(value) || value < spec.min || value > spec.max)
        return undefined;
      if (!spec.bucket) return value;
      const bucketed = Math.round(value / spec.bucket) * spec.bucket;
      return bucketed >= spec.min && bucketed <= spec.max
        ? bucketed
        : undefined;
    }
    case 'decimal1': {
      if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
      // The range check runs on the original value, before rounding: 2.04 is
      // out of range for a 0-2 gate score and must be dropped, not rounded to 2.
      if (value < spec.min || value > spec.max) return undefined;
      return Math.round(value * 10) / 10;
    }
  }
}

/**
 * The single allowlist filter. It runs once per event, before the local sink
 * and the OTLP sink, so neither sink can receive an attribute the other would
 * not. Unknown keys, wrong-typed values and out-of-range numbers are dropped
 * and counted in `dropped`.
 */
export function filterTelemetryEvent(
  name: TelemetryEventName,
  raw: Record<string, unknown>,
): FilteredTelemetryEvent {
  const spec = TELEMETRY_EVENTS[name];
  const attributes: Record<string, TelemetryAttributeValue> = {};
  const numeric: Record<string, number> = {};
  const categorical: Record<string, string | boolean> = {};
  let dropped = 0;
  const attributeSpecs: Record<string, AttributeSpec> = spec.attributes;
  for (const [key, value] of Object.entries(raw)) {
    // An explicitly undefined value means "attribute absent", not a drop.
    if (value === undefined) continue;
    const attrSpec = attributeSpecs[key];
    const checked = attrSpec ? checkAttribute(attrSpec, value) : undefined;
    if (checked === undefined) {
      dropped += 1;
      continue;
    }
    attributes[key] = checked;
    if (typeof checked === 'number') numeric[key] = checked;
    else categorical[key] = checked;
  }
  return { attributes, numeric, categorical, dropped };
}
