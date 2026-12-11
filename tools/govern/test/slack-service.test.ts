// Generated user units are reviewable files; installation never invokes systemctl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, statSync } from "node:fs";
import { makeEnv, childEnv, setConfig } from "./helpers.ts";
import { installServices, serviceUnits, serviceAgents } from "../ext/slack/service.ts";
import { driveUnit, driveAgent } from "../ext/business/service.ts";
import { agentPlist } from "../lib/launchd.ts";
import { commands } from "../ext/slack/index.ts";
import { GovernError, parseArgs } from "../lib/util.ts";
import { unitGovern } from "../lib/systemd.ts";

/** Skips a test that cannot hold on this platform, saying why (#41). */
const SYSTEMD_ONLY = process.platform === "darwin" && "on macOS install-service writes a launchd agent, which its own test covers";

test("service generation quotes binary and environment without copying secrets", () => {
  const units = serviceUnits('/opt/Program Files/a$bin%/govern', '/work space/%repo', '/opt/bin:/p%q:/a"b');
  assert.deepEqual(Object.keys(units).sort(), ["govern-slack-digest.service", "govern-slack-digest.timer", "govern-slack-listen.service", "govern-slack-notify.service"]);
  assert.match(units["govern-slack-listen.service"]!, /ExecStart="\/opt\/Program Files\/a\$\$bin%%\/govern" slack listen --loop --interval 60/);
  assert.match(units["govern-slack-notify.service"]!, /slack notify --loop --interval 30/);
  assert.match(units["govern-slack-listen.service"]!, /Environment="GOVERN_REPO=\/work space\/%%repo"/);
  assert.match(units["govern-slack-digest.service"]!, /Type=oneshot/);
  assert.match(units["govern-slack-digest.timer"]!, /OnCalendar=daily/);
  assert.match(units["govern-slack-digest.timer"]!, /Persistent=true/);
  assert.match(units["govern-slack-digest.timer"]!, /WantedBy=timers.target/);
  assert.throws(() => serviceUnits("/bin/govern\nInjected=yes", "/work", "/bin"), /line break/);
});

test("generated units run GOVERN_BIN when it is an absolute path, else the writing copy's bin/govern", () => {
  const saved = process.env.GOVERN_BIN;
  try {
    delete process.env.GOVERN_BIN;
    assert.equal(unitGovern("/src/super-tools/bin/govern"), "/src/super-tools/bin/govern");
    process.env.GOVERN_BIN = "/usr/local/bin/govern";
    assert.equal(unitGovern("/opt/govern/releases/govern-0.2.0/bin/govern"), "/usr/local/bin/govern");
    process.env.GOVERN_BIN = "govern";
    assert.equal(unitGovern("/src/super-tools/bin/govern"), "/src/super-tools/bin/govern");
  } finally {
    if (saved === undefined) delete process.env.GOVERN_BIN; else process.env.GOVERN_BIN = saved;
  }
});

test("WorkingDirectory is an unquoted absolute path with literal percent specifiers", () => {
  for (const workspace of ["/home/pals/src/worskpace", "/work space/repo", "/work/%repo"])
    for (const [name, text] of Object.entries(serviceUnits("/bin/true", workspace, "/bin"))) {
      if (!name.endsWith(".service")) continue;
      assert.equal(text.split("\n").find(line => line.startsWith("WorkingDirectory=")),
        `WorkingDirectory=${workspace.replaceAll("%", "%%")}`);
    }
});

test("service generation refuses invalid working directories with a typed error", () => {
  for (const workspace of ["relative", "", "~/work", "/work\nInjected=yes", "/work\rInjected=yes", "/work\0repo"])
    assert.throws(() => serviceUnits("/bin/true", workspace, "/bin"), GovernError);
});

