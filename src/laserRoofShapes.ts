import { storeyHeight } from "./ages.ts";
import { gambrelFaces, isGambrel, kneeShare, median, MIN_LOWER_RISE_M, type GambrelFit } from "./gambrelRoofs.ts";
import { inBoxFrame, orientedBox, ringArea, type Polygon } from "./geometry.ts";
import { GUESS_MIN_FILL, roofDegrees, type Building, type RoofShape } from "./osm.ts";
import { ridgeRoofs } from "./roofRidges.ts";
import { lowestTopOverBaseM } from "./roofTops.ts";
import { roofShareOf, wingRidges } from "./roofWings.ts";
import { firstOf, itemAt } from "./sequences.ts";

export interface LaserRoofShape {
  /** Missing: a flat roof */
  shape?: RoofShape;
  /**
   * Degrees counter-clockwise from the long side of the outline's oriented box: the ridge's direction, or the one a
   * skillion roof slopes down to
   */
  angle: number;
  /** From the eaves to the top (m) */
  rise: number;
  /** m above sea level */
  top: number;
  /** A roof of wings: the index of its cut in wingRidges */
  wings?: number;
  /** The knee's distance from the ridge, a share of the way to the eaves, and its share of the roof's height */
  gambrel?: { knee: number; height: number };
}

export const MIN_SHAPE_POINTS = 12;
const MIN_RISE_M = 1.2;
const MIN_SLOPE = Math.tan((10 * Math.PI) / 180);
const MAX_SLOPE = Math.tan((60 * Math.PI) / 180);
const MAX_SHARE_OF_FLAT_MISS = 0.6;
const MAX_MISS_M = 0.3;
/** Less than a tree's crown, whose points are there where the building is newer than the scanning */
const MAX_FLAT_MISS_M = 0.15;
const SIMPLER_SHAPE_MISS_RATIO = 1.15;
/** Slopes that rise further meet where no points are; a hipped roof's peak is small */
const MAX_OVER_POINTS_M = 1;
const TRIM_ROUNDS = 3;
const TRIM_TIMES = 3;
const TRIM_FLOOR_M = 0.3;

/** Kept in the cache's files; the fields as in LaserRoofShape */
export interface RoofFit {
  shape?: RoofShape;
  angle: number;
  rise: number;
  top: number;
  /** The points' median distance from the fit (m) */
  miss: number;
  /** Rise over run */
  slope: number;
  wings?: number;
}

type RoofPoint = [x: number, y: number, height: number];

function trimmedFit<F extends object>(points: RoofPoint[], fit: (kept: RoofPoint[]) => F | undefined, miss: (f: F, p: RoofPoint) => number): (F & { miss: number }) | undefined {
  let kept = points;
  let found: F | undefined;
  for (let round = 0; round <= TRIM_ROUNDS; round++) {
    const f = fit(kept);
    if (f === undefined) {
      return undefined;
    }
    found = f;
    const misses = points.map((p) => miss(f, p));
    const limit = Math.max(TRIM_TIMES * median(misses), TRIM_FLOOR_M);
    const next = points.filter((_, i) => itemAt(misses, i) <= limit);
    if (next.length < MIN_SHAPE_POINTS / 2 || next.length === kept.length) {
      break;
    }
    kept = next;
  }
  if (found === undefined) {
    return undefined;
  }
  const f = found;
  return { ...f, miss: median(points.map((p) => miss(f, p))) };
}

/** Fits z = top - slope * d(u, v) */
function fitDown(points: RoofPoint[], d: (u: number, v: number) => number): { top: number; slope: number; miss: number } | undefined {
  const fit = (kept: RoofPoint[]) => {
    let [n, sd, sz, sdd, sdz] = [0, 0, 0, 0, 0];
    for (const [u, v, z] of kept) {
      const x = d(u, v);
      [n, sd, sz, sdd, sdz] = [n + 1, sd + x, sz + z, sdd + x * x, sdz + x * z];
    }
    const det = n * sdd - sd * sd;
    const slope = det > 1e-9 ? -(n * sdz - sd * sz) / det : 0;
    return { top: (sz + slope * sd) / n, slope };
  };
  return trimmedFit(points, fit, (f, [u, v, z]) => Math.abs(z - (f.top - f.slope * d(u, v))));
}

/** Fits z = c + gu * u + gv * v */
function fitPlane(points: RoofPoint[]): { c: number; gu: number; gv: number; miss: number } | undefined {
  const fit = (kept: RoofPoint[]) => {
    let [n, su, sv, sz, suu, svv, suv, suz, svz] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const [u, v, z] of kept) {
      [n, su, sv, sz] = [n + 1, su + u, sv + v, sz + z];
      [suu, svv, suv, suz, svz] = [suu + u * u, svv + v * v, suv + u * v, suz + u * z, svz + v * z];
    }
    const [mu, mv, mz] = [su / n, sv / n, sz / n];
    const [cuu, cvv, cuv, cuz, cvz] = [suu / n - mu * mu, svv / n - mv * mv, suv / n - mu * mv, suz / n - mu * mz, svz / n - mv * mz];
    const det = cuu * cvv - cuv * cuv;
    if (Math.abs(det) < 1e-9) {
      return undefined;
    }
    const gu = (cuz * cvv - cvz * cuv) / det;
    const gv = (cvz * cuu - cuz * cuv) / det;
    return { c: mz - gu * mu - gv * mv, gu, gv };
  };
  return trimmedFit(points, fit, (p, [u, v, z]) => Math.abs(z - (p.c + p.gu * u + p.gv * v)));
}

