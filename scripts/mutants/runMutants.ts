import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changedSince, fileOf, filesUnder, isTest, sourcesIn, strykerConfig, testsOf } from "./mutants.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const INSTALL = path.join(ROOT, "stryker");
const STRYKER = path.join(INSTALL, "node_modules/@stryker-mutator/core/bin/stryker.js");
const CODE_DIRS = ["src", "scripts"];

const args = process.argv.slice(2);
const asked = args.filter((arg) => arg !== "--all-tests").map((arg) => arg.replaceAll("\\", "/").replace(/\/$/, ""));
const places = asked.length > 0 ? asked.flatMap((place) => filesUnder(ROOT, place)) : changedSince(ROOT, "origin/main");
const targets = places.filter((target) => {
  const file = fileOf(target);
  return file.endsWith(".ts") && !isTest(file) && CODE_DIRS.some((dir) => file.startsWith(`${dir}/`));
});
const tests = testsOf(sourcesIn(ROOT, CODE_DIRS), targets.map(fileOf), { all: args.includes("--all-tests") });
const untested = [...tests].filter(([, files]) => files.length === 0).map(([file]) => file);
untested.forEach((file) => console.log(`no test imports ${file}`));
const tested = targets.filter((target) => !untested.includes(fileOf(target)));
if (targets.length === 0) {
  console.log(asked.length > 0 ? `Nothing to mutate in ${asked.join(", ")}` : "No code changed since origin/main");
}
if (tested.length > 0) {
  if (!existsSync(STRYKER)) {
    spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: INSTALL, stdio: "inherit", shell: process.platform === "win32" });
  }
  const config = path.join(mkdtempSync(path.join(tmpdir(), "stryker-")), "config.json");
  const testFiles = [...new Set([...tests.values()].flat())].sort();
  writeFileSync(config, JSON.stringify(strykerConfig(tested, testFiles, { inPlace: false, ignorePatterns: ["dist", ".cache"] })));
  process.exitCode = spawnSync(process.execPath, [STRYKER, "run", config], { cwd: ROOT, stdio: "inherit" }).status ?? 1;
}
