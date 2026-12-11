// govern doctor (lib/doctor.ts, ext/slack/doctor.ts): the box manifest's typed parse and every probe group, against fake
// systemctl, loginctl, docker, claude and codex on PATH and a fake Slack API. Each probe is run on a passing and on a failing
// box, and a malformed manifest is refused naming the field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { makeEnv, childEnv, govern, write, tempDir, GOVERN, type Env } from "./helpers.ts";
import { parseBox, doctor, report, GROUPS, agyPrivateHomeHint, type Box, type Finding } from "../lib/doctor.ts";
import { BOX_SCHEMA } from "../lib/doctor.ts";
import { apply, autoPass } from "../lib/onboard.ts";

const NOW = Date.parse("2026-11-15T12:00:00.000Z");

/** A folder of fake programs, first on PATH: each reads what to answer from the environment the test sets. */
function fakeBins(): string {
  const d = tempDir("doctor-bin");
  const sh = (n: string, body: string) => { writeFileSync(join(d, n), `#!/bin/sh\n${body}\n`); chmodSync(join(d, n), 0o755); };
  // systemctl --user show ... -- UNIT: the properties in $FAKE_UNITS/UNIT, else not-found
  sh("systemctl", 'for a; do u="$a"; done\nif [ -f "$FAKE_UNITS/$u" ]; then cat "$FAKE_UNITS/$u"; else printf "LoadState=not-found\\nActiveState=inactive\\n"; fi');
  sh("loginctl", 'echo "${FAKE_LINGER:-yes}"');
  // the box's installed govern (GOVERN_BIN): version --json prints $FAKE_GOVERN_JSON
  sh("fake-govern", 'if [ -n "${FAKE_GOVERN_JSON+set}" ]; then printf "%s\\n" "$FAKE_GOVERN_JSON"; else echo \'{"name": "govern", "version": "0.2.0"}\'; fi');
  sh("docker", 'for a; do i="$a"; done\ncase " $FAKE_IMAGES " in *" $i "*) echo sha256:1;; *) echo "Error: No such image: $i" >&2; exit 1;; esac');
  // A JSON default inside ${VAR-…} would end at its first }, so each fake picks its default in a separate step.
  sh("fake-claude", 'case "$1" in --version) echo "2.1.0 (Claude Code)";; auth) if [ -n "${FAKE_CLAUDE_STATUS+set}" ]; then printf "%s\\n" "$FAKE_CLAUDE_STATUS"; else echo \'{"loggedIn": true, "authMethod": "claude.ai"}\'; fi;; esac');
  // whoami prints $FAKE_GROK_WHOAMI; unset, it is refused as grok 1.x refuses an unknown subcommand
  sh("fake-grok", 'case "$1" in --version) echo "1.0.52";; whoami) if [ -n "${FAKE_GROK_WHOAMI+set}" ]; then printf "%s\\n" "$FAKE_GROK_WHOAMI"; else echo "error: unrecognized subcommand whoami" >&2; exit 2; fi;; esac');
  // FAKE_AGY_LOGIN=home: signed in only with HOME=$FAKE_AGY_HOME, as a login the desktop keyring does not carry
  sh("fake-agy", 'case "$1" in --version) echo "1.5.28";; login) { [ "${FAKE_AGY_LOGIN:-0}" = 0 ] || { [ "$FAKE_AGY_LOGIN" = home ] && [ "$HOME" = "$FAKE_AGY_HOME" ]; }; } && echo "Signed in as someone@example.com (Google OAuth)." || { echo "Not signed in" >&2; exit 1; };; esac');
  // FAKE_OC_AUTH=0: no integration stored, as on a box that never ran `opencode auth login` (it still exits 0)
  sh("fake-opencode", 'case "$1" in --version) echo "opencode v2.5.1";; auth) [ "${FAKE_OC_AUTH:-1}" = 0 ] && echo "No authenticated integrations" || printf "OpenCode  Personal  stored\\n";; esac');
  // usage --json: the allowance when the login muse would read ($XDG_CONFIG_HOME/muse/auth.json) exists, else "not logged in" (exit 1),
  // as muse 1.4.28 does; MUSE_NO_AUTO_UPDATE must be 1 for every call, or the launcher would update muse
  sh("fake-muse", '[ "$MUSE_NO_AUTO_UPDATE" = 1 ] || { echo "would self-update" >&2; exit 9; }\ncase "$1" in --version) echo "muse 1.4.28";; usage) [ -e "$XDG_CONFIG_HOME/muse/auth.json" ] && echo \'{"allowance":{"tier":"Muse Code High Usage"},"schemaVersion":1}\' || { echo "muse usage: not logged in: run muse login first" >&2; exit 1; };; esac');
  sh("fake-codex", 'case "$1" in --version) echo "codex-cli 0.50.0";; login) [ "${FAKE_CODEX_LOGIN:-0}" = 0 ] && echo "Logged in using ChatGPT" || { echo "Not logged in" >&2; exit 1; };; esac');
  return d;
}

const ACTIVE = (type = "simple") => `LoadState=loaded\nActiveState=active\nSubState=running\nType=${type}\nActiveEnterTimestamp=@${(NOW - 3600_000) / 1000}\n`;
const INACTIVE = (type = "simple") => `LoadState=loaded\nActiveState=inactive\nSubState=dead\nType=${type}\nResult=success\nExecMainStatus=0\n`;

/** A box: a workspace (its own makeEnv), the fakes on PATH and every answer passing; `over` changes the environment. */
function box(over: Record<string, string> = {}): { e: Env; bins: string; units: string; env: NodeJS.ProcessEnv } {
  const e = makeEnv("doctor"), bins = fakeBins(), units = tempDir("doctor-units");
  writeFileSync(join(units, "govern-x-dispatch.service"), ACTIVE());
  writeFileSync(join(units, "govern-x-deliver.timer"), ACTIVE("timer"));
  const env = childEnv(e, {
    PATH: `${bins}:${process.env.PATH}`, FAKE_UNITS: units, FAKE_IMAGES: "govern-squad-flutter:1",
    GOVERN_CLAUDE_BIN: join(bins, "fake-claude"), GOVERN_CODEX_BIN: join(bins, "fake-codex"), GOVERN_GROK_BIN: join(bins, "fake-grok"), GOVERN_ANTIGRAVITY_BIN: join(bins, "fake-agy"), GOVERN_OPENCODE_BIN: join(bins, "fake-opencode"), GOVERN_MUSE_BIN: join(bins, "fake-muse"), GOVERN_BIN: join(bins, "fake-govern"), ...over,
  });
  return { e, bins, units, env };
}

