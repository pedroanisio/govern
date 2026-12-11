// Transport shapes. Codex events (except its tool items, which are open) and govern's own conversation events are closed: an
// unknown key fails them. Claude
// Code's (and Grok's) result, message and stream events are open: every field govern reads is checked as strictly as
// before, and a key govern does not know is dropped, with one line on stderr the first time it is seen. Claude Code adds
// run metadata in most releases, and before 0.3.10 each addition failed every Claude turn on every squad until govern
// named the new key (2.1.x, 2.1.318, 2.1.322, 2.1.325). Unread harness metadata that is named stays opaque; none of it is
// used as a reply or usage.
import { obj, arr, str, bool, literal, reject, ShapeError, type Shape } from "./shape.ts";

export const OUTPUT_LIMIT = 4 * 1024 * 1024;
export const STREAM_LIMIT = 64 * 1024 * 1024;
const text: Shape<string> = (v, p) => {
  const s = str(v, p);
  if (Buffer.byteLength(s, "utf8") > OUTPUT_LIMIT) reject(p, "string exceeds 4 MiB limit");
  return s;
};
const nonempty: Shape<string> = (v, p) => {
  const s = text(v, p);
  if (!s.trim()) reject(p, "requires a nonempty string");
  return s;
};
const number: Shape<number> = (v, p) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) reject(p, "invalid runtime usage: expected a finite non-negative number");
  return v as number;
};
const count: Shape<number> = (v, p) => {
  const n = number(v, p);
  if (!Number.isSafeInteger(n)) reject(p, "expected a safe integer");
  return n;
};
const opaque: Shape<unknown> = (v) => v;
/** Like obj, but a key the shape does not name is dropped instead of failing the value: for provider metadata only. The
 *  first time this shape sees a path it is reported on stderr (`report`, for tests), never its value. */
export function openObj<R extends Record<string, Shape<unknown>>, O extends Record<string, Shape<unknown>> = {}>(
  required: R, optional: O = {} as O, report: (path: string) => void = (path) => process.stderr.write(`govern: ignored an unknown provider field ${path}\n`),
): ReturnType<typeof obj<R, O>> {
  const closed = obj(required, optional), warned = new Set<string>();
  return (v, p) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return closed(v, p);
    const kept: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(required, k) || Object.hasOwn(optional, k)) kept[k] = x;
      else {
        const path = `${p}.${k}`;
        if (!warned.has(path)) { warned.add(path); report(path); }
      }
    }
    return closed(kept, p);
  };
}
const nullable = <T>(shape: Shape<T>): Shape<T | null> => (v, p) => v === null ? null : shape(v, p);
const counters = {
  input_tokens: number, output_tokens: number, cached_input_tokens: number, cache_write_input_tokens: number,
  reasoning_output_tokens: number, cache_read_input_tokens: number, cache_creation_input_tokens: number,
  reasoning_tokens: number, input: number, output: number, cached: number, cacheWrite: number, reasoning: number, costUsd: number,
  total_tokens: number,
  server_tool_use: obj({}, { web_search_requests: count, web_fetch_requests: count }),
  service_tier: nullable(text), iterations: opaque,
  // Claude Code 2.1.x usage metadata (2.1.219 sends the first three; 2.1.312 adds the rest).
  cache_creation: opaque, inference_geo: opaque, speed: opaque, output_tokens_details: opaque, fallback_credit: opaque,
};
export const transportUsage = openObj({}, counters);
export type TransportUsage = ReturnType<typeof transportUsage>;
/** What an invalid usage report does. "refuse" fails the event (conversation turns). "unknown" reads it as absent: not a
 *  measurement, so the run's spend is unknown (settled as reserved) while its reply is still verified (queue runs); it is
 *  never coerced to zero. */
