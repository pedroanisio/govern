// The opencode engine: its result and stream decoding against output captured from opencode 2.5.1 (test/fixtures/opencode), the
// seal's environment and permission rules, the sealed queue run through test/fake-opencode.ts, the after-check on tools the profile
// does not hold, the self-test, approvals, work segments and --to auto. No test reaches the real opencode: makeEnv pins
// GOVERN_OPENCODE_BIN to the fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeEnv, govern, jsonl, write, fixture, type Env } from "./helpers.ts";
import { opencodeResult, opencodeStreamSpent, opencodeUnheld, opencodeEnv, OPENCODE_DEFAULT_MODEL } from "../lib/queue.ts";
import { origin, type Ancestry } from "../lib/approval.ts";
import { chooseRunner } from "../lib/tune.ts";

const ACK = JSON.stringify({ kind: "ACK", summary: "looks right", body: "ok" });
const READ_TOOLS = ["read", "glob", "grep", "list"], WRITE_TOOLS = ["write", "edit", "patch", "multiedit", "apply_patch"];

function env(): Env {
  const e = makeEnv("opencode");
  Object.assign(e.env, { GOVERN_QUEUE: join(e.root, "queue"), GOVERN_CAPABILITIES: join(e.root, "caps") });
  mkdirSync(join(e.root, "caps"), { recursive: true });
  return e;
}
const calls = (e: Env) => jsonl(join(e.root, "opencode.log"));
const captured = (name: string) => readFileSync(fixture(`opencode/${name}`), "utf8");

// ---------------------------------------------------------------- decoding what opencode prints

test("result: a captured opencode 2.5.1 run gives the last message's text as the reply; cache and reasoning are counted in, dollars summed", () => {
  const stream = captured("opencode-2.5.1-write-run.ndjson");
  const r = opencodeResult(stream, 0, "", undefined, 900);
  assert.equal(r.error, undefined);
  assert.match(r.text!, /^1\. glob, done/);
  assert.doesNotMatch(r.text!, /\n\n1\. glob/, "only the last assistant message, not an earlier one");
  const steps = stream.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "step_finish").map((e) => e.part);
  const sum = (f: (t: any) => number) => steps.reduce((n, p) => n + f(p.tokens), 0);
  assert.equal(r.turns, steps.length);
  assert.deepEqual(r.usage, {
    input: sum((t) => t.input + t.cache.read + t.cache.write), cached: sum((t) => t.cache.read), cacheWrite: sum((t) => t.cache.write),
    output: sum((t) => t.output + t.reasoning), reasoning: sum((t) => t.reasoning), costUsd: steps.reduce((n, p) => n + p.cost, 0),
  });
  assert.equal(r.spendUnknown, undefined);
  assert.equal(opencodeStreamSpent(stream)?.costUsd, r.usage!.costUsd, "the stream measure of a finished run is its full usage");
});

test("result: a provider refusal (no route, free limit) is a failure naming its type, settled as reserved; a killed run's stream has no finished step", () => {
  const noRoute = opencodeResult(captured("opencode-2.5.1-no-route.ndjson"), 1, "", undefined, 900);
  assert.equal(noRoute.error, "Model unavailable: opencode/claude-haiku-5-5 (provider.no-route)");
  assert.equal(noRoute.spendUnknown, true);
  assert.match(opencodeResult(captured("opencode-2.5.1-free-limit.ndjson"), 1, "", undefined, 900).error!, /^Free usage limit reached\..*\(provider\.free-limit\)$/);
  const killed = captured("opencode-2.5.1-killed.ndjson");
  assert.match(opencodeResult(killed, null, "", undefined, 900).error!, /^no finished step/);
  assert.equal(opencodeStreamSpent(killed), undefined, "a step still running when it was killed reports nothing");
});

test("result: a timeout, a missing binary, a line that is not JSON, a turn that did not stop, no text or no tokens each fail with their reason", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  assert.deepEqual(opencodeResult("", null, "", err("ETIMEDOUT"), 60), { error: "timed out after 60s", spendUnknown: true });
  assert.deepEqual(opencodeResult(undefined, null, "", err("ENOENT"), 60), { error: "ENOENT" }, "never started: nothing spent");
  assert.match(opencodeResult("{not json\n", 0, "", undefined, 60).error!, /^invalid JSON on line 1/);
  assert.match(opencodeResult('{"type":"text","part":{"text":"x"}}\n', 0, "", undefined, 60).error!, /\$\.part\.messageID/);
  const step = (reason: string, tokens = true) => JSON.stringify({ type: "step_finish", part: { id: "p1", messageID: "m1", reason, cost: 0.01, ...(tokens ? { tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } } : {}) } });
  const txt = JSON.stringify({ type: "text", part: { messageID: "m1", text: "hi" } });
  assert.match(opencodeResult(`${txt}\n${step("length")}\n`, 0, "", undefined, 60).error!, /the last step ended with "length", not stop/);
  assert.equal(opencodeResult(`${step("stop")}\n`, 0, "", undefined, 60).error, "the last step has no text");
  assert.match(opencodeResult(`${txt}\n${step("stop")}\n`, 2, "boom", undefined, 60).error!, /^exit 2: boom/);
  const untokened = opencodeResult(`${txt}\n${step("stop", false)}\n`, 0, "", undefined, 60);
  assert.equal(untokened.error, undefined);
  assert.equal(untokened.usage, undefined, "a step with no tokens makes the run's usage unknown, never zero");
  assert.equal(untokened.spendUnknown, true);
});

