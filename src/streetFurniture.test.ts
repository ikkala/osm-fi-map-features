import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Building, MapFeatures, OverpassResponse, Road } from "./osm.ts";
import { LocalProjection } from "./projection.ts";
import { parseStreetFurniture, placeStreetFurniture, streetFurnitureQuery } from "./streetFurniture.ts";
import { cutIntoTiles } from "./tiles.ts";
import { defined } from "./testing.ts";

const ORIGIN = { latitude: 61.5, longitude: 23.76 };
const projection = new LocalProjection(ORIGIN);

function latLon(point: Point): { lat: number; lon: number } {
  const geo = projection.toGeo(point);
  return { lat: geo.latitude, lon: geo.longitude };
}

const round = (p: Point) => p.map((v) => Math.round(v * 10) / 10);

const node = (id: number, point: Point, tags: Record<string, string>): OverpassResponse["elements"][number] => ({ type: "node", id, ...latLon(point), tags });

const elements: OverpassResponse["elements"] = [
  node(1, [10, 20], { amenity: "bench", backrest: "no", material: "Wood", colour: "#336699", direction: "90" }),
  node(2, [12, 20], { amenity: "waste_basket" }),
  node(3, [14, 20], { amenity: "recycling", recycling_type: "container", operator: "Rinki" }),
  node(4, [16, 20], { amenity: "recycling", recycling_type: "centre" }),
  node(5, [18, 20], { amenity: "post_box", operator: "Posti" }),
  node(6, [20, 20], { man_made: "street_cabinet", street_cabinet: "Power", height: "1.4" }),
  node(7, [0, 30], { barrier: "bollard", bollard: "removable" }),
  node(8, [0, 60], { barrier: "lift_gate" }),
  node(9, [30, 20], { tourism: "information", information: "board", name: "Kartta", direction: "S" }),
  node(10, [32, 20], { tourism: "information", information: "office" }),
  node(11, [34, 20], { leisure: "picnic_table" }),
  node(12, [36, 20], { leisure: "fitness_station", fitness_station: "horizontal_bar" }),
  node(13, [150, 20], { highway: "bus_stop", name: "Keskustori", ref: "0001", shelter: "yes", bench: "yes", bin: "no", direction: "forward" }),
  node(14, [150, 60], { highway: "bus_stop", shelter: "yes" }),
  node(15, [40, 20], { amenity: "parking" }),
  { type: "way", id: 16, tags: { barrier: "guard_rail", material: "steel" }, geometry: [latLon([0, 80]), latLon([50, 80])] },
  { type: "way", id: 17, tags: { barrier: "guard_rail", height: "0.9" }, geometry: [latLon([0, 90]), latLon([0, 90])] },
];

test("the street furniture's query asks for its nodes and the guard rails in one union", () => {
  const query = streetFurnitureQuery({ south: 61, west: 23, north: 62, east: 24 });
  assert.match(query, /node\["amenity"~"\^\(bench\|waste_basket\|post_box\)\$"\];/);
  assert.match(query, /node\[amenity=recycling\]\[recycling_type=container\];/);
  assert.match(query, /node\["barrier"~"\^\(bollard\|block\|lift_gate\|swing_gate\)\$"\];/);
  assert.match(query, /way\[barrier=guard_rail\];/);
  assert.match(query, /out geom;$/);
});

test("street furniture with its kind, own kind, facing and the tags that tell its look, no recycling centres or information offices; guard rails as barriers", () => {
  const { furniture, guardRails } = parseStreetFurniture(elements, ORIGIN);
  assert.deepEqual(
    furniture.map((f) => [f.osm, f.kind, round(f.point), f.type, f.facing]),
    [
      ["n1", "bench", [10, 20], undefined, 0],
      ["n2", "waste_basket", [12, 20], undefined, undefined],
      ["n3", "recycling", [14, 20], undefined, undefined],
      ["n5", "post_box", [18, 20], undefined, undefined],
      ["n6", "street_cabinet", [20, 20], "power", undefined],
      ["n7", "bollard", [0, 30], "removable", undefined],
      ["n8", "lift_gate", [0, 60], undefined, undefined],
      ["n9", "information", [30, 20], "board", 270],
      ["n11", "picnic_table", [34, 20], undefined, undefined],
      ["n12", "fitness_station", [36, 20], "horizontal_bar", undefined],
      ["n13", "bus_stop", [150, 20], undefined, undefined],
      ["n14", "bus_stop", [150, 60], undefined, undefined],
    ],
  );
  const byOsm = (osm: string) => defined(furniture.find((f) => f.osm === osm));
  const bench = byOsm("n1");
  assert.deepEqual([bench.backrest, bench.material, bench.colour], [false, "wood", "#336699"]);
  const [recycling, cabinet] = [byOsm("n3"), byOsm("n6")];
  assert.deepEqual([recycling.operator, cabinet.height], ["Rinki", 1.4]);
  const stop = byOsm("n13");
  assert.deepEqual([stop.name, stop.ref, stop.shelter, stop.bench, stop.bin], ["Keskustori", "0001", true, true, false]);
  assert.deepEqual(
    guardRails.map((r) => [r.osm, r.kind, r.height, r.heightEstimated, r.material, r.line.map(round)]),
    [["w16", "guard_rail", 0.75, true, "steel", [[0, 80], [50, 80]]]],
  );
});

test("barriers among the furniture lie across their ways, and bus stops tell their shelters mapped near them", () => {
  const { furniture } = parseStreetFurniture(elements, ORIGIN);
  const roads: Road[] = [
    { osm: "w20", kind: "service", width: 4, layer: 0, bridge: false, tunnel: false, line: [[0, 0], [0, 100]] },
    { osm: "w21", kind: "residential", width: 6, layer: 0, bridge: true, tunnel: false, line: [[-50, 30], [50, 30]], deck: [100, 102] },
  ];
  const shelter = (osm: string, e: number, n: number): Building => ({
    osm,
    kind: "yes",
    part: false,
    hasParts: false,
    polygon: { outer: [[e, n], [e + 3, n], [e + 3, n + 2], [e, n + 2]], holes: [] },
    height: 2.5,
    minHeight: 0,
    shelter: "public_transport",
  });
  const counts = placeStreetFurniture(furniture, roads, [shelter("w30", 152, 22), shelter("w31", 200, 60)]);
  assert.deepEqual(counts, { onWays: 2, sheltered: 1 });
  const bollard = defined(furniture.find((f) => f.osm === "n7"));
  // where ways meet, the narrowest
  assert.deepEqual([bollard.along, bollard.wayWidth, bollard.base], [90, 4, undefined]);
  const gate = defined(furniture.find((f) => f.osm === "n8"));
  assert.deepEqual([gate.along, gate.wayWidth], [90, 4]);
  const bench = defined(furniture.find((f) => f.osm === "n1"));
  assert.equal(bench.along, undefined);
  assert.deepEqual(furniture.filter((f) => f.kind === "bus_stop").map((f) => [f.osm, f.shelterMapped]), [["n13", true], ["n14", undefined]]);
});

test("street furniture goes to the tile its point is in, only when the import had it", () => {
  const empty: MapFeatures = { roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  const keys = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  const furnitureIn = (all: MapFeatures) => cutIntoTiles(all, keys, 100).map((tile) => tile.streetFurniture?.map((f) => f.osm));
  const [west, east] = furnitureIn({ ...empty, streetFurniture: parseStreetFurniture(elements, ORIGIN).furniture });
  assert.deepEqual(east, ["n13", "n14"]);
  assert.equal(west?.length, 10);
  assert.deepEqual(furnitureIn(empty), [undefined, undefined]);
});