/** Run doctor in-process with the box's environment (and restore the test's after). */
async function run(b: { env: NodeJS.ProcessEnv }, manifest: Box, o: Parameters<typeof doctor>[1] = {}): Promise<Finding[]> {
  const back = process.env;
  process.env = { ...b.env };
  try { return await doctor(manifest, { now: NOW, ...o }); } finally { process.env = back; }
}
const one = (fs: Finding[], id: string): Finding => fs.find((f) => f.id === id) ?? assert.fail(`no finding ${id} in ${fs.map((f) => f.id).join(", ")}`);
const manifest = (e: Env, extra: Partial<Box["workspaces"] extends (infer W)[] | undefined ? W : never> = {}, top: Partial<Box> = {}): Box =>
  ({ schema: BOX_SCHEMA, engines: ["claude", "codex"], supervisor: "systemd-user", workspaces: [{ path: e.root, name: "x", ...extra }], ...top });

// ---------------------------------------------------------------- the manifest

test("a box manifest parses into its typed shape, with ~ and relative workspace paths made absolute", () => {
  const b = parseBox("/etc/box/box.json", { schema: "1.0.0", engines: ["codex"], workspaces: [{ path: "~/govern/squad-x", units: ["a.service"] }, { path: "w2" }] }, "/home/u");
  assert.equal(b.workspaces![0]!.path, "/home/u/govern/squad-x");
  assert.equal(b.workspaces![1]!.path, "/etc/box/w2");
});

test("a malformed box manifest is refused naming the file and the field: unknown key, wrong schema major, bad engine, empty argv", () => {
  const bad: [unknown, RegExp][] = [
    [{ schema: "1.0.0", extra: 1 }, /box\.json: \$\.extra: unknown key "extra"/],
    [{ schema: "2.0.0" }, /\$\.schema: must be a 1\.x\.y version/],
    [{ schema: "one" }, /\$\.schema: must be a 1\.x\.y version/],
    [{ schema: "1.0.0", engines: ["gpt"] }, /\$\.engines\[0\]: must be "claude" or "codex" or "grok"/],
    [{ schema: "1.0.0", workspaces: [{ path: "/w", checks: [{ name: "c", argv: [] }] }] }, /\$\.workspaces\[0\]\.checks\[0\]\.argv: must be a non-empty array/],
    [{ schema: "1.0.0", workspaces: [{ path: "/w", units: ["not a unit"] }] }, /\$\.workspaces\[0\]\.units\[0\]: must name a systemd/],
    [{ schema: "1.0.0", workspaces: [{ path: "/w" }, { path: "/w" }] }, /\$\.workspaces\[1\]\.path: \/w is listed twice/],
    ["not an object", /\$: must be an object/],
  ];
  for (const [raw, want] of bad) assert.throws(() => parseBox("/etc/box/box.json", raw, "/home/u"), want, JSON.stringify(raw));
});

test("doctor --only takes known groups and refuses an unknown one (exit 2); a bad manifest file is exit 4", () => {
  const b = box();
  const m = write(join(b.e.root, "box.json"), JSON.stringify(manifest(b.e)));
  const r = govern(b.e, ["doctor", "--manifest", m, "--only", "govern,nonsense"], { PATH: b.env.PATH! });
  assert.equal(r.code, 2, r.err);
  assert.match(r.err, /unknown group "nonsense" \(groups: govern, engines, workspaces, services, slack, checks\)/);
  const broken = write(join(b.e.root, "broken.json"), "{ not json");
  const r2 = govern(b.e, ["doctor", "--manifest", broken], { PATH: b.env.PATH! });
  assert.equal(r2.code, 4, r2.err);
  assert.match(r2.err, /broken\.json: not JSON/);
  assert.deepEqual([...GROUPS], ["govern", "engines", "workspaces", "services", "slack", "checks"]);
});

// ---------------------------------------------------------------- groups

