import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { memoryCache } from "./cache.ts";
import type { Point } from "./geometry.ts";
import { canopyOf, fetchLaserTrees, measureCrowns } from "./laserTrees.ts";

const CORNER: Point = [326000, 6822000];
const AT: Point = [327000, 6823000];
const east = (m: number): Point => [AT[0] + m, AT[1]];

/** The canopy of round crowns on open ground: domes of a height (m) and a width */
const domes = (...trees: { at: Point; height: number; crown: number }[]) => ([e, n]: Point): number =>
  Math.max(0, ...trees.map(({ at, height, crown }) => {
    const out = Math.hypot(e - at[0], n - at[1]) / (crown / 2);
    return out < 1 ? height * (0.4 + 0.6 * Math.sqrt(1 - out ** 2)) : 0;
  }));
const near = (value: number | undefined, wanted: number, by: number) => assert.ok(value !== undefined && Math.abs(value - wanted) <= by, `${value} for ${wanted}`);

test("a tree alone is as high and wide as its canopy, whatever the register's class said within reason", () => {
  const canopy = domes({ at: AT, height: 28, crown: 25 });
  const tree = measureCrowns([{ at: AT, height: 18 }], canopy).get(0);
  near(tree?.height, 28, 0.5);
  near(tree?.crown, 25, 2);
  // the points missing here and there
  let k = 0;
  near(measureCrowns([{ at: AT, height: 18 }], (cell) => (k++ % 3 === 0 ? undefined : canopy(cell))).get(0)?.crown, 25, 2.5);
});

test("trees whose crowns touch share the canopy, a small one its own part of it", () => {
  const trees = [{ at: AT, height: 20, crown: 12 }, { at: east(10), height: 10, crown: 7 }];
  const measured = measureCrowns(trees.map(({ at, height }) => ({ at, height })), domes(...trees));
  near(measured.get(0)?.crown, 12, 2);
  near(measured.get(1)?.crown, 7, 2);
  near(measured.get(1)?.height, 10, 1);
  // the other known but not measured itself
  assert.deepEqual([...measureCrowns([{ at: AT, height: 20 }, { at: east(10), other: true }], domes(...trees)).keys()], [0]);
});

test("a tree not known ends a crown at the valley between them", () => {
  const canopy = domes({ at: AT, height: 15, crown: 9 }, { at: east(8.5), height: 25, crown: 9 });
  const tree = measureCrowns([{ at: AT, height: 15 }], canopy).get(0);
  near(tree?.height, 15, 2);
  near(tree?.crown, 9, 2.5);
});

test("what is not the tree known there is not measured, and in a wood without edges only the height", () => {
  // felled; a small one under a large one's branches; one planted since the scanning of what stood there
  assert.equal(measureCrowns([{ at: AT, height: 18 }], () => 0).size, 0);
  assert.equal(measureCrowns([{ at: AT, height: 3 }], domes({ at: AT, height: 22, crown: 14 })).size, 0);
  assert.equal(measureCrowns([{ at: AT, height: 28 }], domes({ at: AT, height: 8, crown: 6 })).size, 0);
  // of no height known, as it is
  near(measureCrowns([{ at: AT }], domes({ at: AT, height: 22, crown: 14 })).get(0)?.height, 22, 0.5);
  const inWood = measureCrowns([{ at: AT, height: 18 }], () => 18).get(0);
  assert.deepEqual(inWood, { height: 18 });
});

test("canopyOf keeps the highest over the ground, that under a crown from beside it", async () => {
  const cells = await canopyOf(async (visit) => {
    visit(CORNER[0] + 0.2, CORNER[1] + 0.2, 90, 2);
    visit(CORNER[0] + 2, CORNER[1] + 0.2, 100, 5);
    visit(CORNER[0] + 2, CORNER[1] + 0.4, 95, 5);
    visit(CORNER[0] + 2, CORNER[1] + 0.4, 300, 7);
  }, CORNER);
  assert.deepEqual([...cells.subarray(0, 3)], [0, 40, 255]);
});

test("fetchLaserTrees measures from the cached canopies off the roofs, and leaves out the trees of a sheet that fails", async (t) => {
  const canopy = domes({ at: AT, height: 16, crown: 10 });
  // a house of 6 m right by the tree, its crown not over it
  const outline = { outer: [east(6), east(20), [AT[0] + 20, AT[1] + 12], [AT[0] + 6, AT[1] + 12]] satisfies Point[], holes: [] };
  const side = 2000;
  const cells = Uint8Array.from({ length: side * side }, (_, k) => {
    const cell: Point = [CORNER[0] + ((k % side) + 0.5) * 1.5, CORNER[1] + (Math.floor(k / side) + 0.5) * 1.5];
    const house = cell[0] > AT[0] + 6 && cell[0] < AT[0] + 20 && cell[1] > AT[1] && cell[1] < AT[1] + 12;
    return Math.round(Math.max(canopy(cell), house ? 6 : 0) * 4);
  });
  const cache = memoryCache();
  await cache.put("mml-laser-canopy-M4212G1.json", JSON.stringify({ version: 1, cells: gzipSync(cells).toString("base64") }));
  t.mock.method(globalThis, "fetch", () => Promise.reject(new Error("no network")));
  const far: Point = [AT[0] + 6000, AT[1]];
  const logged: string[] = [];
  const result = await fetchLaserTrees([{ at: AT, height: 13 }, { at: far, height: 13 }], [{ outline, height: 6 }], { cache, refresh: false, apiKey: "-", log: (m) => logged.push(m) });
  assert.deepEqual([result.cached, result.fetched, result.failed], [1, 0, 1]);
  // what is to fetch told first, and each fetch's place among them
  assert.equal(logged[0], "the laser scanning for the trees: 2 sheets, 1 cached, 1 to fetch");
  assert.match(logged[1], /^fetching the laser scanning of sheet \w+ for its trees \(1 of 1\)$/);
  assert.deepEqual([...result.trees.keys()], [0]);
  near(result.trees.get(0)?.height, 16, 0.5);
  near(result.trees.get(0)?.crown, 10, 1.5);
});
