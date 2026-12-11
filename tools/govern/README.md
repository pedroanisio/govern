# govern

Runs lanes of agent work through checked stages, with few tokens. A lane can be a video, software, ops, or any other
process. Why it exists is in [docs/PURPOSE.md](docs/PURPOSE.md); how it is built is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## How it works

- **State.** A lane's state lives in its `govern.json`, under the workspace's projects folder: stage, decisions,
  approvals, commands and files. A session starts from `govern brief` instead of re-reading history.
- **Processes.** A lane follows a process: a JSON file naming the stages, each stage's exit condition and the command
  that checks it, and the owner's gates. The built-in processes are in [processes/](processes/): dev and ops. A workspace
  adds its own or overrides these; [examples/processes](examples/processes/README.md) has more to install. `govern bpmn <process|lane>` draws one.
- **Moving a lane.** `govern advance` moves a lane on only when the stage's check passes, no gate holds the stage, and
  no lane it depends on is behind.
- **Gates.** A gate opens only on the owner's recorded words (`govern approve … --quote`), or on the decision of a
  person the owner named with `govern delegate`.
- **Jobs and the queue.** Long jobs run detached with `govern run --bg`, and `govern wait` blocks on them with no model
  in the loop. The task queue (`govern task …`) carries messages between agents and hosts.
- **Workspaces.** A `.govern/` folder in the working directory or above it makes that folder a govern workspace.
  `govern init` creates one.
- **Extensions.** Peers, the phone, conversations, Slack and the business-workflow commands are
  [extensions](ext/README.md) a workspace turns on with `govern ext enable <name>`.

## Quick start

```sh
govern init                                    # make this folder a workspace
govern new ops/govern --process dev            # start a lane on the dev process
govern cmd ops/govern test -- node --test 'tools/govern/test/*.test.ts'
govern work ops/govern build                   # open a work segment, print the brief
govern advance ops/govern                      # runs the stage's check; moves on only when it passes
govern status                                  # list the lanes
govern help advance                            # one command's usage and flags
```

`govern version` (also `govern --version`) prints the installed version; `--json` prints `name` and `version`.

## Install

Releases are on GitHub, tagged `govern-vX.Y.Z`. Download the tarball and `SHA256SUMS` from the same release, then
verify and extract them in the download directory:

```sh
sha256sum --check SHA256SUMS
tar -xzf govern-X.Y.Z.tar.gz
export PATH="$PWD/govern-X.Y.Z/bin:$PATH"
govern version
```

Keep `bin` and `tools` together inside the extracted directory. The package needs Node 24 or newer and no npm
install. From a checkout, run the launcher [bin/govern](../../bin/govern) directly.

## Documentation

Every document below is linked from here; `test/docindex.test.ts` fails when one is not.

**Operating govern** (what an agent reads)

- [SKILL.md](SKILL.md): the short core manual (`govern manual`). It is installed as the agent skill by
  `govern install-skill`.
- [REFERENCE.md](REFERENCE.md): the detailed rules by section (`govern manual --full`). `govern help <command>` prints
  one command's rules, and `govern help --topics` lists the documents an agent can be pointed at.
- The manpage is the `MANPAGE` block in [bin/govern](../../bin/govern): `govern --help`.

**Concepts**

- [docs/PURPOSE.md](docs/PURPOSE.md): why govern exists, and what it is not.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): actors, subsystems, state layout, how a lane moves, and the trade-offs.

**Writing processes**

- [docs/BUSINESS.md](docs/BUSINESS.md): conditional routes, parallel stages, typed case data, human tasks, approval
  policies, agent and service stages, canaries and replay.
- [docs/ITERATION.md](docs/ITERATION.md): bounded loops, conditional fan-out and one subprocess per item.
- [docs/LIFECYCLE.md](docs/LIFECYCLE.md): deadlines and calendars, external events, retries and compensation,
  subprocesses and process revisions.
- [docs/CONNECTORS.md](docs/CONNECTORS.md): the contract for service commands that act on outside systems: idempotency
  key, probe, confirm, compensation, dry run and exit codes.
- [examples/processes](examples/processes/README.md): two processes a workspace installs to run them, with their
  manuals: [video](examples/processes/video/MANUAL.md) and [infographic](examples/processes/infographic/MANUAL.md)
  (`govern manual video` once installed).
