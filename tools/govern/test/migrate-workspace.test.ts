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
  assert.match(r.stdout, /PALS-Notes\/projects\/chore\/govern\.json: "lang": "en" dropped \(process ops declares no language\)/);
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
