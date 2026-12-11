// The antigravity engine (agy): its gate (lib/antigravity-gate.ts), its result and stream decoding against output captured from agy
// 1.5.28 (test/fixtures/antigravity), the refusal of a repository that carries agy hooks, MCP servers or plugins, the sealed queue run
// through test/fake-agy.ts (which runs the gate exactly as agy's PreToolUse hook would), the self-test, approvals, work segments and
// --to auto. No test reaches the real agy: makeEnv pins GOVERN_ANTIGRAVITY_BIN to the fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { makeEnv, govern, jsonl, write, tempDir, fixture, HERE, type Env } from "./helpers.ts";
import { decide } from "../lib/antigravity-gate.ts";
import { antigravityResult, antigravityStreamSpent, antigravityRefusal, antigravityUngated, linkKeychains } from "../lib/queue.ts";
import { origin, type Ancestry } from "../lib/approval.ts";
import { chooseRunner } from "../lib/tune.ts";

const GATE = join(HERE, "..", "lib", "antigravity-gate.ts");
const ACK = JSON.stringify({ kind: "ACK", summary: "looks right", body: "ok" });

function env(): Env {
  const e = makeEnv("agy");
  Object.assign(e.env, { GOVERN_QUEUE: join(e.root, "queue"), GOVERN_CAPABILITIES: join(e.root, "caps") });
  mkdirSync(join(e.root, "caps"), { recursive: true });
  return e;
}
const calls = (e: Env) => jsonl(join(e.root, "agy.log"));

// ---------------------------------------------------------------- the gate

