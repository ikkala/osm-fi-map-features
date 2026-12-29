// The heights and crowns of trees measured from the National Land Survey's laser scanning (laserScanning.ts). A map
// sheet's points are kept as its canopy: how high over the ground the highest one is in each small cell, so the
// measuring can change without fetching the sheets again. Each tree grows over the canopy from its trunk outward, all
// at once, the taller the faster, until they meet, the canopy ends, or it rises again after a valley: another tree
// that is not known. What does not look like the tree known there (felled, planted since, under a larger one's
// branches) stays unmeasured.
import { gunzipSync, gzipSync } from "node:zlib";
import type { CacheOptions } from "./cache.ts";
import { distanceToRing, pointInPolygon, pushTo, type Point, type Polygon } from "./geometry.ts";
import { field, messageOf } from "./json.ts";
import { fetchLaserSheet, GROUND_CLASSES, mapSheet, NOISE_CLASSES, readLaz } from "./laserScanning.ts";
import { ringBox } from "./ortho.ts";

/** A sheet's side (m), and a corner of the sheets' grid in TM35FIN */
const SHEET_M = 3000;
const SHEETS_FROM: Point = [-76000, 6570000];
/** The canopy's cells' side (m): a few points in each of a crown's */
const CELL_M = 1.5;
const CELLS = SHEET_M / CELL_M;
/** A canopy's byte is a height in these steps (m), or UNSEEN where no point fell */
const STEP_M = 0.25;
const UNSEEN = 255;
const HIGHEST = 254;
/** Followed by the sheet, "<sheet>.json" */
const CACHE_PREFIX = "mml-laser-canopy-";
/** Bump when the canopy's computation changes, so cached ones are computed again */
const CACHE_VERSION = 1;

/** The canopy of a crown is over this (m) and this share of the tree's height at its trunk */
const LEAST_CANOPY_M = 2;
const LEAST_CANOPY = 0.2;
/** What is no higher than this (m) over a building's roof is the building */
const ROOF_MARGIN_M = 3;
/** Points this close (m) outside a building's walls are its too (eaves, misalignment) */
const WALL_MARGIN_M = 1;
/** A crown's likely radius: so many meters and this share of the height at the trunk; and how many of those it grows at most */
const RADIUS_M = 1;
const RADIUS_SHARE = 0.25;
const GROWS = 2.5;
/** Canopy rising this much (m, and a share of the height at the trunk) over the lowest on the way there is another tree's */
const VALLEY_M = 3;
const VALLEY = 0.3;
/** A crown of whose rim more than this share was cut by GROWS goes on into trees not known: its width is not told */
const CUT_MOST = 0.35;
/** The least height (m) measured, and between which shares of the known one: a tree grows (GROWN_M more at least) or is cut */
const LEAST_M = 3;
const CUT_DOWN = 0.6;
const GROWN = 1.7;
const GROWN_M = 2;
/** A crown's width against its height: narrower is a piece of one, wider several */
const NARROWEST = 0.12;
const WIDEST = 1.1;

export interface MeasuredTree {
  /** Meters from the ground to the top */
  height: number;
  /** Meters across the crown, when it is told apart */
  crown?: number;
}

export interface TreeToMeasure {
  /** The trunk in TM35FIN */
  at: Point;
  /** The height known (m); measured at any when absent */
  height?: number;
  /** Not measured itself, but other trees' crowns end at its */
  other?: boolean;
}

export interface LaserTreeResult {
  /** By the index of the tree; missing where the points measured none */
  trees: Map<number, MeasuredTree>;
  /** Sheets from the cache, fetched, and those whose fetch failed, their trees left out */
  cached: number;
  fetched: number;
  failed: number;
}

/** A sheet's south-western corner */
function sheetCorner([e, n]: Point): Point {
  const down = (value: number, from: number) => Math.floor((value - from) / SHEET_M) * SHEET_M + from;
  return [down(e, SHEETS_FROM[0]), down(n, SHEETS_FROM[1])];
}

