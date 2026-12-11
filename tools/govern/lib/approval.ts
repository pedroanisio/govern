import { obj, str, literal, reject } from "./shape.ts";
// Who is approving, and are the quoted words really the person's? Inside a Claude Code session the quote must appear in a
// message the person typed in that session's transcript; from a plain terminal the OS user approves for themselves; a Codex
// shell cannot be verified and is refused. This raises the bar from "any string" to "words in the person's own turn".
// It is NOT tamper-proof: an agent that can write the transcript file (or the registry) can forge a message.
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { fail, procSource, psProcesses } from "./util.ts";
import { callingSession, chainOf, pidChain } from "./sessions.ts";

/** Where an approval's words came from, as govern.json and the ledger record it. */
export type Source =
  | { kind: "terminal"; user: string }
  | { kind: "session"; sessionId: string; message: string; messageAt: string }
  /** Words the person typed on a paired device (govern remote): the request body the device's key signed, and that signature. */
  | { kind: "device"; device: string; signedBody: string; signature: string }
  /** A button the person clicked in Slack (ext/slack): Slack's team and user ids, and the request Slack signed with the app's
   *  signing secret (its timestamp, body and v0 signature), so the record can be verified again with that secret. */
  | { kind: "slack"; team: string; user: string; timestamp: string; signedBody: string; signature: string }
  /** A button the person clicked, delivered over a Socket Mode connection govern opened with the app-level token (Slack, or
   *  a Tayet sidecar): nothing signs it, so the record keeps the envelope's id and the payload as received. */
  | { kind: "slack-socket"; team: string; user: string; envelope: string; payload: string };

/** A click's source, either transport. */
export type SlackSource = Extract<Source, { kind: "slack" | "slack-socket" }>;

/** Variables a Codex shell sets. Read from the codex binary's strings (CODEX_THREAD_ID, CODEX_SESSION_ID,
 *  CODEX_SANDBOX_NETWORK_DISABLED), not observed in a live Codex shell: unverified, so a Claude check does not rely on them alone. */
export const CODEX_MARKERS = ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_SANDBOX"];

/** Variables a Grok Build shell sets: GROK_AGENT and GROK_SESSION_ID, observed in a live grok 1.0.52 shell (`env` run through its shell tool,
 *  2026-10-14, probe repeated 2026-10-14 with a private GROK_HOME: grok itself sets GROK_AGENT, so it stays a marker). */
export const GROK_MARKERS = ["GROK_AGENT", "GROK_SESSION_ID"];

/** Variables an Antigravity (agy) shell sets, observed in a live agy 1.5.28 shell (`env` run through its run_command tool,
 *  2026-12-11). A shell that removed them is still known by its parents: an agy process among them, by name, executable or
 *  command line (a live chain held agy itself, named "agy"; an earlier probe saw a PID namespace whose PID 1 was agy named "exe"). */
export const ANTIGRAVITY_MARKERS = ["ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_TRAJECTORY_ID"];

/** Variables an OpenCode shell sets, observed in a live opencode 2.5.1 shell (`env` run through its shell tool, 2026-12-11): OPENCODE=1,
 *  OPENCODE_SESSION_ID and OPENCODE_TERMINAL=1 (it also sets AGENT=1, too generic a name to count on). A shell that removed them is
 *  still known by an opencode process among its parents. */
export const OPENCODE_MARKERS = ["OPENCODE", "OPENCODE_SESSION_ID", "OPENCODE_TERMINAL"];

/** Variables a Muse Code shell sets, observed in a live muse 1.4.28 shell (`env` run through its shell tool, 2026-12-11):
 *  MUSE_SESSION_ID, MUSE_THREAD_ID and MUSE_TOOL_USE_ID. Muse passes its own parent's variables through (a muse started from a
 *  Claude session shows CLAUDE_CODE_SESSION_ID too), so these are looked for before Claude's. A shell that removed them is still
 *  known by a muse process among its parents. */
export const MUSE_MARKERS = ["MUSE_SESSION_ID", "MUSE_THREAD_ID", "MUSE_TOOL_USE_ID"];

/** Variables Claude Code sets in its shells (seen in a live session, 2026-10-14). Any one of them means "inside a session". */
export const CLAUDE_MARKERS = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT"];

