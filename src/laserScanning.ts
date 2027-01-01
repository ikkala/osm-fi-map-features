import type { CacheOptions } from "./cache.ts";
import { distanceToRing, pointInPolygon, pushTo, type Point, type Polygon } from "./geometry.ts";
import { field, isObject, items, messageOf, optionalNumber, optionalString } from "./json.ts";
import { fitGambrel, GAMBREL_REACH_M, type GambrelFit } from "./gambrelRoofs.ts";
import { chooseRoofShape, fitRoofShapes, type LaserRoofShape, type RoofFit } from "./laserRoofShapes.ts";
import type { RoofShape } from "./osm.ts";
import { outlineKey, ringBox } from "./ortho.ts";
import type { TmBox } from "./elevation.ts";
import { itemAt } from "./sequences.ts";

export const LASER_ATTRIBUTION = "Laser scanning © Maanmittauslaitos (CC BY 4.0)";

const PROCESS_URL = "https://avoin-paikkatieto.maanmittauslaitos.fi/tiedostopalvelu/ogcproc/v1/processes/laserkeilausaineisto_05_karttalehti";
const JOB_POLL_MS = 2000;
const JOB_POLLS = 300;
/** Points nearer the edges may be the walls', the eaves', or off a misaligned outline */
const EDGE_MARGIN_M = 1;
const MIN_POINTS = 8;
/** With more of the points on the ground, the building is newer than the scanning */
const MIN_ABOVE_SHARE = 0.8;
/** Not all: a chimney or a lantern stands on a small part of a roof */
const ROOF_HEIGHT_QUANTILE = 0.98;
const LAS_CLASSES = { ground: 2, lowNoise: 7, water: 9, highNoise: 18 };
export const GROUND_CLASSES = new Set([LAS_CLASSES.ground, LAS_CLASSES.water]);
export const NOISE_CLASSES = new Set([LAS_CLASSES.lowNoise, LAS_CLASSES.highNoise]);
const CELL_M = 25;
const CACHE_PREFIX = "mml-laser-roofs-";
/** Bump when the roofs' or the fits' computation changes; the shape is chosen from the cached fits, and needs none */
const CACHE_VERSION = 5;

const SHEET_ROWS = "KLMNPQRSTUVWX";

/**
 * The 1:5000 map sheet of ETRS-TM35FIN's division a point is in, such as M4212G1: a 1:200 000 sheet of 192 x 96 km
 * (its row and column), halved three times (1 south-west, 2 north-west, 3 south-east, 4 north-east), a 1:10 000
 * sheet of 6 x 6 km in columns of two from the west (A to H), and its quarter.
 */
export function mapSheet(e: number, n: number): string {
  const column = Math.floor((e + 76000) / 192000) + 2;
  const row = Math.floor((n - 6570000) / 96000);
  if (row < 0 || row >= SHEET_ROWS.length || column < 2) {
    throw new Error(`no map sheet at ${e} E, ${n} N`);
  }
  let name = `${SHEET_ROWS[row]}${column}`;
  let minE = (column - 2) * 192000 - 76000;
  let minN = 6570000 + row * 96000;
  const quarter = (width: number, height: number) => {
    const east = e >= minE + width;
    const north = n >= minN + height;
    minE += east ? width : 0;
    minN += north ? height : 0;
    return 1 + (east ? 2 : 0) + (north ? 1 : 0);
  };
  for (const [width, height] of [[96000, 48000], [48000, 24000], [24000, 12000]] as const) {
    name += quarter(width, height);
  }
  const c = Math.floor((e - minE) / 6000);
  const r = Math.floor((n - minN) / 6000);
  name += "ABCDEFGH"[c * 2 + r];
  minE += c * 6000;
  minN += r * 6000;
  return name + quarter(3000, 3000);
}

export function roofOf(above: number[], groundCount: number): number | undefined {
  if (above.length < MIN_POINTS || above.length < MIN_ABOVE_SHARE * (above.length + groundCount)) {
    return undefined;
  }
  const sorted = [...above].sort((a, b) => a - b);
  return sorted[Math.floor(ROOF_HEIGHT_QUANTILE * (sorted.length - 1))];
}

/** Made once: each one adds listeners of its own to the process */
let decoder: ReturnType<typeof makeDecoder> | undefined;

