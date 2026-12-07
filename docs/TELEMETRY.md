# Telemetry: memory-recall metrics

CarapaBoard records anonymous, content-free metrics about automatic memory
recall (the memory capsule and the MCP `recall` tool) so we can tell whether
recall helps. **No private content is ever collected**: no prompts, memory
text, queries, file paths, URLs, project or group names, user names,
conversation/task/memory ids, model names, or error messages can leave the
process through this layer. The schema in `src/lib/telemetry/schema.ts` is
closed: any attribute key or value outside it is dropped before it reaches a
sink, and every dropped key increments the `carapa.telemetry.dropped_attributes`
counter.

Two sinks, fed by one allowlist filter that runs once per event (so neither sink
can receive an attribute the other would not):

1. **Local sink (on by default).** Each event is appended as one JSON line to
   `data/telemetry/recall-metrics.jsonl` (configurable via
   `CARAPA_TELEMETRY_LOCAL_PATH`). Each line holds the event name, an ISO
   timestamp, the board version and the allowlisted attributes — and nothing
   else (in particular no install ID). The file rotates at 10 MB and keeps one
   rotated file (`recall-metrics.jsonl.1`). Set `CARAPA_TELEMETRY_LOCAL=off` to
   turn the local sink off.
2. **OTLP export (off by default, opt-in).** Metrics are exported over
   OpenTelemetry Protocol/HTTP (OTLP) so any OTel backend can receive them.
   See [Opting in to OTLP export](#opting-in-to-otlp-export) below.

A sink failure never fails or delays a chat turn or a tool call: the sinks fail
open and log at most one warning per process (export errors at most once per
minute).

## Events and metrics

Counters count events; histograms carry the numeric attributes; allowlisted
enum and boolean attributes become metric attributes. All metric names are
listed here — nothing else is exported.

### `memory_capsule` — counter `carapa.telemetry.memory_capsule`

Recorded once per chat turn whose memory-capsule build runs, i.e. whenever
`MEMORY_CAPSULE_ENGINE` is not `off`.

| Attribute         | Type                      | Range / values                                                                                    | Histogram metric                                  |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `engine`          | enum                      | `llm` \| `shadow` \| `jev`                                                                        | — (metric attribute)                              |
| `selection_mode`  | enum                      | `gated_out` \| `query_plan` \| `no_candidates` \| `jev` \| `llm` \| `lexical_fallback` \| `error` | — (metric attribute)                              |
| `gate_score`      | number, 1 decimal         | 0–2 (present when a gate ran)                                                                     | `carapa.telemetry.memory_capsule.gate_score`      |
| `planned_queries` | bounded integer           | 0–5                                                                                               | `carapa.telemetry.memory_capsule.planned_queries` |
| `candidates`      | bounded integer           | 0–1000                                                                                            | `carapa.telemetry.memory_capsule.candidates`      |
| `injected`        | bounded integer           | 0–100                                                                                             | `carapa.telemetry.memory_capsule.injected`        |
| `injected_chars`  | bounded integer, bucketed | 0–100000, bucketed to the nearest 100                                                             | `carapa.telemetry.memory_capsule.injected_chars`  |
| `duration_ms`     | bounded integer           | 0–600000                                                                                          | `carapa.telemetry.memory_capsule.duration_ms`     |

### `recall_tool` — counter `carapa.telemetry.recall_tool`

Recorded once per MCP `recall` tool call that is not a preview.

| Attribute          | Type            | Range / values                                                                                  | Histogram metric                           |
| ------------------ | --------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `caller_kind`      | enum            | `chat` \| `task` \| `objective` \| `reflector` \| `brain` \| `agent` \| `external` \| `unknown` | — (metric attribute)                       |
| `results`          | bounded integer | 0–1000                                                                                          | `carapa.telemetry.recall_tool.results`     |
| `objective_scoped` | boolean         | `true` \| `false`                                                                               | — (metric attribute)                       |
| `duration_ms`      | bounded integer | 0–600000                                                                                        | `carapa.telemetry.recall_tool.duration_ms` |
| `outcome`          | enum            | `ok` \| `error`                                                                                 | — (metric attribute)                       |

`caller_kind` values:

- `chat`: a call associated with a chat conversation.
- `task`: a call associated with a task.
- `objective`: a call associated with an objective conversation.
- `reflector`: the server-owned memory reflector loop.
- `brain`: a call from the carapa-brain MCP client without a resolved run.
- `agent`: a sandbox agent whose run the board cannot identify.
- `external`: an OAuth client without a resolved run.
- `unknown`: a caller that does not match the other categories.

### `carapa.telemetry.dropped_attributes`

Counter incremented once per attribute key dropped by the allowlist filter
(out-of-schema key, wrong-typed value, out-of-range number).

## What is never collected

Free strings are never allowed in the schema, so telemetry cannot carry:
prompts, memory text, recall queries, file paths, URLs, project or group names,
user names, conversation, task or memory ids, model names, or error messages.
The install ID (below) is the only identifier, and it is never an event or
metric attribute.

## The install ID (export only)

- A random UUIDv4 (`crypto.randomUUID()`), created the first time OTLP export
  starts. It is never derived from the hostname, a MAC address, a user, a
  project, a path or any other host data.
- It exists **only while export is enabled**: an install that never enables
  export never creates the file.
- It is stored in `install-id` in the same telemetry data directory as the local
  JSONL (`data/telemetry/install-id`), reused across restarts, and sent only as
  the OTLP `service.instance.id` resource attribute (alongside
  `service.name=carapa-board` and `service.version` = the board version).
- **Reset it by deleting the file**: the next export start creates a new one.
  If the file holds anything other than a valid UUID it is replaced; if it
  cannot be read or written, that process uses an in-memory random UUID and
  logs one warning, and export continues.

## Opting in or out

- **Local sink (default on):** `CARAPA_TELEMETRY_LOCAL=off` disables it.
  `CARAPA_TELEMETRY_LOCAL_PATH` overrides the JSONL path (default
  `<data dir>/telemetry/recall-metrics.jsonl`).
- **OTLP export (default off):** set `CARAPA_TELEMETRY_EXPORT=otlp` **and**
  configure an endpoint via `CARAPA_TELEMETRY_OTLP_ENDPOINT`, or the standard
  `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, or `OTEL_EXPORTER_OTLP_ENDPOINT`
  (the base endpoint; `/v1/metrics` is appended). Standard `OTEL_*` variables
  alone never start an export — hosts often set them for other tools such as
  the agent CLIs. The standard `OTEL_EXPORTER_OTLP_HEADERS`
  (`key=value,key2=value2`) is honoured for auth. The OTel SDK packages are
  loaded lazily, only when export starts, so default installs never start the
  SDK and make no network requests.

## Collector guidance

We recommend that collectors do **not** store sender IP addresses (or any other
host-identifying data) for these metrics: the install ID is sufficient to group
results per install and to tell restarts apart from new installs.

## Agent CLI telemetry is separate

The agent CLIs (Claude Code, Codex, pi, …) have their own telemetry, which is
not part of this layer and is not configured by these variables. On a CarapaBox
setup, the api-relay keeps the CLIs' telemetry from leaving the box.
