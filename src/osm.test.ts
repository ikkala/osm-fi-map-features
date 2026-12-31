// OSM parsing and tiling together, on a small hand-made Overpass response.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inheritFromOutlines } from "./buildingParts.ts";
import { openDoorways, openPassages, openRailHalls, passagesOnToWalls } from "./passages.ts";
import { areaKind, compassDegrees, elementsWithin, fetchOverpass, meters, mergeOverpass, overpassQuery, overpassRefusal, type Building, type OverpassResponse, type Rail, type Road, type Tree } from "./osm.ts";
import { crossing, type Point } from "./geometry.ts";
import { inTunnel } from "./profile.ts";
import { LocalProjection } from "./projection.ts";
import { cutIntoTiles, tilePieces, tilesCovering, tilesCoveringAny } from "./tiles.ts";
import { defined, parseWorld } from "./testing.ts";

const origin = { latitude: 61.5, longitude: 23.75 };
const projection = new LocalProjection(origin);

/** lat / lon of a point `east`, `north` meters from origin */
function at(east: number, north: number): { lat: number; lon: number } {
  const geo = projection.toGeo([east, north]);
  return { lat: geo.latitude, lon: geo.longitude };
}

function square(east: number, north: number, size: number) {
  return [at(east, north), at(east + size, north), at(east + size, north + size), at(east, north + size), at(east, north)];
}

const response: OverpassResponse = {
  elements: [
    { type: "way", id: 1, tags: { highway: "residential", name: "Pitkä \"katu\"" }, geometry: [at(-50, 10), at(150, 10)] },
    { type: "way", id: 2, tags: { highway: "footway", bridge: "yes", layer: "1" }, geometry: [at(10, 20), at(20, 20)] },
    { type: "way", id: 3, tags: { highway: "proposed" }, geometry: [at(10, 30), at(20, 30)] },
    { type: "way", id: 4, tags: { building: "apartments", "building:levels": "4", "roof:height": "2", start_date: "1890-05" }, geometry: square(10, 40, 20) },
    { type: "way", id: 5, tags: { "building:part": "yes", height: "12 m", start_date: "1904..1920" }, geometry: square(10, 40, 20) },
    { type: "way", id: 6, tags: { building: "shed", start_date: "C19" }, geometry: square(80, 40, 5) },
    {
      type: "relation",
      id: 7,
      tags: { type: "multipolygon", natural: "water", name: "Lake" },
      members: [
        // the outer ring is split into two ways, one of them drawn backwards
        { type: "way", role: "outer", geometry: [at(-40, -40), at(40, -40), at(40, 40)] },
        { type: "way", role: "outer", geometry: [at(-40, -40), at(-40, 40), at(40, 40)] },
        { type: "way", role: "inner", geometry: square(-10, -10, 5) },
      ],
    },
  ],
};

test("parseOsm reads roads, buildings and multipolygon areas in meters", () => {
  const { features, warnings } = parseWorld(response.elements, origin);
  assert.deepEqual(warnings, []);
  assert.deepEqual(features.roads.map((r) => r.osm), ["w1", "w2"]);
  const [street, footbridge] = features.roads;
  assert.equal(street.width, 6);
  assert.ok(Math.abs(street.line[0][0] + 50) < 0.01 && Math.abs(street.line[0][1] - 10) < 0.01);
  assert.deepEqual([footbridge.bridge, footbridge.layer], [true, 1]);

  const [house, part, shed] = features.buildings;
  assert.deepEqual([house.height, house.hasParts, house.levels], [4 * 3 + 2, true, 4]);
  assert.deepEqual([part.part, part.height, part.levels], [true, 12, undefined]);
  // a height counted from building:levels, the year of start_date when it names one, and start_date as tagged
  assert.deepEqual([house.heightFromLevels, part.heightFromLevels, shed.heightFromLevels], [true, undefined, undefined]);
  assert.deepEqual([house.year, part.year, shed.year], [1890, undefined, undefined]);
  assert.deepEqual([house.startDate, part.startDate, shed.startDate], ["1890-05", "1904..1920", "C19"]);
  // a shed gets a guessed gabled roof on top of its storey
  assert.deepEqual([shed.roofShape, shed.hasParts], ["gabled", false]);
  assert.equal(shed.height.toFixed(2), (3 + 2.5 * Math.tan((27 * Math.PI) / 180)).toFixed(2));

  assert.equal(features.areas.length, 1);
  const lake = features.areas[0];
  assert.equal(lake.kind, "water");
  assert.equal(lake.polygon.outer.length, 4);
  assert.equal(lake.polygon.holes.length, 1);
});

test("parseOsm leaves out buildings and parts wholly under the ground", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { "building:part": "retail", layer: "-1", level: "-1" }, geometry: square(0, 0, 20) },
      { type: "way", id: 2, tags: { building: "yes", location: "underground" }, geometry: square(30, 0, 20) },
      // a building on a slope or under a bridge may have a negative layer or level alone
      { type: "way", id: 3, tags: { building: "yes", layer: "-1" }, geometry: square(60, 0, 20) },
      { type: "way", id: 4, tags: { building: "garage", level: "-1" }, geometry: square(90, 0, 20) },
      { type: "way", id: 5, tags: { building: "retail", layer: "-1", level: "-1;0" }, geometry: square(120, 0, 20) },
      { type: "way", id: 6, tags: { leisure: "playground" }, geometry: square(5, 5, 10) },
      { type: "way", id: 7, tags: { building: "garage", layer: "-1", parking: "underground" }, geometry: square(150, 0, 20) },
      // the roof over its ramp, and a car park's entrance on the ground
      { type: "way", id: 8, tags: { building: "roof", layer: "-1", parking: "underground" }, geometry: square(180, 0, 20) },
      { type: "way", id: 9, tags: { building: "garage", layer: "0", parking: "underground" }, geometry: square(210, 0, 20) },
    ],
    origin,
  );
  assert.deepEqual(features.buildings.map((b) => b.osm), ["w3", "w4", "w5", "w8", "w9"]);
  assert.deepEqual(features.areas.map((a) => [a.osm, a.kind]), [["w6", "sand"]]);
});

test("parseOsm reads a road's maxheight in meters, not a walkway's", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "service", tunnel: "yes", maxheight: "2.3" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 2, tags: { highway: "service", maxheight: "default" }, geometry: [at(0, 10), at(20, 10)] },
      { type: "way", id: 3, tags: { highway: "footway", maxheight: "2" }, geometry: [at(0, 20), at(20, 20)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.maxHeight]), [["w1", 2.3], ["w2", undefined], ["w3", undefined]]);
});

test("parseOsm reads the room OSM tells under a structure: a way's maxheight:physical, else its maxheight, and a bridge's min_height", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "primary", maxheight: "4.2", "maxheight:physical": "4.6" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 2, tags: { highway: "footway", "maxheight:physical": "2.8 m" }, geometry: [at(0, 10), at(20, 10)] },
      { type: "way", id: 3, tags: { highway: "service", maxheight: "none" }, geometry: [at(0, 20), at(20, 20)] },
      { type: "way", id: 4, tags: { highway: "cycleway", bridge: "yes", layer: "1", min_height: "5.2" }, geometry: [at(0, 30), at(20, 30)] },
      // min_height on no bridge is something else's
      { type: "way", id: 5, tags: { highway: "footway", min_height: "3" }, geometry: [at(0, 40), at(20, 40)] },
      { type: "way", id: 6, tags: { railway: "rail", maxheight: "5.5" }, geometry: [at(0, 50), at(20, 50)] },
    ],
    origin,
  );
  const ways = [...features.roads, ...features.rails];
  assert.deepEqual(ways.map((w) => [w.osm, w.clearance, w.roomUnder]), [
    ["w1", 4.6, undefined],
    ["w2", 2.8, undefined],
    ["w3", undefined, undefined],
    ["w4", undefined, 5.2],
    ["w5", undefined, undefined],
    ["w6", 5.5, undefined],
  ]);
});

test("parseOsm reads the way trains usually go on a track", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { railway: "rail", "railway:preferred_direction": "forward" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 2, tags: { railway: "rail", "railway:preferred_direction": "backward" }, geometry: [at(0, 5), at(20, 5)] },
      { type: "way", id: 3, tags: { railway: "rail", "railway:preferred_direction": "both" }, geometry: [at(0, 10), at(20, 10)] },
    ],
    origin,
  );
  assert.deepEqual(features.rails.map((r) => [r.osm, r.preferredDirection]), [["w1", 1], ["w2", -1], ["w3", undefined]]);
});

test("parseOsm tells who may drive on a road: everyone, buses and taxis only, and buses alone", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "service", service: "parking_aisle" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 2, tags: { highway: "service", motor_vehicle: "no", taxi: "yes" }, geometry: [at(0, 10), at(20, 10)] },
      { type: "way", id: 3, tags: { highway: "service", access: "no", bus: "designated" }, geometry: [at(0, 20), at(20, 20)] },
      { type: "way", id: 4, tags: { highway: "residential", motor_vehicle: "no", psv: "yes" }, geometry: [at(0, 30), at(20, 30)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, r.motorVehicle, r.bus, r.service]),
    [
      ["w1", undefined, undefined, "parking_aisle"],
      ["w2", "no", undefined, undefined],
      ["w3", "no", "designated", undefined],
      ["w4", "no", "yes", undefined],
    ],
  );
});

test("parseOsm tells a road's bus bays: on which side of its line, or both", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "residential", bus_bay: "right" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 2, tags: { highway: "residential", bus_bay: "both" }, geometry: [at(0, 10), at(20, 10)] },
      { type: "way", id: 3, tags: { highway: "residential", bus_bay: "no" }, geometry: [at(0, 20), at(20, 20)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.busBay]), [["w1", "right"], ["w2", "both"], ["w3", undefined]]);
});

test("parseOsm tells on which side a one-way road's bus lane is", () => {
  const way = (id: number, tags: Record<string, string>) => ({ type: "way" as const, id, tags: { highway: "residential", ...tags }, geometry: [at(0, id * 10), at(20, id * 10)] });
  const { features } = parseWorld(
    [
      way(1, { oneway: "yes", "bus:lanes": "yes|designated" }),
      way(2, { oneway: "yes", "psv:lanes": "designated|yes|yes" }),
      way(3, { oneway: "yes", "bus:lanes": "designated|designated" }),
      way(4, { "bus:lanes": "yes|designated" }),
      way(5, { oneway: "yes", lanes: "2" }),
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.busLane]), [["w1", "right"], ["w2", "left"], ["w3", undefined], ["w4", undefined], ["w5", undefined]]);
});

