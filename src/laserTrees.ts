import { gunzipSync, gzipSync } from "node:zlib";
import type { CacheOptions } from "./cache.ts";
import { distanceToRing, pointInPolygon, pushTo, type Point, type Polygon } from "./geometry.ts";
import { field, messageOf } from "./json.ts";
import { fetchLaserSheet, GROUND_CLASSES, mapSheet, NOISE_CLASSES, readLaz } from "./laserScanning.ts";
import { ringBox } from "./ortho.ts";
import { present } from "./sequences.ts";

const SHEET_M = 3000;
const SHEET_GRID_CORNER: Point = [-76000, 6570000];
/** Wide enough for a few points in each of a crown's cells */
const CELL_M = 1.5;
const CELLS = SHEET_M / CELL_M;
const CANOPY_STEP_M = 0.25;
const UNSEEN = 255;
const HIGHEST = 254;
const CACHE_PREFIX = "mml-laser-canopy-";
/** Bump when the canopy's computation changes; the trees are measured from the cached canopies, and need none */
const CACHE_VERSION = 1;

const LEAST_CANOPY_M = 2;
const LEAST_CANOPY_SHARE = 0.2;
const ROOF_MARGIN_M = 3;
/** For the eaves, and outlines a little misaligned */
const WALL_MARGIN_M = 1;
const LIKELY_RADIUS_M = 1;
const LIKELY_RADIUS_SHARE = 0.25;
const MOST_LIKELY_RADII_GROWN = 2.5;
/** Canopy rising more over the lowest on the way there is another tree's */
const VALLEY_M = 3;
const VALLEY_SHARE = 0.3;
/** A crown with more of its rim cut short goes on into trees not known: its width is not told */
const MOST_CUT_SHARE = 0.35;
const LEAST_HEIGHT_M = 3;
/** A tree grows or is cut, but outside these it is another one */
const LEAST_SHARE_OF_KNOWN = 0.6;
const MOST_SHARE_OF_KNOWN = 1.7;
const MOST_OVER_SHARE_M = 2;
/** Of a crown: narrower is a piece of one, wider several */
const LEAST_WIDTH_TO_HEIGHT = 0.12;
const MOST_WIDTH_TO_HEIGHT = 1.1;

export interface MeasuredTree {
  height: number;
  /** Its width; missing when it is not told apart from the others */
  crown?: number;
}

export interface TreeToMeasure {
  /** The trunk in TM35FIN */
  at: Point;
  /** As known before; without it a tree of any height is measured */
  height?: number;
  /** Not measured itself, but other trees' crowns end at its */
  neighbourOnly?: boolean;
}

export interface LaserTreeResult {
  /** By the index of the tree; one the points do not tell is missing */
  trees: Map<number, MeasuredTree>;
  cachedSheets: number;
  fetchedSheets: number;
  failedSheets: number;
}

function sheetCorner([e, n]: Point): Point {
  const down = (value: number, from: number) => Math.floor((value - from) / SHEET_M) * SHEET_M + from;
  return [down(e, SHEET_GRID_CORNER[0]), down(n, SHEET_GRID_CORNER[1])];
}

function visitNeighbours(k: number, side: number, visit: (k: number) => void): void {
  const [x, y] = [k % side, Math.floor(k / side)];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if ((dx !== 0 || dy !== 0) && x + dx >= 0 && x + dx < side && y + dy >= 0 && y + dy < side) {
        visit(k + dy * side + dx);
      }
    }
  }
}

