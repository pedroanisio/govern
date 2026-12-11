// --json on the read commands an agent parses: status, brief, jobs, task list, usage and desk print the values their
// text shows, as JSON, and keep their exit codes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { makeEnv, govern, write } from "./helpers.ts";

const env = () => { const e = makeEnv(); e.env.GOVERN_QUEUE = join(e.root, "queue"); return e; };
const json = (e: ReturnType<typeof env>, args: string[]) => {
  const r = govern(e, [...args, "--json"]);
  return { ...r, value: JSON.parse(r.out) };
};

test("status --json lists every lane with its stage, gates, state and last job", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  govern(e, ["new", "ops/engine", "--process", "ops"]);
  govern(e, ["approve", "film", "script", "--quote", "ok"]);
  govern(e, ["cmd", "ops/engine", "hello", "--", "true"]);
  govern(e, ["run", "ops/engine", "hello"]);
  const r = json(e, ["status"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.value.map((l: { slug: string }) => l.slug), ["film", "ops/engine"]);
  const [film, ops] = r.value;
  assert.equal(film.title, "Film");
  assert.equal(film.stage, "plan");
  assert.equal(film.stageNumber, 1);
  assert.ok(film.stages.length > 1);
  assert.deepEqual(film.approvals.find((g: { gate: string }) => g.gate === "script"), { gate: "script", approved: true, at: film.approvals.find((g: { gate: string }) => g.gate === "script").at, by: "owner" });
  assert.equal(film.lastJob, null);
  assert.deepEqual(ops.approvals, []);
  assert.deepEqual(ops.lastJob, { name: "hello", status: "ok" });
  assert.equal(ops.drift, null);
});

test("status --json shows an unreadable lane as {slug, error} and still exits 1", () => {
  const e = env();
  govern(e, ["new", "ops/engine", "--process", "ops"]);
  govern(e, ["new", "ops/broken", "--process", "ops"]);
  write(join(e.projects, "ops", "broken", "govern.json"), "{ not json");
  const r = json(e, ["status"]);
  assert.equal(r.code, 1);
  const broken = r.value.find((l: { slug: string }) => l.slug === "ops/broken");
  assert.equal(typeof broken.error, "string");
  assert.equal(broken.stage, undefined);
  assert.equal(r.value.find((l: { slug: string }) => l.slug === "ops/engine").stage, "plan");
});