test("parseOsm tells where cars park on each side of a road, on its carriageway or beside it, and how they stand", () => {
  const way = (id: number, tags: Record<string, string>) => ({ type: "way" as const, id, tags: { highway: "residential", ...tags }, geometry: [at(0, id * 10), at(20, id * 10)] });
  const { features } = parseWorld(
    [
      way(1, { "parking:both": "street_side", "parking:left:orientation": "diagonal", "parking:right:orientation": "parallel" }),
      way(2, { "parking:both": "lane", "parking:both:orientation": "parallel", "parking:left": "no" }),
      way(3, { "parking:both": "no" }),
      // the older scheme: the orientation, and where it is beside the carriageway
      way(4, { "parking:lane:right": "perpendicular", "parking:lane:right:perpendicular": "street_side", "parking:lane:left": "parallel" }),
      way(5, { "parking:right": "separate" }),
      { type: "way", id: 6, tags: { highway: "footway", "parking:both": "lane" }, geometry: [at(0, 60), at(20, 60)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, r.parking]),
    [
      ["w1", { left: { kind: "street_side", orientation: "diagonal" }, right: { kind: "street_side", orientation: "parallel" } }],
      ["w2", { right: { kind: "lane", orientation: "parallel" } }],
      ["w3", undefined],
      ["w4", { left: { kind: "lane", orientation: "parallel" }, right: { kind: "street_side", orientation: "perpendicular" } }],
      ["w5", undefined],
      ["w6", undefined],
    ],
  );
});

test("cutIntoTiles cuts roads and areas at tile edges and keeps buildings whole", () => {
  const { features } = parseWorld(response.elements, origin);
  const keys = tilesCovering({ minX: -100, minY: -100, maxX: 100, maxY: 100 }, 100);
  assert.equal(keys.length, 4);
  const tiles = new Map(cutIntoTiles(features, keys, 100).map((tile) => [`${tile.x}_${tile.y}`, tile]));

  // the street runs from -50 to 150 east: a piece in each tile it crosses, cut off at 100
  assert.equal(defined(tiles.get("-1_0")).roads[0].line[0][0].toFixed(2), "-50.00");
  assert.equal(defined(defined(tiles.get("0_0")).roads.find((r) => r.osm === "w1")).line[1][0], 100);
  assert.equal(defined(tiles.get("0_0")).buildings.length, 3);
  // the lake is split into four quarters, the hole only in the south-west one
  assert.deepEqual([...tiles.values()].map((tile) => tile.areas.length), [1, 1, 1, 1]);
  assert.equal(defined(tiles.get("-1_-1")).areas[0].polygon.holes.length, 1);
  assert.equal(defined(tiles.get("0_0")).areas[0].polygon.holes.length, 0);
});

test("parseOsm reads trees, shrubs and tree rows, and what grows in woods and scrub", () => {
  const { features } = parseWorld(
    [
      { type: "node", id: 40, tags: { natural: "tree", leaf_type: "needleleaved", height: "15", genus: "Picea" }, ...at(1, 2) },
      { type: "node", id: 41, tags: { natural: "tree", species: "Betula pendula", circumference: "1.2", diameter_crown: "6 m", denotation: "Avenue" }, ...at(5, 2) },
      { type: "node", id: 42, tags: { natural: "shrub" }, ...at(9, 2) },
      { type: "node", id: 43, tags: { highway: "street_lamp" }, ...at(9, 9) },
      // 20 m long: trees at 0, 6.7, 13.3 and 20 m
      { type: "way", id: 44, tags: { natural: "tree_row" }, geometry: [at(0, 50), at(20, 50)] },
      { type: "way", id: 45, tags: { natural: "wood", leaf_type: "needleleaved" }, geometry: square(100, 0, 50) },
      { type: "way", id: 46, tags: { natural: "scrub", leaf_type: "broadleaved" }, geometry: square(200, 0, 50) },
      { type: "way", id: 47, tags: { leisure: "park" }, geometry: square(300, 0, 50) },
      { type: "way", id: 48, tags: { landuse: "forest", leaf_type: "mixed" }, geometry: square(400, 0, 50) },
      // a river's bed dry most of the time is stones; a still water dry at times stays water
      { type: "way", id: 49, tags: { natural: "water", water: "river", intermittent: "yes" }, geometry: square(500, 0, 50) },
      { type: "way", id: 50, tags: { natural: "water", intermittent: "yes" }, geometry: square(600, 0, 50) },
    ],
    origin,
  );
  const [conifer, birch, shrub, ...row] = features.trees;
  assert.deepEqual([conifer.kind, conifer.height, conifer.genus], ["conifer", 15, "picea"]);
  assert.deepEqual([birch.kind, birch.height, birch.genus, birch.trunk, birch.crown, birch.denotation], ["broadleaved", 10, "betula", 1.2, 6, "avenue"]);
  assert.equal(conifer.denotation, undefined);
  assert.equal(conifer.crown, undefined);
  assert.deepEqual([shrub.kind, shrub.height], ["shrub", 2]);
  assert.ok(Math.abs(conifer.point[0] - 1) < 0.01 && Math.abs(conifer.point[1] - 2) < 0.01);
  assert.deepEqual(row.map((t) => t.point[0].toFixed(1)), ["0.0", "6.7", "13.3", "20.0"]);
  // only woods have a leaf type, and mixed ones none
  assert.deepEqual(features.areas.map((a) => [a.kind, a.cover, a.leafType]), [
    ["forest", "trees", "needleleaved"],
    ["forest", "shrubs", undefined],
    ["grass", undefined, undefined],
    ["forest", "trees", undefined],
    ["rock", undefined, undefined],
    ["water", undefined, undefined],
  ]);
});

test("parseOsm leaves out ways indoors, but not the ones on from a tunnel's end, and tells the ways' storeys", () => {
  // stairs up out of an underpass into a stair house (e -2 .. 8, n 10.5 .. 24), and a corridor on to its
  // door at e 8 and outside; a way on from 40 m on is too far from the tunnel
  const { features, levels } = parseWorld(
    [
      { type: "way", id: 60, tags: { highway: "footway", tunnel: "yes", layer: "-1", level: "0.5" }, geometry: [at(0, 0), at(0, 10)] },
      { type: "way", id: 61, tags: { highway: "steps", indoor: "yes", level: "0.5;1" }, geometry: [at(0, 10), at(0, 20)] },
      { type: "way", id: 62, tags: { highway: "footway", indoor: "yes", level: "1" }, geometry: [at(0, 20), at(10, 20)] },
      { type: "way", id: 63, tags: { highway: "footway", indoor: "yes", level: "1" }, geometry: [at(10, 20), at(30, 20)] },
      { type: "way", id: 65, tags: { highway: "footway", indoor: "yes", level: "1" }, geometry: [at(30, 20), at(40, 20)] },
      { type: "way", id: 64, tags: { building: "yes" }, geometry: [at(-2, 10.5), at(8, 10.5), at(8, 24), at(-2, 24), at(-2, 10.5)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.tunnel]), [["w60", true], ["w61", false], ["w62", false], ["w63", false]]);
  assert.deepEqual(features.roads.map((r) => levels.get(r)), [[0.5], [0.5, 1], [1], [1]]);
  // the wall is open where the corridor goes out, not where the stairs come in from under the ground
  const openings = defined(features.buildings[0].passages).map((o) => [o.from, o.to].map(([e, n]) => [Math.round(e), Math.round(n)]));
  assert.deepEqual(openings, [[[8, 19], [8, 21]]]);
});

test("parseOsm keeps a ramp into a garage under a house in its tunnel, and the corridors on from it under the ground", () => {
  // a ramp mostly under a house (e 5 .. 24), out of it on into the garage's corridor at level -1 to a lift, up there at
  // level 0 in the lift's house (e 44 .. 50)
  const ramp: OverpassResponse["elements"] = [
    { type: "way", id: 90, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(0, 0), at(25, 0)] },
    { type: "way", id: 91, tags: { building: "apartments" }, geometry: [at(5, -10), at(24, -10), at(24, 10), at(5, 10), at(5, -10)] },
  ];
  const corridors: OverpassResponse["elements"] = [
    { type: "way", id: 92, tags: { highway: "corridor", indoor: "yes", layer: "-1", level: "-1" }, geometry: [at(25, 0), at(45, 0)] },
    { type: "way", id: 93, tags: { highway: "corridor", indoor: "yes", level: "0" }, geometry: [at(45, 0), at(52, 0)] },
    { type: "way", id: 94, tags: { building: "yes" }, geometry: [at(44, -3), at(50, -3), at(50, 3), at(44, 3), at(44, -3)] },
  ];
  const { features } = parseWorld([...ramp, ...corridors], origin);
  // the corridor at level 0 goes on from the lift, which OSM does not have: it is left out, and the lift's house shut
  assert.deepEqual(features.roads.map((r) => [r.osm, inTunnel(r)]), [["w90", true], ["w92", true]]);
  assert.deepEqual(features.buildings.map((b) => b.passages), [undefined, undefined]);
  // without them the ramp is taken for a passage through the house
  assert.deepEqual(parseWorld(ramp, origin).features.roads.map((r) => [r.osm, inTunnel(r)]), [["w90", false]]);
  // out of a tunnel on a storey a corridor goes on at its level into a building, and up in it
  const onStorey = ramp.map((e) => (e.id === 90 ? { ...e, tags: { ...e.tags, level: "-1" } } : e));
  const corridor = parseWorld([...onStorey, ...corridors], origin).features.roads.find((r) => r.osm === "w92");
  assert.equal(corridor && inTunnel(corridor), false);
});

test("parseOsm tells the ends of the ways indoors it leaves out, where a bridge may go into a building", () => {
  const { features, indoors } = parseWorld(
    [
      { type: "way", id: 80, tags: { highway: "footway", bridge: "yes", layer: "1" }, geometry: [at(0, 0), at(70, 0)] },
      { type: "way", id: 81, tags: { highway: "footway", indoor: "yes" }, geometry: [at(70, 0), at(75, 5)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => r.osm), ["w80"]);
  const [start, end] = features.roads[0].line;
  assert.ok(indoors(end));
  assert.ok(!indoors(start));
});

test("parseOsm tells the ways through buildings: covered ways and tunnels found to be passages, and building passages", () => {
  const { features, throughBuildings } = parseWorld(
    [
      { type: "way", id: 100, tags: { highway: "cycleway", bridge: "yes", layer: "1" }, geometry: [at(-40, 0), at(0, 0)] },
      { type: "way", id: 101, tags: { highway: "cycleway", tunnel: "yes", covered: "yes" }, geometry: [at(0, 0), at(12, 0)] },
      { type: "way", id: 102, tags: { highway: "cycleway", bridge: "yes", layer: "1" }, geometry: [at(12, 0), at(30, 0)] },
      { type: "way", id: 103, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(6, -10), at(6, 10)] },
      { type: "way", id: 104, tags: { building: "office", "building:levels": "5" }, geometry: [at(0, -5), at(12, -5), at(12, 5), at(0, 5), at(0, -5)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, throughBuildings(r)]),
    [
      ["w100", false],
      ["w101", true],
      ["w102", false],
      ["w103", true],
    ],
  );
});

test("parseOsm reads steps' count and which way they climb", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 90, tags: { highway: "steps", step_count: "41", incline: "down" }, geometry: [at(0, 0), at(20, 0)] },
      { type: "way", id: 91, tags: { highway: "steps", step_count: "12", incline: "15%" }, geometry: [at(0, 10), at(5, 10)] },
      { type: "way", id: 92, tags: { highway: "steps", step_count: "many", incline: "-20%" }, geometry: [at(0, 20), at(5, 20)] },
      { type: "way", id: 93, tags: { highway: "footway", step_count: "3", incline: "up" }, geometry: [at(0, 30), at(5, 30)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, r.stepCount, r.incline]),
    [
      ["w90", 41, "down"],
      ["w91", 12, "up"],
      ["w92", undefined, "down"],
      ["w93", undefined, undefined],
    ],
  );
});

test("parseOsm takes corridors for ways indoors, tagged so or not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 70, tags: { highway: "footway", tunnel: "yes", layer: "-1" }, geometry: [at(0, 0), at(0, 10)] },
      { type: "way", id: 71, tags: { highway: "corridor", indoor: "yes" }, geometry: [at(0, 10), at(0, 20)] },
      { type: "way", id: 72, tags: { highway: "corridor" }, geometry: [at(0, 0), at(0, -10)] },
      { type: "way", id: 73, tags: { highway: "corridor" }, geometry: [at(100, 0), at(100, 10)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.kind, r.width]), [["w70", "footway", 2.5], ["w71", "corridor", 3], ["w72", "corridor", 3]]);
});

test("openDoorways opens a building's walls where a covered way comes in at its door, from the ground there, a door wide, without a room", () => {
  // a stair hall (e 0 .. 4, n 0 .. 20): stairs from its door at n 0 up inside, and a way on out at its door at n 20
  const hall: Building = {
    osm: "w1", kind: "yes", part: false, hasParts: false, height: 8, minHeight: 0,
    polygon: { outer: [[0, 0], [4, 0], [4, 20], [0, 20]], holes: [] },
    entrances: [{ at: [2, 0], kind: "yes" }, { at: [2, 20], kind: "yes" }],
  };
  const way = (osm: string, line: Point[], kind: string): Road => ({ osm, kind, width: 2, layer: 0, bridge: false, tunnel: false, line });
  // narrow stairs open the wall as wide as they are, a wide way only as wide as a double door
  const stairs = { ...way("w2", [[2, 0], [2, 14]], "steps"), width: 1.6 };
  const on = { ...way("w3", [[2, 14], [2, 20], [2, 30]], "footway"), width: 2.5 };
  // a covered way past the building, at no door
  const past = way("w4", [[5, 0], [5, 20]], "footway");
  assert.equal(openDoorways([hall], [stairs, on, past], (_e, n) => 100 + n / 4), 2);
  const round = (p: Point) => p.map((v) => Math.round(v * 100) / 100);
  assert.deepEqual(defined(hall.passages).map((o) => [round(o.from), round(o.to), o.height, o.ground]), [
    [[1.2, 0], [2.8, 0], 3, 100],
    [[2.9, 20], [1.1, 20], 3, 105],
  ]);
  assert.equal(hall.passageRooms, undefined);
});