export function fitRoofShape(points: RoofPoint[], outline: Polygon): LaserRoofShape | undefined {
  return chooseRoofShape(fitRoofShapes(points, outline));
}

export function fitRoofShapes(points: RoofPoint[], outline: Polygon): RoofFit[] {
  if (points.length < MIN_SHAPE_POINTS) {
    return [];
  }
  const box = orientedBox(outline.outer);
  const local = inBoxFrame(points, outline.outer, box.angle);
  const [a, b] = [box.length / 2, box.width / 2];
  const fits: RoofFit[] = [];
  const flat = fitDown(local, () => 0);
  if (flat === undefined) {
    return [];
  }
  fits.push({ angle: 0, rise: 0, top: flat.top, miss: flat.miss, slope: 0 });
  // simplest first: chooseRoofShape takes the first that fits about as well as the best; d is the distance from the ridge
  const shapes: { shape: RoofShape; angle: number; d: (u: number, v: number) => number; run: number }[] = [
    { shape: "gabled", angle: 0, d: (_, v) => Math.abs(v), run: b },
    { shape: "gabled", angle: 90, d: (u) => Math.abs(u), run: a },
    { shape: "hipped", angle: 0, d: (u, v) => Math.max(Math.abs(v), Math.abs(u) - (a - b)), run: b },
    { shape: "pyramidal", angle: 0, d: (u, v) => Math.max((Math.abs(u) * b) / a, Math.abs(v)), run: b },
  ];
  for (const { shape, angle, d, run } of shapes) {
    const fit = fitDown(local, d);
    if (fit) {
      fits.push({ shape, angle, rise: fit.slope * run, top: fit.top, miss: fit.miss, slope: fit.slope });
    }
  }
  const plane = fitPlane(local);
  if (plane) {
    const slope = Math.hypot(plane.gu, plane.gv);
    const downRad = Math.atan2(-plane.gv, -plane.gu);
    const run = 2 * (a * Math.abs(Math.cos(downRad)) + b * Math.abs(Math.sin(downRad)));
    const top = Math.max(...[-a, a].flatMap((u) => [-b, b].map((v) => plane.c + plane.gu * u + plane.gv * v)));
    fits.push({ shape: "skillion", angle: (((downRad * 180) / Math.PI) % 360 + 360) % 360, rise: slope * run, top, miss: plane.miss, slope });
  }
  if (outline.holes.length === 0) {
    for (const [index, cut] of wingRidges(outline.outer).entries()) {
      for (const [shape, ridges] of [["gabled", cut.gabled], ["hipped", cut.hipped]] as const) {
        const share = ridges.length > 0 ? roofShareOf(outline.outer, ridges) : undefined;
        if (!share) {
          continue;
        }
        const on = points.filter(([e, n]) => share([e, n]) !== undefined);
        const fit = on.length >= MIN_SHAPE_POINTS ? fitDown(on, (e, n) => 1 - (share([e, n]) ?? 0)) : undefined;
        if (fit) {
          const miss = (fit.miss * on.length + flat.miss * (points.length - on.length)) / points.length;
          fits.push({ shape, angle: 0, rise: fit.slope, top: fit.top, miss, slope: fit.slope / cut.run, wings: index });
        }
      }
    }
  }
  const round = (x: number, by: number) => Math.round(x * by) / by;
  return fits.map((f) => ({ ...f, angle: round(f.angle, 10), rise: round(f.rise, 100), top: round(f.top, 100), miss: round(f.miss, 1000), slope: round(f.slope, 1000) }));
}

export function chooseRoofShape(fits: readonly RoofFit[], gambrel?: GambrelFit, pointsTop = Infinity): LaserRoofShape | undefined {
  const highest = pointsTop + MAX_OVER_POINTS_M;
  if (gambrel && isGambrel(gambrel) && gambrel.top <= highest) {
    const { angle, rise, top, knee } = gambrel;
    return { shape: "gabled", angle, rise, top, gambrel: { knee, height: Math.round(kneeShare(gambrel) * 1000) / 1000 } };
  }
  const flat = fits.find((f) => f.shape === undefined);
  if (flat === undefined) {
    return undefined;
  }
  const pitched = fits.filter(
    (f) => f.shape && f.rise >= MIN_RISE_M && f.slope >= MIN_SLOPE && f.slope <= MAX_SLOPE && f.miss <= MAX_MISS_M && f.miss <= MAX_SHARE_OF_FLAT_MISS * flat.miss && f.top <= highest,
  );
  if (pitched.length === 0) {
    return flat.miss <= MAX_FLAT_MISS_M ? { angle: 0, rise: 0, top: flat.top } : undefined;
  }
  const best = Math.min(...pitched.map((f) => f.miss));
  const { shape, angle, rise, top, wings } = pitched.find((f) => f.miss <= best * SIMPLER_SHAPE_MISS_RATIO) ?? firstOf(pitched);
  return { ...(shape && { shape }), angle, rise, top, ...(wings !== undefined && { wings }) };
}

