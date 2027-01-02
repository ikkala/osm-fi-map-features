import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { memoryCache } from "./cache.ts";
import { elevationAt, fetchElevation, mergeGrids, parseAsciiGrid, sampleElevation, toTm35fin } from "./elevation.ts";
import { LocalProjection } from "./projection.ts";
import { latticeProjection, tileHeights } from "./tiles.ts";

const GRID = `ncols        3
nrows        2
xllcorner    1000.0
yllcorner    5000.0
cellsize     2.0
NODATA_value -9999
10 12 14
20 22 -9999
`;

test("parseAsciiGrid reads the header and the rows", () => {
  const grid = parseAsciiGrid(GRID);
  assert.deepEqual([grid.west, grid.south, grid.cellSize, grid.cols, grid.rows, grid.noData], [1000, 5000, 2, 3, 2, -9999]);
  assert.deepEqual([...grid.values], [10, 12, 14, 20, 22, -9999]);
  assert.throws(() => parseAsciiGrid("<ExceptionReport/>"), /not an ASCII grid/);
});

test("sampleElevation interpolates between cell centres, the edge cells' in the outer half cell, none off the grid or by a missing cell", () => {
  const grid = parseAsciiGrid(GRID);
  assert.equal(sampleElevation(grid, 1001, 5003), 10);
  assert.equal(sampleElevation(grid, 1002, 5003), 11);
  assert.equal(sampleElevation(grid, 1001, 5002), 15);
  assert.equal(sampleElevation(grid, 1002, 5002), 16);
  assert.equal(sampleElevation(grid, 1000.2, 5003.8), 10);
  assert.equal(sampleElevation(grid, 999, 5003), undefined);
  assert.equal(sampleElevation(grid, 1005, 5001), undefined);
});

test("toTm35fin puts the central meridian at 500 000 m and Tampere where it belongs", () => {
  assert.ok(Math.abs(toTm35fin({ latitude: 62, longitude: 27 })[0] - 500_000) < 1e-6);
  const [e, n] = toTm35fin({ latitude: 61.4978, longitude: 23.761 });
  assert.ok(Math.abs(e - 327_500) < 1000, `E ${e}`);
  assert.ok(Math.abs(n - 6_822_500) < 1000, `N ${n}`);
});

test("tileHeights samples the tile grid from the south-west and fills gaps with the average", () => {
  const { heights, missing } = tileHeights({ x: 1, y: -1 }, 10, 5, (e, n) => (e === 20 && n === 0 ? undefined : e + n / 10));
  assert.equal(heights.count, 3);
  assert.equal(missing, 1);
  const southRowDm = [90, 140, 190];
  assert.deepEqual(heights.values.slice(0, 3), southRowDm);
  const average = (9 + 14 + 19 + 9.5 + 14.5 + 19.5 + 10 + 15) / 8;
  assert.equal(heights.values[8], Math.round(average * 10));
});

test("latticeProjection is exact for a linear projection, inside the tile and at its edges", () => {
  const linear = (e: number, n: number): [number, number] => [300_000 + 0.9 * e - 0.1 * n, 6_800_000 + 0.1 * e + 0.9 * n];
  const at = latticeProjection({ x: 2, y: -3 }, 250, 10, linear);
  for (const [e, n] of [[500, -750], [750, -500], [612.3, -611.7], [749.99, -500.01]] as const) {
    const [x, y] = at(e, n);
    const [ex, ey] = linear(e, n);
    assert.ok(Math.abs(x - ex) < 1e-6 && Math.abs(y - ey) < 1e-6, `at ${e}, ${n}: ${x}, ${y}`);
  }
});

test("latticeProjection keeps to TM35FIN within a millimetre over a tile in Tampere, 10 km out", () => {
  const projection = new LocalProjection({ latitude: 61.4978, longitude: 23.761 });
  const toTm = (e: number, n: number) => toTm35fin(projection.toGeo([e, n]));
  const tile = { x: 40, y: -40 };
  const at = latticeProjection(tile, 250, 10, toTm);
  let worst = 0;
  for (let e = 10_000; e <= 10_250; e += 7.3) {
    for (let n = -10_000; n <= -9_750; n += 7.3) {
      const [x, y] = at(e, n);
      const [ex, ey] = toTm(e, n);
      worst = Math.max(worst, Math.hypot(x - ex, y - ey));
    }
  }
  assert.ok(worst < 0.001, `${worst} m`);
});