/** How high over the ground the highest point is in each cell, in CANOPY_STEP_M; rows from the corner north */
export async function canopyOf(points: (visit: (e: number, n: number, z: number, cls: number) => void) => Promise<void>, corner: Point): Promise<Uint8Array> {
  const ground = new Float32Array(CELLS * CELLS).fill(NaN);
  const top = new Float32Array(CELLS * CELLS).fill(NaN);
  await points((e, n, z, cls) => {
    const [x, y] = [Math.floor((e - corner[0]) / CELL_M), Math.floor((n - corner[1]) / CELL_M)];
    if (NOISE_CLASSES.has(cls) || x < 0 || y < 0 || x >= CELLS || y >= CELLS) {
      return;
    }
    const k = y * CELLS + x;
    if (GROUND_CLASSES.has(cls) && !(present(ground[k]) <= z)) {
      ground[k] = z;
    }
    if (!(present(top[k]) >= z)) {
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
  for (const seen of open) {
    const height = present(ground[seen]);
    visitNeighbours(seen, CELLS, (k) => {
      if (Number.isNaN(ground[k])) {
        ground[k] = height;
        open.push(k);
      }
    });
  }
  return Uint8Array.from(top, (z, k) => {
    const groundHeight = present(ground[k]);
    return Number.isNaN(z) || Number.isNaN(groundHeight) ? UNSEEN : Math.max(0, Math.min(HIGHEST, Math.round((z - groundHeight) / CANOPY_STEP_M)));
  });
}

/** By the sheet's name: one without a scanning is all UNSEEN, one that failed missing */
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
      result.cachedSheets++;
    } else {
      toFetch.push([sheet, corner]);
    }
  }
  if (toFetch.length > 0) {
    options.log?.(`the laser scanning for the trees: ${sheets.size} sheets, ${result.cachedSheets} cached, ${toFetch.length} to fetch`);
  }
  for (const [i, [sheet, corner]] of toFetch.entries()) {
    try {
      options.log?.(`fetching the laser scanning of sheet ${sheet} for its trees (${i + 1} of ${toFetch.length})`);
      const bytes = await fetchLaserSheet(sheet, options.apiKey);
      const canopy = bytes ? await canopyOf((visit) => readLaz(bytes, visit), corner) : new Uint8Array(CELLS * CELLS).fill(UNSEEN);
      await options.cache.put(`${CACHE_PREFIX}${sheet}.json`, JSON.stringify({ version: CACHE_VERSION, cells: gzipSync(canopy, { level: 9 }).toString("base64") }));
      found.set(sheet, canopy);
      result.fetchedSheets++;
    } catch (err) {
      result.failedSheets++;
      options.log?.(`the laser scanning of sheet ${sheet} failed, its trees left out: ${messageOf(err)}`);
    }
  }
  return found;
}

class LeastCostQueue<T> {
  readonly #entries: { cost: number; value: T }[] = [];

  push(cost: number, value: T): void {
    const heap = this.#entries;
    const entry = { cost, value };
    let k = heap.push(entry) - 1;
    while (k > 0) {
      const up = (k - 1) >> 1;
      const above = present(heap[up]);
      if (!(above.cost > cost)) {
        break;
      }
      heap[k] = above;
      k = up;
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
        const left = present(heap[down]);
        const right = heap[down + 1];
        const lesser = right && right.cost < left.cost ? right : left;
        if (lesser.cost >= last.cost) {
          break;
        }
        heap[k] = lesser;
        k = lesser === left ? down : down + 1;
      }
      heap[k] = last;
    }
    return least;
  }
}

const CELLS_IN_ROW = 2 ** 22;
const cellOf = ([e, n]: Point) => Math.floor((n - SHEET_GRID_CORNER[1]) / CELL_M) * CELLS_IN_ROW + Math.floor((e - SHEET_GRID_CORNER[0]) / CELL_M);
const middleOf = (cell: number): Point => [((cell % CELLS_IN_ROW) + 0.5) * CELL_M + SHEET_GRID_CORNER[0], (Math.floor(cell / CELLS_IN_ROW) + 0.5) * CELL_M + SHEET_GRID_CORNER[1]];
const NEXT = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => ({ by: dy * CELLS_IN_ROW + dx, steps: Math.hypot(dx, dy) }))).filter(({ steps }) => steps > 0);

/**
 * Each tree grows over the canopy from its trunk outward, all at once, the taller the faster, until they meet, the
 * canopy ends, or it rises again after a valley: another tree, not known
 */
