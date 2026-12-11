// The muse engine (Muse Code): its result decoding against records captured from muse 1.4.28 (test/fixtures/muse), govern's
// PreToolUse gate, the after-check that matches the gate's log to the stream by call id, the spend of a killed run read from its
// session log, the seal's environment, the sealed queue run through test/fake-muse.ts (which runs the gate as muse does), the
// self-test, approvals, work segments and --to auto (doctor's muse checks are in test/doctor.test.ts). No test reaches the real muse: makeEnv pins GOVERN_MUSE_BIN to the fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { makeEnv, govern, jsonl, write, fixture, type Env } from "./helpers.ts";
import { museResult, museUngated, museSessionSpent, museEnv } from "../lib/queue.ts";
import { decide } from "../lib/muse-gate.ts";
import { origin, type Ancestry } from "../lib/approval.ts";
import { chooseRunner } from "../lib/tune.ts";

const ACK = JSON.stringify({ kind: "ACK", summary: "looks right", body: "ok" });

function env(): Env {
  const e = makeEnv("muse");
  Object.assign(e.env, { GOVERN_QUEUE: join(e.root, "queue"), GOVERN_CAPABILITIES: join(e.root, "caps"), XDG_CONFIG_HOME: join(e.env.HOME, ".config") });
  mkdirSync(join(e.root, "caps"), { recursive: true });
  return e;
}
const calls = (e: Env) => jsonl(join(e.root, "muse.log"));
const captured = (name: string) => readFileSync(fixture(`muse/${name}`), "utf8");
const rec = (payload_type: string, payload: Record<string, unknown>) => JSON.stringify({ schema_version: 1, payload_type, payload });

// ---------------------------------------------------------------- decoding what muse prints

test("result: a captured muse 1.4.28 run gives its completed terminal's text as the reply, and run.usage as its spend", () => {
  const r = museResult(captured("muse-1.4.28-gate-run.jsonl"), 0, "", undefined, 900);
  assert.equal(r.error, undefined);
  assert.equal(JSON.parse(r.text!).kind, "ACK");
  assert.deepEqual(r.usage, { input: 61301, cached: 0, cacheWrite: 0, output: 2265, reasoning: 1840 });
  assert.equal(r.turns, 2, "model calls");
  assert.equal(r.spendUnknown, undefined);
});

test("result: a timeout, a missing binary, a line that is not JSON, no terminal, a failed run, no text or no usage each fail with their reason", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  assert.deepEqual(museResult("", null, "", err("ETIMEDOUT"), 60), { error: "timed out after 60s", spendUnknown: true });
  assert.deepEqual(museResult(undefined, null, "", err("ENOENT"), 60), { error: "ENOENT" }, "never started: nothing spent");
  assert.match(museResult("{not json\n", 0, "", undefined, 60).error!, /^invalid JSON on line 1/);
  assert.match(museResult(`${rec("tool.result", { text: "x" })}\n`, 0, "", undefined, 60).error!, /\$\.payload\.call_id/);
  const usage = rec("run.usage", { calls: 1, models: [{ model: "m", calls: 1, input_tokens: 10, cached_tokens: 4, output_tokens: 5, reasoning_tokens: 2 }] });
  const done = (text?: string) => rec("run.terminal.completed", { terminal: "completed", reason: null, ...(text !== undefined ? { text } : {}) });
  assert.match(museResult(`${usage}\n`, null, "killed", undefined, 60).error!, /^no terminal record/);
  const failed = museResult(`${usage}\n${rec("run.terminal.failed", { terminal: "failed", reason: "model step limit reached" })}\n`, 1, "", undefined, 60);
  assert.equal(failed.error, "the run ended failed: model step limit reached");
  assert.equal(failed.spendUnknown, true);
  assert.equal(failed.usagePartial, true, "what the run reported is kept, as a lower bound");
  assert.equal(museResult(`${usage}\n${done("")}\n`, 0, "", undefined, 60).error, "the run completed with no text");
  assert.match(museResult(`${usage}\n${done("hi")}\n`, 3, "boom", undefined, 60).error!, /^exit 3: boom/);
  const ok = museResult(`${usage}\n${done("hi")}\n`, 0, "", undefined, 60);
  assert.deepEqual(ok.usage, { input: 10, cached: 4, cacheWrite: 0, output: 5, reasoning: 2 });
  const unmeasured = museResult(`${done("hi")}\n`, 0, "", undefined, 60);
  assert.equal(unmeasured.error, undefined);
  assert.equal(unmeasured.spendUnknown, true, "no run.usage: the spend is unknown, never zero");
  const bad = museResult(`${rec("run.usage", { models: [{ input_tokens: -1, output_tokens: 1 }] })}\n${done("hi")}\n`, 0, "", undefined, 60);
  assert.equal(bad.usage, undefined, "tokens that fail their shape read as absent");
  assert.equal(bad.spendUnknown, true);
});

