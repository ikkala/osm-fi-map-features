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

const shapes: Record<string, Point[]> = {
  t: [[0, 0], [30, 0], [30, 10], [19, 10], [19, 22], [11, 22], [11, 10], [0, 10]],
  u: [[0, 0], [30, 0], [30, 20], [22, 20], [22, 10], [8, 10], [8, 20], [0, 20]],
  z: [[0, 0], [20, 0], [20, 14], [34, 14], [34, 24], [12, 24], [12, 10], [0, 10]],
};
type Cut = ReturnType<typeof wingRidges>[number];
const written = (cut: Cut, back: (p: Point) => Point = (p) => p) => {
  const lines = (list: Point[][]) => list.map((line) => line.map((p) => back(p).map((v) => Math.round(v * 10) / 10 + 0).join(" ")).join(" > ")).sort();
  return JSON.stringify([lines(cut.gabled), lines(cut.hipped), Math.round(cut.run * 10) / 10]);
};
const cutsOf = (ring: Point[], back?: (p: Point) => Point) => wingRidges(ring).map((cut) => written(cut, back)).sort();

test("a T, a U and a Z are cut every way their wings can join, each ridge to its gable and hipped short of it", () => {
  assert.deepEqual(cutsOf(defined(shapes.u)), [written({
    gabled: [[[4, 5], [26, 5]], [[4, 20], [4, 5]], [[26, 20], [26, 5]]],
    hipped: [[[4, 5], [26, 5]], [[4, 16], [4, 5]], [[26, 16], [26, 5]]],
    run: 5,
  })]);
  assert.deepEqual(cutsOf(defined(shapes.t)), [
    written({ gabled: [[[15, 5], [15, 22]], [[0, 5], [15, 5]], [[30, 5], [15, 5]]], hipped: [[[15, 5], [15, 18]], [[5, 5], [15, 5]], [[25, 5], [15, 5]]], run: 4 }),
    written({ gabled: [[[0, 5], [30, 5]], [[15, 22], [15, 5]]], hipped: [[[5, 5], [25, 5]], [[15, 18], [15, 5]]], run: 5 }),
  ].sort());
  assert.equal(cutsOf(defined(shapes.z)).length, 3);
});

test("a building is cut the same wherever it stands, however it is turned and whichever way round it is drawn", () => {
  const [cos, sin] = [Math.cos(0.5), Math.sin(0.5)];
  const there = ([x, y]: Point): Point => [5000 + x * cos - y * sin, -3000 + x * sin + y * cos];
  const back = ([e, n]: Point): Point => [(e - 5000) * cos + (n + 3000) * sin, -(e - 5000) * sin + (n + 3000) * cos];
  for (const [name, ring] of Object.entries(shapes)) {
    assert.deepEqual(cutsOf(ring.map(there), back), cutsOf(ring), name);
    assert.deepEqual(cutsOf([...ring].reverse().map(there), back), cutsOf(ring), `${name} reversed`);
  }
});

test("walls a little off square or with needless corners are cut as if square, and a slanted wall not at all", () => {
  const t = defined(shapes.t);
  const rough: Point[] = [[0, 0], [12, 0.1], [30, 0], [30.2, 10], [19, 10.1], [19, 22], [11, 22.1], [11, 10], [0, 10], [0.1, 10.1]];
  const cut = wingRidges(rough);
  assert.equal(cut.length, 2);
  for (const [i, wings] of cut.entries()) {
    assert.equal(wings.gabled.length, defined(wingRidges(t)[i]).gabled.length);
  }
  assert.deepEqual(wingRidges([[0, 0], [30, 0], [30, 10], [19, 16], [19, 22], [11, 22], [11, 10], [0, 10]]), []);
});

test("the roof rises from nothing at the eaves to its ridges, and has no height outside the building", () => {
  const u = defined(shapes.u);
  const share = defined(roofShareOf(u, defined(wingRidges(u)[0]).gabled));
  for (const corner of [[0, 0], [30, 0]] satisfies Point[]) {
    assert.ok(Math.abs(share(corner) ?? 1) < 1e-6);
  }
  assert.ok(Math.abs((share([4, 14]) ?? 0) - 1) < 1e-6);
  assert.ok(Math.abs((share([28, 14]) ?? 0) - 0.5) < 1e-6);
  assert.equal(share([15, 15]), undefined);
  assert.equal(roofShareOf(u, []), undefined);
});
