# Engines: Antigravity (agy)

What govern relies on when it runs Google's Antigravity CLI (`agy`) as an engine, and how each point was established. A
later agy release can change any of it: rerun `govern caps --check antigravity-read` and `antigravity-write` after an
update, and repeat the probes below when a check fails. Grok's record is in REFERENCE.md (Capabilities and profiles).

Probed on 2026-12-11 with agy 1.5.28 on Linux, signed in with a Google account. The captured output that the tests
replay is in `test/fixtures/antigravity/`, with paths and ids replaced.

## How govern calls it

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

## The seal

Without rules, a headless run wrote a file and ran `touch` through its shell: `-p` does not mean read-only. The seal
has five parts.

1. **A private `HOME`.** The user's `~/.gemini` (settings, permission grants, hooks, MCP servers, plugins, skills,
   `GEMINI.md`) is not found. The login is not in HOME: `agy login --status` reports signed in with an empty HOME and
   without `DBUS_SESSION_BUS_ADDRESS`; strace shows it reaching the session bus at `/run/user/UID/bus` (the OS keyring).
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

## Not closed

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

## Approvals and work segments

- An agy shell sets `ANTIGRAVITY_AGENT`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_TRAJECTORY_ID` and other
  `ANTIGRAVITY_*` variables (`env` run through its `run_command`). Any of the first three refuses an approval.
- A shell that removed the variables is still caught by its parents: govern refuses when any parent process is agy, by
  its name, its executable (`/proc/PID/exe`) or its command line. A live check from agy's `run_command`, with the
  variables unset, found the agy process (named `agy`) among the parents and was refused. An earlier probe saw the
  command run in its own PID namespace, whose PID 1 was the agy binary named `exe`: the executable check covers that.
- `govern work --engine antigravity` records `ANTIGRAVITY_CONVERSATION_ID` as the segment's session. `work --open` starts
  `agy -i "<first prompt>"`; agy takes no session id. `govern usage` does not read agy's conversation store yet, so an
  antigravity segment reports "not measured".

## Doctor

`agy --version` and `agy login --status` (exit 0 when signed in, 1 otherwise; added in 1.5.28). The status line names
the account, so the finding keeps only the sign-in method in parentheses. The fix is `agy login --no-browser`. The
status is asked with an empty private HOME, as a sealed run asks; a login that only the user's own HOME shows (no
keyring reachable) fails with its own message, since every dispatched run would.

## Rules for every engine

- **Every engine govern supports has its logo in the repository README.** An engine in `BUILTIN_RUNNERS`
  ([lib/queue.ts](../lib/queue.ts)) has its logo at `docs/engines/<engine>.svg`, shown in the Engines table of the
  [repository README](../../../README.md) with the engine's name and binary. Adding an engine adds its logo and its
  column; removing one removes both. A logo drawn in one dark colour also gets `<engine>-dark.svg` in white, which the
  README shows on GitHub's dark theme (`<picture>` with `prefers-color-scheme: dark`). `test/docdrift.test.ts` fails when
  the engines, the logo files and the README's logos differ.
- **Where the logos come from.** [LobeHub Icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg`
  1.107.0, MIT): `claude-color`, `codex-color`, `grok` and `antigravity-color`, with only their `width`, `height` and
  `style` removed and Grok's `currentColor` set to black (white in `grok-dark.svg`). The marks belong to their owners
  (Anthropic, OpenAI, xAI, Google); the README shows them only to say which CLIs govern runs.
