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
