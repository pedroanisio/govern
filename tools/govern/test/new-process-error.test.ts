// Every lane names its process: given with --process, else the config's defaultProcess. Nothing falls back by kind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { makeEnv, govern, write, setConfig } from './helpers.ts';

test('new without a process or a defaultProcess lists the processes there are, and how to name a default', () => {
  const e = makeEnv();
  setConfig(e, { defaultProcess: undefined });
  write(join(e.root, 'PALS-Notes/processes/research.json'), JSON.stringify({ version: 1, name: 'research', stages: [{ name: 'gather' }] }));
  for (const args of [['new', 'first'], ['new', 'first', '--kind', 'long'], ['new', 'first', '--kind', 'ops']]) {
    const r = govern(e, args);
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /choose a process: --process dev, --process ops, --process research, --process video \(govern process list\), or name one as "defaultProcess" in govern\.config\.json/);
  }
});

test('the config\'s defaultProcess is the process of a lane made without --process; --kind must be one it declares', () => {
  const e = makeEnv();
  setConfig(e, { defaultProcess: 'dev' });
  assert.equal(govern(e, ['new', 'a']).code, 0);
  assert.equal(JSON.parse(readFileSync(join(e.projects, 'a/govern.json'), 'utf8')).process, 'dev');
  setConfig(e, { defaultProcess: 'video' });
  const r = govern(e, ['new', 'b']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--kind must be long or short for process video/);
  assert.equal(govern(e, ['new', 'b', '--kind', 'short']).code, 0);
  setConfig(e, { defaultProcess: 'nosuch' });
  assert.match(govern(e, ['new', 'c']).err, /govern\.config\.json: "defaultProcess" names no process "nosuch" \(have: dev, ops, video\)/);
});

test('a lane made before every lane named its process is refused, naming the migration script', () => {
  const e = makeEnv();
  assert.equal(govern(e, ['new', 'legacy', '--kind', 'short']).code, 0);
  const file = join(e.projects, 'legacy/govern.json');
  const { process: _, ...legacy } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify(legacy));
  const r = govern(e, ['brief', 'legacy']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /\$\.process: missing: every lane names its process, and this one was made when govern still chose one by its kind.*scripts\/migrate-workspace\.ts/);
});

test("status in a workspace with no lanes points to --process and the process list, not to kinds", () => {
  const e = makeEnv();
  const r = govern(e, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /govern new <slug> --process NAME; govern process list shows the processes/);
  assert.doesNotMatch(r.out, /--kind/);
});
