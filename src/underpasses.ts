// The ground over underpasses. The elevation model may have an underpass as an open gully through the embankment over
// it, where OSM has a short tunnel under ways on the ground: they would dip into the gully. Over a short tunnel for
// people the ground is spanned from the gully's one rim to the other, in the direction of the nearest way for vehicles
// crossing over it, and only raised. Longer tunnels and vehicles' own are left as the model has them, as are those in
// cuts under lids (cuts.ts), whose ways over them are bridges, and those under bridges (bareGround.ts).
import { distancesAlong, grownRect, indexOwnBoxes, lineCrossings, lineLength, nearestOnLine, pointKey, type Point } from "./geometry.ts";
import type { HeightAt } from "./ground.ts";
import { bounds } from "./osm.ts";
import { profileOf } from "./profile.ts";
import { meetingGroups } from "./tunnels.ts";
import { userOf, type Way } from "./ways.ts";

/** Tunnels meeting end to end are an underpass up to this long together (m) */
const MAX_LENGTH_M = 60;
/** A gully's rim is within this of the tunnel's line (m), looked for at these steps */
const RIM_REACH_M = 16;
const RIM_STEP_M = 1;
/** A gully's side rises more steeply than this, a way over it less */
const SIDE_GRADE = 0.12;
/** A gully is at least this deep where a way crosses it (m) */
const MIN_DEPTH_M = 0.5;
/** The ground is eased up to the span over this from the underpass's mouths (m) */
const EASE_M = 2;
/** A way crosses over the tunnel where it turns more than this off its line (rad) */
const CROSSING_RAD = Math.PI / 6;

interface Crossing {
  at: Point;
  /** Unit vector along the way crossing over */
  along: Point;
}

interface Underpass {
  /** The tunnel's line as it was when the ground was laid: later stages add points to the way's */
  line: Point[];
  distances: number[];
  /** Whether the line's first and last points are mouths, no other tunnel going on from them */
  mouths: [boolean, boolean];
  crossings: Crossing[];
}

function direction(a: Point, b: Point): Point {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
}

/** Where the ways over a tunnel cross it, not those nearly along it */
function crossingsOf(tunnel: Way, over: readonly Way[]): Crossing[] {
  return over.flatMap((way) =>
    lineCrossings(tunnel.line, way.line).flatMap((at) => {
      const { segment } = nearestOnLine(way.line, at);
      const under = nearestOnLine(tunnel.line, at).segment;
      const along = direction(way.line[segment], way.line[segment + 1]);
      const [ue, un] = direction(tunnel.line[under], tunnel.line[under + 1]);
      return Math.abs(along[0] * ue + along[1] * un) < Math.cos(CROSSING_RAD) ? [{ at, along }] : [];
    }),
  );
}

/** The rim of the gully from a point on the tunnel's line out: how far it is, and its height */
function rim(from: Point, [ue, un]: Point, sign: number, below: HeightAt): { d: number; height: number } | undefined {
  let best: { d: number; height: number } | undefined;
  for (let d = 0; d <= RIM_REACH_M; d += RIM_STEP_M) {
    const height = below(from[0] + ue * sign * d, from[1] + un * sign * d);
    if (height !== undefined && (!best || height - best.height > SIDE_GRADE * (d - best.d))) {
      best = { d, height };
    }
  }
  return best;
}

/** The height between the gully's rims, s meters along `along` from a point on the tunnel's line; undefined past them */
function spanned(from: Point, along: Point, s: number, below: HeightAt): number | undefined {
  const [ahead, behind] = [rim(from, along, 1, below), rim(from, along, -1, below)];
  if (!ahead || !behind || s >= ahead.d || s <= -behind.d) {
    return undefined;
  }
  return behind.height + ((ahead.height - behind.height) * (s + behind.d)) / (ahead.d + behind.d);
}

/** Where the line through p along `along` meets the tunnel's: the nearest such point, how far p is from it, and how far along the tunnel it is */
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
    if (group.some((w) => userOf(w) !== "people") || group.reduce((sum, w) => sum + lineLength(w.line), 0) > MAX_LENGTH_M) {
      continue;
    }
    const found = group.map((way): Underpass => {
      const mouth = (p: Point) => !group.some((w) => w !== way && w.line.some((q) => pointKey(q) === pointKey(p)));
      return {
        line: [...way.line],
        distances: distancesAlong(way.line),
        mouths: [mouth(way.line[0]), mouth(way.line[way.line.length - 1])],
        crossings: crossingsOf(way, near(bounds(way.line)).map((i) => over[i])),
      };
    });
    const deep = ({ at, along }: Crossing) => (spanned(at, along, 0, below) ?? -Infinity) - (below(...at) ?? Infinity) >= MIN_DEPTH_M;
    underpasses.push(...found.filter(({ crossings }) => crossings.some(deep)));
  }
  return underpasses;
}

/** The ground with the gullies of the underpasses filled over their tunnels, `below` elsewhere, and how many are */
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
      const { crossings, distances, mouths } = underpass;
      const away = ({ at }: Crossing) => Math.hypot(at[0] - e, at[1] - n);
      const { along } = crossings.reduce((best, c) => (away(c) < away(best) ? c : best));
      const on = ontoTunnel(underpass, [e, n], along);
      const height = on && spanned(on.from, along, on.s, below);
      if (on && height !== undefined) {
        const inside = Math.min(mouths[0] ? on.t : Infinity, mouths[1] ? distances[distances.length - 1] - on.t : Infinity);
        top = Math.max(top, h + (height - h) * Math.min(1, inside / EASE_M));
      }
    }
    return top;
  };
  return { count: underpasses.length, heightAt };
}
