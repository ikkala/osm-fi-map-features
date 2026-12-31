import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import { roofShareOf, wingRidges } from "./roofWings.ts";

test("an L cuts into wings whose ridges meet at its corner, each from its gable", () => {
  const L: Point[] = [[0, 0], [24, 0], [24, 20], [16, 20], [16, 10], [0, 10]];
  const [cut] = wingRidges(L);
  const round = (lines: Point[][]) => lines.map((line) => line.map(([e, n]) => [Math.round(e * 10) / 10, Math.round(n * 10) / 10]));
  assert.deepEqual(round(cut.gabled), [[[0, 5], [20, 5]], [[20, 20], [20, 5]]]);
  assert.equal(cut.run, 5);
  const share = roofShareOf(L, cut.gabled);
  const [onMainRidge, halfwayDown, atWingGable, besideHip] = [[12, 5], [12, 2.5], [20, 19.9], [22, 3]];
  assert.deepEqual([onMainRidge, halfwayDown, atWingGable, besideHip].map((p) => Math.round((share?.([p[0], p[1]]) ?? -1) * 100) / 100), [1, 0.5, 1, 0.5]);
  const rectangle: Point[] = [[0, 0], [20, 0], [20, 10], [0, 10]];
  assert.deepEqual(wingRidges(rectangle), []);
});

test("a wing too short for a hipped ridge of its own has no hipped roof of wings, and none hangs", () => {
  const ring: Point[] = [[-2447.8, -3538.1], [-2449.9, -3547.9], [-2434.1, -3551.2], [-2435.9, -3559.5], [-2409.5, -3565.1], [-2405.7, -3547]];
  const cuts = wingRidges(ring);
  assert.equal(cuts.length, 1);
  assert.deepEqual(cuts[0].hipped, []);
  assert.ok(roofShareOf(ring, cuts[0].gabled));
});