/** Calls visit with the eight cells round one of a square of `side` cells, but those outside it */
function around(k: number, side: number, visit: (k: number, steps: number) => void): void {
  const [x, y] = [k % side, Math.floor(k / side)];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if ((dx !== 0 || dy !== 0) && x + dx >= 0 && x + dx < side && y + dy >= 0 && y + dy < side) {
        visit(k + dy * side + dx, Math.hypot(dx, dy));
      }
    }
  }
}

/** The canopy of a sheet's points: a byte a cell, rows from its corner north */
export async function canopyOf(points: (visit: (e: number, n: number, z: number, cls: number) => void) => Promise<void>, corner: Point): Promise<Uint8Array> {
  const ground = new Float32Array(CELLS * CELLS).fill(NaN);
  const top = new Float32Array(CELLS * CELLS).fill(NaN);
  await points((e, n, z, cls) => {
    const [x, y] = [Math.floor((e - corner[0]) / CELL_M), Math.floor((n - corner[1]) / CELL_M)];
    if (NOISE_CLASSES.has(cls) || x < 0 || y < 0 || x >= CELLS || y >= CELLS) {
      return;
    }
    const k = y * CELLS + x;
    if (GROUND_CLASSES.has(cls) && !(ground[k] <= z)) {
      ground[k] = z;
    }
    if (!(top[k] >= z)) {
      top[k] = z;
    }
  });
  // the ground under what hides it is the nearest seen
  const open: number[] = [];
  ground.forEach((z, k) => {
    if (!Number.isNaN(z)) {
      open.push(k);
    }
  });
  for (let at = 0; at < open.length; at++) {
    around(open[at], CELLS, (k) => {
      if (Number.isNaN(ground[k])) {
        ground[k] = ground[open[at]];
        open.push(k);
      }
    });
  }
  return Uint8Array.from(top, (z, k) => (Number.isNaN(z) || Number.isNaN(ground[k]) ? UNSEEN : Math.max(0, Math.min(HIGHEST, Math.round((z - ground[k]) / STEP_M)))));
}

/** The canopies of the sheets by their names, cached; those without a scanning empty, and those that failed missing */
async function canopies(
  sheets: Map<string, Point>,
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
  result: LaserTreeResult,
): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>();
  const toFetch: [string, Point][] = [];
  for (const [sheet, corner] of [...sheets].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = `${CACHE_PREFIX}${sheet}.json`;
    const text = options.refresh ? undefined : await options.cache.get(key);
    const json: unknown = text === undefined ? undefined : JSON.parse(text);
    const cells = field(json, "cells");
    if (field(json, "version") === CACHE_VERSION && typeof cells === "string") {
      found.set(sheet, new Uint8Array(gunzipSync(Buffer.from(cells, "base64"))));
      result.cached++;
    } else {
      toFetch.push([sheet, corner]);
    }
  }
  if (toFetch.length > 0) {
    options.log?.(`the laser scanning for the trees: ${sheets.size} sheets, ${result.cached} cached, ${toFetch.length} to fetch`);
  }
  for (const [i, [sheet, corner]] of toFetch.entries()) {
    try {
      options.log?.(`fetching the laser scanning of sheet ${sheet} for its trees (${i + 1} of ${toFetch.length})`);
      const bytes = await fetchLaserSheet(sheet, options.apiKey);
      const canopy = bytes ? await canopyOf((visit) => readLaz(bytes, visit), corner) : new Uint8Array(CELLS * CELLS).fill(UNSEEN);
      await options.cache.put(`${CACHE_PREFIX}${sheet}.json`, JSON.stringify({ version: CACHE_VERSION, cells: gzipSync(canopy, { level: 9 }).toString("base64") }));
      found.set(sheet, canopy);
      result.fetched++;
    } catch (err) {
      result.failed++;
      options.log?.(`the laser scanning of sheet ${sheet} failed, its trees left out: ${messageOf(err)}`);
    }
  }
  return found;
}

/** Entries taken out the least first */
class Queue<T> {
  readonly #entries: { cost: number; value: T }[] = [];