test("parseOsm reads street lamps: their mount, height, direction, lamp type, shape and mast", () => {
  const { features } = parseWorld(
    [
      { type: "node", id: 50, tags: { highway: "street_lamp", lamp_mount: "angled_mast", lamp_type: "LED" }, ...at(1, 2) },
      { type: "node", id: 51, tags: { highway: "street_lamp", power: "catenary_mast", support: "pole", structure: "Lattice", colour: "black" }, ...at(3, 2) },
      { type: "node", id: 52, tags: { highway: "street_lamp", support: "wall_mounted", height: "4.5", direction: "NE" }, ...at(5, 2) },
      { type: "node", id: 53, tags: { highway: "street_lamp", lamp_mount: "constructor" }, ...at(7, 2) },
      { type: "node", id: 54, tags: { highway: "street_lamp", lamp_mount: "bent_mast", "light:shape": "Spherical" }, ...at(9, 2) },
    ],
    origin,
  );
  const [angled, catenary, wall, unknown, swanNeck] = features.lamps;
  assert.deepEqual([swanNeck.mount, swanNeck.height, swanNeck.shape], ["bent", 5, "spherical"]);
  assert.deepEqual([angled.mount, angled.height, angled.heightEstimated, angled.lampType], ["angled", 8, true, "led"]);
  assert.ok(Math.abs(angled.point[0] - 1) < 0.01 && Math.abs(angled.point[1] - 2) < 0.01);
  assert.deepEqual([catenary.mount, catenary.height, catenary.structure, catenary.colour], ["catenary", 8, "lattice", "black"]);
  assert.deepEqual([angled.structure, angled.colour], [undefined, undefined]);
  // north-east is 45° clockwise from north: 45° counter-clockwise from east
  assert.deepEqual([wall.mount, wall.height, wall.heightEstimated, wall.toward], ["wall", 4.5, undefined, 45]);
  assert.deepEqual([unknown.mount, unknown.height], [undefined, 5]);
  assert.equal(features.trees.length, 0);
});

test("parseOsm reads the painted crossings, traffic signals and gates, and fences, walls and hedges", () => {
  const { features, streetNodes } = parseWorld(
    [
      { type: "node", id: 60, tags: { highway: "crossing", crossing: "uncontrolled", "crossing:markings": "zebra" }, ...at(1, 0) },
      { type: "node", id: 61, tags: { highway: "crossing", crossing: "traffic_signals" }, ...at(2, 0) },
      { type: "node", id: 62, tags: { highway: "crossing", crossing: "unmarked" }, ...at(3, 0) },
      { type: "node", id: 63, tags: { highway: "crossing", "crossing:markings": "no" }, ...at(4, 0) },
      { type: "node", id: 64, tags: { highway: "traffic_signals", "traffic_signals:direction": "backward" }, ...at(5, 0) },
      { type: "node", id: 65, tags: { barrier: "gate", width: "4", locked: "yes" }, ...at(6, 0) },
      { type: "way", id: 66, tags: { barrier: "fence", fence_type: "Wood" }, geometry: [at(0, 10), at(20, 10)] },
      { type: "way", id: 67, tags: { barrier: "wall", wall: "noise_barrier" }, geometry: [at(0, 20), at(20, 20)] },
      { type: "way", id: 68, tags: { barrier: "hedge", height: "2" }, geometry: [at(0, 30), at(20, 30)] },
      { type: "way", id: 69, tags: { barrier: "kerb" }, geometry: [at(0, 40), at(20, 40)] },
      { type: "way", id: 70, tags: { barrier: "fence", fence_type: "railing", material: "Cast_Iron", colour: "grey", design: "Rosette", layer: "1" }, geometry: [at(0, 50), at(20, 50)] },
      { type: "way", id: 71, tags: { barrier: "wall", wall: "parapet", material: "concrete", height: "1.1" }, geometry: [at(0, 60), at(20, 60)] },
    ],
    origin,
  );
  assert.deepEqual(
    streetNodes.map((s) => [s.kind, s.point[0].toFixed(1)]),
    [["crossing", "1.0"], ["crossing", "2.0"], ["signal", "5.0"], ["gate", "6.0"]],
  );
  assert.deepEqual([streetNodes[2], streetNodes[3]].map((s) => (s.kind === "signal" ? s.direction : s.kind === "gate" ? s.width : undefined)), ["backward", 4]);
  assert.equal(streetNodes[3].kind === "gate" ? streetNodes[3].locked : undefined, true);
  // the crossing with lights for those crossing it says so, the one without does not
  assert.deepEqual([streetNodes[0], streetNodes[1]].map((s) => (s.kind === "crossing" ? s.signals : undefined)), [undefined, true]);
  assert.deepEqual(
    features.barriers.map((b) => [b.osm, b.kind, b.height, b.heightEstimated, b.material]),
    [
      ["w66", "fence", 1.2, true, "wood"],
      ["w67", "wall", 3, true, "noise_barrier"],
      ["w68", "hedge", 2, undefined, undefined],
      ["w70", "fence", 1.2, true, "railing"],
      ["w71", "wall", 1.1, undefined, "concrete"],
    ],
  );
  // a railing keeps what it is made of, and its colour
  assert.deepEqual([features.barriers[3].madeOf, features.barriers[3].colour, features.barriers[0].madeOf], ["cast_iron", "grey", undefined]);
  // and its design, and a layer over the ground
  assert.deepEqual([features.barriers[3].design, features.barriers[3].layer, features.barriers[0].layer], ["rosette", 1, undefined]);
  // a bridge's parapet is told
  assert.deepEqual([features.barriers[4].parapet, features.barriers[1].parapet], [true, undefined]);
  // a kerb is no barrier: only its line
  assert.deepEqual(
    features.kerbs?.map((k) => [k.osm, k.line.map(([e, n]) => [Math.round(e), Math.round(n)])]),
    [["w69", [[0, 40], [20, 40]]]],
  );
});

test("cutIntoTiles cuts kerbs at the tiles' edges, and gives none where the features have none", () => {
  const { features } = parseWorld([{ type: "way", id: 1, tags: { barrier: "kerb", kerb: "raised" }, geometry: [at(50, 10), at(150, 10)] }], origin);
  const keys = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  const [west, east] = cutIntoTiles(features, keys, 100);
  const ends = (tile: typeof west) => tile.kerbs?.map((k) => [k.osm, k.line.map(([e]) => Math.round(e))]);
  assert.deepEqual([ends(west), ends(east)], [[["w1", [50, 100]]], [["w1", [100, 150]]]]);
  assert.equal(cutIntoTiles({ ...features, kerbs: undefined }, keys, 100)[0].kerbs, undefined);
});

test("parseOsm runs a closed way's line back to its start", () => {
  const square = [at(0, 0), at(20, 0), at(20, 20), at(0, 20), at(0, 0)];
  const { features } = parseWorld(
    [
      { type: "way", id: 80, tags: { barrier: "fence" }, geometry: square },
      { type: "way", id: 81, tags: { highway: "primary", junction: "roundabout" }, geometry: square },
      { type: "way", id: 82, tags: { railway: "tram" }, geometry: square },
      { type: "way", id: 83, tags: { natural: "tree_row" }, geometry: square },
    ],
    origin,
  );
  const corners = (line: Point[]) => line.map(([e, n]) => [Math.round(e), Math.round(n)]);
  const closedSquare = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
  assert.deepEqual(corners(defined(features.barriers[0]).line), closedSquare);
  assert.deepEqual(corners(defined(features.roads[0]).line), closedSquare);
  assert.deepEqual(corners(defined(features.rails[0]).line), closedSquare);
  // a closed row plants no second tree on its first
  const trees = features.trees.map((t) => `${Math.round(t.point[0])},${Math.round(t.point[1])}`);
  assert.equal(new Set(trees).size, trees.length);
});

test("trees go to the tile of their trunk and lamps to the tile of their foot, south to north", () => {
  const tree = (e: number, n: number): Tree => ({ point: [e, n], kind: "broadleaved", height: 8.04 });
  const trees = [tree(50, 60), tree(150, 10), { ...tree(20, 30), genus: "tilia" }, { ...tree(20, 80), trunk: 2.54 }];
  const lamps = [{ point: [150, 70] satisfies Point, height: 8 }, { point: [150, 20] satisfies Point, height: 5 }];
  const features = { roads: [], rails: [], buildings: [], areas: [], trees, lamps, crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  const [west, east] = cutIntoTiles(features, [{ x: 0, y: 0 }, { x: 1, y: 0 }], 100);
  assert.deepEqual(west.trees.map((t) => t.point), [[20, 30], [50, 60], [20, 80]]);
  assert.deepEqual(east.trees.map((t) => t.point), [[150, 10]]);
  assert.deepEqual([west.lamps, east.lamps.map((l) => l.point)], [[], [[150, 20], [150, 70]]]);
});

test("meters parses OSM lengths", () => {
  assert.equal(meters("12"), 12);
  assert.equal(meters("12,5 m"), 12.5);
  assert.equal(meters("10 ft")?.toFixed(3), "3.048");
  assert.equal(meters("about 12"), undefined);
});

test("areaKind prefers the first matching rule", () => {
  assert.equal(areaKind({ leisure: "park", natural: "water" }), "water");
  assert.equal(areaKind({ "area:highway": "footway" }), "paved");
  assert.equal(areaKind({ landuse: "residential" }), undefined);
  assert.equal(areaKind({ leisure: "outdoor_seating", surface: "paving_stones" }), "paved");
});

test("areaKind makes farmland a field, and wetlands, golf courses and orchards grass", () => {
  assert.equal(areaKind({ landuse: "farmland" }), "field");
  assert.equal(areaKind({ natural: "wetland", wetland: "reedbed" }), "grass");
  assert.equal(areaKind({ leisure: "golf_course" }), "grass");
  assert.equal(areaKind({ landuse: "orchard" }), "grass");
});

test("areaKind makes a shingle of stones rock, as bare rock and scree, and a beach sand", () => {
  assert.equal(areaKind({ natural: "shingle" }), "rock");
  assert.equal(areaKind({ natural: "bare_rock" }), "rock");
  assert.equal(areaKind({ natural: "beach" }), "sand");
});

test("elementsWithin keeps the elements reaching into the box, whole, and the tunnels anywhere", () => {
  const box = { south: 61.5, west: 23.7, north: 61.51, east: 23.71 };
  const elements: OverpassResponse["elements"] = [
    { type: "node", id: 1, lat: 61.505, lon: 23.705 },
    { type: "node", id: 2, lat: 61.6, lon: 23.705 },
    // across the box without a point in it
    { type: "way", id: 3, geometry: [{ lat: 61.505, lon: 23.6 }, { lat: 61.505, lon: 23.8 }] },
    { type: "way", id: 4, geometry: [{ lat: 61.52, lon: 23.6 }, { lat: 61.52, lon: 23.8 }] },
    { type: "way", id: 5, center: { lat: 61.501, lon: 23.701 } },
    { type: "relation", id: 6, members: [{ type: "way", role: "outer", geometry: [{ lat: 61.4, lon: 23.6 }, { lat: 61.6, lon: 23.6 }, { lat: 61.6, lon: 23.8 }] }] },
    { type: "relation", id: 7, members: [{ type: "node", role: "", lat: 61.7, lon: 23.705 }] },
    { type: "relation", id: 8, members: [] },
    // a tunnel's way, far off
    { type: "way", id: 9, tags: { highway: "trunk", tunnel: "yes" }, geometry: [{ lat: 61.52, lon: 23.6 }, { lat: 61.52, lon: 23.8 }] },
  ];
  assert.deepEqual(elementsWithin(elements, box).map((e) => e.id), [1, 3, 5, 6, 8, 9]);
});

test("mergeOverpass gives the pieces' elements once each, in Overpass' order, with the oldest timestamp", () => {
  const west: OverpassResponse = {
    osm3s: { timestamp_osm_base: "2026-10-20T10:00:00Z" },
    elements: [
      { type: "node", id: 5, lat: 61.5, lon: 23.7 },
      { type: "way", id: 3, geometry: [{ lat: 61.5, lon: 23.7 }, { lat: 61.5, lon: 23.8 }] },
      { type: "relation", id: 1, members: [] },
    ],
  };
  const east: OverpassResponse = {
    osm3s: { timestamp_osm_base: "2026-10-20T09:59:00Z" },
    elements: [
      { type: "node", id: 2, lat: 61.5, lon: 23.8 },
      // across the pieces' edge, in both
      { type: "way", id: 3, geometry: [{ lat: 61.5, lon: 23.7 }, { lat: 61.5, lon: 23.8 }] },
      { type: "way", id: 1, geometry: [{ lat: 61.5, lon: 23.8 }, { lat: 61.6, lon: 23.8 }] },
    ],
  };
  const merged = mergeOverpass([west, east]);
  assert.deepEqual(merged.elements.map((e) => `${e.type}/${e.id}`), ["node/2", "node/5", "way/1", "way/3", "relation/1"]);
  assert.equal(merged.osm3s?.timestamp_osm_base, "2026-10-20T09:59:00Z");
  assert.equal(mergeOverpass([west]), west);
});

test("tilesCoveringAny gives each tile of overlapping rectangles once, and tilePieces groups them on a grid", () => {
  const tiles = tilesCoveringAny([{ minX: -50, minY: -50, maxX: 150, maxY: 50 }, { minX: 50, minY: 0, maxX: 250, maxY: 150 }], 100);
  assert.deepEqual(tiles.map((t) => `${t.x}_${t.y}`), ["-1_-1", "0_-1", "1_-1", "-1_0", "0_0", "1_0", "2_0", "0_1", "1_1", "2_1"]);
  const pieces = tilePieces(tiles, 2);
  assert.deepEqual(pieces.map((piece) => piece.map((t) => `${t.x}_${t.y}`)), [["-1_-1"], ["0_-1", "1_-1"], ["-1_0"], ["0_0", "1_0", "0_1", "1_1"], ["2_0", "2_1"]]);
});

test("overpassQuery asks for every area rule key", () => {
  const query = overpassQuery({ south: 1, west: 2, north: 3, east: 4 });
  assert.match(query, /\[bbox:1,2,3,4\]/);
  assert.match(query, /way\["natural"~"\^\(water\|sand\|/);
  assert.match(query, /way\["landuse"~"\^\([^)]*\|farmland\)\$"\];/);
  assert.match(query, /way\["area:highway"\];/);
  assert.match(query, /node\[natural~"\^\(tree\|shrub\)\$"\];/);
  assert.match(query, /way\[natural=tree_row\];/);
  assert.match(query, /way\[man_made~"\^\(chimney\|ventilation_shaft\|storage_tank\|silo\|water_tower\|tower\|gasometer\)\$"\];/);
  assert.match(query, /way\["roof:ridge"=yes\];/);
  assert.match(query, /way\[barrier~"\^\([^)]*\|kerb\)\$"\];/);
});

test("a part with roof:shape=many gets its roof from the ridge line in it", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { "building:part": "yes", height: "10", "roof:height": "4", "roof:shape": "many" }, geometry: [at(0, 0), at(10, 0), at(10, 20), at(0, 20), at(0, 0)] },
      { type: "way", id: 2, tags: { "roof:ridge": "yes" }, geometry: [at(5, 0), at(6, 10), at(5, 20)] },
    ],
    origin,
  );
  const [part] = features.buildings;
  assert.equal(part.roofHeight, 4);
  assert.ok(part.roofFaces);
  assert.equal(Math.max(...part.roofFaces.points.filter((_, i) => i % 3 === 2)), 1);
  assert.equal(part.roofShape, undefined);
});

