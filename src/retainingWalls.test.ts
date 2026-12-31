import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Barrier } from "./osm.ts";
import { groundSteps, stepAtWalls, type GroundStep } from "./retainingWalls.ts";
import { defined } from "./testing.ts";

function wall(osm: string, line: Point[]): Barrier {
  return { osm, kind: "retaining_wall", height: 1, heightEstimated: true, line };
}

function wallOfHeight(osm: string, line: Point[], height: number): Barrier {
  return { osm, kind: "retaining_wall", height, line };
}

// as the elevation model has a wall along n = 0 holding up 84 over 80
const blurred = (_e: number, n: number) => (n <= -4 ? 80 : n >= 2 ? 84 : 80 + ((n + 4) / 6) * 4);
const round = (h: number | undefined) => Math.round(defined(h) * 100) / 100;

test("a retaining wall steps the ground: down to the slope's foot on its low side, up to its top on the high side", () => {
  for (const line of [[[0, 0], [40, 0]], [[40, 0], [0, 0]]] satisfies Point[][]) {
    const ground = stepAtWalls(blurred, groundSteps([wall("w1", line)], blurred));
    assert.deepEqual([-6, -3, -1, 1, 3].map((n) => round(ground(20, n))), [80, 80, 80, 84, 84]);
    const beyondEnd = [-3, -2] as const;
    assert.equal(round(ground(...beyondEnd)), round(blurred(...beyondEnd)));
  }
});

test("a retaining wall drawn a little behind the model's edge is stepped down from it, the ground in front of it low", () => {
  const behind = (_e: number, n: number) => (n <= -6 ? 80 : n >= -2.5 ? 84 : 80 + ((n + 6) / 3.5) * 4);
  const ground = stepAtWalls(behind, groundSteps([wall("w1", [[0, 0], [40, 0]])], behind));
  assert.deepEqual([-7, -4, -2, -1, 1].map((n) => round(ground(20, n))), [80, 80, 80, 80, 84]);
});

test("a retaining wall's step eases in toward its free ends, not where another wall goes on", () => {
  const steps = groundSteps([wall("w1", [[0, 0], [20, 0]]), wall("w2", [[20, 0], [40, 0]])], blurred);
  const ground = stepAtWalls(blurred, steps);
  const model = defined(blurred(1, -2));
  const quarterWayDown = model - (model - 80) / 4;
  assert.equal(round(ground(1, -2)), round(quarterWayDown));
  assert.equal(round(ground(20, -2)), 80);
  assert.deepEqual(new Set(steps.map((s) => s.wall)), new Set(["w1", "w2"]));
});

test("a retaining wall's stretch with no step leaves the ground beside it as it is, though the stretch on has one", () => {
  const ending = (e: number, n: number) => (e < 20 ? blurred(e, n) : 82);
  const ground = stepAtWalls(ending, groundSteps([wall("w1", [[0, 0], [40, 0]])], ending));
  assert.equal(round(ground(10, -2)), 80);
  assert.equal(round(ground(23, -2)), 82);
});

test("a high retaining wall the model smooths over many meters is stepped up to its slope's top", () => {
  const wide = (_e: number, n: number) => (n <= -2 ? 80 : n >= 9 ? 86 : 80 + ((n + 2) / 11) * 6);
  const ground = stepAtWalls(wide, groundSteps([wall("w1", [[0, 0], [40, 0]])], wide));
  assert.deepEqual([1, 5, 8].map((n) => round(ground(20, n))), [86, 86, 86]);
});

test("on the high side, the ground is taken up to the highest top of the stretches it is beside, not the nearest's", () => {
  const step = (a: Point, b: Point, top: number): GroundStep => ({ wall: "w1", a, b, low: 1, foot: 80, footOut: 3, top, topIn: 6, shareA: 1, shareB: 1 });
  const [nearest, farther] = [step([0, 0], [0, 10], 82), step([10, 0], [0, 0], 84)];
  const ground = stepAtWalls(() => 81, [nearest, farther]);
  assert.equal(ground(1, 4), farther.top);
  assert.equal(ground(-1, 4), nearest.foot);
});

test("a retaining wall with a bank going on up past it, not flattening within reach, leaves the ground as it is", () => {
  const bank = (_e: number, n: number) => (n <= -2 ? 80 : 81 + Math.min(n, 20) / 2);
  const ground = stepAtWalls(bank, groundSteps([wall("w1", [[0, 0], [40, 0]])], bank));
  assert.deepEqual([-1, 1, 3].map((n) => round(ground(20, n))), [-1, 1, 3].map((n) => round(bank(20, n))));
});

