import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryCache } from "./cache.ts";
import type { Point } from "./geometry.ts";
import { estimatedLevels, truthy, type Building, type BuildingUse } from "./osm.ts";
import { applyRegister, fetchBuildingRegister, parseBuildingRegister, type RegisterBuilding } from "./buildingRegister.ts";
import { firstOf } from "./sequences.ts";
import { defined, without } from "./testing.ts";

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
      // 29 February 1904 stands for an unknown date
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
  const tagged: Building = without(square(20, 10, { height: 30, levels: 8, material: "glass", year: 2001 }), "heightEstimated");
  const empty = square(40, 10);
  const at = (e: number, n: number, floors?: number, facade?: string, use?: BuildingUse, year?: number): RegisterBuilding => ({ longitude: e, latitude: n, ...truthy({ floors, facade, use, year }) });
  const register = [at(2, 2, 2, "wood", "house", 1950), at(8, 8, 5, "brick", "apartments", 1912), at(9, 1, 1, "brick", "apartments"), at(25, 5, 4, "concrete", undefined, 1980), at(100, 100, 3)];
  const match = applyRegister([estimated, tagged, empty], register, (r) => [r.longitude, r.latitude]);
  assert.deepEqual(match, { matched: 2, heights: 1, materials: 1, frames: 0, unmatched: 1, elsewhere: 0, attics: 0, uncounted: 0, wings: 0, adjoined: 0 });
  assert.equal(estimated.height, 15);
  assert.equal(estimated.heightEstimated, undefined);
  assert.equal(estimated.material, "brick");
  assert.equal(estimated.levels, 5);
  assert.equal(estimated.use, "apartments");
  assert.equal(estimated.year, 1912);
  assert.equal(estimated.heightFromLevels, true);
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
  const old = square(0, 10, { startDate: "1907" });
  const near = square(30, 10, { startDate: "1907" });
  const undated = square(60, 10, { startDate: "1890s" });
  const wings = [square(10, 10, { startDate: "1968" }), square(40, 10), square(70, 10)];
  const alone = square(100, 10, { startDate: "1881" });
  const at = (e: number, year?: number, area = 500): RegisterBuilding => ({ longitude: e, latitude: 5, floors: 2, area, facade: "brick", frame: "concrete", ...truthy({ year }) });
  const wingsPointInOld = at(5, 1920);
  const register = [wingsPointInOld, at(35, 1910), at(65), at(105, 1990), at(125, 1990, 150)];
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
  const at = (e: number, frame: string): RegisterBuilding => ({ longitude: e, latitude: 5, frame });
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
  const kiosk = square(0, 10);
  const row = [square(20, 10), square(30, 10), square(40, 10)];
  const carPark: RegisterBuilding = { longitude: 5, latitude: 5, floors: 3, area: 10500 };
  const wholeRow: RegisterBuilding = { longitude: 25, latitude: 5, floors: 2, area: 600 };
  const match = applyRegister([kiosk, ...row], [carPark, wholeRow], (r) => [
    r.longitude,
    r.latitude,
  ]);
  assert.equal(match.elsewhere, 1);
  assert.deepEqual([kiosk.levels, kiosk.heightEstimated], [undefined, true]);
  assert.equal(row[0]?.levels, 2);
  const alone = square(20, 10);
  assert.equal(applyRegister([alone], [{ longitude: 25, latitude: 5, floors: 2, area: 1700 }], (r) => [r.longitude, r.latitude]).elsewhere, 1);
});