/** A width x depth rectangle (east x north) with its south-west corner at east, north */
function rectangle(east: number, north: number, width: number, depth: number) {
  return [at(east, north), at(east + width, north), at(east + width, north + depth), at(east, north + depth), at(east, north)];
}

test("pitched roofs: shape, ridge direction and height from OSM or guessed", () => {
  const tan = Math.tan((27 * Math.PI) / 180);
  const { features } = parseWorld(
    [
      // a house 10 m long east-west and 6 m deep: a guessed gabled roof on two storeys
      { type: "way", id: 30, tags: { building: "house" }, geometry: rectangle(0, 0, 10, 6) },
      { type: "way", id: 31, tags: { building: "house", "roof:orientation": "across" }, geometry: rectangle(20, 0, 10, 6) },
      // a skillion roof sloping down to the south, and a hipped one inside a tagged height
      { type: "way", id: 32, tags: { building: "yes", "roof:shape": "skillion", "roof:direction": "S", "building:levels": "1" }, geometry: rectangle(40, 0, 10, 6) },
      { type: "way", id: 33, tags: { building: "apartments", "roof:shape": "hipped", height: "8" }, geometry: rectangle(60, 0, 30, 20) },
      // roof:levels=0 is not a flat roof; roof:height is kept
      { type: "way", id: 34, tags: { building: "house", "roof:shape": "gabled", "roof:levels": "0", "building:levels": "1" }, geometry: rectangle(0, 20, 10, 6) },
      { type: "way", id: 35, tags: { building: "house", "roof:shape": "gabled", "roof:height": "2.5", "building:levels": "1" }, geometry: rectangle(20, 20, 10, 6) },
      // no guess for an L-shaped house, apartments, a tagged flat roof or a building part
      {
        type: "way",
        id: 36,
        tags: { building: "house" },
        geometry: [at(0, 40), at(10, 40), at(10, 44), at(4, 44), at(4, 50), at(0, 50), at(0, 40)],
      },
      { type: "way", id: 37, tags: { building: "apartments" }, geometry: rectangle(20, 40, 10, 6) },
      { type: "way", id: 38, tags: { building: "house", "roof:shape": "flat" }, geometry: rectangle(40, 40, 10, 6) },
      { type: "way", id: 39, tags: { "building:part": "house" }, geometry: rectangle(60, 40, 10, 6) },
    ],
    origin,
  );
  const get = (osm: string) => defined(features.buildings.find((b) => b.osm === osm));
  const roof = (osm: string) => {
    const b = get(osm);
    return [b.roofShape, b.roofAngle === undefined ? undefined : Math.round(b.roofAngle) % 180, b.roofHeight?.toFixed(2)];
  };
  assert.deepEqual(roof("w30"), ["gabled", 0, (3 * tan).toFixed(2)]);
  assert.equal(get("w30").height.toFixed(2), (6 + 3 * tan).toFixed(2));
  // across: the ridge runs north-south and spans the 10 m side
  assert.deepEqual(roof("w31"), ["gabled", 90, (5 * tan).toFixed(2)]);
  const skillion = get("w32");
  assert.deepEqual([skillion.roofShape, Math.round(defined(skillion.roofAngle))], ["skillion", 270]);
  assert.equal(skillion.height.toFixed(2), (3 + 6 * Math.tan((10 * Math.PI) / 180)).toFixed(2));
  assert.deepEqual([get("w33").height, get("w33").roofHeight], [8, 4]);
  assert.deepEqual(roof("w34"), ["gabled", 0, (3 * tan).toFixed(2)]);
  assert.deepEqual([get("w35").height, get("w35").roofHeight], [5.5, 2.5]);
  for (const osm of ["w36", "w37", "w38", "w39"]) {
    assert.deepEqual(roof(osm), [undefined, undefined, undefined], osm);
  }
  // which of the shape and the height are guesses, for better data to replace
  const guesses = (osm: string) => [get(osm).roofShapeEstimated, get(osm).roofHeightEstimated];
  assert.deepEqual(
    ["w30", "w33", "w34", "w35", "w37", "w38"].map(guesses),
    [
      [true, true],
      [undefined, true],
      [undefined, true],
      [undefined, undefined],
      [true, undefined],
      [undefined, undefined],
    ],
  );
});

test("steps (building:part=steps) tell their count and keep a skillion roof however narrow", () => {
  const { features } = parseWorld(
    [
      // three steps 0.6 m deep, sloping down to the south; five 5 m deep, sloping down to the west, with no count
      {
        type: "way",
        id: 50,
        tags: { "building:part": "steps", height: "0.5", "roof:shape": "skillion", "roof:height": "0.5", "roof:direction": "S", step_count: "3" },
        geometry: rectangle(0, 0, 3, 0.6),
      },
      { type: "way", id: 51, tags: { "building:part": "steps", height: "1", "roof:shape": "skillion", "roof:height": "1", "roof:direction": "W" }, geometry: rectangle(10, 0, 2, 5) },
      // as narrow a building keeps no roof, and other buildings no count
      { type: "way", id: 52, tags: { building: "yes", "roof:shape": "skillion", "roof:direction": "S", step_count: "3" }, geometry: rectangle(20, 0, 3, 0.6) },
    ],
    origin,
  );
  const steps = (osm: string) => {
    const b = defined(features.buildings.find((x) => x.osm === osm));
    return [b.stepCount, b.roofShape, b.roofAngle === undefined ? undefined : Math.round(b.roofAngle), b.roofHeight];
  };
  assert.deepEqual(steps("w50"), [3, "skillion", 270, 0.5]);
  assert.deepEqual(steps("w51"), [undefined, "skillion", 180, 1]);
  assert.deepEqual(steps("w52").slice(0, 2), [undefined, undefined]);
});

test("a way through a building opens its walls and is drawn on the ground", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 40, tags: { building: "apartments", "building:levels": "4" }, geometry: rectangle(0, 0, 20, 10) },
      // a footway straight through west to east, a service road at 45 degrees with a maxheight
      { type: "way", id: 41, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(-5, 5), at(25, 5)] },
      { type: "way", id: 42, tags: { highway: "service", tunnel: "building_passage", maxheight: "3.5" }, geometry: [at(5, -3), at(18, 10)] },
      { type: "way", id: 43, tags: { highway: "footway", tunnel: "yes" }, geometry: [at(0, -20), at(10, -20)] },
    ],
    origin,
  );
  const house = defined(features.buildings.find((b) => b.osm === "w40"));
  const round = (p: number[]) => p.map((v) => Math.round(v * 10) / 10);
  const openings = defined(house.passages).map((o) => [...round([...o.from, ...o.to]), o.height]);
  assert.deepEqual(
    openings.sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    [
      // the footway is 2.5 m wide (5 +- 1.25, rounded down); the west wall runs north to south
      [0, 6.2, 0, 3.7, 3],
      // the service road crosses the south wall at (8, 0) and the north wall (running west) at (18, 10),
      // 4 m wide at 45 degrees
      [5.2, 0, 10.8, 0, 3.5],
      [20, 3.7, 20, 6.2, 3],
      [20, 10, 15.2, 10, 3.5],
    ],
  );
  // a passage over a straight corner in the middle of a wall opens both edges
  const { features: gate } = parseWorld(
    [
      { type: "way", id: 44, tags: { building: "yes" }, geometry: [at(40, 20), at(45, 20), at(50, 20), at(50, 26), at(40, 26), at(40, 20)] },
      { type: "way", id: 45, tags: { highway: "pedestrian", tunnel: "building_passage" }, geometry: [at(45.25, 15), at(45.25, 30)] },
    ],
    origin,
  );
  const gateOpenings = defined(gate.buildings[0].passages).map((o) => round([...o.from, ...o.to]));
  assert.deepEqual(
    gateOpenings.sort((a, b) => a[1] - b[1] || a[0] - b[0]),
    [
      [42.8, 20, 45, 20],
      [45, 20, 47.8, 20],
      [47.8, 26, 42.8, 26],
    ],
  );

  const tunnel = (osm: string) => inTunnel(defined(features.roads.find((r) => r.osm === osm)));
  assert.deepEqual([tunnel("w41"), tunnel("w42"), tunnel("w43")], [false, false, true]);
});

test("a building passage tagged short of its building's wall, where a way goes on, goes on straight through the wall", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 60, tags: { building: "office", layer: "2" }, geometry: rectangle(0, 0, 20, 10) },
      // tagged from the east wall to 3 m inside the west one, where a footway along the front meets it, the outline
      // reaching a little past the front
      { type: "way", id: 61, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(25, 5), at(3, 5)] },
      { type: "way", id: 62, tags: { highway: "footway" }, geometry: [at(3, 5), at(1, 5)] },
      { type: "way", id: 63, tags: { highway: "footway" }, geometry: [at(1, -10), at(1, 5), at(1, 20)] },
    ],
    origin,
  );
  const walls = (osm: string, f = features) => defined(f.buildings.find((b) => b.osm === osm)).passages?.map((o) => Math.round(o.from[0])).sort((a, b) => a - b);
  assert.deepEqual(walls("w60"), [0, 20]);
  // one ending a hair inside the wall, which it then does not cross
  const { features: hair } = parseWorld(
    [
      { type: "way", id: 64, tags: { building: "office" }, geometry: rectangle(0, 0, 20, 10) },
      { type: "way", id: 65, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(25, 5), at(0.1, 5)] },
      { type: "way", id: 66, tags: { highway: "footway" }, geometry: [at(0.1, 5), at(-5, 5)] },
    ],
    origin,
  );
  assert.deepEqual(walls("w64", hair), [0, 20]);
  // with no way on from its end, a way on in a tunnel, or the wall too far, the end stays shut
  const { features: shut } = parseWorld(
    [
      { type: "way", id: 70, tags: { building: "office" }, geometry: rectangle(0, 0, 20, 10) },
      { type: "way", id: 71, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(25, 5), at(3, 5)] },
      { type: "way", id: 72, tags: { building: "office" }, geometry: rectangle(0, 20, 20, 30) },
      { type: "way", id: 73, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(25, 25), at(3, 25)] },
      { type: "way", id: 74, tags: { highway: "footway", tunnel: "yes", layer: "-1" }, geometry: [at(3, 25), at(3, 40)] },
      { type: "way", id: 75, tags: { building: "office" }, geometry: rectangle(0, 50, 40, 60) },
      { type: "way", id: 76, tags: { highway: "footway", tunnel: "building_passage" }, geometry: [at(45, 55), at(25, 55)] },
      { type: "way", id: 77, tags: { highway: "footway" }, geometry: [at(25, 55), at(25, 70)] },
    ],
    origin,
  );
  assert.deepEqual([walls("w70", shut), walls("w72", shut), walls("w75", shut)], [[20], [20], [40]]);
  // an arcade along the front inside the outline, a layer over the sidewalks going on from its ends on the walls,
  // is carried on through both
  const { features: arcade } = parseWorld(
    [
      // the arcade's ends are corners of the outline, as where it is drawn to the wall's nodes
      { type: "way", id: 80, tags: { building: "office", layer: "2" }, geometry: [at(0, 0), at(40, 0), at(40, 8), at(40, 10), at(0, 10), at(0, 8), at(0, 0)] },
      { type: "way", id: 81, tags: { highway: "footway", covered: "arcade", layer: "1" }, geometry: [at(0, 8), at(40, 8)] },
      { type: "way", id: 82, tags: { highway: "footway" }, geometry: [at(-10, 8), at(0, 8)] },
      { type: "way", id: 83, tags: { highway: "footway" }, geometry: [at(40, 8), at(50, 8)] },
    ],
    origin,
  );
  // the walls astride each end's corner open
  assert.deepEqual([...new Set(walls("w80", arcade))], [0, 40]);
});

