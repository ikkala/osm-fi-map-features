import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Barrier, Road } from "./osm.ts";
import { groundSteps, stepAtWalls, type GroundStep } from "./retainingWalls.ts";
import { defined } from "./testing.ts";

function wall(osm: string, line: Point[]): Barrier {
  return { osm, kind: "retaining_wall", height: 1, line };
}

// a wall along n = 0 holding up 84 in the north over 80 in the south, the model's slope from n = -4 to 2
const blurred = (_e: number, n: number) => (n <= -4 ? 80 : n >= 2 ? 84 : 80 + ((n + 4) / 6) * 4);
const round = (h: number | undefined) => Math.round(defined(h) * 100) / 100;

test("a retaining wall steps the ground: down to the slope's foot on its low side, up to its top on the high side", () => {
  for (const line of [[[0, 0], [40, 0]], [[40, 0], [0, 0]]] satisfies Point[][]) {
    const ground = stepAtWalls(blurred, groundSteps([wall("w1", line)], blurred));
    assert.deepEqual([-6, -3, -1, 1, 3].map((n) => round(ground(20, n))), [80, 80, 80, 84, 84]);
    // the ground beyond the wall's ends is the model's
    assert.equal(round(ground(-3, -2)), round(blurred(-3, -2)));
  }
});

test("a retaining wall drawn a little behind the model's edge is stepped down from it, the ground in front of it low", () => {
  // the model's high ground going on 2.5 m out on the low side before it falls, to 80 at n = -6
  const behind = (_e: number, n: number) => (n <= -6 ? 80 : n >= -2.5 ? 84 : 80 + ((n + 6) / 3.5) * 4);
  const ground = stepAtWalls(behind, groundSteps([wall("w1", [[0, 0], [40, 0]])], behind));
  assert.deepEqual([-7, -4, -2, -1, 1].map((n) => round(ground(20, n))), [80, 80, 80, 80, 84]);
});

test("a retaining wall's step eases in toward its free ends, not where another wall goes on", () => {
  const steps = groundSteps([wall("w1", [[0, 0], [20, 0]]), wall("w2", [[20, 0], [40, 0]])], blurred);
  const ground = stepAtWalls(blurred, steps);
  const model = defined(blurred(1, -2));
  // a meter from the free end a quarter of the way down to the foot
  assert.equal(round(ground(1, -2)), Math.round((model - (model - 80) / 4) * 100) / 100);
  assert.equal(round(ground(20, -2)), 80);
  assert.deepEqual(new Set(steps.map((s) => s.wall)), new Set(["w1", "w2"]));
});

test("a retaining wall's stretch with no step leaves the ground beside it as it is, though the stretch on has one", () => {
  // the step ends at e = 20
  const ending = (e: number, n: number) => (e < 20 ? blurred(e, n) : 82);
  const ground = stepAtWalls(ending, groundSteps([wall("w1", [[0, 0], [40, 0]])], ending));
  assert.equal(round(ground(10, -2)), 80);
  assert.equal(round(ground(23, -2)), 82);
});

test("a high retaining wall the model smooths over many meters is stepped up to its slope's top", () => {
  // a wall along n = 0 holding up 86 over 80, the model's slope from n = -2 to 9
  const wide = (_e: number, n: number) => (n <= -2 ? 80 : n >= 9 ? 86 : 80 + ((n + 2) / 11) * 6);
  const ground = stepAtWalls(wide, groundSteps([wall("w1", [[0, 0], [40, 0]])], wide));
  assert.deepEqual([1, 5, 8].map((n) => round(ground(20, n))), [86, 86, 86]);
});

test("on the high side, the ground is taken up to the highest top of the stretches it is beside, not the nearest's", () => {
  const step = (a: Point, b: Point, top: number): GroundStep => ({ wall: "w1", a, b, low: 1, foot: 80, footOut: 3, top, topIn: 6, shareA: 1, shareB: 1 });
  // walls along e = 0 and n = 0, holding up the ground northeast of them; inside their corner, 1 m from the first,
  // whose slope ran out along the other's at a lower top, and 4 m from the other
  const corner = [step([0, 0], [0, 10], 82), step([10, 0], [0, 0], 84)];
  const ground = stepAtWalls(() => 81, corner);
  assert.equal(ground(1, 4), 84);
  // on the low side of the nearest, its foot
  assert.equal(ground(-1, 4), 80);
});

