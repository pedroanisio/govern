# Developing govern

Part of [govern](../README.md).

How to check, test, measure and release govern, and how its documentation is laid out and kept in step with the code.

## Checks and tests

The CLI is TypeScript ([govern.ts](../govern.ts), [lib/](../lib/) and [ext/](../ext/README.md)). It runs directly under
Node 24 or later through type stripping, from the [bin/govern](../../../bin/govern) launcher. `tsc` is a dev dependency
used only for type checking.

From `tools/govern`:

```sh
npm ci                     # the dev dependencies: typescript and @types/node
npm run -s typecheck       # tsc -p tsconfig.json
npm test                   # every suite in test/, with node --test
npm run -s check           # what a push must pass: the type check, the suite under coverage, the package build
```

govern has no hosted CI: nothing runs on GitHub when you push. `npm run -s check` is the check, run on your machine before
you push to `main`; it stops at the first step that fails.

## Coverage

`npm run coverage` runs the same suite with V8 coverage inherited by child Node processes. It prints `govern.ts` and every
TypeScript source under `lib/`, `ext/`, `checks/` and `scripts/` (excluding tests and the `scripts/coverage.ts` driver,
which starts the measured run and so cannot be observed by it) sorted by branch percentage, with line percentages and
uncovered branch locations (`file:line`). The JSON has per-file `lines` and `branches` counts and percentages and
`uncoveredBranchLines` (1-based, deduplicated).

Aggregate branch counts enforce an 80% library floor (`lib/`, `ext/`, `checks/`) and a 60% CLI floor (`govern.ts`,
`scripts/`). The console and JSON `gate` report include class totals and floors. The command exits nonzero if the suite
fails, either floor is missed, profiles are unreadable, or sources are unobserved and measurement is incomplete. An
empty profile, left by a process killed before it wrote one, is listed and skipped, like a process that left none.

Branches are distinct non-root V8 block ranges within each function with `isBlockCoverage=true`; function-entry ranges
contribute to lines only. A block omitted by another profile inherits its innermost enclosing range's count, and
coverage in any process wins. Lines count nonblank source lines, covered when any nonblank span executes; nested
zero-count ranges override their parents within a profile. These are V8 blocks, rather than source-level decision
arms. Unobserved files have zero covered lines and a null branch percentage (printed as `unobserved`); observed files
without branch ranges report 100%.

Output defaults to `<repo-root>/var/out/govern/coverage`. Set `ST_VAR` to relocate it to
`$ST_VAR/out/govern/coverage`. Without `--json`, the report goes to `coverage.json` in that directory;
`npm run coverage -- --json /path/to/report.json` overrides only the report path. Each run keeps its raw profiles in a
fresh `v8-*` subdirectory of the output directory. Directories use mode 700 and files use mode 600. Profile collection
requires normal process exit; a forcibly killed process may leave no profile.

## Releasing