test("a passage is carried on through its wall where a way on the ground goes on from it, whatever its layer", () => {
  const office: Building = { osm: "w1", kind: "office", part: false, hasParts: false, height: 15, minHeight: 0, polygon: { outer: [[0, 0], [40, 0], [40, 10], [0, 10]], holes: [] } };
  const way = (osm: string, line: Point[], layer: number, tunnel = false): Road => ({ osm, kind: "footway", width: 2, layer, bridge: false, tunnel, line });
  // an arcade a layer over the sidewalk going on from its end on the west wall
  const arcade = way("w2", [[20, 8], [0, 8]], 1);
  const passage = { line: arcade.line, width: 2, height: 3 };
  const on = passagesOnToWalls([{ road: arcade, passage }], [arcade, way("w3", [[0, 8], [-10, 8]], 0)], [office]);
  assert.deepEqual(on.map((p) => p.line.map((q) => q.map(Math.round))), [[[1, 8], [-1, 8]]]);
  // not into a tunnel going on
  assert.deepEqual(passagesOnToWalls([{ road: arcade, passage }], [arcade, way("w4", [[0, 8], [-10, 8]], -1, true)], [office]), []);
});

test("a tunnel through a building is taken for a passage, a ramp into it or a deep tunnel is not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 50, tags: { building: "yes", "building:levels": "3" }, geometry: rectangle(0, 0, 20, 10) },
      { type: "way", id: 51, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(-1, 5), at(21, 5)] },
      { type: "way", id: 52, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(10, -5), at(10, 6)] },
      { type: "way", id: 53, tags: { highway: "footway", tunnel: "yes", layer: "-2" }, geometry: [at(5, -5), at(5, 15)] },
    ],
    origin,
  );
  const road = (osm: string) => defined(features.roads.find((r) => r.osm === osm));
  assert.deepEqual([road("w51"), road("w52"), road("w53")].map(inTunnel), [false, true, true]);
  assert.deepEqual([road("w51").tunnel, road("w51").passage], [true, true]);
  // only the west and east walls open, for w51
  assert.deepEqual(defined(features.buildings[0].passages).map((o) => Math.round(o.from[0])).sort((a, b) => a - b), [0, 20]);
});

test("a tunnel through a building ending at its far wall with no way on opens only the wall it comes in at", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 64, tags: { building: "yes" }, geometry: rectangle(0, 0, 10, 20) },
      { type: "way", id: 65, tags: { highway: "service" }, geometry: [at(5, 30), at(5, 20)] },
      // a ramp down into a garage under the building's south end, which OSM does not draw
      { type: "way", id: 66, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(5, 20), at(5, 0)] },
    ],
    origin,
  );
  const ramp = defined(features.roads.find((r) => r.osm === "w66"));
  assert.equal(ramp.passage, true);
  const building = features.buildings[0];
  // the north wall opens, the south one not
  assert.deepEqual(defined(building.passages).map((o) => Math.round(o.from[1])), [20]);
  // its room is walled across short of the south wall
  const rooms = defined(building.passageRooms);
  const norths = rooms.flatMap((r) => r.sections.flatMap(([a, b]) => [a[1], b[1]]));
  assert.ok(Math.min(...norths) > 0.5, `the room's south end: ${Math.min(...norths)}`);
});

test("an arcade along a building's front is a passage however long, as are covered steps up to it ending inside", () => {
  const { features, throughBuildings } = parseWorld(
    [
      { type: "way", id: 55, tags: { building: "office", "building:levels": "5", layer: "2" }, geometry: rectangle(0, 0, 80, 20) },
      { type: "way", id: 56, tags: { highway: "footway", covered: "arcade", layer: "1" }, geometry: [at(-2, 18), at(70, 18), at(82, 18)] },
      { type: "way", id: 57, tags: { highway: "steps", covered: "yes" }, geometry: [at(85, 10), at(70, 10)] },
      { type: "way", id: 58, tags: { highway: "footway" }, geometry: [at(70, 10), at(70, 18)] },
      // ending 8 m inside with no way on, or where a way goes on but below the ground or on a storey above
      { type: "way", id: 59, tags: { highway: "footway", covered: "yes" }, geometry: [at(40, -3), at(40, 8)] },
      { type: "way", id: 60, tags: { highway: "service", covered: "yes", layer: "-1" }, geometry: [at(20, -3), at(20, 8)] },
      { type: "way", id: 61, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(20, 8), at(30, 8)] },
      { type: "way", id: 62, tags: { highway: "footway", covered: "yes", level: "1" }, geometry: [at(60, -3), at(60, 8)] },
      { type: "way", id: 63, tags: { highway: "footway", level: "1" }, geometry: [at(60, 8), at(65, 8)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, throughBuildings(r)]),
    [
      ["w56", true],
      ["w57", true],
      ["w58", false],
      ["w59", false],
      ["w60", false],
      ["w61", false],
      ["w62", false],
      ["w63", false],
    ],
  );
  // the west and east walls open for the arcade, the east wall for the steps
  const openings = defined(features.buildings[0].passages).map((o) => [o.from, o.to].map(([e, n]) => [Math.round(e), Math.round(n)]));
  assert.deepEqual(
    openings.sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1]),
    [
      [[0, 19], [0, 17]],
      [[80, 9], [80, 11]],
      [[80, 17], [80, 19]],
    ],
  );
});

test("a way through a building gets a room walled off from the building's insides", () => {
  const building = (outer: Point[], holes: Point[][] = []): Building => ({
    osm: "w1",
    kind: "apartments",
    part: false,
    hasParts: false,
    height: 15,
    minHeight: 0,
    polygon: { outer, holes },
  });
  const round = (points: Point[]) => points.flatMap((p) => p.map((v) => Math.round(v * 10) / 10));
  const rooms = (b: Building) =>
    defined(b.passageRooms).map((room) => ({ sections: room.sections.map(round), closed: room.closed, walls: room.walls.map(round) }));

  // into a courtyard: the room goes from the street through the building, not on into the courtyard
  const block = building(
    [[0, 0], [30, 0], [30, 30], [0, 30]],
    [[[10, 10], [10, 20], [20, 20], [20, 10]]],
  );
  openPassages([block], [{ line: [[15, -5], [15, 15]], width: 2, height: 3 }]);
  assert.deepEqual(rooms(block), [
    {
      sections: [[14, 0, 16, 0], [14, 10, 16, 10]],
      closed: [false, false],
      walls: [[14, 0, 14, 10], [16, 10, 16, 0]],
    },
  ]);
  assert.equal(defined(block.passageRooms)[0].height, 3);

  // turning left inside and ending there: a mitred corner, and a wall across the end
  const house = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages([house], [{ line: [[-5, 5], [10, 5], [10, 8]], width: 2, height: 3 }]);
  assert.deepEqual(rooms(house), [
    {
      sections: [[0, 6, 0, 4], [9, 6, 11, 4], [9, 8, 11, 8]],
      closed: [false, true],
      walls: [[0, 6, 9, 6], [9, 6, 9, 8], [9, 8, 11, 8], [11, 8, 11, 4], [11, 4, 0, 4]],
    },
  ]);

  // ways crossing inside are one space: neither room has walls in the other
  const cross = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages(
    [cross],
    [
      { line: [[-5, 5], [25, 5]], width: 2, height: 3 },
      { line: [[10, -5], [10, 15]], width: 2, height: 4 },
    ],
  );
  assert.deepEqual(
    rooms(cross).map((room) => room.walls),
    [
      [[0, 6, 9, 6], [11, 6, 20, 6], [20, 4, 11, 4], [9, 4, 0, 4]],
      [[9, 0, 9, 4], [9, 6, 9, 10], [11, 10, 11, 6], [11, 4, 11, 0]],
    ],
  );

  // a way ending on the wall, a hair inside, has no wall across that end: the building's wall is there
  const edge = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages([edge], [{ line: [[0.1, 5], [25, 5]], width: 2, height: 3 }]);
  assert.deepEqual(rooms(edge).map((room) => room.closed), [[false, false]]);

  // rooms overlapping on the same side of their walls (a passage carried on through the wall over the passage's
  // own) both keep them there, but not across where one goes on into the other
  const over = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages(
    [over],
    [
      { line: [[-5, 5], [12, 5]], width: 2, height: 3 },
      { line: [[9, 5], [25, 5]], width: 2, height: 3 },
    ],
  );
  assert.deepEqual(
    rooms(over).map((room) => room.walls),
    [
      [[0, 6, 12, 6], [12, 4, 0, 4]],
      [[9, 6, 20, 6], [20, 4, 9, 4]],
    ],
  );

  // a passage ending just inside the wall, carried on out through it by another: its end there is open, its
  // sides walled on
  const mouth = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages(
    [mouth],
    [
      { line: [[0.1, 5], [25, 5]], width: 2, height: 3 },
      { line: [[1.1, 5], [-0.9, 5]], width: 2, height: 3 },
    ],
  );
  assert.deepEqual(
    rooms(mouth).map((room) => room.walls),
    [
      [[0.1, 6, 20, 6], [20, 4, 0.1, 4]],
      [[1.1, 4, 0, 4], [0, 6, 1.1, 6]],
    ],
  );

  // a short way from the wall to where a passage starts inside, and another over it the other way: rooms over each
  // other at the mouth, whose sides no other room is behind, keep them
  const stub = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages(
    [stub],
    [
      { line: [[0, 5], [1, 5]], width: 2.8, height: 3 },
      { line: [[1, 5], [25, 5]], width: 3.2, height: 3 },
      { line: [[1, 5], [-1, 5]], width: 2.8, height: 3 },
    ],
  );
  const mouthSides = (walls: Point[][]) => walls.filter(([a, b]) => a[1] === b[1] && Math.max(a[0], b[0]) <= 1 && Math.abs(Math.abs(a[1] - 5) - 1.4) < 0.01);
  for (const room of [rooms(stub)[0], rooms(stub)[2]]) {
    assert.equal(mouthSides(room.walls.map((w) => [[w[0], w[1]], [w[2], w[3]]])).length, 2, `walls ${JSON.stringify(room.walls)}`);
  }

  // ways along each other a little apart (a walk beside steps, a rail between them) are one space: their rooms meet
  // halfway, no walls between them, the same ceiling
  const beside = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages([beside], [{ line: [[-5, 4], [25, 4]], width: 2, height: 3 }, { line: [[-5, 6.4], [10, 6.4]], width: 2, height: 2.5 }]);
  const [walk, steps] = defined(beside.passageRooms);
  // the steps' room's south side, from the wall to its end, now on the walk's north side halfway
  assert.deepEqual(steps.sections.map(round), [[0, 7.4, 0, 5.2], [10, 7.4, 10, 5.2]]);
  assert.ok(!walk.walls.some(([a, b]) => a[0] < 10 && b[0] < 10 && Math.abs(a[1] - 5) < 0.3 && Math.abs(b[1] - 5) < 0.3), `walls ${walk.walls.map(round)}`);
  assert.ok(!steps.walls.some(([a, b]) => Math.abs(a[1] - 5.2) < 0.01 && Math.abs(b[1] - 5.2) < 0.01), `walls ${steps.walls.map(round)}`);

  // a wider way's end inside, a walk going on from its middle aslant and steps beside it: no walls in the gap
  // between the three, but the walk's and the steps' far ends walled
  const split = building([[0, 0], [30, 0], [30, 10], [0, 10]]);
  openPassages(
    [split],
    [
      { line: [[-5, 5], [15, 5]], width: 3.2, height: 3 },
      { line: [[15, 5], [15.6, 5.6], [25, 5.6]], width: 1.8, height: 3 },
      { line: [[15, 3.95], [25, 3.95]], width: 1.1, height: 3 },
    ],
  );
  const splitWalls = defined(split.passageRooms).flatMap((room) => room.walls);
  assert.ok(!splitWalls.some(([a, b]) => [a, b].some(([x, y]) => x > 14.9 && x < 16 && y > 4.4 && y < 5.2)), `walls ${splitWalls.map(round)}`);
  assert.ok(splitWalls.some(([a, b]) => a[0] === 25 && b[0] === 25 && a[1] - b[1] > 1.8), `walls ${splitWalls.map(round)}`);

  // a way ending at a door's in the side wall, that one carried on out through the wall, and steps going on beside
  // them: they part there, and the corner between the door's room and the steps' is walled on both its sides
  const corner = building([[0, 0], [13.4, 0], [13.3, 6.2], [12.8, 8.8], [0, 6.8]]);
  openPassages(
    [corner],
    [
      { line: [[6.4, 5.7], [6.9, 6.4], [10.4, 6.9]], width: 1.8, height: 3 },
      { line: [[10.4, 6.9], [10.2, 8.4]], width: 3.4, height: 4 },
      { line: [[10.34, 7.4], [10.07, 9.4]], width: 3.4, height: 4 },
      { line: [[13.3, 5.8], [6.5, 4.8]], width: 1.1, height: 3 },
    ],
  );
  const cornerWalls = defined(corner.passageRooms).flatMap((room) => room.walls);
  const intoCorner: [Point, Point][] = [[[10.2, 6.3], [11.4, 6.5]], [[10.2, 6.7], [11.4, 6.6]], [[11, 7.6], [11.4, 6.7]], [[11.6, 7.8], [11.8, 6.8]]];
  for (const [from, to] of intoCorner) {
    assert.ok(cornerWalls.some(([a, b]) => crossing(a, b, from, to, 0)), `${from} sees ${to} past the walls ${cornerWalls.map(round).join(" ")}`);
  }
  // and the corner's two walls go on past each other, so that no slit is left where they meet
  const meeting = cornerWalls.filter(([a, b]) => [a, b].every(([x, y]) => x > 10 && x < 12.5 && y > 5.7 && y < 7.6));
  assert.equal(meeting.length, 2);
  const [[a, b], [c, d]] = meeting;
  const past = [crossing(a, b, c, d, 0), crossing(c, d, a, b, 0)].map((hit) => defined(hit).at);
  assert.ok(past.every((at) => at > 0.05 && at < 0.95), `cross at ${past}`);

  // a tunnel in a cut under a building (no height) only opens its walls
  const station = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  openPassages([station], [{ line: [[-5, 5], [25, 5]], width: 2, height: 0 }]);
  assert.equal(station.passageRooms, undefined);
});