test("govern: the box's installed govern (GOVERN_BIN) against the manifest's version, not the copy running the checks", async () => {
  const b = box();
  const ok = await run(b, manifest(b.e, {}, { govern: { version: "0.2.0" } }), { only: ["govern"] });
  const v = one(ok, "govern:version");
  assert.equal(v.status, "ok", v.evidence);
  assert.match(v.evidence, /fake-govern is 0\.2\.0/);
  assert.equal(one(ok, "govern:node").status, "ok");
  // 2026-11-15: a checkout at 0.3.0 served the page while the box's units ran the installed 0.2.0 the manifest wanted;
  // the page said "runs 0.3.0; the box wants 0.2.0". The installed one decides; the running copy is only context.
  const running = (JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;
  if (running !== "0.2.0") assert.match(v.evidence, new RegExp(`these checks run ${running.replaceAll(".", "\\.")} from`));

  const off = one(await run(b, manifest(b.e, {}, { govern: { version: "9.9.9" } }), { only: ["govern"] }), "govern:version");
  assert.equal(off.status, "fail");
  assert.match(off.evidence, /is 0\.2\.0; the box wants 9\.9\.9/);
  assert.match(off.fix ?? "", /govern_version=9\.9\.9.*or set govern\.version in the box manifest/);
  assert.equal(off.command, undefined, "an install is no single command to copy");
});

test("govern: an installed govern that is missing or answers anything but its version JSON is no version", async () => {
  for (const [over, want] of [[{ GOVERN_BIN: "/nonexistent/govern" }, /not found/], [{ FAKE_GOVERN_JSON: "govern 0.2.0" }, /did not print JSON/],
    [{ FAKE_GOVERN_JSON: '{"name": "other", "version": "0.2.0"}' }, /did not print \{"name": "govern"/], [{ FAKE_GOVERN_JSON: '{"name": "govern", "version": "latest"}' }, /did not print/]] as const) {
    const b = box(over);
    const f = one(await run(b, manifest(b.e, {}, { govern: { version: "0.2.0" } }), { only: ["govern"] }), "govern:version");
    assert.equal(f.status, "fail", JSON.stringify(over));
    assert.match(f.evidence, want);
    assert.equal(one(await run(b, manifest(b.e), { only: ["govern"] }), "govern:version").status, "skip", "no version wanted: nothing to fail");
  }
});

test("engines: installed and logged in passes; a missing binary is the agent's, a logged-out engine the operator's", async () => {
  const b = box();
  const ok = await run(b, manifest(b.e), { only: ["engines"] });
  for (const id of ["engines:claude:installed", "engines:claude:login", "engines:codex:installed", "engines:codex:login"]) assert.equal(one(ok, id).status, "ok", id);
  assert.match(one(ok, "engines:claude:installed").evidence, /2\.1\.0/);

  const out = box({ FAKE_CLAUDE_STATUS: '{"loggedIn": false}', FAKE_CODEX_LOGIN: "1" });
  const bad = await run(out, manifest(out.e), { only: ["engines"] });
  assert.equal(one(bad, "engines:claude:login").evidence, "not logged in", "read from the JSON, not a parse failure");
  for (const id of ["engines:claude:login", "engines:codex:login"]) {
    assert.equal(one(bad, id).status, "fail", id);
    assert.equal(one(bad, id).actor, "operator", id);
  }
  assert.equal(one(bad, "engines:claude:login").command, "claude auth login");
  assert.equal(one(bad, "engines:codex:login").command, "codex login --device-auth");

  const gone = box({ GOVERN_CODEX_BIN: "/nonexistent/codex" });
  const g = await run(gone, manifest(gone.e), { only: ["engines"] });
  assert.equal(one(g, "engines:codex:installed").status, "fail");
  assert.equal(one(g, "engines:codex:installed").actor, "agent");
  assert.equal(one(g, "engines:codex:login").status, "skip", "no login probe without the binary");
});

test("engines: without engines in the manifest grok and antigravity are checked too, but only as optional; a manifest's engines are just those", async () => {
  const b = box();
  const found = await run(b, { schema: BOX_SCHEMA }, { only: ["engines"] });
  assert.deepEqual(found.map((f) => f.id), ["engines:claude:installed", "engines:claude:login", "engines:codex:installed", "engines:codex:login", "engines:grok:installed", "engines:grok:login",
    "engines:antigravity:installed", "engines:antigravity:login", "engines:opencode:installed", "engines:opencode:login", "engines:opencode:system-config", "engines:muse:installed", "engines:muse:login"]);
  assert.equal(one(found, "engines:grok:installed").status, "ok");
  assert.match(one(found, "engines:grok:installed").evidence, /fake-grok: 1\.0\.52/);
  assert.equal(one(found, "engines:grok:login").status, "skip", "grok has no login probe");

  // 2026-12-11: doctor said nothing about grok on a box without it; "what about grok?" had to be answered by hand.
  const none = box({ GOVERN_GROK_BIN: "/nonexistent/grok", GOVERN_ANTIGRAVITY_BIN: "/nonexistent/agy", GOVERN_OPENCODE_BIN: "/nonexistent/opencode", GOVERN_MUSE_BIN: "/nonexistent/muse" });
  const missing = await run(none, { schema: BOX_SCHEMA }, { only: ["engines"] });
  assert.match(one(missing, "engines:antigravity").evidence, /\/nonexistent\/agy: not found; optional/);
  const g = one(missing, "engines:grok");
  assert.equal(g.status, "skip", "optional: a box without grok still passes");
  assert.match(g.evidence, /\/nonexistent\/grok: not found; optional \(name grok in the box manifest's engines to require it\)/);
  assert.equal(missing.filter((f) => f.status === "fail").length, 0);
  assert.equal(missing.some((f) => f.id.startsWith("engines:grok:")), false);

  const required = await run(none, manifest(none.e, {}, { engines: ["claude", "codex", "grok"] }), { only: ["engines"] });
  assert.equal(one(required, "engines:grok:installed").status, "fail", "named in the manifest: required");
  assert.match(one(required, "engines:grok:installed").fix ?? "", /GOVERN_GROK_BIN/);
  assert.equal(one(required, "engines:grok:login").status, "skip");

  const named = await run(b, manifest(b.e), { only: ["engines"] });
  assert.equal(named.some((f) => f.id.startsWith("engines:grok")), false, "a manifest's engines are the only ones checked");
});

test("engines: antigravity is signed in when agy login --status exits 0; the finding names the method, never the account", async () => {
  const b = box();
  const ok = one(await run(b, manifest(b.e, {}, { engines: ["antigravity"] }), { only: ["engines"] }), "engines:antigravity:login");
  assert.equal(ok.status, "ok");
  assert.equal(ok.evidence, "signed in (Google OAuth)");
  assert.doesNotMatch(ok.evidence, /@/, "the account's address stays out of the report");
  assert.match(one(await run(b, manifest(b.e, {}, { engines: ["antigravity"] }), { only: ["engines"] }), "engines:antigravity:installed").evidence, /fake-agy: 1\.5\.28/);

  const out = box({ FAKE_AGY_LOGIN: "1" });
  const f = one(await run(out, manifest(out.e, {}, { engines: ["antigravity"] }), { only: ["engines"] }), "engines:antigravity:login");
  assert.equal(f.status, "fail");
  assert.equal(f.actor, "operator");
  assert.equal(f.command, "agy login --no-browser");

  const homeOnly = box({ FAKE_AGY_LOGIN: "home" });
  homeOnly.env.FAKE_AGY_HOME = homeOnly.env.HOME; // signed in for the user's own HOME only
  const h = one(await run(homeOnly, manifest(homeOnly.e, {}, { engines: ["antigravity"] }), { only: ["engines"] }), "engines:antigravity:login");
  assert.equal(h.status, "fail", "asked as a sealed run asks, with an empty private HOME");
  assert.match(h.evidence, /^signed in, but not where a sealed run looks/);
});

test("engines: muse is asked usage --json as a run asks, with a private HOME and the user's login linked in; signed out fails with muse login", async () => {
  const b = box();
  b.env.XDG_CONFIG_HOME = join(b.env.HOME!, ".config"); // never the real one: doctor links the login from here
  const out = await run(b, manifest(b.e, {}, { engines: ["muse"] }), { only: ["engines"] });
  assert.match(one(out, "engines:muse:installed").evidence, /fake-muse: muse 1\.4\.28/, "asked with MUSE_NO_AUTO_UPDATE=1");
  const f = one(out, "engines:muse:login");
  assert.equal(f.status, "fail", "no login in the user's HOME");
  assert.match(f.evidence, /^not signed in: muse usage: not logged in/);
  assert.equal(f.command, "muse login");
  write(join(b.env.XDG_CONFIG_HOME, "muse", "auth.json"), "{}");
  const ok = one(await run(b, manifest(b.e, {}, { engines: ["muse"] }), { only: ["engines"] }), "engines:muse:login");
  assert.equal(ok.status, "ok", ok.evidence);
  assert.equal(ok.evidence, "signed in (Muse Code High Usage)");
});

test("engines: opencode is signed in when auth list names a stored integration; \"No authenticated integrations\" fails though it exits 0", async () => {
  const b = box();
  const fs = await run(b, manifest(b.e, {}, { engines: ["opencode"] }), { only: ["engines"] });
  assert.match(one(fs, "engines:opencode:installed").evidence, /fake-opencode: opencode v2\.5\.1/);
  const ok = one(fs, "engines:opencode:login");
  assert.equal(ok.status, "ok");
  assert.equal(ok.evidence, "signed in: OpenCode");

  const out = box({ FAKE_OC_AUTH: "0" });
  const f = one(await run(out, manifest(out.e, {}, { engines: ["opencode"] }), { only: ["engines"] }), "engines:opencode:login");
  assert.equal(f.status, "fail", "exit 0 with no integration is not a login");
  assert.match(f.evidence, /no integration is stored/);
  assert.equal(f.command, "opencode auth login");
});

test("engines: grok whoami's JSON decides the login (it exits 0 either way); a grok without whoami is skipped; the account stays out", async () => {
  const m = (b: ReturnType<typeof box>) => manifest(b.e, {}, { engines: ["grok"] });
  const old = box();
  const s = one(await run(old, m(old), { only: ["engines"] }), "engines:grok:login");
  assert.equal(s.status, "skip");
  assert.match(s.evidence, /no whoami/);

  const yes = box({ FAKE_GROK_WHOAMI: '{"status": "authenticated", "isAuthenticated": true, "email": "someone@example.com"}' });
  const ok = one(await run(yes, m(yes), { only: ["engines"] }), "engines:grok:login");
  assert.equal(ok.status, "ok");
  assert.doesNotMatch(ok.evidence, /@/);

  // 2026-12-11: doctor said "grok has no login probe" on a box where grok was signed out, so every grok task would have failed.
  const no = box({ FAKE_GROK_WHOAMI: '{"status": "unauthenticated", "isAuthenticated": false, "hasAccessToken": false, "message": "Not logged in"}' });
  const f = one(await run(no, m(no), { only: ["engines"] }), "engines:grok:login");
  assert.equal(f.status, "fail");
  assert.equal(f.evidence, "not signed in: Not logged in");
  assert.equal(f.command, "grok login");
});

test("engines: an engine its installer put off PATH is found there, checked from there, and fails :installed with the folder to add", async () => {
  // 2026-12-11: OpenCode's installer puts it in ~/.opencode/bin and adds that to zsh's rc only; doctor said "not found" while it was
  // installed and signed in. Optional or not, an installed engine govern cannot reach is the operator's to fix.
  const b = box({ PATH: "/usr/bin:/bin" });
  delete b.env.GOVERN_OPENCODE_BIN;
  const dir = join(b.env.HOME!, ".opencode", "bin");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "opencode"), readFileSync(join(b.bins, "fake-opencode")));
  chmodSync(join(dir, "opencode"), 0o755);
  const fs = await run(b, { schema: BOX_SCHEMA }, { only: ["engines"] });
  const i = one(fs, "engines:opencode:installed");
  assert.equal(i.status, "fail", "optional, but installed: not a skip");
  assert.match(i.evidence, /^opencode is not on PATH; found .*\/\.opencode\/bin\/opencode: opencode v2\.5\.1$/);
  assert.match(i.fix ?? "", /\.opencode\/bin on the PATH govern runs with .* or set GOVERN_OPENCODE_BIN=.*\/\.opencode\/bin\/opencode\.$/);
  assert.equal(one(fs, "engines:opencode:login").status, "ok", "the login is asked of the binary found");

  const none = box({ PATH: "/usr/bin:/bin" });
  delete none.env.GOVERN_OPENCODE_BIN;
  assert.equal(one(await run(none, { schema: BOX_SCHEMA }, { only: ["engines"] }), "engines:opencode").status, "skip", "nowhere: still optional");
});

test("engines: with ~/.local/bin on PATH the off-PATH engine carries a link onboard applies, and the check after it passes", async () => {
  const b = box({ PATH: "" });
  delete b.env.GOVERN_OPENCODE_BIN;
  const home = b.env.HOME!, inst = join(home, ".opencode", "bin"), local = join(home, ".local", "bin");
  mkdirSync(inst, { recursive: true }); mkdirSync(local, { recursive: true });
  writeFileSync(join(inst, "opencode"), readFileSync(join(b.bins, "fake-opencode"))); chmodSync(join(inst, "opencode"), 0o755);
  b.env.PATH = `${b.bins}:${local}:/usr/bin:/bin`;
  const m: Box = { schema: BOX_SCHEMA, engines: ["opencode"] };
  const f = one(await run(b, m, { only: ["engines"] }), "engines:opencode:installed");
  assert.equal(f.status, "fail");
  assert.equal(f.actor, "agent", "the box can fix it itself");
  assert.deepEqual(f.action, { kind: "link-engine", from: join(inst, "opencode"), to: join(local, "opencode") });
  assert.equal(f.command, `ln -s ${join(inst, "opencode")} ${join(local, "opencode")}`);

  // onboard's automatic pass, over the real doctor and the real apply
  const back = process.env;
  process.env = { ...b.env };
  try {
    const { applied, findings } = await autoPass({ check: (only) => doctor(m, { now: NOW, ...(only ? { only } : {}) }), apply }, "engines");
    assert.deepEqual(applied.map((a) => [a.id, a.ok]), [["engines:opencode:installed", true]]);
    assert.equal(one(findings, "engines:opencode:installed").status, "ok", "found on PATH through the link");
    assert.match(one(findings, "engines:opencode:installed").evidence, /^opencode: opencode v2\.5\.1$/);
  } finally { process.env = back; }

  // ~/.local/bin not on PATH, or a real file already there: no action, the operator's
  const off = box({ PATH: "/usr/bin:/bin" });
  delete off.env.GOVERN_OPENCODE_BIN;
  mkdirSync(join(off.env.HOME!, ".opencode", "bin"), { recursive: true }); mkdirSync(join(off.env.HOME!, ".local", "bin"), { recursive: true });
  writeFileSync(join(off.env.HOME!, ".opencode", "bin", "opencode"), readFileSync(join(off.bins, "fake-opencode"))); chmodSync(join(off.env.HOME!, ".opencode", "bin", "opencode"), 0o755);
  const o = one(await run(off, m, { only: ["engines"] }), "engines:opencode:installed");
  assert.equal(o.action, undefined, "a link in a folder PATH does not name would fix nothing");
  assert.equal(o.actor, "operator");
});

test("engines: with a dispatcher unit, each engine must resolve with the unit's own PATH or GOVERN_<E>_BIN, not this shell's", async () => {
  const b = box();
  const unitDir = join(b.env.HOME!, ".config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const unit = join(unitDir, "govern-dispatch.service");
  // as govern.ts serviceUnit writes it: each Environment= one double-quoted word, % doubled
  writeFileSync(unit, `[Service]\nExecStart="/usr/bin/govern" task dispatch --loop\nEnvironment="PATH=/nonexistent:/also%%none"\nEnvironment="GOVERN_CODEX_BIN=${join(b.bins, "fake-codex")}"\n`);
  const fs = await run(b, manifest(b.e), { only: ["engines"] });
  const c = one(fs, "engines:claude:dispatcher");
  assert.equal(c.status, "fail");
  assert.match(c.evidence, /govern-dispatch\.service: claude is not found on the unit's PATH \(\/nonexistent:\/also%none\), so every task for claude fails/);
  assert.match(c.fix ?? "", /govern task install-service/);
  assert.equal(c.command, "systemctl --user daemon-reload && systemctl --user restart govern-dispatch");
  const x = one(fs, "engines:codex:dispatcher");
  assert.equal(x.status, "ok", "the unit's own GOVERN_CODEX_BIN");
  assert.match(x.evidence, /runs .*fake-codex$/);

  writeFileSync(join(b.bins, "claude"), "#!/bin/sh\n");
  chmodSync(join(b.bins, "claude"), 0o755);
  writeFileSync(unit, `[Service]\nEnvironment="PATH=${b.bins}" "GOVERN_REPO=/r"\n`);
  assert.equal(one(await run(b, manifest(b.e), { only: ["engines"] }), "engines:claude:dispatcher").status, "ok", "two words on one line, the PATH has it");

  const noUnit = box();
  assert.equal((await run(noUnit, manifest(noUnit.e), { only: ["engines"] })).some((f) => f.id.endsWith(":dispatcher")), false, "no unit, no finding");
});

test("engines: an auth status that is not the JSON object claude prints fails, never counts as logged in", async () => {
  for (const status of ["Logged in", '{"loggedIn": "yes"}', "[]", ""]) {
    const b = box({ FAKE_CLAUDE_STATUS: status });
    const f = one(await run(b, manifest(b.e, {}, { engines: ["claude"] }), { only: ["engines"] }), "engines:claude:login");
    assert.equal(f.status, "fail", status);
    assert.match(f.evidence, /not the JSON claude auth status prints|not logged in/, status);
  }
});

test("workspaces: a missing folder, a broken config and a profile without a passing self-test each fail with a fix", async () => {
  const b = box();
  const missing = await run(b, manifest(b.e, { path: join(b.e.root, "nowhere") }), { only: ["workspaces"] });
  assert.equal(one(missing, "workspaces:x:found").status, "fail");
  assert.equal(missing.filter((f) => f.id.startsWith("workspaces:x:")).length, 1, "nothing else is probed in a workspace that is not there");

  writeFileSync(join(b.e.root, "govern.config.json"), "{ broken");
  const broken = await run(b, manifest(b.e), { only: ["workspaces"] });
  assert.equal(one(broken, "workspaces:x:config").status, "fail");
  assert.match(one(broken, "workspaces:x:config").evidence, /not JSON/);

  const c = box();
  write(join(c.e.root, "PALS-Notes", "capabilities", "squad.json"), JSON.stringify({ version: 1, profiles: [{ name: "sq-dev", engine: "codex", capabilities: ["read"] }] }));
  const w = await run(c, manifest(c.e), { only: ["workspaces"] });
  assert.equal(one(w, "workspaces:x:config").status, "ok");
  assert.equal(one(w, "workspaces:x:processes").status, "ok");
  const p = one(w, "workspaces:x:profiles");
  assert.equal(p.status, "fail");
  assert.match(p.evidence, /sq-dev/);
  assert.equal(p.command, `GOVERN_REPO=${c.e.root} govern caps --check --all`);
  assert.equal(p.actor, "agent");
});

test("workspaces: profiles with a passing self-test of their current definition pass; built-in profiles are not the box's", async () => {
  const b = box();
  const back = process.env;
  process.env = { ...b.env };
  try {
    const { registry, profileHash, checkFile, capsOf, extraDir } = await import("../lib/caps.ts");
    const { QUEUE } = await import("../lib/queue.ts");
    const { writeJson } = await import("../lib/util.ts");
    write(join(extraDir()!, "squad.json"), JSON.stringify({ version: 1, profiles: [{ name: "sq-dev", engine: "codex", capabilities: ["read"] }] }));
    const reg = registry(), p = reg.profiles.get("sq-dev")!;
    writeJson(checkFile(QUEUE(), p.name), { version: 1, profile: p.name, hash: profileHash(reg, p), at: "2026-11-15T00:00:00.000Z", model: "test", ok: true,
      results: capsOf(reg, p).map((c) => ({ capability: c.name, status: "ok", evidence: "probe answered" })) });
  } finally { process.env = back; }
  const f = one(await run(b, manifest(b.e), { only: ["workspaces"] }), "workspaces:x:profiles");
  assert.equal(f.status, "ok", f.evidence);
  assert.match(f.evidence, /1 profile/);
});

test("services: active units pass; a stopped service, a missing unit and a crash loop fail; a oneshot that exited 0 passes", async () => {
  const b = box();
  writeFileSync(join(b.units, "govern-x-oneshot.service"), INACTIVE("oneshot"));
  writeFileSync(join(b.units, "govern-x-stopped.service"), INACTIVE());
  writeFileSync(join(b.units, "govern-x-loop.service"), "LoadState=loaded\nActiveState=activating\nSubState=auto-restart\nType=simple\n");
  const units = ["govern-x-dispatch.service", "govern-x-deliver.timer", "govern-x-oneshot.service", "govern-x-stopped.service", "govern-x-missing.service", "govern-x-loop.service"];
  const fs = await run(b, manifest(b.e, { units }), { only: ["services"] });
  assert.equal(one(fs, "services:linger").status, "ok");
  for (const u of ["govern-x-dispatch.service", "govern-x-deliver.timer", "govern-x-oneshot.service"]) assert.equal(one(fs, `services:x:${u}`).status, "ok", u);
  for (const u of ["govern-x-stopped.service", "govern-x-missing.service", "govern-x-loop.service"]) assert.equal(one(fs, `services:x:${u}`).status, "fail", u);
  assert.equal(one(fs, "services:x:govern-x-stopped.service").command, "systemctl --user enable --now govern-x-stopped.service");
  assert.match(one(fs, "services:x:govern-x-loop.service").command ?? "", /^journalctl --user -u govern-x-loop\.service/);
  assert.match(one(fs, "services:x:govern-x-missing.service").evidence, /not found/);
});

test("services: the workspace's own watch.user units are checked too; no linger is the operator's; supervisor none skips them", async () => {
  const b = box({ FAKE_LINGER: "no" });
  const cfg = join(b.e.root, "govern.config.json");
  writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, "utf8")), watch: { user: ["govern-x-dispatch.service"] } }));
  const fs = await run(b, manifest(b.e), { only: ["services"] });
  assert.equal(one(fs, "services:x:govern-x-dispatch.service").status, "ok");
  const linger = one(fs, "services:linger");
  assert.equal(linger.status, "fail");
  assert.equal(linger.actor, "operator");
  assert.match(linger.command ?? "", /^sudo loginctl enable-linger \S+$/);
  const none = await run(b, manifest(b.e, { units: ["govern-x-dispatch.service"] }, { supervisor: "none" }), { only: ["services"] });
  assert.ok(none.length > 0 && none.every((f) => f.status === "skip"), JSON.stringify(none));
});

