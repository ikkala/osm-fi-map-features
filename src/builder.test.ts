import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DEFAULT_OVERPASS_URL, MapBuilder, OSM_ATTRIBUTION } from "./builder.ts";
import { memoryCache } from "./cache.ts";
import type { OsmEdit } from "./edits.ts";
import { ELEVATION_ATTRIBUTION, toTm35fin } from "./elevation.ts";
import type { Point } from "./geometry.ts";
import { LocalProjection } from "./projection.ts";
import { firstOf, lastOf } from "./sequences.ts";
import { tileName, type Tile } from "./tiles.ts";
import type { TreeRegisterSource } from "./treeRegister.ts";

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
  assert.throws(() => new MapBuilder({ origin, area, tileSizeM: 250, fetchPieceTiles: 0, cache: memoryCache() }), /invalid fetch piece/);
  assert.throws(() => new MapBuilder({ origin, area, tileSizeM: 0, cache: memoryCache() }), /invalid tile size/);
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

const metres = new LocalProjection(origin);

function place(east: number, north: number) {
  const g = metres.toGeo([east, north]);
  return { lat: g.latitude, lon: g.longitude };
}

function areaOf(west: number, south: number, east: number, north: number) {
  const [sw, ne] = [place(west, south), place(east, north)];
  return { south: sw.lat, west: sw.lon, north: ne.lat, east: ne.lon };
}

function elevationModel(url: string, heightAt: (e: number, n: number) => number): Response {
  const [e, n] = [...url.matchAll(/SUBSET=[EN]\((\d+),(\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.ok(e && n);
  const at = (east: number, north: number) => toTm35fin(metres.toGeo([east, north]));
  const [zero, eastward, northward] = [at(0, 0), at(1000, 0), at(0, 1000)];
  const [a, b, c, d] = [eastward[0] - zero[0], northward[0] - zero[0], eastward[1] - zero[1], northward[1] - zero[1]].map((v) => v / 1000) as [number, number, number, number];
  const [cols, rows] = [((e[1] ?? 0) - (e[0] ?? 0)) / 2, ((n[1] ?? 0) - (n[0] ?? 0)) / 2];
  const lines = [`ncols ${cols}`, `nrows ${rows}`, `xllcorner ${e[0]}`, `yllcorner ${n[0]}`, "cellsize 2"];
  for (let row = 0; row < rows; row++) {
    const heights = [];
    for (let col = 0; col < cols; col++) {
      const [x, y] = [(e[0] ?? 0) + 2 * col + 1 - zero[0], (n[1] ?? 0) - 2 * row - 1 - zero[1]];
      heights.push(heightAt((d * x - b * y) / (a * d - b * c), (a * y - c * x) / (a * d - b * c)).toFixed(2));
    }
    lines.push(heights.join(" "));
  }
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain" } });
}

function sources(t: TestContext, heightAt: (e: number, n: number) => number, elements: unknown[] = []) {
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/wcs/") && url.includes("korkeusmalli")) {
      return elevationModel(url, heightAt);
    }
    if (url !== DEFAULT_OVERPASS_URL) {
      return new Response("", { status: 404 });
    }
    const asked = String(init?.body ?? "").includes("building") ? elements : [];
    return new Response(JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements: asked }));
  });
}

function listening() {
  const lines: string[] = [];
  const warnings: string[] = [];
  return { lines, warnings, logger: { log: (line: string) => lines.push(line), warn: (line: string) => warnings.push(line) } };
}

const slope = (e: number, n: number) => 100 + e / 20 + n / 10;

function assertHeights(tile: Tile | undefined, heightAt: (e: number, n: number) => number) {
  assert.ok(tile?.heights);
  const { step, count, values } = tile.heights;
  assert.equal(values.length, count * count);
  for (const [i, value] of values.entries()) {
    const point: Point = [tile.x * 250 + (i % count) * step, tile.y * 250 + Math.floor(i / count) * step];
    assert.ok(Math.abs(value / 10 - heightAt(...point)) < 0.2, `${value / 10} at ${point}`);
  }
}

const quiet = { tileSizeM: 250, roofTops: [], treeRegisters: [] };

test("with a key, each tile of a map fetched in pieces has the model's heights, corrected where asked", async (t) => {
  sources(t, slope);
  const { warnings, logger } = listening();
  const area = areaOf(-200, 10, 200, 200);
  const groundCorrection = ([e]: Point, height: number) => height + 10 + e / 50;
  const builder = new MapBuilder({ ...quiet, origin, area, fetchPieceTiles: 1, mmlApiKey: "k", cache: memoryCache(), logger, groundCorrection });
  assert.deepEqual((await builder.info()).attributions.includes(ELEVATION_ATTRIBUTION), true);
  for (const x of [-1, 0]) {
    assertHeights(await builder.tile({ x, y: 0 }), (e, n) => groundCorrection([e, n], slope(e, n)));
  }
  assert.equal(await builder.tile({ x: 5, y: 0 }), undefined);
  assert.deepEqual(warnings.filter((line) => line.includes("height")), []);
});