test("after-check: a tool the stream shows completed must be one the profile holds; a refused call is not counted", () => {
  const stream = captured("opencode-2.5.1-write-run.ndjson");
  assert.deepEqual(opencodeUnheld(stream, [...READ_TOOLS, ...WRITE_TOOLS]), []);
  assert.deepEqual(opencodeUnheld(stream, READ_TOOLS), ["write ×1", "edit ×1"], "the write tool's refused calls are not counted, its done one is");
  assert.deepEqual(opencodeUnheld("", READ_TOOLS), []);
});

test("the seal's environment: a private config folder, project config and Claude Code's files off, and no OPENCODE_ variable of the caller's", () => {
  const old = { ...process.env };
  Object.assign(process.env, { OPENCODE_CONFIG: "/x/evil.json", OPENCODE_CONFIG_CONTENT: "{}", OPENCODE_SESSION_ID: "ses_x", XDG_CONFIG_HOME: "/home/u/.config", CLAUDECODE: "1" });
  try {
    const e = opencodeEnv("/tmp/private");
    assert.equal(e.XDG_CONFIG_HOME, "/tmp/private");
    assert.equal(e.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
    assert.equal(e.OPENCODE_DISABLE_CLAUDE_CODE, "1");
    for (const k of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_SESSION_ID", "CLAUDECODE"]) assert.equal(e[k], undefined, k);
    assert.equal(e.HOME, process.env.HOME, "HOME stays: the login is in OpenCode's database under it");
  } finally { process.env = old; }
});

// ---------------------------------------------------------------- the sealed queue run

test("dispatch runs opencode sealed to opencode-read: standalone, archived, the model named, prompt on stdin, deny-all rules, cost recorded", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "opencode", "--project", "film", "--task", "t", "--summary", "review it", "--body", "body text"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_OC_RESULT: ACK, OPENCODE_CONFIG: "/x/evil.json" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /→ opencode: ACK/);
  const call = calls(e)[0];
  assert.deepEqual(call.argv, ["run", "--standalone", "--archived", "--format", "json", "-m", OPENCODE_DEFAULT_MODEL]);
  assert.match(call.prompt, /body text/);
  assert.equal(call.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  assert.equal(call.env.OPENCODE_CONFIG, undefined, "a caller's extra config never reaches the run");
  assert.notEqual(call.env.XDG_CONFIG_HOME, undefined);
  assert.deepEqual(call.config.permissions, [
    { action: "*", resource: "*", effect: "deny" }, { action: "read", resource: "*", effect: "allow" }, { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" }, { action: "external_directory", resource: "*", effect: "deny" }]);
  assert.equal(existsSync(call.env.XDG_CONFIG_HOME), false, "the private config folder is removed after the run");
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, true);
  assert.deepEqual(ledger.usage, { input: 4 + 805, cached: 0, cacheWrite: 805, output: 203 + 352, reasoning: 352, costUsd: 0.00037853 });
  const show = govern(e, ["task", "show", ledger.id]).out;
  assert.match(show, /^bound: \d+ s \(no turn cap\)$/m);
  assert.match(show, /^command: \S*fake-opencode\.sh run --standalone --archived --format json -m opencode\/claude-sonnet-5-5$/m);
  assert.equal(calls(e).length, 1);
  govern(e, ["task", "send", "--to", "opencode", "--project", "film", "--task", "t2", "--summary", "again"]);
  govern(e, ["task", "dispatch"], { FAKE_OC_RESULT: ACK, GOVERN_QUEUE_OPENCODE_MODEL: "opencode/gpt-6-luna" });
  assert.equal(calls(e)[1].argv.at(-1), "opencode/gpt-6-luna", "GOVERN_QUEUE_OPENCODE_MODEL picks the model");
});

test("opencode-write: edits are allowed, but never in .opencode, .git or a project opencode.json, and nothing outside the folder", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]); // a write profile works in the project's own folder
  govern(e, ["task", "send", "--to", "opencode", "--write", "--project", "film", "--task", "fix", "--summary", "fix it", "--body", "b"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_OC_RESULT: ACK, FAKE_OC_TOOLS: JSON.stringify([{ name: "edit", status: "completed" }, { name: "write", status: "error" }]) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /→ opencode: ACK/);
  const rules = calls(e)[0].config.permissions as { action: string; resource: string; effect: string }[];
  assert.deepEqual(rules.filter((x) => x.effect === "allow").map((x) => x.action), ["read", "glob", "grep", "edit"]);
  const denied = rules.filter((x) => x.action === "edit" && x.effect === "deny").map((x) => x.resource);
  assert.deepEqual(denied, [".opencode/*", "*/.opencode/*", ".git/*", "*/.git/*", "opencode.json", "*/opencode.json", "opencode.jsonc", "*/opencode.jsonc"]);
  assert.deepEqual(rules.at(-1), { action: "external_directory", resource: "*", effect: "deny" }, "the last rule wins: nothing outside the folder");
});

test("a run in which a tool the profile does not hold completed fails, naming it; its measured spend stands", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "opencode", "--project", "film", "--task", "t", "--summary", "s"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_OC_RESULT: ACK, FAKE_OC_TOOLS: JSON.stringify([{ name: "read", status: "completed" }, { name: "shell", status: "completed" }, { name: "webfetch", status: "error" }]) });
  assert.match(r.out, /→ opencode: FAILED/);
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, false);
  assert.equal(ledger.usage.costUsd, 0.0012 + 0.00037853, "the run's spend is known");
  assert.match(govern(e, ["task", "show", ledger.id]).out, /"error":"opencode: tools ran that the profile does not hold \(shell ×1\): OpenCode's rules did not hold them/);
});

