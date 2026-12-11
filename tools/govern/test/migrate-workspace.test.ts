// scripts/migrate-workspace.ts brings a workspace an older govern wrote up to date: a dry run changes nothing, --apply writes,
// and a second run finds nothing to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { makeEnv, govern, setConfig, write, HERE, type Env } from "./helpers.ts";

const SCRIPT = join(HERE, "..", "scripts", "migrate-workspace.ts");
const migrate = (e: Env, ...args: string[]) =>
  spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", SCRIPT, e.root, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
const laneFile = (e: Env, slug: string) => join(e.projects, slug, "govern.json");
const readLane = (e: Env, slug: string) => JSON.parse(readFileSync(laneFile(e, slug), "utf8")) as Record<string, unknown>;
/** Rewrite lane `slug` the way an older govern could have left it. */
function legacy(e: Env, slug: string, f: (lane: Record<string, unknown>) => void): void {
  const lane = readLane(e, slug);
  f(lane);
  writeFileSync(laneFile(e, slug), JSON.stringify(lane));
}

type Json = Record<string, unknown>;
/** A workspace that relied on the built-in video process: lanes without "process" and with "lang", a lane that froze the
 *  old video definition (exitFrom, {packages}, no lang field, its folder the built-in one), a config naming the workflow
 *  document and the packages folder, and no video process of its own. */
function oldWorkspace(): Env {
  const e = makeEnv("migrate");
  for (const [slug, args] of [["film", ["--kind", "long"]], ["pinned", ["--kind", "short", "--pin"]], ["chore", ["--process", "ops"]], ["code", ["--process", "dev"]]] as const)
    assert.equal(govern(e, ["new", slug, ...args]).code, 0, slug);
  legacy(e, "film", (l) => { delete l.process; delete l.data; l.lang = "pt-BR"; });
  legacy(e, "chore", (l) => { delete l.process; l.lang = "en"; });
  legacy(e, "code", (l) => { l.lang = "en"; });
  legacy(e, "pinned", (l) => {
    const snap = l.processSnapshot as Json, def = JSON.parse(snap.definition as string) as Json;
    delete def.fields;
    def.exitFrom = "workflow";
    for (const st of def.stages as Json[]) delete st.exit;
    def.publish = JSON.parse(JSON.stringify(def.publish).replaceAll("{paths.packages}", "{packages}"));
    snap.definition = JSON.stringify(def);
    snap.hash = createHash("sha256").update(snap.definition as string).digest("hex");
    snap.dir = "/opt/govern/releases/0.3.25/tools/govern/processes";
    delete l.data;
    l.lang = "en";
  });
  rmSync(join(e.root, "PALS-Notes", "processes"), { recursive: true });
  write(join(e.root, "WORKFLOW.md"), "| # | Stage | Use | Exit when |\n|---|---|---|---|\n| 1 | Plan | x | the subject passes the [depth test](a.md) |\n| 2 | Script | x | a timed `screenplay` |\n");
  const cfg = JSON.parse(readFileSync(join(e.root, "govern.config.json"), "utf8")) as Json;
  setConfig(e, { defaultProcess: undefined, workflow: "WORKFLOW.md", packages: "PALS-Notes/packages", paths: { filmBuild: (cfg.paths as Json).filmBuild } });
  return e;
}

test("migrate-workspace: a dry run lists every change and writes nothing", () => {
  const e = oldWorkspace();
  const before = readFileSync(laneFile(e, "film"), "utf8");
  const r = migrate(e);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PALS-Notes\/projects\/film\/govern\.json: "process": "video" \(kind long\)/);
  assert.match(r.stdout, /PALS-Notes\/projects\/chore\/govern\.json: "process": "ops" \(kind ops\)/);
  assert.match(r.stdout, /PALS-Notes\/projects\/pinned\/govern\.json: processSnapshot\.dir: PALS-Notes\/processes/);
  assert.match(r.stdout, /PALS-Notes\/projects\/pinned\/govern\.json: processSnapshot: "exitFrom" removed, 2 exit conditions copied into its stages; \{packages\} is now \{paths\.packages\}; declares the field "lang"/);
  assert.match(r.stdout, /PALS-Notes\/projects\/film\/govern\.json: "lang": "pt-BR" is now data\.lang/);
  assert.match(r.stdout, /PALS-Notes\/projects\/chore\/govern\.json: "lang": "en" dropped \(the language every lane had; process ops is built in and declares none\)/);
  assert.match(r.stdout, /govern\.config\.json: "workflow" removed \(its exit conditions go into the stages\)/);
  assert.match(r.stdout, /govern\.config\.json: "packages" is now "paths\.packages": PALS-Notes\/packages/);
  assert.match(r.stdout, /PALS-Notes\/processes\/video\.json: install the video process from .*, with WORKFLOW\.md's exit conditions in its stages/);
  assert.match(r.stdout, /run again with --apply/);
  assert.equal(readFileSync(laneFile(e, "film"), "utf8"), before);
  assert.ok(!existsSync(join(e.root, "PALS-Notes", "processes", "video.json")));
});