test("without a key the tiles have no heights, and the map credits only what it has", async (t) => {
  sources(t, slope);
  const { logger } = listening();
  const builder = new MapBuilder({ ...quiet, origin, area: areaOf(10, 10, 200, 200), cache: memoryCache(), logger });
  const info = await builder.info();
  assert.deepEqual([info.attributions, info.osmTimestamp, info.tileSize], [[OSM_ATTRIBUTION], "2026-01-01T00:00:00Z", 250]);
  assert.equal((await builder.tile({ x: 0, y: 0 }))?.heights, undefined);
});

test("a part of a map builds its tiles only, and none outside the map", async (t) => {
  sources(t, slope);
  const { logger } = listening();
  const options = { ...quiet, origin, area: areaOf(-200, 10, 200, 200), cache: memoryCache(), logger };
  const builder = new MapBuilder({ ...options, part: { tiles: [{ x: 0, y: 0 }], marginM: 100 } });
  assert.equal((await builder.info()).tiles.length, 2);
  assert.ok(await builder.tile({ x: 0, y: 0 }));
  assert.equal(await builder.tile({ x: -1, y: 0 }), undefined);
  await assert.rejects(new MapBuilder({ ...options, part: { tiles: [{ x: 0, y: 3 }], marginM: 100 } }).info(), /none of the tiles/);
});

test("a retaining wall's and a building's steps in the ground are in the tiles", async (t) => {
  const terraced = (_: number, n: number) => 100 + Math.min(Math.max((n - 98) / 4, 0), 1) * 3;
  const way = (id: number, tags: object, points: Point[]) => ({ type: "way", id, tags, geometry: points.map((p) => place(...p)) });
  sources(t, terraced, [
    way(1, { barrier: "retaining_wall" }, [[50, 100], [100, 100]]),
    way(2, { building: "yes" }, [[150, 100], [180, 100], [180, 120], [150, 120], [150, 100]]),
  ]);
  const { logger } = listening();
  const builder = new MapBuilder({ ...quiet, origin, area: areaOf(10, 10, 200, 200), mmlApiKey: "k", cache: memoryCache(), logger });
  const steps = (await builder.tile({ x: 0, y: 0 }))?.groundSteps ?? [];
  const within = (west: number, east: number) => steps.some((line) => line.every(([e, n]) => e >= west && e <= east && Math.abs(n - 100) < 5));
  assert.ok(within(45, 105), JSON.stringify(steps));
  assert.ok(within(145, 185), JSON.stringify(steps));
});

test("a register's tree in two pieces' responses is taken once, and one it lists twice twice", async (t) => {
  const register: TreeRegisterSource = { name: "test-trees", title: "Test register", url: "https://trees.example/wfs", layer: "trees", attribution: "Test trees", covers: areaOf(-1000, -1000, 1000, 1000) };
  const tree = (east: number) => ({ type: "Feature", geometry: { type: "Point", coordinates: [place(east, 100).lon, place(east, 100).lat] }, properties: {} });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(register.url)) {
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [tree(240), tree(260), tree(260)] }));
    }
    return url === DEFAULT_OVERPASS_URL ? new Response('{"elements":[]}') : new Response("", { status: 500 });
  });
  const { lines, logger } = listening();
  const builder = new MapBuilder({ ...quiet, origin, area: areaOf(10, 10, 450, 200), fetchPieceTiles: 1, treeRegisters: [register], cache: memoryCache(), logger });
  assert.ok((await builder.info()).attributions.includes("Test trees"));
  assert.ok(lines.some((line) => line.startsWith("Test register: 3 trees")), lines.join("\n"));
});

test("the local edits' counts are told once, with those not in the data", async (t) => {
  sources(t, slope, [{ type: "node", id: 1, tags: { natural: "tree" }, ...place(50, 50) }]);
  const { lines, logger } = listening();
  const edits: OsmEdit[] = [
    { action: "create", element: { type: "node", id: -1, ...place(60, 50), tags: { natural: "tree" } } },
    { action: "delete", element: { type: "node", id: 9, ...place(0, 0) } },
    { action: "delete", element: { type: "node", id: 8, ...place(0, 0) } },
  ];
  await new MapBuilder({ ...quiet, origin, area: areaOf(10, 10, 200, 200), cache: memoryCache(), logger, edits }).info();
  assert.deepEqual(
    lines.filter((line) => line.includes("local edits")),
    ["3 local edits of the OSM data: 0 modified, 1 new, 2 deleted; 2 of the modified or deleted not in the fetched data"],
  );
});