test("mergeGrids puts the pieces of a large area where their corners say, leaving gaps empty", () => {
  const west = parseAsciiGrid("ncols 2\nnrows 1\nxllcorner 1000\nyllcorner 5002\ncellsize 2\nNODATA_value -9999\n1 -9999\n");
  const east = parseAsciiGrid("ncols 2\nnrows 1\nxllcorner 1004\nyllcorner 5002\ncellsize 2\n3 4\n");
  const grid = mergeGrids({ minE: 1000, minN: 5000, maxE: 1008, maxN: 5004 }, 2, [west, east]);
  assert.deepEqual([grid.west, grid.south, grid.cols, grid.rows], [1000, 5000, 4, 2]);
  assert.deepEqual([...grid.values].slice(0, 4), [1, Number.NaN, 3, 4]);
  assert.ok([...grid.values].slice(4).every(Number.isNaN));
  assert.equal(sampleElevation(grid, 1001, 5001), undefined);
});

test("elevationAt takes a point between two pieces' grids from the one with cells all around it", () => {
  const west = parseAsciiGrid("ncols 4\nnrows 2\nxllcorner 1000\nyllcorner 5000\ncellsize 2\n1001 1003 1005 1007\n1001 1003 1005 1007\n");
  const east = parseAsciiGrid("ncols 4\nnrows 2\nxllcorner 1004\nyllcorner 5000\ncellsize 2\n1005 1007 1009 1011\n1005 1007 1009 1011\n");
  const at = elevationAt([west, east]);
  assert.equal(at(1002, 5002), 1002);
  // the west grid's edge cells would give 1007
  assert.equal(at(1007.5, 5002), 1007.5);
  assert.equal(at(1010, 5002), 1010);
  // again, now that the grid of the last point is the east one
  assert.equal(at(1007.5, 5002), 1007.5);
  assert.equal(at(1011.8, 5002), 1011);
  assert.equal(at(1013, 5002), undefined);
  assert.equal(elevationAt([west])(1007.5, 5002), 1007);
});

test("parseAsciiGrid refuses a text that ends in its header", () => {
  assert.throws(() => parseAsciiGrid("Not found"), /not an ASCII grid/);
  assert.throws(() => parseAsciiGrid("ncols 3\nnrows 2"), /not an ASCII grid/);
});

test("parseAsciiGrid reads negative, long, exponential and unread heights as numbers, whatever the line ends and header's case", () => {
  const grid = parseAsciiGrid("NCOLS 3\r\nNROWS 2\r\nXLLCENTER 1001\r\nYLLCENTER 5001\r\nCELLSIZE 2\r\n-1.5 -20 109.90000000000000001\r\n1.5e2 x 7.\r\n");
  assert.deepEqual([grid.west, grid.south, grid.noData], [1000, 5000, undefined]);
  assert.deepEqual([...grid.values], [...new Float32Array([-1.5, -20, 109.9, 150, Number.NaN, 7])]);
});

test("parseAsciiGrid refuses a grid with too few or many heights, or no size or corner", () => {
  const header = "ncols 2\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 2\n";
  assert.throws(() => parseAsciiGrid(`${header}1\n`), /has 1 values/);
  assert.throws(() => parseAsciiGrid(`${header}1 2 3\n`), /has 3 values/);
  for (const missing of ["ncols", "nrows", "cellsize"]) {
    assert.throws(() => parseAsciiGrid(`${header}1 2\n`.replace(new RegExp(`${missing} .*\n`), "")), /not an ASCII grid/);
  }
  for (const missing of ["xllcorner", "yllcorner"]) {
    assert.throws(() => parseAsciiGrid(`${header}1 2\n`.replace(new RegExp(`${missing} .*\n`), "")), /lower left corner/);
  }
});

test("sampleElevation reaches the grid's outer edges, and none past any of them", () => {
  const grid = parseAsciiGrid("ncols 2\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 2\n1 2\n3 4\n");
  assert.deepEqual([sampleElevation(grid, 0, 4), sampleElevation(grid, 4, 4), sampleElevation(grid, 0, 0), sampleElevation(grid, 4, 0)], [1, 2, 3, 4]);
  for (const [e, n] of [[-0.1, 2], [4.1, 2], [2, -0.1], [2, 4.1]] as const) {
    assert.equal(sampleElevation(grid, e, n), undefined);
  }
});