test("migrate-workspace --apply leaves lanes govern reads, installs the process they run, and a second run finds nothing", () => {
  const e = oldWorkspace();
  assert.match(govern(e, ["status"]).err, /\$\.workflow: removed: a stage's exit condition is the stage's "exit" in its process file.*migrate-workspace\.ts/, "govern refuses the config before");
  const r = migrate(e, "--apply");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /changes written/);
  assert.equal(readLane(e, "film").process, "video");
  assert.equal(readLane(e, "chore").process, "ops");
  assert.deepEqual(readLane(e, "film").data, { lang: "pt-BR" });
  for (const slug of ["chore", "code"]) assert.equal(readLane(e, slug).lang, undefined, slug);
  const cfg = JSON.parse(readFileSync(join(e.root, "govern.config.json"), "utf8")) as Json;
  assert.equal(cfg.workflow, undefined);
  assert.equal(cfg.packages, undefined);
  assert.equal((cfg.paths as Json).packages, "PALS-Notes/packages");
  const snap = readLane(e, "pinned").processSnapshot as Json, def = JSON.parse(snap.definition as string) as Json;
  assert.equal(snap.dir, join(e.root, "PALS-Notes", "processes"));
  assert.equal(def.exitFrom, undefined);
  assert.deepEqual((def.stages as Json[]).slice(0, 3).map((s) => s.exit), ["the subject passes the depth test", "a timed screenplay", undefined]);
  for (const slug of ["film", "chore", "pinned", "code"]) assert.equal(govern(e, ["brief", slug]).code, 0, slug);
  assert.match(govern(e, ["brief", "film"]).out, /exit when: the subject passes the depth test/, "the installed video carries the document's exit conditions");
  assert.match(govern(e, ["brief", "pinned"]).out, /exit when: the subject passes the depth test/, "so does the frozen definition");
  assert.match(govern(e, ["brief", "film"]).out, /case data: \{"lang":"pt-BR"\}/);
  assert.match(govern(e, ["manual", "video"]).out, /Working on a video with govern/);
  assert.match(govern(e, ["prompts", "video"]).out, /hooks/);
  const again = migrate(e, "--apply");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, "the workspace is up to date\n");
});

test("migrate-workspace adds a processes folder to a config that names none, only when it installs a process", () => {
  const e = oldWorkspace();
  const cfg = join(e.root, "govern.config.json");
  const { processes: _, ...rest } = JSON.parse(readFileSync(cfg, "utf8")) as Record<string, unknown>;
  writeFileSync(cfg, JSON.stringify(rest));
  assert.equal(migrate(e, "--apply").status, 0);
  assert.equal(JSON.parse(readFileSync(cfg, "utf8")).processes, "processes");
  assert.ok(existsSync(join(e.root, "processes", "video.json")));
  assert.equal(govern(e, ["brief", "film"]).code, 0);
});

test("migrate-workspace refuses a folder that is no workspace, and a usage it does not know", () => {
  const e = makeEnv("migrate-none");
  rmSync(join(e.root, "govern.config.json"));
  const r = migrate(e);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not a govern workspace/);
  assert.equal(migrate(e, "--force").status, 2);
});

/** A workspace with its own process that never declared a language, whose lanes still carry the old top-level "lang",
 *  whose prompt reads {{lang}} and whose own program reads "lang" from a lane's govern.json. */
