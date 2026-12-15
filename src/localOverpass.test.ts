import assert from "node:assert/strict";
import { test } from "node:test";
import { answerLocally, parseLocalQuery } from "./localOverpass.ts";
import { unionQuery } from "./osm.ts";
import type { OsmData } from "./pbf.ts";
import { waterwayQuery } from "./waterways.ts";
import { entranceQuery } from "./entrances.ts";
import { landmarkQuery, parseLandmarks } from "./landmarks.ts";

type Tags = Record<string, string>;

/** Data of nodes [id, lat, lon, tags?] in degrees, ways [id, node ids, tags] and relations, ids ascending */
function osmData(
  nodes: [number, number, number, Tags?][],
  ways: [number, number[], Tags?][] = [],
  relations: [number, { type: "node" | "way" | "relation"; ref: number; role: string }[], Tags?][] = [],
): OsmData {
  const ids = nodes.map(([id]) => id);
  const nodeIndex = ways.flatMap(([, refs]) => refs.map((ref) => ids.indexOf(ref)));
  const start = [0];
  ways.forEach(([, refs]) => start.push(start[start.length - 1] + refs.length));
  return {
    timestamp: "2026-12-09T02:12:08Z",
    nodes: {
      ids: Float64Array.from(ids),
      lat: Int32Array.from(nodes.map(([, lat]) => Math.round(lat * 1e7))),
      lon: Int32Array.from(nodes.map(([, , lon]) => Math.round(lon * 1e7))),
      tags: new Map(nodes.flatMap(([, , , tags], i) => (tags ? [[i, tags] as const] : []))),
    },
    ways: { ids: Float64Array.from(ways.map(([id]) => id)), start: Uint32Array.from(start), nodeIndex: Int32Array.from(nodeIndex), tags: ways.map(([, , tags]) => tags) },
    relations: { ids: Float64Array.from(relations.map(([id]) => id)), members: relations.map(([, members]) => members), tags: relations.map(([, , tags]) => tags) },
  };
}

const BOX = { south: 61.5, west: 23.7, north: 61.51, east: 23.72 };
const ids = (data: OsmData, query: string) => answerLocally(data, query).elements.map((e) => `${e.type[0]}${e.id}`);

test("reads the package's queries", () => {
  const union = parseLocalQuery(unionQuery(BOX, 60, ['nwr["seamark:type"~"^(light|beacon_)"]', "way[highway][area=yes]", 'relation["building:part"][type=multipolygon]']));
  assert.deepEqual(union.box, [615000000, 237000000, 615100000, 237200000]);
  assert.equal(union.out, "geom");
  assert.deepEqual(
    union.selectors.map((s) => [s.types, s.filters.map((f) => [f.key, String(f.value)])]),
    [
      [["node", "way", "relation"], [["seamark:type", "/^(light|beacon_)/"]]],
      [["way"], [["highway", "undefined"], ["area", "yes"]]],
      [["relation"], [["building:part", "undefined"], ["type", "multipolygon"]]],
    ],
  );
  assert.equal(parseLocalQuery(waterwayQuery(BOX)).selectors.length, 1);
  assert.equal(parseLocalQuery(entranceQuery(BOX)).out, "body");
  assert.equal(parseLocalQuery(unionQuery(BOX, 60, ["node[shop]"], "tags center")).out, "center");
});

test("answers the landmark query's boat storages: closed ways, multipolygons and lines", () => {
  const square = (first: number, south: number, west: number, side: number): [number, number, number][] => [
    [first, south, west],
    [first + 1, south, west + side],
    [first + 2, south + side, west + side],
    [first + 3, south + side, west],
  ];
  const data = osmData(
    [...square(1, 61.501, 23.701, 0.001), ...square(5, 61.505, 23.705, 0.002), ...square(9, 61.5055, 23.7055, 0.0005), ...square(13, 61.507, 23.71, 0.001)],
    [
      [30, [1, 2, 3, 4, 1], { amenity: "boat_storage", access: "permit" }],
      [31, [5, 6, 7, 8, 5]],
      [32, [9, 10, 11, 12, 9]],
      [33, [13, 14, 15, 16, 13], { amenity: "boat_storage", building: "warehouse" }],
      [34, [1, 2, 3], { amenity: "boat_storage" }],
    ],
    [[40, [{ type: "way", ref: 31, role: "outer" }, { type: "way", ref: 32, role: "inner" }], { amenity: "boat_storage", type: "multipolygon" }]],
  );
  const answer = answerLocally(data, landmarkQuery(BOX));
  assert.deepEqual(answer.elements.map((e) => `${e.type[0]}${e.id}`), ["w30", "w33", "w34", "r40"]);
  const found = parseLandmarks(answer.elements, { latitude: 61.5, longitude: 23.7 });
  assert.deepEqual(
    found.boatStorages.map((b) => [b.osm, b.outline?.length, b.line?.length, b.holes?.length, b.access]),
    [
      ["w30", 4, undefined, undefined, "permit"],
      ["w34", undefined, 3, undefined, undefined],
      ["r40", 4, undefined, 1, undefined],
    ],
  );
});