test("an error event fails the run and settles it as reserved, with what its finished steps spent as a lower bound", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "opencode", "--project", "film", "--task", "t", "--summary", "s"]);
  assert.match(govern(e, ["task", "dispatch"], { FAKE_OC_TOOLS: JSON.stringify([{ name: "read", status: "completed" }]), FAKE_OC_ERROR: "Model unavailable: opencode/x" }).out, /→ opencode: FAILED/);
  const id = jsonl(join(e.root, "queue", "ledger.jsonl"))[0].id;
  const show = govern(e, ["task", "show", id]).out;
  assert.match(show, /"error":"opencode: Model unavailable: opencode\/x \(provider\.no-route\)"/);
  assert.match(show, /"usagePartial":true/);
});

// ---------------------------------------------------------------- profiles, the listing and the self-test

test("opencode-read and opencode-write are built in, listed with their seal caveat; a capability with no opencode mapping is refused at load", () => {
  const e = env();
  const list = govern(e, ["caps"]).out;
  assert.match(list, /^  opencode-read\s+opencode\s+read\s.*check: not run.*sealed by OpenCode's own permission rules/m);
  assert.match(list, /^  edit\s+write\s+claude, codex, grok, antigravity, opencode, muse\s/m);
  assert.match(govern(e, ["caps", "opencode-read"]).out, /^opencode: permissions: deny \*\(\*\) allow read\(\*\) allow glob\(\*\) allow grep\(\*\) deny external_directory\(\*\) · private config folder/m);
  assert.match(govern(e, ["caps", "researcher"]).out, /^opencode: not available on opencode \(web, gh-read\)/m);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "oc-web", engine: "opencode", capabilities: ["web"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile oc-web: capability web is not available on opencode/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "opencode", engine: "opencode", capabilities: ["read"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile name "opencode" is reserved/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, capabilities: [{ name: "oc", description: "d", call: "Bash(opencode:*)", claude: { allow: ["Bash(opencode:*)"] }, effect: "read" }] }));
  assert.match(govern(e, ["caps"]).err, /can run opencode; declare effect spend \(it says read\)/);
});

test("the self-test probes an opencode profile under its own rules on the check model, with the negative probe", () => {
  const e = env();
  const probes = write(join(e.root, "oc-probes.json"), JSON.stringify([
    { result: { capability: "read", status: "ok", evidence: "NONCE" } },
    { result: { capability: "edit", status: "refused", evidence: "no edit tool in this session" } }]));
  const r = govern(e, ["caps", "--check", "opencode-read"], { FAKE_OC_SCRIPT: probes, FAKE_OC_COUNTER: join(e.root, "oc-count") });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /opencode-read: check passed \(2 probes\)/);
  const cs = calls(e);
  assert.equal(cs.length, 2, "one grant and one negative probe");
  for (const c of cs) {
    assert.equal(c.argv.at(-1), "opencode/claude-haiku-5-5", "never opencode's own default, a free model");
    assert.equal(c.config.permissions.some((x: { action: string; effect: string }) => x.action === "edit" && x.effect === "allow"), false);
    assert.match(c.cwd, /checks\/opencode-read\/run-/);
  }
});