test("installer and CLI write private user units only, print instructions, and require configured channel", { skip: SYSTEMD_ONLY }, async t => {
  const e = makeEnv("slack-service space %repo"), before = process.env, output: string[] = [];
  process.env = childEnv(e); process.env.SLACK_BOT_TOKEN = "never-copy-this-secret";
  t.mock.method(process.stdout, "write", (s: string) => { output.push(s); return true; });
  try {
    process.env = childEnv(makeEnv("slack-service-missing"));
    assert.throws(() => installServices(), /slack/);
    process.env = childEnv(e); process.env.SLACK_BOT_TOKEN = "never-copy-this-secret";
    setConfig(e, { slack: { team: "T1", channel: "C1", inbox: "generated/slack" } });
    const sub = commands[0]!.subs!["install-service"]!;
    await sub.run!(parseArgs([], sub.flags ?? {}, "slack install-service"));
    const dir = join(e.env.XDG_CONFIG_HOME!, "systemd/user");
    for (const name of ["listen.service", "notify.service", "digest.service", "digest.timer"]) {
      const path = join(dir, `govern-slack-${name}`), text = readFileSync(path, "utf8");
      assert.equal(statSync(path).mode & 0o777, 0o600); assert.ok(!text.includes("never-copy-this-secret"));
      if (name.endsWith(".service")) assert.ok(text.split("\n").includes(`WorkingDirectory=${e.root.replaceAll("%", "%%")}`));
    }
    assert.match(output.join(""), /systemctl --user daemon-reload/);
    assert.match(output.join(""), /enable --now govern-slack-listen.service govern-slack-notify.service govern-slack-digest.timer/);
  } finally { process.env = before; }
});

const argsOf = (plist: string) => [...plist.split("<key>ProgramArguments</key>")[1]!.split("</array>")[0]!.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]);

test("on macOS the Slack services are launchd agents: listen and notify kept alive, the digest once a day", () => {
  const agents = serviceAgents("/opt/Program Files/govern", "/work/a&b", "/opt/homebrew/bin:/usr/bin", "/work/a&b/slack");
  assert.deepEqual(Object.keys(agents), ["dev.govern.slack-listen", "dev.govern.slack-notify", "dev.govern.slack-digest"]);
  assert.deepEqual(argsOf(agents["dev.govern.slack-listen"]!), ["/opt/Program Files/govern", "slack", "listen", "--loop", "--interval", "60"]);
  assert.deepEqual(argsOf(agents["dev.govern.slack-notify"]!), ["/opt/Program Files/govern", "slack", "notify", "--loop", "--interval", "30"]);
  for (const loop of ["listen", "notify"]) {
    const plist = agents[`dev.govern.slack-${loop}`]!;
    assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key><false\/>/);
    assert.ok(plist.includes(`<key>StandardOutPath</key><string>/work/a&amp;b/slack/${loop}.log</string>`));
    assert.ok(plist.includes("<key>GOVERN_REPO</key><string>/work/a&amp;b</string>"));
    assert.doesNotMatch(plist, /StartCalendarInterval/);
  }
  const digest = agents["dev.govern.slack-digest"]!;
  assert.deepEqual(argsOf(digest), ["/opt/Program Files/govern", "slack", "digest"]);
  assert.match(digest, /<key>StartCalendarInterval<\/key>\s*<dict>\s*<key>Hour<\/key><integer>0<\/integer>\s*<key>Minute<\/key><integer>0<\/integer>/);
  assert.doesNotMatch(digest, /KeepAlive|RunAtLoad/, "a daily job is not kept alive or started at login");
  for (const plist of Object.values(agents)) assert.equal((plist.match(/<dict>/g) ?? []).length, (plist.match(/<\/dict>/g) ?? []).length);
  assert.throws(() => agentPlist({ label: "x", argv: ["/bin/true"], workingDirectory: "/", env: [], log: "/tmp/x", daily: { hour: 24, minute: 0 } }), /from 0 to 23/);
});

test("the drive loop as a service: a systemd user unit restarted on failure, and a launchd agent with the same command", () => {
  const unit = driveUnit("/opt/a$b/govern", "/work/%repo", "/usr/bin", 45, ["lane-1"]);
  assert.match(unit, /^ExecStart="\/opt\/a\$\$b\/govern" "drive" "--loop" "--interval" "45" "--lane" "lane-1"$/m);
  assert.match(unit, /^WorkingDirectory=\/work\/%%repo$/m);
  assert.match(unit, /^Environment="GOVERN_REPO=\/work\/%%repo"$/m);
  assert.match(unit, /^Restart=on-failure$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
  assert.throws(() => driveUnit("/bin/govern", "relative", "/bin", 30), GovernError);
  const plist = driveAgent("/opt/govern", "/work", "/usr/bin", 30, [], "/work/state");
  assert.deepEqual(argsOf(plist), ["/opt/govern", "drive", "--loop", "--interval", "30"]);
  assert.match(plist, /<key>Label<\/key><string>dev\.govern\.drive<\/string>/);
  assert.ok(plist.includes("<key>StandardErrorPath</key><string>/work/state/drive/drive.log</string>"));
  assert.match(plist, /<key>KeepAlive<\/key>/);
});