test("compassDegrees reads degrees and compass points", () => {
  assert.equal(compassDegrees("SE"), 135);
  assert.equal(compassDegrees("nnw"), 337.5);
  assert.equal(compassDegrees("-90"), 270);
  assert.equal(compassDegrees("uphill"), undefined);
});

test("an open roof over a road is lifted above vehicles, but not a carport; stop shelters get their own height", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 20, tags: { highway: "primary" }, geometry: [at(0, 5), at(30, 5)] },
      { type: "way", id: 21, tags: { highway: "footway" }, geometry: [at(0, 25), at(30, 25)] },
      // over the road, over the footway only, and over the road with a tagged height
      { type: "way", id: 22, tags: { building: "roof", "building:levels": "1" }, geometry: square(10, 0, 10) },
      { type: "way", id: 23, tags: { building: "roof" }, geometry: square(10, 20, 10) },
      { type: "way", id: 24, tags: { building: "roof", height: "3.5" }, geometry: square(10, 0, 10) },
      { type: "way", id: 25, tags: { building: "yes", amenity: "shelter", shelter_type: "public_transport" }, geometry: square(40, 0, 3) },
      // a carport over the road is for cars
      { type: "way", id: 26, tags: { building: "carport" }, geometry: square(20, 0, 10) },
    ],
    origin,
  );
  const height = (osm: string) => defined(features.buildings.find((b) => b.osm === osm)).height;
  assert.deepEqual([height("w22"), height("w23"), height("w24"), height("w25"), height("w26")], [5, 3, 3.5, 2.7, 3]);
  assert.equal(defined(features.buildings.find((b) => b.osm === "w25")).shelter, "public_transport");
});

test("a stop shelter mapped as amenity=shelter alone is an open roof with a stop shelter's height; other shelters not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 27, tags: { amenity: "shelter", shelter_type: "public_transport", bench: "yes" }, geometry: square(0, 0, 3) },
      { type: "way", id: 28, tags: { amenity: "shelter", shelter_type: "public_transport", building: "no" }, geometry: square(10, 0, 3) },
      { type: "way", id: 29, tags: { amenity: "shelter", shelter_type: "gazebo" }, geometry: square(20, 0, 3) },
    ],
    origin,
  );
  assert.deepEqual(
    features.buildings.map((b) => [b.osm, b.kind, b.shelter, b.height]),
    [["w27", "roof", "public_transport", 2.7]],
  );
  assert.match(overpassQuery({ south: 0, west: 0, north: 1, east: 1 }), /way\[amenity=shelter\]\[shelter_type=public_transport\];/);
});

test("wall material comes from building:material or material, and an untagged chimney is taken for brick", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 30, tags: { building: "yes", "building:material": "concrete", material: "brick" }, geometry: square(0, 0, 10) },
      { type: "way", id: 31, tags: { building: "yes", man_made: "chimney", material: "steel" }, geometry: square(20, 0, 3) },
      { type: "way", id: 32, tags: { building: "yes", man_made: "chimney" }, geometry: square(30, 0, 3) },
      { type: "way", id: 33, tags: { building: "chimney" }, geometry: square(40, 0, 3) },
      { type: "way", id: 34, tags: { building: "yes" }, geometry: square(50, 0, 10) },
    ],
    origin,
  );
  const material = (osm: string) => {
    const b = defined(features.buildings.find((b) => b.osm === osm));
    return [b.material, b.materialEstimated];
  };
  assert.deepEqual(
    ["w30", "w31", "w32", "w33", "w34"].map(material),
    [["concrete", undefined], ["steel", undefined], ["brick", true], ["brick", true], [undefined, undefined]],
  );
});

test("ways and areas carry their surface, buildings their roof material, and a carport is an open roof", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 70, tags: { highway: "footway", surface: "fine_gravel" }, geometry: [at(0, 0), at(30, 0)] },
      { type: "way", id: 71, tags: { highway: "residential" }, geometry: [at(0, 10), at(30, 10)] },
      { type: "way", id: 72, tags: { leisure: "pitch", sport: "tennis", surface: "clay" }, geometry: square(0, 20, 20) },
      { type: "way", id: 73, tags: { highway: "pedestrian", area: "yes", surface: "paving_stones" }, geometry: square(30, 20, 20) },
      { type: "way", id: 74, tags: { building: "church", "roof:material": "copper" }, geometry: square(60, 0, 20) },
      { type: "way", id: 75, tags: { building: "carport" }, geometry: square(90, 0, 6) },
      { type: "way", id: 76, tags: { highway: "steps", material: "granite" }, geometry: [at(0, 50), at(5, 50)] },
      { type: "way", id: 77, tags: { highway: "steps", surface: "concrete", material: "metal" }, geometry: [at(0, 60), at(5, 60)] },
      { type: "way", id: 78, tags: { highway: "footway", material: "wood" }, geometry: [at(0, 70), at(5, 70)] },
    ],
    origin,
  );
  const road = (osm: string) => defined(features.roads.find((r) => r.osm === osm));
  const area = (osm: string) => defined(features.areas.find((a) => a.osm === osm));
  const building = (osm: string) => defined(features.buildings.find((b) => b.osm === osm));
  assert.deepEqual([road("w70").surface, road("w71").surface], ["fine_gravel", undefined]);
  // steps tagged only with their material are of it
  assert.deepEqual([road("w76").surface, road("w77").surface, road("w78").surface], ["granite", "concrete", undefined]);
  assert.deepEqual([area("w72").kind, area("w72").surface, area("w73").kind, area("w73").surface], ["pitch", "clay", "paved", "paving_stones"]);
  assert.equal(building("w74").roofMaterial, "copper");
  // no guessed gabled roof over an open one
  assert.deepEqual([building("w75").shelter, building("w75").roofShape], ["carport", undefined]);
});

test("a car park on the ground is parking, one under it, in a garage or on a roof is not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { amenity: "parking" }, geometry: square(0, 0, 20) },
      { type: "way", id: 2, tags: { amenity: "parking", parking: "surface", surface: "paving_stones" }, geometry: square(30, 0, 20) },
      { type: "way", id: 3, tags: { amenity: "parking", parking: "street_side" }, geometry: square(60, 0, 20) },
      { type: "way", id: 4, tags: { amenity: "parking", parking: "underground" }, geometry: square(0, 30, 20) },
      { type: "way", id: 5, tags: { amenity: "parking", parking: "multi-storey" }, geometry: square(30, 30, 20) },
      { type: "way", id: 6, tags: { amenity: "parking", parking: "rooftop" }, geometry: square(60, 30, 20) },
      { type: "way", id: 7, tags: { amenity: "parking", layer: "-1" }, geometry: square(0, 60, 20) },
      { type: "way", id: 8, tags: { place: "square" }, geometry: square(30, 60, 20) },
    ],
    origin,
  );
  const area = (osm: string) => defined(features.areas.find((a) => a.osm === osm));
  assert.deepEqual(
    ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"].map((osm) => [area(osm).kind, area(osm).parking === true]),
    [["paved", true], ["paved", true], ["paved", true], ["paved", false], ["paved", false], ["paved", false], ["paved", false], ["paved", false]],
  );
  assert.equal(area("w2").surface, "paving_stones");
});

test("a road for vehicles drawn as an area is a carriageway, a way for people, an island or a platform is not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "service", area: "yes" }, geometry: square(0, 0, 20) },
      { type: "way", id: 2, tags: { "area:highway": "residential" }, geometry: square(30, 0, 20) },
      { type: "way", id: 3, tags: { highway: "pedestrian", area: "yes" }, geometry: square(60, 0, 20) },
      { type: "way", id: 4, tags: { "area:highway": "footway" }, geometry: square(0, 30, 20) },
      { type: "way", id: 5, tags: { "area:highway": "traffic_island" }, geometry: square(30, 30, 20) },
      { type: "way", id: 6, tags: { highway: "platform", area: "yes" }, geometry: square(60, 30, 20) },
    ],
    origin,
  );
  const area = (osm: string) => defined(features.areas.find((a) => a.osm === osm));
  assert.deepEqual(
    ["w1", "w2", "w3", "w4", "w5", "w6"].map((osm) => [area(osm).kind, area(osm).carriageway === true]),
    [["paved", true], ["paved", true], ["paved", false], ["paved", false], ["paved", false], ["paved", false]],
  );
});

test("a square drawn as a multipolygon is paved ground with its holes, and an area of services is not", () => {
  const ring = (role: string, geometry: ReturnType<typeof square>) => ({ type: "way" as const, ref: 1, role, geometry });
  const { features } = parseWorld(
    [
      { type: "relation", id: 1, tags: { type: "multipolygon", highway: "pedestrian", amenity: "marketplace", surface: "sett" }, members: [ring("outer", square(0, 0, 40)), ring("inner", square(10, 10, 5))] },
      { type: "relation", id: 2, tags: { type: "multipolygon", highway: "service" }, members: [ring("outer", square(60, 0, 20))] },
      { type: "relation", id: 3, tags: { type: "multipolygon", highway: "services" }, members: [ring("outer", square(90, 0, 20))] },
      { type: "relation", id: 4, tags: { type: "multipolygon", highway: "pedestrian", place: "square" }, members: [ring("outer", square(120, 0, 20))] },
    ],
    origin,
  );
  assert.deepEqual(
    features.areas.map((a) => [a.osm, a.kind, a.surface, a.carriageway === true, a.polygon.holes.length]),
    [["r1", "paved", "sett", false, 1], ["r2", "paved", undefined, true, 0], ["r4", "paved", undefined, false, 0]],
  );
  assert.equal(features.roads.length, 0);
  assert.ok(overpassQuery({ south: 61, west: 23, north: 62, east: 24 }).includes("relation[highway][type=multipolygon]"));
});