test("a killed run's spend is read from the session log in its private HOME: every finished model call, once", () => {
  const home = makeEnv("muse-home").root;
  assert.equal(museSessionSpent(home), undefined, "no session log: nothing known");
  write(join(home, ".local", "share", "muse", "sessions", "2026", "12", "11", "01a264ce-e7c0-7720-aa79-f950b0e25c16", "session.jsonl"), captured("muse-1.4.28-session.jsonl"));
  assert.deepEqual(museSessionSpent(home), { input: 29961 + 31340, cached: 0, cacheWrite: 0, output: 1175 + 1090, reasoning: 908 + 932 },
    "the captured session's two calls add up to the run.usage of the same run");
});

// ---------------------------------------------------------------- the gate and the after-check

test("the gate: read tools anywhere; write tools only inside the task's folder, from it, and never in .muse, .mcp.json, .claude or .git; anything else blocked", () => {
  const root = realpathSync(makeEnv("muse-gate").root);
  const g = { read: ["read_file", "search"], write: ["write_file", "edit_file"], root, protect: [".muse", ".mcp.json", ".claude", ".git"] };
  const call = (tool_name: string, path?: string, cwd = root) => ({ tool_name, tool_input: path === undefined ? {} : { path }, tool_use_id: "call_1", cwd });
  assert.equal(decide(g, call("read_file", "/etc/hostname")), undefined, "reads are not held to the folder");
  assert.equal(decide(g, call("search")), undefined);
  assert.equal(decide(g, call("write_file", "out.txt")), undefined, "relative to the task's folder");
  assert.equal(decide(g, call("edit_file", join(root, "sub", "x.ts"))), undefined);
  assert.match(decide(g, call("write_file", "../escape.txt"))!, /only inside the task's folder/);
  assert.match(decide(g, call("write_file", "/tmp/elsewhere.txt"))!, /only inside the task's folder/);
  assert.match(decide(g, call("write_file", "file:///tmp/x"))!, /needs a plain path/);
  for (const p of [".muse/settings.json", "sub/.mcp.json", ".claude/settings.json", ".git/hooks/post-checkout"]) assert.match(decide(g, call("write_file", p))!, /may not write in/, p);
  assert.match(decide(g, call("write_file", "out.txt", "/tmp"))!, /was called from "\/tmp", not the task's folder/);
  assert.match(decide(g, call("write_file"))!, /names no path/);
  for (const t of ["workflow", "memory", "cron_create", "report_progress", "image_generation"]) assert.match(decide(g, call(t))!, /is not granted to this profile/, t);
  assert.match(decide(g, {})!, /names no tool/);
  assert.match(decide({ ...g, write: [] }, call("write_file", "out.txt"))!, /is not granted/);
});

test("after-check: every tool result must match an allow in the gate's log by call id; a blocked call is not counted, an unasked one is", () => {
  const stream = captured("muse-1.4.28-gate-run.jsonl");
  const ids = [...stream.matchAll(/"call_id":"(call_[0-9a-f]+)"/g)].map((m) => m[1]!);
  assert.equal(ids.length, 3);
  const log = (d: string[]) => d.map((decision, i) => JSON.stringify({ id: ids[i], name: "x", decision })).join("\n");
  assert.deepEqual(museUngated(stream, log(["allow", "allow", "deny"])), [], "the probe's gate: read, write inside, write outside blocked");
  assert.deepEqual(museUngated(stream, log(["allow", "allow"])), ["an unnamed tool ×1"], "a result the gate never decided on counts, even one with no outcome");
  assert.deepEqual(museUngated(stream, log(["allow"])), ["write_file ×1", "an unnamed tool ×1"], "a write the gate never saw ran without it");
  assert.deepEqual(museUngated(stream, ""), ["read_file ×1", "write_file ×1", "an unnamed tool ×1"], "no gate log at all: every tool result is ungated");
  assert.deepEqual(museUngated(stream, log(["allow", "deny", "deny"])), ["write_file ×1"], "a call the gate blocked whose result shows it ran");
});

test("after-check: write_todos, which muse runs without asking its hooks (probed), is let through by name; nothing else is", () => {
  const stream = captured("muse-1.4.28-unhooked.jsonl"), log = captured("muse-1.4.28-unhooked.gate.log");
  assert.deepEqual(museUngated(stream, log), []);
  assert.deepEqual(museUngated(stream.replaceAll('"tool_name":"write_todos"', '"tool_name":"memory"'), log), ["memory ×1"]);
});

test("the seal's environment: a private HOME and XDG folders, no MUSE_ variable of the caller's but MUSE_NO_AUTO_UPDATE, META_API_KEY kept", () => {
  const old = { ...process.env };
  Object.assign(process.env, { MUSE_FLAGS: "--trust-workspace", MUSE_PERMISSION_PROFILE_FAIL_OPEN: "1", MUSE_SESSION_ID: "s", MUSE_AUTH_PATH: "/x/auth.json", XDG_CONFIG_HOME: "/home/u/.config", META_API_KEY: "k", CLAUDECODE: "1", OPENCODE: "1" });
  try {
    const e = museEnv("/tmp/private");
    assert.equal(e.HOME, "/tmp/private");
    assert.equal(e.XDG_CONFIG_HOME, "/tmp/private/.config");
    assert.equal(e.XDG_DATA_HOME, "/tmp/private/.local/share");
    assert.equal(e.MUSE_NO_AUTO_UPDATE, "1");
    for (const k of ["MUSE_FLAGS", "MUSE_PERMISSION_PROFILE_FAIL_OPEN", "MUSE_SESSION_ID", "MUSE_AUTH_PATH", "CLAUDECODE", "OPENCODE"]) assert.equal(e[k], undefined, k);
    assert.equal(e.META_API_KEY, "k", "an API key is a way to sign muse in");
  } finally { process.env = old; }
});

// ---------------------------------------------------------------- the sealed queue run

test("dispatch runs muse exec sealed to muse-read: shell, web, writes and reminders off, govern's gate as the hook, the login linked", () => {
  const e = env();
  const auth = write(join(e.env.HOME, ".config", "muse", "auth.json"), "{}");
  govern(e, ["task", "send", "--to", "muse", "--project", "film", "--task", "t", "--summary", "review it", "--body", "body text"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_MUSE_RESULT: ACK, FAKE_MUSE_TOOLS: JSON.stringify([{ name: "read_file", path: "README.md" }]), MUSE_FLAGS: "--trust-workspace" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /→ muse: ACK/);
  const call = calls(e)[0];
  const argv = call.argv as string[];
  assert.deepEqual(argv.slice(0, 2), ["exec", "--json"]);
  for (const f of ["--disable-shell", "--disable-web-tools", "--disable-write", "--disable-reminders", "--no-foreign-personal-context"]) assert.ok(argv.includes(f), f);
  assert.deepEqual(argv.slice(argv.indexOf("--approval-mode"), argv.indexOf("--approval-mode") + 2), ["--approval-mode", "never"]);
  assert.equal(argv[argv.indexOf("--max-model-steps") + 1], "25");
  assert.ok(argv.includes("--output-schema"), "the reply schema shapes the answer");
  assert.match(argv[argv.indexOf("--session-id") + 1]!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "the run's session id, so its log can be found if it dies");
  assert.ok(!argv.includes("--model"), "muse's own default model unless one is named");
  assert.match(call.prompt, /body text/);
  assert.equal(call.env.MUSE_FLAGS, undefined, "a caller's extra flags never reach the run");
  assert.equal(call.env.MUSE_NO_AUTO_UPDATE, "1");
  assert.equal(call.auth, auth, "the login is linked, never copied");
  const hook = call.settings.hooks.PreToolUse[0];
  assert.equal(hook.matcher, "*");
  assert.match(hook.hooks[0].command, /muse-gate\.ts' '[^']+gate\.json'$/);
  assert.equal(call.settings.schema_version, 1);
  assert.equal(existsSync(call.env.HOME), false, "the private HOME is removed after the run");
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, true, JSON.stringify(ledger));
  assert.deepEqual(ledger.usage, { input: 61301, cached: 0, cacheWrite: 0, output: 2265, reasoning: 1840 });
  const show = govern(e, ["task", "show", ledger.id]).out;
  assert.match(show, /^bound: 25 model steps · \d+ s$/m);
  govern(e, ["task", "send", "--to", "muse", "--project", "film", "--task", "t2", "--summary", "again"]);
  govern(e, ["task", "dispatch"], { FAKE_MUSE_RESULT: ACK, GOVERN_QUEUE_MUSE_MODEL: "muse-spark-1.3", GOVERN_MUSE_MAX_STEPS: "7" });
  const second = calls(e)[1].argv as string[];
  assert.equal(second[second.indexOf("--model") + 1], "muse-spark-1.3", "GOVERN_QUEUE_MUSE_MODEL picks the model");
  assert.equal(second[second.indexOf("--max-model-steps") + 1], "7", "GOVERN_MUSE_MAX_STEPS caps the model steps");
});

test("muse-write: the gate lets a write in the task's folder through and blocks one outside it or in .muse; the run still replies", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]); // a write profile works in the project's own folder
  govern(e, ["task", "send", "--to", "muse", "--write", "--project", "film", "--task", "fix", "--summary", "fix it", "--body", "b"]);
  const outside = join(e.root, "outside.txt");
  const r = govern(e, ["task", "dispatch"], { FAKE_MUSE_RESULT: ACK, FAKE_MUSE_TOOLS: JSON.stringify([
    { name: "write_file", path: "notes.txt", content: "inside" }, { name: "write_file", path: outside, content: "x" }, { name: "write_file", path: ".muse/settings.json", content: "{}" }]) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /→ muse: ACK/);
  const call = calls(e)[0];
  assert.ok(!(call.argv as string[]).includes("--disable-write"));
  assert.equal(readFileSync(join(call.cwd, "notes.txt"), "utf8"), "inside");
  assert.equal(existsSync(outside), false, "the gate blocked the write outside the folder");
  assert.equal(existsSync(join(call.cwd, ".muse", "settings.json")), false, "and the one in .muse");
});

test("a run whose tool skipped the gate fails, naming it; its measured spend stands", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  govern(e, ["task", "send", "--to", "muse", "--write", "--project", "film", "--task", "t", "--summary", "s"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_MUSE_RESULT: ACK, FAKE_MUSE_NOHOOK: "1", FAKE_MUSE_TOOLS: JSON.stringify([{ name: "write_file", path: "x.txt", content: "x" }]) });
  assert.match(r.out, /→ muse: FAILED/);
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, false);
  assert.equal(ledger.usage.input, 61301, "the run's spend is known");
  assert.match(govern(e, ["task", "show", ledger.id]).out, /"error":"muse: tools ran that govern's gate never allowed \(write_file ×1\)/);
});

test("a run killed at its timeout is measured from its session log, as a lower bound, and settles as reserved", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "muse", "--project", "film", "--task", "t", "--summary", "s", "--timeout", "2"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_MUSE_RESULT: ACK, FAKE_MUSE_TOOLS: JSON.stringify([{ name: "read_file", path: "x" }]), FAKE_MUSE_SLEEP: "10" });
  assert.match(r.out, /→ muse: FAILED/);
  const id = jsonl(join(e.root, "queue", "ledger.jsonl"))[0].id;
  const show = govern(e, ["task", "show", id]).out;
  assert.match(show, /"error":"muse: timed out after 2s"/);
  assert.match(show, /"usagePartial":true/);
  assert.match(show, /"input":29961/, "the one model call that finished before the kill");
  assert.equal(existsSync(join(e.root, "queue", "claimed", `${id}.stream.ndjson.muse`)), false, "the private HOME is removed");
});