export const MIN_SHAPED_AREA_M2 = 40;
const MAX_GAMBREL_SHARE_OF_HEIGHT = 0.7;

export interface LaserShapeMatch {
  pitched: number;
  flattened: number;
  /** Counted among the pitched too */
  gambrel: number;
}

/**
 * A guessed height gives way, a part's too. One counted from storeys does where they fit under the top (else it is
 * another building's, scanned before this one was built), but not a part's, so that the parts of a building meet
 */
function takesTop(b: Building, topOverBaseM: number): boolean {
  return b.heightEstimated ? topOverBaseM > MIN_RISE_M : b.heightFromLevels === true && !b.part && topOverBaseM >= b.minHeight + lowestTopOverBaseM(b);
}

const GAMBREL_PLINTH_M = 0.5;

/**
 * Lifts the eaves over the storeys, the ridge and the knee staying: the lower slopes are steep and their points few,
 * so where they end is told poorly
 */
function overStoreys(b: Building, rise: number, kneeHeightShare: number): { rise: number; kneeHeightShare: number } {
  const upper = rise * (1 - kneeHeightShare);
  const plinth = b.minHeight === 0 ? GAMBREL_PLINTH_M : 0;
  const room = b.height - b.minHeight - plinth - (b.levels ?? 1) * storeyHeight(b);
  const fitting = Math.min(rise, Math.max(room, upper + MIN_LOWER_RISE_M));
  return { rise: fitting, kneeHeightShare: 1 - upper / fitting };
}

export function applyLaserShapes(buildings: Building[], shapeOf: (b: Building) => LaserRoofShape | undefined): LaserShapeMatch {
  const result: LaserShapeMatch = { pitched: 0, flattened: 0, gambrel: 0 };
  for (const b of buildings) {
    const measured = shapeOf(b);
    const area = Math.abs(ringArea(b.polygon.outer));
    if (!measured || b.roofFaces || !b.roofShapeEstimated || area < MIN_SHAPED_AREA_M2 || b.base === undefined) {
      continue;
    }
    if (takesTop(b, measured.top - b.base)) {
      b.height = measured.top - b.base;
      delete b.heightEstimated;
      delete b.heightFromLevels;
      delete b.heightByType;
    }
    if (measured.shape === undefined) {
      if (b.roofShape) {
        delete b.roofShape;
        delete b.roofAngle;
        delete b.roofHeight;
        delete b.roofHeightEstimated;
        result.flattened++;
      }
      continue;
    }
    if (measured.wings !== undefined) {
      const cut = wingRidges(b.polygon.outer)[measured.wings];
      const roofHeight = Math.min(measured.rise, b.height / 2);
      const before = { roofShape: b.roofShape, roofAngle: b.roofAngle, roofHeight: b.roofHeight };
      b.roofHeight = roofHeight;
      if (cut && ridgeRoofs([b], measured.shape === "hipped" ? cut.hipped : cut.gabled) > 0) {
        delete b.roofHeightEstimated;
        result.pitched++;
      } else {
        Object.assign(b, before);
      }
      continue;
    }
    const box = orientedBox(b.polygon.outer);
    if (b.polygon.holes.length > 0 || area < GUESS_MIN_FILL * box.length * box.width) {
      continue;
    }
    const angle = box.angle + (measured.angle * Math.PI) / 180;
    if (measured.gambrel) {
      if (b.roofLevels === undefined) {
        // a register counts the storey in the roof among the walls'
        b.roofLevels = 1;
        if (b.levels !== undefined && b.levels > 1) {
          b.levels--;
        }
      }
      const { rise, kneeHeightShare } = overStoreys(b, Math.min(measured.rise, b.height * MAX_GAMBREL_SHARE_OF_HEIGHT), measured.gambrel.height);
      b.roofHeight = rise;
      b.roofFaces = gambrelFaces(b.polygon.outer, angle, measured.gambrel.knee, kneeHeightShare);
      delete b.roofShape;
      delete b.roofAngle;
      delete b.roofShapeEstimated;
      delete b.roofHeightEstimated;
      result.pitched++;
      result.gambrel++;
      continue;
    }
    b.roofShape = measured.shape;
    b.roofAngle = roofDegrees(angle);
    b.roofHeight = Math.min(measured.rise, b.height / 2);
    delete b.roofHeightEstimated;
    result.pitched++;
  }
  return result;
}
