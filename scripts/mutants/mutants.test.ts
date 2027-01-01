import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { changedLines, changedSince, fileOf, filesUnder, sourcesIn, strykerConfig, testsOf } from "./mutants.ts";

test("a diff gives the lines it adds or changes, of no file taken out", () => {
  const diff = ["--- a/src/a.ts", "+++ b/src/a.ts", "@@ -3 +3 @@ function a() {", "-one", "+two", "@@ -8,0 +9,3 @@", "+x", "+y", "+z", "@@ -20,2 +23,0 @@", "-p", "-q", "--- a/src/b.ts", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-r", "-s"];
  assert.deepEqual(changedLines(diff.join("\n")), ["src/a.ts:3-3", "src/a.ts:9-11"]);
});

test("the change is the branch's commits, what is not committed and the new files", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "mutants-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root });
  const write = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  git("init", "-q", "-b", "main");
  write("a.ts", "1\n2\n3\n");
  git("add", ".");
  git("commit", "-qm", "one");
  git("checkout", "-qb", "work");
  write("a.ts", "1\ntwo\n3\n");
  git("commit", "-qam", "two");
  write("a.ts", "1\ntwo\n3\n4\n");
  write("b.ts", "1\n");
  assert.deepEqual(changedSince(root, "main"), ["a.ts:2-2", "a.ts:4-4", "b.ts"]);
});

test("a target's file is told without its lines", () => {
  assert.deepEqual(["src/a.ts:3-9", "src/a.ts:3", "src/a.ts"].map(fileOf), ["src/a.ts", "src/a.ts", "src/a.ts"]);
});

test("the sources are the directories' TypeScript, with no packages'", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "mutants-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src/deep/node_modules"), { recursive: true });
  for (const file of ["src/a.ts", "src/deep/b.ts", "src/deep/c.json", "src/deep/node_modules/d.ts"]) {
    writeFileSync(path.join(root, file), file);
  }
  assert.deepEqual(filesUnder(root, "src/a.ts:3-9"), ["src/a.ts:3-9"]);
  assert.throws(() => filesUnder(root, "src/none.ts:3"), /no src\/none\.ts$/);
  assert.deepEqual([...sourcesIn(root, ["src", "absent"])].sort(), [["src/a.ts", "src/a.ts"], ["src/deep/b.ts", "src/deep/b.ts"]]);
});

const SOURCES = new Map([
  ["src/a.ts", ""],
  ["src/b.ts", 'import { a } from "./a.ts";'],
  ["src/c.ts", 'import { b } from "./b.ts";'],
  ["src/alone.ts", ""],
  ["src/a.test.ts", 'import { a } from "./a.ts"; // slow'],
  ["src/other.test.ts", 'import { a } from "./a.ts"; // slow'],
  ["src/quick.test.ts", 'const a = await import("./a.ts");'],
  ["src/deep/c.test.ts", 'import { c } from "../c.ts"; // slow'],
]);

test("a file's tests are those that import it, else those nearest to it by what they import", () => {
  const tests = testsOf(SOURCES, ["src/a.ts", "src/b.ts", "src/alone.ts"]);
  assert.deepEqual([...tests], [["src/a.ts", ["src/a.test.ts", "src/other.test.ts", "src/quick.test.ts"]], ["src/b.ts", ["src/deep/c.test.ts"]], ["src/alone.ts", []]]);
});

test("slow tests are left out where there are others, but for the file's own", () => {
  const tests = testsOf(SOURCES, ["src/a.ts", "src/b.ts"], { slow: (source) => source.includes("slow") });
  assert.deepEqual([...tests], [["src/a.ts", ["src/a.test.ts", "src/quick.test.ts"]], ["src/b.ts", ["src/deep/c.test.ts"]]]);
});

test("all the tests are also those that reach the file through others", () => {
  assert.deepEqual(testsOf(SOURCES, ["src/a.ts"], { all: true }).get("src/a.ts"), ["src/a.test.ts", "src/deep/c.test.ts", "src/other.test.ts", "src/quick.test.ts"]);
});

test("Stryker is given a single line as a range", () => {
  assert.partialDeepStrictEqual(strykerConfig(["src/a.ts:3", "src/a.ts:5-9", "src/b.ts"], ["src/a.test.ts"], { inPlace: true, ignorePatterns: [] }), { mutate: ["src/a.ts:3-3", "src/a.ts:5-9", "src/b.ts"], inPlace: true });
});