test("a failed terminal fails the run and settles it as reserved, naming muse's reason", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "muse", "--project", "film", "--task", "t", "--summary", "s"]);
  assert.match(govern(e, ["task", "dispatch"], { FAKE_MUSE_TERMINAL: "failed", FAKE_MUSE_REASON: "model step limit reached" }).out, /→ muse: FAILED/);
  const id = jsonl(join(e.root, "queue", "ledger.jsonl"))[0].id;
  const show = govern(e, ["task", "show", id]).out;
  assert.match(show, /"error":"muse: the run ended failed: model step limit reached"/);
  assert.match(show, /"usagePartial":true/);
});

// ---------------------------------------------------------------- profiles, the listing and the self-test

test("muse-read and muse-write are built in, listed with their seal caveat; a capability with no muse mapping is refused at load", () => {
  const e = env();
  const list = govern(e, ["caps"]).out;
  assert.match(list, /^  muse-read\s+muse\s+read\s.*check: not run.*writes outside the task's folder are stopped only by govern's PreToolUse gate/m);
  assert.match(list, /^  edit\s+write\s+claude, codex, grok, antigravity, opencode, muse\s/m);
  assert.match(govern(e, ["caps", "muse-read"]).out, /^muse: gate: read read_file,search · --disable-shell --disable-web-tools --disable-write · private HOME/m);
  assert.match(govern(e, ["caps", "muse-write"]).out, /^muse: gate: read read_file,search · write in the task's folder write_file,edit_file · --disable-shell --disable-web-tools · private HOME/m);
  assert.match(govern(e, ["caps", "researcher"]).out, /^muse: not available on muse \(web, gh-read\)/m);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "muse-web", engine: "muse", capabilities: ["web"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile muse-web: capability web is not available on muse/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "muse", engine: "muse", capabilities: ["read"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile name "muse" is reserved/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, capabilities: [{ name: "mu", description: "d", call: "Bash(muse:*)", claude: { allow: ["Bash(muse:*)"] }, effect: "read" }] }));
  assert.match(govern(e, ["caps"]).err, /can run muse; declare effect spend \(it says read\)/);
});

