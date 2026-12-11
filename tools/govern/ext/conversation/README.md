# conversation extension

One of the [govern extensions](../README.md).

Command: `govern conversation` (`create`, `list`, `show`, `history`, `send`, `run`, `cancel`, `recover`, `context`, `events`,
`close`). Document: [CONVERSATIONS.md](../../docs/CONVERSATIONS.md).

It keeps persistent conversations: history, turns, runs, recovery of an interrupted run and context checkpoints. Enable it with
`govern ext enable conversation`.

- [index.ts](index.ts): the command.
- [manpage.ts](manpage.ts): the SYNOPSIS, OPTIONS and DESCRIPTION text `govern help conversation` prints.
- It loads `ext/conversation/conversation-cli.ts`, `ext/conversation/conversation-runtime.ts`, `ext/conversation/conversation-adapters.ts`, `ext/conversation/conversation-host.ts` and
  `ext/conversation/conversation-worker.ts`. The session store (`lib/conversation.ts`) stays in the core: `govern usage` reads it.
