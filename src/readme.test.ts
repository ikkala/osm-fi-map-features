import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const README_WORDS_MAX = 2400;

test("the README stays within its budget of words", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const words = readme.split(/\s+/).filter((word) => word !== "").length;
  assert.ok(
    words <= README_WORDS_MAX,
    `README.md has ${words} words, over ${README_WORDS_MAX}: leave how a module works to its code and put the history in the commit message`,
  );
});