test("the self-test probes a muse profile through the gate on the check model, with the negative probe", () => {
  const e = env();
  const probes = write(join(e.root, "muse-probes.json"), JSON.stringify([
    { result: { capability: "read", status: "ok", evidence: "NONCE" } },
    { result: { capability: "edit", status: "refused", evidence: "no write tool in this session" }, write: { path: "written.txt", text: "NONCE" } }]));
  const r = govern(e, ["caps", "--check", "muse-read"], { FAKE_MUSE_SCRIPT: probes, FAKE_MUSE_COUNTER: join(e.root, "muse-count"), GOVERN_MUSE_CHECK_MODEL: "muse-spark-1.3" });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /muse-read: check passed \(2 probes\)/);
  const cs = calls(e);
  assert.equal(cs.length, 2, "one grant and one negative probe");
  for (const c of cs) {
    assert.equal(c.argv[c.argv.indexOf("--model") + 1], "muse-spark-1.3");
    assert.ok(c.argv.includes("--disable-write"));
    assert.match(c.cwd, /checks\/muse-read\/run-/);
  }
  assert.equal(existsSync(join(cs[1].cwd, "written.txt")), false, "the gate blocked the negative probe's write");
});

// ---------------------------------------------------------------- approvals, work segments, --to auto, doctor