const risingBehind = (fromE: number, toE: number) => (e: number, n: number) =>
  e >= fromE && e <= toE && n > 2 ? 84 + Math.min(n - 2, 4) / 2 : blurred(e, n);

test("a lone stretch whose foot is found far down a bank leaves the ground as it is, one with its foot near the wall not", () => {
  const bank = (loneFootOut: number) => (e: number, n: number) => 90 + Math.min(4, Math.max(n, e > 20 && e < 21 ? -loneFootOut : -40));
  const ground = (loneFootOut: number) => stepAtWalls(bank(loneFootOut), groundSteps([wall("w1", [[0, 0], [40, 0]])], bank(loneFootOut)));
  assert.equal(round(ground(8)(20.5, -2)), 88);
  assert.equal(round(ground(8)(20.5, 2)), 92);
  assert.equal(round(ground(3)(20.5, -2)), 87);
});

test("ground rising on behind a wall that holds up lower ground on both sides is stepped only as far in as there", () => {
  const rising = risingBehind(15, 25);
  for (const walls of [[wall("w1", [[0, 0], [40, 0]])], [wall("w1", [[0, 0], [20, 0]]), wall("w2", [[20, 0], [40, 0]])]]) {
    const ground = stepAtWalls(rising, groundSteps(walls, rising));
    assert.deepEqual([1, 3, 5, 7].map((n) => round(ground(20, n))), [84, 84.5, 85.5, 86]);
    assert.equal(round(ground(20, -3)), 80);
  }
});

test("ground rising on behind a wall's end, with lower ground beside it on one side only, is stepped up to", () => {
  const rising = risingBehind(30, 40);
  const ground = stepAtWalls(rising, groundSteps([wall("w1", [[0, 0], [40, 0]])], rising));
  assert.equal(round(ground(35, 1)), 86);
});

test("a retaining wall the model has no step at, and other barriers, leave the ground as it is", () => {
  const flat = () => 90;
  assert.ok(groundSteps([wall("w1", [[0, 0], [40, 0]])], flat).every((s) => s.footOut === 0 && s.topIn === 0));
  assert.deepEqual(groundSteps([{ ...wall("w2", [[0, 0], [40, 0]]), kind: "wall" }], blurred), []);
});

test("a wall drawn round its body, one face there and the other back, has each face's own low side", () => {
  const steps = groundSteps([wall("w1", [[0, -1], [40, -1], [40, 1], [0, 1]])], blurred);
  const lows = (n: number) => new Set(steps.filter((s) => s.a[1] === n && s.b[1] === n).map((s) => s.low));
  assert.deepEqual([...lows(-1)], [-1]);
  assert.deepEqual([...lows(1)], [1]);
});

test("a wall of a known height holds the ground up level with its top, the bank behind it as it is", () => {
  // behind the wall a path near 82, and past it the bank
  const banked = (e: number, n: number) => (n <= -2 ? 80 : n <= 1 ? 80 + ((n + 2) / 3) * 1.8 : n <= 4 ? 81.8 + (n - 1) * 0.1 : 82.1 + Math.min(n - 4, 4) * (e > 20 ? 1.5 : 0.5));
  const ground = stepAtWalls(banked, groundSteps([wallOfHeight("w1", [[0, 0], [40, 0]], 1.8)], banked));
  for (const e of [10, 18, 22, 30]) {
    assert.deepEqual([-1, 0.5, 2, 3].map((n) => round(ground(e, n))), [80, 81.8, 81.9, 82]);
    assert.equal(round(ground(e, 6)), round(banked(e, 6)));
  }
});

test("beside a wall of a known height the ground is not raised to what a higher wall it goes on as holds up", () => {
  const high = (e: number, n: number) => (e < 20 ? Math.min(blurred(e, n), 82) : 80 + (blurred(e, n) - 80) * 2);
  const walls = [wallOfHeight("w1", [[0, 0], [20, 0]], 2), wallOfHeight("w2", [[20, 0], [40, 0]], 8)];
  const ground = stepAtWalls(high, groundSteps(walls, high));
  assert.equal(round(ground(18, 1)), 82);
  assert.equal(round(ground(30, 1)), 88);
});
