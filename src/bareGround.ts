// The elevation model has no ground under a deck, only the gap spanned from the ground around, the embankments and
// abutments at the bridge's ends included: a hump that a way passing under would lie on. Here the gap is spanned along
// a way crossing under, as its cut or valley runs along it, and elsewhere across the bridge.
import { grownRect, indexOwnBoxes, pointInPolygon, pointKey, type Point, type Rect } from "./geometry.ts";
import type { HeightAt } from "./ground.ts";
import { bounds, type BridgeOutline } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { COVER_M, roomHeight } from "./tunnels.ts";
import { DECK_EDGE_M, isRoad, ROOF_THICKNESS_M, ROOM_SIDE_M, widthOf, type Way } from "./ways.ts";

/** The model's span of a bridge's gap reaches this far past the deck's sides */
export const GAP_EDGE_M = 2;
const MIN_CROSSING_RAD = Math.PI / 6;
const TUNNEL_WALL_M = 2 * GAP_EDGE_M;
const MAX_LOOK_M = 60;
const LOOK_STEP_M = 0.5;

interface Span {
  a: Point;
  ue: number;
  un: number;
  length: number;
  halfWidth: number;
  startsAtJoint: boolean;
  /** Short of the bridge's end, where it lands on the ground */
  gapFrom: number;
  gapTo: number;
}

export function bareUnderBridges(ways: readonly Way[], outlines: readonly BridgeOutline[], below: HeightAt): HeightAt {
  const spans: Span[] = [];
  // a boardwalk lies on the ground
  const bridges = ways.filter((way) => isBridge(way) && !(isRoad(way) && way.boardwalk) && way.line.length >= 2);
  const ends = new Map<string, number>();
  for (const way of bridges) {
    for (const p of [firstOf(way.line), lastOf(way.line)]) {
      ends.set(pointKey(p), (ends.get(pointKey(p)) ?? 0) + 1);
    }
  }
  const spanEnd = (p: Point) => ends.get(pointKey(p)) === 1;
  for (const way of bridges) {
    const halfWidth = widthOf(way) / 2 + DECK_EDGE_M + GAP_EDGE_M;
    const last = way.line.length - 2;
    pairsOf(way.line).forEach(([a, b], i) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const gapFrom = i === 0 && spanEnd(a) ? GAP_EDGE_M : 0;
      const gapTo = i === last && spanEnd(b) ? length - GAP_EDGE_M : length;
      if (length > 1e-6 && gapFrom < gapTo) {
        spans.push({ a, ue: (b[0] - a[0]) / length, un: (b[1] - a[1]) / length, length, halfWidth, startsAtJoint: i > 0, gapFrom, gapTo });
      }
    });
  }
  if (spans.length === 0) {
    return below;
  }
  const segments = (way: Way, halfWidth: number): Span[] =>
    pairsOf(way.line).flatMap(([a, b]) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return length > 1e-6 ? [{ a, ue: (b[0] - a[0]) / length, un: (b[1] - a[1]) / length, length, halfWidth, startsAtJoint: false, gapFrom: 0, gapTo: length }] : [];
    });
  const passing = ways.flatMap((way) => (isBridge(way) || inTunnel(way) ? [] : segments(way, widthOf(way) / 2 + GAP_EDGE_M)));
  const topByTunnel = tunnelTops(ways, below);
  const tunnels = ways.flatMap((way) => {
    const top = topByTunnel.get(way);
    return top === undefined ? [] : segments(way, widthOf(way) / 2 + ROOM_SIDE_M + TUNNEL_WALL_M).map((span) => ({ span, top }));
  });
  const boxOf = ({ a, ue, un, length, halfWidth }: Span): Rect => {
    return grownRect(bounds([a, [a[0] + ue * length, a[1] + un * length]]), halfWidth);
  };
  const decks = outlines
    .map((o) => ({ polygon: o.polygon, box: bounds(o.polygon.outer), spans: spans.filter(({ a }) => pointInPolygon(a, o.polygon)) }))
    .filter((deck) => deck.spans.length > 0);
  const boxes = [...spans.map(boxOf), ...decks.map(({ box }) => box)];
  const near = indexOwnBoxes(boxes);
  const nearPassing = indexOwnBoxes(passing.map(boxOf));
  const nearTunnels = indexOwnBoxes(tunnels.map(({ span }) => boxOf(span)));
  const within = (span: Span, p: Point) => {
    const { t, off } = across(span, p);
    return t >= 0 && t <= span.length && Math.abs(off) <= span.halfWidth;
  };
  const across = (span: Span, [e, n]: Point) => {
    const t = (e - span.a[0]) * span.ue + (n - span.a[1]) * span.un;
    return { t, off: (n - span.a[1]) * span.ue - (e - span.a[0]) * span.un };
  };
  const inSpan = (span: Span, p: Point) => {
    const { t, off } = across(span, p);
    return (t >= span.gapFrom && t <= span.gapTo && Math.abs(off) <= span.halfWidth) || (span.startsAtJoint && Math.hypot(p[0] - span.a[0], p[1] - span.a[1]) <= span.halfWidth);
  };
  const under = (p: Point) =>
    near({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }).some((i) => {
      const span = spans[i];
      return span ? inSpan(span, p) : pointInPolygon(p, itemAt(decks, i - spans.length).polygon);
    });
  return (e, n) => {
    const h = below(e, n);
    const p: Point = [e, n];
    if (h === undefined) {
      return h;
    }
    let nearest: Span | undefined;
    let distance = Infinity;
    let inOwnGap = false;
    let inOutline = false;
    const candidates = new Set<Span>();
    for (const i of near({ minX: e, minY: n, maxX: e, maxY: n })) {
      const own = spans[i];
      if (own) {
        candidates.add(own);
        inOwnGap ||= inSpan(own, p);
        continue;
      }
      const deck = itemAt(decks, i - spans.length);
      if (pointInPolygon(p, deck.polygon)) {
        inOutline = true;
        deck.spans.forEach((span) => candidates.add(span));
      }
    }
    for (const span of candidates) {
      const { t, off } = across(span, p);
      const d = Math.hypot(off, t - Math.min(Math.max(t, 0), span.length));
      if (d < distance) {
        nearest = span;
        distance = d;
      }
    }
    if (!(inOwnGap || inOutline) || !nearest) {
      return h;
    }
    const tunnelTop = Math.max(-Infinity, ...nearTunnels({ minX: e, minY: n, maxX: e, maxY: n }).flatMap((i) => {
      const { span, top } = itemAt(tunnels, i);
      return within(span, p) ? [top] : [];
    }));
    const bare = (height: number) => Math.min(h, Math.max(height, tunnelTop));
    let along: Span | undefined;
    let off = Infinity;
    for (const i of nearPassing({ minX: e, minY: n, maxX: e, maxY: n })) {
      const span = itemAt(passing, i);
      const at = across(span, p);
      const crossing = Math.abs(span.ue * nearest.ue + span.un * nearest.un) < Math.cos(MIN_CROSSING_RAD);
      if (crossing && at.t >= 0 && at.t <= span.length && Math.abs(at.off) <= span.halfWidth && Math.abs(at.off) < off) {
        along = span;
        off = Math.abs(at.off);
      }
    }
    if (!inOwnGap && !along && landsAt(nearest, across(nearest, p).t)) {
      return h;
    }
    const [lookE, lookN] = along ? [along.ue, along.un] : [-nearest.un, nearest.ue];
    const side = (sign: number) => {
      for (let d = LOOK_STEP_M; d <= MAX_LOOK_M; d += LOOK_STEP_M) {
        const q: Point = [e + lookE * sign * d, n + lookN * sign * d];
        if (!under(q)) {
          const height = below(...q);
          return height === undefined ? undefined : { d, height };
        }
      }
      return undefined;
    };
    const [left, right] = [side(1), side(-1)];
    if (!left || !right) {
      return h;
    }
    return bare(right.height + ((left.height - right.height) * right.d) / (left.d + right.d));
  };
}

