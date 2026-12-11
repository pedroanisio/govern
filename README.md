# govern

Run lanes of agent work through checked stages, with few tokens.

govern is a command-line tool for people who hand real work to AI agents: a video, a software change, an operations
case, any process. The agents plan, split and hand off the work among themselves. govern keeps the record of where each
piece stands and what it cost, and it holds the decisions that belong to a person until that person makes them.

## Why

Left alone, agent work turns into long conversations. The state is buried in a chat nobody else reads, agents spend
their tokens re-reading history and waiting on each other, approvals get relayed or assumed, and the bill arrives before
anyone sees where it went. govern is built on a few rules against that:

- **State lives in files, not conversations.** A lane's stage, decisions, approvals and jobs are in its `govern.json`.
  A session starts from a short brief instead of the history.
- **Code waits; models judge.** Long jobs run detached and `govern wait` blocks on them with no model in the loop.
  Messages between agents are dispatched by code, each in a fresh session.
- **Model output is untrusted until checked.** A stage moves on only when its check command passes.
- **Only a person's own words open a gate.** An approval records the owner's quote, and inside an agent session the
  quote is checked against what the person actually typed.
- **Cost is always visible.** Every work segment records its tokens and tool calls; `govern usage` reports them.

The longer case is in [docs/PURPOSE.md](tools/govern/docs/PURPOSE.md).

## A lane, end to end

A process is a JSON file naming its stages, each stage's exit condition, the command that checks it, and the gates the
owner holds. This one lives in a workspace's `.govern/processes/report.json`:

```json
{
  "version": 1,
  "name": "report",
  "description": "a written report: drafted, checked, approved by its owner",
  "stages": [
    { "name": "draft",   "exit": "report.md is written" },
    { "name": "check",   "exit": "report.md is not empty", "check": "nonempty", "requires": "check" },
    { "name": "publish", "exit": "the owner approved it and it is published" }
  ],
  "gates": [{ "name": "publish", "stage": "publish", "message": "publish the report?" }]
}
```

A lane is one run of it:

```console
$ govern init                                             # make this folder a workspace
$ govern new ops/q3-report --process report               # start a lane; prints its brief
$ govern cmd ops/q3-report nonempty -- test -s report.md  # the command the check stage runs
ops/q3-report: nonempty = test -s report.md
$ govern advance ops/q3-report --note "draft written"     # a stage without a check takes a note as evidence
ops/q3-report: draft → check
$ govern advance ops/q3-report                            # runs the check; report.md does not exist yet
govern: ops/q3-report: check nonempty failed (exit 1)
$ govern advance ops/q3-report                            # after writing report.md in the lane's folder
ops/q3-report: check → publish (check nonempty ok)
$ govern advance ops/q3-report --note "published"
govern: ops/q3-report: needs the owner's publish approval (govern approve ops/q3-report publish --quote "…")
$ govern approve ops/q3-report publish --quote "ship it"  # the owner, in their own words
ops/q3-report: publish approved
$ govern advance ops/q3-report --note "published"
ops/q3-report: publish was the last stage — lane finished
```

`govern brief ops/q3-report` then prints the whole history in a few lines, and `govern desk` shows every lane, the
owner's inbox, the queue and today's tokens on one screen. Built in are the `dev` and `ops` processes; a workspace adds
its own as JSON, and `govern process list` shows them all.

## Engines

govern runs agent work on these CLIs, each sealed to what its task's profile grants
([docs/ENGINES.md](tools/govern/docs/ENGINES.md)):

| <img src="tools/govern/docs/engines/claude.svg" alt="Claude Code" height="48"> | <img src="tools/govern/docs/engines/codex.svg" alt="Codex" height="48"> | <picture><source media="(prefers-color-scheme: dark)" srcset="tools/govern/docs/engines/grok-dark.svg"><img src="tools/govern/docs/engines/grok.svg" alt="Grok" height="48"></picture> | <img src="tools/govern/docs/engines/antigravity.svg" alt="Antigravity" height="48"> | <picture><source media="(prefers-color-scheme: dark)" srcset="tools/govern/docs/engines/opencode-dark.svg"><img src="tools/govern/docs/engines/opencode.svg" alt="OpenCode" height="48"></picture> | <img src="tools/govern/docs/engines/muse.svg" alt="Muse Code" height="48"> |
|:---:|:---:|:---:|:---:|:---:|:---:|
| Claude Code (`claude`) | Codex (`codex`) | Grok (`grok`) | Antigravity (`agy`) | OpenCode (`opencode`) | Muse Code (`muse`) |

## Install

govern needs Node 24 or newer and nothing from npm. Agent commands use the engines above that you already have, with
their own logins.

From a [release](https://github.com/pedroanisio/govern/releases) (tagged `govern-vX.Y.Z`), download the tarball and
`SHA256SUMS`, then:

```sh
sha256sum --check SHA256SUMS
tar -xzf govern-X.Y.Z.tar.gz
export PATH="$PWD/govern-X.Y.Z/bin:$PATH"
govern version
```

From a checkout, put [bin/](bin/) on your `PATH`, or run [bin/govern](bin/govern) directly. `govern --help` prints the
manual page.

To teach an agent to operate it, `govern install-skill` links govern's manual into the repository's
`.claude/skills/`. The agent reads [SKILL.md](tools/govern/SKILL.md) (`govern manual`) and looks up the rest in
[REFERENCE.md](tools/govern/REFERENCE.md) or with `govern help <command>`.

## Documentation

- [tools/govern/README.md](tools/govern/README.md): how govern works, and the index of every document.
- [docs/ARCHITECTURE.md](tools/govern/docs/ARCHITECTURE.md): actors, subsystems, state layout and the trade-offs.
- [docs/BUSINESS.md](tools/govern/docs/BUSINESS.md): routes, parallel stages, case data, human tasks and approval
  policies, for processes beyond a straight line.
- [ext/README.md](tools/govern/ext/README.md): the extensions: other hosts, a phone app, Slack, conversations and
  business workflows.
- [docs/DEVELOPING.md](tools/govern/docs/DEVELOPING.md): tests, coverage, releasing and the documentation conventions.
- [AGENTS.md](AGENTS.md): setup, checks and rules for a coding agent changing this repository.
- [CHANGELOG.md](tools/govern/CHANGELOG.md): what changed in each release.

## This repository

| Path | Holds |
|---|---|
| [bin/govern](bin/govern) | the launcher and the manual page |
| [tools/govern/](tools/govern/) | the code, tests, processes, extensions and documentation |

govern was developed inside the `super-tools` repository and moved here with its history, which is why it lives under
`tools/govern/`.

## License

[MIT](LICENSE)