const CLAUDE_DIR = () => process.env.GOVERN_CLAUDE_PROJECTS ?? join(homedir(), ".claude", "projects");

/** Tags the harness adds around or inside a person's turn: their content is not the person's words. */
const HARNESS_TAGS = ["pasted_content", "system-reminder", "ide_selection", "ide_opened_file", "ide_diagnostics", "local-command-stdout",
  "local-command-stderr", "local-command-caveat", "command-name", "command-message", "command-args", "task-notification",
  "user-prompt-submit-hook", "bash-input", "bash-stdout", "bash-stderr"];
const BLOCK = new RegExp(`<(${HARNESS_TAGS.join("|")})\\b[^>]*>[\\s\\S]*?</\\1>`);
const OPEN = new RegExp(`<(${HARNESS_TAGS.join("|")})\\b[^>]*>[\\s\\S]*$`);
const ANY_TAG = new RegExp(`</?(${HARNESS_TAGS.join("|")})\\b[^>]*>`);

/** Case, whitespace and typographic quotes folded, so a quote matches the words however they were typed. */
export const normalize = (s: string): string =>
  s.normalize("NFKC").replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

/** The parts of a message's content that the person typed: text parts only (no tool results), split where a harness
 *  block was removed, so a quote never spans one. A tag never closed removes the rest of its part. Tags that nest or do
 *  not balance drop that whole part: it fails closed rather than guess which words were typed. */