function landsAt({ gapFrom, gapTo, length }: Span, t: number): boolean {
  return (gapFrom > 0 && t < gapFrom) || (gapTo < length && t > gapTo);
}

/** A tunnel's floor is taken to be as high as the highest portal of its network: it is no higher */
function tunnelTops(ways: readonly Way[], below: HeightAt): Map<Way, number> {
  const tunnels = ways.filter((w) => inTunnel(w) && !isBridge(w) && w.line.length >= 2);
  const open = new Set(ways.filter((w) => !inTunnel(w)).flatMap((w) => w.line.map(pointKey)));
  const parent = tunnels.map((_, i) => i);
  const root = (i: number): number => {
    const up = itemAt(parent, i);
    return up === i ? i : (parent[i] = root(up));
  };
  const byPoint = new Map<string, number>();
  tunnels.forEach((way, i) => {
    for (const k of way.line.map(pointKey)) {
      const other = byPoint.get(k);
      if (other === undefined) {
        byPoint.set(k, i);
      } else {
        parent[root(i)] = root(other);
      }
    }
  });
  const portal = new Map<number, number>();
  tunnels.forEach((way, i) => {
    for (const p of way.line) {
      const h = open.has(pointKey(p)) ? below(...p) : undefined;
      if (h !== undefined) {
        portal.set(root(i), Math.max(portal.get(root(i)) ?? -Infinity, h));
      }
    }
  });
  const tops = new Map<Way, number>();
  tunnels.forEach((way, i) => {
    const floor = portal.get(root(i));
    if (floor !== undefined) {
      tops.set(way, floor + roomHeight(way) + ROOF_THICKNESS_M + COVER_M);
    }
  });
  return tops;
}
