// Brings a workspace an older govern wrote up to date. A dry run prints each change; --apply writes them.
//
// Now every lane names its process (a lane without one fell back by its kind: ops to ops, any other to video), and
// the video and infographic processes are no longer built in: they are examples (examples/processes) a workspace installs.
// So a lane without "process" gets the one it fell back to, and a workspace whose lanes run video or infographic gets
// that process installed in its processes folder, unless it already has its own.
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, cpSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The processes govern no longer ships built in, and where their files are now. */
export const EXAMPLES = resolve(HERE, "..", "examples", "processes");
const MOVED = ["video", "infographic"];

type Json = Record<string, unknown>;
/** One change: the file it touches and what it does there. */
export interface Change { file: string; what: string }

const readJson = (f: string): Json => JSON.parse(readFileSync(f, "utf8")) as Json;
const writeJson = (f: string, v: unknown): void => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

/** Every lane's govern.json under `dir`: a lane's own govern/ folder (its ledger and job logs) holds none. */
function laneFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    if (n === "govern.json") return [p];
    return n !== "govern" && statSync(p).isDirectory() ? laneFiles(p) : [];
  });
}

/** The workspace at `root`: its config file (which a .govern/ workspace need not have), the config, and its folders. */
function workspace(root: string): { configFile: string; config: Json; base: string; projects: string; processes?: string; dotted: boolean } {
  const cfgFile = join(root, "govern.config.json"), dot = join(root, ".govern");
  const dotted = !existsSync(cfgFile) && existsSync(dot);
  if (!dotted && !existsSync(cfgFile)) throw new Error(`${root} is not a govern workspace: it has no govern.config.json and no .govern/`);
  const configFile = dotted ? join(dot, "config.json") : cfgFile;
  const config = existsSync(configFile) ? readJson(configFile) : {};
  const base = dirname(configFile);
  const folder = (key: string, env: string): string | undefined =>
    process.env[env] || (typeof config[key] === "string" ? resolve(base, config[key] as string) : dotted ? join(base, key) : undefined);
  const projects = folder("projects", "GOVERN_PROJECTS") ?? (() => { throw new Error(`${configFile} names no "projects"`); })();
  return { configFile, config, base, projects, processes: folder("processes", "GOVERN_PROCESSES"), dotted };
}

/** The changes that bring the workspace at `root` up to date; written only with `apply`. */
export function migrate(root: string, o: { apply: boolean }): Change[] {
  const ws = workspace(resolve(root)), changes: Change[] = [];
  const rel = (f: string) => relative(resolve(root), f) || ".";
  const note = (file: string, what: string) => changes.push({ file: rel(file), what });
  let configChanged = false;

  // The processes folder the moved processes are installed in: the workspace's, else one made beside its config.
  const processes = ws.processes ?? join(ws.base, "processes");

  const lanes = laneFiles(ws.projects).map((file) => ({ file, lane: readJson(file), changed: false }));
  const used = new Set<string>();
  for (const l of lanes) {
    if (typeof l.lane.process !== "string") {
      l.lane.process = l.lane.kind === "ops" ? "ops" : "video";
      l.changed = true;
      note(l.file, `"process": "${l.lane.process}" (kind ${String(l.lane.kind)})`);
    }
    const snap = l.lane.processSnapshot as Json | undefined;
    const name = l.lane.process as string;
    if (snap && MOVED.includes(name) && typeof snap.dir === "string" && !existsSync(join(snap.dir, `${name}.json`))) {
      // a frozen definition reads its manual and prompts from its folder: the built-in one is gone
      snap.dir = processes;
      l.changed = true;
      note(l.file, `processSnapshot.dir: ${rel(processes)} (the ${name} process's manual and prompts)`);
    }
    if (MOVED.includes(name)) used.add(name);
  }

  const install = [...used].filter((n) => !existsSync(join(processes, `${n}.json`))).sort();
  if (install.length && !ws.processes) {
    ws.config.processes = "processes";
    configChanged = true;
    note(ws.configFile, `"processes": "processes" (a folder for the processes the workspace installs)`);
  }
  for (const n of install) note(join(processes, `${n}.json`), `install the ${n} process from ${EXAMPLES}`);

  if (o.apply) {
    if (configChanged) { mkdirSync(dirname(ws.configFile), { recursive: true }); writeJson(ws.configFile, ws.config); }
    for (const n of install) {
      mkdirSync(processes, { recursive: true });
      cpSync(join(EXAMPLES, `${n}.json`), join(processes, `${n}.json`));
      cpSync(join(EXAMPLES, n), join(processes, n), { recursive: true });
    }
    for (const l of lanes) if (l.changed) writeJson(l.file, l.lane);
  }
  return changes;
}

if (import.meta.main) {
  const args = process.argv.slice(2), apply = args.includes("--apply");
  const rest = args.filter((a) => a !== "--apply");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-"))) {
    process.stderr.write("usage: node migrate-workspace.ts [WORKSPACE] [--apply]\n");
    process.exit(2);
  }
  try {
    const changes = migrate(rest[0] ?? process.cwd(), { apply });
    for (const c of changes) process.stdout.write(`${c.file}: ${c.what}\n`);
    process.stdout.write(changes.length === 0 ? "the workspace is up to date\n"
      : apply ? `${changes.length} changes written\n` : `${changes.length} changes; run again with --apply to write them\n`);
  } catch (e) {
    process.stderr.write(`migrate-workspace: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
