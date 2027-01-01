import { distancesAlong, pointKey, pushTo, type Point } from "./geometry.ts";
import type { Barrier } from "./osm.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";

export const STRETCH_M = 1;
export const BUILDING_WALL_REACH_M = 8;
/** The model smooths a high wall's step over more, wider still where two meet */
const RETAINING_WALL_REACH_M = 12;
/** A meter out: a slope climbs or falls at least this much */
export const FLAT_M = 0.2;
export const MIN_STEP_M = 0.5;
const LEG_TURN_RAD = Math.PI / 3;
const LOW_SIDE_LOOK_M = 3;
const EASE_M = 4;
const OVERREACH_M = 2;
const RISE_M = 1;
const BESIDE_M = 15;
/** A wall may be drawn a little behind the model's edge, level ground on its low side before the slope starts */
const LEAD_M = 3;
/** A stretch stepped alone on its wall, its foot farther out, has the foot of a bank going on past the wall */
const LONE_FOOT_M = 6;
const CELL_M = 16;

/** A stretch of a wall, from a to b */
export interface GroundStep {
  /** The wall's OSM element */
  wall: string;
  a: Point;
  b: Point;
  /** The low side: 1 on the left going from a to b, -1 on the right */
  low: 1 | -1;
  /** The slope's foot, m above sea level */
  foot: number;
  /** From the wall (m): 0, as topIn, where the ground is left as it is */
  footOut: number;
  /** The slope's top, m above sea level */
  top: number;
  topIn: number;
  /** The wall's own top (m above sea level), where its height is known: it holds up no ground over that */
  holds?: number;
  /** The share of the step taken at a: less toward a free end of the wall */
  shareA: number;
  shareB: number;
}

const NO_STEP = { foot: 0, footOut: 0, top: 0, topIn: 0 };
const isStepped = (step: GroundStep) => step.footOut > 0 || step.topIn > 0;

