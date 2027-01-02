import assert from "node:assert/strict";
import { test } from "node:test";
import { fillUnderFloatingParts, groundFloatingBuildings, inheritFromOutlines, markBuildingsWithParts, partOutlines, raiseRoofsOverRoads } from "./buildingParts.ts";
import type { Point } from "./geometry.ts";
import type { Building, MapFeatures, Rail, Road } from "./osm.ts";
import { defined } from "./testing.ts";

const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const building = (outer: Point[], extra: Partial<Building> = {}): Building => ({ osm: "w1", kind: "yes", part: false, hasParts: false, height: 10, minHeight: 0, polygon: { outer, holes: [] }, ...extra });
const part = (outer: Point[], extra: Partial<Building> = {}) => building(outer, { part: true, ...extra });
const road = (line: Point[], extra: Partial<Road> = {}): Road => ({ osm: "w2", kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line, ...extra });
const features = (buildings: Building[], roads: Road[] = [], rails: Rail[] = []) => ({ buildings, roads, rails }) as unknown as MapFeatures;

test("a part is of the outline that holds it, the smallest of nested ones, and not of one holding only its middle", () => {
  const whole = building(box(0, 0, 100, 100));
  const wing = building(box(0, 0, 40, 40));
  const inWing = part(box(10, 10, 20, 20));
  const outside = part(box(200, 0, 210, 10));
  assert.deepEqual([...partOutlines([whole, wing, inWing, outside])], [[inWing, wing]]);
  const chimney = part(box(0, 0, 40, 40));
  const pedestal = building(box(10, 10, 30, 30));
  assert.equal(partOutlines([pedestal, whole, chimney]).get(chimney), whole);
  const most = part(box(2, 0, 42, 40));
  assert.equal(partOutlines([whole, wing, most]).get(most), wing);
});

test("each of the things tagged on an outline goes to a part alone, an estimate as one", () => {
  const got = (tagged: Partial<Building>, own: Partial<Building> = {}) => {
    const p = part(box(1, 1, 5, 5), own);
    const count = inheritFromOutlines([building(box(0, 0, 10, 10), tagged), p]);
    return [count, { ...p, polygon: undefined, osm: undefined, kind: undefined, part: undefined, hasParts: undefined, height: undefined, minHeight: undefined }];
  };
  const taken = (tagged: Partial<Building>) => {
    const [count, p] = got(tagged);
    return [count, Object.fromEntries(Object.entries(p as object).filter(([, value]) => value !== undefined))];
  };
  for (const tagged of [{ material: "brick" }, { material: "brick", materialEstimated: true }, { colour: "red" }, { frameMaterial: "wood" }, { roofMaterial: "metal" }, { year: 1920 }, { startDate: "C20" }]) {
    assert.deepEqual(taken(tagged), [1, tagged]);
  }
  assert.deepEqual(taken({}), [0, {}]);
  const own = { material: "wood", colour: "blue", frameMaterial: "steel", roofMaterial: "glass", year: 2000 };
  assert.equal(got({ material: "brick", colour: "red", frameMaterial: "wood", roofMaterial: "metal", startDate: "C20" }, own)[0], 0);
  assert.equal(got({ year: 1920 }, { startDate: "C20" })[0], 0);
});

test("an outline has parts when they cover enough of it, and a nested one's parts count for both", () => {
  const marked = (...parts: Point[][]) => {
    const outline = building(box(0, 0, 40, 40));
    markBuildingsWithParts([outline, ...parts.map((outer) => part(outer))]);
    return outline.hasParts;
  };
  assert.equal(marked(box(0, 0, 40, 24)), true);
  assert.equal(marked(box(0, 0, 40, 16)), false);
  assert.equal(marked(box(0, 0, 40, 12), box(0, 20, 40, 32)), true);
  assert.equal(marked(), false);
  const [whole, wing] = [building(box(0, 0, 40, 40)), building(box(0, 0, 40, 30))];
  markBuildingsWithParts([whole, wing, part(box(0, 0, 40, 28))]);
  assert.deepEqual([whole.hasParts, wing.hasParts], [true, true]);
});

const outline = (extra: Partial<Building> = {}) => building(box(0, 0, 20, 20), { osm: "w9", kind: "church", hasParts: true, height: 30, ...extra });
const floating = (extra: Partial<Building> = {}) => part(box(5, 5, 15, 15), { minHeight: 8, ...extra });

test("under a part that starts higher than anything under it, its outline is filled in as it is", () => {
  const looks = { colour: "red", roofColour: "black", material: "brick", frameMaterial: "wood", special: true, worship: true, lattice: true };
  const above = floating();
  assert.deepEqual(fillUnderFloatingParts(features([outline({ ...looks, minHeight: 1 }), above])), [
    { ...looks, osm: "w9", kind: "church", part: true, hasParts: false, height: 8, minHeight: 1, polygon: above.polygon },
  ]);
  assert.deepEqual(Object.keys(defined(fillUnderFloatingParts(features([outline(), floating()]))[0])).sort(), ["hasParts", "height", "kind", "minHeight", "osm", "part", "polygon"]);
});