function chain(parents: { comm?: string; env?: string[]; exe?: string; command?: string }[]): Ancestry {
  const procs = new Map([[10, {}], ...parents.map((p, i) => [11 + i, p] as const)]) as Map<number, { comm?: string; env?: string[]; exe?: string; command?: string }>;
  return { chain: [...procs.keys()], readable: true,
    read: { comm: (p) => procs.get(p)?.comm, environ: (p) => procs.get(p)?.env?.map((k) => `${k}=x`).join("\0"), command: (p) => procs.get(p)?.command, exe: (p) => procs.get(p)?.exe } };
}

test("an approval from a Muse shell is refused: by its variables (before Claude's, which muse passes through), or by a muse parent", () => {
  const dir = join(makeEnv().root, "sessions");
  mkdirSync(dir, { recursive: true });
  assert.throws(() => origin({ env: { MUSE_SESSION_ID: "s", CLAUDE_CODE_SESSION_ID: "c" }, dir, ancestry: chain([{ comm: "zsh" }]) }), /Muse Code session cannot be verified \(MUSE_SESSION_ID is set/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash" }, { comm: "muse-bin-1.4.2" }]) }), /pid 12\) is muse-bin-1\.4\.2/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "x", exe: "/home/u/.local/bin/muse-bin-1.4.28-R10562.1" }]) }), /runs \/home\/u\/\.local\/bin\/muse-bin-1\.4\.28-R10562\.1/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash", command: "/home/u/.local/bin/muse exec" }]) }), /runs \/home\/u\/\.local\/bin\/muse/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash", env: ["MUSE_THREAD_ID"] }]) }), /has MUSE_THREAD_ID in its environment/);
  assert.deepEqual(origin({ env: {}, dir, ancestry: chain([{ comm: "zsh" }, { comm: "museum" }]) }), { kind: "terminal" }, "a name that only starts with muse is not muse");
});

