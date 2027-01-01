import { createHash } from "node:crypto";
import type { CacheOptions } from "./cache.ts";
import { distanceToRing, pointInPolygon, type Point, type Polygon } from "./geometry.ts";
import { field, isObject } from "./json.ts";
import type { TmBox } from "./elevation.ts";
import { itemAt } from "./sequences.ts";

export const ORTHO_ATTRIBUTION = "Orthophoto © Maanmittauslaitos (CC BY 4.0)";

const WCS_URL = "https://avoin-karttakuva.maanmittauslaitos.fi/ortokuvat-ja-korkeusmallit/wcs/v2";
const COVERAGE = "ortokuva_vari";
const PIXEL_SIZE_M = 0.5;
const WCS_MAX_SIDE_PX = 4000;
const MAX_SIDE_M = WCS_MAX_SIDE_PX * PIXEL_SIZE_M;
/** For roofs crossing the edges of the square their centre is in */
const SQUARE_MARGIN_M = 100;
const SQUARE_M = MAX_SIDE_M - 2 * SQUARE_MARGIN_M;
/** Nearer pixels may be the eaves', a leaning wall's, or off a misaligned outline */
const EDGE_MARGIN_M = 1;
const MIN_PIXELS = 4;
const CACHE_PREFIX = "mml-roof-colours-";
/** An earlier version's file: read so that its colours are not fetched again */
const LEGACY_CACHE_KEY = "mml-roof-colours.json";
/** Bump when the colours' computation changes */
const CACHE_VERSION = 1;

/** In ETRS-TM35FIN */
export interface Raster {
  west: number;
  north: number;
  /** In meters, but the width and the height in pixels */
  pixelSize: number;
  width: number;
  height: number;
  /** Rows from the north */
  rgb: Uint8Array;
}

/** Only the kind the WCS sends: uncompressed, 8 bits a channel */
export function parseTiff(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = String.fromCharCode(...bytes.subarray(0, 2));
  if ((order !== "II" && order !== "MM") || view.getUint16(2, order === "II") !== 42) {
    throw new Error(`not a TIFF: ${new TextDecoder().decode(bytes.subarray(0, 200))}`);
  }
  const le = order === "II";
  const u16 = (offset: number) => view.getUint16(offset, le);
  const u32 = (offset: number) => view.getUint32(offset, le);
  const tags = new Map<number, number[]>();
  const ifd = u32(4);
  const [SHORT, LONG] = [3, 4];
  for (let i = 0; i < u16(ifd); i++) {
    const entry = ifd + 2 + i * 12;
    const type = u16(entry + 2);
    const count = u32(entry + 4);
    const size = type === SHORT ? 2 : type === LONG ? 4 : 0;
    if (size === 0) {
      continue;
    }
    const fitsInEntry = size * count <= 4;
    const at = fitsInEntry ? entry + 8 : u32(entry + 8);
    tags.set(u16(entry), Array.from({ length: count }, (_, k) => (size === 2 ? u16(at + k * 2) : u32(at + k * 4))));
  }
  const tag = (id: number) => tags.get(id) ?? [];
  const [width] = tag(256);
  const [height] = tag(257);
  const [compression = 1] = tag(259);
  const [samples = 1] = tag(277);
  const [planar = 1] = tag(284);
  const offsets = tag(273);
  const counts = tag(279);
  if (!width || !height || compression !== 1 || samples !== 3 || planar !== 1 || tag(258).some((bits) => bits !== 8) || offsets.length === 0) {
    throw new Error("the TIFF is not uncompressed 8-bit RGB in strips");
  }
  const rgb = new Uint8Array(width * height * 3);
  let pos = 0;
  offsets.forEach((offset, i) => {
    const strip = bytes.subarray(offset, offset + (counts[i] ?? 0));
    rgb.set(strip.subarray(0, rgb.length - pos), pos);
    pos += strip.length;
  });
  if (pos < rgb.length) {
    throw new Error(`the TIFF has ${pos} bytes of pixels, expected ${rgb.length}`);
  }
  return { width, height, rgb };
}

