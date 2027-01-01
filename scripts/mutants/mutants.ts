import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export type Sources = ReadonlyMap<string, string>;

export const isTest = (file: string): boolean => file.endsWith(".test.ts");

export function changedLines(diff: string): string[] {
  let file = "";
  return diff.split("\n").flatMap((line) => {
    if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice("+++ b/".length).replace(/\t$/, "") : "";
      return [];
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    const from = Number(hunk?.[1]);
    const count = Number(hunk?.[2] ?? 1);
    return hunk && file !== "" && count > 0 ? [`${file}:${from}-${from + count - 1}`] : [];
  });
}

export function changedSince(root: string, branch: string): string[] {
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const fork = git("merge-base", branch, "HEAD").trim();
  const untracked = git("ls-files", "--others", "--exclude-standard").split("\n").filter((file) => file !== "");
  return [...changedLines(git("diff", "--unified=0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", fork)), ...untracked];
}

export const fileOf = (target: string): string => target.replace(/:\d+(?:-\d+)?$/, "");

export function filesUnder(root: string, place: string): string[] {
  const full = path.join(root, place);
  if (!existsSync(path.join(root, fileOf(place)))) {
    throw new Error(`there is no ${fileOf(place)}`);
  }
  if (!existsSync(full) || !statSync(full).isDirectory()) {
    return [place];
  }
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => (entry.name === "node_modules" ? [] : filesUnder(root, path.posix.join(place, entry.name))));
}

export function wholeLineRange(target: string): string {
  return target.replace(/:(\d+)$/, ":$1-$1");
}

export function sourcesIn(root: string, dirs: readonly string[]): Map<string, string> {
  const files = dirs.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) => filesUnder(root, dir)).filter((file) => file.endsWith(".ts"));
  return new Map(files.map((file) => [file, readFileSync(path.join(root, file), "utf8")]));
}

function namedIn(file: string, source: string): string[] {
  return [...source.matchAll(/["'](\.{1,2}\/[^"'\n]+\.ts)["']/g)].map((match) => path.posix.join(path.posix.dirname(file), match[1] ?? ""));
}

function importersOf(sources: Sources): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const [file, source] of sources) {
    for (const named of new Set(namedIn(file, source))) {
      importers.set(named, [...(importers.get(named) ?? []), file]);
    }
  }
  return importers;
}

function testsByDistance(file: string, importers: ReadonlyMap<string, string[]>): string[][] {
  const seen = new Set([file]);
  const levels: string[][] = [];
  for (let level = [file]; level.length > 0; ) {
    level = [...new Set(level.flatMap((name) => importers.get(name) ?? []))].filter((name) => !seen.has(name));
    level.forEach((name) => seen.add(name));
    levels.push(level.filter(isTest));
    level = level.filter((name) => !isTest(name));
  }
  return levels.filter((tests) => tests.length > 0);
}

export function testsOf(sources: Sources, mutated: readonly string[], { all = false, slow = () => false }: { all?: boolean; slow?: (source: string) => boolean } = {}): Map<string, string[]> {
  const importers = importersOf(sources);
  return new Map(
    [...new Set(mutated)].map((file) => {
      const levels = testsByDistance(file, importers);
      if (all) {
        return [file, levels.flat().sort()];
      }
      const nearest = levels[0] ?? [];
      const own = file.replace(/\.ts$/, ".test.ts");
      const quick = nearest.filter((test) => test === own || !slow(sources.get(test) ?? ""));
      return [file, (quick.length > 0 ? quick : nearest).sort()];
    }),
  );
}

export function strykerConfig(targets: readonly string[], tests: readonly string[], place: { inPlace: boolean; ignorePatterns: string[] }): object {
  return {
    ...place,
    mutate: targets.map(wholeLineRange),
    plugins: ["@stryker-mutator/tap-runner"],
    testRunner: "tap",
    tap: { testFiles: tests, nodeArgs: ["-r", "{{hookFile}}", "--test-reporter=tap", "{{testFile}}"] },
    mutator: { excludedMutations: ["StringLiteral"] },
    reporters: ["clear-text", "progress-append-only"],
    clearTextReporter: { allowColor: false, allowEmojis: false, logTests: false, reportTests: false },
    allowConsoleColors: false,
    logLevel: "warn",
    tempDirName: ".stryker-tmp",
    dryRunTimeoutMinutes: 60,
  };
}