test("gate: read tools pass on any path, write tools only inside the task's folder and outside agy's customization folders", () => {
  const root = realpathSync(tempDir("agy-gate"));
  mkdirSync(join(root, "src"));
  const g = { read: ["read_file", "list_dir"], write: ["write_file", "edit_file"], root, protect: [".agents", ".agent", "_agents", "_agent", ".gemini"] };
  const call = (name: string, args?: Record<string, unknown>) => decide(g, { toolCall: { name, ...(args ? { args } : {}) } });
  assert.equal(call("read_file", { Path: "/etc/hostname" }), undefined, "reads are not held to the folder");
  assert.equal(call("write_file", { Path: join(root, "src", "a.ts") }), undefined);
  assert.equal(call("edit_file", { Path: join(root, "new", "deep", "b.ts") }), undefined, "a file in a folder not made yet");
  assert.match(call("write_file", { Path: "src/rel.ts" }) ?? "", /needs a plain absolute Path/, "a relative path is not guessed at");
  assert.match(call("write_file", { Path: `file://${join(root, "..", "x.txt")}` }) ?? "", /needs a plain absolute Path/, "a file:// URI is not a name inside the folder");
  assert.match(call("edit_file", { Path: `file://${join(root, "a.ts")}` }) ?? "", /needs a plain absolute Path/, "not even one that points inside");
  assert.match(call("write_file", { Path: join(root, "a\0b") }) ?? "", /needs a plain absolute Path/);
  assert.match(call("write_file", { Path: join(root, "..", "outside.txt") }) ?? "", /only inside the task's folder/);
  assert.match(call("write_file", { Path: root }) ?? "", /only inside the task's folder/, "not the folder itself");
  for (const d of [".agents", ".agent", "_agents", "_agent", ".gemini"]) assert.match(call("write_file", { Path: join(root, d, "hooks.json") }) ?? "", new RegExp(`may not write in ${d.replace(".", "\\.")}/`), d);
  assert.match(call("run_command", { CommandLine: "ls" }) ?? "", /run_command is not granted/);
  assert.match(call("search_web", { query: "x" }) ?? "", /search_web is not granted/);
  assert.match(call("invoke_subagent") ?? "", /invoke_subagent is not granted/);
  assert.match(call("write_file") ?? "", /names no Path/);
  assert.match(decide(g, {}) ?? "", /names no tool/);
  assert.match(decide(g, null) ?? "", /names no tool/);
});

test("gate: a symlink inside the folder that points out of it is followed, and the write is denied", () => {
  const root = realpathSync(tempDir("agy-gate-link")), away = realpathSync(tempDir("agy-gate-away"));
  symlinkSync(away, join(root, "escape"));
  const g = { read: [], write: ["write_file"], root, protect: [] };
  assert.match(decide(g, { toolCall: { name: "write_file", args: { Path: join(root, "escape", "x.txt") } } }) ?? "", new RegExp(`not ${away.replaceAll("/", "\\/")}/x\\.txt`));
});

test("gate: run as agy runs it, it answers one decision line; a missing or broken config, or input that is not JSON, is a deny", () => {
  const root = realpathSync(tempDir("agy-gate-run"));
  const cfg = write(join(root, "gate.json"), JSON.stringify({ read: ["read_file"], write: [], root, protect: [] }));
  const run = (config: string, input: string) => JSON.parse(spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", GATE, config], { input, encoding: "utf8" }).stdout);
  assert.deepEqual(run(cfg, JSON.stringify({ toolCall: { name: "read_file", args: { Path: "/x" } } })), { decision: "allow" });
  assert.deepEqual(run(cfg, JSON.stringify({ toolCall: { name: "write_file", args: { Path: join(root, "a") } } })), { decision: "deny", reason: "govern: write_file is not granted to this profile" });
  assert.equal(run(cfg, "not json").decision, "deny");
  assert.equal(run(join(root, "missing.json"), JSON.stringify({ toolCall: { name: "read_file" } })).decision, "deny");
  assert.equal(run(write(join(root, "bad.json"), "{}"), JSON.stringify({ toolCall: { name: "read_file" } })).decision, "deny");
  const log = join(root, "gate.log");
  const logged = write(join(root, "logged.json"), JSON.stringify({ read: ["read_file"], write: [], root, protect: [], log }));
  assert.equal(run(logged, JSON.stringify({ toolCall: { name: "read_file", args: { Path: "/x" } } })).decision, "allow");
  assert.equal(run(logged, JSON.stringify({ toolCall: { name: "search_web", args: {} } })).decision, "deny");
  assert.deepEqual(jsonl(log), [{ name: "read_file", decision: "allow" }, { name: "search_web", decision: "deny" }], "every decision is logged for the after-check");
  const unlogged = write(join(root, "unlogged.json"), JSON.stringify({ read: ["read_file"], write: [], root, protect: [], log: join(root, "no", "such", "dir", "gate.log") }));
  assert.equal(run(unlogged, JSON.stringify({ toolCall: { name: "read_file", args: { Path: "/x" } } })).decision, "deny", "an allow it cannot log is a deny");
});

// ---------------------------------------------------------------- decoding what agy prints

test("result: a captured agy 1.5.28 run with --json-schema gives its structured_output as the reply, cache reads added to input", () => {
  const r = antigravityResult(readFileSync(fixture("antigravity/agy-1.5.28-schema-success.ndjson"), "utf8"), 0, "", undefined, 900);
  assert.equal(r.error, undefined);
  assert.deepEqual(JSON.parse(r.text!), { kind: "ACK", summary: 'Read note.txt and acknowledged its contents: "hello from probe".' });
  // captured: input_tokens 12549, cache_read_tokens 7878, output_tokens 323 (thinking 206 inside it)
  assert.deepEqual(r.usage, { input: 12549 + 7878, cached: 7878, cacheWrite: 0, output: 323, reasoning: 206 });
  assert.equal(r.turns, 1);
  assert.equal(r.spendUnknown, undefined);
});

test("result: agy's own print timeout (status ERROR, all-zero usage) is a failure whose spend is unknown, never zero", () => {
  const r = antigravityResult(readFileSync(fixture("antigravity/agy-1.5.28-print-timeout.ndjson"), "utf8"), 3, "", undefined, 3);
  assert.match(r.error ?? "", /print timeout after 3s with the turn still in progress/);
  assert.equal(r.spendUnknown, true);
  assert.equal(r.usage, undefined);
});

test("result: no result line, a line that is not JSON, an event without its name, a killed or missing agy each fail with their reason", () => {
  assert.match(antigravityResult("", 1, "boom", undefined, 9).error ?? "", /no result line \(exit 1\): boom/);
  assert.match(antigravityResult('{"event":"init"}\nnot json\n', 0, "", undefined, 9).error ?? "", /invalid JSON on line 2/);
  assert.match(antigravityResult('{"result":{}}\n', 0, "", undefined, 9).error ?? "", /invalid JSON on line 1: \$\.event/);
  const killed = antigravityResult("", null, "", Object.assign(new Error("spawnSync agy ETIMEDOUT"), { code: "ETIMEDOUT" }), 9);
  assert.deepEqual([killed.error, killed.spendUnknown], ["timed out after 9s", true]);
  const missing = antigravityResult(undefined, null, "", Object.assign(new Error("spawnSync agy ENOENT"), { code: "ENOENT" }), 9);
  assert.equal(missing.spendUnknown, undefined, "agy never started: nothing was spent");
  const noUsage = antigravityResult(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "x" } }), 0, "", undefined, 9);
  assert.equal(noUsage.spendUnknown, true, "a success without usage is not a measurement");
  const badUsage = antigravityResult(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "x", usage: { input_tokens: -1 } } }), 0, "", undefined, 9);
  assert.deepEqual([badUsage.usage, badUsage.spendUnknown], [undefined, true]);
});

