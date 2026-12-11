# Website content

Part of [govern](../../README.md).

These pages use the website Markdown contract. Paths in this table are relative to this folder; source documents are under `tools/govern/` unless otherwise noted. Comparison and press content belong to separate lanes.

| Page | Sources |
|---|---|
| `index.md` | `docs/PURPOSE.md`, `SKILL.md`, `REFERENCE.md` |
| `about.md` | `docs/PURPOSE.md`, `README.md`, `docs/ARCHITECTURE.md`, `REFERENCE.md` |
| `purpose.md` | `docs/PURPOSE.md`, preserving section order and meaning |
| `concepts.md` | `SKILL.md`, `REFERENCE.md`, `docs/ARCHITECTURE.md`, `processes/dev.json` |
| `roadmap.md` | `CHANGELOG.md` Unreleased section, `docs/ITERATION.md`, `ext/README.md` |
| `docs/index.md` | `README.md`, `SKILL.md`, `REFERENCE.md`, repository `bin/govern` manpage |
| `docs/getting-started.md` | `README.md`, `SKILL.md`, `REFERENCE.md`, `processes/dev.json`, repository `bin/govern` manpage |
| `docs/lanes-and-processes.md` | `REFERENCE.md`, `docs/ARCHITECTURE.md`, `processes/dev.json`, `processes/ops.json`, `examples/processes/video.json`, `examples/processes/video/MANUAL.md`, `docs/REMOTE.md` |
| `docs/queue.md` | `SKILL.md`, `REFERENCE.md`, repository `bin/govern` manpage, `schemas/queue-reply.json`, `capabilities/builtin.json` |
| `docs/commands.md` | Repository `bin/govern` MANPAGE synopsis, description, options and exit status |
| `docs/peers.md` | `docs/PEERS.md`, `REFERENCE.md` |
| `docs/remote.md` | `docs/REMOTE.md`, `REFERENCE.md` |
| `docs/business-processes.md` | `docs/BUSINESS.md`, `docs/LIFECYCLE.md`, `docs/ITERATION.md`, `REFERENCE.md`, `examples/purchase.json`, `examples/fulfillment.json`, `examples/supplier-review.json` |
| `docs/architecture.md` | `docs/ARCHITECTURE.md`, `README.md`, `docs/CONVERSATIONS.md`, `docs/LIFECYCLE.md` |

The manpage lives at repository `bin/govern`, not `tools/govern/bin/govern`. The command page keeps flags in a literal reference block so argument-choice pipes and placeholders retain their exact meaning. No external feature or compatibility claims were independently verified.

The README files are repository documentation, not website pages. Website links intentionally include `/comparison/`, `/press/` and the process-stage image, supplied by other lanes. Build validation requires those lanes to be merged.
