// govern models (lib/models.ts): each engine's ModelCatalog asks its CLI for its models (the fakes print listings captured from
// the real CLIs, test/fixtures/models/), and marks which model govern runs for tasks, self-tests and profiles. Claude has no
// listing command and says so; an engine not installed is said so; a listing that parses to nothing is an error, never "no models".
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { makeEnv, govern, jsonl, write, type Env } from "./helpers.ts";
import { CATALOGS } from "../lib/models.ts";
import { ENGINES } from "../lib/caps.ts";
import { queueModel } from "../lib/queue.ts";
import { checkModel } from "../lib/capcheck.ts";

type Report = { engines: { engine: string; listing: { kind: string; models?: { id: string; hidden?: boolean }[]; engineDefault?: string; error?: string }; govern: { task: string | null; check: string | null }; profiles: { profile: string; model: string }[]; notOffered: string[] }[] };
const json = (e: Env, args: string[] = [], env: Record<string, string> = {}): { code: number | null; r: Report } => {
  const g = govern(e, ["models", ...args, "--json"], env);
  return { code: g.code, r: JSON.parse(g.out) as Report };
};
const of = (r: Report, engine: string) => r.engines.find((x) => x.engine === engine) ?? assert.fail(`no ${engine}`);

test("every engine has a model catalog: the table is keyed by the engine list", () => {
  assert.deepEqual(Object.keys(CATALOGS).sort(), [...ENGINES].sort());
});

