// govern's PreToolUse gate for a sealed Antigravity (agy) run. agy runs it before every tool call, with the call on stdin
// ({"toolCall": {"name", "args"}, …}), and reads one decision from stdout. The run's private HOME names it in
// ~/.gemini/config/hooks.json (lib/queue.ts runAntigravity), with the path of a config file govern wrote for this run:
//   {"read": [tool…], "write": [tool…], "root": "<the task's folder, real path>", "protect": [".agents", …], "log": "<file>"}
// A read tool is allowed on any path; a write tool only when its Path is inside root and under none of the protected folders;
// every other tool is denied. Anything unexpected (no config, input that does not parse, no tool name, a write without a
// Path or with one that is not a plain absolute path) is a deny: agy treats a hook that fails to run as allow (fail-open),
// so this file imports nothing of govern's and catches every error. Probed with agy 1.5.28 (docs/ENGINES.md): the hook sees every tool, search_web and invoke_subagent
// included, and a deny here stops the call; agy's own deny rules still apply to a call the gate allows.
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

interface Gate { read: string[]; write: string[]; root: string; protect: string[]; log?: string }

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

/** The gate's decision on one call: undefined to allow, else why it is denied. */
export function decide(g: Gate, call: unknown): string | undefined {
  const tc = (call as { toolCall?: { name?: unknown; args?: unknown } } | null)?.toolCall;
  const name = tc?.name;
  if (typeof name !== "string" || !name) return "the call names no tool";
  if (g.read.includes(name)) return undefined;
  if (!g.write.includes(name)) return `${name} is not granted to this profile`;
  const path = (tc?.args as { Path?: unknown } | undefined)?.Path;
  if (typeof path !== "string" || !path) return `${name} names no Path`;
  // Only a plain absolute path is judged: agy also takes file:// URIs, which would resolve as a name inside root, and a
  // relative path is resolved by agy against a folder the gate does not know. Both are denied, never guessed at.
  if (!isAbsolute(path) || path.includes("://") || path.includes("\0")) return `${name} needs a plain absolute Path, not ${JSON.stringify(path)}`;
  const target = realOf(path);
  const rel = relative(g.root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `${name} may write only inside the task's folder (${g.root}), not ${target}`;
  const hit = rel.split(sep).find((s) => g.protect.includes(s));
  if (hit) return `${name} may not write in ${hit}/ (it holds agy's customizations and state)`;
  return undefined;
}

function main(): void {
  let why: string | undefined;
  try {
    const g = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Gate;
    if (!Array.isArray(g.read) || !Array.isArray(g.write) || typeof g.root !== "string" || !Array.isArray(g.protect)) throw new Error("bad gate config");
    const call = JSON.parse(readFileSync(0, "utf8"));
    why = decide(g, call);
    // Every decision is logged for the run's after-check (lib/queue.ts antigravityUngated): a tool the stream shows done with no
    // allow here ran without the gate. An allow that cannot be logged is a deny, so the check never misses one.
    if (g.log) appendFileSync(g.log, JSON.stringify({ name: (call as { toolCall?: { name?: unknown } })?.toolCall?.name ?? null, decision: why === undefined ? "allow" : "deny" }) + "\n");
  } catch (e) { why = `govern's gate could not decide (${e instanceof Error ? e.message : String(e)})`; }
  process.stdout.write(JSON.stringify(why === undefined ? { decision: "allow" } : { decision: "deny", reason: `govern: ${why}` }) + "\n");
}

if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) main();