test("brief --json and status <slug> --json give the brief's facts as fields", () => {
  const e = env();
  govern(e, ["new", "ops/engine", "--process", "ops", "--title", "Engine releases"]);
  govern(e, ["cmd", "ops/engine", "hello", "--", "echo", "hi"]);
  govern(e, ["note", "ops/engine", "v0.5.0 waits for CI"]);
  const r = json(e, ["brief", "ops/engine"]);
  assert.equal(r.code, 0);
  assert.equal(r.value.slug, "ops/engine");
  assert.equal(r.value.title, "Engine releases");
  assert.equal(r.value.stage, "plan");
  assert.equal(r.value.finished, false);
  assert.deepEqual(r.value.commands, { hello: ["echo", "hi"] });
  assert.equal(r.value.decisions.at(-1).text, "v0.5.0 waits for CI");
  assert.equal(r.value.decisionsTotal, 1);
  assert.equal(typeof r.value.exit, "string");
  assert.deepEqual(json(e, ["status", "ops/engine"]).value, r.value);
  assert.match(govern(e, ["brief", "ops/engine"]).out, /^# ops\/engine — Engine releases/, "the text brief is unchanged");
});

test("jobs --json lists the lane's latest jobs with status, exit code and seconds", () => {
  const e = env();
  govern(e, ["new", "ops/engine", "--process", "ops"]);
  govern(e, ["cmd", "ops/engine", "good", "--", "true"]);
  govern(e, ["cmd", "ops/engine", "bad", "--", "false"]);
  govern(e, ["run", "ops/engine", "good"]);
  govern(e, ["run", "ops/engine", "bad"]);
  const r = json(e, ["jobs", "ops/engine"]);
  assert.equal(r.code, 0);
  assert.equal(r.value.length, 2);
  const good = r.value.find((j: { id: string }) => j.id.endsWith("-good")), bad = r.value.find((j: { id: string }) => j.id.endsWith("-bad"));
  assert.equal(good.status, "ok");
  assert.equal(good.exit, 0);
  assert.equal(typeof good.seconds, "number");
  assert.equal(good.resource, null);
  assert.equal(bad.status, "failed");
  assert.equal(bad.exit, 1);
});

test("task list --json lists the messages with their state and without their bodies, filtered as the text is", () => {
  const e = env();
  assert.deepEqual(json(e, ["task", "list"]).value, []);
  govern(e, ["task", "send", "--to", "codex", "--project", "film", "--task", "check", "--summary", "check the claims", "--body", "the long body"]);
  govern(e, ["task", "send", "--to", "claude", "--project", "ops", "--task", "fix", "--summary", "later"]);
  const all = json(e, ["task", "list"]).value;
  assert.equal(all.length, 2);
  assert.equal(all[0].state, "open");
  assert.equal(all[0].summary, "check the claims");
  assert.equal(all[0].to, "codex");
  assert.equal("body" in all[0], false);
  assert.deepEqual(json(e, ["task", "list", "--to", "claude"]).value.map((m: { summary: string }) => m.summary), ["later"]);
});

test("usage --json gives each lane's rows as numbers, with the target and the text sections that stay text", () => {
  const e = env();
  govern(e, ["new", "ops/engine", "--process", "ops"]);
  govern(e, ["cmd", "ops/engine", "good", "--", "true"]);
  govern(e, ["run", "ops/engine", "good"]);
  const r = json(e, ["usage", "ops/engine"]);
  assert.equal(r.code, 0);
  assert.deepEqual(Object.keys(r.value), ["lanes", "conversations", "allowances", "baseline", "target", "unattributed"]);
  const [lane] = r.value.lanes;
  assert.equal(lane.lane, "ops/engine");
  assert.deepEqual(lane.segments, []);
  assert.equal(lane.total.calls, 0);
  assert.equal(lane.total.behaviour.tools, 0);
  assert.ok(lane.machine.some((l: string) => l.startsWith("machine time")));
  assert.deepEqual(r.value.baseline, { mainMedianCtx: 468000, subagentMedianCtx: 202000, source: "test baseline" });
  assert.equal(typeof r.value.target.avgCtx, "number");
});

test("desk --json gives the lanes, the owner's inbox and the queue as fields", () => {
  const e = env();
  govern(e, ["new", "film", "--kind", "long", "--title", "Film"]);
  govern(e, ["note", "film", "script drafted"]);
  govern(e, ["task", "send", "--to", "owner", "--project", "film", "--task", "q", "--summary", "which title?"]);
  govern(e, ["task", "send", "--to", "codex", "--project", "film", "--task", "check", "--summary", "check the claims"]);
  const r = json(e, ["desk"]);
  assert.equal(r.code, 0);
  const [film] = r.value.lanes;
  assert.equal(film.slug, "film");
  assert.equal(film.nextGate, "script");
  assert.equal(film.allApproved, false);
  assert.equal(film.lastNote.text, "script drafted");
  assert.deepEqual(r.value.inbox.map((m: { summary: string }) => m.summary), ["which title?"]);
  assert.deepEqual(r.value.queue.runners.find((x: { name: string }) => x.name === "codex"), { name: "codex", waiting: 1, running: 0, limit: 1 });
  assert.equal(r.value.queue.failed, 0);
  assert.ok(Array.isArray(r.value.extensions));
  assert.match(govern(e, ["desk"]).out, /^LANES \(1\)/, "the text desk is unchanged");
});