test("applyRegister gives a generic outline without a register building the use and materials of the one it shares the longest wall with", () => {
  const outline = (outer: Point[], extra: Partial<Building> = {}): Building => ({ ...square(0, 0, extra), osm: `w${firstOf(outer).join("_")}`, polygon: { outer, holes: [] } });
  const left = square(0, 10);
  const stairwell = outline([[10, 0], [20, 0], [20, 5], [20, 10], [10, 10]]);
  const right = outline([[20, 0], [30, 0], [30, 5], [20, 5]]);
  const tagged = outline([[20, 5], [30, 5], [30, 10], [20, 10]], { material: "plaster" });
  const house = outline([[0, 10], [10, 10], [10, 20], [0, 20]], { kind: "house" });
  const chimney = outline([[-5, 0], [0, 0], [0, 10], [-5, 10]], { special: true, material: "brick", materialEstimated: true });
  const cornerShared = outline([[30, 5], [40, 5], [40, 15], [30, 15]]);
  const shed = outline([[0, -3], [10, -3], [10, 0], [0, 0]]);
  const register: RegisterBuilding[] = [
    { longitude: 5, latitude: 5, use: "public", facade: "concrete", frame: "brick" },
    { longitude: 25, latitude: 2, use: "apartments", facade: "wood", frame: "wood" },
  ];
  const match = applyRegister([left, stairwell, right, tagged, house, chimney, cornerShared, shed], register, (r) => [r.longitude, r.latitude]);
  assert.equal(match.adjoined, 3);
  assert.deepEqual([stairwell.use, stairwell.material, stairwell.frameMaterial], ["public", "concrete", "brick"]);
  assert.deepEqual([shed.use, shed.material, shed.frameMaterial], [undefined, "concrete", "brick"]);
  assert.deepEqual([tagged.use, tagged.material, tagged.frameMaterial], ["apartments", "plaster", "wood"]);
  assert.deepEqual([house.use, house.material, chimney.use, chimney.material, cornerShared.use, cornerShared.material], [undefined, undefined, undefined, "brick", undefined, undefined]);
});

test("applyRegister gives the storeys its count leaves out to a guessed roof, or as storeys", () => {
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

const box = { south: 61, west: 23, north: 62, east: 24 };
const registerPage = (longitudes: number[], next?: string) => ({
  features: longitudes.map((longitude) => ({ geometry: { type: "Point", coordinates: [longitude, 61.5] }, properties: {} })),
  links: [{ rel: "self", href: "https://example.invalid/self" }, ...(next ? [{ rel: "next", href: next }] : [])],
});

test("fetchBuildingRegister follows the pages, keeps those in the box and asks once", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(asked.length === 1 ? registerPage([23.5, 25], "https://example.invalid/2") : registerPage([23.6])));
  });
  const options = { cache: memoryCache(), refresh: false };
  const first = await fetchBuildingRegister(box, options);
  assert.deepEqual([first.buildings.map((b) => b.longitude), first.cached], [[23.5, 23.6], false]);
  assert.match(defined(asked[0]), /bbox=23%2C61%2C24%2C62/);
  assert.equal(asked[1], "https://example.invalid/2");
  const again = await fetchBuildingRegister(box, options);
  assert.deepEqual([again.buildings, again.cached, asked.length], [first.buildings, true, 2]);
  await fetchBuildingRegister(box, { ...options, refresh: true });
  assert.equal(asked.length, 3);
});

test("fetchBuildingRegister fails on an error, on what is not JSON and on too many pages, keeping none of them", async (t) => {
  let answer = new Response("{}", { status: 500 });
  t.mock.method(globalThis, "fetch", async () => answer.clone());
  const options = { cache: memoryCache(), refresh: false };
  await assert.rejects(fetchBuildingRegister(box, options), /500/);
  answer = new Response("<ExceptionReport/>");
  await assert.rejects(fetchBuildingRegister(box, options), /ExceptionReport/);
  answer = new Response(JSON.stringify(registerPage([23.5], "https://example.invalid/again")));
  await assert.rejects(fetchBuildingRegister(box, { cache: memoryCache(), refresh: false }), /more than/);
});

test("parseBuildingRegister takes no storeys, area or year from what cannot be one", () => {
  const parsed = parseBuildingRegister({
    features: [
      { geometry: { type: "Point", coordinates: [23, 61] }, properties: { kerrosluku: 0, kokonaisala: 0, valmistumispaivamaara: "1699-05-01Z" } },
      { geometry: { type: "Point", coordinates: [23, 61] }, properties: { valmistumispaivamaara: "1700-05-01Z" } },
      { geometry: { type: "Point", coordinates: [23, 61] }, properties: { valmistumispaivamaara: "built 1950-05-01" } },
    ],
  });
  assert.deepEqual(parsed.map(({ floors, area, year }) => [floors, area, year]), [[undefined, undefined, undefined], [undefined, undefined, 1700], [undefined, undefined, undefined]]);
});

