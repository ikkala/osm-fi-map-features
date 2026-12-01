import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import { estimatedLevels, type Building, type BuildingUse } from "./osm.ts";
import { applyRegister, parseBuildingRegister, type RegisterBuilding } from "./buildingRegister.ts";

function square(x: number, size: number, extra: Partial<Building> = {}): Building {
  const outer: Point[] = [[x, 0], [x + size, 0], [x + size, size], [x, size]];
  return { osm: `w${x}`, kind: "yes", part: false, hasParts: false, height: 9, heightEstimated: true, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

test("estimatedLevels goes by type and floor area", () => {
  assert.equal(estimatedLevels("yes", 20), 1);
  assert.equal(estimatedLevels("shed", 300), 1);
  assert.equal(estimatedLevels("detached", 180), 2);
  assert.equal(estimatedLevels("yes", 100), 2);
  assert.equal(estimatedLevels("apartments", 600), 3);
});

test("parseBuildingRegister keeps standing buildings with their storeys, facade, frame, use and year", () => {
  const point = (lon: number, lat: number) => ({ type: "Point", coordinates: [lon, lat] });
  const parsed = parseBuildingRegister({
    features: [
      {
        geometry: point(23.1, 61.1),
        properties: { kerrosluku: 4, kokonaisala: 3200, julkisivumateriaali: "Tiili", kantavien_rakenteiden_rakennusaine: "Betoni", paaasiallinen_kayttotarkoitus: "Kerrostalo", valmistumispaivamaara: "1962-11-30Z" },
      },
      // 29 February 1904 stands for an unknown date, and "Muu" for no known material; a frame without a facade
      {
        geometry: point(23.2, 61.2),
        properties: { kerrosluku: null, julkisivumateriaali: "Muu", kantavien_rakenteiden_rakennusaine: "Puu", valmistumispaivamaara: "1904-02-29Z" },
      },
      { geometry: point(23.3, 61.3), properties: { kerrosluku: 1, kaytossaolo: "Purettu muusta syystä" } },
      { geometry: point(23.35, 61.35), properties: { kerrosluku: 2, purkamispaivamaara: "2020-05-01Z" } },
      // glass is not trusted
      {
        geometry: point(23.4, 61.4),
        properties: { kerrosluku: 6, julkisivumateriaali: "Lasi", paaasiallinen_kayttotarkoitus: "Toimisto-, tuotanto-, yhdyskuntatekniikan tai muut rakennukset" },
      },
    ],
  });
  assert.deepEqual(parsed, [
    { longitude: 23.1, latitude: 61.1, floors: 4, area: 3200, facade: "brick", frame: "concrete", use: "apartments", year: 1962 },
    { longitude: 23.2, latitude: 61.2, frame: "wood" },
    { longitude: 23.4, latitude: 61.4, floors: 6, use: "work" },
  ]);
});

test("applyRegister replaces estimated heights and sets materials from the points inside", () => {
  const estimated = square(0, 10);
  const tagged = square(20, 10, { height: 30, heightEstimated: undefined, levels: 8, material: "glass", year: 2001 });
  const empty = square(40, 10);
  const at = (e: number, n: number, floors?: number, facade?: string, use?: BuildingUse, year?: number): RegisterBuilding => ({ longitude: e, latitude: n, floors, facade, use, year });
  const register = [at(2, 2, 2, "wood", "house", 1950), at(8, 8, 5, "brick", "apartments", 1912), at(9, 1, 1, "brick", "apartments"), at(25, 5, 4, "concrete", undefined, 1980), at(100, 100, 3)];
  const match = applyRegister([estimated, tagged, empty], register, (r) => [r.longitude, r.latitude]);
  assert.deepEqual(match, { matched: 2, heights: 1, materials: 1, frames: 0, unmatched: 1, elsewhere: 0, attics: 0, uncounted: 0, wings: 0, adjoined: 0 });
  // the most storeys and the most common facade win
  assert.equal(estimated.height, 15);
  assert.equal(estimated.heightEstimated, undefined);
  assert.equal(estimated.material, "brick");
  assert.equal(estimated.levels, 5);
  assert.equal(estimated.use, "apartments");
  // the earliest year, and the height is counted from storeys
  assert.equal(estimated.year, 1912);
  assert.equal(estimated.heightFromLevels, true);
  // OSM heights, levels, materials and years are kept
  assert.equal(tagged.height, 30);
  assert.equal(tagged.year, 2001);
  assert.equal(tagged.levels, 8);
  assert.equal(tagged.material, "glass");
  assert.equal(empty.height, 9);
  assert.equal(empty.heightEstimated, true);
});

test("applyRegister gives a building with a start_date only a completion year it allows", () => {
  const century = square(0, 10, { startDate: "C20" });
  const decade = square(20, 10, { startDate: "1890s" });
  const unread = square(40, 10, { startDate: "~1900" });
  const at = (e: number, year: number): RegisterBuilding => ({ longitude: e, latitude: 5, year });
  applyRegister([century, decade, unread], [at(5, 1954), at(25, 1954), at(45, 1954)], (r) => [r.longitude, r.latitude]);
  assert.deepEqual([century.year, decade.year, unread.year], [1954, undefined, 1954]);
  assert.deepEqual([century.startDate, decade.startDate], ["C20", "1890s"]);
});

test("applyRegister takes no materials from another wing's register building", () => {
  // each old building adjoins a wing without a register building of its own
  const old = square(0, 10, { startDate: "1907" });
  const near = square(30, 10, { startDate: "1907" });
  const undated = square(60, 10, { startDate: "1890s" });
  const wings = [square(10, 10, { startDate: "1968" }), square(40, 10), square(70, 10)];
  // and stands alone, its register building completed long after it
  const alone = square(100, 10, { startDate: "1881" });
  const at = (e: number, year?: number, area = 500): RegisterBuilding => ({ longitude: e, latitude: 5, floors: 2, area, facade: "brick", frame: "concrete", year });
  // the wing's point in the old building, one completed a few years after it began, one of no known year, and one
  // whose floor area its outline holds
  const register = [at(5, 1920), at(35, 1910), at(65), at(105, 1990), at(125, 1990, 150)];
  const small = square(120, 10, { startDate: "1907" });
  const match = applyRegister([old, near, undated, ...wings, alone, small, square(130, 10)], register, (r) => [r.longitude, r.latitude]);
  assert.deepEqual([old.material, old.frameMaterial], [undefined, undefined]);
  for (const b of [near, undated, alone, small]) {
    assert.deepEqual([b.material, b.frameMaterial], ["brick", "concrete"]);
  }
  assert.deepEqual([match.wings, match.materials, match.frames], [1, 4, 4]);
});

test("applyRegister sets the most common frame material, also where no facade is known and OSM has a material", () => {
  const house = square(0, 10);
  const tagged = square(20, 10, { material: "plaster" });
  const at = (e: number, frame?: string): RegisterBuilding => ({ longitude: e, latitude: 5, frame });
  const match = applyRegister([house, tagged], [at(2, "wood"), at(4, "wood"), at(6, "brick"), at(25, "concrete")], (r) => [r.longitude, r.latitude]);
  assert.equal(match.frames, 2);
  assert.deepEqual([house.frameMaterial, house.material], ["wood", undefined]);
  assert.deepEqual([tagged.frameMaterial, tagged.material], ["concrete", "plaster"]);
});

test("applyRegister keeps a height guessed by type", () => {
  const church = square(0, 20, { kind: "church", height: 9, heightByType: true });
  applyRegister([church], [{ longitude: 2, latitude: 2, floors: 1 }], (r) => [r.longitude, r.latitude]);
  assert.deepEqual([church.height, church.heightEstimated, church.levels], [9, true, 1]);
});

test("applyRegister gives a point in a part to the outline around it, and to a part in none", () => {
  const outline = square(0, 40, { hasParts: true });
  const base = square(2, 5, { part: true });
  const alone = square(100, 5, { part: true });
  const at = (e: number, n: number): RegisterBuilding => ({ longitude: e, latitude: n, facade: "brick", year: 1952 });
  const match = applyRegister([outline, base, alone], [at(4, 4), at(102, 2)], (r) => [r.longitude, r.latitude]);
  assert.equal(match.matched, 2);
  assert.deepEqual([outline.material, outline.year], ["brick", 1952]);
  assert.deepEqual([base.material, base.year], [undefined, undefined]);
  assert.deepEqual([alone.material, alone.year], ["brick", 1952]);
});

test("applyRegister replaces a guessed material", () => {
  const chimney = square(0, 4, { material: "brick", materialEstimated: true });
  const match = applyRegister([chimney], [{ longitude: 2, latitude: 2, facade: "concrete" }], (r) => [r.longitude, r.latitude]);
  assert.equal(match.materials, 1);
  assert.deepEqual([chimney.material, chimney.materialEstimated], ["concrete", undefined]);
});

test("applyRegister takes no storeys from a register building mostly elsewhere, but from one spanning a row", () => {
  // a car park's kiosk of 10 m by 10 m whose register building has three storeys of 3500 m² under the ground
  const kiosk = square(0, 10);
  // a row of three houses of 10 m by 10 m sharing walls, one register building of two storeys for them all
  const row = [square(20, 10), square(30, 10), square(40, 10)];
  const match = applyRegister([kiosk, ...row], [{ longitude: 5, latitude: 5, floors: 3, area: 10500 }, { longitude: 25, latitude: 5, floors: 2, area: 600 }], (r) => [
    r.longitude,
    r.latitude,
  ]);
  assert.equal(match.elsewhere, 1);
  assert.deepEqual([kiosk.levels, kiosk.heightEstimated], [undefined, true]);
  assert.equal(row[0].levels, 2);
  // the same building in the first house alone is mostly elsewhere
  const alone = square(20, 10);
  assert.equal(applyRegister([alone], [{ longitude: 25, latitude: 5, floors: 2, area: 1700 }], (r) => [r.longitude, r.latitude]).elsewhere, 1);
});

test("applyRegister gives a generic outline without a register building the use and materials of the one it shares the longest wall with", () => {
  const outline = (outer: Point[], extra: Partial<Building> = {}): Building => ({ ...square(0, 0, extra), osm: `w${outer[0].join("_")}`, polygon: { outer, holes: [] } });
  // two wings with register buildings, and between them a stairwell sharing a longer wall with the left one
  const left = square(0, 10);
  const stairwell = outline([[10, 0], [20, 0], [20, 5], [20, 10], [10, 10]]);
  const right = outline([[20, 0], [30, 0], [30, 5], [20, 5]]);
  // OSM's material is kept
  const tagged = outline([[20, 5], [30, 5], [30, 10], [20, 10]], { material: "plaster" });
  // no generic kind, special, or only a corner shared
  const house = outline([[0, 10], [10, 10], [10, 20], [0, 20]], { kind: "house" });
  const chimney = outline([[-5, 0], [0, 0], [0, 10], [-5, 10]], { special: true, material: "brick", materialEstimated: true });
  const corner = outline([[30, 5], [40, 5], [40, 15], [30, 15]]);
  // a bin store takes the materials alone
  const shed = outline([[0, -3], [10, -3], [10, 0], [0, 0]]);
  const register: RegisterBuilding[] = [
    { longitude: 5, latitude: 5, use: "public", facade: "concrete", frame: "brick" },
    { longitude: 25, latitude: 2, use: "apartments", facade: "wood", frame: "wood" },
  ];
  const match = applyRegister([left, stairwell, right, tagged, house, chimney, corner, shed], register, (r) => [r.longitude, r.latitude]);
  assert.equal(match.adjoined, 3);
  assert.deepEqual([stairwell.use, stairwell.material, stairwell.frameMaterial], ["public", "concrete", "brick"]);
  assert.deepEqual([shed.use, shed.material, shed.frameMaterial], [undefined, "concrete", "brick"]);
  assert.deepEqual([tagged.use, tagged.material, tagged.frameMaterial], ["apartments", "plaster", "wood"]);
  assert.deepEqual([house.use, house.material, chimney.use, chimney.material, corner.use, corner.material], [undefined, undefined, undefined, "brick", undefined, undefined]);
});

test("applyRegister gives the storeys its count leaves out to a guessed roof, or as storeys", () => {
  // 10 m by 10 m each: a house under a guessed gabled roof, a flat-roofed one, and two whose area says nothing
  const gabled = square(0, 10, { roofShape: "gabled", roofHeight: 2, roofHeightEstimated: true });
  const flat = square(20, 10);
  const counted = square(40, 10);
  const elsewhere = square(60, 10);
  const match = applyRegister(
    [gabled, flat, counted, elsewhere],
    [
      { longitude: 5, latitude: 5, floors: 1, area: 160 },
      { longitude: 25, latitude: 5, floors: 2, area: 300 },
      { longitude: 45, latitude: 5, floors: 2, area: 230 },
      { longitude: 65, latitude: 5, floors: 1, area: 400 },
    ],
    (r) => [r.longitude, r.latitude],
  );
  assert.deepEqual([match.attics, match.uncounted], [1, 1]);
  assert.deepEqual([gabled.levels, gabled.roofLevels, gabled.roofHeight, gabled.height], [1, 1, 3, 6]);
  assert.deepEqual([flat.levels, flat.height], [3, 9]);
  assert.deepEqual([counted.levels, counted.height, elsewhere.levels, elsewhere.height], [2, 6, 1, 3]);
});
