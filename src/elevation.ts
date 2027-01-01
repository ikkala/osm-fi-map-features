// The National Land Survey's 2 m elevation model: bare ground, meters above sea level (N2000), in ETRS-TM35FIN
import proj4 from "proj4";
import { requestKey, type CacheOptions } from "./cache.ts";
import type { GeoPoint } from "./projection.ts";
import { firstOf } from "./sequences.ts";

export const ELEVATION_ATTRIBUTION = "Elevation model © Maanmittauslaitos (CC BY 4.0)";

const WCS_URL = "https://avoin-karttakuva.maanmittauslaitos.fi/ortokuvat-ja-korkeusmallit/wcs/v2";
const COVERAGE = "korkeusmalli_2m";
const CELL_SIZE_M = 2;
/** The WCS gives at most this a side at once (5000 pixels) */
const MAX_SIDE_M = 10_000;
/** A larger area is fetched in pieces of at most this a side */
const PIECE_M = 9_000;

/** ETRS-TM35FIN (EPSG:3067) */
const TM35FIN = "+proj=utm +zone=35 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs";
const toTm = proj4("WGS84", TM35FIN);

export function toTm35fin(point: GeoPoint): [easting: number, northing: number] {
  const [e, n] = toTm.forward([point.longitude, point.latitude]);
  return [e, n];
}

export interface TmBox {
  minE: number;
  minN: number;
  maxE: number;
  maxN: number;
}

/** Heights in meters, row by row; row 0 is the northernmost */
export interface ElevationGrid {
  /** TM35FIN easting of the west edge of the first column */
  west: number;
  /** TM35FIN northing of the south edge of the last row */
  south: number;
  cellSize: number;
  cols: number;
  rows: number;
  values: Float32Array;
  noData: number | undefined;
}

/** An Esri ASCII grid, the WCS's "text/plain" */
export function parseAsciiGrid(text: string): ElevationGrid {
  const header = new Map<string, number>();
  let pos = 0;
  for (;;) {
    const end = text.indexOf("\n", pos);
    const line = text.slice(pos, end < 0 ? text.length : end).trim();
    const [, key, value] = /^([A-Za-z_]+)\s+(\S+)$/.exec(line) ?? [];
    if (key === undefined) {
      break;
    }
    header.set(key.toLowerCase(), Number(value));
    pos = end < 0 ? text.length : end + 1;
  }
  const cols = header.get("ncols");
  const rows = header.get("nrows");
  const cellSize = header.get("cellsize");
  if (!cols || !rows || !cellSize) {
    throw new Error(`not an ASCII grid: ${text.slice(0, 200)}`);
  }
  const corner = (axis: "x" | "y") => {
    const centre = header.get(`${axis}llcenter`);
    return header.get(`${axis}llcorner`) ?? (centre === undefined ? undefined : centre - cellSize / 2);
  };
  const west = corner("x");
  const south = corner("y");
  if (west === undefined || south === undefined) {
    throw new Error(`ASCII grid without its lower left corner: ${text.slice(0, 200)}`);
  }
  const values = new Float32Array(cols * rows);
  let count = 0;
  // read in place, tens of millions of them: a plain decimal's digits over its power of ten is the double Number()
  // gives, both rounded once from the exact value
  for (let i = pos; i < text.length; ) {
    if (text.charCodeAt(i) <= 32) {
      i++;
      continue;
    }
    const start = i;
    const negative = text.charCodeAt(i) === 45;
    let digits = 0;
    let mantissa = 0;
    let scale = 1;
    let dot = false;
    let plain = true;
    for (i += negative ? 1 : 0; i < text.length && text.charCodeAt(i) > 32; i++) {
      const c = text.charCodeAt(i);
      if (c >= 48 && c <= 57) {
        mantissa = mantissa * 10 + (c - 48);
        digits++;
        scale *= dot ? 10 : 1;
      } else if (c === 46 && !dot) {
        dot = true;
      } else {
        plain = false;
      }
    }
    const exact = plain && digits > 0 && digits <= 15;
    values[count++] = exact ? (negative ? -mantissa : mantissa) / scale : Number(text.slice(start, i));
  }
  if (count !== cols * rows) {
    throw new Error(`ASCII grid has ${count} values, expected ${cols} x ${rows}`);
  }
  return { west, south, cellSize, cols, rows, values, noData: header.get("nodata_value") };
}

/** The height at a TM35FIN point, undefined off the grid and beside a cell without data */
export function sampleElevation(grid: ElevationGrid, e: number, n: number): number | undefined {
  // whole numbers at the cells' centres
  const fc = (e - grid.west) / grid.cellSize - 0.5;
  const fr = (grid.south + grid.rows * grid.cellSize - n) / grid.cellSize - 0.5;
  if (fc < -0.5 || fr < -0.5 || fc > grid.cols - 0.5 || fr > grid.rows - 0.5) {
    return undefined;
  }
  const c0 = Math.min(Math.max(Math.floor(fc), 0), grid.cols - 2);
  const r0 = Math.min(Math.max(Math.floor(fr), 0), grid.rows - 2);
  const tc = Math.min(Math.max(fc - c0, 0), 1);
  const tr = Math.min(Math.max(fr - r0, 0), 1);
  const i = r0 * grid.cols + c0;
  const [northWest, northEast] = [grid.values[i], grid.values[i + 1]];
  const [southWest, southEast] = [grid.values[i + grid.cols], grid.values[i + grid.cols + 1]];
  const { noData } = grid;
  if (!measured(northWest, noData) || !measured(northEast, noData) || !measured(southWest, noData) || !measured(southEast, noData)) {
    return undefined;
  }
  const top = northWest + (northEast - northWest) * tc;
  const bottom = southWest + (southEast - southWest) * tc;
  return top + (bottom - top) * tr;
}

