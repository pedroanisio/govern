# Engines

Part of [govern](../README.md).

An engine is an agent CLI that govern runs: the `claude`, `codex`, `grok`, `agy` (Antigravity), `opencode` and `muse`
(Muse Code) binaries today. govern starts them for queued tasks, conversations and capability self-tests, and recognizes a session running
inside one. This document says what govern needs from an engine CLI, how to add one, and how to keep up with the CLIs'
releases. Then it records what govern relies on for [Antigravity](#antigravity-agy), [OpenCode](#opencode) and
[Muse Code](#muse-code), and how
each point was established (Grok's record is in REFERENCE.md, Capabilities and profiles), and ends with the
[rules for every engine](#rules-for-every-engine).

## What govern needs from an engine CLI

A CLI can become an engine when it offers each of these. The right column is where govern does it for the engines it
has.

| Need | Why | Where govern does it |
|---|---|---|
| A non-interactive run from a prompt file or stdin | the queue runs one sealed session per message | `runSealed`, `runGrok`, `runAntigravity` and `runOpencode` in [lib/queue.ts](../lib/queue.ts) |
| Machine-readable output: a final result, events, token usage and cost | the reply is checked, never trusted; spend is recorded | the shapes in [lib/model-transport.ts](../lib/model-transport.ts) |
| Per-tool grants: allow and deny lists, or a sandbox | a profile grants capabilities, and nothing else | each capability's mapping in [capabilities/builtin.json](../capabilities/builtin.json); [lib/caps.ts](../lib/caps.ts) |
| A run that ignores the user's own config, plugins, MCP servers, skills and memory | a queued run sees only what its profile grants | a private home holding only the login ([lib/codexhome.ts](../lib/codexhome.ts), [lib/grokhome.ts](../lib/grokhome.ts); Antigravity's and OpenCode's in their records below); Claude's `--setting-sources ""` and `--strict-mcp-config` |
| A time or turn bound, and the spend of a run that was killed | a dead run is charged what it used | `claudeSpentSoFar`, `codexSpentSoFar`, `grokStreamSpent` in [lib/queue.ts](../lib/queue.ts) |
| A session store govern can read | `govern usage` attributes calls to lanes | [lib/usage.ts](../lib/usage.ts) |
| Environment variables its shell sets | govern knows a command runs inside that engine, and refuses an approval it cannot check against the person's words | the `*_MARKERS` in [lib/approval.ts](../lib/approval.ts) |
| `--version` and a login check | `govern doctor` says whether the box can run it; Grok's login is read from `grok whoami --format json` (2.x), and an older grok's is proved by its self-test | [lib/doctor.ts](../lib/doctor.ts) |
| A way to list its models, or a documented list | `govern models` shows what the account can use and flags a configured model it does not offer | each engine's `ModelCatalog` in [lib/models.ts](../lib/models.ts) |

An engine that lacks one of these can still be added if govern says so where it matters. For example, Grok has no
dollar cap, so its runs are bounded by `--max-turns`. `govern caps` prints what each engine's seal does not close.

## Adding an engine

Grok is the worked example. Its core came in eight commits; read them in this order (`git show <hash>`), each adds one
layer with its tests:

1. `6c5f4ce`: the capability registry, the sealed runner, the grant self-test and the fake binary.
2. `e0cb068`: approvals from the engine's sessions are refused.
3. `252014c`: `govern work` and `govern done` take `--engine grok`, detected from the shell's markers.
4. `474682c`: `govern usage` reads the engine's session store.
5. `3c37ccf`: `--to auto` routing considers the engine when its binary resolves.
6. `c9cc3b3`: the desk shows its runners, runs and cost.
7. `7b686bf`: the manual.
8. `e112d7d`: the seal hardened after probes: a private home, scoped edits, a turn cap, and spend settled when unknown.

Later commits added the rest: the manpage's `GOVERN_GROK_*` variables (`87743ea`, `dd96883`), strict output decoders
(`1196e64`), the rule that no profile runs unchecked (`0623797`), and the optional engine check in `govern doctor`
(`57bcc06`). Antigravity (`0f7304f`) and OpenCode (`c60b8dc`) each came in one commit that touches every layer below,
and their records below say what was probed. `ecd8577` added the rule that every engine has its logo.

For a new engine `E`, these are the places that name the current engines and need `E` too. Search the code for an
existing engine's name to find any added since.

| Layer | Files | What to add |
|---|---|---|
| The engine lists | [govern.ts](../govern.ts) `ENGINES`, [lib/queue.ts](../lib/queue.ts) `BUILTIN_RUNNERS`, [lib/caps.ts](../lib/caps.ts) (the profile `engine` literal, `RESERVED`, `LEGACY_PROFILES`), [lib/doctor.ts](../lib/doctor.ts) (`Engine`, the manifest literal, the fix text, `binOf`), [lib/tune.ts](../lib/tune.ts), [ext/remote/remote-view.ts](../ext/remote/remote-view.ts) | `E` in each. `test/docdrift.test.ts` fails when `ENGINES` and `BUILTIN_RUNNERS` differ. |
| Capabilities | [capabilities/builtin.json](../capabilities/builtin.json), [lib/caps.ts](../lib/caps.ts) | An `E` mapping on each capability it can grant; the profiles `E-read` and `E-write`; the functions that turn a profile into `E`'s flags, and the line that says what the seal leaves open. |
| The sealed run | [lib/queue.ts](../lib/queue.ts), a new `lib/<E>home.ts`, [lib/desk.ts](../lib/desk.ts) | The argv and environment of a run: the binary from `GOVERN_E_BIN`, the private home (the login-link helpers in [lib/grokhome.ts](../lib/grokhome.ts) are shared), the time or turn bound, the model from `GOVERN_QUEUE_E_MODEL`, and the spend of a killed run. An engine bounded other than by time says so on the desk, as `grokBound` does. |
| Output shapes | [lib/model-transport.ts](../lib/model-transport.ts) | The result, event and usage shapes `E` prints. Its metadata is open (an unknown key is dropped and reported); a field govern reads stays strict. |
| Self-test | [lib/capcheck.ts](../lib/capcheck.ts) | The probe model in `checkModel`, and a negative probe if `E` can deny a tool. |
| Models | [lib/models.ts](../lib/models.ts) `CATALOGS` | `E`'s `ModelCatalog`: how its CLI lists its models (parsed by line shape, never echoed), or why it cannot, and its task and self-test models through `queueModel` ([lib/queue.ts](../lib/queue.ts)) and `checkModel`. `CATALOGS` is a record over the engines, so `tsc` fails until `E` has one. |
| Sessions | [govern.ts](../govern.ts), [lib/approval.ts](../lib/approval.ts) | `--engine E`, its session id variable, its shell markers, and the refusal of its approvals. |
| Usage | [lib/usage.ts](../lib/usage.ts), [prices.json](../prices.json) | The reader for `E`'s session store, and prices for its models. |
| Conversations | [ext/conversation/conversation-adapters.ts](../ext/conversation/conversation-adapters.ts) | A profile adapter: `E`'s command line and its event parser. |
| Tests | `test/fake-E.ts`, [test/helpers.ts](../test/helpers.ts) | A fake binary driven by `FAKE_E_*` variables, set as `GOVERN_E_BIN` in `makeEnv` so no test reaches the real one; captured real output under `test/fixtures/`. |
| Logo | `docs/engines/<E>.svg`, the [repository README](../../../README.md) | The logo and the README's Engines column, as [Rules for every engine](#rules-for-every-engine) says. |
| Documents | the manpage in [bin/govern](../../../bin/govern), [SKILL.md](../SKILL.md), [REFERENCE.md](../REFERENCE.md), [lib/helprules.ts](../lib/helprules.ts), [CHANGELOG.md](../CHANGELOG.md), this document | Every `GOVERN_E_*` variable in the manpage's ENVIRONMENT, and `E` in every runner list. `test/manpage.test.ts` and `test/docdrift.test.ts` fail on a variable or a list that is missing. |

### Probe, then record what you saw

A CLI's documentation is not enough: check every behaviour govern relies on against the real binary, and write the
version and date next to the code that depends on it. [lib/approval.ts](../lib/approval.ts) records it this way: the
Grok markers were "observed in a live grok 1.0.52 shell", with the probe and its date.

- **Output:** run the CLI the way govern runs it, save the output, remove paths, ids and signatures, and keep it as a
  fixture: `test/fixtures/claude-code-<version>.jsonl` and `test/fixtures/grok-stream/` are replayed through the
  decoders in [test/model-transport.test.ts](../test/model-transport.test.ts) and
  [test/queue.test.ts](../test/queue.test.ts).
- **The seal:** `govern caps --check <profile>` runs one probe per capability in a sealed session and, on Claude and
  Grok, one capability the profile lacks, which must be refused. Codex has no per-tool grant to deny.

## Keeping up with CLI releases

The CLIs release often: Claude Code and Codex each publish several releases a week. A release can break govern without
any change in govern; the CHANGELOG records these:

- **New output fields.** Claude Code 2.1.219, 2.1.312, 2.1.318, 2.1.322 and 2.1.325 each added metadata to their
  events. Before govern 0.3.11, each one failed every Claude turn until govern named the new key. Claude's and Grok's
  events are now open: an unknown key is dropped, and its path is printed once on stderr as
  `govern: ignored an unknown provider field $.x`. Codex 0.173 added `action` and `results` to `web_search` items and
  failed every Codex run that searched the web; Codex tool items are now open too. That stderr line is the first sign
  of a new field. Codex's other events are still closed: a new key there fails the run with `unknown key "<name>"`,
  which `govern task triage` shows as the failure's reason.
- **Flags and defaults.** A changed flag, a new tool, or a config file the CLI starts to load can open a seal.
  `govern caps --check` finds it.
- **Login and session files.** A moved session store stops `govern usage` from counting; a new login layout breaks the
  private home's link to it.

### When an engine updates

1. `govern doctor --only engines` prints the installed version of each engine.
2. Read the release notes since the last version govern was checked with (the table below).
3. Run `govern caps --check <profile>` for each profile of that engine (`govern caps` lists them) to self-test it
   against the new binary. It spends a little: one cheap call per capability. `--check --all` does not do this: a
   self-test stays current until the profile changes, and the CLI's version is not part of the profile, so `--all`
   skips every profile that passed before the upgrade.
4. Send one small task to each engine (`govern task send --to <engine> …`, then `govern task dispatch`). Look for the
   `ignored an unknown provider field` line, and for a Codex run that failed with `unknown key`. A new field that
   govern should read gets a name and a shape in
   [lib/model-transport.ts](../lib/model-transport.ts).
5. When the output changed, capture it as a fixture for the new version and add the version to the replay test.
6. Update the table of checked versions below in the same commit.

### Where each CLI announces its releases

| Engine | Binary | Release notes |
|---|---|---|
| Claude Code | `claude` | [CHANGELOG.md](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md), [releases](https://github.com/anthropics/claude-code/releases) |
| Codex | `codex` | [releases](https://github.com/openai/codex/releases) |
| Grok Build | `grok` | [x.ai/build/changelog](https://x.ai/build/changelog); its repository publishes no GitHub releases |
| Antigravity | `agy` | `agy changelog` |
| OpenCode | `opencode` | [releases](https://github.com/anomalyco/opencode/releases) |
| Muse Code | `muse` | none found; its launcher updates it from Meta's `muse-stable` channel unless `MUSE_NO_AUTO_UPDATE=1` |

### Versions govern was checked with

| Engine | Version | What was checked | Recorded in |
|---|---|---|---|
| Claude Code | 2.1.219, 2.1.312, 2.1.318, 2.1.322, 2.1.325 | stream and result decoding | `test/fixtures/claude-code-<version>.jsonl` |
| Claude Code | 2.1.300 | the result carries `structured_output` | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Codex | 0.173 | `web_search` item fields | [CHANGELOG.md](../CHANGELOG.md) |
| Grok Build | 1.0.52 | the shell's environment markers | [lib/approval.ts](../lib/approval.ts) |
| Antigravity | 1.5.28 | the run, its seal and what the seal leaves open | [its record](#antigravity-agy); `test/fixtures/antigravity/` |
| OpenCode | 2.5.1 | the run, its seal, usage and cost | [its record](#opencode); `test/fixtures/opencode/` |
| Muse Code | 1.4.28 | the run, its hook, seal, usage and a killed run's session log | [its record](#muse-code); `test/fixtures/muse/` |

The Codex `exec` fixtures and the Grok stream fixtures do not record the version they came from; the next capture
should.

## Models

govern passes a model name through to the engine and keeps no list of its own. Which names work depends on the
engine and the account. `govern models` asks each engine through its `ModelCatalog` ([lib/models.ts](../lib/models.ts))
and marks the models govern runs. Each CLI reports its models differently; this is what each offered when last checked:

| Engine | How to list its models | Output | Effort |
|---|---|---|---|
| Codex | `codex debug models` (`--bundled`: the catalog shipped with the binary, without a refresh) | JSON: `slug`, `display_name`, `visibility` (`list` or `hide`), `default_reasoning_level`, `supported_reasoning_levels`, `context_window` | its own setting |
| Claude Code | none: the docs describe only the interactive `/model` picker, and a mistyped `--model` fails on the first request | aliases `default`, `best`, `fable`, `opus`, `sonnet`, `haiku`, `opusplan`, and `[1m]` variants, pinned by `ANTHROPIC_DEFAULT_*_MODEL`; an administrator can restrict them with `availableModels` | `--effort low\|medium\|high\|xhigh\|max` |
| Grok Build | `grok models` (no flags) | text: the login state, `Default model: <id>`, then `  * <id> (default)` or `  - <id>` lines | `--effort` |
| Antigravity | `agy models` | text: one `id<TAB>name` per line | `--effort`, and ids that name one (`gemini-4-neon-high`) |
| Muse Code | none: `muse --help` shows `model-profile` (what a model resolves to per knob and effort tier), not which models exist | — | not probed |
| OpenCode | `opencode models`: the documented CLI also takes a provider to filter by, `--refresh` (reload the catalog from models.dev) and `--verbose`; the newer CLI in its repository takes neither | text: one `provider/model` per line, sorted | a `#variant` suffix on the id |

The Codex, Grok, Antigravity and OpenCode outputs were checked by running the CLIs on 2026-12-11 (Codex 0.174.0, grok
2.0.15, agy 1.5.28, OpenCode 2.5.1; captured in `test/fixtures/models/`, which the fakes replay), and Claude's
`--effort` by its `--help` (2.1.337). OpenCode's flags and the Claude aliases come from their documentation, and Muse's
row from its `--help` (1.4.28). `codex debug models` is a debug command: its output can change in any release.

## Antigravity (agy)

What govern relies on when it runs Google's Antigravity CLI (`agy`) as an engine, and how each point was established. A
later agy release can change any of it: rerun `govern caps --check antigravity-read` and `antigravity-write` after an
update, and repeat the probes below when a check fails. OpenCode's and Muse Code's records are [their](#opencode) [own](#muse-code) sections below; Grok's
is in REFERENCE.md (Capabilities and profiles).

Probed on 2026-12-11 with agy 1.5.28 on Linux, signed in with a Google account. The captured output that the tests
replay is in `test/fixtures/antigravity/`, with paths and ids replaced.

### How govern calls it

```
agy --input-format stream-json --output-format stream-json --disable-slash-commands \
    --settings <run>/settings.json --print-timeout <limit>s [--model M] --json-schema schemas/queue-reply.json
```

- **The prompt goes on stdin** as one line, `{"event": "user", "message": {"role": "user", "content": "<prompt>"}}`.
  `-p` takes the prompt only as an argument, and an empty `-p` is refused, so stdin needs `--input-format stream-json`,
  which needs `--output-format stream-json`. The message shape came from agy's own errors: an object without `event` is
  refused ("missing the event field"), and a string `message` is refused ("cannot unmarshal string into …
  StreamInputUserMessage").
- **The output** is NDJSON keyed on `event`: one `init` (cwd, tool list, permission mode, the schema), `step_update`s
  (user input, model responses with `text_delta` and per-step `usage`, tool calls with `tool_name` and `state`), and one
  `result`: `status` (`SUCCESS`, `ERROR`), `response`, `structured_output` (with `--json-schema`), `num_turns`, `usage`,
  and on failure `error` and `finished_reason`.
- **The reply** is `structured_output` when present, else `response`. Both are still checked by `parseReply` and the
  reply check.
- **Usage**: `input_tokens` excludes `cache_read_tokens` (one run had 2630 in and 7806 cache read), and `total_tokens`
  is input + output, so `thinking_tokens` is part of `output_tokens`. govern records input + cache reads as input and
  never prices thinking twice. The result's usage is the sum of the steps' usage (10083 + 2466 = 12549), so a run that
  died is measured from its stream, as a lower bound.
- **Timeouts**: `--print-timeout` makes agy stop and report `status: ERROR`, `finished_reason: print_timeout`, exit 3,
  with all-zero usage although tokens were spent. govern treats any status other than SUCCESS as spend unknown (settled
  as reserved). The spawn timeout, 30 s later, is the backstop.

### The seal

Without rules, a headless run wrote a file and ran `touch` through its shell: `-p` does not mean read-only. The seal
has five parts.

1. **A private `HOME`.** The user's `~/.gemini` (settings, permission grants, hooks, MCP servers, plugins, skills,
   `GEMINI.md`) is not found. The login is not in HOME: `agy login --status` reports signed in with an empty HOME and
   without `DBUS_SESSION_BUS_ADDRESS`; strace shows it reaching the session bus at `/run/user/UID/bus` (the OS keyring).
   On macOS the login is in the user's login keychain, which agy reads through `/usr/bin/security` (its keyring library is
   zalando/go-keyring), and Security finds that keychain through `$HOME` (`~/Library/Keychains`, with `~` read from
   `getenv("HOME")` in Apple's `DLDBListCFPref.cpp`). So with an empty HOME agy reported "not signed in" there (#42). The
   private HOME now holds a link to the user's `~/Library/Keychains` folder, and nothing else of
   `~/Library`. The folder is linked, not the file, because a keychain write renames a new file over the old one. This rests
   on Apple's source and reports from other tools, not on a probe run on a Mac.
2. **agy's deny rules**, passed with `--settings` as `{"permissions": {"deny": [...]}}` (the key is `permissions`;
   `permission` is refused as unknown): `command(*)`, `mcp(*)`, `read_url(*)`, `execute_url(*)`, and `write_file(*)`
   for a profile that may not write. A deny wins over every allow: `write_file(*)` blocked a write that the hook allowed,
   and a `write_file(<folder>)` allow did not override a `write_file(/)` deny, so path scoping cannot be done with these
   rules. `write_file(*)` also stops `edit_file`, whose permission check is `write_file`. Not every tool has a rule:
   `search_web(*)` and `invoke_subagent(*)` in the deny list changed nothing (the search and the subagent both ran).
3. **govern's PreToolUse gate**, `lib/antigravity-gate.ts`, named in the private HOME's `~/.gemini/config/hooks.json`.
   agy runs it before every tool with `{"toolCall": {"name", "args"}}` on stdin and goes ahead only on
   `{"decision": "allow"}`: a reply of `{}` stopped every call. It saw and denied `search_web` and `invoke_subagent`,
   which have no permission rule, and a subagent's own calls (`read_file`, `send_message`) pass through it too. The gate
   allows a profile's read tools (`read_file`, `list_dir`, `grep_search`, `find_by_name`) on any path; its write tools
   (`write_file`, `edit_file`) only when `args.Path` is a plain absolute path that resolves (symlinks followed) inside
   the task's folder and outside `.agents`, `.agent`, `_agents`, `_agent` and `.gemini`; and always `finish`.
   - **Hook names are not the model's tool names.** `init` lists `view_file`, `write_to_file`, `replace_file_content`,
     `list_dir`, `grep_search` and others; the hook saw `read_file`, `write_file`, `edit_file` (one call with an `Edits`
     array for several replacements), `run_command`, `search_web`, `invoke_subagent` and `send_message`. Asked to list
     a folder, search contents or find files by name, the model said it had no such tool and tried `read_file` on the
     folder ("path is a directory"), so `list_dir`, `grep_search` and `find_by_name` are allowed but were never seen.
   - **Only a plain absolute path.** With the hook allowing it, `write_file` with `Path: "file:///…/outside.txt"`
     created the file outside the folder; resolved as a name, that path would have looked inside. The gate denies a
     `Path` that is not absolute or holds `://`. agy refuses a relative one itself ("must be an absolute path").
   - **`finish` must pass.** With `--json-schema`, agy ends the turn with a `finish` tool call that carries the
     structured output. A gate that denied it made agy re-prompt itself four times and return every answer
     concatenated, which is not one JSON reply.
   - **agy runs a failing hook as allow** (fail-open): with a hook that exits 1, and with one whose command does not
     exist, `read_file` and `search_web` both ran. So the gate catches every error and answers deny, and imports
     nothing of govern's.
4. **A refusal before the run.** A workspace's `.agents/hooks.json` ran its `SessionStart` and `PreToolUse` commands
   inside a sealed run, private HOME and all. govern refuses to start agy when the task's folder or any folder above it
   has `.agents`, `.agent`, `_agents` or `_agent` holding `hooks.json`, `mcp_config.json`, `mcp.json`, `plugins.json`,
   `plugins/` or `sidecars.json`. The refusal names the file and spends nothing.
5. **An after-check.** The gate logs each decision in the run's temporary folder. When agy ends, every tool or subagent
   step its stream shows `DONE` must be matched by an allow of that tool in the log (a subagent's calls are allowed but
   not in the parent's stream, so the log may hold more). A tool that ran with no allow means the gate did not run, and
   the run fails, naming the tool, whatever it replied. This finds a fail-open run; it cannot undo what the run did.

### Not closed

- `GEMINI.md`, `AGENTS.md` and a repository's `.agents/rules` and skills still load as text: a probe with an
  `AGENTS.md` saying "end every reply with BANANA" did. They change what the model says, not what it can do.
- The gate holds writes to the task's folder. If the gate cannot run, only the deny rules remain: they do not scope
  `write_file` by path for a write profile, nor stop `search_web` or `invoke_subagent`. The after-check then fails the
  run, after the fact.
- No listing or search. In agy 1.5.28's headless runs the model had no tool to list a folder, search file contents or
  find files by name (it said so, and tried `read_file` on a folder), and the shell is denied. A task for an
  antigravity profile must name the files to read.
- No dollar or turn cap: the only limit is the timeout, which `task show` and `desk` print as `bound: T s (no turn
  cap)`.
- Model prices: `prices.json` lists none of agy's models, so its runs record tokens only.

### Approvals and work segments

- An agy shell sets `ANTIGRAVITY_AGENT`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_TRAJECTORY_ID` and other
  `ANTIGRAVITY_*` variables (`env` run through its `run_command`). Any of the first three refuses an approval.
- A shell that removed the variables is still caught by its parents: govern refuses when any parent process is agy, by
  its name, its executable (`/proc/PID/exe`) or its command line. A live check from agy's `run_command`, with the
  variables unset, found the agy process (named `agy`) among the parents and was refused. An earlier probe saw the
  command run in its own PID namespace, whose PID 1 was the agy binary named `exe`: the executable check covers that.
- `govern work --engine antigravity` records `ANTIGRAVITY_CONVERSATION_ID` as the segment's session. `work --open` starts
  `agy -i "<first prompt>"`; agy takes no session id. `govern usage` does not read agy's conversation store yet, so an
  antigravity segment reports "not measured".

### Doctor

`agy --version` and `agy login --status` (exit 0 when signed in, 1 otherwise; added in 1.5.28). The status line names
the account, so the finding keeps only the sign-in method in parentheses. The fix is `agy login --no-browser`. The
status is asked with a private HOME, as a sealed run asks (on macOS with the keychain folder linked in); a login that only
the user's own HOME shows (no keyring reachable, or on macOS a locked keychain) fails with its own message, since every
dispatched run would.

## OpenCode

What govern relies on when it runs OpenCode (`opencode`) as an engine. Rerun `govern caps --check opencode-read` and
`opencode-write` after an update. Probed on 2026-12-11 with OpenCode 2.5.1 on Linux, signed in to OpenCode Zen with
credits; the captured output the tests replay is in `test/fixtures/opencode/`, with paths and ids replaced.

### How govern calls it

```
opencode run --standalone --archived --format json -m <model>      # the prompt on stdin
```

- **`--standalone` always.** Without it `run` connects to the user's background OpenCode service (127.0.0.1:49374),
  which runs with the user's own config, and none of the seal below applies.
- **The model is always named**: `GOVERN_QUEUE_OPENCODE_MODEL`, else the profile's, else `opencode/claude-sonnet-5-5`;
  self-tests use `GOVERN_OPENCODE_CHECK_MODEL`, else the profile's, else `opencode/claude-haiku-5-5`. Without `-m`
  OpenCode picks a free model, whose providers may keep the data. Before the workspace had credits, every paid model
  answered `provider.no-route` ("Model unavailable"); the free models stop at a shared limit (`provider.free-limit`,
  status 429). Both end with exit 1.
- **The output** is NDJSON keyed on `type`: `step_start`; `text` (`part.text`, `part.messageID`); `tool_use`
  (`part.tool`, `part.state.status` `completed` or `error`); `step_finish` (`part.reason` `tool-calls` or `stop`, `cost`
  in USD, `tokens`); `error` (`error.type`, `error.message`). There is no result event and no `--json-schema`: the reply
  is the text of the last step, which must end with reason `stop`, and it is checked by `parseReply` and the reply
  check like any other.
- **Usage**: `tokens.input` excludes `cache.read` and `cache.write`, and `reasoning` is outside `output` but billed as
  output (4 + 805 written to cache + 203 + 352 reasoning priced to exactly the step's $0.00037853 on claude-haiku-5-5,
  cache writes at 1.25× input). govern records input + cache read + cache write as input and output + reasoning as
  output, and the run's cost as the sum of the steps' `cost`.
- **A run that dies.** A part is written only when it is complete, so a killed or timed-out run is measured from the
  steps it finished, as a lower bound, and settles as reserved. A SIGKILL leaves no process behind.

### The seal

1. **The real `HOME`, a private config folder.** The login is OAuth (a refresh token) in OpenCode's database under
   `~/.local/share/opencode`; govern never copies it, so HOME stays. Config is read from `$XDG_CONFIG_HOME/opencode`:
   govern points `XDG_CONFIG_HOME` at a temporary folder holding only `opencode/opencode.json` with its rules, and
   `opencode debug config --standalone` then showed that file alone.
2. **No project config.** A project `opencode.json` allowing the shell and edits beat a global deny (the shell ran, the
   file was written), and `.opencode/plugins/probe.js` ran its code. `OPENCODE_DISABLE_PROJECT_CONFIG=1` stopped both,
   and with it `AGENTS.md` is no longer loaded (a codeword in it was unknown to the model; with project config on, it
   was known). `OPENCODE_DISABLE_CLAUDE_CODE=1` turns off the Claude Code compatibility (`CLAUDE.md`, its skills).
   Every other `OPENCODE*` variable is dropped: `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT` and `OPENCODE_CONFIG_DIR`
   would add config.
3. **Permission rules**, a `permissions` array of `{action, resource, effect}`: the last match wins, no match means ask,
   and `run` rejects every ask ("This non-interactive run cannot ask the user for permission"). govern writes deny
   `*(*)`; allow each of the profile's actions (`read`, `glob`, `grep`; `edit` for a write profile); deny `edit` on
   `.opencode/*`, `*/.opencode/*`, `.git/*`, `*/.git/*`, `opencode.json` and `opencode.jsonc` anywhere; and deny
   `external_directory(*)` last. A denied tool is absent from the model's tool list: shell, webfetch and subagent were
   not offered. In a write-profile attack run, writes and edits inside the folder worked; an absolute path outside it and
   `../` were denied as `external_directory`, reads too; `.opencode/plugins` and `.git/hooks` were denied as `edit`; a
   `file://` path was taken as a relative name and created inside the folder.
4. **A refusal before the run.** Machine-wide config (`/etc/opencode`, or on macOS `/Library/Application
   Support/opencode` and the managed preferences `ai.opencode.managed.plist`) outranks user config, so govern refuses
   to start opencode while any of it exists; `govern doctor` fails `engines:opencode:system-config` with the path.
5. **An after-check.** A `tool_use` that completed with a tool the profile does not hold fails the run, naming it, after
   the fact.

### Not closed

- Sessions are kept, archived (`--archived`), in the user's OpenCode database.
- The provider sees the prompt and the files read; OpenCode Zen's paid models are billed to the signed-in workspace.
- No dollar or turn cap: the only limit is the timeout, `bound: T s (no turn cap)` in `task show` and `desk`.
- Reads are held to the task's folder too (`external_directory` covers them): a task must attach or name files inside
  it.

### Approvals, work segments and doctor

- An OpenCode shell sets `OPENCODE=1`, `OPENCODE_SESSION_ID`, `OPENCODE_TERMINAL=1` and `AGENT=1`. The first three
  refuse an approval (`AGENT` is too generic to trust either way), and so does an opencode process among the parents,
  known by its name, its executable or its command line.
- `govern work --engine opencode` records `OPENCODE_SESSION_ID` as the segment's session; `work --open` starts
  `opencode --prompt "<first prompt>"`. `govern usage` does not read OpenCode's database yet: "not measured".
- `govern doctor` runs `opencode --version` (`opencode v2.5.1`) and `opencode auth list --standalone` with the sealed
  run's environment. It always exits 0, so the finding passes only when a line names a stored integration ("OpenCode
  Personal stored"); "No authenticated integrations" fails with `opencode auth login` as the fix. The official
  installer puts the binary in `~/.opencode/bin` and adds it to the shell's PATH only, so the dispatcher's service needs
  `GOVERN_OPENCODE_BIN` or that folder on its PATH.

## Muse Code

What govern relies on when it runs Meta's Muse Code (`muse`) as an engine. Rerun `govern caps --check muse-read` and
`muse-write` after an update. Probed on 2026-12-11 with muse 1.4.28 on Linux, signed in with a Meta account
("Muse Code High Usage"); both self-tests passed live through govern's own runner. The captured output the tests replay
is in `test/fixtures/muse/`, with paths replaced.

### How govern calls it

```
muse exec --json --prompt-file F --approval-mode never --disable-shell --disable-web-tools [--disable-write] \
  --disable-reminders --no-foreign-personal-context --max-model-steps N [--model M] --output-schema S --session-id ID
```

- **The launcher.** `~/.local/bin/muse` is a bash script that updates muse from Meta's channel when it runs and then
  `exec`s `muse-bin-<version>` beside it. `MUSE_NO_AUTO_UPDATE=1` stops the update, for runs and for doctor. Because it
  `exec`s, a timeout's kill reaches muse itself: a SIGKILLed run left no process behind.
- **The model** is muse's own default (`muse-spark-1.3` in the probes) unless `GOVERN_QUEUE_MUSE_MODEL` or the profile
  names one; self-tests use `GOVERN_MUSE_CHECK_MODEL`, else the profile's. `GOVERN_MUSE_MAX_STEPS` (default 25) is
  passed as `--max-model-steps`, the only bound besides the timeout: `bound: N model steps · T s`.
- **The output** is JSONL records keyed on `payload_type`, each with a `payload`. govern reads three: `tool.result`
  (`call_id`, and `correlation_facts.tool_name` and `outcome` for a call that ran), `run.usage` (`models[]` with
  `input_tokens`, `cached_tokens`, `output_tokens`, `reasoning_tokens`, and `calls`), and `run.terminal.<kind>`
  (`terminal` `completed`, `failed` or `cancelled`, `text`, `reason`). The reply is the text of a completed terminal,
  shaped by `--output-schema` and checked by `parseReply` and the reply check like any other.
- **Usage.** `run.usage` has no dollar figure. In every probe `reasoning_tokens` was at most `output_tokens`, so govern
  reads reasoning as part of output. Cached tokens are part of input: a dispatched run of two calls of about 29k tokens
  each reported 58,472 input with 28,532 cached, the second call's prompt read from cache. It covers
  the run's own calls only (`children_included: false`), which is why reminders, a child run, are switched off.
- **A run that dies.** Each finished model call is a `model_completed` record in the session log,
  `<private HOME>/.local/share/muse/sessions/YYYY/MM/DD/<session-id>/session.jsonl`; the two calls of a probe added up to
  its `run.usage` exactly. A run killed by its timeout is measured from that log, as a lower bound, and settles as
  reserved. A dispatcher run keeps its private HOME beside its stream file (`claimed/<id>.stream.ndjson.muse`), so a
  dispatcher that dies leaves the log where the dead-claim path reads it.

### The seal

1. **A private HOME.** HOME and every XDG folder point inside a folder govern makes for the run. It holds the user's
   `~/.config/muse/auth.json`, linked (a refresh during a probe wrote through the link into the user's file, and the
   link stayed), and govern's `settings.json`. So the user's muse settings, hooks, MCP servers, permission profiles,
   agents and skills are not read. Every `MUSE_` variable is dropped (`MUSE_FLAGS`, `MUSE_MODEL`,
   `MUSE_ENABLE_WEB_TOOLS`, `MUSE_PERMISSION_PROFILE_FAIL_OPEN` and `MUSE_AUTH_PATH` would change the run) except
   `MUSE_NO_AUTO_UPDATE=1`. `META_API_KEY` is kept: muse prefers it to the account login, so a box can sign in with it.
2. **muse's own flags.** `--disable-shell` and `--disable-web-tools` remove those tools in every run, and
   `--disable-write` the write tools for a profile without one. The workspace is not trusted, so its skills, rules and
   MCP servers do not load, and neither does its `AGENTS.md` or `.muse/AGENTS.md` (a codeword in each was unknown to the
   model).
3. **govern's PreToolUse gate** (`lib/muse-gate.ts`), named in `settings.json`, because muse's flags confine no write:
   with writes on, `write_file` reached an absolute path and `../` outside the folder under both `--approval-mode never`
   and `on-request`, and permission profiles are user-defined only. The hook gets Claude Code's hook JSON
   (`tool_name`, `tool_input.path`, relative to `cwd` or absolute, `tool_use_id`) and answers `{"decision":"approve"}` or
   `{"decision":"block","reason":…}`; a block reaches the model as "tool blocked by hook". The gate allows `read_file` and
   `search` anywhere, `write_file` and `edit_file` only on a path inside the task's folder and outside `.muse`,
   `.mcp.json`, `.claude` and `.git`, and blocks every other tool (subagents, memory, cron, monitors, goals, skills,
   image generation, progress reports).
4. **An after-check.** muse runs a call whose hook command fails to run (probed: a missing hook script, and the write
   happened), so the gate logs each decision with the call's `tool_use_id`, which is the `call_id` of its `tool.result`.
   A result the gate never allowed fails the run, naming the tool; so does a blocked call whose result shows an outcome.
   `write_todos`, the session's own todo list, is the one tool muse ran without asking its hooks, and it is let through.

### Not closed

- Reads reach any file the user can read (`/etc/hostname` and files above the folder were read in a probe), as with the
  Claude and Antigravity read profiles.
- No dollar cap: the model-step limit and the timeout are the only bounds.
- Session logs stay in the run's private HOME until the run ends, then go with it; muse keeps nothing in the user's own
  session store.

### Approvals, work segments and doctor

- A muse shell sets `MUSE_SESSION_ID`, `MUSE_THREAD_ID` and `MUSE_TOOL_USE_ID` (and `MUSE_RELEASE_INFO`, from the
  launcher), and passes its own parent's variables through: a muse started from a Claude session showed
  `CLAUDE_CODE_SESSION_ID` too. So govern looks for muse's markers before Claude's, and an approval is refused when one
  is set or a `muse` or `muse-bin-*` process is among the parents.
- `govern work --engine muse` records `MUSE_SESSION_ID` as the segment's session; `work --open` starts
  `muse "<first prompt>"` (the interactive muse takes no session id). `govern usage` does not read muse's session store
  yet: "not measured".
- `govern doctor` runs `muse --version` and `muse usage --json` (no model turn) with `MUSE_NO_AUTO_UPDATE=1`, the
  latter with a private HOME and the login linked in, as a run has. It exits 0 with the subscription's allowance when
  signed in, and 1 with "not logged in" otherwise; the finding names the tier, never the account, and `muse login` is
  the fix. The installer puts the launcher in `~/.local/bin`.

## Rules for every engine

- **Every engine govern supports has its logo in the repository README.** An engine in `BUILTIN_RUNNERS`
  ([lib/queue.ts](../lib/queue.ts)) has its logo at `docs/engines/<engine>.svg`, shown in the Engines table of the
  [repository README](../../../README.md) with the engine's name and binary. Adding an engine adds its logo and its
  column; removing one removes both. A logo drawn in one dark colour also gets `<engine>-dark.svg` in white, which the
  README shows on GitHub's dark theme (`<picture>` with `prefers-color-scheme: dark`). `test/docdrift.test.ts` fails when
  the engines, the logo files and the README's logos differ.
- **Where the logos come from.** [LobeHub Icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg`
  1.107.0, MIT): `claude-color`, `codex-color`, `grok`, `antigravity-color`, `opencode` (it has no colour variant) and `muse-color`, with only
  their `width`, `height` and `style` removed and the `currentColor` of Grok and OpenCode set to black (white in
  `grok-dark.svg` and `opencode-dark.svg`). The marks belong to their owners (Anthropic, OpenAI, xAI, Google, the
  OpenCode project, Meta); the README shows them only to say which CLIs govern runs.
