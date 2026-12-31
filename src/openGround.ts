// The ground outside every mapped area, hard (asphalt, paving, gravel) or growing (grass, scrub, woods), from the
// National Land Survey's orthophoto. It is taken in spring, before the leaves: hard ground is bright and grey, growing
// ground darker or browner. A cell that tells nothing goes by those near it: a shaded yard is as the rest of the yard.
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
const TIMES_COARSER = 2;
/** The most a request may have */
const SQUARE_M = 2000;
const SQUARE_CELLS = SQUARE_M / CELL_M;
const CACHE_PREFIX = "mml-ground-";
/** Bump when what a photo's cell tells changes */
const CACHE_VERSION = 1;
const FETCHES_AT_ONCE = 4;

const UNSURE = 0;
const HARD = 1;
const GROWING = 2;
/** Of 255; dark woods are as dark as a shadow */
const SHADOW_BRIGHTNESS = 70;
const BROWN_WEIGHT = 3;
const HARD_FROM = 150;
const GROWING_TO = 120;

/** Farther out only where the nearer cells do not tell enough */
const REACH_CELLS = [1, 2, 5, 12, 40];
const MIN_SURE_SHARE = 0.12;
/** A roof leans in the photo over the ground at its foot */
const ROOF_LEAN_M = 2;
/** Railways' ballast is brown as a dry meadow, but hard */
const RAILSIDE_M = 4;

/** Row by row from the raster's north-west corner */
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
      const grey = light - (BROWN_WEIGHT * ((r + g) / 2 - b)) / n;
      cells[y * columns + x] = light < SHADOW_BRIGHTNESS ? UNSURE : grey > HARD_FROM ? HARD : grey < GROWING_TO ? GROWING : UNSURE;
    }
  }
  return cells;
}

/** UNSURE, HARD or GROWING */
export type GroundKindAt = (e: number, n: number) => number;

