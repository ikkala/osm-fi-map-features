// What the ground outside every mapped area is, from the National Land Survey's orthophoto (ortho.ts): hard (asphalt,
// paving, gravel) or growing (grass, scrub, woods). The photo is taken in spring, before the leaves: hard ground is
// bright and grey, growing ground darker or browner. A cell of the photo between the two, or in shadow, tells nothing.
//
// A tile's cell goes by the cells near it that tell, its own the most, and farther out only where nearer ones do not
// tell enough (REACH_CELLS): a shaded yard is as the rest of the yard. Roofs, ways and mapped areas, whose own ground
// is known, tell nothing of what is beside them, and a roof leans in the photo over the ground at its foot
// (LEAN_M). Railways' ballast is brown as a dry meadow: beside them it is hard.
import { gunzipSync, gzipSync } from "node:zlib";
import type { CacheOptions } from "./cache.ts";
import { fillPolygon, fillSegment, type OpenGround } from "./cells.ts";
import { grownRect, indexOwnBoxes, type Point, type Rect } from "./geometry.ts";
import { field, optionalString } from "./json.ts";
import { fetchOrtho, type Raster } from "./ortho.ts";
import { bounds, type MapFeatures } from "./osm.ts";
import { inTunnel } from "./profile.ts";
import { tileRect, type TileKey } from "./tiles.ts";
import { RAIL_WIDTH_M, widthOf } from "./ways.ts";

const CELL_M = 2;
/** The photo is asked this many times coarser than it is */
const COARSER = 2;
/** The photo is fetched in squares of this side; the most a request may have */
const SQUARE_M = 2000;
const SQUARE_CELLS = SQUARE_M / CELL_M;
/** Followed by the square, "<e>_<n>.json" */
const CACHE_PREFIX = "mml-ground-";
/** Bump when what a photo's cell tells changes */
const CACHE_VERSION = 1;
/** Squares fetched at once */
const FETCHES_AT_ONCE = 4;

/** What a cell of the photo tells */
const UNSURE = 0;
const HARD = 1;
const GROWING = 2;
/** Darker than this (0 ... 255) is in shadow, or dark woods, and tells nothing */
const SHADOW = 70;
/** A cell's brightness less BROWN times how far its red and green are over its blue: hard over the one, growing under the other */
const BROWN = 3;
const HARD_FROM = 150;
const GROWING_TO = 120;

/** How far (cells) around a cell others are asked, in turn until TOLD_SHARE of those within tell */
const REACH_CELLS = [1, 2, 5, 12, 40];
const TOLD_SHARE = 0.12;
const LEAN_M = 2;
const RAILSIDE_M = 4;

/** What the photo's cells tell, row by row from the raster's north-west corner */
export function groundOf(raster: Raster): Uint8Array {
  const across = Math.round(CELL_M / raster.pixelSize);
  const [columns, rows] = [Math.floor(raster.width / across), Math.floor(raster.height / across)];
  const cells = new Uint8Array(columns * rows);
  const { rgb, width } = raster;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      let [r, g, b] = [0, 0, 0];
      for (let k = 0; k < across * across; k++) {
        const at = ((y * across + Math.floor(k / across)) * width + x * across + (k % across)) * 3;
        r += rgb[at];
        g += rgb[at + 1];
        b += rgb[at + 2];
      }
      const n = across * across;
      const light = (0.3 * r + 0.59 * g + 0.11 * b) / n;
      const grey = light - (BROWN * ((r + g) / 2 - b)) / n;
      cells[y * columns + x] = light < SHADOW ? UNSURE : grey > HARD_FROM ? HARD : grey < GROWING_TO ? GROWING : UNSURE;
    }
  }
  return cells;
}

/** The photo's cells over the squares fetched: what the one at a TM35FIN point tells */
export type Telling = (e: number, n: number) => number;

