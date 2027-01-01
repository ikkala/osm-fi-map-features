// Railways rise and fall gently, so a line's bed is the ground averaged along it
import { densify, distancesAlong, pointAt, pushTo, type Point } from "./geometry.ts";
import type { Rail } from "./osm.ts";
import { profileOf } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { TRAMWAYS } from "./ways.ts";

const BED_KINDS = new Set(["rail", "narrow_gauge", "preserved", "subway", "tram", "light_rail"]);
const BED_WINDOW_M = 30;
const SAMPLE_M = 2;
const BED_STEP_M = 10;
const MAX_BURY_M = 0.5;
const END_RADIUS_M = 10;
const TOLERANCE_M = 0.05;
const TRAM_TOLERANCE_M = 0.02;
const MIN_TRAM_CURVE_RADIUS_M = 300;
const MAX_ROUNDING_SWEEPS = 2000;
/** More than the simplified line strays from the line as mapped */
const BRANCH_M = 0.5;

/** `reversed`: the line runs against the chain */
type Member = { rail: Rail; reversed: boolean };

/**
 * Also reshapes the lines. `ceilingAt` limits only tramways' beds; a point that `others` (the roads' lines) or another
 * rail has stays in a tramway's line, a level crossing or a junction. Returns how many lines got a bed.
 */
export function setTrackBeds(
  rails: Rail[],
  heightAt: (e: number, n: number) => number | undefined,
  ceilingAt: (p: Point, layer: number) => number | undefined = () => undefined,
  others: Point[][] = [],
): number {
  const key = (p: Point) => `${p[0]},${p[1]}`;
  const used = new Map<string, number>();
  for (const line of [...rails.map((r) => r.line), ...others]) {
    for (const p of new Set(line.map(key))) {
      used.set(p, (used.get(p) ?? 0) + 1);
    }
  }
  const meets = (p: Point) => (used.get(key(p)) ?? 0) > 1;
  const decks = new Map<string, number>();
  for (const rail of rails) {
    const heights = rail.deck ?? rail.floor;
    if (heights && rail.line.length >= 2) {
      decks.set(key(firstOf(rail.line)), firstOf(heights));
      decks.set(key(lastOf(rail.line)), lastOf(heights));
    }
  }
  const ends = new Map<string, number | undefined>();
  const endHeight = (p: Point) => {
    if (!ends.has(key(p))) {
      ends.set(key(p), decks.get(key(p)) ?? averageAround(p, heightAt));
    }
    return ends.get(key(p));
  };

  const eligible = rails.filter((rail) => BED_KINDS.has(rail.kind) && profileOf(rail).kind === "ground" && rail.line.length >= 2);
  const lines = new Map(eligible.map((rail) => [rail, rail.line]));
  const tramMiddles = new Map<string, Rail>();
  for (const rail of eligible) {
    if (TRAMWAYS.has(rail.kind)) {
      for (const p of rail.line.slice(1, -1)) {
        tramMiddles.set(key(p), rail);
      }
    }
  }
  const all = chains(eligible, new Set(decks.keys()));
  let count = 0;
  for (const chain of all) {
    if (setChainBed(chain, heightAt, endHeight, ceilingAt, meets)) {
      count += chain.length;
    }
  }
  // a tramway branching off another's middle ends at that one's bed, which it has only now
  for (const chain of all) {
    const [first, last] = [firstOf(chain), lastOf(chain)];
    const firstLine = lines.get(first.rail) ?? first.rail.line;
    const lastLine = lines.get(last.rail) ?? last.rail.line;
    const chainEnds = [first.reversed ? lastOf(firstLine) : firstOf(firstLine), last.reversed ? firstOf(lastLine) : lastOf(lastLine)];
    let branches = false;
    for (const p of chainEnds) {
      const main = tramMiddles.get(key(p));
      const h = main && !chain.some((m) => m.rail === main) && !decks.has(key(p)) ? bedAt(main, p) : undefined;
      if (h !== undefined) {
        ends.set(key(p), h);
        branches = true;
      }
    }
    if (branches) {
      for (const { rail } of chain) {
        rail.line = lines.get(rail) ?? rail.line;
      }
      setChainBed(chain, heightAt, endHeight, ceilingAt, meets);
    }
  }
  return count;
}