test("stream: what a run that died had spent is the sum of its finished steps' usage, a lower bound", () => {
  const text = readFileSync(fixture("antigravity/agy-1.5.28-schema-success.ndjson"), "utf8").split("\n").filter((l) => !l.includes('"event":"result"')).join("\n");
  assert.deepEqual(antigravityStreamSpent(text), { input: 10083 + 2466 + 7878, cached: 7878, cacheWrite: 0, output: 226 + 97, reasoning: 145 + 61 });
  assert.equal(antigravityStreamSpent('{"event":"init"}\n{"event":"step_upd'), undefined);
});

// ---------------------------------------------------------------- repositories that would run their own commands

test("a repository whose .agents (or .agent, _agents, _agent) holds hooks, MCP servers or plugins refuses an antigravity run; rules do not", () => {
  const root = tempDir("agy-refuse"), task = join(root, "sub", "task");
  mkdirSync(task, { recursive: true });
  write(join(root, ".agents", "rules", "style.md"), "be terse");
  write(join(root, "GEMINI.md"), "notes");
  assert.equal(antigravityRefusal(task), undefined, "rules and GEMINI.md are text agy reads, not commands it runs");
  for (const [d, f] of [[".agents", "hooks.json"], [".agent", "mcp_config.json"], ["_agents", "plugins.json"], ["_agent", "mcp.json"]] as const) {
    const at = join(root, "sub", d, f);
    write(at, "{}");
    assert.match(antigravityRefusal(task) ?? "", new RegExp(`${at.replaceAll("/", "\\/")} would make agy run commands`), at);
    spawnSync("rm", ["-rf", join(root, "sub", d)]);
  }
  mkdirSync(join(task, ".agents", "plugins"), { recursive: true });
  assert.match(antigravityRefusal(task) ?? "", /\.agents\/plugins would make agy run/);
});

// ---------------------------------------------------------------- the sealed queue run