/** The elevation model's grid smooths a wall into a slope several meters wide, on which the ways along it would lean */
export function groundSteps(barriers: readonly Barrier[], heightAt: (e: number, n: number) => number | undefined): GroundStep[] {
  const walls = barriers.filter((b) => b.kind === "retaining_wall" && b.line.length >= 2);
  const ends = new Map<string, number>();
  for (const wall of walls) {
    for (const p of [firstOf(wall.line), lastOf(wall.line)]) {
      ends.set(pointKey(p), (ends.get(pointKey(p)) ?? 0) + 1);
    }
  }
  const free = (p: Point) => (ends.get(pointKey(p)) ?? 0) < 2;
  const joined = walls.map((_, i) => i);
  const root = (i: number): number => {
    const next = itemAt(joined, i);
    return next === i ? i : (joined[i] = root(next));
  };
  const endOf = new Map<string, number>();
  for (const [i, wall] of walls.entries()) {
    for (const p of [firstOf(wall.line), lastOf(wall.line)]) {
      const other = endOf.get(pointKey(p));
      if (other === undefined) {
        endOf.set(pointKey(p), i);
      } else {
        joined[root(i)] = root(other);
      }
    }
  }
  const steps: GroundStep[] = [];
  const steppedByLine = new Map<number, { step: GroundStep; up: number[] }[]>();
  for (const [w, wall] of walls.entries()) {
    const line = wall.line;
    const lengths = distancesAlong(line);
    const total = lastOf(lengths);
    const [freeStart, freeEnd] = [free(firstOf(line)), free(lastOf(line))];
    const share = (d: number) => Math.min(1, freeStart ? d / EASE_M : 1, freeEnd ? (total - d) / EASE_M : 1);
    const stretches: { a: Point; b: Point; left: number[]; right: number[]; shareA: number; shareB: number; leg: number }[] = [];
    // each leg between sharp turns has its own low side: a wall may be drawn round its body, its faces one way and back
    let leg = 0;
    for (const [i, [a, b]] of pairsOf(line).entries()) {
      const before = line[i - 1];
      if (before) {
        const [u, v] = [Math.atan2(a[1] - before[1], a[0] - before[0]), Math.atan2(b[1] - a[1], b[0] - a[0])];
        const turn = Math.abs(Math.atan2(Math.sin(v - u), Math.cos(v - u)));
        leg += turn > LEG_TURN_RAD ? 1 : 0;
      }
      const start = itemAt(lengths, i);
      const length = itemAt(lengths, i + 1) - start;
      if (length === 0) {
        continue;
      }
      const [ue, un] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const count = Math.ceil(length / STRETCH_M);
      for (let k = 0; k < count; k++) {
        const [t0, t1] = [k / count, (k + 1) / count];
        const p0: Point = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        const p1: Point = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        const mid: Point = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
        const out = (side: number) => {
          const heights: number[] = [];
          for (let d = 0; d <= RETAINING_WALL_REACH_M; d++) {
            const h = heightAt(mid[0] - un * side * d, mid[1] + ue * side * d);
            if (h === undefined) {
              break;
            }
            heights.push(h);
          }
          return heights;
        };
        stretches.push({ a: p0, b: p1, left: out(1), right: out(-1), shareA: share(start + length * t0), shareB: share(start + length * t1), leg });
      }
    }
    const near = (heights: number[]) => itemAt(heights, Math.min(heights.length - 1, LOW_SIDE_LOOK_M));
    const leans = new Map<number, number>();
    for (const s of stretches) {
      if (s.left.length > 0 && s.right.length > 0) {
        leans.set(s.leg, (leans.get(s.leg) ?? 0) + near(s.left) - near(s.right));
      }
    }
    const wallSteps: { step: GroundStep; up: number[] }[] = [];
    for (const s of stretches) {
      const low = (leans.get(s.leg) ?? 0) < 0 ? 1 : -1;
      const [down, up] = low === 1 ? [s.left, s.right] : [s.right, s.left];
      const footOut = slopeEnd(down, -1, LEAD_M);
      const holds = footOut === undefined || wall.heightEstimated ? undefined : itemAt(down, footOut) + wall.height;
      const slopeIn = slopeEnd(up, 1);
      const over = holds === undefined ? -1 : up.findIndex((h) => h >= holds);
      const topIn = slopeIn !== undefined && over >= 0 ? Math.min(slopeIn, over) : slopeIn;
      const stepped = footOut !== undefined && topIn !== undefined && itemAt(up, topIn) - itemAt(down, footOut) >= MIN_STEP_M;
      // a stretch with no step is kept too, or the ground beside it would be taken for a stepped one's
      const step: GroundStep = {
        wall: wall.osm,
        a: s.a,
        b: s.b,
        low,
        ...(stepped ? { foot: itemAt(down, footOut), footOut, top: Math.min(itemAt(up, topIn), holds ?? Infinity), topIn } : NO_STEP),
        ...(holds === undefined ? {} : { holds }),
        shareA: s.shareA,
        shareB: s.shareB,
      };
      wallSteps.push({ step, up });
    }
    const lone = wallSteps.filter(({ step }, i) => {
      const [before, after] = [wallSteps[i - 1], wallSteps[i + 1]];
      return step.footOut >= LONE_FOOT_M && before && after && !isStepped(before.step) && !isStepped(after.step);
    });
    for (const { step } of lone) {
      Object.assign(step, NO_STEP);
    }
    for (const found of wallSteps) {
      steps.push(found.step);
      if (isStepped(found.step)) {
        pushTo(steppedByLine, root(w), found);
      }
    }
  }
  for (const line of steppedByLine.values()) {
    leaveGroundRisingBehind(line);
  }
  return steps;
}

/**
 * A stretch whose slope reaches much further in and higher than those near it on both sides has ground rising on
 * behind the wall: it is stepped only as far in as they are
 */
function leaveGroundRisingBehind(line: { step: GroundStep; up: number[] }[]): void {
  const mid = ({ a, b }: GroundStep): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const cuts = line.map(({ step }) => {
    const [me, mn] = mid(step);
    const [de, dn] = [step.b[0] - step.a[0], step.b[1] - step.a[1]];
    let before: number | undefined;
    let after: number | undefined;
    for (const { step: other } of line) {
      const [oe, on] = mid(other);
      if (other.topIn + OVERREACH_M >= step.topIn || other.top + RISE_M >= step.top || Math.hypot(oe - me, on - mn) > BESIDE_M) {
        continue;
      }
      if ((oe - me) * de + (on - mn) * dn < 0) {
        before = Math.max(before ?? 0, other.topIn);
      } else {
        after = Math.max(after ?? 0, other.topIn);
      }
    }
    return before !== undefined && after !== undefined ? Math.max(before, after) : undefined;
  });
  for (const [i, { step, up }] of line.entries()) {
    const cut = cuts[i];
    if (cut === undefined) {
      continue;
    }
    const top = itemAt(up, cut);
    if (top - step.foot >= MIN_STEP_M) {
      step.topIn = cut;
      step.top = top;
    } else {
      Object.assign(step, NO_STEP);
    }
  }
}