async function makeDecoder() {
  const { createLazPerf } = await import("laz-perf");
  return createLazPerf();
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export async function readLaz(bytes: Uint8Array, visit: (easting: number, northing: number, height: number, lasClass: number) => void): Promise<void> {
  const header = viewOf(bytes);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "LASF") {
    throw new Error(`not a LAS file: ${new TextDecoder().decode(bytes.subarray(0, 200))}`);
  }
  const float64 = (offset: number) => header.getFloat64(offset, true);
  const [scaleE, scaleN, scaleZ] = [float64(131), float64(139), float64(147)];
  const [offsetE, offsetN, offsetZ] = [float64(155), float64(163), float64(171)];
  decoder ??= makeDecoder();
  const laz = await decoder;
  const file = laz._malloc(bytes.length);
  laz.HEAPU8.set(bytes, file);
  const reader = new laz.LASZip();
  try {
    reader.open(file, bytes.length);
    const count = reader.getCount();
    const format = reader.getPointFormat();
    const point = laz._malloc(reader.getPointLength());
    const classHasOwnByte = format >= 6;
    const classAt = classHasOwnByte ? 16 : 15;
    const classMask = classHasOwnByte ? 0xff : 0x1f;
    let heap = viewOf(laz.HEAPU8);
    for (let i = 0; i < count; i++) {
      reader.getPoint(point);
      if (heap.buffer !== laz.HEAPU8.buffer) {
        heap = viewOf(laz.HEAPU8);
      }
      const e = heap.getInt32(point, true) * scaleE + offsetE;
      const n = heap.getInt32(point + 4, true) * scaleN + offsetN;
      const height = heap.getInt32(point + 8, true) * scaleZ + offsetZ;
      visit(e, n, height, heap.getUint8(point + classAt) & classMask);
    }
    laz._free(point);
  } finally {
    reader.delete();
    laz._free(file);
  }
}

const RETRIES = 3;

const TRANSIENT_CLIENT_ERRORS = new Set([408, 429]);

async function jsonOf(url: string, auth: Record<string, string>, what: string): Promise<unknown> {
  const res = await fetch(url, { headers: { ...auth, accept: "application/json" } }).catch(() => undefined);
  if (res && res.status >= 400 && res.status < 500 && !TRANSIENT_CLIENT_ERRORS.has(res.status)) {
    const text = await res.text().catch(() => "");
    throw new Error(`${what} failed (${res.status}): ${text.slice(0, 500)}`);
  }
  return res?.ok ? res.json().catch(() => undefined) : undefined;
}

/**
 * A request may go out on a kept-alive connection the server has just closed, which fetch fails with a TypeError and
 * does not itself retry for a POST
 */
export async function againOnNetworkError(request: () => Promise<Response>, waitMs: number = JOB_POLL_MS): Promise<Response> {
  for (let retry = 1; ; retry++) {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof TypeError) || retry > RETRIES) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs * retry));
    }
  }
}

function start(sheet: string, auth: Record<string, string>): Promise<Response> {
  return againOnNetworkError(() => fetch(`${PROCESS_URL}/execution`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      id: "laserkeilausaineisto_05_karttalehti",
      inputs: { mapSheetInput: [sheet], fileFormatInput: "LAZ", dataSetInput: "Uusin" },
    }),
  }));
}

