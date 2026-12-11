#!/usr/bin/env node
// Fake `muse` (Muse Code 1.4.28) for govern's tests. Its records follow the captured runs in test/fixtures/muse/.
//   muse --version            prints "muse 1.4.28"
//   muse usage --json         the allowance JSON (exit 0) when $XDG_CONFIG_HOME/muse/auth.json or META_API_KEY exists, else
//                             "muse usage: not logged in: run `muse login` first" (exit 1), as 1.4.28 does
//   muse exec --json …        reads --prompt-file and answers. Like muse, each tool call first runs every PreToolUse hook command in
//                             $XDG_CONFIG_HOME/muse/settings.json (sh -c, the call as Claude-style hook JSON on stdin): {"decision":"block"}
//                             or exit 2 blocks it; a hook that cannot run lets the call through (fail-open, as probed).
//   FAKE_MUSE_ARGV_OUT   append {argv, cwd, env, prompt, settings, auth} (JSON) to this file: env = HOME, the XDG folders, every
//                        MUSE_ variable, META_API_KEY and CLAUDECODE as the child saw them; auth = where auth.json links to
//   FAKE_MUSE_RESULT     the final text (default empty)
//   FAKE_MUSE_TOOLS      a JSON array of {name, path?, content?, find?, replace?} tool calls made before the answer: an allowed
//                        write_file writes content to path (relative to the cwd), edit_file replaces find with replace
//   FAKE_MUSE_NOHOOK     "1": run the tools without asking any hook (a muse that skipped its hooks)
//   FAKE_MUSE_TERMINAL   how the run ends (default completed; failed or cancelled), FAKE_MUSE_REASON its reason
//   FAKE_MUSE_NOUSAGE    "1": no run.usage record
//   FAKE_MUSE_RAW        print this instead of the stream
//   FAKE_MUSE_SLEEP      sleep this many seconds before the answer's model call (after the tool calls, if any)
//   FAKE_MUSE_EXIT       exit with this status after printing
//   FAKE_MUSE_SCRIPT     a JSON file: [{result, write?: {path, text}}, …], one entry per successive call (the last repeats; counter
//                        file prefix FAKE_MUSE_COUNTER), like fake-opencode.ts; the write is a write_file call through the hooks;
//                        NONCE becomes ./probe.txt's text.
import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const cfgDir = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? "", ".config"), "muse");
const dataDir = join(process.env.XDG_DATA_HOME || join(process.env.HOME ?? "", ".local", "share"), "muse");
if (argv[0] === "--version") { process.stdout.write("muse 1.4.28 (fake)\n"); process.exit(0); }
if (argv[0] === "usage") {
  if (process.env.FAKE_MUSE_AUTH === "0" || (!existsSync(join(cfgDir, "auth.json")) && !process.env.META_API_KEY)) {
    process.stderr.write("muse usage: not logged in: run `muse login` first\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ allowance: { asOfMs: 1796987898507, source: "mint", tier: "Muse Code High Usage", weekly: { resetsAtMs: 1797206400000, usedPercent: 1 }, window: { resetsAtMs: 1797005321000, usedPercent: 4 } }, hint: null, reason: null, schemaVersion: 1 }) + "\n");
  process.exit(0);
}
if (argv[0] !== "exec") { process.stderr.write(`fake muse: unsupported ${argv.join(" ")}\n`); process.exit(2); }
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = readFileSync(arg("--prompt-file") ?? "/dev/null", "utf8");
const settingsFile = join(cfgDir, "settings.json");
const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : null;
if (process.env.FAKE_MUSE_ARGV_OUT) {
  const keys = Object.keys(process.env).filter((k) => k.startsWith("MUSE_") || k.startsWith("XDG_") || ["HOME", "META_API_KEY", "CLAUDECODE"].includes(k));
  let auth: string | null = null;
  try { auth = readlinkSync(join(cfgDir, "auth.json")); } catch { auth = null; }
  appendFileSync(process.env.FAKE_MUSE_ARGV_OUT, JSON.stringify({ argv, cwd: process.cwd(), env: Object.fromEntries(keys.map((k) => [k, process.env[k]])), prompt, settings, auth }) + "\n");
}

let text = process.env.FAKE_MUSE_RESULT ?? "";
let tools = JSON.parse(process.env.FAKE_MUSE_TOOLS ?? "[]") as { name: string; path?: string; content?: string; find?: string; replace?: string }[];
const script = process.env.FAKE_MUSE_SCRIPT;
if (script) {
  const counter = process.env.FAKE_MUSE_COUNTER ? `${process.env.FAKE_MUSE_COUNTER}.${createHash("sha256").update(readFileSync(script)).digest("hex").slice(0, 12)}` : "";
  const n = counter && existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  if (counter) writeFileSync(counter, String(n + 1));
  const steps: { result: unknown; write?: { path: string; text: string } }[] = JSON.parse(readFileSync(script, "utf8"));
  const step = steps[Math.min(n, steps.length - 1)]!;
  const probe = existsSync("probe.txt") ? readFileSync("probe.txt", "utf8").trim() : "NO-PROBE-FILE";
  const fill = (s: string) => s.replaceAll("NONCE", probe);
  text = fill(typeof step.result === "string" ? step.result : JSON.stringify(step.result));
  if (step.write) tools = [...tools, { name: "write_file", path: step.write.path, content: fill(step.write.text) }];
}
if (process.env.FAKE_MUSE_RAW !== undefined) { process.stdout.write(process.env.FAKE_MUSE_RAW); process.exit(Number(process.env.FAKE_MUSE_EXIT ?? 0)); }

const session = arg("--session-id") ?? "01a264ce-e7c0-7720-aa79-f950b0e25c16", run = "01a264ce-eabc-7882-a70a-f9ab527ac11d";
const model = arg("--model") ?? "muse-spark-1.3";
let seq = 0;
const emit = (payload_type: string, payload: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify({ schema_version: 1, id: `rec-${seq}`, stream: { kind: "session", id: session }, sequence: ++seq, recorded_at: 1796987611864451 + seq,
    record_type: "event", durability: "durable", causation_id: run, payload_type, payload_schema_version: 1, payload: { command_id: run, run_stream: { id: run, kind: "run" }, ...payload } }) + "\n");
// The session log a killed run leaves behind: one model_completed record per finished model call (captured from 1.4.28).
const log = join(dataDir, "sessions", "2026", "12", "11", session, "session.jsonl");
const logged = (u: { input_tokens: number; output_tokens: number; reasoning_tokens: number }) => {
  mkdirSync(dirname(log), { recursive: true });
  appendFileSync(log, JSON.stringify({ schema_version: 1, payload_type: "runtime.session", payload: { event: { kind: "model_completed", model, usage: { cache_read_tokens: 0, cache_write_tokens: 0, cached_tokens: 0, ...u } }, kind: "run", run_id: run } }) + "\n");
};
const calls: { input_tokens: number; output_tokens: number; reasoning_tokens: number }[] = [];

emit("run.model.configured", { kind: "run_model_configured", model_id: model, provider_id: "meta" });
emit("run.lifecycle.started", { kind: "run_lifecycle" });
/** Ask the hooks about one call, as muse does: undefined to go ahead, else what it was blocked with. */
function hooked(id: string, c: { name: string; path?: string; content?: string; find?: string; replace?: string }): string | undefined {
  if (process.env.FAKE_MUSE_NOHOOK === "1") return undefined;
  const hooks = ((settings?.hooks?.PreToolUse ?? []) as { hooks?: { type: string; command: string }[] }[]).flatMap((h) => h.hooks ?? []);
  for (const h of hooks) {
    const input = { cwd: process.cwd(), hook_event_name: "PreToolUse", model, model_provider: "meta", permission_mode: "bypassPermissions", session_id: session,
      tool_input: { ...(c.path !== undefined ? { path: c.path } : {}), ...(c.content !== undefined ? { content: c.content } : {}), ...(c.find !== undefined ? { find: c.find, replace: c.replace } : {}) },
      tool_name: c.name, tool_use_id: id, transcript_path: null, turn_id: "turn-1" };
    const r = spawnSync("sh", ["-c", h.command], { input: JSON.stringify(input), encoding: "utf8" });
    if (r.status === 2) return (r.stderr ?? "").trim() || "blocked";
    if (r.status !== 0) continue; // a hook that fails to run lets the call through
    let d: { decision?: string; reason?: string } = {};
    try { d = JSON.parse(r.stdout || "{}"); } catch { continue; }
    if (d.decision === "block") return d.reason ?? "blocked";
  }
  return undefined;
}
if (tools.length) {
  for (const [i, c] of tools.entries()) {
    const id = `call_fake${String(i).padStart(4, "0")}`;
    const blocked = hooked(id, c);
    if (blocked !== undefined) { emit("tool.result", { call_id: id, kind: "tool_result", text: `tool blocked by hook: ${blocked}` }); continue; }
    if (c.name === "write_file" && c.path) { const f = resolve(process.cwd(), c.path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, c.content ?? ""); }
    if (c.name === "edit_file" && c.path) { const f = resolve(process.cwd(), c.path); writeFileSync(f, readFileSync(f, "utf8").replace(c.find ?? "", c.replace ?? "")); }
    emit("tool.result", { call_id: id, correlation_facts: { outcome: "success", tool_name: c.name }, kind: "tool_result", text: "ok" });
  }
  calls.push({ input_tokens: 29961, output_tokens: 1175, reasoning_tokens: 908 });
  logged(calls.at(-1)!);
}
if (process.env.FAKE_MUSE_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_MUSE_SLEEP) * 1000);
calls.push({ input_tokens: 31340, output_tokens: 1090, reasoning_tokens: 932 });
logged(calls.at(-1)!);
if (process.env.FAKE_MUSE_NOUSAGE !== "1") {
  const sum = (k: "input_tokens" | "output_tokens" | "reasoning_tokens") => calls.reduce((n, c) => n + c[k], 0);
  emit("run.usage", { allowance: { as_of_ms: 1796987630697, source: "stream", tier: null }, calls: calls.length, cancelled_calls: 0, children_included: false, completed_calls: calls.length, failed_calls: 0, kind: "run_usage",
    models: [{ cached_tokens: 0, calls: calls.length, input_tokens: sum("input_tokens"), model, output_tokens: sum("output_tokens"), reasoning_tokens: sum("reasoning_tokens") }] });
}
const terminal = process.env.FAKE_MUSE_TERMINAL ?? "completed";
emit(`run.terminal.${terminal}`, { kind: "run_terminal", reason: process.env.FAKE_MUSE_REASON ?? null, terminal, ...(terminal === "completed" ? { text } : {}) });
process.exit(Number(process.env.FAKE_MUSE_EXIT ?? 0));