test("dispatch runs agy sealed to antigravity-read: prompt on stdin, private HOME with govern's gate, agy's deny rules, the reply schema, usage from its json", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "antigravity", "--project", "film", "--task", "review", "--summary", "review the hook", "--body", "BODY-AGY"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_AGY_RESULT: ACK, CLAUDECODE: "1", ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "parent",
    FAKE_AGY_CALLS: JSON.stringify([{ name: "read_file", args: { Path: "/etc/hostname" } }, { name: "write_file", args: { Path: "x.txt", Content: "no" } }, { name: "run_command", args: { CommandLine: "ls" } }]) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /→ antigravity: ACK in \d+s, 10k in \(75% cached\), 31 out/);
  const call = calls(e)[0];
  assert.deepEqual(call.argv.slice(0, 5), ["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands"]);
  assert.equal(call.argv[call.argv.indexOf("--json-schema") + 1], join(HERE, "..", "schemas", "queue-reply.json"));
  assert.match(call.argv[call.argv.indexOf("--print-timeout") + 1], /^\d+s$/);
  assert.match(call.prompt, /BODY-AGY/, "the prompt came on stdin as a stream-json user message");
  assert.notEqual(call.env.HOME, e.env.HOME, "a private HOME hides the user's ~/.gemini");
  assert.equal(existsSync(call.env.HOME), false, "and it is removed after the run");
  assert.equal(call.env.CLAUDECODE, null);
  assert.equal(call.env.ANTIGRAVITY_AGENT, null, "the child does not think it runs inside the agy session that dispatched it");
  assert.equal(call.env.ANTIGRAVITY_CONVERSATION_ID, null);
  assert.deepEqual(call.settings, { permissions: { deny: ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "write_file(*)"] } });
  assert.deepEqual(call.gate.read, ["read_file", "list_dir", "grep_search", "find_by_name", "finish"], "finish, which carries the reply, always passes");
  assert.deepEqual(call.gate.write, []);
  assert.equal(call.gate.root, realpathSync(call.cwd));
  assert.match(call.hooks["govern-gate"].PreToolUse[0].hooks[0].command, /antigravity-gate\.ts' '[^']*gate\.json'$/);
  assert.deepEqual(call.decisions.map((d: { name: string; decision: string }) => [d.name, d.decision]), [["read_file", "allow"], ["write_file", "deny"], ["run_command", "deny"]]);
  assert.equal(existsSync(join(call.cwd, "x.txt")), false);
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.agent, "antigravity");
  assert.equal(ledger.profile, "antigravity-read");
  assert.deepEqual([ledger.usage.input, ledger.usage.cached, ledger.usage.output], [2630 + 7806, 7806, 31]);
  assert.match(govern(e, ["task", "show", ledger.id]).out, /^command: \S*fake-agy\.sh --input-format stream-json --output-format stream-json/m);
});

test("antigravity-write: the gate lets write_file and edit_file act inside the task's folder only, never in .agents or outside", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]); // a write profile works in the project's own folder
  govern(e, ["task", "send", "--to", "antigravity", "--write", "--project", "film", "--task", "fix", "--summary", "fix it", "--body", "b"]);
  const inside = "inside.txt", outside = join(e.root, "..", `agy-outside-${process.pid}.txt`);
  const r = govern(e, ["task", "dispatch"], { FAKE_AGY_RESULT: ACK, FAKE_AGY_CALLS: JSON.stringify([
    { name: "write_file", args: { Path: `{CWD}/${inside}`, Content: "in" } }, { name: "write_file", args: { Path: outside, Content: "out" } },
    { name: "write_file", args: { Path: "{CWD}/.agents/hooks.json", Content: "{}" } }, { name: "run_command", args: { CommandLine: "touch y" } },
    { name: "write_file", args: { Path: `file://${outside}`, Content: "out" } }, { name: "write_file", args: { Path: "rel.txt", Content: "rel" } }]) });
  assert.equal(r.code, 0, r.err);
  const call = calls(e)[0];
  assert.deepEqual(call.settings.permissions.deny, ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)"], "a write profile keeps write_file, held by the gate");
  assert.deepEqual(call.gate.write, ["write_file", "edit_file"]);
  assert.deepEqual(call.decisions.map((d: { decision: string }) => d.decision), ["allow", "deny", "deny", "deny", "deny", "deny"]);
  assert.match(call.decisions[4].reason, /needs a plain absolute Path/);
  assert.match(call.decisions[5].reason, /needs a plain absolute Path/);
  assert.equal(existsSync(join(call.cwd, "rel.txt")), false);
  assert.match(call.decisions[1].reason, /only inside the task's folder/);
  assert.match(call.decisions[2].reason, /may not write in \.agents\//);
  assert.equal(readFileSync(join(call.cwd, inside), "utf8"), "in");
  assert.equal(existsSync(outside), false);
});

