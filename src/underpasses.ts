// The elevation model may have an underpass as an open gully through the embankment, into which the ways over it would
// dip: over a short tunnel for people the ground is spanned from one rim of the gully to the other.
import { distancesAlong, grownRect, indexOwnBoxes, lineCrossings, lineLength, nearestOnLine, pointKey, type Point } from "./geometry.ts";
import type { HeightAt } from "./ground.ts";
import { bounds } from "./osm.ts";
import { profileOf } from "./profile.ts";
import { meetingGroups } from "./tunnels.ts";
import { userOf, type Way } from "./ways.ts";

const MAX_UNDERPASS_LENGTH_M = 60;
const RIM_REACH_M = 16;
const RIM_STEP_M = 1;
/** Steeper than any way over a gully */
const MIN_SIDE_GRADE = 0.12;
const MIN_GULLY_DEPTH_M = 0.5;
const EASE_FROM_MOUTH_M = 2;
const MIN_CROSSING_RAD = Math.PI / 6;

interface Crossing {
  at: Point;
  direction: Point;
}

interface Underpass {
  /** A copy: later stages add points to the way's own */
  line: Point[];
  distances: number[];
  startIsMouth: boolean;
  endIsMouth: boolean;
  crossings: Crossing[];
}

function directionOf(a: Point, b: Point): Point {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
}

function crossingsOf(tunnel: Way, over: readonly Way[]): Crossing[] {
  return over.flatMap((way) =>
    lineCrossings(tunnel.line, way.line).flatMap((at) => {
      const { segment } = nearestOnLine(way.line, at);
      const under = nearestOnLine(tunnel.line, at).segment;
      const direction = directionOf(way.line[segment], way.line[segment + 1]);
      const [ue, un] = directionOf(tunnel.line[under], tunnel.line[under + 1]);
      return Math.abs(direction[0] * ue + direction[1] * un) < Math.cos(MIN_CROSSING_RAD) ? [{ at, direction }] : [];
    }),
  );
}

function rim(from: Point, [ue, un]: Point, sign: 1 | -1, below: HeightAt): { d: number; height: number } | undefined {
  let best: { d: number; height: number } | undefined;
  for (let d = 0; d <= RIM_REACH_M; d += RIM_STEP_M) {
    const height = below(from[0] + ue * sign * d, from[1] + un * sign * d);
    if (height !== undefined && (!best || height - best.height > MIN_SIDE_GRADE * (d - best.d))) {
      best = { d, height };
    }
  }
  return best;
}

/** The height between the gully's rims, s meters in the direction from a point on the tunnel's line; undefined past them */
function spanned(from: Point, direction: Point, s: number, below: HeightAt): number | undefined {
  const [ahead, behind] = [rim(from, direction, 1, below), rim(from, direction, -1, below)];
  if (!ahead || !behind || s >= ahead.d || s <= -behind.d) {
    return undefined;
  }
  return behind.height + ((ahead.height - behind.height) * (s + behind.d)) / (ahead.d + behind.d);
}

/** Where the line through p in a direction meets the tunnel's, s meters from p, t meters along the tunnel */
function ontoTunnel({ line, distances }: Underpass, p: Point, [ue, un]: Point): { from: Point; s: number; t: number } | undefined {
  let best: { from: Point; s: number; t: number } | undefined;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const [de, dn] = [line[i + 1][0] - a[0], line[i + 1][1] - a[1]];
    const cross = de * un - dn * ue;
    if (Math.abs(cross) < 1e-9) {
      continue;
    }
    const share = ((p[0] - a[0]) * un - (p[1] - a[1]) * ue) / cross;
    if (share < 0 || share > 1) {
      continue;
    }
    const from: Point = [a[0] + de * share, a[1] + dn * share];
    const s = (p[0] - from[0]) * ue + (p[1] - from[1]) * un;
    if (Math.abs(s) <= RIM_REACH_M && (!best || Math.abs(s) < Math.abs(best.s))) {
      best = { from, s, t: distances[i] + (distances[i + 1] - distances[i]) * share };
    }
  }
  return best;
}

function findUnderpasses(ways: readonly Way[], below: HeightAt): Underpass[] {
  const tunnels = ways.filter((w) => profileOf(w).kind === "bored" && w.line.length >= 2);
  const over = ways.filter((w) => profileOf(w).kind === "ground" && userOf(w) !== "people" && w.line.length >= 2);
  const near = indexOwnBoxes(over.map((w) => bounds(w.line)));
  const underpasses: Underpass[] = [];
  for (const { ways: group } of meetingGroups(tunnels)) {
    if (group.some((w) => userOf(w) !== "people") || group.reduce((sum, w) => sum + lineLength(w.line), 0) > MAX_UNDERPASS_LENGTH_M) {
      continue;
    }
    const found = group.map((way): Underpass => {
      const isMouth = (p: Point) => !group.some((w) => w !== way && w.line.some((q) => pointKey(q) === pointKey(p)));
      return {
        line: [...way.line],
        distances: distancesAlong(way.line),
        startIsMouth: isMouth(way.line[0]),
        endIsMouth: isMouth(way.line[way.line.length - 1]),
        crossings: crossingsOf(way, near(bounds(way.line)).map((i) => over[i])),
      };
    });
    const deep = ({ at, direction }: Crossing) => (spanned(at, direction, 0, below) ?? -Infinity) - (below(...at) ?? Infinity) >= MIN_GULLY_DEPTH_M;
    underpasses.push(...found.filter(({ crossings }) => crossings.some(deep)));
  }
  return underpasses;
}

export function fillOverUnderpasses(ways: readonly Way[], below: HeightAt): { count: number; heightAt: HeightAt } {
  const underpasses = findUnderpasses(ways, below);
  const near = indexOwnBoxes(underpasses.map(({ line }) => grownRect(bounds(line), RIM_REACH_M)));
  const heightAt: HeightAt = (e, n) => {
    const h = below(e, n);
    if (h === undefined) {
      return h;
    }
    let top = h;
    for (const i of near({ minX: e, minY: n, maxX: e, maxY: n })) {
      const underpass = underpasses[i];
      const { crossings, distances, startIsMouth, endIsMouth } = underpass;
      const away = ({ at }: Crossing) => Math.hypot(at[0] - e, at[1] - n);
      const { direction } = crossings.reduce((best, c) => (away(c) < away(best) ? c : best));
      const on = ontoTunnel(underpass, [e, n], direction);
      const height = on && spanned(on.from, direction, on.s, below);
      if (on && height !== undefined) {
        const inside = Math.min(startIsMouth ? on.t : Infinity, endIsMouth ? distances[distances.length - 1] - on.t : Infinity);
        top = Math.max(top, h + (height - h) * Math.min(1, inside / EASE_FROM_MOUTH_M));
      }
    }
    return top;
  };
  return { count: underpasses.length, heightAt };
}