/**
 * How far out the ground, its heights a meter apart, stops falling (sign -1) or climbing (1). Undefined where it does
 * not: a bank going on past the wall, not the wall smoothed
 */
export function slopeEnd(heights: number[], sign: 1 | -1, leadM = 0): number | undefined {
  const isFlat = pairsOf(heights).map(([h, next]) => (next - h) * sign < FLAT_M);
  let start = 0;
  while (start < leadM && isFlat[start]) {
    start++;
  }
  for (let d = start < leadM ? start : 0; d + 1 < isFlat.length; d++) {
    if (isFlat[d] && isFlat[d + 1]) {
      return d;
    }
  }
  return undefined;
}

export function stepAtWalls(
  heightAt: (e: number, n: number) => number | undefined,
  steps: readonly GroundStep[],
): (e: number, n: number) => number | undefined {
  if (!steps.some(isStepped)) {
    return heightAt;
  }
  const cells = stepCells(steps);
  return (e, n) => {
    const h = heightAt(e, n);
    const near = h === undefined ? undefined : cells.get(cellKey(cell(e), cell(n)));
    if (h === undefined || !near) {
      return h;
    }
    // measured past the stretches' ends too, so that those of a turning wall leave no gap
    let nearest: { step: GroundStep; shareAlong: number; distance: number; high: boolean } | undefined;
    for (const step of near) {
      const at = besideStep(step, e, n);
      if (at.distance < (nearest?.distance ?? Infinity)) {
        nearest = { step, ...at };
      }
    }
    if (!nearest) {
      return h;
    }
    const { step, shareAlong, distance, high } = nearest;
    if (!high) {
      return distance < step.footOut && h > step.foot ? h - (h - step.foot) * shareAt(step, shareAlong) : h;
    }
    // not the nearest's top alone: inside a corner the model smooths two walls' steps together, and one's slope may
    // be followed out along the other's
    const holds = step.holds ?? Infinity;
    let raised = h;
    for (const other of near) {
      const at = other === step ? nearest : besideStep(other, e, n);
      const top = Math.min(other.top, holds);
      if (at.high && at.distance < other.topIn && h < top) {
        raised = Math.max(raised, h + (top - h) * shareAt(other, at.shareAlong));
      }
    }
    return raised;
  };
}

function besideStep(step: GroundStep, e: number, n: number): { shareAlong: number; distance: number; high: boolean } {
  const [de, dn] = [step.b[0] - step.a[0], step.b[1] - step.a[1]];
  const t = Math.max(0, Math.min(1, ((e - step.a[0]) * de + (n - step.a[1]) * dn) / (de * de + dn * dn)));
  const left = de * (n - step.a[1]) - dn * (e - step.a[0]) > 0;
  return { shareAlong: t, distance: Math.hypot(e - step.a[0] - de * t, n - step.a[1] - dn * t), high: left !== (step.low === 1) };
}

const shareAt = (step: GroundStep, shareAlong: number) => step.shareA + (step.shareB - step.shareA) * shareAlong;

const cell = (v: number) => Math.floor(v / CELL_M);
const cellKey = (x: number, y: number) => (x + 0x8000) * 0x10000 + (y + 0x8000);
/** Kept, as every tile's ground is stepped at the same list */
const stepCellsOf = new WeakMap<readonly GroundStep[], Map<number, GroundStep[]>>();

function stepCells(steps: readonly GroundStep[]): Map<number, GroundStep[]> {
  const known = stepCellsOf.get(steps);
  if (known) {
    return known;
  }
  const cells = new Map<number, GroundStep[]>();
  for (const step of steps) {
    const reach = RETAINING_WALL_REACH_M;
    for (let x = cell(Math.min(step.a[0], step.b[0]) - reach); x <= cell(Math.max(step.a[0], step.b[0]) + reach); x++) {
      for (let y = cell(Math.min(step.a[1], step.b[1]) - reach); y <= cell(Math.max(step.a[1], step.b[1]) + reach); y++) {
        pushTo(cells, cellKey(x, y), step);
      }
    }
  }
  stepCellsOf.set(steps, cells);
  return cells;
}