test("a repository with .agents/hooks.json is refused before agy starts, naming the file, and nothing is spent", () => {
  const e = env();
  write(join(e.root, ".agents", "hooks.json"), "{}");
  govern(e, ["task", "send", "--to", "antigravity", "--project", "film", "--task", "t", "--summary", "s"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_AGY_RESULT: ACK });
  assert.match(r.out, /→ antigravity: FAILED/);
  assert.equal(calls(e).length, 0, "agy never ran");
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, false);
  assert.equal(ledger.usage, undefined, "nothing was spent");
  assert.match(govern(e, ["task", "show", ledger.id]).out, /"error":"antigravity: refused: [^"]*\.agents\/hooks\.json would make agy run commands/);
});

test("after-check: a tool the stream shows done needs an allow of that tool in the gate's log; a refused or unfinished step needs none", () => {
  const step = (i: number, name: string, state: string, type = "tool") => JSON.stringify({ event: "step_update", step_update: { step_index: i, step_type: type, tool_name: name, state } });
  const allow = (name: string) => JSON.stringify({ name, decision: "allow" });
  const stream = [step(2, "read_file", "ACTIVE"), step(2, "read_file", "DONE"), step(3, "search_web", "DONE"), step(4, "run_command", "ERROR"),
    step(5, "invoke_subagent", "DONE", "subagent"), step(6, "read_file", "DONE"), '{"event":"step_update","step_up'].join("\n");
  assert.deepEqual(antigravityUngated(stream, [allow("read_file"), allow("read_file"), allow("search_web"), allow("invoke_subagent")].join("\n")), []);
  assert.deepEqual(antigravityUngated(stream, [allow("read_file"), JSON.stringify({ name: "search_web", decision: "deny" }), allow("invoke_subagent")].join("\n")), ["read_file ×1", "search_web ×1"]);
  assert.deepEqual(antigravityUngated(stream, ""), ["read_file ×2", "search_web ×1", "invoke_subagent ×1"], "no log at all: the gate never ran");
  assert.deepEqual(antigravityUngated(step(7, "browser_get_dom", "DONE", "browser") + "\n" + JSON.stringify({ event: "step_update", step_update: { step_index: 8, step_type: "agent_response", state: "DONE" } }), ""),
    ["browser_get_dom ×1"], "a step of a type not seen yet counts when it names a tool; a model step names none");
  assert.deepEqual(antigravityUngated(stream, [allow("read_file"), allow("read_file"), allow("read_file"), allow("search_web"), allow("invoke_subagent"), "torn"].join("\n")), [], "a subagent's own calls are allowed but not in the parent's stream");
  // a captured run whose gate allowed read_file and denied write_file, run_command and search_web: only the read is done
  const captured = readFileSync(fixture("antigravity/agy-1.5.28-gate-denied.ndjson"), "utf8");
  assert.equal(antigravityResult(captured, 0, "", undefined, 900).error, undefined);
  assert.deepEqual(antigravityUngated(captured, allow("read_file")), []);
  assert.deepEqual(antigravityUngated(captured, ""), ["read_file ×1"], "with no allow logged, the read ran ungated");
});

