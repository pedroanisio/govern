#!/usr/bin/env node
// Fake `opencode` (2.5.1) for govern's tests. Its stream follows the captured runs in test/fixtures/opencode/.
//   opencode --version            prints "opencode v2.5.1"
//   opencode auth list …          "OpenCode  Personal  stored"; FAKE_OC_AUTH=0: "No authenticated integrations" (exit 0, as 2.5.1 does)
//   opencode run … --format json  reads the prompt from stdin and answers:
//   FAKE_OC_ARGV_OUT   append {argv, cwd, env, prompt, config} (JSON) to this file: env = HOME, XDG_CONFIG_HOME, every OPENCODE* variable
//                      and CLAUDECODE as the child saw them; config = $XDG_CONFIG_HOME/opencode/opencode.json
//   FAKE_OC_RESULT     the reply text (default empty)
//   FAKE_OC_TOOLS      a JSON array of {name, status} tool calls reported before the reply (status completed or error)
//   FAKE_OC_ERROR      report an error event with this message (type provider.no-route) and exit 1, after any FAKE_OC_TOOLS step
//   FAKE_OC_REASON     the last step's finish reason (default stop)
//   FAKE_OC_NOTOKENS   "1": the steps report no tokens
//   FAKE_OC_RAW        print this instead of the stream
//   FAKE_OC_SLEEP      sleep this many seconds before the reply step (after the tool step, if any)
//   FAKE_OC_EXIT       exit with this status after printing
//   FAKE_OC_SCRIPT     a JSON file: [{result, write?: {path, text}}, …], one entry per successive call (the last repeats; counter file
//                      prefix FAKE_OC_COUNTER), like fake-agy.ts; NONCE becomes ./probe.txt's text.
import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const argv = process.argv.slice(2);
// argv[0] === "models": the listing captured from the real CLI (test/fixtures/models/opencode-2.5.1.txt), or $FAKE_OC_MODELS when set; $FAKE_OC_MODELS_EXIT is its status.
if (argv[0] === "models") {
  if (process.env.FAKE_OC_ARGV_OUT) appendFileSync(process.env.FAKE_OC_ARGV_OUT, JSON.stringify({ argv, env: { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG } }) + "\n");
  process.stdout.write(process.env.FAKE_OC_MODELS ?? readFileSync(new URL("./fixtures/models/opencode-2.5.1.txt", import.meta.url), "utf8"));
  process.exit(Number(process.env.FAKE_OC_MODELS_EXIT ?? 0));
}
if (argv[0] === "--version") { process.stdout.write("opencode v2.5.1\n"); process.exit(0); }
if (argv[0] === "auth" && argv[1] === "list") {
  process.stdout.write(process.env.FAKE_OC_AUTH === "0" ? "No authenticated integrations\n" : "OpenCode  Personal                    stored\n");
  process.exit(0);
}
if (argv[0] !== "run") { process.stderr.write(`fake opencode: unsupported ${argv.join(" ")}\n`); process.exit(2); }
let prompt = "";
try { prompt = readFileSync(0, "utf8"); } catch { prompt = ""; }
const cfgFile = join(process.env.XDG_CONFIG_HOME ?? "", "opencode", "opencode.json");
const config = process.env.XDG_CONFIG_HOME && existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, "utf8")) : null;
if (process.env.FAKE_OC_ARGV_OUT) {
  const keys = Object.keys(process.env).filter((k) => k.startsWith("OPENCODE") || ["HOME", "XDG_CONFIG_HOME", "CLAUDECODE"].includes(k));
  appendFileSync(process.env.FAKE_OC_ARGV_OUT, JSON.stringify({ argv, cwd: process.cwd(), env: Object.fromEntries(keys.map((k) => [k, process.env[k]])), prompt, config }) + "\n");
}

let text = process.env.FAKE_OC_RESULT ?? "";
const script = process.env.FAKE_OC_SCRIPT;
if (script) {
  const counter = process.env.FAKE_OC_COUNTER ? `${process.env.FAKE_OC_COUNTER}.${createHash("sha256").update(readFileSync(script)).digest("hex").slice(0, 12)}` : "";
  const n = counter && existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  if (counter) writeFileSync(counter, String(n + 1));
  const steps: { result: unknown; write?: { path: string; text: string } }[] = JSON.parse(readFileSync(script, "utf8"));
  const step = steps[Math.min(n, steps.length - 1)]!;
  const probe = existsSync("probe.txt") ? readFileSync("probe.txt", "utf8").trim() : "NO-PROBE-FILE";
  const fill = (s: string) => s.replaceAll("NONCE", probe);
  text = fill(typeof step.result === "string" ? step.result : JSON.stringify(step.result));
  if (step.write) { const f = join(process.cwd(), step.write.path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, fill(step.write.text)); }
}
if (process.env.FAKE_OC_RAW !== undefined) { process.stdout.write(process.env.FAKE_OC_RAW); process.exit(Number(process.env.FAKE_OC_EXIT ?? 0)); }

const session = "ses_00000000000000000000000001";
let t = 1796983000000;
const emit = (type: string, part?: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  process.stdout.write(JSON.stringify({ type, timestamp: t++, sessionID: session, ...(part ? { part: { sessionID: session, ...part } } : {}), ...extra }) + "\n");
// captured with claude-haiku-5-5 (2.5.1): input excludes the cache reads and writes, reasoning is outside output
const tokens = (input: number, output: number, reasoning: number, read: number, write: number) =>
  process.env.FAKE_OC_NOTOKENS === "1" ? {} : { tokens: { input, output, reasoning, cache: { read, write } } };
const tools = JSON.parse(process.env.FAKE_OC_TOOLS ?? "[]") as { name: string; status: string }[];
if (tools.length) {
  emit("step_start", { id: "prt_s1", messageID: "msg_1", type: "step-start" });
  for (const [i, c] of tools.entries())
    emit("tool_use", { partID: `prt_t${i}`, messageID: "msg_1", type: "tool", id: `call-${i}`, tool: c.name,
      state: { status: c.status, input: {}, ...(c.status === "completed" ? { output: "ok" } : { error: "Permission denied" }) } });
  emit("step_finish", { id: "prt_f1", messageID: "msg_1", type: "step-finish", reason: "tool-calls", cost: 0.0012, ...tokens(320, 31, 15, 3584, 0) });
}
if (process.env.FAKE_OC_ERROR) {
  emit("error", undefined, { error: { type: "provider.no-route", message: process.env.FAKE_OC_ERROR } });
  process.exit(Number(process.env.FAKE_OC_EXIT ?? 1));
}
if (process.env.FAKE_OC_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_OC_SLEEP) * 1000);
emit("step_start", { id: "prt_s2", messageID: "msg_2", type: "step-start" });
if (text) emit("text", { id: "prt_x2", messageID: "msg_2", type: "text", text });
emit("step_finish", { id: "prt_f2", messageID: "msg_2", type: "step-finish", reason: process.env.FAKE_OC_REASON ?? "stop", cost: 0.00037853, ...tokens(4, 203, 352, 0, 805) });
process.exit(Number(process.env.FAKE_OC_EXIT ?? 0));