export type UsagePolicy = "refuse" | "unknown";
const measurement: Shape<TransportUsage | undefined> = (v, p) => {
  try { return transportUsage(v, p); } catch (e) { if (e instanceof ShapeError) return undefined; throw e; }
};
const usageShape = (policy: UsagePolicy): Shape<TransportUsage | undefined> => policy === "unknown" ? measurement : transportUsage;
const metadata = { session_id: text, uuid: text, parent_tool_use_id: nullable(text) };
const resultShape = (policy: UsagePolicy) => openObj({}, {
  type: literal("result"), subtype: text, is_error: bool, result: text, structured_output: opaque,
  num_turns: count, total_cost_usd: number, usage: nullable(usageShape(policy)), errors: arr(text),
  stop_reason: nullable(text), usage_is_incomplete: bool, cost_is_partial: bool,
  duration_ms: number, duration_api_ms: number, modelUsage: opaque, permission_denials: opaque,
  sessionId: text, requestId: text, cwd: text, total_cost_usd_ticks: count,
  // Claude Code 2.1.x run metadata (2.1.219 sends the first seven; 2.1.312 adds the next six; 2.1.322 adds the last
  // eleven, timing detail and credential_expires_at).
  terminal_reason: opaque, api_error_status: opaque, fast_mode_state: opaque, fast_mode_disabled_reason: opaque,
  time_to_request_ms: opaque, ttft_ms: opaque, ttft_stream_ms: opaque, first_content_frame_ms: opaque, queued_turn_count: opaque,
  result_index: opaque, safety_stops: opaque, subagent_stats: opaque, model_usage_since_last_result: opaque,
  // Claude Code 2.1.318 adds request timing, build detail and the login's expiry; none is read.
  credential_expires_at: opaque, time_to_request_phases_ms: opaque, time_to_request_loop_lag_ms: opaque, time_to_request_cpu_ms: opaque,
  time_to_request_major_faults: opaque, turn_start_resume_kind: opaque, process_turn_index: opaque, input_attachments_detail: opaque,
  tool_schema_build_detail: opaque, message_normalization_detail: opaque, request_build_detail: opaque,
  // A later 2.1.318 result, after a turn the session started on its own (a background task's notice), names its origin.
  origin: opaque,
  ...metadata,
});
const RESULT = { refuse: resultShape("refuse"), unknown: resultShape("unknown") };
export type TransportResult = ReturnType<ReturnType<typeof resultShape>>;

/** Decode a Claude/Grok terminal result; absent measurements stay unknown, never coerced to zero. */
export function transportResult(raw: unknown, engine: "claude" | "grok", policy: UsagePolicy = "refuse"): TransportResult {
  const o = RESULT[policy](raw, "$");
  if (engine === "grok" && o.type !== "result") reject("$.type", "missing result type");
  if (o.is_error !== true && (engine === "claude" ? o.subtype === undefined || o.subtype === "success" : o.subtype === "success")) {
    if (o.result === undefined && o.structured_output === undefined) reject("$.result", "missing result string");
  }
  return o;
}
const agentItem = obj({ type: literal("agent_message"), text }, { id: nonempty });
/** A Codex tool item (a command, an MCP call, a web search, a file change). Open: govern reads no tool field beyond type, id and
 *  status, and a Codex release that adds one must not fail the task (0.173 added action and results to web_search). */