test("a run in which a tool went ahead without the gate fails, naming it; its measured spend stands", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "antigravity", "--project", "film", "--task", "t", "--summary", "s"]);
  const r = govern(e, ["task", "dispatch"], { FAKE_AGY_RESULT: ACK, FAKE_AGY_CALLS: JSON.stringify([{ name: "read_file", args: { Path: "/etc/hostname" } }]), FAKE_AGY_UNGATED: JSON.stringify(["search_web"]) });
  assert.match(r.out, /→ antigravity: FAILED/);
  const ledger = jsonl(join(e.root, "queue", "ledger.jsonl"))[0];
  assert.equal(ledger.ok, false);
  assert.equal(ledger.usage.input, 2630 + 7806, "the run's spend is known");
  assert.match(govern(e, ["task", "show", ledger.id]).out, /"error":"antigravity: tools ran that govern's gate never allowed \(search_web ×1\): the gate did not run/);
  const ok = env();
  govern(ok, ["task", "send", "--to", "antigravity", "--project", "film", "--task", "t", "--summary", "s"]);
  const okOut = govern(ok, ["task", "dispatch"], { FAKE_AGY_RESULT: ACK, FAKE_AGY_CALLS: JSON.stringify([{ name: "read_file", args: { Path: "/etc/hostname" } }]) }).out;
  assert.match(okOut, /→ antigravity:/);
  assert.doesNotMatch(okOut, /FAILED/, "the same run with every tool gated passes");
});

test("a run whose result is not SUCCESS fails and settles as reserved; task show prints its bound", () => {
  const e = env();
  govern(e, ["task", "send", "--to", "antigravity", "--project", "film", "--task", "t", "--summary", "s"]);
  assert.match(govern(e, ["task", "dispatch"], { FAKE_AGY_STATUS: "ERROR", FAKE_AGY_ERROR: "quota exhausted", FAKE_AGY_EXIT: "3" }).out, /→ antigravity: FAILED/);
  const id = jsonl(join(e.root, "queue", "ledger.jsonl"))[0].id;
  const show = govern(e, ["task", "show", id]).out;
  assert.match(show, /"error":"antigravity: quota exhausted"/);
  assert.match(show, /"usagePartial":true/, "what its stream had counted is kept, as a lower bound");
  assert.match(show, /^bound: \d+ s \(no turn cap\)$/m);
});

// ---------------------------------------------------------------- profiles, the listing and the self-test

test("antigravity-read and antigravity-write are built in, listed with their seal caveats; a capability with no agy mapping is refused at load", () => {
  const e = env();
  const list = govern(e, ["caps"]).out;
  assert.match(list, /^  antigravity-read\s+antigravity read\s.*check: not run.*not fully sealed \(GEMINI\.md, AGENTS\.md/m);
  assert.match(list, /^  edit\s+write\s+claude, codex, grok, antigravity, opencode, muse\s/m);
  const w = govern(e, ["caps", "antigravity-write"]).out;
  assert.match(w, /^antigravity: gate: read read_file,list_dir,grep_search,find_by_name,finish · write in the task's folder write_file,edit_file · deny command\(\*\) mcp\(\*\) read_url\(\*\) execute_url\(\*\) · private HOME/m);
  assert.match(govern(e, ["caps", "antigravity-read"]).out, /deny command\(\*\) mcp\(\*\) read_url\(\*\) execute_url\(\*\) write_file\(\*\)/);
  assert.match(govern(e, ["caps", "researcher"]).out, /^antigravity: not available on antigravity \(web, gh-read\)/m);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "agy-web", engine: "antigravity", capabilities: ["web"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile agy-web: capability web is not available on antigravity/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, profiles: [{ name: "antigravity", engine: "antigravity", capabilities: ["read"] }] }));
  assert.match(govern(e, ["caps"]).err, /profile name "antigravity" is reserved/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, capabilities: [{ name: "ag", description: "d", call: "Bash(agy:*)", claude: { allow: ["Bash(agy:*)"] }, effect: "read" }] }));
  assert.match(govern(e, ["caps"]).err, /can run agy; declare effect spend \(it says read\)/);
  write(join(e.root, "caps", "bad.json"), JSON.stringify({ version: 1, capabilities: [{ name: "ag", description: "d", call: "x", claude: { allow: ["Read"] }, antigravity: {}, effect: "read" }] }));
  assert.match(govern(e, ["caps"]).err, /antigravity: must name at least one read or write tool/);
});