test("nothing is filled under a part that is held up, meant to overhang, or over a way", () => {
  const filled = (buildings: Building[], roads: Road[] = [], rails: Rail[] = []) => fillUnderFloatingParts(features(buildings, roads, rails)).length;
  assert.equal(filled([outline(), floating()]), 1);
  assert.equal(filled([outline(), floating({ minHeight: 0 })]), 0);
  assert.equal(filled([outline(), floating({ kind: "balcony" })]), 0);
  assert.equal(filled([outline({ hasParts: false }), floating()]), 0);
  assert.equal(filled([outline({ minHeight: 8 }), floating()]), 0);
  assert.equal(filled([outline(), floating(), part(box(0, 0, 20, 20), { height: 8 })]), 0);
  assert.equal(filled([outline(), floating(), part(box(0, 0, 20, 20), { minHeight: 8, height: 12 })]), 2);
  const across = road([[-5, 10], [25, 10]]);
  assert.equal(filled([outline(), floating()], [across]), 0);
  assert.equal(filled([outline(), floating()], [], [{ ...across, kind: "rail" }]), 0);
  assert.equal(filled([outline(), floating()], [road(across.line, { passage: true })]), 1);
  assert.equal(filled([outline(), floating()], [road(across.line, { tunnel: true })]), 1);
  assert.equal(filled([outline(), floating()], [road([[-5, 5], [25, 5]])]), 1);
  assert.equal(filled([outline(), floating()], [road([[-5, 5], [5, 5]])]), 1);
  assert.equal(filled([outline(), floating()], [road([[0, 10], [5.5, 10]])]), 0);
  assert.equal(filled([outline(), part(box(5, 5, 5.6, 15), { minHeight: 8 })], [road([[5.3, 0], [5.3, 20]])]), 0);
});

test("a building left floating over nothing is brought to the ground, its storeys counting the ones below", () => {
  const grounded = (extra: Partial<Building>, others: Building[] = [], roads: Road[] = [], through?: (r: Road) => boolean) => {
    const b = building(box(0, 0, 20, 20), { minHeight: 6, levels: 3, ...extra });
    groundFloatingBuildings(features([b, ...others], roads), through);
    return [b.minHeight, b.levels];
  };
  assert.deepEqual(grounded({}), [0, 5]);
  assert.deepEqual(grounded({ levels: undefined as unknown as number }), [0, undefined]);
  for (const extra of [{ part: true }, { hasParts: true }, { shelter: "roof" }, { kind: "bridge" }]) {
    assert.deepEqual(grounded(extra as Partial<Building>), [6, 3], JSON.stringify(extra));
  }
  assert.deepEqual(grounded({}, [building(box(0, 0, 20, 14))]), [6, 3]);
  assert.deepEqual(grounded({}, [building(box(0, 0, 20, 6))]), [0, 5]);
  assert.deepEqual(grounded({}, [building(box(0, 0, 20, 20), { minHeight: 6 })]), [0, 5]);
  const across = road([[-5, 10], [25, 10]]);
  assert.deepEqual(grounded({}, [], [across]), [6, 3]);
  assert.deepEqual(grounded({}, [], [across], (r) => r === across), [0, 5]);
  assert.deepEqual(grounded({}, [], [road(across.line, { tunnel: true })]), [0, 5]);
});

test("a low roof over a road for vehicles is raised over it", () => {
  const raised = (line: Point[], roof: Partial<Building> = {}, extra: Partial<Road> = {}) => {
    const b = building(box(0, 0, 10, 10), { shelter: "roof", height: 3, heightEstimated: true, ...roof });
    raiseRoofsOverRoads(features([b], [road(line, extra)]));
    return [b.height, b.heightEstimated];
  };
  const across: Point[] = [[-20, 5], [30, 5]];
  assert.deepEqual(raised(across), [5, undefined]);
  assert.deepEqual(raised([[-20, -20], [30, 30]]), [5, undefined]);
  assert.deepEqual(raised([[5, -30], [5, 5]]), [5, undefined]);
  assert.deepEqual(raised([[5, 5]]), [5, undefined]);
  assert.deepEqual(raised([[-20, 15], [30, 15]]), [3, true]);
  assert.deepEqual(raised(across, {}, { kind: "footway" }), [3, true]);
  assert.deepEqual(raised(across, {}, { tunnel: true }), [3, true]);
  assert.deepEqual(raised(across, { shelter: "carport" }), [3, true]);
  assert.deepEqual(raised(across, { shelter: undefined as unknown as string }), [3, true]);
  assert.deepEqual(raised(across, { heightEstimated: false }), [3, false]);
  assert.deepEqual(raised(across, { height: 8 }), [8, true]);
});