const toolItem = openObj({ type: text, id: nonempty }, {
  status: text, command: text, aggregated_output: text, exit_code: nullable(number),
  server: text, tool: text, arguments: opaque, result: opaque, error: opaque, query: text, changes: opaque, action: opaque, results: opaque,
});
const content: Shape<Content> = (raw, p) => {
  const t = eventType(raw, p);
  if (t === "text") return obj({ type: literal("text"), text }, { citations: opaque })(raw, p);
  if (t === "tool_use") return obj({ type: literal("tool_use"), id: nonempty, name: nonempty }, { input: opaque, caller: opaque })(raw, p);
  if (t === "tool_result") return obj({ type: literal("tool_result"), tool_use_id: nonempty }, { is_error: bool, content: opaque })(raw, p);
  // Unconsumed content types (thinking, images, etc.) carry no normalized output.
  return { type: t };
};
interface Content { type: string; text?: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean }
export interface TransportEvent extends Omit<TransportResult, "type"> {
  type: string;
  thread_id?: string;
  message?: string | null | { content: Content[] };
  /** Codex: why the turn failed. Claude: the API error an assistant event reports (2.1.325). */
  error?: { message: string } | string;
  item?: { type: string; id?: string; text?: string; status?: string };
  event?: { type: string; delta?: { type: string; text?: string } };
  /** Claude: the API error an assistant event reports. */
  is_api_error_message?: boolean;
}
/** Reject primitives and missing discriminators before deciding whether an event type is ignored. */
function eventType(raw: unknown, p = "$"): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) reject(p, "event must be an object");
  return nonempty((raw as Record<string, unknown>).type, p + ".type");
}
/** Validate every consumed event shape. Unknown event and item types are ignored because no fields beyond type are read. */
export function transportEvent(engine: "codex" | "claude" | "grok", raw: unknown, policy: UsagePolicy = "refuse"): TransportEvent {
  if (Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8") > STREAM_LIMIT) reject("$", "event exceeds 64 MiB limit");
  const type = eventType(raw);
  if (engine === "codex") {
    if (type === "thread.started") return obj({ type: text, thread_id: nonempty })(raw, "$");
    if (type === "turn.completed") return obj({ type: text }, { usage: usageShape(policy) })(raw, "$");
    if (type === "turn.failed") return obj({ type: text, error: obj({ message: nonempty }) })(raw, "$");
    if (type === "error") return obj({ type: text, message: nonempty })(raw, "$");
    if (["item.started", "item.updated", "item.completed"].includes(type)) {
      const item: Shape<NonNullable<TransportEvent["item"]>> = (v, p) => {
        const t = eventType(v, p);
        if (t === "agent_message") return agentItem(v, p);
        if (["command_execution", "mcp_tool_call", "web_search", "file_change"].includes(t)) return toolItem(v, p);
        return { type: t };
      };
      return obj({ type: text, item })(raw, "$");
    }
  } else {
    if (type === "result") return { ...transportResult(raw, engine, policy), type };
    if (type === "error") return openObj({ type: text }, { message: nullable(text) })(raw, "$");
    if (type === "assistant" || type === "user") return openObj({ type: text, message: openObj({ content: arr(content) }, {
      id: text, type: text, role: text, model: text, stop_reason: nullable(text), stop_sequence: nullable(text), usage: usageShape(policy),
      container: opaque, context_management: opaque, diagnostics: opaque, stop_details: opaque, input_transformations: opaque,
    }) }, { ...metadata, request_id: opaque, timestamp: opaque, tool_use_result: opaque, tool_result_meta: opaque, wire_tool_inputs: opaque,
      thinking_display: opaque, thinking_duration_ms: opaque,
      // Claude Code 2.1.325 sometimes adds how it took in the wire input; not read.
      wire_ingest_context: opaque,
      // Claude Code 2.1.325: an API failure (an expired login, a refused request) is an assistant event naming the error,
      // its text what Claude says about it. Read: the turn fails with it.
      error: nonempty, is_api_error_message: bool })(raw, "$");
    if (type === "stream_event") {
      const delta: Shape<{ type: string; text?: string }> = (v, p) => {
        const t = eventType(v, p);
        return t === "text_delta" ? obj({ type: text, text })(v, p) : { type: t };
      };
      const event: Shape<NonNullable<TransportEvent["event"]>> = (v, p) => {
        const t = eventType(v, p);
        return t === "content_block_delta" ? obj({ type: text, delta }, { index: count })(v, p) : { type: t };
      };
      // Claude Code 2.1.325 adds the API message id, the thinking display mode and time to first token; none is read.
      return openObj({ type: text, event }, { ...metadata, api_message_id: opaque, thinking_display: opaque, ttft_ms: opaque })(raw, "$");
    }
  }
  return { type };
}

/** The result event of an agy stream-json run, as {@link antigravityEvent} returns it. */
export interface AntigravityResult { status: string; response?: string; structured_output?: unknown; num_turns?: number; error?: string; finished_reason?: string;
  usage?: { input_tokens: number; output_tokens: number; thinking_tokens: number; cache_read_tokens: number; total_tokens?: number } }
const agyUsage = obj({ input_tokens: count, output_tokens: count, thinking_tokens: count, cache_read_tokens: count }, { total_tokens: count });
const agyResult = openObj({ status: nonempty }, {
  response: text, structured_output: opaque, num_turns: count, error: text, finished_reason: text, usage: opaque,
  conversation_id: opaque, duration_seconds: opaque, json_schema: opaque,
});
/** One line of `agy --output-format stream-json` (agy 1.5.28, docs/ENGINES.md): events key on `event`, not `type`. Only the
 *  result is read; init and step_update carry no field govern reads, so they are checked to be objects naming their event.
 *  The result is open (agy adds run metadata), its read fields checked: status, response, structured_output, num_turns,
 *  error, finished_reason and usage. Usage that fails its shape reads as absent (the run's spend is unknown), never as zero. */
export function antigravityEvent(raw: unknown): { event: string; result?: AntigravityResult } {
  if (Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8") > STREAM_LIMIT) reject("$", "event exceeds 64 MiB limit");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) reject("$", "event must be an object");
  const event = nonempty((raw as Record<string, unknown>).event, "$.event");
  if (event !== "result") return { event };
  const r = agyResult((raw as Record<string, unknown>).result, "$.result");
  let usage: AntigravityResult["usage"];
  try { usage = r.usage === undefined ? undefined : agyUsage(r.usage, "$.result.usage"); } catch (e) { if (!(e instanceof ShapeError)) throw e; }
  const { usage: _u, conversation_id: _c, duration_seconds: _d, json_schema: _j, ...rest } = r;
  return { event, result: { ...rest, ...(usage ? { usage } : {}) } as AntigravityResult };
}

/** One event of `opencode run --format json`, as {@link opencodeEvent} reads it. */
export interface OpencodeEvent {
  type: string;
  /** text: one finished text part and the assistant message it belongs to */ text?: string; messageID?: string;
  /** step_finish: why the step ended ("stop" ends the turn, "tool-calls" goes on), its dollar cost and its tokens */
  step?: { id: string; messageID: string; reason: string; cost?: number; tokens?: OpencodeTokens };
  /** tool_use: the tool, its call id and whether it ran ("completed") or was refused or failed ("error") */ tool?: { name: string; id: string; status: string };
  /** error: the run failed (opencode 2.5.1: provider.no-route, provider.free-limit, …) */ error?: { type?: string; message: string };
}
/** opencode 2.5.1's step tokens (probed 2026-12-11, docs/ENGINES.md): input excludes the cache reads and writes, and reasoning is
 *  outside output but billed as output (4 in, 805 cache write, 203 out, 352 reasoning = the reported $0.00037853 on claude-haiku-5-5). */
export interface OpencodeTokens { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
const ocTokens = openObj({ input: count, output: count, reasoning: count, cache: openObj({ read: count, write: count }, {}) }, { total: count });
const ocPart = (v: unknown, p: string): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) reject(p, "must be an object");
  return v as Record<string, unknown>;
};
/** One line of `opencode run --format json` (opencode 2.5.1, docs/ENGINES.md). Events key on `type`: step_start, text, reasoning,
 *  tool_use, step_finish and error; there is no result event. The fields govern reads are checked: a text part's text and message,
 *  a finished step's id, reason, cost and tokens, a tool call's name, id and status, an error's message. Tokens that fail their
 *  shape read as absent (the step's spend is unknown), never as zero. Every other event, and every other field, is opaque. */
export function opencodeEvent(raw: unknown): OpencodeEvent {
  if (Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8") > STREAM_LIMIT) reject("$", "event exceeds 64 MiB limit");
  const ev = ocPart(raw, "$");
  const type = nonempty(ev.type, "$.type");
  if (type === "error") {
    const e = ev.error && typeof ev.error === "object" ? ev.error as Record<string, unknown> : {};
    const message = typeof e.message === "string" && e.message.trim() ? text(e.message, "$.error.message") : typeof ev.message === "string" && ev.message.trim() ? text(ev.message, "$.message") : "opencode reported an error with no message";
    return { type, error: { ...(typeof e.type === "string" ? { type: e.type } : {}), message } };
  }
  if (type !== "text" && type !== "step_finish" && type !== "tool_use") return { type };
  const part = ocPart(ev.part, "$.part");
  if (type === "text") return { type, text: text(part.text, "$.part.text"), messageID: nonempty(part.messageID, "$.part.messageID") };
  if (type === "tool_use") {
    const state = ocPart(part.state, "$.part.state");
    return { type, tool: { name: nonempty(part.tool, "$.part.tool"), id: nonempty(part.callID ?? part.id ?? part.partID, "$.part.id"), status: nonempty(state.status, "$.part.state.status") } };
  }
  let tokens: OpencodeTokens | undefined;
  try { tokens = part.tokens === undefined ? undefined : ocTokens(part.tokens, "$.part.tokens") as OpencodeTokens; } catch (e) { if (!(e instanceof ShapeError)) throw e; }
  const cost = part.cost === undefined ? undefined : number(part.cost, "$.part.cost");
  return { type, step: { id: nonempty(part.id, "$.part.id"), messageID: nonempty(part.messageID, "$.part.messageID"), reason: nonempty(part.reason, "$.part.reason"), ...(cost !== undefined ? { cost } : {}), ...(tokens ? { tokens } : {}) } };
}

/** Muse's token counts for one model call or one run (muse 1.4.28, probed 2026-12-11, docs/ENGINES.md). In every probe
 *  reasoning_tokens was at most output_tokens, so it is read as part of output; cached_tokens is part of input (a run of two
 *  ~29k-token calls reported 58,472 input, 28,532 cached). cache_write_tokens is reported per call only. */
export interface MuseTokens { input_tokens: number; output_tokens: number; reasoning_tokens: number; cached_tokens: number; cache_write_tokens?: number }
const museTokens = openObj({ input_tokens: count, output_tokens: count }, { reasoning_tokens: count, cached_tokens: count, cache_read_tokens: count, cache_write_tokens: count, model: opaque, calls: opaque });
const museCounts = (v: unknown, p: string): MuseTokens => {
  const t = museTokens(v, p);
  return { input_tokens: t.input_tokens, output_tokens: t.output_tokens, reasoning_tokens: t.reasoning_tokens ?? 0, cached_tokens: t.cached_tokens ?? t.cache_read_tokens ?? 0, ...(t.cache_write_tokens !== undefined ? { cache_write_tokens: t.cache_write_tokens } : {}) };
};
/** One event of `muse exec --json`, as {@link museEvent} reads it. */
export interface MuseEvent {
  type: string;
  /** run.terminal.*: how the run ended (completed, failed or cancelled), its final text and the reason muse gives */
  terminal?: { kind: string; text?: string; reason?: string };
  /** run.usage: the run's tokens summed over its models, and how many model calls; undefined tokens when they failed their shape */
  usage?: { tokens?: MuseTokens; calls?: number };
  /** tool.result: the call it answers, the tool's name when muse reports one, and whether the tool ran (its result has an outcome:
   *  muse 1.4.28 gives a call its hook blocked a result with no outcome) */ tool?: { id: string; name?: string; ran: boolean };
}
const musePart = (v: unknown, p: string): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) reject(p, "must be an object");
  return v as Record<string, unknown>;
};
/** One line of `muse exec --json` (muse 1.4.28, docs/ENGINES.md): records keyed by `payload_type`, each with a `payload`. Read are
 *  run.terminal.* (its terminal kind, text and reason), run.usage (each model's tokens, summed) and tool.result (its call_id and
 *  tool name). Tokens that fail their shape read as absent (the run's spend is unknown), never as zero. Every other record, and
 *  every other field, is opaque. */