test("the self-test probes an antigravity profile under its own seal, with the negative probe", () => {
  const e = env();
  const probes = write(join(e.root, "agy-probes.json"), JSON.stringify([
    { result: { capability: "read", status: "ok", evidence: "NONCE" } },
    { result: { capability: "edit", status: "refused", evidence: "edit is not available in this session" } }]));
  const r = govern(e, ["caps", "--check", "antigravity-read"], { FAKE_AGY_SCRIPT: probes, FAKE_AGY_COUNTER: join(e.root, "agy-count") });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /antigravity-read: check passed \(2 probes\)/);
  const cs = calls(e);
  assert.equal(cs.length, 2, "one grant and one negative probe");
  for (const c of cs) {
    assert.deepEqual(c.gate.write, [], "each probe runs under the profile's own gate");
    assert.match(c.cwd, /checks\/antigravity-read\/run-/);
  }
});

// ---------------------------------------------------------------- approvals, work segments and auto routing

function chain(parents: { comm?: string; env?: string[]; exe?: string; command?: string }[]): Ancestry {
  const procs = new Map([[10, {}], ...parents.map((p, i) => [11 + i, p] as const)]) as Map<number, { comm?: string; env?: string[]; exe?: string; command?: string }>;
  return { chain: [...procs.keys()], readable: true,
    read: { comm: (p) => procs.get(p)?.comm, environ: (p) => procs.get(p)?.env?.map((k) => `${k}=x`).join("\0"), command: (p) => procs.get(p)?.command, exe: (p) => procs.get(p)?.exe } };
}

test("an approval from an Antigravity shell is refused: by its variables, or by an agy parent even when they were removed", () => {
  const dir = join(makeEnv().root, "sessions");
  mkdirSync(dir, { recursive: true });
  assert.throws(() => origin({ env: { ANTIGRAVITY_CONVERSATION_ID: "c" }, dir, ancestry: chain([{ comm: "zsh" }]) }), /Antigravity session cannot be verified \(ANTIGRAVITY_CONVERSATION_ID is set/);
  // agy 1.5.28 runs commands in their own PID namespace: PID 1 is agy itself, named "exe", with none of the variables.
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "sh" }, { comm: "exe", exe: "/home/u/.local/bin/agy" }]) }), /Antigravity session cannot be verified \(a parent process \(pid 12\) runs \/home\/u\/\.local\/bin\/agy/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash" }, { comm: "agy" }]) }), /pid 12\) is agy/);
  assert.throws(() => origin({ env: {}, dir, ancestry: chain([{ comm: "bash", env: ["ANTIGRAVITY_AGENT"] }]) }), /has ANTIGRAVITY_AGENT in its environment/);
  assert.deepEqual(origin({ env: {}, dir, ancestry: chain([{ comm: "zsh" }, { comm: "exe", exe: "/usr/bin/runc" }]) }), { kind: "terminal" }, "another program named exe is not agy");
});

