// Publish the GitHub Release of the version in package.json, from this machine: what the hosted CI's release job did.
//
// govern has no hosted CI: `npm run check` is the test job (type check, the suite under the coverage floors, the package
// build), and this script is the release job. It refuses unless the release commit is the checked-out HEAD, the working
// tree is clean, the annotated tag govern-vX.Y.Z is on HEAD and on origin, and no release of that tag exists. It then
// runs the checks, builds the package, writes the version's changelog notes and creates the release with `gh`.
// `--dry-run` does all of that but prints the `gh release create` command instead of running it.
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes } from './release-notes.ts';

const HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(HOME, '../..');
const OUT = join(ROOT, 'generated', 'govern-package');

/** What the release needs to know about the repository; gathered by `facts()`, judged by `refusal()`. */
export interface Facts {
  version: string;
  head: string;
  /** Tracked files with changes (git status --porcelain --untracked-files=no). */
  dirty: string[];
  /** The commit the local tag points at, and whether it is annotated; undefined when there is no such tag. */
  localTag?: { commit: string; annotated: boolean };
  /** The commit origin's tag points at; undefined when origin has none. */
  remoteTag?: string;
  /** Whether a GitHub Release of the tag exists. */
  released: boolean;
}

/** Why the release cannot be published, or undefined when it can. */
export function refusal(f: Facts): string | undefined {
  const tag = `govern-v${f.version}`;
  if (f.dirty.length) return `the working tree has uncommitted changes (${f.dirty.slice(0, 5).join(', ')}${f.dirty.length > 5 ? ', …' : ''}): release from a clean checkout of the release commit`;
  if (!f.localTag) return `no tag ${tag}: commit the release, then git tag -a ${tag} -m "govern ${f.version}" and git push origin ${tag}`;
  if (!f.localTag.annotated) return `${tag} is a lightweight tag: make it annotated (git tag -a ${tag} -m "govern ${f.version}")`;
  if (f.localTag.commit !== f.head) return `${tag} is on ${f.localTag.commit.slice(0, 7)}, not on the checked-out ${f.head.slice(0, 7)}: check out the release commit`;
  if (f.remoteTag === undefined) return `origin has no ${tag}: git push origin main and git push origin ${tag} first`;
  if (f.remoteTag !== f.head) return `origin's ${tag} is on ${f.remoteTag.slice(0, 7)}, not on ${f.head.slice(0, 7)}`;
  if (f.released) return `a GitHub Release of ${tag} already exists`;
  return undefined;
}

const sh = (cmd: string, args: string[], o: SpawnSyncOptions = {}) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...o });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  return { status: r.status ?? 1, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
};

/** The repository's state, read with git and gh. */
function facts(version: string): Facts {
  const tag = `govern-v${version}`;
  const head = sh('git', ['rev-parse', 'HEAD']).out;
  const dirty = sh('git', ['status', '--porcelain', '--untracked-files=no']).out.split('\n').filter(Boolean).map((l) => l.slice(3));
  const commit = sh('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
  const kind = sh('git', ['cat-file', '-t', `refs/tags/${tag}`]);
  const remote = sh('git', ['ls-remote', 'origin', `refs/tags/${tag}^{}`, `refs/tags/${tag}`]);
  if (remote.status !== 0) throw new Error(`git ls-remote origin: ${remote.err}`);
  const lines = remote.out.split('\n').filter(Boolean).map((l) => l.split('\t') as [string, string]);
  const remoteTag = (lines.find(([, ref]) => ref.endsWith('^{}')) ?? lines[0])?.[0];
  const view = sh('gh', ['release', 'view', tag, '--json', 'tagName']);
  if (view.status !== 0 && !/not found/i.test(view.err)) throw new Error(`gh release view ${tag}: ${view.err}`);
  return {
    version, head, dirty,
    ...(commit.status === 0 ? { localTag: { commit: commit.out, annotated: kind.out === 'tag' } } : {}),
    ...(remoteTag ? { remoteTag } : {}),
    released: view.status === 0,
  };
}

/** Run an npm script from the package folder, its output shown; stop on failure. */
function step(name: string, ...args: string[]): void {
  process.stdout.write(`release: npm run ${name}${args.length ? ` -- ${args.join(' ')}` : ''}\n`);
  const r = spawnSync('npm', ['run', '-s', name, ...(args.length ? ['--', ...args] : [])], { cwd: HOME, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`npm run ${name} failed (exit ${r.status ?? r.signal}): nothing was published`);
}

if (import.meta.main) {
  const args = process.argv.slice(2), dry = args.includes('--dry-run');
  if (args.some((a) => a !== '--dry-run')) {
    process.stderr.write('usage: npm run release [-- --dry-run]\n');
    process.exit(2);
  }
  try {
    const { version } = JSON.parse(readFileSync(join(HOME, 'package.json'), 'utf8')) as { version: string };
    const tag = `govern-v${version}`;
    const why = refusal(facts(version));
    if (why) throw new Error(why);
    const notes = releaseNotes(readFileSync(join(HOME, 'CHANGELOG.md'), 'utf8'), version);
    step('check');
    step('package', '--check', tag);
    writeFileSync(join(OUT, 'RELEASE-NOTES.md'), notes, { mode: 0o600 });
    const create = ['release', 'create', tag, join(OUT, `govern-${version}.tar.gz`), join(OUT, 'SHA256SUMS'),
      '--verify-tag', '--title', `govern ${version}`, '--notes-file', join(OUT, 'RELEASE-NOTES.md')];
    if (dry) {
      process.stdout.write(`release: dry run; would run: gh ${create.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`);
    } else {
      const r = spawnSync('gh', create, { cwd: ROOT, stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`gh release create failed (exit ${r.status ?? r.signal})`);
      process.stdout.write(`release: published ${tag}\n`);
    }
  } catch (e) {
    process.stderr.write(`release: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