function ownProcessWorkspace(): Env {
  const e = makeEnv("migrate-own");
  const procs = join(e.root, "PALS-Notes", "processes");
  write(join(procs, "writer.json"), JSON.stringify({ version: 1, name: "writer", prompts: "writer/prompts", stages: [{ name: "draft" }, { name: "check" }] }));
  write(join(procs, "writer", "prompts", "outline.md"), "---\nschema: s.json\n---\nWrite in {{lang}} for {{ lang }}.\n");
  write(join(procs, "writer", "contract.py"), "import json\ng = json.load(open('govern.json'))\nif g.get(\"lang\") != \"pt-BR\": raise SystemExit('A1')\n");
  write(join(procs, "writer", "node_modules", "dep", "index.js"), "module.exports = { 'lang': 1 };\n");
  write(join(procs, "notes.json"), JSON.stringify({ version: 1, name: "notes", prompts: "notes/prompts", stages: [{ name: "write" }] }));
  write(join(procs, "notes", "prompts", "say.md"), "---\nschema: s.json\n---\nIn {{lang}}.\n");
  for (const [slug, args] of [["essay", ["--process", "writer"]], ["odd", ["--process", "writer"]], ["frozen", ["--process", "writer", "--pin"]], ["task", ["--process", "ops"]]] as const)
    assert.equal(govern(e, ["new", slug, ...args]).code, 0, slug);
  legacy(e, "essay", (l) => { l.lang = "pt-BR"; });
  legacy(e, "odd", (l) => { l.lang = "en"; });
  legacy(e, "frozen", (l) => { l.lang = "pt-BR"; });
  legacy(e, "task", (l) => { l.lang = "en"; });
  return e;
}

test("migrate-workspace keeps a lane's language as data.lang when its process is the workspace's own, and declares the field", () => {
  const e = ownProcessWorkspace();
  const dry = migrate(e);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /essay\/govern\.json: "lang": "pt-BR" is now data\.lang/);
  assert.match(dry.stdout, /odd\/govern\.json: "lang": "en" is now data\.lang/);
  assert.match(dry.stdout, /PALS-Notes\/processes\/writer\.json: declares the field "lang", "pt-BR" by default/, "most of its lanes are pt-BR");
  assert.match(dry.stdout, /PALS-Notes\/processes\/notes\.json: declares the field "lang", "en" by default/, "a process with no lanes whose prompts used {{lang}}");
  assert.match(dry.stdout, /writer\/prompts\/outline\.md: \{\{lang\}\} is now \{\{data\.lang\}\}/);
  assert.match(dry.stdout, /check by hand: PALS-Notes\/processes\/writer\/contract\.py:3 names "lang"/);
  assert.doesNotMatch(dry.stdout, /node_modules/);
  assert.doesNotMatch(dry.stdout, /dropped \(.*writer/);

  const r = migrate(e, "--apply");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readLane(e, "essay").data, { lang: "pt-BR" });
  assert.deepEqual(readLane(e, "odd").data, { lang: "en" });
  assert.deepEqual(readLane(e, "frozen").data, { lang: "pt-BR" });
  assert.equal(readLane(e, "task").lang, undefined);
  const writer = JSON.parse(readFileSync(join(e.root, "PALS-Notes", "processes", "writer.json"), "utf8")) as Json;
  assert.deepEqual((writer.fields as Json).lang, { type: "string", default: "pt-BR" });
  const snap = readLane(e, "frozen").processSnapshot as Json;
  assert.deepEqual(((JSON.parse(snap.definition as string) as Json).fields as Json).lang, { type: "string", default: "pt-BR" });
  assert.equal(readFileSync(join(e.root, "PALS-Notes", "processes", "writer", "prompts", "outline.md"), "utf8"), "---\nschema: s.json\n---\nWrite in {{data.lang}} for {{data.lang}}.\n");
  for (const slug of ["essay", "odd", "frozen", "task"]) assert.equal(govern(e, ["brief", slug]).code, 0, slug);
  assert.match(govern(e, ["brief", "essay"]).out, /case data: \{"lang":"pt-BR"\}/);
  assert.equal(govern(e, ["new", "later", "--process", "notes"]).code, 0);
  assert.deepEqual(readLane(e, "later").data, { lang: "en" }, "a new lane gets the old default");
  const again = migrate(e, "--apply");
  assert.equal(again.stdout, "the workspace is up to date\n");
});

test("migrate-workspace writes nothing when a built-in process's lane has a language other than en, and says what to do", () => {
  const e = ownProcessWorkspace();
  legacy(e, "task", (l) => { l.lang = "pt-BR"; });
  const before = readFileSync(laneFile(e, "essay"), "utf8");
  const dry = migrate(e);
  assert.equal(dry.status, 1);
  assert.match(dry.stdout, /task\/govern\.json: cannot migrate: "lang": "pt-BR": process ops is built in and declares no language.*ops\.json/);
  assert.match(dry.stdout, /must be resolved before --apply/);
  const r = migrate(e, "--apply");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /nothing written: .*task\/govern\.json/);
  assert.equal(readFileSync(laneFile(e, "essay"), "utf8"), before);
});