test("parts take the frame and roof material of their outline", () => {
  const outline: Building = {
    osm: "w1", kind: "church", part: false, hasParts: true, height: 20, minHeight: 0, frameMaterial: "brick", roofMaterial: "copper",
    polygon: { outer: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [] },
  };
  const part: Building = { ...outline, osm: "w2", part: true, hasParts: false, frameMaterial: undefined, roofMaterial: undefined, polygon: { outer: [[5, 5], [10, 5], [10, 10], [5, 10]], holes: [] } };
  const tagged: Building = { ...part, osm: "w3", roofMaterial: "glass", polygon: { outer: [[12, 12], [15, 12], [15, 15], [12, 15]], holes: [] } };
  assert.equal(inheritFromOutlines([outline, part, tagged]), 2);
  assert.deepEqual([part.frameMaterial, part.roofMaterial, tagged.frameMaterial, tagged.roofMaterial], ["brick", "copper", "brick", "glass"]);
});

test("parts take their outline's year or start_date unless they have either", () => {
  const outline: Building = {
    osm: "w1", kind: "yes", part: false, hasParts: true, height: 20, minHeight: 0, startDate: "C19",
    polygon: { outer: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [] },
  };
  const part: Building = { ...outline, osm: "w2", part: true, hasParts: false, startDate: undefined, polygon: { outer: [[5, 5], [10, 5], [10, 10], [5, 10]], holes: [] } };
  const dated: Building = { ...part, osm: "w3", year: 1971, polygon: { outer: [[12, 12], [15, 12], [15, 15], [12, 15]], holes: [] } };
  inheritFromOutlines([outline, part, dated]);
  assert.deepEqual([part.year, part.startDate, dated.year, dated.startDate], [undefined, "C19", 1971, undefined]);
});

test("wall colour comes from building:colour or colour", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 35, tags: { building: "yes", "building:colour": "white", colour: "red" }, geometry: square(0, 0, 10) },
      { type: "way", id: 36, tags: { building: "yes", man_made: "tower", colour: "red" }, geometry: square(20, 0, 5) },
      { type: "way", id: 37, tags: { building: "yes" }, geometry: square(30, 0, 10) },
    ],
    origin,
  );
  const colour = (osm: string) => defined(features.buildings.find((b) => b.osm === osm)).colour;
  assert.deepEqual(["w35", "w36", "w37"].map(colour), ["white", "red", undefined]);
});

test("walls tagged window=no or windows=no are windowless, and storeys in a roof are kept", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 35, tags: { "building:part": "yes", window: "no", "building:levels": "2", "roof:levels": "1", "roof:shape": "hipped" }, geometry: square(0, 0, 10) },
      { type: "way", id: 36, tags: { building: "yes", windows: "no", "roof:levels": "0" }, geometry: square(20, 0, 10) },
      { type: "way", id: 37, tags: { building: "yes", window: "yes" }, geometry: square(40, 0, 10) },
    ],
    origin,
  );
  const building = (osm: string) => defined(features.buildings.find((b) => b.osm === osm));
  assert.deepEqual(["w35", "w36", "w37"].map((osm) => [building(osm).windowless, building(osm).roofLevels]), [
    [true, 1],
    [true, undefined],
    [undefined, undefined],
  ]);
});

test("a place of worship is special and marked as one", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 38, tags: { building: "yes", amenity: "place_of_worship" }, geometry: square(0, 0, 10) },
      { type: "way", id: 39, tags: { building: "yes", historic: "castle" }, geometry: square(20, 0, 10) },
    ],
    origin,
  );
  const building = (osm: string) => defined(features.buildings.find((b) => b.osm === osm));
  assert.deepEqual(["w38", "w39"].map((osm) => [building(osm).special, building(osm).worship]), [
    [true, true],
    [true, undefined],
  ]);
});

test("a building's street address is its street, or its place, and its house number as tagged", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 50, tags: { building: "yes", "addr:street": "Metsäkulmantie", "addr:housenumber": "4" }, geometry: square(0, 0, 10) },
      { type: "way", id: 51, tags: { building: "yes", "addr:place": "Pikkula", "addr:housenumber": " 2-4 B " }, geometry: square(20, 0, 10) },
      { type: "way", id: 52, tags: { building: "yes", "addr:street": "Metsäkulmantie" }, geometry: square(40, 0, 10) },
      { type: "way", id: 53, tags: { building: "yes", "addr:housenumber": "6" }, geometry: square(60, 0, 10) },
    ],
    origin,
  );
  const address = (osm: string) => defined(features.buildings.find((b) => b.osm === osm)).address;
  assert.deepEqual(["w50", "w51", "w52", "w53"].map(address), [
    { street: "Metsäkulmantie", number: "4" },
    { street: "Pikkula", number: "2-4 B" },
    undefined,
    undefined,
  ]);
});

test("a lattice tower is a framework of bars, also as the filler under a raised part", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 38, tags: { building: "yes", man_made: "tower", "tower:construction": "lattice", height: "55" }, geometry: square(0, 0, 5) },
      { type: "way", id: 39, tags: { man_made: "tower", "tower:construction": "guyed_lattice", height: "40" }, geometry: square(20, 0, 3) },
      { type: "way", id: 43, tags: { building: "yes", man_made: "tower", "tower:construction": "freestanding", height: "30" }, geometry: square(40, 0, 5) },
      // an outline with a room on top: the outline's lattice under the room
      { type: "way", id: 44, tags: { building: "yes", "tower:construction": "lattice", height: "30" }, geometry: square(60, 0, 6) },
      { type: "way", id: 45, tags: { "building:part": "yes", min_height: "24", height: "30" }, geometry: square(60, 0, 6) },
    ],
    origin,
  );
  const lattice = (osm: string, part = false) => defined(features.buildings.find((b) => b.osm === osm && b.part === part)).lattice;
  assert.deepEqual([lattice("w38"), lattice("w39"), lattice("w43"), lattice("w45", true)], [true, true, undefined, undefined]);
  const fillers = features.buildings.filter((b) => b.osm === "w44" && b.part);
  assert.deepEqual(
    fillers.map((b) => [b.height, b.lattice]),
    [[24, true]],
  );
});

test("a chimney mapped as man_made=chimney alone is a building, as tall as tagged or 12 times its width", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 40, tags: { man_made: "chimney", height: "84", name: "Piippu" }, geometry: square(0, 0, 5) },
      { type: "way", id: 41, tags: { man_made: "chimney" }, geometry: square(20, 0, 4) },
      // with no height, a small building=yes would get a guessed gabled roof
      { type: "way", id: 42, tags: { building: "yes", man_made: "chimney" }, geometry: square(40, 0, 6) },
    ],
    origin,
  );
  const chimney = (osm: string) => {
    const b = defined(features.buildings.find((b) => b.osm === osm));
    return [b.kind, Math.round(b.height), b.heightEstimated, b.roofShape, b.special];
  };
  assert.deepEqual(
    ["w40", "w41", "w42"].map(chimney),
    [["chimney", 84, undefined, undefined, true], ["chimney", 48, true, undefined, true], ["yes", 72, true, undefined, true]],
  );
  assert.equal(features.areas.length, 0);
});

test("towers, tanks and churches without a height are guessed by type and width, not by storeys", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 50, tags: { man_made: "ventilation_shaft", height: "40" }, geometry: square(0, 0, 6) },
      { type: "way", id: 51, tags: { building: "yes", man_made: "water_tower" }, geometry: square(20, 0, 20) },
      // capped at the type's most
      { type: "way", id: 52, tags: { man_made: "storage_tank" }, geometry: square(50, 0, 25) },
      { type: "way", id: 53, tags: { building: "church" }, geometry: rectangle(0, 50, 20, 40) },
      // tagged storeys win, and a parish hall is an ordinary building
      { type: "way", id: 54, tags: { building: "church", "building:levels": "1" }, geometry: square(100, 0, 30) },
      { type: "way", id: 55, tags: { building: "yes", amenity: "place_of_worship" }, geometry: square(150, 0, 30) },
      // a ventilation shaft has no type height: a storey
      { type: "way", id: 56, tags: { man_made: "ventilation_shaft" }, geometry: square(200, 0, 3) },
      // a tower as tall as a tower, a shop with its tower as a shop, a bell tower as a bell tower
      { type: "way", id: 57, tags: { building: "yes", man_made: "tower" }, geometry: square(250, 0, 5) },
      { type: "way", id: 58, tags: { building: "retail", man_made: "tower" }, geometry: square(300, 0, 20) },
      { type: "way", id: 59, tags: { building: "bell_tower", man_made: "tower" }, geometry: square(350, 0, 5) },
      // an industrial building tagged as a tank is a tank
      { type: "way", id: 60, tags: { building: "industrial", man_made: "storage_tank" }, geometry: square(400, 0, 10) },
    ],
    origin,
  );
  const guess = (osm: string) => {
    const b = defined(features.buildings.find((b) => b.osm === osm));
    return [b.kind, Math.round(b.height), b.heightByType, b.roofShape];
  };
  assert.deepEqual(["w50", "w51", "w52", "w53", "w54", "w55", "w56", "w57", "w58", "w59", "w60"].map(guess), [
    ["ventilation_shaft", 40, undefined, undefined],
    ["yes", 26, true, undefined],
    ["storage_tank", 15, true, undefined],
    ["church", 18, true, "gabled"],
    // a storey and a guessed roof on it
    ["church", 9, undefined, "gabled"],
    ["yes", 9, undefined, undefined],
    ["ventilation_shaft", 3, undefined, undefined],
    ["yes", 20, true, undefined],
    ["retail", 9, undefined, undefined],
    ["bell_tower", 20, true, undefined],
    ["industrial", 8, true, undefined],
  ]);
});

test("a part that starts above the ground with nothing under it gets its building filled in under it", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 30, tags: { building: "commercial", height: "10", "building:colour": "white" }, geometry: square(0, 0, 40) },
      // a dome on the second floor, and a tower from the ground with a deck on it
      { type: "way", id: 31, tags: { "building:part": "yes", "building:min_level": "2", height: "14" }, geometry: square(5, 5, 10) },
      { type: "way", id: 32, tags: { "building:part": "yes", height: "60" }, geometry: square(25, 25, 4) },
      { type: "way", id: 33, tags: { "building:part": "yes", min_height: "50", height: "55" }, geometry: square(22, 22, 10) },
      // a balcony, and upper floors over an arcade that a footway runs through
      { type: "way", id: 34, tags: { "building:part": "balcony", min_height: "3", height: "4" }, geometry: square(5, 30, 3) },
      { type: "way", id: 35, tags: { "building:part": "yes", "building:min_level": "1", height: "10" }, geometry: square(30, 2, 8) },
      { type: "way", id: 36, tags: { highway: "footway" }, geometry: [at(34, -5), at(34, 15)] },
      // the rest from the ground, so the parts cover over half of the outline
      { type: "way", id: 37, tags: { "building:part": "yes", height: "10" }, geometry: rectangle(0, 20, 20, 20) },
      { type: "way", id: 38, tags: { "building:part": "yes", height: "10" }, geometry: rectangle(15, 0, 10, 20) },
    ],
    origin,
  );
  const fillers = features.buildings.filter((b) => b.osm === "w30" && b.part);
  assert.equal(fillers.length, 1);
  const [filler] = fillers;
  assert.deepEqual([filler.kind, filler.minHeight, filler.height, filler.colour], ["commercial", 0, 6, "white"]);
  assert.ok(Math.abs(filler.polygon.outer[0][0] - 5) < 0.01);
});

test("a building without parts that starts above the ground with nothing under it comes down with its storeys", () => {
  const { features } = parseWorld(
    [
      // its ground floor left out
      { type: "way", id: 60, tags: { building: "yes", "building:levels": "3", "building:min_level": "1", height: "12" }, geometry: square(0, 0, 20) },
      // a skyway, upper floors over a footway, and a volume on a lower building
      { type: "way", id: 61, tags: { building: "bridge", "building:min_level": "1", "building:levels": "2" }, geometry: rectangle(40, 0, 20, 4) },
      { type: "way", id: 62, tags: { building: "yes", "building:min_level": "1", "building:levels": "3" }, geometry: square(80, 0, 10) },
      { type: "way", id: 63, tags: { highway: "footway" }, geometry: [at(85, -5), at(85, 15)] },
      { type: "way", id: 64, tags: { building: "yes", "building:levels": "2" }, geometry: square(120, 0, 20) },
      { type: "way", id: 65, tags: { building: "yes", "building:min_level": "2", "building:levels": "5" }, geometry: square(122, 2, 16) },
    ],
    origin,
  );
  const shape = (osm: string) => {
    const b = defined(features.buildings.find((b) => b.osm === osm));
    return [b.minHeight, b.height, b.levels];
  };
  assert.deepEqual(["w60", "w61", "w62", "w65"].map(shape), [
    [0, 12, 3],
    [3, 6, 1],
    [3, 9, 2],
    [6, 15, 3],
  ]);
});