test("mergeGrids leaves out what of a piece is past the box on any side", () => {
  const piece = parseAsciiGrid("ncols 3\nnrows 3\nxllcorner -2\nyllcorner -2\ncellsize 2\n1 2 3\n4 5 6\n7 8 9\n");
  assert.deepEqual([...mergeGrids({ minE: 0, minN: 0, maxE: 2, maxN: 2 }, 2, [piece]).values], [5]);
});

function wcs(t: TestContext) {
  const asked: { box: number[]; authorization: string | null; url: URL }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const box = [...input.matchAll(/SUBSET=[EN]\((\d+),(\d+)\)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
    asked.push({ box, authorization: new Headers(init?.headers).get("authorization"), url: new URL(input) });
    const [minE = 0, maxE = 0, minN = 0, maxN = 0] = box;
    const [cols, rows] = [(maxE - minE) / 2, (maxN - minN) / 2];
    const row = Array.from({ length: cols }, (_, i) => minE + 2 * i + 1).join(" ");
    const text = [`ncols ${cols}`, `nrows ${rows}`, `xllcorner ${minE}`, `yllcorner ${minN}`, "cellsize 2", ...Array<string>(rows).fill(row)].join("\n");
    return new Response(text, { headers: { "content-type": "text/plain;charset=UTF-8" } });
  });
  return asked;
}

test("fetchElevation asks for the whole cells around the box with the key, once unless refreshed", async (t) => {
  const asked = wcs(t);
  const options = { apiKey: "secret", cache: memoryCache(), refresh: false };
  const box = { minE: 1001, minN: 5001, maxE: 1005, maxN: 5003 };
  const first = await fetchElevation(box, options);
  assert.deepEqual([first.cached, first.grid.west, first.grid.south, first.grid.cols, first.grid.rows], [false, 1000, 5000, 3, 2]);
  assert.deepEqual(asked.map((a) => [a.box, a.authorization, a.url.searchParams.get("request")]), [[[1000, 1006, 5000, 5004], `Basic ${btoa("secret:")}`, "GetCoverage"]]);
  assert.ok(!String(asked[0]?.url).includes("secret"));
  const again = await fetchElevation(box, options);
  assert.deepEqual([again.cached, [...again.grid.values], asked.length], [true, [...first.grid.values], 1]);
  assert.deepEqual([(await fetchElevation(box, { ...options, refresh: true })).cached, asked.length], [false, 2]);
});

test("fetchElevation puts a box too long for one request together from pieces covering it", async (t) => {
  const asked = wcs(t);
  const options = { apiKey: "k", cache: memoryCache(), refresh: false };
  for (const [long, short] of [["E", "N"], ["N", "E"]] as const) {
    const box = { minE: 0, minN: 0, maxE: 4, maxN: 4, [`max${long}`]: 12_000, [`max${short}`]: 4 };
    const { grid, cached } = await fetchElevation(box, options);
    assert.equal(cached, false);
    assert.deepEqual([grid.cols * 2, grid.rows * 2], [box.maxE, box.maxN]);
    assert.ok(grid.values.every((v) => !Number.isNaN(v)));
    assert.equal(sampleElevation(grid, box.maxE - 1, box.maxN - 1), box.maxE - 1);
  }
  assert.equal(asked.length, 4);
  assert.equal((await fetchElevation({ minE: 0, minN: 0, maxE: 12_000, maxN: 4 }, options)).cached, true);
  assert.equal((await fetchElevation({ minE: 0, minN: 0, maxE: 10_000, maxN: 4 }, options)).grid.cols, 5000);
  assert.equal(asked.length, 5);
});

test("fetchElevation fails on an error and on an answer that is no grid, and keeps neither", async (t) => {
  let answer = () => new Response("no such key", { status: 401, headers: { "content-type": "text/plain" } });
  t.mock.method(globalThis, "fetch", async () => answer());
  const options = { apiKey: "k", cache: memoryCache(), refresh: false };
  const box = { minE: 0, minN: 0, maxE: 2, maxN: 2 };
  await assert.rejects(fetchElevation(box, options), /401.*no such key/);
  answer = () => new Response("<ExceptionReport/>", { headers: { "content-type": "text/xml" } });
  await assert.rejects(fetchElevation(box, options), /request failed \(200\)/);
  answer = () => new Response("ncols 1\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 2\n5\n", { headers: { "content-type": "text/plain" } });
  assert.deepEqual([(await fetchElevation(box, options)).cached, (await fetchElevation(box, options)).cached], [false, true]);
});