/** The photo's squares touching the boxes (TM35FIN), from the cache or fetched, FETCHES_AT_ONCE at a time */
export async function fetchGround(
  boxes: Rect[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<{ telling: Telling; cached: number; fetched: number }> {
  const names = new Set<string>();
  for (const { minX, minY, maxX, maxY } of boxes) {
    for (let e = Math.floor(minX / SQUARE_M); e <= Math.floor(maxX / SQUARE_M); e++) {
      for (let n = Math.floor(minY / SQUARE_M); n <= Math.floor(maxY / SQUARE_M); n++) {
        names.add(`${e}_${n}`);
      }
    }
  }
  const squares = new Map<string, Uint8Array>();
  let cached = 0;
  const left: string[] = [];
  for (const name of names) {
    const cells = await cachedSquare(name, options);
    if (cells) {
      squares.set(name, cells);
      cached++;
    } else {
      left.push(name);
    }
  }
  const fetched = left.length;
  if (fetched > 0) {
    options.log?.(`the ground of the orthophoto: ${names.size} squares, ${cached} cached, ${fetched} to fetch`);
  }
  let done = 0;
  const fetchInTurn = async () => {
    for (let name = left.pop(); name !== undefined; name = left.pop()) {
      const [e, n] = name.split("_").map((part) => Number(part) * SQUARE_M);
      const cells = groundOf(await fetchOrtho({ minE: e, minN: n, maxE: e + SQUARE_M, maxN: n + SQUARE_M }, options.apiKey, COARSER));
      squares.set(name, cells);
      await options.cache.put(`${CACHE_PREFIX}${name}.json`, JSON.stringify({ version: CACHE_VERSION, cells: gzipSync(cells).toString("base64") }));
      options.log?.(`the ground of the orthophoto's square ${name} fetched (${++done} of ${fetched})`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCHES_AT_ONCE, fetched) }, fetchInTurn));
  const telling: Telling = (e, n) => {
    const [x, y] = [Math.floor(e / SQUARE_M), Math.floor(n / SQUARE_M)];
    const column = Math.floor((e - x * SQUARE_M) / CELL_M);
    const row = SQUARE_CELLS - 1 - Math.floor((n - y * SQUARE_M) / CELL_M);
    return squares.get(`${x}_${y}`)?.[row * SQUARE_CELLS + column] ?? UNSURE;
  };
  return { telling, cached, fetched };
}

async function cachedSquare(name: string, options: CacheOptions): Promise<Uint8Array | undefined> {
  const text = options.refresh ? undefined : await options.cache.get(`${CACHE_PREFIX}${name}.json`);
  const json: unknown = text === undefined ? undefined : JSON.parse(text);
  const cells = field(json, "version") === CACHE_VERSION ? optionalString(field(json, "cells")) : undefined;
  return cells === undefined ? undefined : new Uint8Array(gunzipSync(Buffer.from(cells, "base64")));
}

/** How far (m) out of a tile its open ground asks the photo and the features */
export const ASKED_M = REACH_CELLS[REACH_CELLS.length - 1] * CELL_M;

/** The open ground of tiles of size m: `telling` at a point of the map (m) */
export function openGrounds(features: MapFeatures, size: number, telling: Telling): (tile: TileKey) => OpenGround {
  const areas = features.areas.map((a) => a.polygon);
  const roofs = features.buildings.filter((b) => !b.part).map((b) => b.polygon);
  const ways = [...features.roads, ...features.rails].filter((way) => !inTunnel(way));
  const nearAreas = indexOwnBoxes(areas.map((p) => bounds(p.outer)));
  const nearRoofs = indexOwnBoxes(roofs.map((p) => grownRect(bounds(p.outer), LEAN_M)));
  const nearWays = indexOwnBoxes(ways.map((way) => grownRect(bounds(way.line), widthOf(way) / 2 + RAILSIDE_M)));
  const nearRails = indexOwnBoxes(features.rails.map((rail) => grownRect(bounds(rail.line), RAIL_WIDTH_M / 2 + RAILSIDE_M)));
  const across = Math.round(size / CELL_M);
  const cell = size / across;
  const margin = REACH_CELLS[REACH_CELLS.length - 1];
  const wide = across + 2 * margin;
  return (tile) => {
    const { minX, minY } = tileRect(tile, size);
    const [west, south] = [minX - margin * cell, minY - margin * cell];
    const rect = grownRect(tileRect(tile, size), margin * cell);
    const toCell = ([e, n]: Point): Point => [(e - west) / cell, (n - south) / cell];
    const told = new Uint8Array(wide * wide);
    for (let i = 0; i < told.length; i++) {
      told[i] = telling(west + ((i % wide) + 0.5) * cell, south + (Math.floor(i / wide) + 0.5) * cell);
    }
    const line = (cells: Uint8Array, value: number, points: Point[], half: number) => {
      const at = points.map(toCell);
      for (let i = 0; i + 1 < at.length; i++) {
        fillSegment(cells, wide, value, at[i], at[i + 1], half / cell);
      }
    };
    for (const i of nearRails(rect)) {
      const rail = features.rails[i];
      if (!inTunnel(rail)) {
        line(told, HARD, rail.line, widthOf(rail) / 2 + RAILSIDE_M);
      }
    }
    // whose ground is known: what the tile has there is of no matter
    const known = new Uint8Array(wide * wide);
    for (const i of nearAreas(rect)) {
      fillPolygon(known, wide, 1, areas[i], toCell);
    }
    for (const i of nearWays(rect)) {
      line(known, 1, ways[i].line, Math.max(widthOf(ways[i]) / 2, cell / 2));
    }
    for (const i of nearRoofs(rect)) {
      fillPolygon(known, wide, 1, roofs[i], toCell);
      for (const ring of [roofs[i].outer, ...roofs[i].holes]) {
        line(told, UNSURE, [...ring, ring[0]], LEAN_M);
      }
    }
    for (let i = 0; i < told.length; i++) {
      if (known[i]) {
        told[i] = UNSURE;
      }
    }
    return { size: across, runs: runsOf(settled(told, wide), known, wide, margin) };
  };
}

/** What each cell is by those that tell around it; growing where none does within reach */
function settled(told: Uint8Array, size: number): Uint8Array {
  const [hard, growing] = [HARD, GROWING].map((kind) => sums(told, kind, size));
  const cells = new Uint8Array(told.length);
  for (const reach of REACH_CELLS) {
    const enough = (2 * reach + 1) ** 2 * TOLD_SHARE;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== UNSURE) {
        continue;
      }
      const [x, y] = [i % size, Math.floor(i / size)];
      // its own as two of the others
      const [h, g] = [within(hard, size, x, y, reach) + (told[i] === HARD ? 1 : 0), within(growing, size, x, y, reach) + (told[i] === GROWING ? 1 : 0)];
      if (h + g >= enough && h !== g) {
        cells[i] = h > g ? HARD : GROWING;
      }
    }
  }
  return cells;
}