test("ways ending at a raised building's walls do not hold it up, nor does a building passage through it; one across a narrow part does", () => {
  const { features } = parseWorld(
    [
      // a service road ending at a corner, a footway at the west wall
      { type: "way", id: 70, tags: { building: "yes", "building:levels": "3", "building:min_level": "1" }, geometry: square(0, 0, 20) },
      { type: "way", id: 71, tags: { highway: "service" }, geometry: [at(-10, 0), at(0, 0)] },
      { type: "way", id: 72, tags: { highway: "footway" }, geometry: [at(-10, 10), at(0, 10)] },
      // a passage across a corner
      { type: "way", id: 73, tags: { building: "yes", "building:levels": "3", "building:min_level": "1" }, geometry: square(40, 0, 30) },
      { type: "way", id: 74, tags: { highway: "service", tunnel: "building_passage", maxheight: "3.3" }, geometry: [at(60, -5), at(75, 10)] },
      // a part over the whole of its outline, a service road ending at its corner
      { type: "way", id: 75, tags: { building: "commercial", "building:levels": "3" }, geometry: square(100, 0, 20) },
      { type: "way", id: 76, tags: { "building:part": "yes", "building:levels": "3", "building:min_level": "1" }, geometry: square(100, 0, 20) },
      { type: "way", id: 77, tags: { highway: "service" }, geometry: [at(90, 0), at(100, 0)] },
      // a gateway's mouth along the south wall, a footway across it
      { type: "way", id: 78, tags: { building: "commercial", "building:levels": "3" }, geometry: square(150, 0, 20) },
      { type: "way", id: 79, tags: { "building:part": "yes", "building:levels": "3" }, geometry: rectangle(150, 1.1, 20, 18.9) },
      { type: "way", id: 80, tags: { "building:part": "yes", "building:levels": "3", "building:min_level": "1" }, geometry: rectangle(150, 0, 20, 1.1) },
      { type: "way", id: 81, tags: { highway: "footway" }, geometry: [at(160, -10), at(160, 1.1)] },
    ],
    origin,
  );
  const building = (osm: string, part = false) => defined(features.buildings.find((b) => b.osm === osm && b.part === part));
  assert.deepEqual(
    ["w70", "w73"].map((osm) => [building(osm).minHeight, building(osm).height, building(osm).levels]),
    [
      [0, 9, 3],
      [0, 9, 3],
    ],
  );
  assert.ok(defined(building("w73").passages).length > 0);
  const fillers = features.buildings.filter((b) => b.osm === "w75" && b.part);
  assert.deepEqual(
    fillers.map((b) => [b.minHeight, b.height]),
    [[0, 3]],
  );
  assert.deepEqual(
    features.buildings.filter((b) => b.osm === "w78" && b.part),
    [],
  );
});

test("a tunnel found to run through buildings does not hold up a part over it, and its room goes through the filler", () => {
  const { features } = parseWorld(
    [
      // upper floors of a building with no parts under them, a garage beside it, a ramp through both
      { type: "way", id: 90, tags: { building: "commercial", "building:levels": "3" }, geometry: square(0, 0, 10) },
      { type: "way", id: 91, tags: { "building:part": "yes", "building:levels": "3", "building:min_level": "1" }, geometry: square(0, 0, 10) },
      { type: "way", id: 92, tags: { building: "yes", amenity: "parking", "building:levels": "2" }, geometry: rectangle(10, 0, 30, 10) },
      { type: "way", id: 93, tags: { highway: "service", tunnel: "yes", layer: "-1" }, geometry: [at(-2, 5), at(42, 5)] },
    ],
    origin,
  );
  assert.equal(defined(features.roads.find((r) => r.osm === "w93")).passage, true);
  const fillers = features.buildings.filter((b) => b.osm === "w90" && b.part);
  assert.deepEqual(
    fillers.map((b) => [b.minHeight, b.height, (b.passages ?? []).length > 0]),
    [[0, 3, true]],
  );
});

test("an outline whose parts cover under half of it is drawn as well", () => {
  const { features } = parseWorld(
    [
      // a 40 x 40 m block with parts only for two low wings (2 x 200 m² of 1600)
      { type: "way", id: 40, tags: { building: "apartments", "building:levels": "8" }, geometry: square(0, 0, 40) },
      { type: "way", id: 41, tags: { "building:part": "yes", "building:levels": "2" }, geometry: rectangle(0, 0, 20, 10) },
      { type: "way", id: 42, tags: { "building:part": "yes", "building:levels": "2" }, geometry: rectangle(20, 30, 20, 10) },
      // overlapping parts count once: two over the same half are not enough
      { type: "way", id: 43, tags: { building: "yes" }, geometry: square(100, 0, 20) },
      { type: "way", id: 44, tags: { "building:part": "yes" }, geometry: rectangle(100, 0, 9, 20) },
      { type: "way", id: 45, tags: { "building:part": "roof", min_height: "3" }, geometry: rectangle(100, 0, 8, 20) },
    ],
    origin,
  );
  const get = (osm: string) => defined(features.buildings.find((b) => b.osm === osm && !b.part));
  assert.equal(get("w40").hasParts, false);
  assert.equal(get("w43").hasParts, false);
});

test("parts are in the outline holding them, not in a structure mapped inside them", () => {
  const { features } = parseWorld(
    [
      // a chimney on its pedestal: the pedestal's parts centred on the chimney, the building's outline around all
      { type: "way", id: 50, tags: { building: "yes", "building:material": "concrete" }, geometry: square(0, 0, 10) },
      { type: "way", id: 51, tags: { "building:part": "yes", height: "4" }, geometry: square(0, 0, 10) },
      { type: "way", id: 52, tags: { "building:part": "yes", height: "12" }, geometry: square(2, 2, 6) },
      { type: "way", id: 53, tags: { man_made: "chimney", height: "84" }, geometry: square(3, 3, 4) },
      // a tower on a lower building, its top a little over the tower's outline
      { type: "way", id: 54, tags: { building: "commercial", "building:material": "glass" }, geometry: square(40, 0, 40) },
      { type: "way", id: 55, tags: { building: "yes", "building:material": "concrete", height: "52" }, geometry: square(55, 15, 10) },
      { type: "way", id: 56, tags: { "building:part": "yes", min_height: "50", height: "52" }, geometry: rectangle(54.4, 15, 10.6, 10) },
    ],
    origin,
  );
  const get = (osm: string) => defined(features.buildings.find((b) => b.osm === osm && !b.part));
  const part = (osm: string) => defined(features.buildings.find((b) => b.osm === osm && b.part));
  assert.deepEqual(["w50", "w53", "w54", "w55"].map((osm) => get(osm).hasParts), [true, false, false, true]);
  inheritFromOutlines(features.buildings);
  assert.deepEqual(["w51", "w52", "w56"].map((osm) => part(osm).material), ["concrete", "concrete", "concrete"]);
});

test("a road under construction is drawn as the road it will be", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 40, tags: { highway: "construction", construction: "secondary", tunnel: "yes", layer: "-1" }, geometry: [at(0, 0), at(50, 0)] },
      { type: "way", id: 41, tags: { highway: "construction" }, geometry: [at(0, 10), at(50, 10)] },
    ],
    origin,
  );
  assert.deepEqual(
    features.roads.map((r) => [r.osm, r.kind, r.width, r.tunnel, r.layer]),
    [["w40", "secondary", 8, true, -1]],
  );
});

test("a building under construction is drawn as the building it will be", () => {
  const square = (e: number) => [at(e, 0), at(e + 20, 0), at(e + 20, 20), at(e, 20), at(e, 0)];
  const { features } = parseWorld(
    [
      { type: "way", id: 42, tags: { building: "construction", construction: "roof", layer: "1" }, geometry: square(0) },
      { type: "way", id: 43, tags: { building: "construction" }, geometry: square(40) },
    ],
    origin,
  );
  assert.deepEqual(
    features.buildings.map((b) => [b.osm, b.kind, b.shelter]),
    [
      ["w42", "roof", "roof"],
      ["w43", "construction", undefined],
    ],
  );
});

test("a bridge's outline (man_made=bridge) is kept apart for its deck, not drawn as an area", () => {
  const { features, bridgeOutlines } = parseWorld(
    [
      { type: "way", id: 1, tags: { man_made: "bridge", name: "Silta", layer: "1", "bridge:structure": "truss", colour: "#8a3a3a" }, geometry: square(0, 0, 10) },
      {
        type: "relation",
        id: 2,
        tags: { type: "multipolygon", man_made: "bridge" },
        members: [{ type: "way", role: "outer", geometry: square(20, 0, 10) }],
      },
    ],
    origin,
  );
  assert.deepEqual(bridgeOutlines.map((b) => [b.osm, b.name, b.polygon.outer.length]), [["w1", "Silta", 4], ["r2", undefined, 4]]);
  assert.deepEqual(bridgeOutlines.map((b) => [b.structure, b.colour]), [["truss", "#8a3a3a"], [undefined, undefined]]);
  assert.deepEqual([features.areas, features.buildings, features.bridgeDecks], [[], [], []]);
  assert.match(overpassQuery({ south: 0, west: 0, north: 1, east: 1 }), /way\[man_made=bridge\];[\s\S]*relation\[man_made=bridge\]\[type=multipolygon\];/);
});

test("openRailHalls opens the walls of a hall where a railway runs in, and makes a low one tall enough for trains", () => {
  const outer: Point[] = [[0, 0], [20, 0], [20, 40], [0, 40]];
  const depot: Building = { osm: "w1", kind: "industrial", part: false, hasParts: false, height: 3, minHeight: 0, polygon: { outer, holes: [] } };
  const shed: Building = { ...depot, osm: "w2", polygon: { outer: outer.map(([e, n]): Point => [e + 100, n]), holes: [] } };
  const track: Rail = { osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[10, -20], [10, 30]] };
  assert.equal(openRailHalls([depot, shed], [track]), 1);
  assert.equal(depot.passages?.length, 1);
  assert.equal(depot.height, 6);
  assert.equal(shed.height, 3);
});

test("a bridge way keeps its bridge:structure and colour, a way on the ground neither", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "footway", bridge: "yes", layer: "1", "bridge:structure": "truss", colour: "maroon" }, geometry: [at(0, 0), at(30, 0)] },
      { type: "way", id: 2, tags: { highway: "footway", "bridge:structure": "truss", colour: "maroon" }, geometry: [at(0, 10), at(30, 10)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.bridgeStructure, r.bridgeColour]), [["w1", "truss", "maroon"], ["w2", undefined, undefined]]);
});

test("a boardwalk (bridge=boardwalk) is a bridge that says so, another bridge or one in a tunnel not", () => {
  const { features } = parseWorld(
    [
      { type: "way", id: 1, tags: { highway: "path", bridge: "boardwalk", surface: "wood" }, geometry: [at(0, 0), at(30, 0)] },
      { type: "way", id: 2, tags: { highway: "path", bridge: "yes", layer: "1" }, geometry: [at(0, 10), at(30, 10)] },
      // under another bridge
      { type: "way", id: 3, tags: { highway: "path", bridge: "boardwalk", tunnel: "yes", layer: "-1" }, geometry: [at(0, 20), at(30, 20)] },
    ],
    origin,
  );
  assert.deepEqual(features.roads.map((r) => [r.osm, r.bridge, r.boardwalk]), [["w1", true, true], ["w2", true, undefined], ["w3", true, undefined]]);
});

test("an answer of Overpass with an error or with no elements is a refusal, not an answer with none", () => {
  assert.match(overpassRefusal({ error: "Your queries are banned" }) ?? "", /refused the query: Your queries are banned/);
  assert.equal(overpassRefusal({ remark: "runtime error" }), "Overpass answered with no elements");
  assert.equal(overpassRefusal({ elements: [] }), undefined);
});

test("a refusal is not cached, and one in the cache is asked again", async () => {
  const kept = new Map<string, string>();
  const cache = { get: async (key: string) => kept.get(key), put: async (key: string, text: string) => void kept.set(key, text) };
  const real = globalThis.fetch;
  let answer = JSON.stringify({ error: "banned" });
  globalThis.fetch = async () => new Response(answer, { status: 200 });
  try {
    await assert.rejects(fetchOverpass("node(1);out;", { url: "https://overpass.example/api", cache, refresh: false }), /refused/);
    assert.equal(kept.size, 0);
    const key = "overpass-x.json";
    answer = JSON.stringify({ elements: [{ type: "node", id: 1, lat: 61, lon: 23 }] });
    const { response, cached } = await fetchOverpass("node(1);out;", { url: "https://overpass.example/api", cache, refresh: false });
    assert.equal(response.elements.length, 1);
    assert.equal(cached, false);
    // a refusal kept by an older version is asked again
    const [stored] = [...kept.keys()];
    kept.set(stored ?? key, JSON.stringify({ error: "banned" }));
    assert.equal((await fetchOverpass("node(1);out;", { url: "https://overpass.example/api", cache, refresh: false })).cached, false);
  } finally {
    globalThis.fetch = real;
  }
});
