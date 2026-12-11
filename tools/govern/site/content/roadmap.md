---
title: Roadmap
description: Unreleased work and the documented limits of current features.
nav: 5
---

This page points to unreleased work and lists the documented limits of current features. These items carry no delivery promise; the changelog and the manuals define the status.

## Unreleased

Changes merged since the last release are listed in the `[Unreleased]` section of govern's `CHANGELOG.md` (in the repository at `tools/govern/CHANGELOG.md`), under Added, Changed and Fixed. Each release moves them into a dated section of their own.

## Iteration support

**Gap — `docs/ITERATION.md`, limits of current iteration support.** The document describes implemented capabilities and their limits, rather than a future schedule:

- Bounded repeat routes replay one stage or a scoped body. The first execution counts toward the limit. Repeats clear decisions inside the body and increment generations; uncertain checks and unfinished children block repetition.
- Conditional parallel branches select all matches once and persist the selection. The join waits for selected predecessors. Branches currently route directly to their join; multi-step branches can use subprocesses.
- Flat typed collections can create one child case per item. Required item limits and concurrency bounds constrain unfinished cases. Inputs freeze, children share a pinned definition, and outputs preserve input order. Nested arrays and object items are absent.

These definitions use `govern advance`, `govern data`, `govern subprocess` and `govern tick --advance`. They do not imply a background scheduler.

## Extensions

Peer, center, remote, decide, conversation, business and slack are extensions: a workspace turns each one on with `govern ext enable NAME`, and a fresh workspace enables none. Their commands are in the [command reference](/docs/commands/).
