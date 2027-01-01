import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Pier } from "./landmarks.ts";
import type { Road } from "./osm.ts";
import { setPierDecks } from "./pierDecks.ts";
import { without } from "./testing.ts";

const way = (...line: Point[]): Road => ({ osm: "w1", kind: "footway", width: 2, layer: 0, bridge: false, tunnel: false, line });
const [bankM, waterM] = [79, 77];
const heightAt = (_: number, n: number) => (n < 0 ? bankM : waterM);
const pier: Pier = { osm: "w9", outline: [[0, -1], [4, -1], [4, 50], [0, 50]], height: 1.5 };

test("a way on a pier lies on its deck, and its gangway runs from it to the bank", () => {
  const along = way([2, 5], [2, 30], [2, 50.2]);
  const gangway = way([2, -5], [2, 0], [2, 5]);
  assert.equal(setPierDecks([along, gangway], [pier], heightAt), 2);
  assert.deepEqual([along.deck, along.bridge, along.boardwalk], [[78.5, 78.5, 78.5], true, true]);
  assert.deepEqual(gangway.deck, [79, 78.75, 78.5]);
});

test("a long way ending on a pier, a bridge, and a pier that does not tell its height are left as they are", () => {
  const long = way([2, -40], [2, 5]);
  const bridge = { ...way([2, 5], [2, 30]), bridge: true };
  assert.equal(setPierDecks([long, bridge], [pier], heightAt), 0);
  assert.equal(setPierDecks([way([2, 5], [2, 30])], [without(pier, "height")], heightAt), 0);
  assert.equal(setPierDecks([way([2, 5], [2, 30])], [pier], () => undefined), 0);
});
