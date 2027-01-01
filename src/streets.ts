// The ways' lines have been simplified, so that a node of OSM's is no longer a vertex of its way: it is on the way
// passing nearest to it, if close enough.
import { deckAt } from "./bridges.ts";
import { grownRect, inRect, nearestOnLine, type Point } from "./geometry.ts";
import { bounds, type Crossing, type Gate, type MapFeatures, type Road, type StreetNode, type TrafficSignal, type WayPoint } from "./osm.ts";
import { WALKWAYS } from "./ways.ts";
import { inTunnel } from "./profile.ts";
import { itemAt } from "./sequences.ts";

const ON_WAY_M = 1;
const SAME_DISTANCE_M = 0.01;
const DEFAULT_GATE_WIDTH_M = 1.2;

interface Candidate<T> {
  item: T;
  line: Point[];
  box: { minX: number; minY: number; maxX: number; maxY: number };
}

export function placeStreetNodes(nodes: StreetNode[], features: MapFeatures): { dropped: number } {
  const roads = candidates(features.roads.filter((r) => !inTunnel(r)));
  const streets = roads.filter((c) => !WALKWAYS.has(c.item.kind));
  const barriers = candidates(features.barriers);
  const onWay = closingWay(roads);
  let dropped = 0;
  for (const node of nodes) {
    const onStreet = node.kind === "gate" ? undefined : nearest(streets, node.point);
    const way = node.kind === "gate" ? onWay(node.point) : undefined;
    const inBarrier = node.kind === "gate" && !way ? nearest(barriers, node.point) : undefined;
    if (node.kind === "crossing" && onStreet) {
      features.crossings.push({ ...wayPoint(onStreet.item, onStreet.segment, node.point), ...(node.signals && { signals: true as const }) } satisfies Crossing);
    } else if (node.kind === "signal" && onStreet) {
      const direction = node.direction ?? oneWayDirection(onStreet.item);
      const signal: TrafficSignal = { ...wayPoint(onStreet.item, onStreet.segment, node.point), ...(direction && { direction }) };
      features.signals.push(signal);
    } else if (node.kind === "gate" && way) {
      features.gates.push({
        point: node.point,
        across: (way.along + 90) % 360,
        width: node.width ?? way.width,
        ...(way.base !== undefined && { base: way.base }),
        ...(node.locked && { locked: node.locked }),
      } satisfies Gate);
    } else if (node.kind === "gate" && inBarrier) {
      const across = segmentDirectionDeg(inBarrier.item.line, inBarrier.segment);
      features.gates.push({ point: node.point, across, width: node.width ?? DEFAULT_GATE_WIDTH_M, ...(node.locked && { locked: node.locked }) } satisfies Gate);
    } else {
      dropped++;
    }
  }
  return { dropped };
}

function candidates<T extends { line: Point[] }>(items: T[]): Candidate<T>[] {
  return items.filter((i) => i.line.length >= 2).map((item) => ({ item, line: item.line, box: bounds(item.line) }));
}

/** Where ways meet, a barrier closes the narrowest */
function closingWay(roads: Candidate<Road>[]): (p: Point) => WayPoint | undefined {
  return (p) => {
    const on = nearest(roads, p, (road) => road.width);
    return on && wayPoint(on.item, on.segment, p);
  };
}

export function barrierWays(roads: Road[]): (p: Point) => WayPoint | undefined {
  return closingWay(candidates(roads.filter((r) => !inTunnel(r))));
}

/** Of items meeting at p, the narrowest when `width` is given */
function nearest<T>(candidates: Candidate<T>[], p: Point, width?: (item: T) => number): { item: T; segment: number } | undefined {
  let best: { item: T; segment: number; distance: number } | undefined;
  for (const { item, line, box } of candidates) {
    if (!inRect(p, grownRect(box, ON_WAY_M))) {
      continue;
    }
    const { distance, segment } = nearestOnLine(line, p);
    if (distance > ON_WAY_M) {
      continue;
    }
    const nearer = !best || distance < best.distance - SAME_DISTANCE_M;
    const narrower = best !== undefined && width !== undefined && distance <= best.distance + SAME_DISTANCE_M && width(item) < width(best.item);
    if (nearer || narrower) {
      best = { item, segment, distance };
    }
  }
  return best;
}

function oneWayDirection(road: Road): TrafficSignal["direction"] {
  if (road.oneway === 1) {
    return "forward";
  }
  return road.oneway === -1 ? "backward" : undefined;
}

function wayPoint(road: Road, segment: number, p: Point): WayPoint {
  return {
    point: p,
    along: segmentDirectionDeg(road.line, segment),
    kind: road.kind,
    width: road.width,
    ...(road.deck && { base: deckAt(road.line, road.deck, p) }),
  };
}

/** Counter-clockwise from east, 0 .. 360 */
function segmentDirectionDeg(line: Point[], segment: number): number {
  const [a, b] = [itemAt(line, segment), itemAt(line, segment + 1)];
  const degrees = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return ((degrees % 360) + 360) % 360;
}

