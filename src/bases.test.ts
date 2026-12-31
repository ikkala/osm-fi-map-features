import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PLINTH_M, setBuildingBases } from "./bases.ts";
import type { Point } from "./geometry.ts";
import type { Area, Building } from "./osm.ts";

function square(x: number, size: number, extra: Partial<Building> = {}): Building {
  const outer: Point[] = [[x, 0], [x + size, 0], [x + size, size], [x, size]];
  return { osm: `w${x}`, kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

// a slope up to the east, with a hump on a building's west edge between its corners
const heightAt = (e: number, n: number) => (e < 200 ? 100 + e / 2 + (e === 0 && n === 4 ? 5.5 : 0) : undefined);

test("setBuildingBases stands buildings at their highest ground, at most MAX_PLINTH_M over their lowest", () => {
  const house = square(0, 10);
  const long = square(40, 40);
  const shelter = square(100, 4, { shelter: "roof" });
  const outside = square(300, 10);
  assert.equal(setBuildingBases([house, long, shelter, outside], heightAt), 2);
  assert.equal(house.base, 105.5);
  assert.equal(long.base, 120 + MAX_PLINTH_M);
  assert.deepEqual([shelter.base, outside.base], [undefined, undefined]);
});

test("setBuildingBases raises a building whose roof would be under a door of its to its height over that door", () => {
  const stairHall = square(0, 10, { height: 3.5, entrances: [{ at: [0, 5], kind: "yes" }, { at: [10, 5], kind: "yes" }] });
  const tallEnough = square(0, 10, { height: 9, entrances: [{ at: [0, 5], kind: "yes" }, { at: [10, 5], kind: "yes" }] });
  const guessedDoor = square(0, 10, { height: 3.5, entrances: [{ at: [0, 5], kind: "yes" }, { at: [10, 5], kind: "yes", guessed: true }] });
  const raised: Building[] = [];
  setBuildingBases([stairHall, tallEnough, guessedDoor], heightAt, [], raised);
  assert.deepEqual([stairHall.base, stairHall.height, raised], [100, 8.5, [stairHall]]);
  assert.deepEqual([tallEnough.height, guessedDoor.height], [9, 3.5]);
});

test("setBuildingBases stands a carport at its highest ground as a building, not at its lowest corner as a shelter", () => {
  const carport = square(20, 6, { kind: "carport", shelter: "carport", height: 3, heightEstimated: true });
  const shelter = square(40, 6, { kind: "roof", shelter: "roof", height: 3 });
  assert.equal(setBuildingBases([carport, shelter], heightAt), 1);
  assert.deepEqual([carport.base, carport.height, shelter.base], [113, 3, undefined]);
});

test("setBuildingBases gives parts the base of their building", () => {
  const outline = square(0, 30, { hasParts: true });
  const low = square(0, 5, { part: true });
  const high = square(20, 5, { part: true });
  setBuildingBases([outline, low, high], heightAt);
  assert.deepEqual([outline.base, low.base, high.base], [106, 106, 106]);
});

test("setBuildingBases gives a part in nested outlines the base of the smallest, whichever comes first", () => {
  const around = square(0, 40, { hasParts: true });
  const inner = square(20, 10, { hasParts: true });
  const part = square(22, 5, { part: true });
  for (const buildings of [[around, inner, part], [inner, around, part]]) {
    setBuildingBases(buildings, heightAt);
    assert.deepEqual([around.base, inner.base, part.base], [106, 115, 115]);
  }
});

test("setBuildingBases gives a building and each part its own lowest ground, along holes too, as its low", () => {
  const outline = square(0, 30, { hasParts: true });
  const low = square(0, 5, { part: true });
  const high = square(20, 5, { part: true });
  const shelter = square(100, 4, { shelter: "roof" });
  setBuildingBases([outline, low, high, shelter], heightAt);
  assert.deepEqual([outline.low, low.low, high.low, shelter.low], [100, 100, 110, undefined]);
  const sunkenYard = (e: number, n: number) => (e >= 10 && e <= 20 && n >= 10 && n <= 20 ? 98 : 100);
  const yard: Point[] = [[10, 10], [10, 20], [20, 20], [20, 10]];
  const block = square(0, 30, { polygon: { outer: square(0, 30).polygon.outer, holes: [yard] } });
  setBuildingBases([block], sunkenYard);
  assert.deepEqual([block.base, block.low], [100, 98]);
});

test("setBuildingBases stands a building at the ground by its OSM entrance, a main one first", () => {
  const main = square(0, 10, { entrances: [{ at: [8, 0], kind: "yes" }, { at: [2, 0], kind: "main" }] });
  const staircase = square(0, 10, { entrances: [{ at: [6, 10], kind: "staircase" }] });
  const guessedAndService = square(0, 10, { entrances: [{ at: [2, 0], kind: "main", guessed: true }, { at: [4, 0], kind: "service" }] });
  setBuildingBases([main, staircase, guessedAndService], heightAt);
  const highestGround = 105.5;
  assert.deepEqual([main.base, staircase.base, guessedAndService.base], [101, 103, highestGround]);
  const outline = square(0, 30, { hasParts: true, entrances: [{ at: [10, 0], kind: "main" }] });
  const part = square(20, 5, { part: true });
  setBuildingBases([outline, part], heightAt);
  assert.deepEqual([outline.base, part.base], [105, 105]);
});

test("setBuildingBases stands a building over a tunnel in a cut on the tunnel's lid", () => {
  const station = square(0, 10, { entrances: [{ at: [2, 0], kind: "main" }] });
  const beside = square(40, 10);
  const lid = { line: [[-10, 5], [20, 5]] satisfies Point[], lid: [108, 110] };
  setBuildingBases([station, beside], heightAt, [lid]);
  // the lid's top at the last point sampled inside the building, e = 8
  assert.equal(Math.round((station.base ?? 0) * 100) / 100, 109.2);
  assert.equal(beside.base, 125);
});

test("setBuildingBases stands an open shelter over a tunnel in a cut on the lid, and others get no base", () => {
  const platformRoof = square(0, 10, { kind: "roof", shelter: "roof" });
  const busShelter = square(40, 4, { kind: "roof", shelter: "public_transport" });
  const lid = { line: [[-10, 5], [20, 5]] satisfies Point[], lid: [108, 108] };
  setBuildingBases([platformRoof, busShelter], heightAt, [lid]);
  assert.deepEqual([platformRoof.base, busShelter.base], [108, undefined]);
});

test("setBuildingBases stands a canopy reaching over a platform on the platform's top, not over the tracks beside it", () => {
  const platform: Area = { osm: "r7", kind: "platform", top: 96, polygon: { outer: [[2, -20], [8, -20], [8, 30], [2, 30]], holes: [] } };
  const canopy = square(0, 10, { kind: "roof", shelter: "roof" });
  const elsewhere = square(40, 4, { kind: "roof", shelter: "roof" });
  setBuildingBases([canopy, elsewhere], heightAt, [], [], [platform]);
  assert.deepEqual([canopy.base, elsewhere.base], [96, undefined]);
});

test("setBuildingBases stands a canopy over a rising platform on its highest top under the canopy", () => {
  const platform: Area = {
    osm: "r7",
    kind: "platform",
    top: 96,
    slope: { ends: [[5, -20], [5, 30]], tops: [96, 97] },
    polygon: { outer: [[2, -20], [8, -20], [8, 30], [2, 30]], holes: [] },
  };
  const canopy = square(0, 10, { kind: "roof", shelter: "roof" });
  setBuildingBases([canopy], heightAt, [], [], [platform]);
  const topAtNorthEdge = 96.6;
  assert.ok(Math.abs((canopy.base ?? 0) - topAtNorthEdge) < 1e-9, String(canopy.base));
});

test("setBuildingBases counts the minHeight of a raised part with nothing under it from its own highest ground", () => {
  const outline = square(0, 30, { hasParts: true, entrances: [{ at: [2, 0], kind: "main" }] });
  // thinner than a storey, a canopy is lifted whole; floors over a passage keep their top
  const canopy = square(20, 5, { part: true, minHeight: 3, height: 4 });
  const arcade = square(10, 5, { part: true, minHeight: 3, height: 20 });
  const lower = square(0, 5, { part: true, minHeight: 0, height: 6 });
  const upper = square(0, 5, { part: true, minHeight: 6, height: 20 });
  setBuildingBases([outline, canopy, arcade, lower, upper], heightAt);
  assert.deepEqual([canopy.base, canopy.minHeight, canopy.height], [101, 14.5, 15.5]);
  assert.deepEqual([arcade.minHeight, arcade.height], [9.5, 20]);
  assert.deepEqual([upper.minHeight, upper.height], [6, 20]);
});

test("an open roof of an estimated height is raised to leave room over the ways under it, on a slope", () => {
  const roof = square(0, 10, { kind: "roof", shelter: "roof", height: 2.5, heightEstimated: true });
  const tagged = square(20, 10, { kind: "roof", shelter: "roof", height: 2.5 });
  const walk = { line: [[-5, 5], [35, 5]] as Point[] };
  setBuildingBases([roof, tagged], heightAt, [], [], [], [walk]);
  // it stands at its lowest corner, 100, and the way's highest ground sampled under it is 104.5 to 105
  assert.ok(roof.height >= 104.5 - 100 + 2.8 - 1e-9 && roof.height <= 105 - 100 + 2.8 + 1e-9, `height ${roof.height}`);
  assert.equal(tagged.height, 2.5);
});

test("setBuildingBases stands a building on its ground, its walls reaching down to the low the ground stepped at it has", () => {
  const house = square(0, 10);
  const steppedDown = (e: number, n: number) => (heightAt(e, n) ?? 0) - 1;
  setBuildingBases([house], heightAt, [], [], [], [], steppedDown);
  assert.equal(house.base, 105.5);
  assert.equal(house.low, 99);
});