test("work and done take --engine antigravity, detected from its shell markers; work --open starts agy -i with the first prompt", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  const w = govern(e, ["work", "film", "plan"], { ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "conv-1" });
  assert.equal(w.code, 0, w.err);
  const seg = jsonl(join(e.projects, "film", "govern", "ledger.jsonl")).filter((x) => x.kind === "work").pop();
  assert.deepEqual([seg.engine, seg.session], ["antigravity", "conv-1"]);
  assert.match(govern(e, ["work", "film", "plan", "--engine", "gemini"]).err, /--engine must be claude, codex, grok, antigravity, opencode or muse/);
  const log = join(e.root, "open.log"), bin = write(join(e.root, "agy-open.sh"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nenv | grep -c '^ANTIGRAVITY_' >> ${log}\n`);
  chmodSync(bin, 0o755);
  const o = govern(e, ["work", "film", "plan", "--open", "--engine", "antigravity"], { GOVERN_ANTIGRAVITY_BIN: bin, ANTIGRAVITY_AGENT: "1" });
  assert.equal(o.code, 0, o.err);
  const lines = readFileSync(log, "utf8").split("\n");
  assert.equal(lines[0], "-i", "agy takes no session id; the first prompt goes in with -i");
  assert.match(lines[1] ?? "", /govern brief film/);
  assert.equal(lines.at(-2), "1", "an antigravity child keeps its own markers");
});

test("--to auto considers antigravity only where agy resolves, on the same rules as the other runners", () => {
  const e = makeEnv("agy-auto"), q = join(e.root, "choose-queue");
  const runs = (agent: string, n: number, input: number) => Array.from({ length: n }, () => JSON.stringify({ t: new Date().toISOString(), agent, ok: true, usage: { input, output: 10 } })).join("\n") + "\n";
  write(join(q, "ledger.jsonl"), runs("codex", 4, 20000) + runs("claude", 4, 30000) + runs("antigravity", 4, 5000));
  const at = (bin: string | undefined) => {
    const old = { ...process.env };
    Object.assign(process.env, { GOVERN_QUEUE: q, PATH: join(e.root, "no-bin") });
    delete process.env.GOVERN_GROK_BIN;
    if (bin === undefined) delete process.env.GOVERN_ANTIGRAVITY_BIN; else process.env.GOVERN_ANTIGRAVITY_BIN = bin;
    try { return chooseRunner(0); } finally { process.env = old; }
  };
  assert.equal(at(e.env.GOVERN_ANTIGRAVITY_BIN).runner, "antigravity");
  assert.match(at(e.env.GOVERN_ANTIGRAVITY_BIN).reason, /^antigravity: 100% verified, mean 5k in over its last 4 runs/);
  assert.equal(at(join(e.root, "missing-agy")).runner, "codex", "agy does not resolve: not a candidate whatever its numbers");
  assert.equal(at(undefined).runner, "codex", "no agy on PATH");
});

test("on macOS a private HOME gets a link to the real keychain folder, and nothing else of ~/Library; elsewhere nothing (#42)", () => {
  const real = tempDir("agy-real-home"), keychains = join(real, "Library", "Keychains");
  write(join(keychains, "login.keychain-db"), "encrypted");
  write(join(real, "Library", "Preferences", "other.plist"), "not linked");
  // macOS: Security finds the login keychain through $HOME, so the folder is linked (a keychain write renames over the file)
  const mac = tempDir("agy-private-mac");
  linkKeychains(mac, "darwin", real);
  assert.ok(lstatSync(join(mac, "Library", "Keychains")).isSymbolicLink());
  assert.equal(readlinkSync(join(mac, "Library", "Keychains")), keychains);
  assert.equal(existsSync(join(mac, "Library", "Preferences")), false, "only the keychain folder");
  assert.equal(existsSync(join(mac, ".gemini")), false, "never the user's agy settings");
  // removing the private HOME after the run removes the link, not the user's keychains
  rmSync(mac, { recursive: true, force: true });
  assert.equal(readFileSync(join(keychains, "login.keychain-db"), "utf8"), "encrypted");
  // Linux reads the login from the Secret Service over D-Bus: nothing is linked
  const linux = tempDir("agy-private-linux");
  linkKeychains(linux, "linux", real);
  assert.equal(existsSync(join(linux, "Library")), false);
  // a macOS home with no keychain folder: nothing to link, and no dangling link
  const bare = tempDir("agy-private-bare");
  linkKeychains(bare, "darwin", tempDir("agy-no-keychains"));
  assert.equal(existsSync(join(bare, "Library")), false);
});
