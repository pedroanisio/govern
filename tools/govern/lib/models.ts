// govern models: which models each engine offers this account, and which of them govern runs. Each engine lists its models its
// own way (docs/ENGINES.md, Models), so each has a ModelCatalog: how to ask its CLI, and which model govern passes it. The table
// is a Record over every engine, so a new engine does not compile until it says how. Listing runs no model and spends nothing.
// A CLI's output is parsed by the shape of its lines; it is never echoed (grok's names the login), and a listing that parses to
// nothing is an error, never "no models".
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINES, registry, type Engine } from "./caps.ts";
import { binOf, command } from "./doctor.ts";
import { opencodeEnv, queueModel } from "./queue.ts";
import { checkModel } from "./capcheck.ts";
import { clip } from "./util.ts";

/** One model as its engine lists it. `hidden`: offered, but not in the engine's own picker (Codex's `visibility: hide`). */
export interface Model { id: string; name?: string; hidden?: boolean }
/** What asking an engine gave: its list (and the engine's own default, when it says), the names it documents when it has no
 *  listing command, a note when it has neither, or why it could not be asked. */
export type Listing =
  | { kind: "list"; models: Model[]; engineDefault?: string }
  | { kind: "names"; models: Model[]; note: string }
  | { kind: "unlisted"; note: string }
  | { kind: "missing"; error: string }
  | { kind: "error"; error: string };

/** How govern learns one engine's models, and which it runs. */
export interface ModelCatalog {
  /** How the models are listed, for the reader: a command, or why there is none. */
  readonly source: string;
  /** Ask `bin`. Runs no model. */
  list(bin: string): Listing;
  /** The model a queued task runs on with this profile model (undefined: none named); undefined is the engine's own default. */
  taskModel(profileModel?: string): string | undefined;
  /** The model a self-test (caps --check) runs on with this profile model; undefined is the engine's own default. */
  checkModel(profileModel?: string): string | undefined;
}