const inOutlines = (buildings: Building[], register: RegisterBuilding[]) => applyRegister(buildings, register, (r) => [r.longitude, r.latitude]);

test("applyRegister takes a point as its building's only inside the outline", () => {
  const triangle = square(0, 10);
  triangle.polygon.outer = [[0, 0], [10, 0], [0, 10]];
  assert.equal(inOutlines([triangle], [{ longitude: 8, latitude: 8 }]).unmatched, 1);
});

test("a floor area with no storey count says nothing of where the building is", () => {
  assert.equal(inOutlines([square(0, 10)], [{ longitude: 5, latitude: 5, area: 500 }]).elsewhere, 0);
});

test("applyRegister counts the storeys left out only from half a storey up, and not many times over", () => {
  const storeys = (area: number, extra: Partial<Building> = {}) => {
    const b = square(0, 10, extra);
    inOutlines([b], [{ longitude: 5, latitude: 5, floors: 2, area }]);
    return [b.levels, b.roofLevels, b.height];
  };
  assert.deepEqual(storeys(249), [2, undefined, 6]);
  assert.deepEqual(storeys(250), [3, undefined, 9]);
  assert.deepEqual(storeys(590), [6, undefined, 18]);
  assert.deepEqual(storeys(600), [2, undefined, 6]);
  assert.deepEqual(storeys(400, { roofShape: "gabled", roofHeight: 2, roofHeightEstimated: true }), [2, 1, 9]);
  assert.deepEqual(storeys(400, { roofShape: "gabled", roofHeight: 2 }), [2, undefined, 8]);
});

test("a raised building is a storey high at least, and its ground storeys unsaid", () => {
  const raised = square(0, 10, { minHeight: 9 });
  inOutlines([raised], [{ longitude: 5, latitude: 5, floors: 1 }]);
  assert.deepEqual([raised.height, raised.levels], [12, undefined]);
});

test("applyRegister lends from the longest wall's neighbour, rooms' use to a large enough outline only", () => {
  const outline = (outer: Point[], osm: string): Building => ({ ...square(0, 1), osm, polygon: { outer, holes: [] } });
  const west = outline([[0, 0], [10, 0], [10, 4], [10, 10], [0, 10]], "west");
  const east = outline([[20, 0], [30, 0], [30, 10], [20, 10], [20, 4]], "east");
  const between = (southEnd: number) => outline([[10, 0], [20, southEnd], [20, 4], [20, 10], [10, 10], [10, 4]], "between");
  const register: RegisterBuilding[] = [
    { longitude: 5, latitude: 5, use: "public" },
    { longitude: 25, latitude: 5, use: "work", frame: "steel" },
  ];
  const longer = between(0);
  longer.polygon.outer = [[10, 0], [20, 0], [20, 4], [20, 10], [10, 4]];
  inOutlines([west, east, longer], register);
  assert.deepEqual([longer.use, longer.frameMaterial], ["work", "steel"]);
  const porch = outline([[10, 0], [13.9, 0], [13.9, 10], [10, 10], [10, 4]], "porch");
  assert.equal(inOutlines([west, porch], register).adjoined, 0);
  const room = outline([[10, 0], [14, 0], [14, 10], [10, 10], [10, 4]], "room");
  assert.equal(inOutlines([west, room], register).adjoined, 1);
  const own = { ...between(0), frameMaterial: "wood" };
  inOutlines([east, own], register);
  assert.equal(own.frameMaterial, "wood");
});

test("a yard is no floor area, and one register building spans those joined at a point", () => {
  const yard = square(0, 20);
  yard.polygon.holes = [[[5, 5], [15, 5], [15, 15], [5, 15]]];
  inOutlines([yard], [{ longitude: 2, latitude: 2, floors: 1, area: 600 }]);
  assert.equal(yard.levels, 2);
  const first = square(0, 10);
  inOutlines([first, square(10, 10)], [{ longitude: 5, latitude: 5, floors: 1, area: 200 }]);
  assert.equal(first.levels, 1);
});
