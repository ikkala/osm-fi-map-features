// A web page that loads these modules has a stand-in for the imports allowed here alone, and none of them loads there
// with one more. Put what needs Node in a module these do not import (as openGround.ts, apart from cells.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { firstOf } from "./sequences.ts";
import { defined } from "./testing.ts";

const BROWSER_MODULES = ["tiles", "far", "startDates", "geometry", "projection", "edits", "ground", "cells"];
const BROWSER_IMPORTS = new Set(["earcut default", "node:crypto createHash", "node:zlib inflateSync", "node:zlib zstdDecompressSync"]);

/** An import, or an export of another module's things; one of types alone does not load the module */
const IMPORTING = /^(?:import|export)\s+(?:(?!type\b)(\*(?:\s+as\s+\w+)?|\w+|(?:\w+\s*,\s*)?\{[^}]*\})\s+from\s+)?"([^"]+)"/gm;

function loadedModules(code: string): { from: string; names: string[] }[] {
  return [...code.matchAll(IMPORTING)].map(([, what = "*", from = ""]) => {
    const named = (/\{([^}]*)\}/.exec(what)?.[1] ?? "").split(",").map((name) => firstOf(name.trim().split(/\s+/)));
    const whole = what.replace(/,?\s*\{[^}]*\}/, "");
    return { from, names: [...(whole === "" ? [] : [whole.startsWith("*") ? "*" : "default"]), ...named.filter((name) => name !== "" && name !== "type")] };
  });
}

function outsideImports(modules: readonly string[], readCode: (file: string) => string): string[] {
  const chains = new Map(modules.map((name) => [`${name}.ts`, `${name}.ts`]));
  const found: string[] = [];
  for (const [file, chain] of chains) {
    for (const { from, names } of loadedModules(readCode(file))) {
      if (from.startsWith("./")) {
        const next = from.slice(2);
        chains.set(next, chains.get(next) ?? `${chain} -> ${next}`);
      } else {
        found.push(...names.map((name) => `${from} ${name}`).filter((what) => !BROWSER_IMPORTS.has(what)).map((what) => `${what} (${chain})`));
      }
    }
  }
  return found;
}

test("the modules a page reads import nothing of Node's or other packages' that it has no stand-in for", () => {
  assert.deepEqual(outsideImports(BROWSER_MODULES, (file) => readFileSync(path.join(import.meta.dirname, file), "utf8")), []);
});

test("an import a page has none of is found through the modules between, one of types is not", () => {
  const code: Record<string, string> = {
    "far.ts": 'import type { Raster } from "./ortho.ts";\nimport { cells,\n  type Cells } from "./cells.ts";\nimport earcut from "earcut";',
    "cells.ts": 'import { inflateSync, deflateRawSync } from "node:zlib";\nexport * from "node:path";',
    "ortho.ts": 'import fs from "node:fs";',
  };
  assert.deepEqual(outsideImports(["far"], (file) => defined(code[file], file)), ["node:zlib deflateRawSync (far.ts -> cells.ts)", "node:path * (far.ts -> cells.ts)"]);
});