  push(cost: number, value: T): void {
    const heap = this.#entries;
    const entry = { cost, value };
    let k = heap.push(entry) - 1;
    for (let up = (k - 1) >> 1; k > 0 && heap[up].cost > cost; k = up, up = (k - 1) >> 1) {
      heap[k] = heap[up];
    }
    heap[k] = entry;
  }

  pop(): { cost: number; value: T } | undefined {
    const heap = this.#entries;
    const least = heap[0];
    const last = heap.pop();
    if (last && heap.length > 0) {
      let k = 0;
      for (let down = 1; down < heap.length; down = 2 * k + 1) {
        down += down + 1 < heap.length && heap[down + 1].cost < heap[down].cost ? 1 : 0;
        if (heap[down].cost >= last.cost) {
          break;
        }
        heap[k] = heap[down];
        k = down;
      }
      heap[k] = last;
    }
    return least;
  }
}

/** A cell by how many it is east and north, as one number */
const WIDTH = 2 ** 22;
const cellOf = ([e, n]: Point) => Math.floor((n - SHEETS_FROM[1]) / CELL_M) * WIDTH + Math.floor((e - SHEETS_FROM[0]) / CELL_M);
const middleOf = (cell: number): Point => [((cell % WIDTH) + 0.5) * CELL_M + SHEETS_FROM[0], (Math.floor(cell / WIDTH) + 0.5) * CELL_M + SHEETS_FROM[1]];
const NEXT = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => ({ by: dy * WIDTH + dx, steps: Math.hypot(dx, dy) }))).filter(({ steps }) => steps > 0);

/** The trees measured from the canopy: its height (m) in a cell, undefined where no point fell */
export function measureCrowns(trees: readonly TreeToMeasure[], canopyAt: (cell: Point) => number | undefined): Map<number, MeasuredTree> {
  const heights = new Map<number, number | undefined>();
  const heightAt = (cell: number) => {
    if (!heights.has(cell)) {
      heights.set(cell, canopyAt(middleOf(cell)));
    }
    return heights.get(cell);
  };
  // the highest in and round a cell: the crowns' tops without the gaps the points went through
  const smooth = new Map<number, number>();
  const smoothAt = (cell: number) => {
    let height = smooth.get(cell);
    if (height === undefined) {
      height = Math.max(heightAt(cell) ?? 0, ...NEXT.map(({ by }) => heightAt(cell + by) ?? 0));
      smooth.set(cell, height);
    }
    return height;
  };
  const crowns = trees.map(({ at }) => {
    const over = smoothAt(cellOf(at));
    return { over, least: Math.max(LEAST_CANOPY_M, LEAST_CANOPY * over), rise: Math.max(VALLEY_M, VALLEY * over), radius: RADIUS_M + RADIUS_SHARE * over, cells: new Array<number>(), cut: 0 };
  });
  const queue = new Queue<{ cell: number; tree: number; lowest: number }>();
  crowns.forEach(({ over }, tree) => {
    if (over >= LEAST_CANOPY_M) {
      queue.push(0, { cell: cellOf(trees[tree].at), tree, lowest: over });
    }
  });
  const owner = new Map<number, number>();
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { cell, tree, lowest } = next.value;
    if (owner.has(cell)) {
      continue;
    }
    owner.set(cell, tree);
    const crown = crowns[tree];
    crown.cells.push(cell);
    for (const { by, steps } of NEXT) {
      const to = cell + by;
      const height = smoothAt(to);
      if (owner.has(to) || (heightAt(to) ?? height) < crown.least || height > lowest + crown.rise) {
        continue;
      }
      const cost = next.cost + (steps * CELL_M) / crown.radius;
      if (cost > GROWS) {
        crown.cut++;
      } else {
        queue.push(cost, { cell: to, tree, lowest: Math.min(lowest, height) });
      }
    }
  }
  const measured = new Map<number, MeasuredTree>();
  crowns.forEach(({ cells, cut }, k) => {
    const { height: known, other } = trees[k];
    const height = cells.reduce((most, cell) => Math.max(most, heightAt(cell) ?? 0), 0);
    if (other || height < LEAST_M || (known !== undefined && (height < CUT_DOWN * known || height > GROWN * known + GROWN_M))) {
      return;
    }
    const rim = cells.filter((cell) => NEXT.some(({ by }) => owner.get(cell + by) !== k)).length;
    const crown = 2 * Math.sqrt((cells.length * CELL_M ** 2) / Math.PI);
    // a cell on the rim has about three beyond it
    const told = cut <= CUT_MOST * rim * 3 && crown >= NARROWEST * height;
    const round = (value: number) => Math.round(value * 10) / 10;
    measured.set(k, { height: round(height), ...(told && { crown: round(Math.min(crown, WIDEST * height)) }) });
  });
  return measured;
}