export function measureCrowns(trees: readonly TreeToMeasure[], canopyAt: (cell: Point) => number | undefined): Map<number, MeasuredTree> {
  const heights = new Map<number, number | undefined>();
  const heightAt = (cell: number) => {
    if (!heights.has(cell)) {
      heights.set(cell, canopyAt(middleOf(cell)));
    }
    return heights.get(cell);
  };
  // the highest in and round a cell: some points go through the gaps in a crown
  const smooth = new Map<number, number>();
  const smoothAt = (cell: number) => {
    let height = smooth.get(cell);
    if (height === undefined) {
      height = Math.max(heightAt(cell) ?? 0, ...NEXT.map(({ by }) => heightAt(cell + by) ?? 0));
      smooth.set(cell, height);
    }
    return height;
  };
  const crowns = trees.map(({ at, height: known, neighbourOnly }) => {
    const trunk = cellOf(at);
    const over = smoothAt(trunk);
    return { trunk, known, neighbourOnly, over, least: Math.max(LEAST_CANOPY_M, LEAST_CANOPY_SHARE * over), rise: Math.max(VALLEY_M, VALLEY_SHARE * over), likelyRadius: LIKELY_RADIUS_M + LIKELY_RADIUS_SHARE * over, cells: new Array<number>(), cut: 0 };
  });
  const queue = new LeastCostQueue<{ cell: number; tree: number; lowest: number }>();
  crowns.forEach(({ trunk, over }, tree) => {
    if (over >= LEAST_CANOPY_M) {
      queue.push(0, { cell: trunk, tree, lowest: over });
    }
  });
  const owner = new Map<number, number>();
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { cell, tree, lowest } = next.value;
    if (owner.has(cell)) {
      continue;
    }
    owner.set(cell, tree);
    const crown = present(crowns[tree]);
    crown.cells.push(cell);
    for (const { by, steps } of NEXT) {
      const to = cell + by;
      const height = smoothAt(to);
      if (owner.has(to) || (heightAt(to) ?? height) < crown.least || height > lowest + crown.rise) {
        continue;
      }
      const cost = next.cost + (steps * CELL_M) / crown.likelyRadius;
      if (cost > MOST_LIKELY_RADII_GROWN) {
        crown.cut++;
      } else {
        queue.push(cost, { cell: to, tree, lowest: Math.min(lowest, height) });
      }
    }
  }
  const measured = new Map<number, MeasuredTree>();
  crowns.forEach(({ cells, cut, known, neighbourOnly }, k) => {
    const height = cells.reduce((most, cell) => Math.max(most, heightAt(cell) ?? 0), 0);
    if (neighbourOnly || height < LEAST_HEIGHT_M || (known !== undefined && (height < LEAST_SHARE_OF_KNOWN * known || height > MOST_SHARE_OF_KNOWN * known + MOST_OVER_SHARE_M))) {
      return;
    }
    const rim = cells.filter((cell) => NEXT.some(({ by }) => owner.get(cell + by) !== k)).length;
    const crown = 2 * Math.sqrt((cells.length * CELL_M ** 2) / Math.PI);
    // a cell on the rim has about three beyond it
    const told = cut <= MOST_CUT_SHARE * rim * 3 && crown >= LEAST_WIDTH_TO_HEIGHT * height;
    const round = (value: number) => Math.round(value * 10) / 10;
    measured.set(k, { height: round(height), ...(told && { crown: round(Math.min(crown, MOST_WIDTH_TO_HEIGHT * height)) }) });
  });
  return measured;
}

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

const CROWN_REACH_M = 30;

/** The buildings' outlines in TM35FIN, their heights over the ground */
export async function fetchLaserTrees(
  trees: readonly TreeToMeasure[],
  buildings: readonly { outline: Polygon; height: number }[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<LaserTreeResult> {
  const result: LaserTreeResult = { trees: new Map(), cachedSheets: 0, fetchedSheets: 0, failedSheets: 0 };
  const sheets = new Map<string, Point>();
  const sheetsOf = new Map<string, number[]>();
  trees.forEach(({ at: [e, n], neighbourOnly }, index) => {
    if (neighbourOnly) {
      return;
    }
    for (const de of [-CROWN_REACH_M, CROWN_REACH_M]) {
      for (const dn of [-CROWN_REACH_M, CROWN_REACH_M]) {
        const sheet = mapSheet(e + de, n + dn);
        sheets.set(sheet, sheetCorner([e + de, n + dn]));
        pushTo(sheetsOf, sheet, index);
      }
    }
  });
  const found = await canopies(sheets, options, result);
  const byCorner = new Map([...found].map(([sheet, canopy]) => [String(sheets.get(sheet)), canopy]));
  const roofs = roofsNear(trees, buildings, CROWN_REACH_M);
  const measured = measureCrowns(trees, (cell) => {
    const corner = sheetCorner(cell);
    const [x, y] = [Math.floor((cell[0] - corner[0]) / CELL_M), Math.floor((cell[1] - corner[1]) / CELL_M)];
    const byte = byCorner.get(String(corner))?.[y * CELLS + x] ?? UNSEEN;
    const roof = roofs.get(cellOf(cell));
    // 0 over a roof, where a crown ends; undefined, where no point fell, lets it grow on
    return byte === UNSEEN ? undefined : roof !== undefined && byte * CANOPY_STEP_M < roof + ROOF_MARGIN_M ? 0 : byte * CANOPY_STEP_M;
  });
  const lacking = new Set([...sheets.keys()].filter((sheet) => !found.has(sheet)).flatMap((sheet) => sheetsOf.get(sheet) ?? []));
  result.trees = new Map([...measured].filter(([index]) => !lacking.has(index)));
  return result;
}
