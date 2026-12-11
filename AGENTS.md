# Working on govern

For coding agents changing this repository. To operate govern rather than change it, read
[tools/govern/SKILL.md](tools/govern/SKILL.md) (`govern manual`).

## Setup

- Node 24 or newer. The launcher [bin/govern](bin/govern) refuses older versions, so check `node --version` first.
  If the Node on `PATH` is older, put a Node 24 `bin` folder ahead of it.
- Run everything below from `tools/govern/`. `npm ci` installs only the type-checking dependencies; govern itself
  needs no npm packages.
- The infographic example's tests run Python. Without its packages
  (`pip install -r examples/processes/infographic/requirements.txt`), two infographic tests are skipped, saying why.

## Checks

```sh
npm run -s typecheck                                   # tsc, no output when clean
npm test                                               # the whole suite (about 2,000 tests, several minutes)
node --test test/docindex.test.ts test/manpage.test.ts # one or more suites
npm run -s coverage                                    # the suite with branch-coverage floors
npm run -s check                                       # what a push must pass: type check, coverage, package build
```

Run the type check and the suites near your change while working, and the whole suite before you finish.
There is no hosted CI: nothing checks a push on GitHub, so run `npm run -s check` before pushing to `main`.
Releasing is in [docs/DEVELOPING.md](tools/govern/docs/DEVELOPING.md#releasing).

## Where things are

- [tools/govern/govern.ts](tools/govern/govern.ts): the CLI and its `COMMANDS` table (usage lines, flags, help).
- [tools/govern/lib/](tools/govern/lib/): the core. [tools/govern/ext/](tools/govern/ext/README.md): the extensions.
- The manpage is the `MANPAGE` comment block in [bin/govern](bin/govern).
- [docs/ENGINES.md](tools/govern/docs/ENGINES.md): adding an engine (an agent CLI govern runs), and what to do when
  one releases a new version.
- [tools/govern/README.md](tools/govern/README.md) indexes every document;
  [docs/DEVELOPING.md](tools/govern/docs/DEVELOPING.md) has the documentation conventions and what each doc test checks.

## Rules the tests enforce

- A new or changed command, flag or environment variable must appear in its usage line, in the manpage, and in
  `SKILL.md` or `REFERENCE.md` as the drift tests require. Read the failing test's message: it names what is missing.
- `SKILL.md` stays at most 9,000 bytes. Detail goes to `REFERENCE.md`, whose section list at the top must match its
  headings; a long rule there has one sentence per line, and no line is over 1,000 characters.
- Every document is linked from `tools/govern/README.md`. No document carries a "may be a hallucination" notice.
- A user-visible change gets a line under `## [Unreleased]` in [CHANGELOG.md](tools/govern/CHANGELOG.md).

## Conventions

- Commit messages: `type(govern): what is now true`, e.g. `fix(govern): a lane whose check timed out says so`.
- Other agent sessions may share this working tree. Stage files by name, never `git add -A` or `git commit -a`, and
  leave changes you did not make alone.