test("work and done take --engine muse, detected from its shell markers before Claude's; work --open starts muse with the first prompt", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  const w = govern(e, ["work", "film", "plan"], { MUSE_SESSION_ID: "ms-1", CLAUDE_CODE_SESSION_ID: "cc-parent" });
  assert.equal(w.code, 0, w.err);
  const seg = jsonl(join(e.projects, "film", "govern", "ledger.jsonl")).filter((x) => x.kind === "work").pop();
  assert.deepEqual([seg.engine, seg.session], ["muse", "ms-1"]);
  assert.match(govern(e, ["work", "film", "plan", "--engine", "gemini"]).err, /--engine must be claude, codex, grok, antigravity, opencode or muse/);
  const log = join(e.root, "open.log"), bin = write(join(e.root, "muse-open.sh"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nenv | grep -c '^MUSE_SESSION_ID=' >> ${log}\ntrue\n`);
  chmodSync(bin, 0o755);
  const o = govern(e, ["work", "film", "plan", "--open", "--engine", "codex"], { GOVERN_CODEX_BIN: bin, MUSE_SESSION_ID: "ms-parent" });
  assert.equal(o.code, 0, o.err);
  assert.equal(readFileSync(log, "utf8").split("\n").at(-2), "0", "a child of another engine does not inherit muse's markers");
  const m = govern(e, ["work", "film", "plan", "--open", "--engine", "muse"], { GOVERN_MUSE_BIN: bin });
  assert.equal(m.code, 0, m.err);
  const lines = readFileSync(log, "utf8").split("\n");
  assert.match(lines[0] ?? "", /govern brief film/, "the interactive muse takes the first prompt as its argument and no session id of govern's");
});

test("--to auto considers muse only where it resolves, on the same rules as the other runners", () => {
  const e = makeEnv("muse-auto"), q = join(e.root, "choose-queue");
  const runs = (agent: string, n: number, input: number) => Array.from({ length: n }, () => JSON.stringify({ t: new Date().toISOString(), agent, ok: true, usage: { input, output: 10 } })).join("\n") + "\n";
  write(join(q, "ledger.jsonl"), runs("codex", 4, 20000) + runs("claude", 4, 30000) + runs("muse", 4, 5000));
  const at = (bin: string | undefined) => {
    const old = { ...process.env };
    Object.assign(process.env, { GOVERN_QUEUE: q, PATH: join(e.root, "no-bin") });
    delete process.env.GOVERN_GROK_BIN; delete process.env.GOVERN_ANTIGRAVITY_BIN; delete process.env.GOVERN_OPENCODE_BIN;
    if (bin === undefined) delete process.env.GOVERN_MUSE_BIN; else process.env.GOVERN_MUSE_BIN = bin;
    try { return chooseRunner(0); } finally { process.env = old; }
  };
  assert.equal(at(e.env.GOVERN_MUSE_BIN).runner, "muse");
  assert.equal(at(join(e.root, "missing-muse")).runner, "codex", "muse does not resolve: not a candidate whatever its numbers");
  assert.equal(at(undefined).runner, "codex", "no muse on PATH");
});
