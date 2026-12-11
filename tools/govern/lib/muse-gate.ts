// govern's PreToolUse gate for a sealed Muse Code run. muse runs it before every tool call, with the call on stdin
// ({"tool_name", "tool_input": {"path", …}, "tool_use_id", "cwd", …}, the Claude Code hook format), and reads one decision from
// stdout. The run's private HOME names it in ~/.config/muse/settings.json (lib/queue.ts runMuse), with the path of a config file
// govern wrote for this run:
//   {"read": [tool…], "write": [tool…], "root": "<the task's folder, real path>", "protect": [".muse", …], "log": "<file>"}
// A read tool is allowed on any path; a write tool only when its path is inside root and under none of the protected folders;
// every other tool is blocked. Anything unexpected (no config, input that does not parse, no tool name, a write without a path,
// a call from another folder) is a block: muse treats a hook command that fails to run as allow (fail-open, probed), so this
// file imports nothing of govern's and catches every error. Probed with muse 1.4.28 (docs/ENGINES.md): a relative path is
// resolved against the call's cwd, an absolute one or one with ../ reaches outside it, and muse's own flags confine no write.
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

interface Gate { read: string[]; write: string[]; root: string; protect: string[]; log?: string }
interface Call { tool_name?: unknown; tool_input?: { path?: unknown }; tool_use_id?: unknown; cwd?: unknown }

/** The real path of `p`: the real path of its nearest existing ancestor, with the rest appended (a file not yet written). */
export function realOf(p: string): string {
  let head = p, tail: string[] = [];
  for (;;) {
    try { return join(realpathSync(head), ...tail); } catch {
      const up = dirname(head);
      if (up === head) return p;
      tail = [basename(head), ...tail];
      head = up;
    }
  }
}

/** The gate's decision on one call: undefined to allow, else why it is blocked. */
export function decide(g: Gate, call: unknown): string | undefined {
  const c = (call && typeof call === "object" ? call : {}) as Call;
  const name = c.tool_name;
  if (typeof name !== "string" || !name) return "the call names no tool";
  if (g.read.includes(name)) return undefined;
  if (!g.write.includes(name)) return `${name} is not granted to this profile`;
  const path = c.tool_input?.path;
  if (typeof path !== "string" || !path) return `${name} names no path`;
  if (path.includes("://") || path.includes("\0")) return `${name} needs a plain path, not ${JSON.stringify(path)}`;
  // muse resolves a relative path against the session's folder; the gate does too, but only when that folder is the task's.
  if (typeof c.cwd !== "string" || realOf(c.cwd) !== g.root) return `${name} was called from ${JSON.stringify(c.cwd)}, not the task's folder`;
  const target = realOf(resolve(g.root, path));
  const rel = relative(g.root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `${name} may write only inside the task's folder (${g.root}), not ${target}`;
  const hit = rel.split(sep).find((s) => g.protect.includes(s));
  if (hit) return `${name} may not write in ${hit}/ (it holds the engine's customizations and state)`;
  return undefined;
}

function main(): void {
  let why: string | undefined;
  try {
    const g = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Gate;
    if (!Array.isArray(g.read) || !Array.isArray(g.write) || typeof g.root !== "string" || !Array.isArray(g.protect)) throw new Error("bad gate config");
    const call = JSON.parse(readFileSync(0, "utf8")) as Call;
    why = decide(g, call);
    // Every decision is logged, with the call's id, for the run's after-check (lib/queue.ts museUngated): a tool result in the
    // stream whose call has no allow here ran without the gate. An allow that cannot be logged is a block, so the check never misses one.
    if (g.log) appendFileSync(g.log, JSON.stringify({ id: typeof call?.tool_use_id === "string" ? call.tool_use_id : null, name: call?.tool_name ?? null, decision: why === undefined ? "allow" : "deny" }) + "\n");
  } catch (e) { why = `govern's gate could not decide (${e instanceof Error ? e.message : String(e)})`; }
  process.stdout.write(JSON.stringify(why === undefined ? { decision: "approve" } : { decision: "block", reason: `govern: ${why}` }) + "\n");
}

if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) main();
