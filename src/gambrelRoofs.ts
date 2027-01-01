import { inBoxFrame, orientedBox, ringArea, ringEdges, triangulate, type Point, type Polygon } from "./geometry.ts";
import { GUESS_MIN_FILL, type Building } from "./osm.ts";
import type { RoofFaces } from "./roofRidges.ts";
import { itemAt, lastOf, pairsOf } from "./sequences.ts";

/** Kept in the cache's files */
export interface GambrelFit {
  /** Degrees: 0 with the ridge along the long side of the outline's oriented box, 90 across it */
  angle: number;
  /**
   * The ridge's from the box's middle line, to the left of the ridge's direction (m): the outline's error, not the
   * roof's, which is drawn centred on the outline
   */
  offset: number;
  /** Its distance from the ridge, a share of the way to the eaves */
  knee: number;
  /** From the eaves to the top (m) */
  rise: number;
  /** m above sea level */
  top: number;
  /** Rise over run, of the upper slopes */
  slope: number;
  lowerSlope: number;
  /** The points' mean distance from the fit, each capped (m) */
  miss: number;
  /** The median distance of the lower slopes' points (m) */
  lowerMiss: number;
  /** The same points' from a gabled roof (m) */
  gabledLowerMiss: number;
  /** On the side with fewer */
  lowerPoints: number;
}

/** An outline drawn on an aerial photograph lies a little off the roof */
const OFFSET_M = 1.5;
const OFFSET_STEP_M = 0.25;
const KNEES = [0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
/** Points nearer the edges may be the walls', or off a misaligned outline */
const END_MARGIN_M = 0.5;
const EAVE_MARGIN_M = 0.3;
/** Keeps a chimney's or a tree's points from outweighing the lower slopes' few */
const MISS_CAP_M = 0.6;
const MIN_POINTS = 24;
const TRIM_ROUNDS = 3;
const TRIM_TIMES = 3;
const TRIM_FLOOR_M = 0.3;

export const GAMBREL_REACH_M = OFFSET_M + 0.5;

type Row = [number, number, number];

const determinant = ([a, b, c]: Row, [d, e, f]: Row, [g, h, i]: Row) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);

function leastSquaresPlane(rows: [x1: number, x2: number, z: number][]): [atZero: number, perX1: number, perX2: number] | undefined {
  let [n, s1, s2, s11, s12, s22] = [0, 0, 0, 0, 0, 0];
  let [z0, z1, z2] = [0, 0, 0];
  for (const [x1, x2, z] of rows) {
    n++;
    s1 += x1;
    s2 += x2;
    s11 += x1 * x1;
    s12 += x1 * x2;
    s22 += x2 * x2;
    z0 += z;
    z1 += x1 * z;
    z2 += x2 * z;
  }
  const d = determinant([n, s1, s2], [s1, s11, s12], [s2, s12, s22]);
  if (Math.abs(d) < 1e-6 * Math.max(1, n ** 3)) {
    return undefined;
  }
  return [
    determinant([z0, s1, s2], [z1, s11, s12], [z2, s12, s22]) / d,
    determinant([n, z0, s2], [s1, z1, s12], [s2, z2, s22]) / d,
    determinant([n, s1, z0], [s1, s11, z1], [s2, s12, z2]) / d,
  ];
}

function leastSquaresLine(rows: [x1: number, x2: number, z: number][]): [atZero: number, perX1: number, perX2: 0] | undefined {
  let [n, sx, sz, sxx, sxz] = [0, 0, 0, 0, 0];
  for (const [x, , z] of rows) {
    [n, sx, sz, sxx, sxz] = [n + 1, sx + x, sz + z, sxx + x * x, sxz + x * z];
  }
  const det = n * sxx - sx * sx;
  if (det <= 1e-9) {
    return undefined;
  }
  const perX1 = (n * sxz - sx * sz) / det;
  return [(sz - perX1 * sx) / n, perX1, 0];
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : itemAt(sorted, Math.floor((sorted.length - 1) / 2));
}

function fitProfile(points: [fromRidgeM: number, height: number][], kneeM: number): { top: number; slope: number; lower: number; miss: number } | undefined {
  const gabled = points.every(([d]) => d <= kneeM);
  let kept = points;
  let fit: { top: number; slope: number; lower: number } | undefined;
  for (let round = 0; round <= TRIM_ROUNDS; round++) {
    const rows = kept.map(([d, z]): [number, number, number] => [-Math.min(d, kneeM), gabled ? 0 : -Math.max(d - kneeM, 0), z]);
    const solved = gabled ? leastSquaresLine(rows) : leastSquaresPlane(rows);
    if (solved === undefined) {
      break;
    }
    const f = { top: solved[0], slope: solved[1], lower: solved[2] };
    fit = f;
    const misses = points.map(([d, z]) => Math.abs(z - (f.top - f.slope * Math.min(d, kneeM) - f.lower * Math.max(d - kneeM, 0))));
    const limit = Math.max(TRIM_TIMES * median(misses), TRIM_FLOOR_M);
    const next = points.filter((_, i) => itemAt(misses, i) <= limit);
    if (next.length < MIN_POINTS / 2 || next.length === kept.length) {
      break;
    }
    kept = next;
  }
  if (fit === undefined) {
    return undefined;
  }
  const f = fit;
  const miss = points.reduce((sum, [d, z]) => sum + Math.min(MISS_CAP_M, Math.abs(z - (f.top - f.slope * Math.min(d, kneeM) - f.lower * Math.max(d - kneeM, 0)))), 0) / points.length;
  return { ...f, miss };
}

