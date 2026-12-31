import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryCache } from "./cache.ts";
import { growingCells } from "./cells.ts";
import { fetchGround, groundOf, openGrounds, type Telling } from "./openGround.ts";
import type { MapFeatures, Rail, Road } from "./osm.ts";
import { tiff } from "./testing.ts";

const HARD = 1;
const GROWING = 2;

function features(some: Partial<MapFeatures> = {}): MapFeatures {
  return { roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [], ...some };
}

/** Whether the ground grows at a point of tile 0, 0 of 100 m */
function grows(telling: Telling, some: Partial<MapFeatures> = {}): (e: number, n: number) => boolean {
  const ground = openGrounds(features(some), 100, telling)({ x: 0, y: 0 });
  assert.equal(ground.size, 50);
  assert.equal(ground.runs.reduce((sum, length) => sum + length, 0), 2500);
  const cells = growingCells(ground);
  return (e, n) => cells[Math.floor(n / 2) * 50 + Math.floor(e / 2)] === 1;
}

test("bright grey is hard, brown is growing, and shadow and what is between tell nothing", () => {
  const colours = [[190, 188, 190], [120, 112, 100], [40, 42, 60], [140, 138, 139]];
  const rgb = Uint8Array.from([0, 1].flatMap(() => colours.flatMap((c) => [...c, ...c])));
  assert.deepEqual([...groundOf({ west: 0, north: 2, pixelSize: 1, width: 8, height: 2, rgb })], [HARD, GROWING, 0, 0]);
});

test("a cell that tells nothing is as most of those near it that tell", () => {
  // hard in the west, growing in the east, a shadow over the middle of each, and one stray cell
  const at = grows((e, n) => (n > 40 && n < 60 && e % 50 > 10 && e % 50 < 40 ? 0 : e < 50 || (e > 80 && e < 82 && n > 80 && n < 82) ? HARD : GROWING));
  assert.deepEqual([at(20, 20), at(25, 50), at(75, 50), at(80, 20), at(81, 81)], [false, false, true, true, true]);
});

test("ground no cell near tells of is growing", () => {
  assert.equal(grows(() => 0)(50, 50), true);
});

test("roofs, ways and areas tell nothing of the ground beside them", () => {
  const road = { osm: "w1", kind: "residential", width: 20, layer: 0, bridge: false, tunnel: false, line: [[-100, 50], [200, 50]] } satisfies Road;
  const telling: Telling = (_, n) => (n > 40 && n < 60 ? HARD : n < 30 || n > 70 ? GROWING : 0);
  assert.equal(grows(telling)(50, 62), false);
  assert.equal(grows(telling, { roads: [road] })(50, 62), true);
});

test("beside railways it is hard, but not over one in a tunnel", () => {
  const rail = { osm: "w1", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[-100, 50], [200, 50]] } satisfies Rail;
  assert.equal(grows(() => GROWING, { rails: [rail] })(50, 54), false);
  assert.equal(grows(() => GROWING, { rails: [rail] })(50, 70), true);
  assert.equal(grows(() => GROWING, { rails: [{ ...rail, tunnel: true, layer: -1 }] })(50, 54), true);
});

test("a square of the photo is fetched once", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    return new Response(Buffer.from(tiff(2000, 2000, new Uint8Array(2000 * 2000 * 3).fill(200), 2000)), { headers: { "content-type": "image/tiff" } });
  });
  const logged: string[] = [];
  const options = { apiKey: "key", cache: memoryCache(), refresh: false, log: (message: string) => logged.push(message) };
  const box = { minX: 2100, minY: 4100, maxX: 2200, maxY: 4200 };
  const first = await fetchGround([box], options);
  assert.deepEqual([first.fetched, first.cached, first.telling(2150, 4150), first.telling(150, 4150)], [1, 0, HARD, 0]);
  // what is to fetch told first, then each square as it is done
  assert.deepEqual(logged, ["the ground of the orthophoto: 1 squares, 0 cached, 1 to fetch", "the ground of the orthophoto's square 1_2 fetched (1 of 1)"]);
  const again = await fetchGround([box], options);
  assert.deepEqual([again.fetched, again.cached, again.telling(2150, 4150)], [0, 1, HARD]);
  // nothing to fetch, nothing told
  assert.equal(logged.length, 2);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /SCALEFACTOR=0\.5.*E\(2000,4000\).*N\(4000,6000\)/);
});