/** The haze: each channel's darkest pixels, but for a few, would be black without it */
export function darkPoint(raster: Raster): [number, number, number] {
  const pixels = raster.width * raster.height;
  const channelDark = (channel: number) => {
    const histogram = new Uint32Array(256);
    for (let i = channel; i < raster.rgb.length; i += 3) {
      const value = raster.rgb[i];
      if (value !== undefined) {
        histogram[value] = (histogram[value] ?? 0) + 1;
      }
    }
    let sum = 0;
    for (const [value, count] of histogram.entries()) {
      sum += count;
      if (sum >= pixels * 0.001) {
        return value;
      }
    }
    return 0;
  };
  return [channelDark(0), channelDark(1), channelDark(2)];
}

/** "#rrggbb", the haze (dark) taken out. The darkest third of the pixels is left out as shadows */
export function roofColour(raster: Raster, outline: Polygon, dark: [number, number, number]): string | undefined {
  const xs = outline.outer.map(([e]) => (e - raster.west) / raster.pixelSize);
  const ys = outline.outer.map(([, n]) => (raster.north - n) / raster.pixelSize);
  const inside: number[] = [];
  const away: number[] = [];
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(raster.height, Math.ceil(Math.max(...ys))); y++) {
    for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(raster.width, Math.ceil(Math.max(...xs))); x++) {
      const point: Point = [raster.west + (x + 0.5) * raster.pixelSize, raster.north - (y + 0.5) * raster.pixelSize];
      if (!pointInPolygon(point, outline)) {
        continue;
      }
      const index = (y * raster.width + x) * 3;
      inside.push(index);
      if ([outline.outer, ...outline.holes].every((ring) => distanceToRing(point, ring) >= EDGE_MARGIN_M)) {
        away.push(index);
      }
    }
  }
  // small roofs (kiosks, sheds) have no pixels away from the edges
  const pixels = away.length >= MIN_PIXELS ? away : inside;
  if (pixels.length < MIN_PIXELS) {
    return undefined;
  }
  const { rgb } = raster;
  const luminance = (i: number) => 0.299 * itemAt(rgb, i) + 0.587 * itemAt(rgb, i + 1) + 0.114 * itemAt(rgb, i + 2);
  const lit = pixels.map((i) => ({ i, l: luminance(i) })).sort((a, b) => a.l - b.l).slice(Math.floor(pixels.length / 3));
  return (
    "#" +
    dark
      .map((d, channel) => {
        const values = lit.map(({ i }) => itemAt(rgb, i + channel)).sort((a, b) => a - b);
        const median = itemAt(values, values.length >> 1);
        const value = Math.round(((median - d) * 255) / (255 - d));
        return Math.min(255, Math.max(0, value)).toString(16).padStart(2, "0");
      })
      .join("")
  );
}

