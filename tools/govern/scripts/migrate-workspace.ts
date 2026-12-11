// Brings a workspace an older govern wrote up to date. A dry run prints each change; --apply writes them.
//
// Now every lane names its process (a lane without one fell back by its kind: ops to ops, any other to video), and the
// video and infographic processes are no longer built in: they are examples (examples/processes) a workspace installs.
// Three things only the video process used are gone from the core as well:
// - a lane's "lang": a process that uses it declares it as a field, so a lane keeps it as data.lang. The video example
//   declares it; a workspace's own process, and a definition frozen in a lane, are given the field here (default "en",
//   the language an older govern gave every lane), and its prompts' {{lang}} becomes {{data.lang}}. A built-in process
//   (dev, ops) cannot be given a field: its lanes' "en" carries nothing and is dropped, and any other value stops --apply;
// - "exitFrom": "workflow" with the config's "workflow" document: each stage's exit condition is its own "exit", copied
//   here from the document's table (the row numbered as the stage, its fourth cell);
// - the config's "packages" folder and the {packages} placeholder: it is "paths.packages", {paths.packages}.
// So this script gives each lane its process and data.lang, installs the process its lanes run when the workspace has
// none of its own, and rewrites the config, the workspace's process files and the definitions frozen in lanes.
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, cpSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The processes govern no longer ships built in, and where their files are now. */
export const EXAMPLES = resolve(HERE, "..", "examples", "processes");
const MOVED = ["video", "infographic"];
/** The video process's language field, as examples/processes/video.json declares it. */
const LANG_FIELD = { type: "string", enum: ["en", "pt-BR"], default: "en" };
/** The language field another process is given: any text, by default the language its process uses (see langDefault). */
const anyLangField = (dflt: string): Json => ({ type: "string", default: dflt });
/** Program files in a process folder, which may read a lane's top-level "lang" from its govern.json. */
const CODE = /\.(py|ts|mts|js|mjs|cjs|sh|bash|rb|pl)$/;
const READS_LANG = /["']lang["']/;
/** Folders of installed dependencies and caches, never a process's own files. */
const SKIP_DIRS = new Set(["node_modules", ".venv", "venv", "__pycache__", ".git"]);
const PROMPT_LANG = /\{\{\s*lang\s*\}\}/g;
/** `--lang X` (or `--lang=X`) as an older govern's `new` took it; `--language` and the like are not it. */
const LANG_FLAG = /--lang(?:[ =]+)(['"]?)([A-Za-z][A-Za-z0-9-]*)\1(?![\w-])/g;
const HAS_LANG_FLAG = /--lang(?![\w-])/;
/** The language a `govern new … --data '{"lang":"X"}'` line gives, as a manual already updated by hand says it. */
const DATA_LANG = /--data\s+['"][^'"]*\\?"lang\\?"\s*:\s*\\?"([A-Za-z][A-Za-z0-9-]*)\\?"/g;

type Json = Record<string, unknown>;
/** One change: the file it touches and what it does there. */
export interface Change { file: string; what: string }

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    if (SKIP_DIRS.has(n)) return [];
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

const readJson = (f: string): Json => JSON.parse(readFileSync(f, "utf8")) as Json;
const writeJson = (f: string, v: unknown): void => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
/** Markdown as plain text, as govern read a workflow document's cell: link text kept, backticks and runs of space gone. */
const plain = (md: string): string => md.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/`/g, "").replace(/\s+/g, " ").trim();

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
function workspace(root: string): { configFile: string; config: Json; base: string; projects: string; processes?: string; state: string } {
  const cfgFile = join(root, "govern.config.json"), dot = join(root, ".govern");
  const dotted = !existsSync(cfgFile) && existsSync(dot);
  if (!dotted && !existsSync(cfgFile)) throw new Error(`${root} is not a govern workspace: it has no govern.config.json and no .govern/`);
  const configFile = dotted ? join(dot, "config.json") : cfgFile;
  const config = existsSync(configFile) ? readJson(configFile) : {};
  const base = dirname(configFile);
  const folder = (key: string, env: string): string | undefined =>
    process.env[env] || (typeof config[key] === "string" ? resolve(base, config[key] as string) : dotted ? join(base, key) : undefined);
  const projects = folder("projects", "GOVERN_PROJECTS") ?? (() => { throw new Error(`${configFile} names no "projects"`); })();
  return { configFile, config, base, projects, processes: folder("processes", "GOVERN_PROCESSES"),
    state: folder("state", "GOVERN_STATE") ?? join(dirname(projects), "govern-state") };
}

/** The "Exit when" cell of each numbered row of a workflow document's table, by the row's number. */
function workflowExits(file: string): Map<number, string> {
  const exits = new Map<number, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\| (\d+) \|/.exec(line);
    if (!m) continue;
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim()).filter((_, i, a) => i > 0 && i < a.length - 1);
    if (cells[3] !== undefined && !exits.has(Number(m[1]))) exits.set(Number(m[1]), plain(cells[3]));
  }
  return exits;
}

/** The changes that bring the workspace at `root` up to date; written only with `apply`. */
export function migrate(root: string, o: { apply: boolean }): { changes: Change[]; reads: string[]; flags: string[]; blocked: boolean } {
  const ws = workspace(resolve(root)), changes: Change[] = [];
  const rel = (f: string) => relative(resolve(root), f) || ".";
  const note = (file: string, what: string) => changes.push({ file: rel(file), what });
  const cfg = ws.config;
  let configChanged = false;

  // The workflow document's exit conditions, to copy into the stages of the processes that read them from it.
  const wfName = typeof cfg.workflow === "string" ? cfg.workflow : undefined;
  const wf = wfName ? resolve(ws.base, wfName) : undefined;
  const exits = wf && existsSync(wf) ? workflowExits(wf) : new Map<number, string>();
  if (wfName !== undefined) {
    delete cfg.workflow;
    configChanged = true;
    note(ws.configFile, `"workflow" removed${exits.size ? " (its exit conditions go into the stages)" : ` (${rel(wf!)} has no exit conditions to copy)`}`);
  }
  if (typeof cfg.packages === "string") {
    const paths = (cfg.paths ?? {}) as Json;
    if (paths.packages === undefined) paths.packages = cfg.packages;
    cfg.paths = paths;
    delete cfg.packages;
    configChanged = true;
    note(ws.configFile, `"packages" is now "paths.packages": ${String(paths.packages)}`);
  }
  /** Copy the workflow document's exit conditions into the stages that have none; returns how many. */
  const fillExits = (def: Json): number => {
    let n = 0;
    (def.stages as Json[]).forEach((s, i) => { if (s.exit === undefined && exits.has(i + 1)) { s.exit = exits.get(i + 1); n++; } });
    return n;
  };
  /** Bring one process definition up to date; returns what changed (nothing: []). */
  const fixDefinition = (def: Json, langField: boolean): string[] => {
    const what: string[] = [];
    if (def.exitFrom !== undefined) {
      const n = fillExits(def);
      delete def.exitFrom;
      what.push(`"exitFrom" removed, ${n} exit conditions copied into its stages`);
    }
    if (def.publish !== undefined && JSON.stringify(def.publish).includes("{packages}")) {
      def.publish = JSON.parse(JSON.stringify(def.publish).replaceAll("{packages}", "{paths.packages}"));
      what.push("{packages} is now {paths.packages}");
    }
    if (langField && !Object.hasOwn((def.fields ?? {}) as Json, "lang")) {
      const dflt = langDefault(def.name as string);
      def.fields = { ...((def.fields ?? {}) as Json), lang: def.name === "video" ? LANG_FIELD : anyLangField(dflt) };
      what.push(def.name === "video" ? `declares the field "lang"` : `declares the field "lang", "${dflt}" by default`);
    }
    return what;
  };

  // The processes folder the moved processes are installed in: the workspace's, else one made beside its config.
  const processes = ws.processes ?? join(ws.base, "processes");

  // The workspace's own process files: a draft and a canary's candidate too, since each is parsed as a process.
  const own = existsSync(processes) ? readdirSync(processes).filter((f) => f.endsWith(".json")).sort() : [];
  const files = own.map((f) => ({ file: join(processes, f), def: readJson(join(processes, f)), what: [] as string[] }));
  const ownNames = new Set(files.map((f) => f.def.name as string));

  const lanes = laneFiles(ws.projects).map((file) => ({ file, lane: readJson(file), changed: false }));
  // The language a process's new lanes get: the one its own documents tell `govern new` to give (`--lang X`, or the
  // `--data '{"lang":"X"}'` a manual updated by hand says), else the
  // one most of its lanes have, else "en", as an older govern gave a lane named with no language.
  const told = new Map<string, Set<string>>(), had = new Map<string, Map<string, number>>();
  for (const f of files) {
    const name = f.def.name as string, docs = [join(processes, name), ...(typeof f.def.manual === "string" ? [resolve(processes, f.def.manual)] : [])];
    for (const d of docs) for (const m of (existsSync(d) && statSync(d).isDirectory() ? filesUnder(d) : existsSync(d) ? [d] : []).filter((x) => x.endsWith(".md")))
      for (const line of readFileSync(m, "utf8").split("\n")) if (/govern new\b/.test(line))
        for (const v of [...[...line.matchAll(LANG_FLAG)].map((x) => x[2]!), ...[...line.matchAll(DATA_LANG)].map((x) => x[1]!)]) {
          if (!told.has(name)) told.set(name, new Set());
          told.get(name)!.add(v);
        }
  }
  for (const { lane } of lanes) {
    const v = typeof lane.lang === "string" ? lane.lang : undefined, name = typeof lane.process === "string" ? lane.process : lane.kind === "ops" ? "ops" : "video";
    if (v === undefined) continue;
    if (!had.has(name)) had.set(name, new Map());
    had.get(name)!.set(v, (had.get(name)!.get(v) ?? 0) + 1);
  }
  const langDefault = (name: string): string => {
    const said = [...(told.get(name) ?? [])];
    if (said.length === 1) return said[0]!;
    const counts = [...(had.get(name) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1] || (a[0] === "en" ? -1 : b[0] === "en" ? 1 : a[0].localeCompare(b[0])));
    return counts[0]?.[0] ?? "en";
  };

  const used = new Set<string>(), withLang = new Set<string>(), blocked: string[] = [];
  for (const l of lanes) {
    const lane = l.lane;
    if (typeof lane.process !== "string") {
      lane.process = lane.kind === "ops" ? "ops" : "video";
      l.changed = true;
      note(l.file, `"process": "${lane.process}" (kind ${String(lane.kind)})`);
    }
    const name = lane.process as string;
    if (Object.hasOwn(lane, "lang")) {
      // kept wherever the process can declare the field: an example, the workspace's own file, or the lane's frozen copy
      const keeps = MOVED.includes(name) || ownNames.has(name) || lane.processSnapshot !== undefined;
      if (keeps) {
        const data = (lane.data ?? {}) as Json;
        if (data.lang === undefined) data.lang = lane.lang;
        lane.data = data;
        withLang.add(name);
        note(l.file, `"lang": ${JSON.stringify(lane.lang)} is now data.lang`);
      } else if (lane.lang === "en") note(l.file, `"lang": "en" dropped (the language every lane had; process ${name} is built in and declares none)`);
      else {
        blocked.push(`${rel(l.file)}: "lang": ${JSON.stringify(lane.lang)}: process ${name} is built in and declares no language, so the value has nowhere to go; give the workspace its own ${name}.json (a copy of the built-in one) in ${rel(processes)} and run again`);
        continue;
      }
      delete lane.lang;
      l.changed = true;
    }
    const snap = lane.processSnapshot as Json | undefined;
    if (snap) {
      const def = JSON.parse(snap.definition as string) as Json;
      const what = fixDefinition(def, Object.hasOwn((lane.data ?? {}) as Json, "lang"));
      if (what.length) {
        snap.definition = JSON.stringify(def);
        snap.hash = sha256(snap.definition as string);
        l.changed = true;
        note(l.file, `processSnapshot: ${what.join("; ")}`);
      }
      if (MOVED.includes(name) && typeof snap.dir === "string" && !existsSync(join(snap.dir, `${name}.json`))) {
        // a frozen definition reads its manual and prompts from its folder: the built-in one is gone
        snap.dir = processes;
        l.changed = true;
        note(l.file, `processSnapshot.dir: ${rel(processes)} (the ${name} process's manual and prompts)`);
      }
    }
    if (MOVED.includes(name)) used.add(name);
  }

  // A prompt's {{lang}} is {{data.lang}} now; a program that reads "lang" from a lane's govern.json needs a person.
  // A manual's `govern new … --lang X` is `--data '{"lang":"X"}'` now (a line that already passes --data is left to a
  // person, as is any other mention of --lang: a program that runs govern, or a document outside the processes folder).
  const prompts: { file: string; text: string }[] = [], reads: string[] = [], flags: string[] = [];
  const newLine = (line: string): string | undefined =>
    /govern new\b/.test(line) && !/--data\b/.test(line) ? line.replace(LANG_FLAG, (_a, _q, v: string) => `--data '{"lang":"${v}"}'`) : undefined;
  for (const f of filesUnder(processes)) {
    if (f.endsWith(".md")) {
      const text = readFileSync(f, "utf8");
      let out = text, what: string[] = [];
      if (PROMPT_LANG.test(out)) { out = out.replace(PROMPT_LANG, "{{data.lang}}"); what.push("{{lang}} is now {{data.lang}}"); }
      PROMPT_LANG.lastIndex = 0;
      let flagged = 0;
      out = out.split("\n").map((line, i) => {
        if (!HAS_LANG_FLAG.test(line)) return line;
        const fixed = newLine(line);
        if (fixed !== undefined && !HAS_LANG_FLAG.test(fixed)) { flagged++; return fixed; }
        flags.push(`${rel(f)}:${i + 1}`);
        return line;
      }).join("\n");
      if (flagged) what.push(`govern new's --lang is now --data '{"lang":…}' (${flagged} ${flagged === 1 ? "line" : "lines"})`);
      if (out !== text) { prompts.push({ file: f, text: out }); note(f, what.join("; ")); }
    } else if (CODE.test(f)) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (withLang.size && READS_LANG.test(line)) reads.push(`${rel(f)}:${i + 1}`);
        if (HAS_LANG_FLAG.test(line)) flags.push(`${rel(f)}:${i + 1}`);
      });
    }
  }
  // The workspace's own documents beside it (README.md, CLAUDE.md, AGENTS.md…): only named, never rewritten.
  const top = resolve(root);
  for (const f of readdirSync(top).filter((n) => n.endsWith(".md")).sort().map((n) => join(top, n)))
    readFileSync(f, "utf8").split("\n").forEach((line, i) => { if (HAS_LANG_FLAG.test(line)) flags.push(`${rel(f)}:${i + 1}`); });

  // A process whose prompts used {{lang}} declares the field too, so a lane it starts later still has a language.
  for (const f of files) {
    const dir = typeof f.def.prompts === "string" ? resolve(processes, f.def.prompts) : undefined;
    if (dir && prompts.some((pr) => pr.file.startsWith(dir + "/"))) withLang.add(f.def.name as string);
  }
  // A process a person adopted (govern process adopt) was adopted as its text then: rewriting it is worth saying.
  const adoptions = join(ws.state, "process-adoptions.jsonl"), adopted = new Set<string>();
  if (existsSync(adoptions)) for (const line of readFileSync(adoptions, "utf8").split("\n")) {
    try { const a = JSON.parse(line) as Json; if (typeof a.process === "string") adopted.add(a.process); } catch { /* a torn line names nothing */ }
  }
  for (const f of files) {
    f.what = fixDefinition(f.def, withLang.has(f.def.name as string));
    if (f.what.length && adopted.has(f.def.name as string))
      f.what.push(`it was adopted (${rel(adoptions)}), and the rewritten file's sha256 is not the one adopted; its owner may adopt it again`);
    if (f.what.length) note(f.file, f.what.join("; "));
  }

  const install = [...used].filter((n) => !existsSync(join(processes, `${n}.json`))).sort();
  if (install.length && !ws.processes) {
    cfg.processes = "processes";
    configChanged = true;
    note(ws.configFile, `"processes": "processes" (a folder for the processes the workspace installs)`);
  }
  // An installed video stands for the built-in one, which read its exit conditions from the workflow document.
  const withExits = (n: string) => n === "video" && exits.size > 0;
  // An installed example its lanes gave a language declares the field (video's already does).
  const addLang = (n: string) => withLang.has(n) && !Object.hasOwn((readJson(join(EXAMPLES, `${n}.json`)).fields ?? {}) as Json, "lang");
  for (const n of install) note(join(processes, `${n}.json`), `install the ${n} process from ${EXAMPLES}${withExits(n) ? `, with ${rel(wf!)}'s exit conditions in its stages` : ""}${addLang(n) ? `, declaring the field "lang"` : ""}`);

  if (blocked.length) {
    if (o.apply) throw new Error(`nothing written: ${blocked.join("; ")}`);
    for (const b of blocked) changes.push({ file: b.slice(0, b.indexOf(": ")), what: `cannot migrate: ${b.slice(b.indexOf(": ") + 2)}` });
  }
  if (o.apply) {
    for (const pr of prompts) writeFileSync(pr.file, pr.text);
    if (configChanged) { mkdirSync(dirname(ws.configFile), { recursive: true }); writeJson(ws.configFile, cfg); }
    for (const f of files) if (f.what.length) writeJson(f.file, f.def);
    for (const n of install) {
      mkdirSync(processes, { recursive: true });
      cpSync(join(EXAMPLES, `${n}.json`), join(processes, `${n}.json`));
      cpSync(join(EXAMPLES, n), join(processes, n), { recursive: true });
      if (withExits(n) || addLang(n)) {
        const def = readJson(join(processes, `${n}.json`));
        if (withExits(n)) fillExits(def);
        if (addLang(n)) fixDefinition(def, true);
        writeJson(join(processes, `${n}.json`), def);
      }
    }
    for (const l of lanes) if (l.changed) writeJson(l.file, l.lane);
  }
  return { changes, reads, flags, blocked: blocked.length > 0 };
}

if (import.meta.main) {
  const args = process.argv.slice(2), apply = args.includes("--apply");
  const rest = args.filter((a) => a !== "--apply");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-"))) {
    process.stderr.write("usage: node migrate-workspace.ts [WORKSPACE] [--apply]\n");
    process.exit(2);
  }
  try {
    const { changes, reads, flags, blocked } = migrate(rest[0] ?? process.cwd(), { apply });
    for (const c of changes) process.stdout.write(`${c.file}: ${c.what}\n`);
    for (const r of reads) process.stdout.write(`check by hand: ${r} names "lang": a lane's language is "data": {"lang": …} in its govern.json now, no longer "lang" at the top\n`);
    for (const f of flags) process.stdout.write(`check by hand: ${f} names --lang: govern new takes --data '{"lang":"…"}' now\n`);
    process.stdout.write(changes.length === 0 ? "the workspace is up to date\n"
      : blocked ? `${changes.length} changes; the ones marked "cannot migrate" must be resolved before --apply\n`
      : apply ? `${changes.length} changes written\n` : `${changes.length} changes; run again with --apply to write them\n`);
    if (blocked) process.exitCode = 1;
  } catch (e) {
    process.stderr.write(`migrate-workspace: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
