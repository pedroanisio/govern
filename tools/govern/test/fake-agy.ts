#!/usr/bin/env node
// Fake `agy` (Antigravity CLI 1.5.28) for govern's tests. Its stream follows the captured runs in test/fixtures/antigravity/.
//   agy --version                 prints 1.5.28
//   agy login --status            "Signed in as someone@example.com (Google OAuth)." and exit 0; FAKE_AGY_LOGIN=1: not signed in, exit 1
//   agy --input-format stream-json --output-format stream-json … reads one {"event":"user","message":{…}} line from stdin and answers:
//   FAKE_AGY_ARGV_OUT   append {argv, cwd, env, prompt, hooks, settings, gate, decisions} (JSON) to this file: env = HOME and any
//                       ANTIGRAVITY_* or CLAUDECODE variable as the child saw them; hooks and settings = the private HOME's
//                       ~/.gemini/config/hooks.json and the --settings file; gate = the gate config the hook command names
//   FAKE_AGY_RESULT     the response text (default empty); with --json-schema, a JSON object here is also the structured_output
//   FAKE_AGY_STATUS     the result's status (default SUCCESS); FAKE_AGY_ERROR its error; FAKE_AGY_FINISHED its finished_reason
//   FAKE_AGY_NOUSAGE    "1": no usage in the result
//   FAKE_AGY_CALLS      a JSON array of toolCall objects ({name, args}) run through the PreToolUse hook of hooks.json, as agy does
//                       before each tool; each decision is recorded in `decisions`, and a write_file call the gate allows is done.
//                       A Path starting {CWD} is made absolute in agy's working folder.
//   FAKE_AGY_UNGATED    a JSON array of tool names the stream reports as run (state DONE) without any hook having been asked
//   FAKE_AGY_RAW        print this instead of the stream
//   FAKE_AGY_SLEEP      sleep this many seconds before answering; FAKE_AGY_PARTIAL: NDJSON lines printed before that sleep
//   FAKE_AGY_EXIT       exit with this status after printing
//   FAKE_AGY_SCRIPT     a JSON file: [{result, write?: {path, text}}, …], one entry per successive call (the last repeats; counter file
//                       prefix FAKE_AGY_COUNTER), like fake-grok.ts; NONCE becomes ./probe.txt's text.
import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const argv = process.argv.slice(2);
// argv[0] === "models": the listing captured from the real CLI (test/fixtures/models/agy-1.5.28.txt), or $FAKE_AGY_MODELS when set; $FAKE_AGY_MODELS_EXIT is its status.
if (argv[0] === "models") {
  process.stdout.write(process.env.FAKE_AGY_MODELS ?? readFileSync(new URL("./fixtures/models/agy-1.5.28.txt", import.meta.url), "utf8"));
  process.exit(Number(process.env.FAKE_AGY_MODELS_EXIT ?? 0));
}
if (argv[0] === "--version") { process.stdout.write("1.5.28\n"); process.exit(0); }
if (argv[0] === "login" && argv[1] === "--status") {
  if (process.env.FAKE_AGY_LOGIN === "1") { process.stdout.write("Not signed in. Run agy login.\n"); process.exit(1); }
  process.stdout.write("Signed in as someone@example.com (Google OAuth).\n");
  process.exit(0);
}
const opt = (name: string): string | undefined => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
let prompt = "";
try {
  const line = readFileSync(0, "utf8").split("\n").find((l) => l.trim());
  const m = line ? JSON.parse(line) as { event?: string; message?: { content?: string } } : undefined;
  if (m?.event !== "user" || typeof m.message?.content !== "string") { process.stdout.write(JSON.stringify({ event: "result", result: { status: "ERROR", response: "", error: "stream input message is missing the \"event\" field", num_turns: 0 } }) + "\n"); process.exit(1); }
  prompt = m.message.content;
} catch { prompt = ""; }

const home = process.env.HOME ?? "";
const hooksFile = join(home, ".gemini", "config", "hooks.json");
const hooks = existsSync(hooksFile) ? JSON.parse(readFileSync(hooksFile, "utf8")) as Record<string, { PreToolUse?: { hooks: { command: string }[] }[] }> : null;
const settingsFile = opt("--settings");
const settings = settingsFile && existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : null;
const commands = hooks ? Object.values(hooks).flatMap((h) => (h.PreToolUse ?? []).flatMap((x) => x.hooks.map((y) => y.command))) : [];
const gateFile = commands[0]?.match(/'([^']*gate\.json)'/)?.[1];
const gate = gateFile && existsSync(gateFile) ? JSON.parse(readFileSync(gateFile, "utf8")) : null;