/** How high (m) the buildings reach in the canopy's cells, of those near a tree */
function roofsNear(trees: readonly TreeToMeasure[], buildings: readonly { outline: Polygon; height: number }[], reach: number): Map<number, number> {
  const squares = new Set<string>();
  const square = (value: number) => Math.floor(value / reach);
  for (const { at: [e, n] } of trees) {
    for (let k = 0; k < 9; k++) {
      squares.add(`${square(e) + (k % 3) - 1}_${square(n) + Math.floor(k / 3) - 1}`);
    }
  }
  const roofs = new Map<number, number>();
  for (const { outline, height } of buildings) {
    const box = ringBox(outline.outer);
    for (let n = box.minN - CELL_M; n <= box.maxN + CELL_M; n += CELL_M) {
      for (let e = box.minE - CELL_M; e <= box.maxE + CELL_M; e += CELL_M) {
        if (!squares.has(`${square(e)}_${square(n)}`)) {
          continue;
        }
        const cell = cellOf([e, n]);
        const middle = middleOf(cell);
        if ((roofs.get(cell) ?? 0) < height && (pointInPolygon(middle, outline) || distanceToRing(middle, outline.outer) <= WALL_MARGIN_M)) {
          roofs.set(cell, height);
        }
      }
    }
  }
  return roofs;
}

/** How far (m) from its trunk a tree's crown may reach: a sheet or a building farther off tells nothing of it */
const REACH_M = 30;

/** The trees' heights and crowns, off the buildings (in TM35FIN, their heights over the ground) */
export async function fetchLaserTrees(
  trees: readonly TreeToMeasure[],
  buildings: readonly { outline: Polygon; height: number }[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<LaserTreeResult> {
  const result: LaserTreeResult = { trees: new Map(), cached: 0, fetched: 0, failed: 0 };
  const sheets = new Map<string, Point>();
  const sheetsOf = new Map<string, number[]>();
  trees.forEach(({ at: [e, n], other }, index) => {
    if (other) {
      return;
    }
    for (const de of [-REACH_M, REACH_M]) {
      for (const dn of [-REACH_M, REACH_M]) {
        const sheet = mapSheet(e + de, n + dn);
        sheets.set(sheet, sheetCorner([e + de, n + dn]));
        pushTo(sheetsOf, sheet, index);
      }
    }
  });
  const found = await canopies(sheets, options, result);
  const byCorner = new Map([...found].map(([sheet, canopy]) => [String(sheets.get(sheet)), canopy]));
  const roofs = roofsNear(trees, buildings, REACH_M);
  const measured = measureCrowns(trees, (cell) => {
    const corner = sheetCorner(cell);
    const [x, y] = [Math.floor((cell[0] - corner[0]) / CELL_M), Math.floor((cell[1] - corner[1]) / CELL_M)];
    const byte = byCorner.get(String(corner))?.[y * CELLS + x] ?? UNSEEN;
    const roof = roofs.get(cellOf(cell));
    return byte === UNSEEN ? undefined : roof !== undefined && byte * STEP_M < roof + ROOF_MARGIN_M ? 0 : byte * STEP_M;
  });
  const lacking = new Set([...sheets.keys()].filter((sheet) => !found.has(sheet)).flatMap((sheet) => sheetsOf.get(sheet) ?? []));
  result.trees = new Map([...measured].filter(([index]) => !lacking.has(index)));
  return result;
}
