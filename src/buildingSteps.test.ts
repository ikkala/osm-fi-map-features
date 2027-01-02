import assert from "node:assert/strict";
import { test } from "node:test";
import { buildingSteps } from "./buildingSteps.ts";
import type { Point } from "./geometry.ts";
import type { Building } from "./osm.ts";
import { stepAtWalls } from "./retainingWalls.ts";
import { byNorthing } from "./testing.ts";

function building(osm: string, outer: Point[], extra: Partial<Building> = {}): Building {
  return { osm, kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

// as the elevation model has it: the slope under the box goes on out of its south wall, down to the street
const hill = (e: number, n: number) => (e < 0 || e > 40 ? 80 : n <= -4 ? 80 : n >= 2 ? 90 : 80 + ((n + 4) / 6) * 10);
const round = (h: number | undefined) => (h === undefined ? undefined : Math.round(h * 100) / 100);
const box: Point[] = [[0, 0], [40, 0], [40, 20], [0, 20]];

test("a building's wall steps the ground down outside it, to the slope's foot, its insides left as they are", () => {
  for (const outer of [box, [...box].reverse()]) {
    const ground = stepAtWalls(hill, buildingSteps([building("w1", outer)], [], hill));
    assert.deepEqual([-3, -1, 0, 1, 5].map((n) => round(ground(20, n))), [80, 80, 80, round(hill(20, 1)), 90]);
  }
});

test("a building on even ground or a long slope going on past reach steps nothing", () => {
  const slope = byNorthing((n) => 80 + n / 2);
  assert.deepEqual(buildingSteps([building("w1", box)], [], () => 80), []);
  assert.deepEqual(buildingSteps([building("w1", box)], [], slope), []);
});

test("a building on the edge of a bank falling away from it, its ground level inside, steps nothing", () => {
  const bank = byNorthing((n) => (n >= 0 ? 90 : n <= -4 ? 80 : 90 + n * 2.5));
  assert.deepEqual(buildingSteps([building("w1", box)], [], bank), []);
});

test("a wall over a bank down to the water steps nothing", () => {
  const river = { outer: [[-10, -20], [50, -20], [50, -3], [-10, -3]] satisfies Point[], holes: [] };
  assert.deepEqual(buildingSteps([building("w1", box)], [], hill, [river]), []);
});

test("a wall with a dam within its slope's reach steps nothing there", () => {
  const steps = buildingSteps([building("w1", box)], [], hill, [], [{ line: [[20, -3], [20, -10]] }]);
  const middles = steps.filter((s) => s.a[1] === 0 && s.b[1] === 0).map((s) => (s.a[0] + s.b[0]) / 2);
  assert.ok(middles.length > 0 && middles.every((e) => Math.abs(e - 20) > 4));
});

test("a dam's line is open between its ends, its outline closed", () => {
  const roundTheFront: Point[] = [[-10, -2], [-10, -40], [50, -40], [50, -2]];
  const count = (dams: { line?: Point[]; outline?: Point[] }[]) => buildingSteps([building("w1", box)], [], hill, [], dams).length;
  assert.ok(count([]) > 0);
  assert.equal(count([{ line: roundTheFront }]), count([]));
  assert.equal(count([{ outline: roundTheFront }]), 0);
});

test("a wall with steps climbing its slope steps nothing there", () => {
  const ways = [{ line: [[20, -6], [20, 0]] satisfies Point[], width: 2, kind: "steps" }];
  const steps = buildingSteps([building("w1", box)], ways, hill);
  const middles = steps.filter((s) => s.a[1] === 0 && s.b[1] === 0).map((s) => (s.a[0] + s.b[0]) / 2);
  assert.ok(middles.length > 0 && middles.every((e) => Math.abs(e - 20) > 4));
});

test("walls not standing on the ground step nothing: shelters, lattices, raised buildings and parts", () => {
  const steps = buildingSteps(
    [
      building("w1", box, { shelter: "roof" }),
      building("w2", box, { lattice: true }),
      building("w3", box, { minHeight: 3 }),
      building("w4", box, { part: true }),
    ],
    [],
    hill,
  );
  assert.deepEqual(steps, []);
});

test("a part in no outline stands on its own walls; one in an outline steps nothing, the outline's walls do", () => {
  const ground = stepAtWalls(hill, buildingSteps([building("w5", box, { part: true })], [], hill));
  assert.deepEqual([-1, 0].map((n) => round(ground(20, n))), [80, 80]);
  const held = buildingSteps([building("w6", box), building("w7", [[5, 0], [35, 0], [35, 10], [5, 10]], { part: true })], [], hill);
  assert.ok(held.length > 0);
  assert.deepEqual([...new Set(held.map((step) => step.wall))], ["w6"]);
});

test("a wall is not stepped where a way goes through it, nor where another building stands outside it", () => {
  const passage = { line: [[10, -10], [10, 10]] satisfies Point[], width: 4 };
  const endingAtWall = { line: [[30, -10], [30, 0]] satisfies Point[], width: 2 };
  const inFront = building("w2", [[18, -6], [22, -6], [22, 0], [18, 0]], { height: 3 });
  const steps = buildingSteps([building("w1", box), inFront], [passage, endingAtWall], hill).filter((s) => s.wall === "w1" && s.a[1] === 0 && s.b[1] === 0);
  const middles = steps.map((s) => (s.a[0] + s.b[0]) / 2);
  const marginM = 1;
  assert.ok(middles.every((e) => Math.abs(e - 10) >= passage.width / 2 + marginM && (e < 18 || e > 22)));
  assert.ok(middles.some((e) => e > 29 && e < 31));
  const buildingOnLeft = steps.every((s) => s.a[0] < s.b[0]);
  assert.ok(buildingOnLeft && steps.every((s) => s.low === -1));
});

const turn = ([e, n]: Point): Point => [1000 + e * 0.8 - n * 0.6, 2000 + e * 0.6 + n * 0.8];
const back = ([e, n]: Point): Point => [(e - 1000) * 0.8 + (n - 2000) * 0.6, (n - 2000) * 0.8 - (e - 1000) * 0.6];

test("the steps turn and move with the ground, the walls and what is by them", () => {
  const ways = [
    { line: [[12, 6], [8, -9]] satisfies Point[], width: 2 },
    { line: [[46, 12], [34, 9]] satisfies Point[] },
    { line: [[30, -6], [31, 0]] satisfies Point[], width: 2, kind: "steps" },
  ];
  const dams = [{ line: [[22, -3], [23, -8]] satisfies Point[] }];
  const inFront = building("w2", [[16, -6], [18, -6], [18, 0], [16, 0]]);
  const river = { outer: [[35, -20], [50, -20], [50, -4], [35, -4]] satisfies Point[], holes: [] };
  const straight = buildingSteps([building("w1", box), inFront], ways, hill, [river], dams);
  const turned = buildingSteps(
    [building("w1", box.map(turn)), building("w2", inFront.polygon.outer.map(turn))],
    ways.map((way) => ({ ...way, line: way.line.map(turn) })),
    (e, n) => hill(...back([e, n])),
    [{ outer: river.outer.map(turn), holes: [] }],
    dams.map(({ line }) => ({ line: line.map(turn) })),
  );
  const rows = (steps: typeof straight, point: (p: Point) => Point) =>
    steps.map((s) => [s.wall, ...[...point(s.a), ...point(s.b), s.foot, s.footOut].map((v) => round(v))].join(" ")).sort();
  assert.ok(straight.length > 0);
  assert.deepEqual(rows(turned, back), rows(straight, (p) => p));
});

test("a wall's stretches cover it once, end to end", () => {
  const front = buildingSteps([building("w1", box)], [], hill)
    .filter((s) => s.a[1] === 0 && s.b[1] === 0)
    .sort((p, q) => p.a[0] - q.a[0]);
  assert.equal(front[0]?.a[0], 0);
  assert.equal(front.at(-1)?.b[0], 40);
  assert.ok(front.every((s, i) => s.b[0] > s.a[0] && (i === 0 || s.a[0] === front[i - 1]?.b[0])));
});

const frontMiddles = (steps: ReturnType<typeof buildingSteps>) => steps.filter((s) => s.a[1] === 0 && s.b[1] === 0).map((s) => (s.a[0] + s.b[0]) / 2);

test("a way of no known width opens a gap of a few meters, one ending inside at the wall too, one short of it none", () => {
  const middles = (line: Point[]) => frontMiddles(buildingSteps([building("w1", box)], [{ line }], hill));
  const all = frontMiddles(buildingSteps([building("w1", box)], [], hill));
  const cut = all.filter((e) => !middles([[20, -10], [20, 10]]).includes(e));
  assert.ok(cut.length > 0 && cut.every((e) => Math.abs(e - 20) < 3));
  assert.ok(middles([[20, 10], [20, 0]]).length < all.length);
  assert.deepEqual(middles([[20, -10], [20, -3]]), all);
});

test("a dam passing a wall farther than its slope reaches leaves it stepped", () => {
  const dam = { line: [[10, -30], [70, -1]] satisfies Point[] };
  assert.deepEqual(frontMiddles(buildingSteps([building("w1", box)], [], hill, [], [dam])), frontMiddles(buildingSteps([building("w1", box)], [], hill)));
});

test("a bank with water a little past its foot steps nothing", () => {
  const river = { outer: [[-10, -20], [50, -20], [50, -5.5], [-10, -5.5]] satisfies Point[], holes: [] };
  assert.deepEqual(frontMiddles(buildingSteps([building("w1", box)], [], hill, [river])), []);
});

test("unknown ground inside a wall, and a fall too low to be a step, step nothing", () => {
  const unknownInside = (e: number, n: number) => (n > 0 ? undefined : hill(e, n));
  assert.deepEqual(frontMiddles(buildingSteps([building("w1", box)], [], unknownInside)), []);
  const low = byNorthing((n) => (n <= -1 ? 80 : n >= 2 ? 80.9 : 80 + (n + 1) * 0.3));
  assert.deepEqual(buildingSteps([building("w1", box)], [], low), []);
});