test("checks: a declared command passes on exit 0 and fails with its last lines otherwise; images are looked up with docker", async () => {
  const b = box();
  write(join(b.e.root, "bin", "repo-check"), "#!/bin/sh\necho checking\necho \"access to $1 denied\" >&2\nexit 3\n");
  chmodSync(join(b.e.root, "bin", "repo-check"), 0o755);
  const fs = await run(b, manifest(b.e, {
    images: ["govern-squad-flutter:1", "govern-squad-rust:1"],
    checks: [{ name: "true", argv: ["true"] }, { name: "bitbucket", argv: ["bin/repo-check", "gingapay"], actor: "operator" }],
  }), { only: ["checks"] });
  assert.equal(one(fs, "checks:x:true").status, "ok");
  const bb = one(fs, "checks:x:bitbucket");
  assert.equal(bb.status, "fail");
  assert.equal(bb.actor, "operator");
  assert.match(bb.evidence, /exit 3.*access to gingapay denied/s);
  assert.equal(one(fs, "checks:x:image:govern-squad-flutter:1").status, "ok");
  assert.equal(one(fs, "checks:x:image:govern-squad-rust:1").status, "fail");
});

test("checks: a command that runs past its limit fails as timed out", async () => {
  const b = box();
  const fs = await run(b, manifest(b.e, { checks: [{ name: "slow", argv: ["sleep", "5"], timeoutSec: 1 }] }), { only: ["checks"] });
  assert.match(one(fs, "checks:x:slow").evidence, /timed out after 1 s/);
});

