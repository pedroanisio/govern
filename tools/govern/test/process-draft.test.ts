// A new process as a draft (govern process draft|adopt): anyone, an agent too, may propose one; it is kept only when it
// parses, no lane can start on it, and it comes into force on a person's decision.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeEnv, govern, write, jsonl } from "./helpers.ts";

const definition = (name = "triage") => ({
  version: 1, name, description: "A request read by an agent and answered on a reviewer's decision",
  fields: { request: { type: "string", required: true }, answer: { type: "string" } },
  people: { ana: { user: "ana", roles: ["reviewer"] } },
  stages: [
    { name: "read", exit: "The request is summed up", next: [{ to: ["review"] }] },
    { name: "review", exit: "A reviewer approved the answer", next: [{ to: ["send"] }] },
    { name: "send", exit: "The answer was sent", next: [] }
  ],
  gates: [{ name: "answer-approval", stage: "review", policy: { role: "reviewer", quorum: 1 } }]
});
const run = (e: ReturnType<typeof makeEnv>, args: string[], env: Record<string, string> = {}) => {
  const r = govern(e, args, env);
  return { code: r.code, out: `${r.out}${r.err}` };
};

test("a draft is kept once it parses, is no process until adopted, and a person's words put it into force", () => {
  const e = makeEnv("process-draft"), processes = join(e.root, "PALS-Notes", "processes");
  const file = write(join(e.root, "triage.json"), JSON.stringify(definition(), null, 2));

  assert.match(run(e, ["process", "draft"]).out, /no drafts/);
  const kept = run(e, ["process", "draft", "triage", "--file", file]);
  assert.equal(kept.code, 0, kept.out);
  assert.match(kept.out, /answer-approval/);
  assert.match(kept.out, /draft triage kept: not in force, and no lane can start on it/);
  assert.match(kept.out, /govern process adopt triage --quote/);
  assert.ok(existsSync(join(processes, "triage.draft.json")));

  // Not a process yet: it is not listed, and a lane cannot be started on it.
  assert.ok(!/^triage\b/m.test(run(e, ["process", "list"]).out));
  assert.match(run(e, ["process", "draft"]).out, /^triage\b.*\(draft\)$/m);
  assert.match(run(e, ["process", "draft", "triage"]).out, /draft: not in force/);
  const lane = run(e, ["new", "t1", "--process", "triage"]);
  assert.notEqual(lane.code, 0);
  assert.match(lane.out, /no process "triage"/);
  // Its diagram can be drawn before anyone adopts it.
  const svg = run(e, ["bpmn", "triage", "--static"]);
  assert.equal(svg.code, 0, svg.out);
  assert.match(svg.out, /<svg/);

  // What does not parse is not kept, and the refusal says where it is wrong.
  const broken = definition();
  broken.stages[0]!.next = [{ to: ["nowhere"] }];
  const bad = run(e, ["process", "draft", "broken", "--file", write(join(e.root, "broken.json"), JSON.stringify({ ...broken, name: "broken" }))]);
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /nowhere/);
  assert.equal(existsSync(join(processes, "broken.draft.json")), false);
  assert.match(run(e, ["process", "draft", "other", "--file", file]).out, /its name is "triage", not "other"/);
  assert.match(run(e, ["process", "draft", "dev", "--file", write(join(e.root, "dev.json"), JSON.stringify(definition("dev")))]).out,
    /a process "dev" is already in force: a draft is for a new process/);

  // Adoption is a person's: a conversation's model is refused, a terminal's words are recorded.
  assert.match(run(e, ["process", "adopt", "triage"]).out, /--quote is required/);
  const model = run(e, ["process", "adopt", "triage", "--quote", "adopt it"], { GOVERN_CONVERSATION_RUN: "run-1" });
  assert.notEqual(model.code, 0);
  assert.match(model.out, /cannot be verified/);
  assert.ok(existsSync(join(processes, "triage.draft.json")), "still a draft");
  const adopted = run(e, ["process", "adopt", "triage", "--quote", "pode adotar o processo de triagem"], { GOVERN_STATE: join(e.root, "state-dir") });
  assert.equal(adopted.code, 0, adopted.out);
  assert.match(adopted.out, /triage is in force/);
  assert.equal(existsSync(join(processes, "triage.draft.json")), false);
  assert.deepEqual(JSON.parse(readFileSync(join(processes, "triage.json"), "utf8")), definition());
  assert.match(run(e, ["process", "list"]).out, /^triage\b/m);
  assert.equal(run(e, ["new", "t1", "--process", "triage"]).code, 0);
  const rec = jsonl(join(e.root, "state-dir", "process-adoptions.jsonl")).at(-1);
  assert.ok(rec, "the adoption is recorded");
  assert.deepEqual([rec.process, rec.quote, rec.source.kind, rec.sha256.length], ["triage", "pode adotar o processo de triagem", "terminal", 64]);

  // Once in force it is changed as any process is, not drafted over; and a dropped draft is gone.
  assert.match(run(e, ["process", "draft", "triage", "--file", file]).out, /already in force/);
  const second = write(join(e.root, "intake.json"), JSON.stringify(definition("intake")));
  assert.equal(run(e, ["process", "draft", "intake", "--file", second]).code, 0);
  assert.match(run(e, ["process", "draft", "intake", "--rm"]).out, /draft intake dropped/);
  assert.match(run(e, ["process", "adopt", "intake", "--quote", "adopt it"]).out, /no draft "intake"/);
});