/** The sheet's LAZ file, or undefined when the service has none for it */
export async function fetchLaserSheet(sheet: string, apiKey: string): Promise<Uint8Array | undefined> {
  // Basic Auth with the key as the user name keeps it out of URLs that end up in logs
  const auth = { authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}` };
  let started = await start(sheet, auth);
  for (let retry = 1; retry <= RETRIES && started.status >= 500; retry++) {
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS * retry));
    started = await start(sheet, auth);
  }
  const job: unknown = await started.json().catch(() => undefined);
  const jobUrl = items(field(job, "links")).map((link) => (field(link, "rel") === "self" ? optionalString(field(link, "href")) : undefined)).find((href) => href);
  if (!started.ok || jobUrl === undefined) {
    throw new Error(`laser scanning request for ${sheet} failed (${started.status}): ${JSON.stringify(job)?.slice(0, 500)}`);
  }
  const what = `laser scanning job for ${sheet}`;
  let status: unknown;
  for (let poll = 0; poll < JOB_POLLS; poll++) {
    // a gateway's timeout is no JSON: polled again
    status = (await jsonOf(jobUrl, auth, what)) ?? { status: "running" };
    if (field(status, "status") !== "accepted" && field(status, "status") !== "running") {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
  const message = optionalString(field(status, "message")) ?? "";
  if (field(status, "status") !== "successful") {
    if (message.startsWith("data not found")) {
      return undefined;
    }
    throw new Error(`${what} ended ${String(field(status, "status"))}: ${message}`);
  }
  let results = await jsonOf(`${jobUrl}/results`, auth, what);
  for (let retry = 1; retry <= RETRIES && results === undefined; retry++) {
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS * retry));
    results = await jsonOf(`${jobUrl}/results`, auth, what);
  }
  const path = items(field(results, "results"))
    .map((result) => optionalString(field(result, "path")))
    .find((href) => href?.endsWith(".laz"));
  if (path === undefined) {
    throw new Error(`${what} gave no LAZ file: ${JSON.stringify(results)?.slice(0, 500)}`);
  }
  return download(path, auth, `laser scanning download for ${sheet}`);
}

/** A proxy may end long transfers midway */
const RESUMES = 5;

export async function download(url: string, headers: Record<string, string>, what: string): Promise<Uint8Array> {
  let res = await againOnNetworkError(() => fetch(url, { headers }));
  for (let retry = 1; retry <= RETRIES && res.status >= 500; retry++) {
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS * retry));
    res = await againOnNetworkError(() => fetch(url, { headers }));
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new Error(`${what} failed (${res.status}): ${text.slice(0, 500)}`);
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  const total = Number(res.headers.get("content-length") ?? NaN);
  for (let resume = 0; ; resume++) {
    try {
      const reader = res.body?.getReader();
      for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
        chunks.push(read.value);
        received += read.value.length;
      }
      if (Number.isNaN(total) || received >= total) {
        break;
      }
      throw new Error(`${received} of ${total} bytes`);
    } catch (err) {
      if (resume >= RESUMES || received === 0) {
        throw err;
      }
      res = await againOnNetworkError(() => fetch(url, { headers: { ...headers, range: `bytes=${received}-` } }));
      if (res.status !== 206) {
        throw new Error(`${what} was cut off at ${received} bytes and cannot go on (${res.status}): ${messageOf(err)}`);
      }
    }
  }
  const bytes = new Uint8Array(received);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** By the index of the outline; one the points tell nothing of is missing */
export interface LaserRoofResult {
  /** m above sea level */
  roofs: Map<number, number>;
  shapes: Map<number, LaserRoofShape>;
  cachedOutlines: number;
  fetchedSheets: number;
  failedSheets: number;
}

/** The outlines in TM35FIN */
export async function fetchLaserRoofs(
  outlines: Polygon[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<LaserRoofResult> {
  const keys = outlines.map(outlineKey);
  const boxes = outlines.map((outline) => ringBox(outline.outer));
  const result: LaserRoofResult = { roofs: new Map(), shapes: new Map(), cachedOutlines: 0, fetchedSheets: 0, failedSheets: 0 };
  const groups = new Map<string, number[]>();
  boxes.forEach((box, index) => {
    const sheet = mapSheet((box.minE + box.maxE) / 2, (box.minN + box.maxN) / 2);
    pushTo(groups, sheet, index);
  });
  const pending: { sheet: string; known: Map<string, Measured | null>; missing: number[]; needs: Set<string> }[] = [];
  for (const [sheet, indices] of groups) {
    const known = await readRoofs(`${CACHE_PREFIX}${sheet}.json`, options);
    const missing = indices.filter((index) => !known.has(itemAt(keys, index)));
    result.cachedOutlines += indices.length - missing.length;
    for (const index of indices) {
      const measured = known.get(itemAt(keys, index));
      if (measured) {
        result.roofs.set(index, measured.roof);
        const shape = chooseRoofShape(measured.fits, measured.gambrel, measured.roof);
        if (shape) {
          result.shapes.set(index, shape);
        }
      }
    }
    if (missing.length > 0) {
      const needs = new Set(missing.flatMap((index) => cornerSheets(itemAt(boxes, index))));
      pending.push({ sheet, known, missing, needs });
    }
  }
  const pointsInside = new Map<number, [number, number, number][]>();
  const pointsNear = new Map<number, [number, number, number][]>();
  const groundCounts = new Map<number, number>();
  const cells = new Map<string, number[]>();
  const reach = (box: TmBox) => ({
    minE: box.minE - GAMBREL_REACH_M,
    minN: box.minN - GAMBREL_REACH_M,
    maxE: box.maxE + GAMBREL_REACH_M,
    maxN: box.maxN + GAMBREL_REACH_M,
  });
  for (const { missing } of pending) {
    for (const index of missing) {
      pointsInside.set(index, []);
      pointsNear.set(index, []);
      groundCounts.set(index, 0);
      const box = reach(itemAt(boxes, index));
      for (let x = Math.floor(box.minE / CELL_M); x <= Math.floor(box.maxE / CELL_M); x++) {
        for (let y = Math.floor(box.minN / CELL_M); y <= Math.floor(box.maxN / CELL_M); y++) {
          pushTo(cells, `${x}_${y}`, index);
        }
      }
    }
  }
  // a group's sheets at a time, so that its roofs are cached as soon as can be: if interrupted, few are fetched again
  pending.sort((a, b) => (a.sheet < b.sheet ? -1 : a.sheet > b.sheet ? 1 : 0));
  const done = new Set<string>();
  const failed = new Set<string>();
  const next = () => pending.flatMap(({ needs }) => [...needs].sort()).find((sheet) => !done.has(sheet) && !failed.has(sheet));
  const toFetch = new Set(pending.flatMap(({ needs }) => [...needs])).size;
  if (toFetch > 0) {
    const roofs = pending.reduce((sum, { missing }) => sum + missing.length, 0);
    options.log?.(`the laser scanning for the roofs: ${toFetch} sheets to fetch for ${roofs} roofs`);
  }
  for (let sheet = next(), i = 1; sheet !== undefined; sheet = next(), i++) {
    const waiting = pending.filter(({ needs }) => needs.has(sheet)).reduce((sum, { missing }) => sum + missing.length, 0);
    options.log?.(`fetching the laser scanning of sheet ${sheet} for up to ${waiting} roofs (${i} of ${toFetch})`);
    let bytes: Uint8Array | undefined;
    try {
      bytes = await fetchLaserSheet(sheet, options.apiKey);
    } catch (err) {
      failed.add(sheet);
      options.log?.(`the laser scanning of sheet ${sheet} failed, its roofs left out: ${messageOf(err)}`);
      for (const group of pending.filter(({ needs }) => needs.has(sheet))) {
        group.missing.forEach((index) => {
          pointsInside.delete(index);
          pointsNear.delete(index);
        });
        pending.splice(pending.indexOf(group), 1);
      }
      continue;
    }
    result.fetchedSheets++;
    if (bytes !== undefined) {
      await readLaz(bytes, (e, n, z, cls) => {
        if (NOISE_CLASSES.has(cls)) {
          return;
        }
        const p: Point = [e, n];
        for (const index of cells.get(`${Math.floor(e / CELL_M)}_${Math.floor(n / CELL_M)}`) ?? []) {
          const box = reach(itemAt(boxes, index));
          const outline = itemAt(outlines, index);
          if (e < box.minE || e > box.maxE || n < box.minN || n > box.maxN) {
            continue;
          }
          const inside = pointInPolygon(p, outline);
          const edge = Math.min(...[outline.outer, ...outline.holes].map((ring) => distanceToRing(p, ring)));
          if (!GROUND_CLASSES.has(cls) && (inside || edge <= GAMBREL_REACH_M)) {
            pointsNear.get(index)?.push([e, n, z]);
          }
          if (!inside || edge < EDGE_MARGIN_M) {
            continue;
          }
          if (GROUND_CLASSES.has(cls)) {
            groundCounts.set(index, (groundCounts.get(index) ?? 0) + 1);
          } else {
            pointsInside.get(index)?.push([e, n, z]);
          }
        }
      });
    }
    done.add(sheet);
    for (const group of pending.filter(({ needs }) => [...needs].every((s) => done.has(s)))) {
      for (const index of group.missing) {
        const outline = itemAt(outlines, index);
        const points = pointsInside.get(index) ?? [];
        const roof = roofOf(points.map(([, , z]) => z), groundCounts.get(index) ?? 0);
        let fits: RoofFit[] = [];
        let gambrel: GambrelFit | undefined;
        try {
          fits = roof === undefined ? [] : fitRoofShapes(points, outline);
          gambrel = roof === undefined ? undefined : fitGambrel(pointsNear.get(index) ?? [], outline);
        } catch (err) {
          options.log?.(`the roof shapes of an outline in sheet ${group.sheet} failed: ${messageOf(err)}`);
        }
        const shape = chooseRoofShape(fits, gambrel, roof);
        group.known.set(itemAt(keys, index), roof === undefined ? null : { roof, fits, ...(gambrel && { gambrel }) });
        if (roof !== undefined) {
          result.roofs.set(index, roof);
          if (shape) {
            result.shapes.set(index, shape);
          }
        }
        pointsInside.delete(index);
        pointsNear.delete(index);
      }
      const rows = [...group.known].map(([key, measured]) => [
        key,
        measured && (measured.fits.length > 0 || measured.gambrel ? [measured.roof, ...measured.fits.flatMap(fitRow), ...(measured.gambrel ? gambrelRow(measured.gambrel) : [])] : measured.roof),
      ]);
      await options.cache.put(`${CACHE_PREFIX}${group.sheet}.json`, JSON.stringify({ version: CACHE_VERSION, roofs: Object.fromEntries(rows) }));
      pending.splice(pending.indexOf(group), 1);
    }
  }
  result.failedSheets = failed.size;
  return result;
}

interface Measured {
  /** m above sea level */
  roof: number;
  fits: RoofFit[];
  gambrel?: GambrelFit;
}

const SHAPES: readonly (RoofShape | "flat")[] = ["flat", "gabled", "hipped", "pyramidal", "skillion"];
const FIT_ROW_LENGTH = 6;

function fitRow(fit: RoofFit): (string | number)[] {
  const name = fit.shape ?? "flat";
  return fit.wings === undefined ? [name, fit.angle, fit.rise, fit.top, fit.miss, fit.slope] : [`${name}-wings`, fit.wings, fit.rise, fit.top, fit.miss, fit.slope];
}

/** In the order of the cache's rows */
const GAMBREL_FIELDS = ["angle", "offset", "knee", "rise", "top", "slope", "lowerSlope", "miss", "lowerMiss", "gabledLowerMiss", "lowerPoints"] as const;

function gambrelRow(fit: GambrelFit): (string | number)[] {
  return ["gambrel", ...GAMBREL_FIELDS.map((name) => fit[name])];
}

function parseGambrel(row: unknown[]): GambrelFit | undefined {
  const values = row.slice(1).map(optionalNumber);
  const value = (name: (typeof GAMBREL_FIELDS)[number]) => values[GAMBREL_FIELDS.indexOf(name)];
  const [angle, offset, knee, rise, top, slope, lowerSlope, miss, lowerMiss, gabledLowerMiss, lowerPoints] = GAMBREL_FIELDS.map(value);
  if (
    angle === undefined ||
    offset === undefined ||
    knee === undefined ||
    rise === undefined ||
    top === undefined ||
    slope === undefined ||
    lowerSlope === undefined ||
    miss === undefined ||
    lowerMiss === undefined ||
    gabledLowerMiss === undefined ||
    lowerPoints === undefined
  ) {
    return undefined;
  }
  return { angle, offset, knee, rise, top, slope, lowerSlope, miss, lowerMiss, gabledLowerMiss, lowerPoints };
}

function parseFit(row: unknown[]): RoofFit | undefined {
  const text = typeof row[0] === "string" ? row[0] : "";
  const wings = text.endsWith("-wings");
  const name = SHAPES.find((s) => s === (wings ? text.slice(0, -"-wings".length) : text));
  const [angle, rise, top, miss, slope] = row.slice(1).map(optionalNumber);
  if (name === undefined || angle === undefined || rise === undefined || top === undefined || miss === undefined || slope === undefined) {
    return undefined;
  }
  const shape = name !== "flat" && { shape: name };
  return wings ? { ...shape, angle: 0, rise, top, miss, slope, wings: angle } : { ...shape, angle, rise, top, miss, slope };
}

/** In the file an outline has its roof's height, a list of it and its fits' rows, or null where the points measured none */
async function readRoofs(key: string, options: CacheOptions): Promise<Map<string, Measured | null>> {
  const known = new Map<string, Measured | null>();
  const text = options.refresh ? undefined : await options.cache.get(key);
  if (text !== undefined) {
    const json: unknown = JSON.parse(text);
    const roofs = field(json, "roofs");
    if (field(json, "version") === CACHE_VERSION && isObject(roofs)) {
      for (const [outline, roof] of Object.entries(roofs)) {
        if (typeof roof === "number" || roof === null) {
          known.set(outline, roof === null ? null : { roof, fits: [] });
        } else if (Array.isArray(roof) && typeof roof[0] === "number") {
          const fits: RoofFit[] = [];
          let gambrel: GambrelFit | undefined;
          for (let at = 1; at < roof.length; ) {
            if (roof[at] === "gambrel") {
              gambrel = parseGambrel(roof.slice(at, at + 1 + GAMBREL_FIELDS.length));
              at += 1 + GAMBREL_FIELDS.length;
              continue;
            }
            const fit = at + FIT_ROW_LENGTH <= roof.length ? parseFit(roof.slice(at, at + FIT_ROW_LENGTH)) : undefined;
            if (fit) {
              fits.push(fit);
            }
            at += FIT_ROW_LENGTH;
          }
          known.set(outline, { roof: roof[0], fits, ...(gambrel && { gambrel }) });
        }
      }
    }
  }
  return known;
}

/** All the sheets a building's box reaches into, as it is far smaller than a sheet */
function cornerSheets(box: TmBox): string[] {
  return [...new Set([mapSheet(box.minE, box.minN), mapSheet(box.minE, box.maxN), mapSheet(box.maxE, box.minN), mapSheet(box.maxE, box.maxN)])];
}