// ---------------------------------------------------------------- slack

/** A fake Slack API: method → answer; records each call's method. */
function slackApi(answers: Record<string, unknown>, calls: string[] = []): typeof fetch {
  return (async (url: string | URL | Request) => {
    const method = String(url).split("/").pop()!;
    calls.push(method);
    const a = answers[method];
    return new Response(JSON.stringify(a ?? { ok: false, error: "unknown_method" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

function slackBox(slack: Record<string, unknown>, env: Record<string, string> = {}) {
  const b = box(env);
  const cfg = join(b.e.root, "govern.config.json");
  writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, "utf8")), extensions: ["slack"], slack }));
  return b;
}
const AUTH = { ok: true, team_id: "T1", team: "acme", user: "govern-bot", user_id: "U0BOT" };
const CHANNEL = { ok: true, channel: { id: "C1", name: "squad-x", is_member: true } };

test("slack: a valid token in a private env file, the right team, a member bot and a fresh listener all pass", async () => {
  const b = slackBox({ team: "T1", channel: "C1", envFile: "secrets/slack.env", inbox: "inbox", alerts: { listenStaleSec: 300, unansweredSec: 3600 } }, { GOVERN_EXTENSIONS: "" });
  const env = write(join(b.e.root, "secrets", "slack.env"), "SLACK_BOT_TOKEN=xoxb-test-token\n");
  chmodSync(env, 0o600);
  write(join(b.e.root, "inbox", "heartbeat.json"), JSON.stringify({ lastSuccess: new Date(NOW - 60_000).toISOString() }));
  const calls: string[] = [];
  const fs = await run(b, manifest(b.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": CHANNEL }, calls) });
  for (const id of ["slack:x:token", "slack:x:auth", "slack:x:channel", "slack:x:listener"]) assert.equal(one(fs, id).status, "ok", `${id}: ${one(fs, id).evidence}`);
  assert.match(one(fs, "slack:x:auth").evidence, /govern-bot.*T1/);
  assert.deepEqual(calls, ["auth.test", "conversations.info"]);
  assert.ok(!JSON.stringify(fs).includes("xoxb-test-token"), "the token never appears in a finding");
});

test("slack: Tayet over HTTP needs the sidecar's local token as the signing secret", async () => {
  const slack = { team: "T1", channel: "C1", envFile: "secrets/tayet.env", server: "tayet", api: "http://127.0.0.1:7878/slack/api", transport: "http" };
  const b = slackBox(slack, { GOVERN_EXTENSIONS: "" });
  const env = join(b.e.root, "secrets", "tayet.env"), request = slackApi({ "auth.test": AUTH, "conversations.info": CHANNEL });
  const check = async (body: string) => { chmodSync(write(env, body), 0o600); return one(await run(b, manifest(b.e), { only: ["slack"], request }), "slack:x:http"); };
  const missing = await check("SLACK_BOT_TOKEN=local-token\n");
  assert.equal(missing.status, "fail"); assert.match(missing.evidence, /SLACK_SIGNING_SECRET is not set/); assert.match(missing.fix ?? "", /--slack-actions-url/);
  const other = await check("SLACK_BOT_TOKEN=local-token\nSLACK_SIGNING_SECRET=another-secret\n");
  assert.equal(other.status, "fail"); assert.match(other.evidence, /not the sidecar's local token/);
  assert.ok(!JSON.stringify(other).includes("another-secret") && !JSON.stringify(other).includes("local-token"), "no secret in a finding");
  const ok = await check("SLACK_BOT_TOKEN=local-token\nSLACK_SIGNING_SECRET=local-token\n");
  assert.equal(ok.status, "ok", ok.evidence);
});

test("slack: an env file others can read, a token of another team, a bot outside the channel and a stale listener fail", async () => {
  const b = slackBox({ team: "T1", channel: "C1", envFile: "slack.env", inbox: "inbox", alerts: { listenStaleSec: 300, unansweredSec: 3600 } }, { GOVERN_EXTENSIONS: "" });
  chmodSync(write(join(b.e.root, "slack.env"), "SLACK_BOT_TOKEN=xoxb-test-token\n"), 0o644);
  write(join(b.e.root, "inbox", "heartbeat.json"), JSON.stringify({ lastSuccess: new Date(NOW - 3600_000).toISOString() }));
  const fs = await run(b, manifest(b.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": { ok: true, channel: { id: "C1", is_member: false } } }) });
  const token = one(fs, "slack:x:token");
  assert.equal(token.status, "fail");
  assert.equal(token.command, `chmod 600 ${join(b.e.root, "slack.env")}`);
  assert.equal(one(fs, "slack:x:auth").status, "ok", "a readable env file still holds a token Slack can be asked about");
  const other = await run(b, manifest(b.e), { only: ["slack"], request: slackApi({ "auth.test": { ...AUTH, team_id: "T9" } }) });
  assert.match(one(other, "slack:x:auth").evidence, /team T9.*slack\.team is T1/);
  assert.equal(one(other, "slack:x:channel").status, "skip", "a token of another team says nothing about this team's channel");
  assert.equal(one(fs, "slack:x:channel").status, "fail");
  assert.match(one(fs, "slack:x:channel").fix ?? "", /\/invite/);
  assert.equal(one(fs, "slack:x:channel").actor, "operator");
  assert.equal(one(fs, "slack:x:listener").status, "fail");
  assert.match(one(fs, "slack:x:listener").evidence, /60 min ago/);
});

test("slack: no token, a revoked token and a malformed API answer fail without throwing; nothing more is asked of Slack", async () => {
  const none = slackBox({ team: "T1", channel: "C1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "" });
  const calls: string[] = [];
  const n = await run(none, manifest(none.e), { only: ["slack"], request: slackApi({}, calls) });
  assert.equal(one(n, "slack:x:token").status, "fail");
  assert.equal(one(n, "slack:x:token").actor, "operator");
  assert.deepEqual(calls, [], "no call without a token");

  const revoked = slackBox({ team: "T1", channel: "C1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "xoxb-old" });
  const r = await run(revoked, manifest(revoked.e), { only: ["slack"], request: slackApi({ "auth.test": { ok: false, error: "token_revoked" } }) });
  assert.match(one(r, "slack:x:auth").evidence, /token_revoked/);
  assert.equal(one(r, "slack:x:channel").status, "skip");

  const odd = slackBox({ team: "T1", channel: "C1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "xoxb-x" });
  const o = await run(odd, manifest(odd.e), { only: ["slack"], request: slackApi({ "auth.test": { ok: true, team_id: 42 } }) });
  assert.equal(one(o, "slack:x:auth").status, "fail");
  assert.match(one(o, "slack:x:auth").evidence, /team_id/);
});

test("slack: a manifest that wants Slack for a workspace that does not enable it fails; one that does not want it skips", async () => {
  const b = box({ GOVERN_EXTENSIONS: "" });
  const want = await run(b, manifest(b.e, { slack: true }), { only: ["slack"] });
  assert.equal(one(want, "slack:x:enabled").status, "fail");
  assert.equal(one(want, "slack:x:enabled").command, `GOVERN_REPO=${b.e.root} govern ext enable slack`);
  const not = await run(b, manifest(b.e), { only: ["slack"] });
  assert.deepEqual(not.map((f) => f.status), ["skip"]);
});

// ---------------------------------------------------------------- the report and the command

test("the report counts each status, marks the operator's failures and shows each fix; --json is the findings and ok", () => {
  const fs: Finding[] = [
    { id: "govern:version", group: "govern", status: "ok", actor: "agent", evidence: "govern 0.2.0" },
    { id: "engines:codex:login", group: "engines", status: "fail", actor: "operator", evidence: "not logged in", fix: "Sign Codex in.", command: "codex login" },
    { id: "slack:x:listener", group: "slack", status: "skip", actor: "agent", evidence: "no slack.inbox" },
  ];
  const text = report(fs);
  assert.match(text, /^govern doctor: 1 ok, 1 failed \(1 for the operator\), 1 skipped$/m);
  assert.match(text, /✖ engines:codex:login\s+not logged in\n\s+fix \(operator\): Sign Codex in\.\n\s+\$ codex login$/m);
});

test("govern doctor: exit 1 with a failure and 0 when everything passes; --json prints the findings", () => {
  const b = box();
  const ok = write(join(b.e.root, "box.json"), JSON.stringify(manifest(b.e, { units: ["govern-x-dispatch.service"] }, { engines: ["codex"] })));
  const pass = govern(b.e, ["doctor", "--manifest", ok, "--only", "engines,services"], { PATH: b.env.PATH!, FAKE_UNITS: b.units, GOVERN_CODEX_BIN: b.env.GOVERN_CODEX_BIN! });
  assert.equal(pass.code, 0, pass.out + pass.err);
  const failing = govern(b.e, ["doctor", "--manifest", ok, "--only", "engines", "--json"], { PATH: b.env.PATH!, GOVERN_CODEX_BIN: b.env.GOVERN_CODEX_BIN!, FAKE_CODEX_LOGIN: "1" });
  assert.equal(failing.code, 1, failing.err);
  const j = JSON.parse(failing.out) as { schema: string; ok: boolean; findings: Finding[] };
  assert.equal(j.ok, false);
  assert.equal(j.schema, BOX_SCHEMA);
  assert.equal(one(j.findings, "engines:codex:login").status, "fail");
});

test("govern doctor without a manifest checks the current workspace and the default engines", () => {
  const b = box();
  const r = govern(b.e, ["doctor", "--only", "workspaces", "--json"], { PATH: b.env.PATH! });
  const j = JSON.parse(r.out) as { findings: Finding[] };
  const name = b.e.root.split("/").pop()!;
  assert.equal(one(j.findings, `workspaces:${name}:config`).status, "ok", r.err);
});

test("govern doctor with no manifest and no workspace still checks govern and the engines, and says what it skipped", () => {
  const e = makeEnv("doctor-bare"), home = tempDir("doctor-home");
  mkdirSync(join(home, ".config"), { recursive: true });
  const env = childEnv(e, { HOME: home, GOVERN_CEILING: home });
  delete env.GOVERN_REPO; delete env.GOVERN_PROJECTS;
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", GOVERN, "doctor", "--only", "govern,workspaces"], { cwd: home, env, encoding: "utf8" });
  assert.match(r.stdout, /govern:version/, r.stderr);
  assert.match(r.stdout, /no box manifest \(~\/\.config\/govern\/box\.json\) and no workspace here/);
});

// ---------------------------------------------------------------- actions (what govern onboard's "Fix it" runs)

test("actions: a stopped unit can be started; a missing, failed or crash-looping one carries none; an ok finding never does", async () => {
  const b = box();
  writeFileSync(join(b.units, "govern-x-stopped.service"), INACTIVE());
  writeFileSync(join(b.units, "govern-x-failed.service"), "LoadState=loaded\nActiveState=failed\nSubState=failed\nType=simple\nResult=exit-code\nExecMainStatus=1\n");
  writeFileSync(join(b.units, "govern-x-idle.timer"), "LoadState=loaded\nActiveState=inactive\nSubState=dead\n");
  const fs = await run(b, manifest(b.e, { units: ["govern-x-dispatch.service", "govern-x-stopped.service", "govern-x-failed.service", "govern-x-missing.service", "govern-x-idle.timer"] }), { only: ["services"] });
  assert.deepEqual(one(fs, "services:x:govern-x-stopped.service").action, { kind: "enable-unit", unit: "govern-x-stopped.service" });
  assert.deepEqual(one(fs, "services:x:govern-x-idle.timer").action, { kind: "enable-unit", unit: "govern-x-idle.timer" });
  for (const u of ["govern-x-failed.service", "govern-x-missing.service", "govern-x-dispatch.service"]) assert.equal(one(fs, `services:x:${u}`).action, undefined, u);
});

test("actions: untested profiles get the self-test; a workspace without slack gets the extension turned on", async () => {
  const b = box({ GOVERN_EXTENSIONS: "" });
  write(join(b.e.root, "PALS-Notes", "capabilities", "squad.json"), JSON.stringify({ version: 1, profiles: [{ name: "sq-dev", engine: "codex", capabilities: ["read"] }] }));
  assert.deepEqual(one(await run(b, manifest(b.e), { only: ["workspaces"] }), "workspaces:x:profiles").action, { kind: "self-test", workspace: b.e.root });
  assert.deepEqual(one(await run(b, manifest(b.e, { slack: true }), { only: ["slack"] }), "slack:x:enabled").action, { kind: "enable-extension", workspace: b.e.root, extension: "slack" });
});

test("actions: a missing env file asks for the token, a readable one is made private, a config without envFile offers no form", async () => {
  const missing = slackBox({ team: "T1", channel: "C1", envFile: "secrets/slack.env" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "" });
  const m = one(await run(missing, manifest(missing.e), { only: ["slack"], request: slackApi({}) }), "slack:x:token");
  assert.deepEqual(m.action, { kind: "slack-token", file: join(missing.e.root, "secrets", "slack.env"), variable: "SLACK_BOT_TOKEN" });
  assert.equal(m.actor, "operator");

  const open = slackBox({ team: "T1", channel: "C1", envFile: "slack.env" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "" });
  chmodSync(write(join(open.e.root, "slack.env"), "SLACK_BOT_TOKEN=xoxb-test-token\n"), 0o644);
  const o = one(await run(open, manifest(open.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": CHANNEL }) }), "slack:x:token");
  assert.deepEqual(o.action, { kind: "chmod-private", file: join(open.e.root, "slack.env") });

  const bare = slackBox({ team: "T1", channel: "C1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "" });
  assert.equal(one(await run(bare, manifest(bare.e), { only: ["slack"], request: slackApi({}) }), "slack:x:token").action, undefined);
});

test("slack: a config without a channel fails; a token without channels:read skips membership; an unknown channel fails", async () => {
  const noChannel = slackBox({ team: "T1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "xoxb-x" });
  const n = await run(noChannel, manifest(noChannel.e), { only: ["slack"], request: slackApi({}) });
  assert.equal(one(n, "slack:x:config").status, "fail");
  assert.match(one(n, "slack:x:config").evidence, /no slack\.channel/);

  const scoped = slackBox({ team: "T1", channel: "C1" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "xoxb-x" });
  const s = await run(scoped, manifest(scoped.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": { ok: false, error: "missing_scope" } }) });
  assert.equal(one(s, "slack:x:channel").status, "skip");
  assert.match(one(s, "slack:x:channel").evidence, /channels:read/);
  const gone = await run(scoped, manifest(scoped.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": { ok: false, error: "channel_not_found" } }) });
  assert.equal(one(gone, "slack:x:channel").status, "fail");
  assert.match(one(gone, "slack:x:channel").evidence, /channel_not_found/);
  const odd = await run(scoped, manifest(scoped.e), { only: ["slack"], request: slackApi({ "auth.test": AUTH, "conversations.info": { ok: true, channel: "C1" } }) });
  assert.match(one(odd, "slack:x:channel").evidence, /without channel\.is_member/);
});

test("slack: an env file that does not hold the token variable fails as unset, naming the file", async () => {
  const b = slackBox({ team: "T1", channel: "C1", envFile: "slack.env" }, { GOVERN_EXTENSIONS: "", SLACK_BOT_TOKEN: "" });
  chmodSync(write(join(b.e.root, "slack.env"), "SLACK_SIGNING_SECRET=abcdefghijklmnopqrstu\n"), 0o600);
  const t = one(await run(b, manifest(b.e), { only: ["slack"], request: slackApi({}) }), "slack:x:token");
  assert.equal(t.status, "fail");
  assert.match(t.evidence, /SLACK_BOT_TOKEN is not set and .*slack\.env does not hold it/);
  assert.equal(t.action?.kind, "slack-token", "the operator can paste it");
});

test("agy signed in only for the user's own HOME: on macOS the hint names a locked login keychain, elsewhere the session bus (#42)", () => {
  const [mac, macFix] = agyPrivateHomeHint("darwin", "ana"), [linux, linuxFix] = agyPrivateHomeHint("linux", "ana");
  assert.match(mac, /login keychain/); assert.doesNotMatch(mac, /session bus/);
  assert.match(macFix.fix, /security unlock-keychain/);
  assert.match(linux, /session bus/); assert.doesNotMatch(linux, /keychain/);
  assert.match(linuxFix.fix, /ana's desktop session/);
});