test("govern models lists each engine's models from its CLI and marks what govern runs", () => {
  const e = makeEnv("models");
  const g = govern(e, ["models"]);
  assert.equal(g.code, 0, g.err);
  // Claude: no listing command, its documented aliases, govern's choices marked
  assert.match(g.out, /^claude {2}Claude Code's documented aliases · it has no command that lists models; a full model id works too$/m);
  assert.match(g.out, /^ {2}govern runs: tasks sonnet · self-tests haiku · profile researcher sonnet$/m);
  assert.match(g.out, /^ {2}sonnet +← tasks, profile researcher$/m);
  // Codex: the JSON list, hidden ones marked, its own default
  assert.match(g.out, /^codex {2}codex debug models · 5 models \(3 hidden\)$/m);
  assert.match(g.out, /^ {2}gpt-reserve +GPT-Reserve {2}← hidden$/m);
  assert.match(g.out, /^ {2}govern runs: tasks codex's own default · self-tests codex's own default$/m);
  // Grok: the default it reports; the "default" alias is not a model; the login line is never echoed
  assert.match(g.out, /^ {2}govern runs: tasks grok's own default \(grok-4\.7\) · self-tests grok's own default \(grok-4\.7\)$/m);
  assert.match(g.out, /^ {2}grok-4\.7 +← grok's default$/m);
  const grok = g.out.slice(g.out.indexOf("\ngrok  "), g.out.indexOf("\nantigravity  "));
  assert.doesNotMatch(grok, /^ {2}default$/m, "grok's \"default\" is an alias, not a model");
  assert.doesNotMatch(g.out, /logged in/i);
  // agy and OpenCode
  assert.match(g.out, /^antigravity {2}agy models · 20 models$/m);
  assert.match(g.out, /^ {2}claude-sonnet-5-5-medium +Claude Sonnet 5\.5 \(Medium\)$/m);
  assert.match(g.out, /^opencode {2}opencode models --standalone · 86 models$/m);
  assert.match(g.out, /^ {2}opencode\/claude-sonnet-5-5 +← tasks$/m);
  assert.match(g.out, /^ {2}opencode\/claude-haiku-5-5 +← self-tests$/m);
  // Muse: no listing command, and nothing is run (its launcher would update itself)
  assert.match(g.out, /^muse {2}no listing command · Muse Code has no command that lists models \(muse 1\.4\.28\); name one as muse knows it$/m);
  assert.match(g.out, /^ {2}govern runs: tasks muse's own default · self-tests muse's own default$/m);
});

test("--json: each engine's listing, govern's models (null: the engine's own default) and nothing flagged when all is offered", () => {
  const e = makeEnv("models-json");
  const { code, r } = json(e);
  assert.equal(code, 0);
  assert.deepEqual(r.engines.map((x) => [x.engine, x.listing.kind]), [["claude", "names"], ["codex", "list"], ["grok", "list"], ["antigravity", "list"], ["opencode", "list"], ["muse", "unlisted"]]);
  assert.deepEqual(of(r, "muse").govern, { task: null, check: null }, "muse's own default unless configured");
  assert.deepEqual(of(r, "codex").govern, { task: null, check: null });
  assert.equal(of(r, "codex").listing.models!.filter((m) => m.hidden).length, 3);
  assert.equal(of(r, "grok").listing.engineDefault, "grok-4.7");
  assert.deepEqual(of(r, "opencode").govern, { task: "opencode/claude-sonnet-5-5", check: "opencode/claude-haiku-5-5" });
  assert.deepEqual(r.engines.flatMap((x) => x.notOffered), []);
  assert.deepEqual(of(r, "claude").notOffered, [], "a documented list is never used to judge");
});

test("a configured model, a profile's model and one the engine does not offer are shown where govern runs them", () => {
  const e = makeEnv("models-config");
  write(join(e.root, "caps", "team.json"), JSON.stringify({ version: 1, profiles: [
    { name: "grok-fast", description: "grok on a set model", engine: "grok", model: "grok-4.6", capabilities: ["read"] },
    { name: "oc-gone", description: "a model OpenCode does not offer", engine: "opencode", model: "opencode/retired-1", capabilities: ["read"] }] }));
  const env = { GOVERN_CAPABILITIES: join(e.root, "caps"), GOVERN_QUEUE_GROK_MODEL: "grok-4.5", GOVERN_QUEUE_OPENCODE_MODEL: "opencode/nope-9" };
  const { code, r } = json(e, ["grok", "opencode"], env);
  assert.equal(code, 0);
  assert.deepEqual(r.engines.map((x) => x.engine), ["grok", "opencode"], "only the engines named");
  assert.deepEqual(of(r, "grok").govern.task, "grok-4.5");
  assert.deepEqual(of(r, "grok").profiles, [{ profile: "grok-fast", model: "grok-4.6" }]);
  assert.deepEqual(of(r, "opencode").notOffered, ["opencode/nope-9", "opencode/retired-1"]);
  const t = govern(e, ["models", "grok", "opencode"], env).out;
  assert.match(t, /^ {2}grok-4\.6 +← profile grok-fast$/m);
  assert.match(t, /^ {2}grok-4\.5 +← tasks$/m);
  assert.match(t, /^ {2}⚠ not offered to this account: opencode\/nope-9, opencode\/retired-1 \(a run on it fails\)$/m);
});

test("an engine not installed is said so: no failure when listing all, exit 1 when it is named", () => {
  const e = makeEnv("models-missing");
  const all = json(e, [], { GOVERN_GROK_BIN: "/nonexistent/grok" });
  assert.equal(all.code, 0);
  assert.equal(of(all.r, "grok").listing.kind, "missing");
  assert.match(of(all.r, "grok").listing.error!, /\/nonexistent\/grok: not found \(govern doctor --only engines says where it is\)/);
  assert.equal(json(e, ["grok"], { GOVERN_GROK_BIN: "/nonexistent/grok" }).code, 1);
});

test("a listing that fails or no longer parses is an error naming the command, never 'no models', and never echoes the output", () => {
  const e = makeEnv("models-broken");
  const bad = govern(e, ["models", "antigravity", "grok", "codex"], { FAKE_AGY_MODELS: "Signed in as someone@example.com\nnothing here\n", FAKE_GROK_MODELS_EXIT: "3", FAKE_CODEX_MODELS: "{not json" });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /^antigravity {2}agy models · agy models: no model in its output \(its format may have changed; docs\/ENGINES\.md, Models\)$/m);
  assert.match(bad.out, /^grok {2}grok models · \S*grok\S* models: exited 3$/m);
  assert.match(bad.out, /^codex {2}codex debug models · codex debug models: not JSON \(its format may have changed\)$/m);
  assert.doesNotMatch(bad.out, /someone@example\.com|nothing here/);
  const gone = govern(e, ["models", "nosuch"]);
  assert.notEqual(gone.code, 0);
  assert.match(gone.err, /nosuch is not an engine \(claude, codex, grok, antigravity, opencode, muse\)/);
});

test("OpenCode is asked as a sealed run asks: --standalone, govern's private config folder, project config off", () => {
  const e = makeEnv("models-opencode");
  assert.equal(govern(e, ["models", "opencode"]).code, 0);
  const call = jsonl(join(e.root, "opencode.log")).find((l) => l.argv[0] === "models");
  assert.deepEqual(call.argv, ["models", "--standalone"]);
  assert.match(call.env.XDG_CONFIG_HOME, /govern-models-opencode-/);
  assert.equal(call.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
});

test("the models govern lists are the ones its runs pass: one function each for tasks and self-tests", () => {
  const back = { ...process.env };
  try {
    for (const k of Object.keys(process.env)) if (/^GOVERN_(QUEUE_\w+_MODEL|\w+_CHECK_MODEL)$/.test(k)) delete process.env[k];
    assert.equal(queueModel("claude"), "sonnet");
    assert.equal(queueModel("claude", "opus"), "opus");
    assert.equal(queueModel("codex"), undefined);
    assert.equal(queueModel("grok"), undefined);
    assert.equal(queueModel("opencode"), "opencode/claude-sonnet-5-5");
    assert.equal(queueModel("antigravity", undefined, "gemini-4-neon-low"), "gemini-4-neon-low", "a run's own model wins");
    assert.equal(checkModel("claude", "opus"), "haiku", "a Claude self-test always probes on its check model");
    assert.equal(checkModel("grok", "default"), undefined, "grok's \"default\" is its own default");
    assert.equal(checkModel("opencode"), "opencode/claude-haiku-5-5");
    process.env.GOVERN_QUEUE_GROK_MODEL = "grok-4.5";
    assert.equal(CATALOGS.grok.taskModel(), "grok-4.5");
  } finally { process.env = back; }
});