The release version lives in `package.json`. Bump its `version` field (and `package-lock.json`'s) and turn
`## [Unreleased]` in [CHANGELOG.md](../CHANGELOG.md) into a dated `## [X.Y.Z] - YYYY-MM-DD` section. Then, from
`tools/govern`:

```sh
npm ci
npm run -s check                                   # type check, suite under coverage, package build
git commit -m "chore(govern): release X.Y.Z" ...    # the version and changelog files, named
git tag -a govern-vX.Y.Z -m "govern X.Y.Z"
git push origin main && git push origin govern-vX.Y.Z
npm run release                                    # publishes the GitHub Release; -- --dry-run to see the command
```

`npm run release` ([scripts/release.ts](../scripts/release.ts)) is what a hosted release job would do, run on your
machine with your `gh` login. It refuses, publishing nothing, unless the working tree is clean, the checked-out commit
carries the annotated tag `govern-vX.Y.Z` for `package.json`'s version, origin has that tag on the same commit, and no
release of it exists yet. It then runs `npm run check` again, checks the tag against the version, writes that version's
changelog section as the notes (a missing or empty section stops it) and creates the release with the package and
`SHA256SUMS`.

The local build writes `generated/govern-package/govern-X.Y.Z.tar.gz` and `generated/govern-package/SHA256SUMS` at the
repository root. It packs tracked files only: a new file that is not added to git is not in the package. It excludes
tests, Android sources, installed dependencies, coverage output and ignored files. It sorts archive entries, fixes
ownership, and uses the last commit's timestamp (or `SOURCE_DATE_EPOCH` when set) for reproducible builds. Directories
use mode 700 and output files use mode 600. `npm run -s package -- --check govern-vX.Y.Z` checks a proposed tag before
building. Installing a release is in the [README](../README.md#install).

## Documentation

### Where a document goes

| Kind | Place | Read by |
|---|---|---|
| The core manual and the detailed rules | [SKILL.md](../SKILL.md), [REFERENCE.md](../REFERENCE.md) at the tool root | agents, through `govern manual` and the installed skill |
| One command's flags and rules | the command table in `govern.ts`, `lib/helprules.ts`, the `MANPAGE` in `bin/govern` and each extension's `manpage.ts` | `govern help <command>`, `govern --help` |
| A topic: a feature area, a protocol, a tutorial | `docs/NAME.md`, an upper-case name | people, and agents pointed at it by `govern help --topics` |
| A built-in process's manual | `processes/<name>/MANUAL.md`, named by the process's `manual` | `govern manual <name>` |
| What a folder holds | `README.md` in that folder | people browsing the tree |
| How to work on the repository | [AGENTS.md](../../../AGENTS.md) at the repository root; `CLAUDE.md` imports it | coding agents changing govern |
| What changed | [CHANGELOG.md](../CHANGELOG.md), Keep a Changelog | people; the release notes |
| The website | `site/content/`, its own Markdown contract ([site/README.md](../site/README.md)) | the published site |

A document in `docs/` describes govern as it is now; when the code changes, the document changes in the same commit. A
document that stops being maintained is removed, not marked: git keeps it. Dated records live apart and say what they
are: the changelog and the press release ([press/release.md](../press/release.md)).

### Conventions

- The first line after the title names where the document belongs: `Part of [govern](../README.md).`, or
  `One of the [govern extensions](../README.md).` in an extension's folder.
- Links are relative, to files that exist, and a `#anchor` names a heading of the target.
- A document carries no notice that it may be wrong: what it says is kept true by the tests below, and an agent
  follows it. `test/docindex.test.ts` fails on a "may be a hallucination" notice anywhere in the repository.
- Write the rule, not the history: "a stage with no check needs `--note`", not "since 0.3, a stage…".
- `SKILL.md` stays at most 9,000 bytes: it is read at the start of every session. Detail goes to `REFERENCE.md`, whose
  section headings are stable and listed at its top.
- `REFERENCE.md` puts each sentence of a long rule on its own line, indented to the item's text: Markdown renders it
  as one paragraph, and an agent's search or ranged read returns one rule instead of a whole section. No line is over
  1,000 characters.
- A new topic document is linked from the README's documentation index. An extension's document is also named in its
  `ext/<name>/index.ts` `docs`, in [lib/ext-registry.ts](../lib/ext-registry.ts), and in the manpage's SEE ALSO. A core
  topic goes in `TOPICS` in [lib/helprules.ts](../lib/helprules.ts).

### What the tests check

- `docindex.test.ts`: every document in `docs/`, at the tool root, each process manual and the Android README is linked
  from the README, and no Markdown file in the repository says it may be a hallucination.
- `manual-core.test.ts`: `SKILL.md`'s size and headings, `REFERENCE.md`'s section list and line length, and that no
  command or flag the old manual named is lost.
- `docdrift.test.ts`, `manpage.test.ts`, `commands.test.ts`: numbers, runner lists, flags, environment variables and
  example commands in `SKILL.md`, `REFERENCE.md` and the manpage match the code.
- `docsync-*.test.ts`: `docs/PEERS.md` and `docs/REMOTE.md` list exactly the HTTP routes the code serves, and
  `docs/BUSINESS.md` exactly the condition operators the schema accepts.
- `ext.test.ts`: `govern help --topics` and `govern manual --size` list an extension's documents only while it is enabled.
- `site-*.test.ts`: the website's Markdown, links and build.