/** The boxes and kindAt's points are in TM35FIN */
export async function fetchGround(
  boxes: Rect[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<{ kindAt: GroundKindAt; cached: number; fetched: number }> {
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
  const toFetch: string[] = [];
  for (const name of names) {
    const cells = await cachedSquare(name, options);
    if (cells) {
      squares.set(name, cells);
      cached++;
    } else {
      toFetch.push(name);
    }
  }
  const fetched = toFetch.length;
  if (fetched > 0) {
    options.log?.(`the ground of the orthophoto: ${names.size} squares, ${cached} cached, ${fetched} to fetch`);
  }
  let done = 0;
  const fetchRemaining = async () => {
    for (let name = toFetch.pop(); name !== undefined; name = toFetch.pop()) {
      const [e, n] = name.split("_").map((part) => Number(part) * SQUARE_M);
      const cells = groundOf(await fetchOrtho({ minE: e, minN: n, maxE: e + SQUARE_M, maxN: n + SQUARE_M }, options.apiKey, TIMES_COARSER));
      squares.set(name, cells);
      await options.cache.put(`${CACHE_PREFIX}${name}.json`, JSON.stringify({ version: CACHE_VERSION, cells: gzipSync(cells).toString("base64") }));
      options.log?.(`the ground of the orthophoto's square ${name} fetched (${++done} of ${fetched})`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCHES_AT_ONCE, fetched) }, fetchRemaining));
  const kindAt: GroundKindAt = (e, n) => {
    const [x, y] = [Math.floor(e / SQUARE_M), Math.floor(n / SQUARE_M)];
    const column = Math.floor((e - x * SQUARE_M) / CELL_M);
    const row = SQUARE_CELLS - 1 - Math.floor((n - y * SQUARE_M) / CELL_M);
    return squares.get(`${x}_${y}`)?.[row * SQUARE_CELLS + column] ?? UNSURE;
  };
  return { kindAt, cached, fetched };
}

async function cachedSquare(name: string, options: CacheOptions): Promise<Uint8Array | undefined> {
  const text = options.refresh ? undefined : await options.cache.get(`${CACHE_PREFIX}${name}.json`);
  const json: unknown = text === undefined ? undefined : JSON.parse(text);
  const cells = field(json, "version") === CACHE_VERSION ? optionalString(field(json, "cells")) : undefined;
  return cells === undefined ? undefined : new Uint8Array(gunzipSync(Buffer.from(cells, "base64")));
}

/** How far out of a tile its open ground asks the photo and the features */
export const ASKED_M = REACH_CELLS[REACH_CELLS.length - 1] * CELL_M;

/** kindAt's points are in the map's meters */
export function openGrounds(features: MapFeatures, size: number, kindAt: GroundKindAt): (tile: TileKey) => OpenGround {
  const areas = features.areas.map((a) => a.polygon);
  const roofs = features.buildings.filter((b) => !b.part).map((b) => b.polygon);
  const ways = [...features.roads, ...features.rails].filter((way) => !inTunnel(way));
  const nearAreas = indexOwnBoxes(areas.map((p) => bounds(p.outer)));
  const nearRoofs = indexOwnBoxes(roofs.map((p) => grownRect(bounds(p.outer), ROOF_LEAN_M)));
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
    const photoKinds = new Uint8Array(wide * wide);
    for (let i = 0; i < photoKinds.length; i++) {
      photoKinds[i] = kindAt(west + ((i % wide) + 0.5) * cell, south + (Math.floor(i / wide) + 0.5) * cell);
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
        line(photoKinds, HARD, rail.line, widthOf(rail) / 2 + RAILSIDE_M);
      }
    }
    const mapped = new Uint8Array(wide * wide);
    for (const i of nearAreas(rect)) {
      fillPolygon(mapped, wide, 1, areas[i], toCell);
    }
    for (const i of nearWays(rect)) {
      line(mapped, 1, ways[i].line, Math.max(widthOf(ways[i]) / 2, cell / 2));
    }
    for (const i of nearRoofs(rect)) {
      fillPolygon(mapped, wide, 1, roofs[i], toCell);
      for (const ring of [roofs[i].outer, ...roofs[i].holes]) {
        line(photoKinds, UNSURE, [...ring, ring[0]], ROOF_LEAN_M);
      }
    }
    for (let i = 0; i < photoKinds.length; i++) {
      if (mapped[i]) {
        photoKinds[i] = UNSURE;
      }
    }
    return { size: across, runs: runsOf(kindsFromNearby(photoKinds, wide), mapped, wide, margin) };
  };
}

function kindsFromNearby(photoKinds: Uint8Array, size: number): Uint8Array {
  const [hard, growing] = [HARD, GROWING].map((kind) => sums(photoKinds, kind, size));
  const cells = new Uint8Array(photoKinds.length);
  for (const reach of REACH_CELLS) {
    const enough = (2 * reach + 1) ** 2 * MIN_SURE_SHARE;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== UNSURE) {
        continue;
      }
      const [x, y] = [i % size, Math.floor(i / size)];
      // its own as two of the others
      const [h, g] = [within(hard, size, x, y, reach) + (photoKinds[i] === HARD ? 1 : 0), within(growing, size, x, y, reach) + (photoKinds[i] === GROWING ? 1 : 0)];
      if (h + g >= enough && h !== g) {
        cells[i] = h > g ? HARD : GROWING;
      }
    }
  }
  return cells;
}

/** A summed-area table: how many cells before each corner of the grid are of the kind */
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

/** A mapped cell goes on the run before it: what it has is of no matter */
function runsOf(cells: Uint8Array, mapped: Uint8Array, size: number, margin: number): number[] {
  const runs = [0];
  let hard = false;
  for (let y = margin; y < size - margin; y++) {
    for (let x = margin; x < size - margin; x++) {
      const i = y * size + x;
      if (!mapped[i] && (cells[i] === HARD) !== hard) {
        hard = !hard;
        runs.push(0);
      }
      runs[runs.length - 1]++;
    }
  }
  return runs;
}