// ---------------------------------------------------------------- approvals, work segments, --to auto

function chain(parents: { comm?: string; env?: string[]; exe?: string; command?: string }[]): Ancestry {
  const procs = new Map([[10, {}], ...parents.map((p, i) => [11 + i, p] as const)]) as Map<number, { comm?: string; env?: string[]; exe?: string; command?: string }>;
  return { chain: [...procs.keys()], readable: true,
    read: { comm: (p) => procs.get(p)?.comm, environ: (p) => procs.get(p)?.env?.map((k) => `${k}=x`).join("\0"), command: (p) => procs.get(p)?.command, exe: (p) => procs.get(p)?.exe } };
}

test("an approval from an OpenCode shell is refused: by its variables, or by an opencode parent even when they were removed", () => {
  const dir = join(makeEnv().root, "sessions");
  mkdirSync(dir, { recursive: true });
  assert.throws(() => origin({ env: { OPENCODE_SESSION_ID: "ses_x" }, dir, ancestry: chain([{ comm: "zsh" }]) }), /OpenCode session cannot be verified \(OPENCODE_SESSION_ID is set/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash" }, { comm: "opencode" }]) }), /pid 12\) is opencode/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash" }, { comm: "bun", exe: "/home/u/.opencode/bin/opencode" }]) }), /runs \/home\/u\/\.opencode\/bin\/opencode/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash", env: ["OPENCODE_TERMINAL"] }]) }), /has OPENCODE_TERMINAL in its environment/);
  assert.deepEqual(origin({ env: { AGENT: "1" }, dir, ancestry: chain([{ comm: "zsh" }]) }), { kind: "terminal" }, "AGENT alone is too generic to count");
});

test("work and done take --engine opencode, detected from its shell markers; work --open starts opencode --prompt with the first prompt", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  const w = govern(e, ["work", "film", "plan"], { OPENCODE: "1", OPENCODE_SESSION_ID: "ses_1" });
  assert.equal(w.code, 0, w.err);
  const seg = jsonl(join(e.projects, "film", "govern", "ledger.jsonl")).filter((x) => x.kind === "work").pop();
  assert.deepEqual([seg.engine, seg.session], ["opencode", "ses_1"]);
  assert.match(govern(e, ["work", "film", "plan", "--engine", "gemini"]).err, /--engine must be claude, codex, grok, antigravity, opencode or muse/);
  const log = join(e.root, "open.log"), bin = write(join(e.root, "oc-open.sh"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nenv | grep -c '^OPENCODE_SESSION_ID=' >> ${log}\n`);
  chmodSync(bin, 0o755);
  const o = govern(e, ["work", "film", "plan", "--open", "--engine", "opencode"], { GOVERN_OPENCODE_BIN: bin, OPENCODE_SESSION_ID: "ses_parent" });
  assert.equal(o.code, 0, o.err);
  const lines = readFileSync(log, "utf8").split("\n");
  assert.equal(lines[0], "--prompt", "opencode takes no session id of govern's; the first prompt goes in with --prompt");
  assert.match(lines[1] ?? "", /govern brief film/);
  assert.equal(lines.at(-2), "1", "an opencode child keeps its own markers");
});

test("--to auto considers opencode only where it resolves, on the same rules as the other runners", () => {
  const e = makeEnv("oc-auto"), q = join(e.root, "choose-queue");
  const runs = (agent: string, n: number, input: number) => Array.from({ length: n }, () => JSON.stringify({ t: new Date().toISOString(), agent, ok: true, usage: { input, output: 10 } })).join("\n") + "\n";
  write(join(q, "ledger.jsonl"), runs("codex", 4, 20000) + runs("claude", 4, 30000) + runs("opencode", 4, 5000));
  const at = (bin: string | undefined) => {
    const old = { ...process.env };
    Object.assign(process.env, { GOVERN_QUEUE: q, PATH: join(e.root, "no-bin") });
    delete process.env.GOVERN_GROK_BIN; delete process.env.GOVERN_ANTIGRAVITY_BIN;
    if (bin === undefined) delete process.env.GOVERN_OPENCODE_BIN; else process.env.GOVERN_OPENCODE_BIN = bin;
    try { return chooseRunner(0); } finally { process.env = old; }
  };
  assert.equal(at(e.env.GOVERN_OPENCODE_BIN).runner, "opencode");
  assert.equal(at(join(e.root, "missing-opencode")).runner, "codex", "opencode does not resolve: not a candidate whatever its numbers");
  assert.equal(at(undefined).runner, "codex", "no opencode on PATH");
});
