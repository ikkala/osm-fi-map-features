import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { filesUnder, typeNamesInTypeScript, type TypeName } from "./typeNames.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const names = (told: TypeName[]) => told.map(({ name }) => name);

function inFiles(files: string[], namesIn: (source: string) => TypeName[]): string[] {
  assert.ok(files.length > 50);
  return files.flatMap((file) => namesIn(readFileSync(path.join(ROOT, file), "utf8")).map(({ line, name }) => `${file}:${line}  ${name}`));
}

test("no variable of the TypeScript is named after a type", () => {
  assert.deepEqual(inFiles(filesUnder(ROOT, ["scripts", "src"], ".ts"), typeNamesInTypeScript), []);
});

test("variables, parameters, functions and what is taken apart are told by their line", () => {
  assert.deepEqual(typeNamesInTypeScript("const a = 1;\nlet any = false;"), [{ line: 2, name: "any" }]);
  assert.deepEqual(names(typeNamesInTypeScript("function number(string: string, a = 1) { return a; }")), ["number", "string"]);
  assert.deepEqual(names(typeNamesInTypeScript("const f = (a: string, never: number): number => a;")), ["never"]);
  assert.deepEqual(names(typeNamesInTypeScript("list.map((number) => 1); list.map(object => 1);")), ["number", "object"]);
  assert.deepEqual(names(typeNamesInTypeScript("const [date, number] = pair; const { unknown } = found; const { a: symbol } = b;")), ["number", "unknown", "symbol"]);
  assert.deepEqual(names(typeNamesInTypeScript("for (const [is, line] of lines) {}")), ["is"]);
});

test("types, properties and words in texts are no variables", () => {
  assert.deepEqual(typeNamesInTypeScript('const a: [x: number, y: string] = b; const c = (d: unknown): d is string => typeof d === "string";'), []);
  assert.deepEqual(typeNamesInTypeScript("const address = { street, number: house }; const n = address.number; f({ of: 1, as: 2 });"), []);
  assert.deepEqual(typeNamesInTypeScript("for (const a of b) {} // let number = 1\nconst t = \"(number, string) =>\"; const u = `let any = 1`;"), []);
});