/** The points: those over the ground within GAMBREL_REACH_M of the outline, inside or out */
export function fitGambrel(points: [east: number, north: number, height: number][], outline: Polygon): GambrelFit | undefined {
  const box = orientedBox(outline.outer);
  if (outline.holes.length > 0 || Math.abs(ringArea(outline.outer)) < GUESS_MIN_FILL * box.length * box.width) {
    return undefined;
  }
  const local = inBoxFrame(points, outline.outer, box.angle);
  let best: GambrelFit | undefined;
  for (const angle of [0, 90]) {
    const [halfRidge, run] = angle === 0 ? [box.length / 2, box.width / 2] : [box.width / 2, box.length / 2];
    const turned = local.map(([u, v, z]): Row => (angle === 0 ? [u, v, z] : [v, -u, z]));
    let gambrel: GambrelFit | undefined;
    for (let offset = -OFFSET_M; offset <= OFFSET_M + 1e-9; offset += OFFSET_STEP_M) {
      const profile: [number, number][] = [];
      const sides: number[] = [];
      for (const [along, across, z] of turned) {
        if (Math.abs(along) <= halfRidge - END_MARGIN_M && Math.abs(across - offset) <= run - EAVE_MARGIN_M) {
          profile.push([Math.abs(across - offset), z]);
          sides.push(across >= offset ? 1 : 0);
        }
      }
      if (profile.length < MIN_POINTS) {
        continue;
      }
      const gabled = fitProfile(profile, Infinity);
      for (const share of KNEES) {
        const k = share * run;
        const fit = fitProfile(profile, k);
        if (!fit || (gambrel && fit.miss >= gambrel.miss)) {
          continue;
        }
        const lower = [0, 1].map((side) => profile.filter(([d], i) => sides[i] === side && d > k).length);
        const outer = profile.filter(([d]) => d > k);
        gambrel = {
          angle,
          offset,
          knee: share,
          rise: fit.slope * k + fit.lower * (run - k),
          top: fit.top,
          slope: fit.slope,
          lowerSlope: fit.lower,
          miss: fit.miss,
          lowerMiss: median(outer.map(([d, z]) => Math.abs(z - (fit.top - fit.slope * k - fit.lower * (d - k))))),
          gabledLowerMiss: gabled ? median(outer.map(([d, z]) => Math.abs(z - (gabled.top - gabled.slope * d)))) : Infinity,
          lowerPoints: Math.min(...lower),
        };
      }
    }
    if (gambrel && (!best || gambrel.miss < best.miss)) {
      best = gambrel;
    }
  }
  if (best === undefined) {
    return undefined;
  }
  const round = (x: number, by: number) => Math.round(x * by) / by;
  const b = best;
  return {
    angle: b.angle,
    offset: round(b.offset, 100),
    knee: round(b.knee, 100),
    rise: round(b.rise, 100),
    top: round(b.top, 100),
    slope: round(b.slope, 1000),
    lowerSlope: round(b.lowerSlope, 1000),
    miss: round(b.miss, 1000),
    lowerMiss: round(b.lowerMiss, 1000),
    gabledLowerMiss: round(b.gabledLowerMiss, 1000),
    lowerPoints: b.lowerPoints,
  };
}

const MIN_UPPER_DEGREES = 12;
const MAX_UPPER_DEGREES = 40;
const MIN_LOWER_DEGREES = 40;
const MAX_LOWER_DEGREES = 80;
const MIN_BEND_DEGREES = 20;
const MAX_MISS_M = 0.22;
/**
 * The lower slopes' few points tell a gambrel roof from a gabled one: over the whole roof, dormers and lower roofs
 * beside it make the two miss alike
 */
const MAX_LOWER_MISS_M = 0.4;
const MAX_SHARE_OF_GABLED_MISS = 0.5;
const MIN_GABLED_LOWER_MISS_M = 0.4;
const MIN_LOWER_POINTS = 4;
const MIN_RISE_M = 2;
/** A storey's walls, not a kick at the eaves */
export const MIN_LOWER_RISE_M = 1.5;

