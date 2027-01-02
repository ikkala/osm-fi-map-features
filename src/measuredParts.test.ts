import assert from "node:assert/strict";
import { test } from "node:test";
import { ringArea, type Point } from "./geometry.ts";
import { splitByMeasuredParts } from "./measuredParts.ts";
import type { Building, Road } from "./osm.ts";
import type { MeasuredPart } from "./roofTops.ts";
import { without } from "./testing.ts";

const BASE = 90;

function rectangle(x: number, y: number, width: number, depth: number): Point[] {
  return [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]];
}

function outline(extra: Partial<Building> = {}): Building {
  return {
    osm: "w1",
    kind: "apartments",
    part: false,
    hasParts: false,
    height: 20,
    minHeight: 0,
    base: BASE,
    levels: 6,
    roofShape: "gabled",
    roofShapeEstimated: true,
    name: "Talo",
    material: "brick",
    polygon: { outer: rectangle(0, 0, 40, 10), holes: [] },
    ...extra,
  };
}

function part(x: number, width: number, top: number, y = 0, depth = 10): MeasuredPart {
  return { polygon: { outer: rectangle(x, y, width, depth), holes: [] }, top: BASE + top };
}

const area = (b: Building) => Math.abs(ringArea(b.polygon.outer));

function bounds(p: Building | undefined) {
  const xs = p?.polygon.outer.map(([x]) => x) ?? [];
  const ys = p?.polygon.outer.map(([, y]) => y) ?? [];
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

test("an outline over parts of clearly different heights becomes an outline with parts of their heights", () => {
  const b = outline();
  const [hall, link, towerInTwo] = [part(0, 15, 9), part(15, 5, 5), [part(20, 12, 24), part(32, 8, 23.5)]];
  const { split, parts } = splitByMeasuredParts([b], [hall, link, ...towerInTwo]);
  assert.equal(split, 1);
  assert.equal(b.hasParts, true);
  assert.deepEqual(parts.map((p) => p.height).sort((x, y) => x - y), [5, 9, 24]);
  assert.ok(parts.every((p) => p.part && !p.hasParts && p.base === BASE && p.material === "brick"));
  const tower = parts.find((p) => p.height === 24);
  assert.ok(tower);
  assert.ok(Math.abs(area(tower) - 200) < 1e-6);
  assert.ok(parts.every((p) => p.roofShape === undefined && p.name === undefined && p.levels !== undefined && p.levels >= 1));
  assert.deepEqual(new Set(parts.map((p) => p.osm)), new Set(["w1:1", "w1:2", "w1:3"]));
});

test("the parts do not take the outline's gambrel or round roof", () => {
  const { parts } = splitByMeasuredParts([outline({ roofGambrel: true }), outline({ roofRound: true })], [part(0, 20, 6), part(20, 20, 22)]);
  assert.equal(parts.length, 4);
  assert.ok(parts.every((p) => p.roofGambrel === undefined && p.roofRound === undefined));
});

test("an outline's entrances go to the parts they are on, and leave the outline", () => {
  const b = outline({ entrances: [{ at: [5, 0], kind: "main" }, { at: [36, 10], kind: "yes" }] });
  const { parts } = splitByMeasuredParts([b], [part(0, 15, 9), part(15, 25, 24)]);
  assert.equal(b.entrances, undefined);
  const hall = parts.find((p) => p.height === 9);
  const tower = parts.find((p) => p.height === 24);
  assert.deepEqual(hall?.entrances?.map((e) => e.kind), ["main"]);
  assert.deepEqual(tower?.entrances?.map((e) => e.kind), ["yes"]);
});

test("what no measured part covers goes to the part nearest it", () => {
  const b = outline();
  const { parts } = splitByMeasuredParts([b], [part(0, 16, 6), part(16, 20, 22)]);
  const tower = parts.find((p) => p.height === 22);
  assert.ok(tower);
  assert.ok(Math.abs(area(tower) - 240) < 1e-6);
  assert.ok(Math.abs(parts.reduce((sum, p) => sum + area(p), 0) - 400) < 1e-6);
});

test("a sliver the parts leave along the outline goes to the part it runs along, not as a thin wall to a taller one", () => {
  const b = outline();
  const inset = (x: number, width: number, top: number) => part(x, width, top, 0.2, 9.6);
  const { parts } = splitByMeasuredParts([b], [inset(0.2, 27.8, 24), inset(28, 11.8, 6)]);
  const hall = bounds(parts.find((p) => p.height === 6));
  const tower = bounds(parts.find((p) => p.height === 24));
  assert.deepEqual([hall.maxX, hall.minY, hall.maxY], [40, 0, 10]);
  assert.deepEqual([tower.minX, tower.minY, tower.maxY], [0, 0, 10]);
  assert.ok(tower.maxX < 28.5, `the tower reaches ${tower.maxX}`);
  assert.ok(Math.abs(parts.reduce((sum, p) => sum + area(p), 0) - 400) < 1e-6);
});

test("a narrow part goes to a lower one beside it, not to stand over it as a thin wall, and stays a ledge before a higher one", () => {
  const southRim = part(0, 40, 21, 0, 1.5);
  const { parts } = splitByMeasuredParts([outline()], [southRim, part(0, 20, 11, 1.5, 8.5), part(20, 20, 27, 1.5, 8.5)]);
  assert.deepEqual(parts.map((p) => p.height).sort((x, y) => x - y), [11, 21, 27]);
  const hall = bounds(parts.find((p) => p.height === 11));
  const ledge = bounds(parts.find((p) => p.height === 21));
  assert.deepEqual([hall.minX, hall.minY, hall.maxY], [0, 0, 10]);
  assert.ok(ledge.minX >= 20 && ledge.minY === 0 && ledge.maxY === 1.5, `the ledge is ${JSON.stringify(ledge)}`);
  assert.ok(Math.abs(parts.reduce((sum, p) => sum + area(p), 0) - 400) < 1e-6);
  // the leg's far end is out of the hall's reach, but touches nothing higher
  const leg = { polygon: { outer: [[0, 6], [20, 6], [20, 7.5], [1.5, 7.5], [1.5, 10], [0, 10]] satisfies Point[], holes: [] }, top: BASE + 24 };
  const legged = splitByMeasuredParts([outline()], [part(0, 20, 6, 0, 6), part(20, 20, 30), leg]).parts;
  assert.deepEqual(legged.map((p) => p.height).sort((x, y) => x - y), [6, 30]);
  const narrowTower = part(0, 40, 24, 0.3, 0.6);
  assert.equal(splitByMeasuredParts([outline()], [narrowTower, part(0, 40, 6, 0.9, 9.1)]).split, 0);
  const canopy = part(0, 40, 4, 0, 2);
  assert.deepEqual(splitByMeasuredParts([outline()], [canopy, part(0, 40, 20, 2, 8)]).parts.map((p) => p.height).sort((x, y) => x - y), [4, 20]);
});

test("an outline is left as it is when its parts are of about one height, cover too little of it, or it is no ordinary building", () => {
  const near = outline();
  assert.equal(splitByMeasuredParts([near], [part(0, 20, 18), part(20, 20, 21)]).split, 0);
  assert.equal(near.hasParts, false);
  assert.equal(splitByMeasuredParts([outline()], [part(0, 10, 6), part(10, 10, 22)]).split, 0);
  assert.equal(splitByMeasuredParts([outline({ hasParts: true })], [part(0, 20, 6), part(20, 20, 22)]).split, 0);
  assert.equal(splitByMeasuredParts([without(outline(), "base")], [part(0, 20, 6), part(20, 20, 22)]).split, 0);
  const [tooSmall, tooLow] = [part(39.5, 0.5, 4), part(0, 20, 1)];
  assert.equal(splitByMeasuredParts([outline()], [part(0, 39.5, 18), tooSmall]).split, 0);
  assert.equal(splitByMeasuredParts([outline()], [tooLow, part(20, 20, 18)]).split, 0);
});

test("an outline a way runs into or through, or a tunnel's room reaches, is left as it is", () => {
  const road = (line: Point[]): Road => ({ osm: "w9", kind: "service", width: 3, layer: 0, bridge: false, tunnel: false, line });
  const split = [part(0, 20, 6), part(20, 20, 22)];
  assert.equal(splitByMeasuredParts([outline()], split, [road([[5, -5], [5, 3]])]).split, 0);
  assert.equal(splitByMeasuredParts([outline()], split, [road([[10, -5], [12, 15]])]).split, 0);
  assert.equal(splitByMeasuredParts([outline()], split, [road([[-5, -5], [50, -5]])]).split, 1);
  assert.equal(splitByMeasuredParts([outline()], split, [{ ...road([[-5, -2], [50, -2]]), tunnel: true }]).split, 0);
});

test("an outline whose parts reach nowhere near its storeys, but for a rim of them, is left as it is", () => {
  const tower = outline({ levels: 12, height: 40 });
  const stoodBefore = [part(0, 20, 11, 0, 9.2), part(20, 20, 11, 0, 9.2)];
  const neighboursRim = part(0, 40, 36, 9.3, 0.7);
  assert.equal(splitByMeasuredParts([tower], [...stoodBefore, neighboursRim]).split, 0);
  assert.deepEqual([tower.hasParts, tower.height], [false, 40]);
  // parts a little low for the storeys, a tower on a part of the outline, and storeys not known are split
  assert.equal(splitByMeasuredParts([outline({ levels: 12 })], [part(0, 20, 14), part(20, 20, 26)]).split, 1);
  assert.equal(splitByMeasuredParts([outline({ levels: 12 })], [part(0, 34, 6), part(34, 6, 36)]).split, 1);
  assert.equal(splitByMeasuredParts([without(outline(), "levels")], [part(0, 20, 5), part(20, 20, 11)]).split, 1);
});

const halves = () => [part(0, 20, 6), part(20, 20, 22)];
const splits = (b: Building, roads: Road[] = [], parts = halves()) => splitByMeasuredParts([b], parts, roads).split;
const way = (line: Point[], extra: Partial<Road> = {}): Road => ({ osm: "w9", kind: "service", width: 4, layer: 0, bridge: false, tunnel: false, line, ...extra });

test("only a tunnel reaches past its line, its half width and a metre, and a way run through a passage is no tunnel", () => {
  assert.equal(splits(outline(), [way([[-5, -2.9], [50, -2.9]], { tunnel: true })]), 0);
  assert.equal(splits(outline(), [way([[-5, -3.1], [50, -3.1]], { tunnel: true })]), 1);
  assert.equal(splits(outline(), [way([[-2.9, -9], [-2.9, -2]], { tunnel: true })]), 1);
  assert.equal(splits(outline(), [way([[-5, -2.9], [50, -2.9]])]), 1);
  assert.equal(splits(outline(), [way([[-5, -2.9], [50, -2.9]], { tunnel: true, passage: true })]), 1);
  assert.equal(splits(outline(), [way([[-5, -2.9], [50, -2.9]], { tunnel: true, atGrade: true })]), 1);
  const courtyard: Point[] = rectangle(18, 3, 4, 4);
  assert.equal(splits(outline({ polygon: { outer: rectangle(0, 0, 40, 10), holes: [courtyard] } }), [way([[19, 5], [21, 5]])]), 1);
  assert.equal(splits(outline({ polygon: { outer: rectangle(0, 0, 40, 10), holes: [courtyard] } }), [way([[19, 5], [30, 5]])]), 0);
});

test("a building with a passage or roof faces is not split, and one with no passage in its list is", () => {
  assert.equal(splits(outline({ passages: [{ from: [0, 4], to: [0, 6], height: 3 }] })), 0);
  assert.equal(splits(outline({ passages: [] })), 1);
  assert.equal(splits(outline({ roofFaces: { rings: [], heights: [] } as unknown as NonNullable<Building["roofFaces"]> })), 0);
});

test("an entrance on a courtyard's wall goes to the part whose courtyard it is on", () => {
  const b = outline({ polygon: { outer: rectangle(0, 0, 40, 10), holes: [rectangle(25, 4, 6, 2)] }, entrances: [{ at: [28, 4], kind: "yes" }] });
  const { parts } = splitByMeasuredParts([b], halves());
  assert.deepEqual(parts.map((p) => [p.height, p.entrances?.length ?? 0]).sort(([x], [y]) => (x ?? 0) - (y ?? 0)), [[6, 0], [22, 1]]);
});

test("parts a storey and a half apart are one part, their height the larger area's", () => {
  const { parts } = splitByMeasuredParts([outline()], [part(0, 10, 6), part(10, 5, 7.4), part(15, 25, 24)]);
  assert.deepEqual(parts.map((p) => [p.height, Math.round(area(p))]), [[6, 150], [24, 250]]);
  const chained = splitByMeasuredParts([outline()], [part(0, 5, 6), part(5, 10, 7.4), part(15, 5, 8.8), part(20, 20, 24)]);
  assert.deepEqual(chained.parts.map((p) => Math.round(p.height * 10) / 10), [7.4, 24]);
});