export function typedText(content: unknown): string[] {
  const parts = typeof content === "string" ? [content]
    : Array.isArray(content) ? content.filter((p): p is { type: "text"; text: string } => p?.type === "text" && typeof p.text === "string").map((p) => p.text) : [];
  return parts.flatMap((part) => {
    const kept: string[] = [];
    let rest = part;
    for (let m = BLOCK.exec(rest); m; m = BLOCK.exec(rest)) {
      if (ANY_TAG.test(m[0].slice(m[0].indexOf(">") + 1, m[0].lastIndexOf("<")))) return [];
      kept.push(rest.slice(0, m.index));
      rest = rest.slice(m.index + m[0].length);
    }
    rest = rest.replace(OPEN, "");
    return ANY_TAG.test(rest) ? [] : [...kept, rest];
  }).filter((t) => t.length > 0);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `quote` as whole words in `text` (both already normalised): "ok" is not found in "look". */
const hasWords = (text: string, q: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(q)}(?![\\p{L}\\p{N}])`, "u").test(text);

interface Line { type?: unknown; uuid?: unknown; timestamp?: unknown; isMeta?: unknown; isSidechain?: unknown; origin?: { kind?: unknown }; turnOrigin?: unknown; message?: { content?: unknown } }
/** A line that records a message the person typed: not meta, not a sidechain, and from the human (origin.kind, or turnOrigin on older lines). */
const isHuman = (l: Line): boolean =>
  l.type === "user" && !l.isMeta && !l.isSidechain && (l.origin ? l.origin.kind === "human" : l.turnOrigin === "human");

/** The newest typed message that contains `quote` as whole words, as its uuid and timestamp; undefined when none does. */
export function findTyped(lines: unknown[], quote: string): { uuid: string; timestamp: string } | undefined {
  const q = normalize(quote);
  if (!q) return undefined;
  for (const l of [...lines].reverse() as Line[]) {
    if (l && typeof l === "object" && isHuman(l) && typedText(l.message?.content).some((t) => hasWords(normalize(t), q)))
      return { uuid: typeof l.uuid === "string" ? l.uuid : "", timestamp: typeof l.timestamp === "string" ? l.timestamp : "" };
  }
  return undefined;
}

/** The transcript file of a session: <projects>/<dir>/<sessionId>.jsonl. */
function transcriptOf(sessionId: string): string | undefined {
  const root = CLAUDE_DIR();
  let dirs: string[];
  try { dirs = readdirSync(root); } catch { return undefined; }
  return dirs.map((d) => join(root, d, `${sessionId}.jsonl`)).find((f) => existsSync(f));
}

function readLines(file: string): unknown[] {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) { return fail(`cannot read the transcript ${file} (${(e as Error).message}): the quote cannot be checked, so it is not accepted`, 1); }
  return text.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

/** What can be read of a process up the caller's chain: its name (comm), its environment (NUL-separated, /proc only) and its
 *  command line (ps only). Each is undefined where the system does not show it. */
export interface ProcReader { comm(pid: number): string | undefined; environ(pid: number): string | undefined; command(pid: number): string | undefined;
  /** The executable's path (/proc/PID/exe), where it can be read. */ exe?(pid: number): string | undefined }
/** The caller's process chain and a reader for it. `readable` is false when no parent of the caller could be read (ps missing
 *  or refused, as inside the Codex sandbox on macOS): then nothing tells a person's terminal from an agent's shell. */
export interface Ancestry { chain: number[]; read: ProcReader; readable: boolean }

function procText(pid: number, file: "comm" | "environ"): string | undefined {
  try { return readFileSync(`/proc/${pid}/${file}`, "utf8"); } catch { return undefined; }
}
const procExe = (pid: number): string | undefined => { try { return readlinkSync(`/proc/${pid}/exe`); } catch { return undefined; } };
const procReader: ProcReader = { comm: (pid) => procText(pid, "comm"), environ: (pid) => procText(pid, "environ"), command: () => undefined, exe: procExe };
/** The caller's ancestry from /proc where it exists, else from one ps listing. ps shows no other process's environment, so on
 *  macOS a parent is known by its name and command line only. */
export function ancestry(): Ancestry {
  if (procSource() === "proc") { const chain = pidChain(); return { chain, read: procReader, readable: chain.length > 1 }; }
  const table = psProcesses(), chain = chainOf(process.pid, table);
  return {
    chain, readable: chain.length > 1,
    read: { comm: (pid) => table?.get(pid)?.comm, environ: () => undefined, command: (pid) => table?.get(pid)?.command },
  };
}

/** The script a conversation model runtime hosts its model in (ext/conversation): a parent running it is that runtime, which is
 *  how a runtime is told where no parent's environment can be read. */
const RUNTIME_HOST = /(^|[\s/])conversation-host\.ts(\s|$)/;
const markersOf = (read: ProcReader, pid: number) => (read.environ(pid) ?? "").split("\0").map((kv) => kv.split("=")[0] ?? "");
/** The first parent in `chain` that `is` names, with what gave it away. An agent can `env -u` the variables of its own shell, but
 *  not those of its parents, nor their names. Only variable names are read from an environment, never values. */
function ancestor(a: Ancestry, is: (name: string, markers: string[], command: string) => string | undefined): string | undefined {
  for (const pid of a.chain) {
    const why = is(a.read.comm(pid)?.trim() ?? "", markersOf(a.read, pid), a.read.command(pid) ?? "");
    if (why) return `a parent process (pid ${pid}) ${why}`;
  }
  return undefined;
}
const named = (re: RegExp, markers: readonly string[]) => (name: string, env: string[]) => {
  const m = env.find((k) => markers.includes(k));
  return re.test(name) ? `is ${name}` : m ? `has ${m} in its environment` : undefined;
};
/** An opencode process among the ancestors: one named opencode, one whose executable (or, from ps, whose command) is opencode, or
 *  one whose environ carries an OpenCode marker. */
export const opencodeAncestor = (a: Ancestry = ancestry()) => {
  for (const pid of a.chain) {
    const name = a.read.comm(pid)?.trim() ?? "", exe = a.read.exe?.(pid) ?? "", cmd = (a.read.command(pid) ?? "").trim().split(/\s+/)[0] ?? "";
    const marker = markersOf(a.read, pid).find((k) => OPENCODE_MARKERS.includes(k));
    const why = name === "opencode" ? "is opencode" : basename(exe) === "opencode" ? `runs ${exe}` : basename(cmd) === "opencode" ? `runs ${cmd}` : marker ? `has ${marker} in its environment` : undefined;
    if (why) return `a parent process (pid ${pid}) ${why}`;
  }
  return undefined;
};
/** Muse's own program: the `muse` launcher (a shell script) execs `muse-bin-<version>` beside it (muse 1.4.28: muse-bin-1.4.28-R10562.1,
 *  whose comm the kernel cuts to muse-bin-1.4.2). */
const isMuse = (s: string): boolean => s === "muse" || s.startsWith("muse-bin-");
/** A muse process among the ancestors: one named muse or muse-bin-*, one whose executable (or, from ps, whose command) is, or one
 *  whose environ carries a Muse marker. */
export const museAncestor = (a: Ancestry = ancestry()) => {
  for (const pid of a.chain) {
    const name = a.read.comm(pid)?.trim() ?? "", exe = a.read.exe?.(pid) ?? "", cmd = (a.read.command(pid) ?? "").trim().split(/\s+/)[0] ?? "";
    const marker = markersOf(a.read, pid).find((k) => MUSE_MARKERS.includes(k));
    const why = isMuse(name) ? `is ${name}` : isMuse(basename(exe)) ? `runs ${exe}` : isMuse(basename(cmd)) ? `runs ${cmd}` : marker ? `has ${marker} in its environment` : undefined;
    if (why) return `a parent process (pid ${pid}) ${why}`;
  }
  return undefined;
};
/** An agy process among the ancestors: one named agy, one whose executable (or, from ps, whose command) is agy, or one whose environ
 *  carries an Antigravity marker. */
export const antigravityAncestor = (a: Ancestry = ancestry()) => {
  for (const pid of a.chain) {
    const name = a.read.comm(pid)?.trim() ?? "", exe = a.read.exe?.(pid) ?? "", cmd = (a.read.command(pid) ?? "").trim().split(/\s+/)[0] ?? "";
    const marker = markersOf(a.read, pid).find((k) => ANTIGRAVITY_MARKERS.includes(k));
    const why = name === "agy" ? "is agy" : basename(exe) === "agy" ? `runs ${exe}` : basename(cmd) === "agy" ? `runs ${cmd}` : marker ? `has ${marker} in its environment` : undefined;
    if (why) return `a parent process (pid ${pid}) ${why}`;
  }
  return undefined;
};
/** A grok process among the ancestors: a process named grok, or one whose environ carries a Grok marker. */
export const grokAncestor = (a: Ancestry = ancestry()) => ancestor(a, named(/^grok$/, GROK_MARKERS));
/** A conversation model runtime among the ancestors: GOVERN_CONVERSATION_RUN in a parent's environment, or the runtime's host
 *  script on a parent's command line. */
export const runtimeAncestor = (a: Ancestry = ancestry()) => ancestor(a, (_n, env, command) =>
  env.includes("GOVERN_CONVERSATION_RUN") ? "has GOVERN_CONVERSATION_RUN in its environment" : RUNTIME_HOST.test(command) ? "is a conversation model runtime" : undefined);

/** Where the approval is being given, and whether it can be checked: a Claude session (its id), a terminal, or a refusal.
 *  Codex first: a Codex run started from a Claude session has that session in its parent chain. A terminal is what is left
 *  when no agent is found, so it is only accepted where the caller's parents could be read. */
export function origin(o: { env?: NodeJS.ProcessEnv; dir?: string; chain?: () => number[]; ancestry?: Ancestry } = {}): { kind: "terminal" } | { kind: "session"; sessionId: string } {
  const env = o.env ?? process.env;
  const a = o.ancestry ?? (o.chain ? { chain: o.chain(), read: procReader, readable: true } : ancestry());
  const runtime = env.GOVERN_CONVERSATION_RUN ? "GOVERN_CONVERSATION_RUN is set" : runtimeAncestor(a);
  if (runtime)
    fail(`an approval from a conversation model runtime cannot be verified (${runtime}): the human must approve from their own terminal or a verified Claude session`, 1);
  const grok = GROK_MARKERS.find((k) => env[k]) ? `${GROK_MARKERS.find((k) => env[k])} is set` : grokAncestor(a);
  if (grok) fail(`an approval from a Grok session cannot be verified (${grok}, and govern does not read grok's session store as a record of the person's words): ` +
    "ask the person to approve from their own terminal or a Claude session", 1);
  const agy = ANTIGRAVITY_MARKERS.find((k) => env[k]) ? `${ANTIGRAVITY_MARKERS.find((k) => env[k])} is set` : antigravityAncestor(a);
  if (agy) fail(`an approval from an Antigravity session cannot be verified (${agy}, and govern does not read agy's conversation store as a record of the person's words): ` +
    "ask the person to approve from their own terminal or a Claude session", 1);
  const muse = MUSE_MARKERS.find((k) => env[k]) ? `${MUSE_MARKERS.find((k) => env[k])} is set` : museAncestor(a);
  if (muse) fail(`an approval from a Muse Code session cannot be verified (${muse}, and govern does not read muse's session store as a record of the person's words): ` +
    "ask the person to approve from their own terminal or a Claude session", 1);
  const oc = OPENCODE_MARKERS.find((k) => env[k]) ? `${OPENCODE_MARKERS.find((k) => env[k])} is set` : opencodeAncestor(a);
  if (oc) fail(`an approval from an OpenCode session cannot be verified (${oc}, and govern does not read OpenCode's database as a record of the person's words): ` +
    "ask the person to approve from their own terminal or a Claude session", 1);
  const codex = CODEX_MARKERS.find((k) => env[k]);
  if (codex) fail(`an approval from a Codex session cannot be verified (${codex} is set, and Codex has no transcript format govern can rely on): ` +
    "ask the person to approve from their own terminal or a Claude session", 1);
  const reg = callingSession({ dir: o.dir, chain: () => a.chain });
  if (reg || CLAUDE_MARKERS.some((k) => env[k])) {
    // The variable is this process's own session; a registry entry can be stale (after /clear or a resume).
    const id = env.CLAUDE_CODE_SESSION_ID || reg?.sessionId;
    if (!id) return fail("cannot tell which session this is (inside a Claude Code session, but no session id in the registry or CLAUDE_CODE_SESSION_ID): approve from the person's own terminal", 1);
    if (!/^[0-9A-Za-z][0-9A-Za-z_-]*$/.test(id)) return fail(`"${id}" is not a session id`, 1);
    return { kind: "session", sessionId: id };
  }
  if (!a.readable) fail("cannot read this process's parents (no /proc, and ps is missing or refused, as inside an agent's sandbox), so govern " +
    "cannot tell a person's terminal from an agent's shell: ask the person to approve from their own terminal", 1);
  return { kind: "terminal" };
}

/** The source to record for an approval with these words: checked against the transcript inside a session, the OS user at a terminal. */
export function verifyQuote(quote: string, o: Parameters<typeof origin>[0] = {}): Source {
  const where = origin(o);
  if (where.kind === "terminal") return { kind: "terminal", user: userInfo().username };
  const file = transcriptOf(where.sessionId);
  if (!file) return fail(`no transcript for session ${where.sessionId} under ${CLAUDE_DIR()}: the quote cannot be checked against the person's words, so it is not accepted`, 1);
  const hit = findTyped(readLines(file), quote);
  if (!hit) return fail(`the quote was not found in the person's typed messages of this session (looked in ${file}); only the person's own typed words count, ` +
    "not tool output, files, pasted content or other sessions' messages", 1);
  return { kind: "session", sessionId: where.sessionId, message: hit.uuid, messageAt: hit.timestamp };
}

/** Validate the provenance shared by approvals, frozen lanes and standing delegations. */
export function SOURCE(v: unknown, at: string): Source {
  const k = typeof v === "object" && v !== null ? (v as { kind?: unknown }).kind : undefined;
  return k === "terminal" ? obj({ kind: literal("terminal"), user: str })(v, at) : k === "session" ? obj({ kind: literal("session"), sessionId: str, message: str, messageAt: str })(v, at)
    : k === "device" ? obj({ kind: literal("device"), device: str, signedBody: str, signature: str })(v, at)
    : k === "slack" ? obj({ kind: literal("slack"), team: str, user: str, timestamp: str, signedBody: str, signature: str })(v, at)
    : k === "slack-socket" ? obj({ kind: literal("slack-socket"), team: str, user: str, envelope: str, payload: str })(v, at)
    : reject(at, `must be {kind: "terminal", user}, {kind: "session", sessionId, message, messageAt}, {kind: "device", device, signedBody, signature}, {kind: "slack", team, user, timestamp, signedBody, signature} or {kind: "slack-socket", team, user, envelope, payload}`);
}
