// The README's documentation index against the files: every govern Markdown document a reader can land on is linked
// from tools/govern/README.md, so a new document cannot ship without an entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { HERE } from "./helpers.ts";

const GOVERN_DIR = resolve(HERE, "..");
const README = readFileSync(join(GOVERN_DIR, "README.md"), "utf8");
const linked = new Set([...README.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)].flatMap((m) => (m[1] ? [m[1].replace(/^\.\//, "")] : [])));

/** Top-level documents, every document in docs/, each process manual, and the Android app's README. */
function documents(): string[] {
  const top = readdirSync(GOVERN_DIR).filter((f) => f.endsWith(".md") && f !== "README.md");
  const docs = readdirSync(join(GOVERN_DIR, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`);
  const manuals = ["processes", "examples/processes"].flatMap((folder) => {
    const processes = join(GOVERN_DIR, folder);
    return readdirSync(processes, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(processes, d.name, "MANUAL.md")))
      .map((d) => `${folder}/${d.name}/MANUAL.md`);
  });
  return [...top, ...docs, ...manuals, "android/README.md"];
}

test("every govern document is linked from the README's documentation index", () => {
  assert.ok(documents().filter((d) => d.startsWith("docs/")).length > 10, "the docs/ folder is read");
  const missing = documents().filter((d) => !linked.has(d));
  assert.deepEqual(missing, [], `README.md does not link: ${missing.join(", ")}`);
});

/** Every Markdown file in the repository, outside dependencies and test fixtures. */
function markdown(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return ["node_modules", ".git", "fixtures", "generated"].includes(e.name) ? [] : markdown(p);
    return e.name.endsWith(".md") ? [p] : [];
  });
}

test("no document says it may be a hallucination: the tests keep the documents true, and an agent follows them", () => {
  const repo = resolve(GOVERN_DIR, "../..");
  const files = markdown(repo);
  assert.ok(files.length > 40, "the repository's Markdown is read");
  const noticed = files.filter((f) => /may be invalid, erroneous, or a hallucination|should be taken for granted/i.test(readFileSync(f, "utf8")));
  assert.deepEqual(noticed.map((f) => relative(repo, f)), []);
});