/** Each pixel is the mean of `coarser` of the photo's a side */
export async function fetchOrtho(box: TmBox, apiKey: string, coarser = 1): Promise<Raster> {
  const minE = Math.floor(box.minE / PIXEL_SIZE_M) * PIXEL_SIZE_M;
  const minN = Math.floor(box.minN / PIXEL_SIZE_M) * PIXEL_SIZE_M;
  const maxE = Math.ceil(box.maxE / PIXEL_SIZE_M) * PIXEL_SIZE_M;
  const maxN = Math.ceil(box.maxN / PIXEL_SIZE_M) * PIXEL_SIZE_M;
  if (maxE - minE > MAX_SIDE_M || maxN - minN > MAX_SIDE_M) {
    throw new Error(`the orthophoto area is over ${MAX_SIDE_M} m a side`);
  }
  const query = new URLSearchParams({ service: "WCS", version: "2.0.1", request: "GetCoverage", CoverageID: COVERAGE, format: "image/tiff", ...(coarser > 1 && { SCALEFACTOR: String(1 / coarser) }) });
  const res = await fetch(`${WCS_URL}?${query}&SUBSET=E(${minE},${maxE})&SUBSET=N(${minN},${maxN})`, {
    // Basic Auth with the key as the user name keeps it out of URLs that end up in logs
    headers: { authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}` },
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!res.ok || res.headers.get("content-type") !== "image/tiff") {
    throw new Error(`orthophoto request failed (${res.status}): ${new TextDecoder().decode(bytes.subarray(0, 500))}`);
  }
  const { width, height, rgb } = parseTiff(bytes);
  const pixelSize = PIXEL_SIZE_M * coarser;
  if (width !== Math.round((maxE - minE) / pixelSize) || height !== Math.round((maxN - minN) / pixelSize)) {
    throw new Error(`the orthophoto is ${width} x ${height} pixels, not the ${maxE - minE} x ${maxN - minN} m asked for`);
  }
  return { west: minE, north: maxN, pixelSize, width, height, rgb };
}

export interface RoofColourResult {
  /** By the index of the outline; one the photo has no colour for is missing */
  colours: Map<number, string>;
  cachedOutlines: number;
  fetchedSquares: number;
}

const NO_COLOUR_IN_PHOTO = "";

/** The outlines in TM35FIN */
export async function fetchRoofColours(
  outlines: Polygon[],
  options: CacheOptions & { apiKey: string; log?: (message: string) => void },
): Promise<RoofColourResult> {
  const result: RoofColourResult = { colours: new Map(), cachedOutlines: 0, fetchedSquares: 0 };
  const squares = new Map<string, { se: number; sn: number; roofs: { index: number; outline: Polygon; key: string }[] }>();
  outlines.forEach((outline, index) => {
    const box = ringBox(outline.outer);
    const [se, sn] = [Math.floor((box.minE + box.maxE) / 2 / SQUARE_M), Math.floor((box.minN + box.maxN) / 2 / SQUARE_M)];
    const square = squares.get(`${se}_${sn}`) ?? { se, sn, roofs: [] };
    square.roofs.push({ index, outline, key: outlineKey(outline) });
    squares.set(`${se}_${sn}`, square);
  });
  const legacy = await readColours(LEGACY_CACHE_KEY, options);
  for (const [name, { se, sn, roofs }] of squares) {
    const cacheKey = `${CACHE_PREFIX}${name}.json`;
    const known = await readColours(cacheKey, options);
    let changed = false;
    for (const { key } of roofs) {
      const colour = legacy.get(key);
      if (!known.has(key) && colour !== undefined) {
        known.set(key, colour);
        changed = true;
      }
    }
    const missing = roofs.filter(({ key }) => !known.has(key));
    if (missing.length > 0) {
      // the whole square, so the haze is measured the same way however few roofs are missing
      const box = {
        minE: se * SQUARE_M - SQUARE_MARGIN_M,
        minN: sn * SQUARE_M - SQUARE_MARGIN_M,
        maxE: (se + 1) * SQUARE_M + SQUARE_MARGIN_M,
        maxN: (sn + 1) * SQUARE_M + SQUARE_MARGIN_M,
      };
      options.log?.(`fetching the orthophoto for ${missing.length} roofs in ${box.minE}..${box.maxE} E, ${box.minN}..${box.maxN} N`);
      const raster = await fetchOrtho(box, options.apiKey);
      result.fetchedSquares++;
      const dark = darkPoint(raster);
      for (const { key, outline } of missing) {
        known.set(key, roofColour(raster, outline, dark) ?? NO_COLOUR_IN_PHOTO);
      }
      changed = true;
    }
    result.cachedOutlines += roofs.length - missing.length;
    for (const { index, key } of roofs) {
      const colour = known.get(key);
      if (colour !== undefined && colour !== NO_COLOUR_IN_PHOTO) {
        result.colours.set(index, colour);
      }
    }
    // after every square, so that one is not fetched again if interrupted; other maps' outlines in it are kept
    if (changed) {
      await options.cache.put(cacheKey, JSON.stringify({ version: CACHE_VERSION, colours: Object.fromEntries(known) }));
    }
  }
  return result;
}

async function readColours(key: string, options: CacheOptions): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  const text = options.refresh ? undefined : await options.cache.get(key);
  if (text !== undefined) {
    const json: unknown = JSON.parse(text);
    const colours = field(json, "colours");
    if (field(json, "version") === CACHE_VERSION && isObject(colours)) {
      for (const [outline, colour] of Object.entries(colours)) {
        if (typeof colour === "string") {
          known.set(outline, colour);
        }
      }
    }
  }
  return known;
}

/** In the cache's files: a changed key loses what they hold */
export function outlineKey(outline: Polygon): string {
  const text = [outline.outer, ...outline.holes].map((ring) => ring.map(([e, n]) => `${e.toFixed(1)} ${n.toFixed(1)}`).join(",")).join(";");
  return createHash("sha256").update(text).digest("hex").slice(0, 20);
}

export function ringBox(ring: Point[]): TmBox {
  const es = ring.map(([e]) => e);
  const ns = ring.map(([, n]) => n);
  return { minE: Math.min(...es), minN: Math.min(...ns), maxE: Math.max(...es), maxN: Math.max(...ns) };
}