test("migrate-workspace gives a process the language its manual tells govern new to give, rewrites that line, and names every other --lang", () => {
  const e = makeEnv("migrate-manual");
  const procs = join(e.root, "PALS-Notes", "processes");
  write(join(procs, "news.json"), JSON.stringify({ version: 1, name: "news", manual: "news/MANUAL.md", stages: [{ name: "draft" }] }));
  write(join(procs, "news", "MANUAL.md"), "# News\n\n```sh\ngovern new news/<slug> --process news --lang pt-BR\ngovern new news/<slug> --process news --lang=pt-BR --data '{\"x\":1}'\n```\nThe ElevenLabs `--language pt` flag is another thing.\n");
  write(join(procs, "news", "run.py"), "subprocess.run(['govern', 'new', slug, '--lang', 'pt-BR'])\nsubprocess.run(['tts', '--language', 'pt'])\n");
  write(join(procs, "tie.json"), JSON.stringify({ version: 1, name: "tie", stages: [{ name: "draft" }] }));
  write(join(procs, "said.json"), JSON.stringify({ version: 1, name: "said", stages: [{ name: "draft" }] }));
  write(join(procs, "said", "MANUAL.md"), "govern new said/<slug> --process said --data '{\"lang\":\"pt-BR\"}'\n");
  write(join(e.root, "README.md"), "Start one: govern new news/x --process news --lang pt-BR\n");
  write(join(e.root, "state", "process-adoptions.jsonl"), JSON.stringify({ at: "2026-12-09T00:00:00Z", process: "news", sha256: "0".repeat(64), quote: "adopt" }) + "\n");
  setConfig(e, { state: "state" });
  for (const [slug, proc] of [["news/a", "news"], ["tie/a", "tie"], ["tie/b", "tie"], ["said/a", "said"]] as const) assert.equal(govern(e, ["new", slug, "--process", proc]).code, 0, slug);
  legacy(e, "news/a", (l) => { l.lang = "en"; });
  legacy(e, "tie/a", (l) => { l.lang = "pt-BR"; });
  legacy(e, "tie/b", (l) => { l.lang = "en"; });
  legacy(e, "said/a", (l) => { l.lang = "en"; });

  const dry = migrate(e);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /processes\/news\.json: declares the field "lang", "pt-BR" by default; it was adopted \(state\/process-adoptions\.jsonl\), and the rewritten file's sha256 is not the one adopted/, "the manual wins over the one en lane");
  assert.match(dry.stdout, /processes\/tie\.json: declares the field "lang", "en" by default/, "a tie keeps en");
  assert.match(dry.stdout, /processes\/said\.json: declares the field "lang", "pt-BR" by default/, "a manual already saying --data");
  assert.match(dry.stdout, /news\/MANUAL\.md: govern new's --lang is now --data '\{"lang":…\}' \(1 line\)/);
  assert.match(dry.stdout, /check by hand: PALS-Notes\/processes\/news\/MANUAL\.md:5 names --lang/, "a line that already passes --data");
  assert.match(dry.stdout, /check by hand: PALS-Notes\/processes\/news\/run\.py:1 names --lang/);
  assert.match(dry.stdout, /check by hand: README\.md:1 names --lang/);
  assert.doesNotMatch(dry.stdout, /run\.py:2|MANUAL\.md:6/, "--language is not --lang");

  assert.equal(migrate(e, "--apply").status, 0);
  const manual = readFileSync(join(procs, "news", "MANUAL.md"), "utf8");
  assert.match(manual, /govern new news\/<slug> --process news --data '\{"lang":"pt-BR"\}'\n/);
  assert.match(manual, /--lang=pt-BR --data/, "left to a person");
  assert.equal(readFileSync(join(e.root, "README.md"), "utf8"), "Start one: govern new news/x --process news --lang pt-BR\n", "never rewritten");
  assert.equal(govern(e, ["new", "news/b", "--process", "news"]).code, 0);
  assert.deepEqual(readLane(e, "news/b").data, { lang: "pt-BR" });
  assert.deepEqual(readLane(e, "news/a").data, { lang: "en" }, "a lane keeps its own");
});