test("refuses what it cannot answer", () => {
  assert.throws(() => parseLocalQuery("[out:json];\nnode[shop];\nout;"), /no \[bbox\]/);
  assert.throws(() => parseLocalQuery(unionQuery(BOX, 60, ["node(around:50,61.5,23.7)[shop]"])), /cannot answer/);
  assert.throws(() => parseLocalQuery(unionQuery(BOX, 60, ["area[name=Tampere]"])), /cannot answer/);
  assert.throws(() => parseLocalQuery(unionQuery(BOX, 60, ["node"])), /without tags/);
  assert.throws(() => parseLocalQuery(unionQuery(BOX, 60, ["node[shop]"], "skel")), /out skel/);
});

test("takes nodes in the box, ways with a stretch in it and relations with a member in it, by type and id", () => {
  const data = osmData(
    [
      [1, 61.505, 23.71, { shop: "bakery" }],
      [2, 61.52, 23.71, { shop: "kiosk" }],
      // a way's ends on both sides of the box, none in it
      [3, 61.505, 23.69],
      [4, 61.505, 23.73],
      [5, 61.52, 23.69],
      [6, 61.52, 23.73],
      [7, 61.505, 23.715, { amenity: "cafe" }],
    ],
    [
      [10, [3, 4], { highway: "service" }],
      [11, [5, 6], { highway: "service" }],
      [12, [5, 6, 5], { building: "yes" }],
    ],
    [
      [20, [{ type: "way", ref: 12, role: "outer" }], { building: "yes", type: "multipolygon" }],
      [21, [{ type: "node", ref: 1, role: "" }], { building: "yes", type: "multipolygon" }],
    ],
  );
  assert.deepEqual(ids(data, unionQuery(BOX, 60, ["nwr[shop]", "nwr[amenity]", "way[highway]", "relation[building]"])), ["n1", "n7", "w10", "r21"]);
  assert.deepEqual(ids(data, unionQuery(BOX, 60, ['node[shop~"^(bak|kio)"]'])), ["n1"]);
  assert.deepEqual(ids(data, unionQuery(BOX, 60, ["node[shop=kiosk]"])), []);
});

test("gives the whole geometry, out of the box too, or the centre", () => {
  const data = osmData(
    [
      [1, 61.505, 23.71],
      [2, 61.6, 23.71],
      [3, 61.6, 23.8],
      // a way's corners that Overpass puts its centre between: the latitude rounded down, the longitude up
      [4, 61.5098261, 23.7884496],
      [5, 61.510323, 23.7893903],
    ],
    [
      [10, [1, 2, 3, 1], { natural: "water" }],
      [11, [4, 5], { shop: "mall" }],
    ],
    [[20, [{ type: "way", ref: 10, role: "outer" }, { type: "node", ref: 3, role: "label" }, { type: "relation", ref: 99, role: "" }], { natural: "water", type: "multipolygon" }]],
  );
  const lake = answerLocally(data, unionQuery(BOX, 60, ["relation[natural=water]"])).elements[0];
  assert.deepEqual(lake.type === "relation" && lake.members, [
    { type: "way", ref: 10, role: "outer", geometry: [{ lat: 61.505, lon: 23.71 }, { lat: 61.6, lon: 23.71 }, { lat: 61.6, lon: 23.8 }, { lat: 61.505, lon: 23.71 }] },
    { type: "node", ref: 3, role: "label", geometry: undefined, lat: 61.6, lon: 23.8 },
    { type: "relation", ref: 99, role: "", geometry: undefined },
  ]);
  const centres = answerLocally(data, unionQuery({ south: 61.5, west: 23.7, north: 61.52, east: 23.8 }, 60, ["way[natural]", "way[shop]"], "tags center"));
  assert.deepEqual(
    centres.elements.map((e) => e.type === "way" && e.center),
    [
      { lat: 61.5525, lon: 23.755 },
      { lat: 61.5100745, lon: 23.78892 },
    ],
  );
  assert.equal(centres.osm3s?.timestamp_osm_base, "2026-12-09T02:12:08Z");
});