/** What agy does before a tool: each PreToolUse command, through sh -c, with the call on stdin; any deny wins. */
const decisions: { name: string; decision: string; reason?: string }[] = [];
// The tool steps the stream reports. FAKE_AGY_UNGATED names tools that ran without any hook, as agy does when its hook fails.
const steps: { name: string; state: string }[] = (JSON.parse(process.env.FAKE_AGY_UNGATED ?? "[]") as string[]).map((name) => ({ name, state: "DONE" }));
for (const raw of JSON.parse(process.env.FAKE_AGY_CALLS ?? "[]") as { name: string; args?: Record<string, unknown> }[]) {
  // A Path that starts with {CWD} names the run's folder, which the test cannot know before the dispatcher makes it.
  const path = raw.args?.Path;
  const call = typeof path === "string" && path.startsWith("{CWD}") ? { ...raw, args: { ...raw.args, Path: process.cwd() + path.slice(5) } } : raw;
  let decision = "allow", reason: string | undefined;
  for (const c of commands) {
    const r = spawnSync("sh", ["-c", c], { input: JSON.stringify({ toolCall: { id: "toolu_01", ...call }, stepIdx: 1, cwd: process.cwd(), hookEventName: "PreToolUse" }), encoding: "utf8" });
    if (r.status !== 0) continue; // agy 1.5.28: a hook that fails to run does not stop the call (fail-open)
    let d: { decision?: string; reason?: string } = {};
    try { d = JSON.parse(r.stdout || "{}"); } catch { /* unreadable: no decision */ }
    if (d.decision !== "allow") { decision = "deny"; reason = d.reason; } // a reply without "allow" stops the call, as agy does
  }
  decisions.push({ name: call.name, decision, ...(reason ? { reason } : {}) });
  steps.push({ name: call.name, state: decision === "allow" ? "DONE" : "ERROR" });
  if (decision === "allow" && call.name === "write_file" && typeof call.args?.Path === "string") {
    mkdirSync(dirname(call.args.Path), { recursive: true });
    writeFileSync(call.args.Path, String(call.args.Content ?? ""));
  }
}

const SEAL = ["HOME", "CLAUDECODE", "ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_TRAJECTORY_ID"];
if (process.env.FAKE_AGY_ARGV_OUT)
  appendFileSync(process.env.FAKE_AGY_ARGV_OUT, JSON.stringify({ argv, cwd: process.cwd(), env: Object.fromEntries(SEAL.map((k) => [k, process.env[k] ?? null])), prompt, hooks, settings, gate, decisions }) + "\n");

let text = process.env.FAKE_AGY_RESULT ?? "";
const script = process.env.FAKE_AGY_SCRIPT;
if (script) {
  const counter = process.env.FAKE_AGY_COUNTER ? `${process.env.FAKE_AGY_COUNTER}.${createHash("sha256").update(readFileSync(script)).digest("hex").slice(0, 12)}` : "";
  const n = counter && existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  if (counter) writeFileSync(counter, String(n + 1));
  const steps: { result: unknown; write?: { path: string; text: string } }[] = JSON.parse(readFileSync(script, "utf8"));
  const step = steps[Math.min(n, steps.length - 1)]!;
  const probe = existsSync("probe.txt") ? readFileSync("probe.txt", "utf8").trim() : "NO-PROBE-FILE";
  const fill = (s: string) => s.replaceAll("NONCE", probe);
  text = fill(typeof step.result === "string" ? step.result : JSON.stringify(step.result));
  if (step.write) { const f = join(process.cwd(), step.write.path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, fill(step.write.text)); }
}
if (process.env.FAKE_AGY_PARTIAL) writeFileSync(1, readFileSync(process.env.FAKE_AGY_PARTIAL, "utf8"));
if (process.env.FAKE_AGY_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_AGY_SLEEP) * 1000);
if (process.env.FAKE_AGY_RAW !== undefined) process.stdout.write(process.env.FAKE_AGY_RAW);
else {
  const id = "00000000-0000-4000-8000-000000000001";
  const emit = (e: unknown) => process.stdout.write(JSON.stringify(e) + "\n");
  emit({ event: "init", conversation_id: id, init: { cwd: process.cwd(), tools: ["read_file", "write_to_file"], permission_mode: "request-review" } });
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 0, state: "DONE", step_type: "user_input" } });
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "DONE", step_type: "agent_response", text_delta: text, usage: { input_tokens: 2630, output_tokens: 31, thinking_tokens: 27, cache_read_tokens: 7806, total_tokens: 2661 } } });
  for (const [i, st] of steps.entries()) {
    const step = { conversation_id: id, step_index: 2 + i, step_type: st.name === "invoke_subagent" ? "subagent" : "tool", tool_name: st.name };
    emit({ event: "step_update", step_update: { ...step, state: "ACTIVE" } });
    emit({ event: "step_update", step_update: { ...step, state: st.state, duration_seconds: 0.1 } });
  }
  const status = process.env.FAKE_AGY_STATUS ?? "SUCCESS";
  let structured: unknown;
  if (opt("--json-schema")) try { const v = JSON.parse(text); if (v && typeof v === "object") structured = v; } catch { /* prose: no structured output */ }
  emit({ event: "result", result: { conversation_id: id, status, response: status === "SUCCESS" ? text : "", duration_seconds: 1.5, num_turns: 1,
    ...(structured !== undefined ? { structured_output: structured } : {}),
    ...(process.env.FAKE_AGY_ERROR ? { error: process.env.FAKE_AGY_ERROR } : {}), ...(process.env.FAKE_AGY_FINISHED ? { finished_reason: process.env.FAKE_AGY_FINISHED } : {}),
    // the CLI's own json: cache_read_tokens is outside input_tokens, total = input + output (captured: 2630 + 31 = 2661, 7806 cache read)
    ...(process.env.FAKE_AGY_NOUSAGE === "1" ? {} : { usage: { input_tokens: 2630, output_tokens: 31, thinking_tokens: 27, cache_read_tokens: 7806, total_tokens: 2661 } }) } });
}
process.exit(Number(process.env.FAKE_AGY_EXIT ?? 0));
