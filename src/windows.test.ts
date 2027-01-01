import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import { isSpecial, type Building } from "./osm.ts";
import { assignWindows } from "./windows.ts";

function square(x: number, size: number, extra: Partial<Building> = {}): Building {
  const outer: Point[] = [[x, 0], [x + size, 0], [x + size, size], [x, size]];
  return { osm: `w${x}`, kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

test("assignWindows goes by kind, and for building=yes by the register's use", () => {
  const flats = square(0, 10, { kind: "apartments" });
  const church = square(20, 10, { kind: "church", use: "apartments" });
  const registered = square(40, 10, { use: "house" });
  const undescribed = square(60, 10);
  const hall = square(80, 10, { use: "work", levels: 2 });
  const offices = square(140, 10, { use: "work", levels: 5 });
  const wooden = square(160, 10, { use: "work", levels: 2, frameMaterial: "wood" });
  const panelled = square(180, 10, { use: "work", material: "wood", frameMaterial: "concrete" });
  const clad = square(200, 10, { use: "work", material: "metal", frameMaterial: "wood" });
  const woodenHall = square(220, 30, { use: "work", material: "wood" });
  const glass = square(100, 10, { kind: "office", material: "glass" });
  const shelter = square(120, 10, { kind: "roof", shelter: "roof" });
  assert.equal(assignWindows([flats, church, registered, undescribed, hall, glass, shelter, offices, wooden, panelled, clad, woodenHall]), 5);
  assert.equal(offices.windows, "office");
  assert.deepEqual([wooden.windows, panelled.windows, clad.windows, woodenHall.windows], ["house", "house", undefined, undefined]);
  assert.equal(flats.windows, "apartments");
  assert.equal(church.windows, undefined);
  assert.equal(registered.windows, "house");
  assert.deepEqual([undescribed, hall, glass, shelter].map((b) => b.windows), [undefined, undefined, undefined, undefined]);
});

test("assignWindows gives public and civic buildings and hospitals rows of offices, a farmhouse a house's", () => {
  const kinds = ["public", "civic", "government", "townhall", "hospital", "clinic", "fire_station", "police", "farm", "industrial", "warehouse"];
  const buildings = kinds.map((kind, i) => square(i * 20, 10, { kind }));
  assignWindows(buildings);
  assert.deepEqual(
    buildings.map((b) => b.windows),
    ["office", "office", "office", "office", "office", "office", "office", "office", "house", undefined, undefined],
  );
});

test("assignWindows leaves out windowless buildings and parts, and the generic parts of a windowless outline", () => {
  const blind = square(0, 10, { kind: "apartments", windowless: true });
  const outline = square(20, 20, { kind: "office", hasParts: true });
  const storey = square(22, 5, { part: true });
  const blindStorey = square(22, 5, { part: true, minHeight: 4, windowless: true });
  const blindOutline = square(60, 20, { kind: "office", hasParts: true, windowless: true });
  const part = square(62, 5, { part: true });
  assert.equal(assignWindows([blind, outline, storey, blindStorey, blindOutline, part]), 1);
  assert.deepEqual([blind, storey, blindStorey, part].map((b) => b.windows), [undefined, "office", undefined, undefined]);
});

test("assignWindows gives parts of unknown kind the windows of their outline", () => {
  const outline = square(0, 20, { kind: "office", hasParts: true });
  const part = square(2, 5, { part: true });
  const tower = square(10, 5, { part: true, kind: "tower" });
  const outside = square(40, 5, { part: true });
  assert.equal(assignWindows([outline, part, tower, outside]), 1);
  assert.equal(outline.windows, undefined);
  assert.equal(part.windows, "office");
  assert.equal(tower.windows, undefined);
  assert.equal(outside.windows, undefined);
});

test("assignWindows gives a part in nested outlines the windows of the smallest, whichever comes first", () => {
  const around = square(0, 40, { kind: "office", hasParts: true });
  const inner = square(0, 20, { kind: "apartments", hasParts: true });
  const part = square(2, 5, { part: true });
  for (const buildings of [[around, inner, part], [inner, around, part]]) {
    assignWindows(buildings);
    assert.equal(part.windows, "apartments");
  }
});

test("assignWindows leaves out special buildings, the parts in them and slender ones, but not an ordinary one's slender parts", () => {
  const tower = square(0, 20, { hasParts: true, special: true, use: "public" });
  const shaft = square(5, 10, { part: true, height: 130, use: "public" });
  const pod = square(2, 16, { part: true, height: 128, minHeight: 120 });
  const chimney = square(40, 4, { kind: "apartments", height: 30 });
  const block = square(60, 12, { kind: "apartments", height: 45 });
  const flats = square(100, 30, { kind: "apartments", hasParts: true });
  const slenderBay = square(102, 3, { part: true, height: 24 });
  assert.equal(assignWindows([tower, shaft, pod, chimney, block, flats, slenderBay]), 2);
  assert.deepEqual([shaft.windows, pod.windows, chimney.windows], [undefined, undefined, undefined]);
  assert.equal(block.windows, "apartments");
  assert.equal(slenderBay.windows, "apartments");
});

test("assignWindows windows a place of worship the register has as homes, as its use", () => {
  const parish = square(0, 20, { special: true, worship: true, use: "apartments", levels: 4 });
  const church = square(40, 20, { special: true, worship: true, use: "public" });
  const monument = square(80, 20, { special: true, use: "apartments" });
  assert.equal(assignWindows([parish, church, monument]), 1);
  assert.deepEqual([parish.windows, church.windows, monument.windows], ["apartments", undefined, undefined]);
});

test("isSpecial knows towers, churches and sights by their tags", () => {
  assert.equal(isSpecial({ building: "yes", man_made: "tower", "tower:type": "observation" }), true);
  assert.equal(isSpecial({ building: "yes", amenity: "place_of_worship" }), true);
  assert.equal(isSpecial({ building: "yes", historic: "castle" }), true);
  assert.equal(isSpecial({ building: "apartments", historic: "building" }), false);
  assert.equal(isSpecial({ building: "yes", tourism: "hotel" }), false);
});