export function isGambrel(fit: GambrelFit): boolean {
  const degrees = (slope: number) => (Math.atan(slope) * 180) / Math.PI;
  const [upper, lower] = [degrees(fit.slope), degrees(fit.lowerSlope)];
  return (
    upper >= MIN_UPPER_DEGREES &&
    upper <= MAX_UPPER_DEGREES &&
    lower >= MIN_LOWER_DEGREES &&
    lower <= MAX_LOWER_DEGREES &&
    lower - upper >= MIN_BEND_DEGREES &&
    fit.miss <= MAX_MISS_M &&
    fit.lowerMiss <= MAX_LOWER_MISS_M &&
    fit.lowerMiss <= MAX_SHARE_OF_GABLED_MISS * fit.gabledLowerMiss &&
    fit.gabledLowerMiss >= MIN_GABLED_LOWER_MISS_M &&
    fit.lowerPoints >= MIN_LOWER_POINTS &&
    fit.rise >= MIN_RISE_M &&
    fit.rise * kneeShare(fit) >= MIN_LOWER_RISE_M
  );
}

/** Of the roof's height, from the eaves */
export function kneeShare(fit: Pick<GambrelFit, "knee" | "slope" | "lowerSlope">): number {
  const lower = fit.lowerSlope * (1 - fit.knee);
  return lower / (fit.slope * fit.knee + lower);
}

function clipBetween(ring: Point[], t: (p: Point) => number, lo: number, hi: number): Point[] {
  let out = ring;
  for (const [limit, keep] of [
    [lo, (x: number) => x >= lo - 1e-9],
    [hi, (x: number) => x <= hi + 1e-9],
  ] as const) {
    const next: Point[] = [];
    for (const [a, b] of ringEdges(out)) {
      const [ta, tb] = [t(a), t(b)];
      if (keep(ta)) {
        next.push(a);
      }
      if (keep(ta) !== keep(tb)) {
        const k = (limit - ta) / (tb - ta);
        next.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
      }
    }
    out = next;
  }
  return out;
}

export function gambrelFaces(outer: Point[], ridgeRad: number, kneeRunShare: number, kneeHeightShare: number): RoofFaces {
  return profileFaces(outer, ridgeRad, [
    [0, 1],
    [kneeRunShare, kneeHeightShare],
    [1, 0],
  ]);
}

/** The profile: from the ridge, [0, 1], out to the eaves, [1, 0] */
export function profileFaces(outer: Point[], ridgeRad: number, profile: [runShare: number, heightShare: number][]): RoofFaces {
  const [cos, sin] = [Math.cos(ridgeRad), Math.sin(ridgeRad)];
  const across = (p: Point) => -p[0] * sin + p[1] * cos;
  const ts = outer.map(across);
  const [t0, t1] = [Math.min(...ts), Math.max(...ts)];
  const middle = (t0 + t1) / 2;
  const run = (t1 - t0) / 2;
  const t = (p: Point) => across(p) - middle;
  const share = (p: Point) => {
    const d = Math.min(1, Math.abs(t(p)) / run);
    for (const [[d0, s0], [d1, s1]] of pairsOf(profile)) {
      if (d >= d1 || d1 <= d0) {
        continue;
      }
      return s0 + ((s1 - s0) * (d - d0)) / (d1 - d0);
    }
    return lastOf(profile)[1];
  };
  const pastEaves = run + 1;
  const cuts = profile.map(([d], i) => (i === profile.length - 1 ? pastEaves : d * run));
  const leftBands = pairsOf(cuts);
  const bands = [...leftBands.map(([from, to]): [number, number] => [-to, -from]).reverse(), ...leftBands];
  const faces: RoofFaces = { points: [], triangles: [] };
  for (const [lo, hi] of bands) {
    const piece = clipBetween(outer, t, lo, hi);
    if (piece.length < 3) {
      continue;
    }
    const start = faces.points.length / 3;
    for (const p of piece) {
      faces.points.push(p[0], p[1], Math.round(share(p) * 1000) / 1000);
    }
    for (const index of triangulate({ outer: piece, holes: [] })) {
      faces.triangles.push(start + index);
    }
  }
  return faces;
}

/** OSM does not tell where the knee is: about where the laser scanning finds it */
const TAGGED_KNEE_RUN_SHARE = 0.65;
const TAGGED_KNEE_HEIGHT_SHARE = 0.7;

export function drawTaggedGambrels(buildings: Building[]): number {
  let count = 0;
  for (const b of buildings) {
    if (!b.roofGambrel || b.roofAngle === undefined || !drawableByFaces(b)) {
      continue;
    }
    b.roofFaces = gambrelFaces(b.polygon.outer, (b.roofAngle * Math.PI) / 180, TAGGED_KNEE_RUN_SHARE, TAGGED_KNEE_HEIGHT_SHARE);
    delete b.roofShape;
    delete b.roofAngle;
    count++;
  }
  return count;
}

export function drawableByFaces(b: Building): boolean {
  const box = orientedBox(b.polygon.outer);
  return (
    b.roofShape === "gabled" &&
    b.roofAngle !== undefined &&
    !!b.roofHeight &&
    !b.roofFaces &&
    b.polygon.holes.length === 0 &&
    Math.abs(ringArea(b.polygon.outer)) >= GUESS_MIN_FILL * box.length * box.width
  );
}
