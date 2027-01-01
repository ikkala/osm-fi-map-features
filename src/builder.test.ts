import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_OVERPASS_URL, MapBuilder } from "./builder.ts";
import { memoryCache } from "./cache.ts";
import type { OsmEdit } from "./edits.ts";
import { LocalProjection } from "./projection.ts";
import { firstOf, lastOf } from "./sequences.ts";
import { tileName } from "./tiles.ts";

const origin = { latitude: 61.5, longitude: 23.75 };

test("a map of several boxes has the tiles touching any of them, each once", () => {
  const projection = new LocalProjection(origin);
  const box = (east: number, north: number) => {
    const sw = projection.toGeo([east, north]);
    const ne = projection.toGeo([east + 150, north + 150]);
    return { south: sw.latitude, west: sw.longitude, north: ne.latitude, east: ne.longitude };
  };
  const builder = new MapBuilder({ origin, area: [box(10, 10), box(-120, -120), box(1010, 10)], tileSizeM: 250, cache: memoryCache() });
  assert.deepEqual(builder.tiles.map(tileName), ["-1_-1", "0_-1", "-1_0", "0_0", "4_0"]);
  assert.deepEqual(new MapBuilder({ origin, area: box(10, 10), tileSizeM: 250, cache: memoryCache() }).tiles.map(tileName), ["0_0"]);
});

test("a map needs an area and whole tiles for its fetch pieces", () => {
  const area = { south: 61.5, west: 23.75, north: 61.501, east: 23.751 };
  assert.throws(() => new MapBuilder({ origin, area: [], tileSizeM: 250, cache: memoryCache() }), /no area/);
  assert.throws(() => new MapBuilder({ origin, area, tileSizeM: 250, fetchPieceTiles: 0.5, cache: memoryCache() }), /invalid fetch piece/);
});

test("a map fetched in pieces asks two at a time, telling each piece fetched and none cached", async (t) => {
  let asking = 0;
  let mostAtOnce = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    if (String(input) !== DEFAULT_OVERPASS_URL) {
      return new Response("", { status: 500 });
    }
    mostAtOnce = Math.max(mostAtOnce, ++asking);
    await new Promise((resolve) => setTimeout(resolve, 5));
    asking--;
    return new Response('{"elements":[]}');
  });
  const projection = new LocalProjection(origin);
  const sw = projection.toGeo([10, 10]);
  const ne = projection.toGeo([650, 150]);
  const area = { south: sw.latitude, west: sw.longitude, north: ne.latitude, east: ne.longitude };
  const cache = memoryCache();
  const piecesTold = async () => {
    const lines: string[] = [];
    const logger = { log: (line: string) => lines.push(line), warn: () => {} };
    await new MapBuilder({ origin, area, tileSizeM: 250, fetchPieceTiles: 1, cache, logger, roofTops: [], treeRegisters: [] }).info();
    return lines.filter((line) => line.includes("piece "));
  };
  const told = await piecesTold();
  const pieceOf = (line: string) => line.replace(/^\[ *\d+ %\] /, "");
  assert.deepEqual(
    told.map(pieceOf).filter((line) => line.startsWith("OSM elements")).sort(),
    ["OSM elements: piece 1 of 3 fetched", "OSM elements: piece 2 of 3 fetched", "OSM elements: piece 3 of 3 fetched"],
  );
  assert.ok(told.map(pieceOf).includes("OSM entrances: piece 3 of 3 fetched"));
  // one of 24: seven Overpass queries and the building register, which fails, of 3 pieces each
  assert.match(firstOf(told), /^\[  4 %\] /);
  assert.match(lastOf(told), /^\[100 %\] /);
  assert.equal(mostAtOnce, 2);
  assert.deepEqual(await piecesTold(), []);
});

test("an entrance new in the local edits, or newly tagged on a node of them, is on its building", async (t) => {
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const g = projection.toGeo([east, north]);
    return { lat: g.latitude, lon: g.longitude };
  };
  const corners = [at(100, 100), at(120, 100), at(120, 110), at(100, 110), at(100, 100)];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== DEFAULT_OVERPASS_URL) {
      return new Response("", { status: 500 });
    }
    const query = String(init?.body ?? "");
    const elements = query.includes("entrance") ? [] : [{ type: "way", id: 1, tags: { building: "yes" }, geometry: corners }];
    return new Response(JSON.stringify({ elements }));
  });
  const sw = projection.toGeo([10, 10]);
  const ne = projection.toGeo([200, 200]);
  const area = { south: sw.latitude, west: sw.longitude, north: ne.latitude, east: ne.longitude };
  const edits = [
    { action: "create" as const, element: { type: "node" as const, id: -1, ...at(110, 100), tags: { entrance: "staircase" } } },
    { action: "modify" as const, element: { type: "node" as const, id: 5, ...at(110, 110), tags: { entrance: "main" } } },
  ];
  const lines: string[] = [];
  const logger = { log: (line: string) => lines.push(line), warn: () => {} };
  await new MapBuilder({ origin, area, tileSizeM: 250, cache: memoryCache(), logger, edits, roofTops: [], treeRegisters: [] }).info();
  assert.ok(lines.some((line) => line.startsWith("2 OSM entrances") && line.includes("2 on a building")), lines.join("\n"));
});

test("a map whose build failed is built when asked again", async (t) => {
  let down = true;
  t.mock.method(globalThis, "fetch", async (input: string | URL) =>
    down || String(input) !== DEFAULT_OVERPASS_URL ? new Response("", { status: 500 }) : new Response('{"elements":[]}'),
  );
  const area = { south: 61.5001, west: 23.7501, north: 61.501, east: 23.751 };
  const logger = { log: () => {}, warn: () => {} };
  const builder = new MapBuilder({ origin, area, tileSizeM: 250, cache: memoryCache(), logger, roofTops: [], treeRegisters: [] });
  await assert.rejects(builder.info(), /500/);
  down = false;
  assert.equal((await builder.info()).tiles.length, 1);
});

test("playground equipment, bicycle parkings and businesses new in the local edits are in the map", async (t) => {
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const g = projection.toGeo([east, north]);
    return { lat: g.latitude, lon: g.longitude };
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL) =>
    String(input) === DEFAULT_OVERPASS_URL ? new Response('{"elements":[]}') : new Response("", { status: 500 }),
  );
  const sw = projection.toGeo([10, 10]);
  const ne = projection.toGeo([200, 200]);
  const area = { south: sw.latitude, west: sw.longitude, north: ne.latitude, east: ne.longitude };
  const stands = [at(100, 100), at(110, 100), at(110, 103), at(100, 103), at(100, 100)];
  const edits: OsmEdit[] = [
    { action: "create", element: { type: "node", id: -1, ...at(50, 50), tags: { playground: "swing" } } },
    { action: "create", element: { type: "way", id: -2, tags: { amenity: "bicycle_parking" }, geometry: stands } },
    { action: "create", element: { type: "node", id: -3, ...at(60, 50), tags: { shop: "kiosk" } } },
    { action: "create", element: { type: "way", id: -4, tags: { building: "yes", amenity: "cafe" }, geometry: stands } },
  ];
  const lines: string[] = [];
  const logger = { log: (line: string) => lines.push(line), warn: () => {} };
  await new MapBuilder({ origin, area, tileSizeM: 250, cache: memoryCache(), logger, edits, roofTops: [], treeRegisters: [] }).info();
  assert.ok(lines.some((line) => line.startsWith("1 pieces of playground equipment")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("1 bicycle parkings")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("2 OSM businesses")), lines.join("\n"));
});