const LIST_MS = 30_000;
/** Run a listing command: its stdout, or why it gave none (never its output). */
function ask(bin: string, args: string[], env?: NodeJS.ProcessEnv): { out: string } | { missing: string } | { error: string } {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: LIST_MS, maxBuffer: 8 << 20, ...(env ? { env } : {}) });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return { missing: `${bin}: not found (govern doctor --only engines says where it is)` };
  if (code === "ETIMEDOUT" || r.signal === "SIGTERM") return { error: `${bin} ${args.join(" ")}: no answer in ${LIST_MS / 1000} s` };
  if (r.error) return { error: `${bin} ${args.join(" ")}: could not run (${code ?? r.error.name})` };
  if (r.status !== 0) return { error: `${bin} ${args.join(" ")}: exited ${r.status}` };
  return { out: r.stdout ?? "" };
}
/** Parse `out` line by line with `line` (a model, or nothing for a line that is not one); none parsed is an error. */
function parsed(what: string, r: ReturnType<typeof ask>, line: (l: string) => Model | undefined, extra: (out: string) => { engineDefault?: string } = () => ({})): Listing {
  if ("missing" in r) return { kind: "missing", error: r.missing };
  if ("error" in r) return r.error ? { kind: "error", error: r.error } : { kind: "error", error: what };
  const models: Model[] = [], seen = new Set<string>();
  for (const l of r.out.split("\n")) { const m = line(l); if (m && !seen.has(m.id)) { seen.add(m.id); models.push(m); } }
  return models.length ? { kind: "list", models, ...extra(r.out) } : { kind: "error", error: `${what}: no model in its output (its format may have changed; docs/ENGINES.md, Models)` };
}
const ID = /^[A-Za-z0-9][\w.:#\/-]*$/;

export const CATALOGS: Record<Engine, ModelCatalog> = {
  claude: {
    // Claude Code has no listing command (2.1.337): its docs name aliases, and any full model id works.
    source: "Claude Code's documented aliases",
    list: () => ({ kind: "names", note: "it has no command that lists models; a full model id works too",
      models: ["default", "best", "fable", "opus", "sonnet", "haiku", "opusplan"].map((id) => ({ id })) }),
    taskModel: (p) => queueModel("claude", p),
    checkModel: (p) => checkModel("claude", p),
  },
  codex: {
    // codex debug models (0.174.0): {"models": [{"slug", "display_name", "visibility": "list"|"hide", …}]}; a debug command.
    source: "codex debug models",
    list: (bin) => {
      const r = ask(bin, ["debug", "models"]);
      if (!("out" in r)) return parsed("codex debug models", r, () => undefined);
      let j: unknown;
      try { j = JSON.parse(r.out); } catch { return { kind: "error", error: "codex debug models: not JSON (its format may have changed)" }; }
      const list = (j as { models?: unknown })?.models;
      const models = Array.isArray(list) ? list.flatMap((m): Model[] => {
        const o = m as { slug?: unknown; display_name?: unknown; visibility?: unknown };
        return typeof o?.slug === "string" && ID.test(o.slug) ? [{ id: o.slug, ...(typeof o.display_name === "string" ? { name: clip(o.display_name, 60) } : {}), ...(o.visibility === "hide" ? { hidden: true } : {}) }] : [];
      }) : [];
      return models.length ? { kind: "list", models } : { kind: "error", error: "codex debug models: no model in its output (its format may have changed)" };
    },
    taskModel: (p) => queueModel("codex", p),
    checkModel: (p) => checkModel("codex", p),
  },
  grok: {
    // grok models (2.0.15): the login line, "Default model: <id>", then "  * <id> (default)" or "  - <id>". "default" is an alias, not a model.
    source: "grok models",
    list: (bin) => parsed("grok models", ask(bin, ["models"]), (l) => {
      const m = /^\s+[*-]\s+(\S+)(?:\s+\(default\))?\s*$/.exec(l);
      return m && m[1] !== "default" && ID.test(m[1]!) ? { id: m[1]! } : undefined;
    }, (out) => { const d = /^Default model:\s*(\S+)\s*$/m.exec(out)?.[1]; return d && ID.test(d) ? { engineDefault: d } : {}; }),
    taskModel: (p) => queueModel("grok", p),
    checkModel: (p) => checkModel("grok", p),
  },
  antigravity: {
    // agy models (1.5.28): "Fetching available models...", then "<id>\t<name>" per model.
    source: "agy models",
    list: (bin) => parsed("agy models", ask(bin, ["models"]), (l) => {
      const m = /^(\S+)\t(.+)$/.exec(l);
      return m && ID.test(m[1]!) ? { id: m[1]!, name: clip(m[2]!.trim(), 60) } : undefined;
    }),
    taskModel: (p) => queueModel("antigravity", p),
    checkModel: (p) => checkModel("antigravity", p),
  },
  opencode: {
    // opencode models (2.5.1): one "provider/model" per line. Asked as a sealed run is (--standalone, govern's private config folder),
    // so the list is what a queued run can use.
    source: "opencode models --standalone",
    list: (bin) => {
      const cfg = mkdtempSync(join(tmpdir(), "govern-models-opencode-"));
      try {
        return parsed("opencode models", ask(bin, ["models", "--standalone"], opencodeEnv(cfg)), (l) => {
          const id = l.trim();
          return /^[\w.-]+\/[\w.:#-]+$/.test(id) ? { id } : undefined;
        });
      } finally { rmSync(cfg, { recursive: true, force: true }); }
    },
    taskModel: (p) => queueModel("opencode", p),
    checkModel: (p) => checkModel("opencode", p),
  },
  muse: {
    // Muse Code (muse 1.4.28) has no command that lists models: `model-profile` shows what a model resolves to, not which exist.
    // Nothing is run (its launcher would update itself unless MUSE_NO_AUTO_UPDATE=1).
    source: "no listing command",
    list: () => ({ kind: "unlisted", note: "Muse Code has no command that lists models (muse 1.4.28); name one as muse knows it" }),
    taskModel: (p) => queueModel("muse", p),
    checkModel: (p) => checkModel("muse", p),
  },
};

/** One engine's report: its listing, govern's task and self-test models, and the profiles that name a model of their own. */
export interface EngineModels {
  engine: Engine; bin: string; source: string; listing: Listing;
  /** null: the engine's own default. */
  govern: { task: string | null; check: string | null };
  profiles: { profile: string; model: string }[];
  /** Models govern would pass that a live list does not offer (exact id); never judged against a documented list. */
  notOffered: string[];
}

/** Ask every engine (or those named). */
export function models(only: readonly Engine[] = ENGINES): EngineModels[] {
  let profiles: { name: string; engine: Engine; model?: string }[] = [];
  try { profiles = [...registry().profiles.values()]; } catch { /* no registry: no profile models to show */ }
  return only.map((engine) => {
    const c = CATALOGS[engine], bin = binOf(engine), listing = c.list(bin);
    const task = c.taskModel() ?? null, check = c.checkModel() ?? null;
    const own = profiles.filter((p) => p.engine === engine && p.model).map((p) => ({ profile: p.name, model: p.model! }));
    const offered = listing.kind === "list" ? new Set(listing.models.map((m) => m.id)) : undefined;
    const used = [...new Set([task, check, ...own.map((p) => p.model)].filter((m): m is string => !!m))];
    return { engine, bin, source: c.source, listing, govern: { task, check }, profiles: own, notOffered: offered ? used.filter((m) => !offered.has(m)) : [] };
  });
}

/** The report as text: per engine, its source, govern's models, then the models, marked. */
export function modelsText(rs: readonly EngineModels[]): string {
  const out: string[] = [];
  for (const r of rs) {
    const l = r.listing, mine = (id: string) => [id === r.govern.task ? "tasks" : "", id === r.govern.check ? "self-tests" : "",
      ...r.profiles.filter((p) => p.model === id).map((p) => `profile ${p.profile}`), l.kind === "list" && id === l.engineDefault ? `${command(r.engine)}'s default` : ""].filter(Boolean);
    const head = l.kind === "list" ? `${l.models.length} model${l.models.length === 1 ? "" : "s"}${l.models.some((m) => m.hidden) ? ` (${l.models.filter((m) => m.hidden).length} hidden)` : ""}`
      : l.kind === "names" || l.kind === "unlisted" ? l.note : l.error;
    out.push(`${r.engine}  ${r.source} · ${head}`);
    const own = (m: string | null) => m ?? `${command(r.engine)}'s own default${l.kind === "list" && l.engineDefault ? ` (${l.engineDefault})` : ""}`;
    out.push(`  govern runs: tasks ${own(r.govern.task)} · self-tests ${own(r.govern.check)}${r.profiles.length ? ` · ${r.profiles.map((p) => `profile ${p.profile} ${p.model}`).join(", ")}` : ""}`);
    if (r.notOffered.length) out.push(`  ⚠ not offered to this account: ${r.notOffered.join(", ")} (a run on it fails)`);
    if (l.kind === "list" || l.kind === "names") {
      const w = Math.max(...l.models.map((m) => m.id.length));
      for (const m of l.models) {
        const tags = [...(m.hidden ? ["hidden"] : []), ...mine(m.id)];
        out.push(`  ${m.id.padEnd(w)}${m.name ? `  ${m.name}` : ""}${tags.length ? `  ← ${tags.join(", ")}` : ""}`.trimEnd());
      }
    }
    out.push("");
  }
  return out.join("\n").trimEnd();
}