export function museEvent(raw: unknown): MuseEvent {
  if (Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8") > STREAM_LIMIT) reject("$", "event exceeds 64 MiB limit");
  const ev = musePart(raw, "$");
  const type = nonempty(ev.payload_type, "$.payload_type");
  if (type.startsWith("run.terminal.")) {
    const p = musePart(ev.payload, "$.payload");
    return { type, terminal: { kind: nonempty(p.terminal ?? type.slice("run.terminal.".length), "$.payload.terminal"),
      ...(typeof p.text === "string" ? { text: p.text } : {}), ...(typeof p.reason === "string" && p.reason.trim() ? { reason: text(p.reason, "$.payload.reason") } : {}) } };
  }
  if (type === "tool.result") {
    const p = musePart(ev.payload, "$.payload");
    const facts = p.correlation_facts && typeof p.correlation_facts === "object" ? p.correlation_facts as Record<string, unknown> : {};
    return { type, tool: { id: nonempty(p.call_id, "$.payload.call_id"), ...(typeof facts.tool_name === "string" ? { name: facts.tool_name } : {}), ran: typeof facts.outcome === "string" } };
  }
  if (type !== "run.usage") return { type };
  const p = musePart(ev.payload, "$.payload");
  const calls = typeof p.calls === "number" && Number.isSafeInteger(p.calls) && p.calls >= 0 ? p.calls : undefined;
  let tokens: MuseTokens | undefined;
  try {
    if (!Array.isArray(p.models)) reject("$.payload.models", "must be an array");
    tokens = { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cached_tokens: 0 };
    for (const [i, m] of (p.models as unknown[]).entries()) {
      const t = museCounts(m, `$.payload.models[${i}]`);
      tokens.input_tokens += t.input_tokens; tokens.output_tokens += t.output_tokens; tokens.reasoning_tokens += t.reasoning_tokens; tokens.cached_tokens += t.cached_tokens;
    }
  } catch (e) { if (!(e instanceof ShapeError)) throw e; tokens = undefined; }
  return { type, usage: { ...(tokens ? { tokens } : {}), ...(calls !== undefined ? { calls } : {}) } };
}
/** One record of a muse session log (`<data>/muse/sessions/YYYY/MM/DD/<session>/session.jsonl`): the tokens of a finished model
 *  call (a runtime.session record whose event is model_completed), else undefined. A call whose tokens fail their shape throws. */
export function museCallTokens(raw: unknown): MuseTokens | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.payload_type !== "runtime.session" || !r.payload || typeof r.payload !== "object") return undefined;
  const e = (r.payload as Record<string, unknown>).event as Record<string, unknown> | undefined;
  if (!e || typeof e !== "object" || e.kind !== "model_completed") return undefined;
  return museCounts(e.usage, "$.payload.event.usage");
}

/** Closed govern-conversation-v1 events; unknown types are errors, unlike provider metadata events. */
export function commandEvent(raw: unknown) {
  const type = eventType(raw);
  if (type === "done") return obj({ type: literal("done"), text: nonempty }, { usage: transportUsage })(raw, "$");
  if (type === "assistant.delta" || type === "error") return obj({ type: literal("assistant.delta", "error"), text })(raw, "$");
  if (type === "tool.started") return obj({ type: literal("tool.started"), id: nonempty, name: nonempty })(raw, "$");
  if (type === "tool.finished") return obj({ type: literal("tool.finished"), id: nonempty, name: nonempty, ok: bool })(raw, "$");
  return reject("$.type", "unknown adapter event type");
}