function bedAt(rail: Rail, p: Point): number | undefined {
  const { line, bed } = rail;
  if (!bed) {
    return undefined;
  }
  let best: { off: number; h: number } | undefined;
  for (const [i, [a, c]] of pairsOf(line).entries()) {
    const length2 = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2;
    const t = length2 > 0 ? Math.min(Math.max(((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / length2, 0), 1) : 0;
    const off = Math.hypot(a[0] + (c[0] - a[0]) * t - p[0], a[1] + (c[1] - a[1]) * t - p[1]);
    if (!best || off < best.off) {
      const start = itemAt(bed, i);
      best = { off, h: start + (itemAt(bed, i + 1) - start) * t };
    }
  }
  return best && best.off <= BRANCH_M ? best.h : undefined;
}

function chains(rails: Rail[], deckEnds: Set<string>): Member[][] {
  const key = (p: Point) => `${p[0]},${p[1]}`;
  const trams = rails.filter((r) => TRAMWAYS.has(r.kind));
  const byEnd = new Map<string, Rail[]>();
  for (const rail of trams) {
    for (const p of [firstOf(rail.line), lastOf(rail.line)]) {
      pushTo(byEnd, key(p), rail);
    }
  }
  const onward = (rail: Rail, p: Point): Rail | undefined => {
    const there = byEnd.get(key(p)) ?? [];
    const other = there.find((r) => r !== rail);
    return there.length === 2 && other && !deckEnds.has(key(p)) ? other : undefined;
  };
  const out: Member[][] = rails.filter((r) => !TRAMWAYS.has(r.kind)).map((rail) => [{ rail, reversed: false }]);
  const done = new Set<Rail>();
  for (const start of trams) {
    if (done.has(start)) {
      continue;
    }
    let first = start;
    let reversed = false;
    const seen = new Set([start]);
    for (;;) {
      const p: Point = reversed ? lastOf(first.line) : firstOf(first.line);
      const before: Rail | undefined = onward(first, p);
      if (!before || seen.has(before)) {
        break;
      }
      seen.add(before);
      reversed = key(firstOf(before.line)) === key(p);
      first = before;
    }
    const chain: Member[] = [];
    let rail: Rail | undefined = first;
    let backwards = reversed;
    while (rail && !done.has(rail)) {
      done.add(rail);
      chain.push({ rail, reversed: backwards });
      const end = backwards ? firstOf(rail.line) : lastOf(rail.line);
      const next = onward(rail, end);
      backwards = next !== undefined && key(lastOf(next.line)) === key(end);
      rail = next;
    }
    out.push(chain);
  }
  return out;
}

/** Returns false where the chain has no ground */
function setChainBed(
  chain: Member[],
  heightAt: (e: number, n: number) => number | undefined,
  endHeight: (p: Point) => number | undefined,
  ceilingAt: (p: Point, layer: number) => number | undefined,
  meets: (p: Point) => boolean,
): boolean {
  const line: Point[] = [];
  const spans: (Member & { from: number; to: number })[] = [];
  for (const { rail, reversed } of chain) {
    const points = densify(reversed ? [...rail.line].reverse() : rail.line, BED_STEP_M);
    const from = Math.max(0, line.length - 1);
    line.push(...(line.length > 0 ? points.slice(1) : points));
    spans.push({ rail, reversed, from, to: line.length - 1 });
  }
  const along = distancesAlong(line);
  const length = lastOf(along);
  const samples: { d: number; h: number }[] = [];
  const steps = Math.max(1, Math.ceil(length / SAMPLE_M));
  for (let k = 0; k <= steps; k++) {
    const d = (length * k) / steps;
    const h = heightAt(...pointAt(line, along, d));
    if (h !== undefined) {
      samples.push({ d, h });
    }
  }
  const first = endHeight(firstOf(line));
  const last = endHeight(lastOf(line));
  if (samples.length === 0 || first === undefined || last === undefined) {
    return false;
  }
  const average = (d: number) => {
    const near = samples.filter((s) => Math.abs(s.d - d) <= BED_WINDOW_M / 2);
    return near.length > 0 ? near.reduce((sum, s) => sum + s.h, 0) / near.length : undefined;
  };
  const [atStart, atEnd] = [average(0), average(length)];
  const half = BED_WINDOW_M / 2;
  const bed = line.map((p, i) => {
    const d = itemAt(along, i);
    const ground = heightAt(...p);
    const smooth = average(d) ?? ground ?? first;
    const toStart = atStart === undefined ? 0 : (first - atStart) * Math.max(0, 1 - d / half);
    const toEnd = atEnd === undefined ? 0 : (last - atEnd) * Math.max(0, 1 - (length - d) / half);
    const h = i === 0 ? first : i === line.length - 1 ? last : smooth + toStart + toEnd;
    return ground === undefined || i === 0 || i === line.length - 1 ? h : Math.max(h, ground - MAX_BURY_M);
  });
  const tram = TRAMWAYS.has(firstOf(chain).rail.kind);
  if (tram) {
    // the lowest ceiling along a point's segments on either side, so that the bed between the points stays under it too
    const ceilings = spans.flatMap(({ rail, from, to }) => {
      const [start, end] = [itemAt(along, from), itemAt(along, to)];
      return samples.filter((s) => s.d >= start && s.d <= end).map((s) => ({ d: s.d, c: ceilingAt(pointAt(line, along, s.d), rail.layer) }));
    });
    const ceiling = along.map((_, i) => {
      const from = itemAt(along, Math.max(0, i - 1));
      const to = itemAt(along, Math.min(along.length - 1, i + 1));
      const under = ceilings.filter((s) => s.c !== undefined && s.d >= from && s.d <= to).map((s) => s.c ?? Infinity);
      return under.length > 0 ? Math.min(...under) : Infinity;
    });
    // the curves cannot pass under a deck too near the line's ends
    const rounded = [...bed];
    if (round(rounded, along, ceiling)) {
      bed.splice(0, bed.length, ...rounded);
    } else {
      round(bed, along, along.map(() => Infinity));
    }
  }
  for (const { rail, reversed, from, to } of spans) {
    const points = line.slice(from, to + 1);
    const heights = bed.slice(from, to + 1);
    if (reversed) {
      points.reverse();
      heights.reverse();
    }
    const kept = keptIndices(points, heights, tram ? TRAM_TOLERANCE_M : TOLERANCE_M, (p) => tram && meets(p));
    rail.line = kept.map((i) => itemAt(points, i));
    rail.bed = kept.map((i) => itemAt(heights, i));
  }
  return true;
}

/** To vertical curves, by the least change of a point and its neighbours. Returns whether the heights settled. */
function round(heights: number[], along: number[], ceiling: number[]): boolean {
  const last = heights.length - 1;
  const joints = pairsOf(pairsOf(along)).flatMap(([[start, middle], [, end]], k) => {
    const i = k + 1;
    const [a, b] = [middle - start, end - middle];
    if (a <= 0 || b <= 0) {
      return [];
    }
    const [before, after] = [b / (a + b), a / (a + b)];
    const [wb, wa] = [i - 1 > 0 ? before : 0, i + 1 < last ? after : 0];
    return [{ i, before, after, wb, wa, norm: wb * wb + 1 + wa * wa, bend: (a * b) / (2 * MIN_TRAM_CURVE_RADIUS_M) }];
  });
  for (let sweep = 0; sweep < MAX_ROUNDING_SWEEPS; sweep++) {
    let moved = 0;
    for (const { i, before, after, wb, wa, norm, bend } of joints) {
      const previous = itemAt(heights, i - 1);
      const h = itemAt(heights, i);
      const next = itemAt(heights, i + 1);
      const off = h - before * previous - after * next;
      const excess = off > bend ? off - bend : off < -bend ? off + bend : 0;
      if (excess === 0) {
        continue;
      }
      heights[i - 1] = previous + (excess * wb) / norm;
      heights[i] = h - excess / norm;
      heights[i + 1] = next + (excess * wa) / norm;
      moved = Math.max(moved, Math.abs(excess));
    }
    for (let i = 1; i < last; i++) {
      const over = itemAt(heights, i) - itemAt(ceiling, i);
      if (over > 0) {
        moved = Math.max(moved, over);
        heights[i] = itemAt(ceiling, i);
      }
    }
    if (moved < 1e-4) {
      return true;
    }
  }
  return false;
}

function averageAround(p: Point, heightAt: (e: number, n: number) => number | undefined): number | undefined {
  let sum = 0;
  let count = 0;
  for (let dx = -END_RADIUS_M; dx <= END_RADIUS_M; dx += SAMPLE_M) {
    for (let dy = -END_RADIUS_M; dy <= END_RADIUS_M; dy += SAMPLE_M) {
      const h = Math.hypot(dx, dy) <= END_RADIUS_M ? heightAt(p[0] + dx, p[1] + dy) : undefined;
      if (h !== undefined) {
        sum += h;
        count++;
      }
    }
  }
  return count > 0 ? sum / count : undefined;
}

function keptIndices(line: Point[], heights: number[], tolerance: number, keep: (p: Point) => boolean): number[] {
  const kept = [0];
  let from = 0;
  while (from < line.length - 1) {
    let to = from + 1;
    while (to + 1 < line.length && !keep(itemAt(line, to)) && straight(line, heights, from, to + 1, tolerance)) {
      to++;
    }
    kept.push(to);
    from = to;
  }
  return kept;
}

function straight(line: Point[], heights: number[], from: number, to: number, tolerance: number): boolean {
  const [a, c] = [itemAt(line, from), itemAt(line, to)];
  const [start, end] = [itemAt(heights, from), itemAt(heights, to)];
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  for (let i = from + 1; i < to; i++) {
    const p = itemAt(line, i);
    const t = length > 0 ? ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / (length * length) : 0;
    const off = Math.hypot(a[0] + (c[0] - a[0]) * t - p[0], a[1] + (c[1] - a[1]) * t - p[1]);
    const h = start + (end - start) * t;
    if (off > tolerance || Math.abs(h - itemAt(heights, i)) > tolerance) {
      return false;
    }
  }
  return true;
}
