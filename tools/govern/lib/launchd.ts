// A launchd user agent (macOS): the counterpart of the systemd user units govern writes on Linux, so a loop survives a
// closed terminal and a reboot. One plist per service under ~/Library/LaunchAgents, loaded with launchctl bootstrap.
import { homedir } from "node:os";
import { join } from "node:path";
import { GovernError } from "./util.ts";

export interface Agent {
  /** The job's label and the plist's name, e.g. dev.govern.dispatch. */
  label: string;
  /** The program and its arguments, run as given (launchd runs no shell). */
  argv: string[];
  workingDirectory: string;
  env: [string, string][];
  /** Where stdout and stderr go (launchd keeps no journal). */
  log: string;
  /** A job run once a day at this local time (as a systemd timer's OnCalendar), instead of a loop kept alive. launchd runs a
   *  start missed while the Mac slept when it wakes, as Persistent=true does. */
  daily?: { hour: number; minute: number };
}

/** Text as XML character data: &, < and > escaped; a character XML 1.0 cannot carry is refused. */
const xml = (s: string): string => {
  if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(s)) throw new GovernError(`cannot write a control character into the launchd agent: ${JSON.stringify(s.slice(0, 40))}`, 1);
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
};
const str = (s: string) => `<string>${xml(s)}</string>`;
const int = (n: number, max: number): number => {
  if (!Number.isInteger(n) || n < 0 || n > max) throw new GovernError(`a launchd calendar value must be an integer from 0 to ${max}, got ${n}`, 1);
  return n;
};

/** The plist of a user agent that starts at login and is started again when it exits with a failure, 30 s apart at most
 *  (as Restart=on-failure, RestartSec=30); a clean exit (a stop) stays stopped. With `daily`, a job started once a day
 *  instead, and never kept alive. */
export function agentPlist(a: Agent): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`, `<dict>`,
    `  <key>Label</key>${str(a.label)}`,
    `  <key>ProgramArguments</key>`, `  <array>`, ...a.argv.map((x) => `    ${str(x)}`), `  </array>`,
    `  <key>WorkingDirectory</key>${str(a.workingDirectory)}`,
    `  <key>EnvironmentVariables</key>`, `  <dict>`, ...a.env.flatMap(([k, v]) => [`    <key>${xml(k)}</key>${str(v)}`]), `  </dict>`,
    ...(a.daily
      ? [`  <key>StartCalendarInterval</key>`, `  <dict>`, `    <key>Hour</key><integer>${int(a.daily.hour, 23)}</integer>`,
        `    <key>Minute</key><integer>${int(a.daily.minute, 59)}</integer>`, `  </dict>`]
      : [`  <key>RunAtLoad</key><true/>`, `  <key>KeepAlive</key>`, `  <dict>`, `    <key>SuccessfulExit</key><false/>`, `  </dict>`,
        `  <key>ThrottleInterval</key><integer>30</integer>`]),
    `  <key>StandardOutPath</key>${str(a.log)}`,
    `  <key>StandardErrorPath</key>${str(a.log)}`,
    `</dict>`, `</plist>`, "",
  ].join("\n");
}

/** Where a user agent's plist lives. */
export const agentFile = (label: string, home = homedir()): string => join(home, "Library", "LaunchAgents", `${label}.plist`);
/** How to load (or reload) a user agent: launchctl bootstrap, after booting out a loaded copy. */
export const loadHint = (file: string, label: string): string =>
  `load with: launchctl bootout gui/$(id -u)/${label} 2>/dev/null; launchctl bootstrap gui/$(id -u) ${file}`;
