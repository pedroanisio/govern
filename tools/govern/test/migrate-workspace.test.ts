// scripts/migrate-workspace.ts brings a workspace written before the processes left the core up to date: a dry run changes nothing, --apply
// writes, and a second run finds nothing to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { makeEnv, govern, setConfig, HERE, type Env } from "./helpers.ts";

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

/** A workspace that relied on the built-in video process: lanes without "process", a frozen video lane whose definition's
 *  folder was the built-in one, and no video process of its own. */
function oldWorkspace(): Env {
  const e = makeEnv("migrate");
  for (const [slug, args] of [["film", ["--kind", "long"]], ["pinned", ["--kind", "short", "--pin"]], ["chore", ["--process", "ops"]], ["code", ["--process", "dev"]]] as const)
    assert.equal(govern(e, ["new", slug, ...args]).code, 0, slug);
  legacy(e, "film", (l) => { delete l.process; });
  legacy(e, "chore", (l) => { delete l.process; });
  legacy(e, "pinned", (l) => { (l.processSnapshot as Record<string, unknown>).dir = "/opt/govern/releases/0.3.25/tools/govern/processes"; });
  rmSync(join(e.root, "PALS-Notes", "processes"), { recursive: true });
  setConfig(e, { defaultProcess: undefined });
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
  assert.match(r.stdout, /PALS-Notes\/processes\/video\.json: install the video process/);
  assert.doesNotMatch(r.stdout, /code\/govern\.json/, "a lane that needs nothing is not listed");
  assert.match(r.stdout, /run again with --apply/);
  assert.equal(readFileSync(laneFile(e, "film"), "utf8"), before);
  assert.ok(!existsSync(join(e.root, "PALS-Notes", "processes", "video.json")));
});

test("migrate-workspace --apply leaves lanes govern reads, installs the process they run, and a second run finds nothing", () => {
  const e = oldWorkspace();
  assert.match(govern(e, ["brief", "film"]).err, /migrate-workspace\.ts/, "govern refuses the lane before");
  const r = migrate(e, "--apply");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /changes written/);
  assert.equal(readLane(e, "film").process, "video");
  assert.equal(readLane(e, "chore").process, "ops");
  assert.equal((readLane(e, "pinned").processSnapshot as Record<string, unknown>).dir, join(e.root, "PALS-Notes", "processes"));
  for (const slug of ["film", "chore", "pinned", "code"]) assert.equal(govern(e, ["brief", slug]).code, 0, slug);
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