test("a retaining wall with a bank going on up past it, not flattening within reach, leaves the ground as it is", () => {
  // the ground climbs 0.5 m a meter north of the wall for 20 m
  const bank = (_e: number, n: number) => (n <= -2 ? 80 : 81 + Math.min(n, 20) / 2);
  const ground = stepAtWalls(bank, groundSteps([wall("w1", [[0, 0], [40, 0]])], bank));
  assert.deepEqual([-1, 1, 3].map((n) => round(ground(20, n))), [-1, 1, 3].map((n) => round(bank(20, n))));
});

// the ground going on up past the wall's top between e = from and to, 2 m more over 4 m, then flat
const risingBehind = (from: number, to: number) => (e: number, n: number) =>
  e >= from && e <= to && n > 2 ? 84 + Math.min(n - 2, 4) / 2 : blurred(e, n);

test("ground rising on behind a wall that holds up lower ground on both sides is stepped only as far in as there", () => {
  const rising = risingBehind(15, 25);
  for (const walls of [[wall("w1", [[0, 0], [40, 0]])], [wall("w1", [[0, 0], [20, 0]]), wall("w2", [[20, 0], [40, 0]])]]) {
    const ground = stepAtWalls(rising, groundSteps(walls, rising));
    // up to the wall's top where the rest of it has its, the ground going on up past it as it is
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
  // the wall's faces along n = -1 going east and along n = 1 going west, the ground low south of it, high north
  const steps = groundSteps([wall("w1", [[0, -1], [40, -1], [40, 1], [0, 1]])], blurred);
  const lows = (n: number) => new Set(steps.filter((s) => s.a[1] === n && s.b[1] === n).map((s) => s.low));
  assert.deepEqual([...lows(-1)], [-1]);
  assert.deepEqual([...lows(1)], [1]);
});

// a wall along n = 0 holding up 83.5 over 81, on it a bench whose slope the model has too steep to be flat, and a bank up past it to 86 at n = 9
const benched = (_e: number, n: number) => (n <= -2 ? 81 : n <= 1 ? 81 + ((n + 2) / 3) * 2.3 : n <= 4 ? 83.3 + (n - 1) * 0.21 : Math.min(86, 83.93 + (n - 4) * 0.42));
const path = (line: Point[], more: Partial<Road> = {}): Road => ({ osm: "w9", kind: "footway", width: 2.5, layer: 0, bridge: false, tunnel: false, line, ...more });

test("a way along a wall's top is where the ground it holds up ends, not the top of the bank past the way", () => {
  const walls = [{ ...wall("w1", [[0, 0], [40, 0]]), height: 2 }];
  const at = (roads: Road[], barriers = walls) => [1, 2, 3, 6].map((n) => round(stepAtWalls(benched, groundSteps(barriers, benched, roads))(20, n)));
  const top = round(benched(20, 2));
  const along = path([[-5, 2], [45, 2]]);
  // level with the way up to it, and past it the bank as it is
  const stepped = [top, top, round(benched(20, 3)), round(benched(20, 6))];
  assert.deepEqual(at([along]), stepped);
  assert.deepEqual(at([path([[45, 2], [-5, 2]])]), stepped);
  assert.deepEqual(at([]), [86, 86, 86, 86]);
  // a way across the wall's line, one on a bridge, and steps tell nothing of it
  for (const other of [path([[20, -5], [20, 12]]), { ...along, bridge: true, deck: [90, 90] }, { ...along, kind: "steps" }]) {
    assert.deepEqual(at([other]), at([]));
  }
  // nor one lower than the wall is high, on the slope the model makes of it, or where its height is not known
  assert.deepEqual(at([along], [{ ...walls[0], height: 6 }]), at([]));
  assert.deepEqual(at([along], [{ ...walls[0], heightEstimated: true }]), at([]));
  // but one over half way up a wall too low to hold up all of the slope is on its top, which the model smooths lower
  assert.deepEqual(at([along], [{ ...walls[0], height: 3 }]), stepped);
});

test("beside a way along a wall's top the ground is not raised to what the wall holds up past the way's end", () => {
  const at = stepAtWalls(benched, groundSteps([{ ...wall("w1", [[0, 0], [40, 0]]), height: 2 }], benched, [path([[-5, 2], [20, 2]])]));
  assert.equal(round(at(30, 3)), 86);
  for (const e of [10, 15, 19]) {
    assert.equal(round(at(e, 3)), round(benched(e, 3)));
  }
});