- Complete examples: [examples/suporte](examples/suporte/README.md), an autonomous support process;
  [examples/pr-review](examples/pr-review/README.md), a pull request merged on a reviewer's decision in Slack;
  [examples/observabilidade](examples/observabilidade/README.md), a Grafana watch that posts insights to Slack.

**Running lanes and hosts**

- [docs/PORTABILITY.md](docs/PORTABILITY.md): `govern freeze`, `export`, `import` and `clone`, and the bundle format.
- [docs/BOX.md](docs/BOX.md): `govern doctor` and `govern onboard`: the box manifest and the probes that say whether a
  host can run its lanes, each failure with its fix.

**Extensions**

- [ext/README.md](ext/README.md): what an extension is, how a workspace enables one, and what each one brings.
- [docs/PEERS.md](docs/PEERS.md) (peer, center): other hosts, the mesh, `NAME@HOST` addressing and the command center.
- [docs/REMOTE.md](docs/REMOTE.md) (remote): the protocol that lets a paired phone follow lanes and approve gates with
  a signed confirmation. The Android app is in [android/](android/README.md).
- [docs/CONVERSATIONS.md](docs/CONVERSATIONS.md) (conversation): persistent sessions, adapters, context checkpoints and
  recovery.
- [docs/SLACK.md](docs/SLACK.md) (slack): decisions people make with buttons in Slack, verified by Slack's request
  signature, and reading, posting and chat.
- [docs/SLACK-TUTORIAL.md](docs/SLACK-TUTORIAL.md): set up a real Slack app and run a case's decisions through it.
- [docs/LEAD.md](docs/LEAD.md): `govern slack lead`, a workspace's Squad Lead driven from a Slack channel.
- [docs/TAYET.md](docs/TAYET.md): `govern slack` pointed at a Tayet workspace, and what a click proves there.
- The business extension's commands are documented in BUSINESS.md and LIFECYCLE.md, under "Writing processes".

**Working on govern**

- [docs/DEVELOPING.md](docs/DEVELOPING.md): type checks, tests, coverage, releasing, and how the documentation is laid
  out and checked. [AGENTS.md](../../AGENTS.md) is its short form for a coding agent.
- [docs/ENGINES.md](docs/ENGINES.md): what govern needs from an agent CLI, how to add an engine, how to keep up with the
  CLIs' releases and how each one lists its models; then the record of the Antigravity (agy), OpenCode and Muse Code engines (how
  govern calls each, its seal, what is not closed, and the probes each point rests on).
- [CHANGELOG.md](CHANGELOG.md): every release.
- [specs/](specs/0.5.0-channels.md): plans for releases not built yet. Each describes what is to be built, not govern
  as it is, and is removed once its rules are in the documents above. Now, for 0.5.0:
  [channels](specs/0.5.0-channels.md), [the admin keys and configuration API](specs/0.5.0-admin.md),
  [pause, redirect and resume a lane](specs/0.5.0-course.md), and
  [people, their accounts and their groups](specs/0.5.0-identity.md).
- [site/](site/README.md): the website generator and its content; [brand/](brand/BRAND.md): the mark and palette;
  [press/](press/README.md): the press release.

## Layout

| Path | Holds |
|---|---|
| [govern.ts](govern.ts), [lib/](lib/) | the CLI and the core. TypeScript, run by Node's type stripping |
| [ext/](ext/README.md) | the extensions: peer, center, remote, decide, conversation, business, slack |
| [processes/](processes/) | the built-in processes, with their manuals, prompts and setup |
| [checks/](checks/), [schemas/](schemas/), [capabilities/](capabilities/) | built-in reply checks, reply schemas, capability grants |
| [examples/](examples/) | example processes, connectors and complete setups |
| [docs/](docs/) | the documents listed above |
| [specs/](specs/0.5.0-channels.md) | plans for releases not built yet |
| [test/](test/) | the test suites |
| [scripts/](scripts/) | coverage, packaging and release notes |
| [site/](site/README.md), [brand/](brand/BRAND.md), [press/](press/README.md), [android/](android/README.md) | the website, brand images, press release, Android app |
