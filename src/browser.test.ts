// The modules whose values a page reads (osm-world-viewer bakes tiles in the browser with them) import, themselves and
// through each other, nothing of Node's nor of other packages but what BROWSER_IMPORTS allows: a page has a stand-in
// for those alone (its server/browserModules.ts NODE_STAND_INS), and one import more keeps every tile from being
// baked there. Put what needs Node in a module these do not import (openGround.ts and cells.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/** The modules a page reads (its PACKAGE_MODULES) */
const BROWSER_MODULES = ["tiles", "far", "startDates", "geometry", "projection", "edits", "ground", "cells"];
/** What they may import from outside src/: the module, and what of it */
const BROWSER_IMPORTS = new Set(["earcut default", "node:crypto createHash", "node:zlib inflateSync", "node:zlib zstdDecompressSync"]);

/** An import, or an export of another module's things: what of it, and the module; one of types alone does not load it */
const IMPORTING = /^(?:import|export)\s+(?:(?!type\b)(\*(?:\s+as\s+\w+)?|\w+|(?:\w+\s*,\s*)?\{[^}]*\})\s+from\s+)?"([^"]+)"/gm;

/** What a module's code loads: each module, and the values taken of it (none where only its types are) */
function loads(code: string): { from: string; names: string[] }[] {
  return [...code.matchAll(IMPORTING)].map(([, what = "*", from]) => {
    const named = (/\{([^}]*)\}/.exec(what)?.[1] ?? "").split(",").map((name) => name.trim().split(/\s+/)[0]);
    const whole = what.replace(/,?\s*\{[^}]*\}/, "");
    return { from, names: [...(whole === "" ? [] : [whole.startsWith("*") ? "*" : "default"]), ...named.filter((name) => name !== "" && name !== "type")] };
  });
}

/** What the modules load from outside, each with the modules it comes by; `read` gives a module's code */
function outsideImports(modules: readonly string[], read: (file: string) => string): string[] {
  const chains = new Map(modules.map((name) => [`${name}.ts`, `${name}.ts`]));
  const found: string[] = [];
  for (const [file, chain] of chains) {
    for (const { from, names } of loads(read(file))) {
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
  assert.deepEqual(outsideImports(["far"], (file) => code[file]), ["node:zlib deflateRawSync (far.ts -> cells.ts)", "node:path * (far.ts -> cells.ts)"]);
});