/** How many of the cells south and west of each corner of the grid are of the kind */
function sums(cells: Uint8Array, kind: number, size: number): Int32Array {
  const table = new Int32Array((size + 1) ** 2);
  for (let y = 0; y < size; y++) {
    let row = 0;
    for (let x = 0; x < size; x++) {
      row += cells[y * size + x] === kind ? 1 : 0;
      table[(y + 1) * (size + 1) + x + 1] = table[y * (size + 1) + x + 1] + row;
    }
  }
  return table;
}

function within(table: Int32Array, size: number, x: number, y: number, reach: number): number {
  const [x0, x1] = [Math.max(0, x - reach), Math.min(size, x + reach + 1)];
  const [y0, y1] = [Math.max(0, y - reach) * (size + 1), Math.min(size, y + reach + 1) * (size + 1)];
  return table[y1 + x1] - table[y0 + x1] - table[y1 + x0] + table[y0 + x0];
}

/** The runs of the cells inside the margin, those of no matter as the ones before them */
function runsOf(cells: Uint8Array, known: Uint8Array, size: number, margin: number): number[] {
  const runs = [0];
  let hard = false;
  for (let y = margin; y < size - margin; y++) {
    for (let x = margin; x < size - margin; x++) {
      const i = y * size + x;
      if (!known[i] && (cells[i] === HARD) !== hard) {
        hard = !hard;
        runs.push(0);
      }
      runs[runs.length - 1]++;
    }
  }
  return runs;
}
