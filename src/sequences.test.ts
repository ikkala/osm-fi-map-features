import assert from "node:assert/strict";
import { test } from "node:test";
import { firstOf, itemAt, lastOf, pairsOf, present } from "./sequences.ts";

test("what was read past the end is an error, and what is there comes as it is, null and 0 too", () => {
  assert.throws(() => present([1, 2][2]), RangeError);
  assert.equal(present([0][0]), 0);
  assert.equal(present([null][0]), null);
});

test("an item is found at its index, in a typed array too", () => {
  assert.equal(itemAt(["a", "b"], 1), "b");
  assert.equal(itemAt(new Float32Array([0, 2]), 0), 0);
  assert.equal(firstOf([3, 4, 5]), 3);
  assert.equal(lastOf([3, 4, 5]), 5);
});

test("a missing item is an error that tells its index", () => {
  assert.throws(() => itemAt([1, 2], 2), /no item 2 among 2/);
  assert.throws(() => itemAt([1, 2], 0.5), RangeError);
  assert.throws(() => firstOf([]), RangeError);
  assert.throws(() => lastOf([]), RangeError);
});

test("pairs are each item with the next", () => {
  assert.deepEqual(pairsOf([1, 2, 3]), [[1, 2], [2, 3]]);
  assert.deepEqual(pairsOf([1]), []);
  assert.deepEqual(pairsOf([]), []);
});
