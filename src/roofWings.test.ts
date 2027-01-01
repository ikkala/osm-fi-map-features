import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import { roofShareOf, wingRidges } from "./roofWings.ts";
import { defined } from "./testing.ts";

test("an L cuts into wings whose ridges meet at its corner, each from its gable", () => {
  const L: Point[] = [[0, 0], [24, 0], [24, 20], [16, 20], [16, 10], [0, 10]];
  const cut = defined(wingRidges(L)[0]);
  const round = (lines: Point[][]) => lines.map((line) => line.map(([e, n]) => [Math.round(e * 10) / 10, Math.round(n * 10) / 10]));
  assert.deepEqual(round(cut.gabled), [[[0, 5], [20, 5]], [[20, 20], [20, 5]]]);
  assert.equal(cut.run, 5);
  const share = roofShareOf(L, cut.gabled);
  const shareAt = (p: Point) => Math.round((share?.(p) ?? -1) * 100) / 100;
  const places = { onMainRidge: shareAt([12, 5]), halfwayDown: shareAt([12, 2.5]), atWingGable: shareAt([20, 19.9]), besideHip: shareAt([22, 3]) };
  assert.deepEqual(places, { onMainRidge: 1, halfwayDown: 0.5, atWingGable: 1, besideHip: 0.5 });
  const rectangle: Point[] = [[0, 0], [20, 0], [20, 10], [0, 10]];
  assert.deepEqual(wingRidges(rectangle), []);
});

test("a wing too short for a hipped ridge of its own has no hipped roof of wings, and none hangs", () => {
  const ring: Point[] = [[-2447.8, -3538.1], [-2449.9, -3547.9], [-2434.1, -3551.2], [-2435.9, -3559.5], [-2409.5, -3565.1], [-2405.7, -3547]];
  const cuts = wingRidges(ring);
  assert.equal(cuts.length, 1);
  const cut = defined(cuts[0]);
  assert.deepEqual(cut.hipped, []);
  assert.ok(roofShareOf(ring, cut.gabled));
});
