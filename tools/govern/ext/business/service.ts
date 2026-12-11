// `govern drive --install-service`: the drive loop as a user service, so the stages a process gives to agents and commands
// keep moving after the terminal that started them is closed, and after a reboot. A systemd user unit on Linux, a launchd
// user agent on macOS; written only, never started: the operator starts it after stopping any drive loop already running.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repo, stateDir } from "../../lib/workspace.ts";
import { GovernError } from "../../lib/util.ts";
import { unitGovern, workingDirectory } from "../../lib/systemd.ts";
import { agentPlist, agentFile, loadHint } from "../../lib/launchd.ts";

/** The launchd label of the drive loop's user agent (macOS). */
export const DRIVE_LABEL = "dev.govern.drive";
/** The systemd user unit of the drive loop (Linux). */
export const DRIVE_UNIT = "govern-drive.service";

/** A value as one systemd word: double-quoted, `\\` and `"` escaped, `%` doubled, and `$` doubled in a command line. */
function word(value: string, command = false): string {
  if (/[\r\n\0]/.test(value)) throw new GovernError("cannot write a line break or NUL into a service unit", 1);
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
  return `"${command ? escaped.replaceAll("$", "$$$$") : escaped}"`;
}
/** The drive loop's argv after the govern binary. */
const driveArgs = (interval: number, lanes: string[]) => ["drive", "--loop", "--interval", String(interval), ...lanes.flatMap((l) => ["--lane", l])];
/** The environment the loop runs with: the PATH it was installed from (the engines and Node are found on it) and the workspace. */
const driveEnv = (workspace: string, path: string): [string, string][] => {
  const env: [string, string][] = [["PATH", path], ["GOVERN_REPO", workspace]];
  for (const k of ["GOVERN_STATE", "GOVERN_PROJECTS", "GOVERN_QUEUE"]) if (process.env[k]) env.push([k, process.env[k]!]);
  return env;
};

/** The drive loop as a systemd user unit, started again after a failure (exit 70: its Node binary is gone), 30 s apart. */
export function driveUnit(bin: string, workspace: string, path: string, interval: number, lanes: string[] = []): string {
  return ["[Unit]", "Description=govern drive (runs the agent and command stages of the workspace's lanes)", "", "[Service]",
    `WorkingDirectory=${workingDirectory(workspace)}`, `ExecStart=${[word(bin, true), ...driveArgs(interval, lanes).map((a) => word(a, true))].join(" ")}`,
    ...driveEnv(workspace, path).map(([k, v]) => `Environment=${word(`${k}=${v}`)}`), "Restart=on-failure", "RestartSec=30", "UMask=0077", "",
    "[Install]", "WantedBy=default.target", ""].join("\n");
}
/** The drive loop as a launchd user agent (macOS): the same command and variables, its output in <state>/drive/drive.log. */
export function driveAgent(bin: string, workspace: string, path: string, interval: number, lanes: string[] = [], state = stateDir()): string {
  return agentPlist({ label: DRIVE_LABEL, argv: [bin, ...driveArgs(interval, lanes)], workingDirectory: workspace,
    env: driveEnv(workspace, path), log: join(state, "drive", "drive.log") });
}

/** Write the service for this platform and say how to start it. */
export function installDriveService(interval: number, lanes: string[]): string {
  const bin = unitGovern(fileURLToPath(new URL("../../../../bin/govern", import.meta.url))), path = process.env.PATH ?? "";
  if (process.platform === "darwin") {
    const f = agentFile(DRIVE_LABEL);
    mkdirSync(dirname(f), { recursive: true });
    mkdirSync(join(stateDir(), "drive"), { recursive: true });
    writeFileSync(f, driveAgent(bin, repo(), path, interval, lanes), { mode: 0o600 }); chmodSync(f, 0o600);
    return `wrote ${f}\nStop any drive loop already running first.\n${loadHint(f, DRIVE_LABEL)}`;
  }
  const d = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user"), f = join(d, DRIVE_UNIT);
  mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(f, driveUnit(bin, repo(), path, interval, lanes), { mode: 0o600 }); chmodSync(f, 0o600);
  return `wrote ${f}\nStop any drive loop already running first.\nenable with: systemctl --user daemon-reload && systemctl --user enable --now ${DRIVE_UNIT}`;
}
