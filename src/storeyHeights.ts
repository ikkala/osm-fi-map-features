import { partOutlines } from "./buildingParts.ts";
import { bounds, type Building } from "./osm.ts";
import { inRect, pointInPolygon, pushTo, RectGrid, ringCentroid, type Point, type Polygon } from "./geometry.ts";
import { itemAt } from "./sequences.ts";

export interface StoreySample {
  storeys: number;
  year: number;
  /** From the ground to the roof's top */
  height: number;
}

/** height = rise + storeys × storey, in meters */
export interface StoreyFit {
  from: number;
  /** The year after the last */
  until: number;
  storey: number;
  /** The storey's 90 % interval */
  low: number;
  high: number;
  /** The roof's rise and the plinth */
  rise: number;
  buildings: number;
}

const MIN_BUILDINGS = 5;
/** One-storey buildings are mostly halls, sheds and pavilions of their own heights */
const MIN_STOREYS = 2;
const RESAMPLES = 400;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? itemAt(sorted, mid) : (itemAt(sorted, mid - 1) + itemAt(sorted, mid)) / 2;
}

function lineThroughMedians(samples: StoreySample[]): Pick<StoreyFit, "rise" | "storey" | "buildings"> | undefined {
  const byStoreys = new Map<number, number[]>();
  for (const s of samples) {
    if (s.storeys >= MIN_STOREYS) {
      pushTo(byStoreys, s.storeys, s.height);
    }
  }
  const points = [...byStoreys].filter(([, heights]) => heights.length >= MIN_BUILDINGS).map(([n, heights]) => ({ n, h: median(heights), w: heights.length }));
  if (points.length < 2) {
    return undefined;
  }
  const sum = (f: (p: { n: number; h: number; w: number }) => number) => points.reduce((total, p) => total + f(p), 0);
  const w = sum((p) => p.w);
  const n = sum((p) => p.w * p.n) / w;
  const h = sum((p) => p.w * p.h) / w;
  const spread = sum((p) => p.w * (p.n - n) ** 2);
  if (spread === 0) {
    return undefined;
  }
  const storey = sum((p) => p.w * (p.n - n) * (p.h - h)) / spread;
  return { rise: h - storey * n, storey, buildings: w };
}

/** So that a measurement gives the same interval every time */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fitStoreys(samples: StoreySample[], from: number, until: number): StoreyFit | undefined {
  const built = samples.filter((s) => s.year >= from && s.year < until);
  const fit = lineThroughMedians(built);
  if (!fit) {
    return undefined;
  }
  const next = seededRandom(1);
  const storeys: number[] = [];
  for (let i = 0; i < RESAMPLES; i++) {
    const resampled = built.map(() => itemAt(built, Math.floor(next() * built.length)));
    const again = lineThroughMedians(resampled);
    if (again) {
      storeys.push(again.storey);
    }
  }
  if (storeys.length === 0) {
    return undefined;
  }
  storeys.sort((a, b) => a - b);
  const at = (share: number) => itemAt(storeys, Math.min(storeys.length - 1, Math.floor(share * storeys.length)));
  return { from, until, ...fit, low: at(0.05), high: at(0.95) };
}

/** Their storeys say little of their height: a house's are counted variously, under roofs of every pitch */
const UNMEASURED_KINDS = new Set([
  "detached", "house", "semidetached_house", "terrace", "bungalow", "cabin", "allotment_house", "hut", "garage", "garages",
  "shed", "sauna", "carport", "roof", "barn", "farm_auxiliary", "greenhouse", "industrial", "warehouse", "hangar",
  "service", "sports_hall", "parking", "transformer_tower", "kiosk", "church", "chapel",
]);
/** Outside these the top is another building's, or the storeys are counted wrong */
const MIN_STOREY_M = 1.8;
const MAX_STOREY_M = 8;
const CELL_M = 100;

export interface RegisterPoint {
  point: Point;
  floors?: number;
  year?: number;
}

export interface MeasuredTop {
  polygon: Polygon;
  /** m above sea level */
  top: number;
}

/** Only buildings with one register point in them: more are several buildings in one outline */
export function storeySamples(buildings: Building[], register: RegisterPoint[], tops: MeasuredTop[], groundAt: (p: Point) => number | undefined): StoreySample[] {
  const outlines = new Set(partOutlines(buildings).values());
  const whole = buildings
    .filter((b) => !b.part && !outlines.has(b) && !UNMEASURED_KINDS.has(b.kind))
    .map((b) => {
      const points: RegisterPoint[] = [];
      return { b, box: bounds(b.polygon.outer), points, top: -Infinity };
    });
  const cells = new RectGrid<(typeof whole)[number]>(CELL_M);
  for (const w of whole) {
    cells.add(w.box, w);
  }
  const containing = (p: Point) =>
    cells.at(p).filter(({ b, box }) => inRect(p, box) && pointInPolygon(p, b.polygon));
  for (const r of register) {
    for (const w of containing(r.point)) {
      w.points.push(r);
    }
  }
  for (const t of tops) {
    for (const w of containing(ringCentroid(t.polygon.outer))) {
      w.top = Math.max(w.top, t.top);
    }
  }
  const samples: StoreySample[] = [];
  for (const { b, points, top } of whole) {
    const [only] = points;
    const year = b.year ?? only?.year;
    const storeys = b.levels ?? only?.floors;
    if (points.length !== 1 || year === undefined || storeys === undefined || storeys < 1 || top === -Infinity) {
      continue;
    }
    const ground = b.polygon.outer.map(groundAt).filter((g) => g !== undefined);
    if (ground.length === 0) {
      continue;
    }
    const height = top - median(ground);
    if (height >= storeys * MIN_STOREY_M && height <= storeys * MAX_STOREY_M) {
      samples.push({ storeys, year, height });
    }
  }
  return samples;
}