function measured(height: number | undefined, noData: number | undefined): height is number {
  return height !== undefined && height !== noData && Number.isFinite(height);
}

/** Prefers a grid with cell centres all around the point: at an edge the height differs between grids */
export function elevationAt(grids: ElevationGrid[]): (e: number, n: number) => number | undefined {
  const first = firstOf(grids);
  if (grids.length === 1) {
    return (e, n) => sampleElevation(first, e, n);
  }
  // neighbouring points are mostly in the same grid
  let last = first;
  const within = (grid: ElevationGrid, e: number, n: number) => (betweenCellCentres(grid, e, n) ? sampleElevation(grid, e, n) : undefined);
  return (e, n) => {
    const height = within(last, e, n);
    if (height !== undefined) {
      return height;
    }
    for (const grid of grids) {
      const height = within(grid, e, n);
      if (height !== undefined) {
        last = grid;
        return height;
      }
    }
    for (const grid of grids) {
      const height = sampleElevation(grid, e, n);
      if (height !== undefined) {
        return height;
      }
    }
    return undefined;
  };
}

function betweenCellCentres(grid: ElevationGrid, e: number, n: number): boolean {
  const fc = (e - grid.west) / grid.cellSize - 0.5;
  const fr = (grid.south + grid.rows * grid.cellSize - n) / grid.cellSize - 0.5;
  return fc >= 0 && fr >= 0 && fc <= grid.cols - 1 && fr <= grid.rows - 1;
}

export interface ElevationFetchOptions extends CacheOptions {
  apiKey: string;
}

export async function fetchElevation(box: TmBox, options: ElevationFetchOptions): Promise<{ grid: ElevationGrid; cached: boolean }> {
  const snapped = {
    minE: Math.floor(box.minE / CELL_SIZE_M) * CELL_SIZE_M,
    minN: Math.floor(box.minN / CELL_SIZE_M) * CELL_SIZE_M,
    maxE: Math.ceil(box.maxE / CELL_SIZE_M) * CELL_SIZE_M,
    maxN: Math.ceil(box.maxN / CELL_SIZE_M) * CELL_SIZE_M,
  };
  if (snapped.maxE - snapped.minE <= MAX_SIDE_M && snapped.maxN - snapped.minN <= MAX_SIDE_M) {
    return fetchPiece(snapped, options);
  }
  const pieces: ElevationGrid[] = [];
  let cached = true;
  for (let minE = snapped.minE; minE < snapped.maxE; minE += PIECE_M) {
    for (let minN = snapped.minN; minN < snapped.maxN; minN += PIECE_M) {
      const piece = await fetchPiece({ minE, minN, maxE: Math.min(minE + PIECE_M, snapped.maxE), maxN: Math.min(minN + PIECE_M, snapped.maxN) }, options);
      pieces.push(piece.grid);
      cached &&= piece.cached;
    }
  }
  return { grid: mergeGrids(snapped, CELL_SIZE_M, pieces), cached };
}

/** Missing cells are NaN */
export function mergeGrids(box: TmBox, cellSize: number, parts: ElevationGrid[]): ElevationGrid {
  const cols = Math.round((box.maxE - box.minE) / cellSize);
  const rows = Math.round((box.maxN - box.minN) / cellSize);
  const values = new Float32Array(cols * rows).fill(Number.NaN);
  for (const part of parts) {
    const colOffset = Math.round((part.west - box.minE) / part.cellSize);
    const rowOffset = Math.round((box.maxN - (part.south + part.rows * part.cellSize)) / part.cellSize);
    for (let r = 0; r < part.rows; r++) {
      const row = r + rowOffset;
      if (row < 0 || row >= rows) {
        continue;
      }
      for (let c = 0; c < part.cols; c++) {
        const col = c + colOffset;
        const value = part.values[r * part.cols + c];
        if (col >= 0 && col < cols && value !== undefined && value !== part.noData) {
          values[row * cols + col] = value;
        }
      }
    }
  }
  return { west: box.minE, south: box.minN, cellSize, cols, rows, values, noData: undefined };
}

async function fetchPiece(snapped: TmBox, options: ElevationFetchOptions): Promise<{ grid: ElevationGrid; cached: boolean }> {
  const query = new URLSearchParams({
    service: "WCS",
    version: "2.0.1",
    request: "GetCoverage",
    CoverageID: COVERAGE,
    format: "text/plain",
  });
  const url = `${WCS_URL}?${query}&SUBSET=E(${snapped.minE},${snapped.maxE})&SUBSET=N(${snapped.minN},${snapped.maxN})`;
  const cacheKey = requestKey("mml-elevation", url, "asc");
  const cachedText = options.refresh ? undefined : await options.cache.get(cacheKey);
  if (cachedText !== undefined) {
    return { grid: parseAsciiGrid(cachedText), cached: true };
  }
  const res = await fetch(url, {
    // Basic Auth with the key as the user name keeps it out of URLs that end up in logs
    headers: { authorization: `Basic ${Buffer.from(`${options.apiKey}:`).toString("base64")}` },
  });
  const text = await res.text();
  if (!res.ok || !res.headers.get("content-type")?.startsWith("text/plain")) {
    throw new Error(`elevation model request failed (${res.status}): ${text.slice(0, 500)}`);
  }
  const grid = parseAsciiGrid(text);
  await options.cache.put(cacheKey, text);
  return { grid, cached: false };
}
