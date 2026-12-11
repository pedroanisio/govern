// The status listing shared by the terminal and configured channel commands.
import { approvalAuthority, laneSlugs, laneRows, ledgerFile, stagesOf, laneState, driftWarning, type Project } from "./project.ts";
import { processOf } from "./process.ts";
import { gateApproved } from "./business.ts";
import { readJsonl } from "./util.ts";

/** One gate of a lane in `govern status --json`: approved or not, and when, by whom and under whose delegation. */
export interface GateStatus { gate: string; approved: boolean; at?: string; by?: string; delegatedBy?: string }
/** One lane in `govern status --json`; a lane that could not be read is `{slug, error}` instead. */
export interface LaneStatus {
  slug: string; title: string; process: string; kind: string; stage: string; stageNumber: number; stages: string[];
  finished: boolean; approvals: GateStatus[];
  /** "finished", "ready", "blocked by …" or the freeze, as the text shows it; null when there is nothing to say. */
  state: string | null;
  /** The stages a business workflow has open, while it runs. */
  active?: string[];
  lastJob: { name: string; status: string } | null;
  /** The warning that the stage may be behind its work, or null. */
  drift: string | null;
}
export type LaneRow = LaneStatus | { slug: string; error: string };

/** A lane's status record and its line of text, from the same values. */
function laneStatus(s: string, p: Project): { row: LaneStatus; text: string } {
  const led = readJsonl(ledgerFile(s));
  const lastJob = led.filter((e) => e.kind === "job").pop();
  const pr = processOf(p), gates = pr.gates;
  const ap = gates.map((g) => (gateApproved(p, g) ? g.name.charAt(0).toUpperCase() : "·")).join("");
  const list = stagesOf(p);
  const state = laneState(p), drift = driftWarning(p, led);
  const parts = [`${s.padEnd(36)} ${p.kind.padEnd(5)} ${list.indexOf(p.stage) + 1}/${list.length} ${p.stage.padEnd(12)}`, gates.length ? `approvals ${ap}` : "",
    ...gates.flatMap((g) => { const a = p.approvals[g.name]; return a?.delegation && gateApproved(p, g) ? [`${g.name}${approvalAuthority(a)}`] : []; }),
    state, p.workflow && !p.finished ? `active ${p.workflow.active.join(', ')}` : '', lastJob ? `last job ${lastJob.name} ${lastJob.status}` : ""];
  const approvals = gates.map((g): GateStatus => {
    const a = p.approvals[g.name], ok = gateApproved(p, g);
    return { gate: g.name, approved: ok, ...(ok && a ? { at: a.at, ...(a.by ? { by: a.by } : {}), ...(a.delegation ? { delegatedBy: a.delegation.by } : {}) } : {}) };
  });
  const row: LaneStatus = {
    slug: s, title: p.title, process: pr.name, kind: p.kind, stage: p.stage, stageNumber: list.indexOf(p.stage) + 1, stages: list,
    finished: !!p.finished, approvals, state: state || null, ...(p.workflow && !p.finished ? { active: p.workflow.active } : {}),
    lastJob: lastJob ? { name: String(lastJob.name), status: String(lastJob.status) } : null, drift: drift ?? null,
  };
  return { row, text: parts.filter(Boolean).join("  ").trimEnd() + (drift ? `\n    ${drift}` : "") };
}

/** Every lane's status record (`govern status --json`), with how many could not be read. */
export function statusRows(): { rows: LaneRow[]; failed: number } {
  const slugs = laneSlugs();
  if (!slugs.length) return { rows: [], failed: 0 };
  return laneRows<LaneRow>(slugs, (s, p) => laneStatus(s, p).row, "", (slug, error) => ({ slug, error }));
}

/** The workspace lane status shared by CLI and channel views. */
export function status(): { text: string; failed: number; lanes: number } {
  const slugs = laneSlugs();
  if (!slugs.length) return { text: "nothing under govern yet (govern new <slug> --process NAME; govern process list shows the processes)", failed: 0, lanes: 0 };
  const { rows, failed } = laneRows(slugs, (s, p) => laneStatus(s, p).text);
  return { text: rows.join("\n"), failed, lanes: slugs.length };
}
