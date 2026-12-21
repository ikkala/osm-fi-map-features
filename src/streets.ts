// Puts crossings, traffic signals and gates (OSM nodes) on their ways. The lines have been simplified by
// then, so a node is on the way passing nearest to it, if close enough.
import { deckAt } from "./bridges.ts";
import { grownRect, inRect, nearestOnLine, type Point } from "./geometry.ts";
import { bounds, type Crossing, type Gate, type MapFeatures, type Road, type StreetNode, type TrafficSignal, type WayPoint } from "./osm.ts";
import { WALKWAYS } from "./ways.ts";
import { inTunnel } from "./profile.ts";

/** A node this close (m) to a way's line is on it */
const ON_WAY_M = 1;
/** Ways passing this close (m) alike to a node meet at it */
const MEET_M = 0.01;
/** A gate in a fence or a wall, on no way, is this wide (m) unless OSM says */
const GATE_WIDTH_M = 1.2;

interface Candidate<T> {
  item: T;
  line: Point[];
  box: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * Puts the crossings, traffic signals and gates on their ways (features.crossings, signals and gates),
 * ignoring tunnels. Returns how many were left out for being on no way.
 */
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
      // on a one-way road, for its traffic only unless tagged
      const direction = node.direction ?? oneWay(onStreet.item);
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
      const { line } = inBarrier.item;
      const across = direction(line[inBarrier.segment], line[inBarrier.segment + 1]);
      features.gates.push({ point: node.point, across, width: node.width ?? GATE_WIDTH_M, ...(node.locked && { locked: node.locked }) } satisfies Gate);
    } else {
      dropped++;
    }
  }
  return { dropped };
}

function candidates<T extends { line: Point[] }>(items: T[]): Candidate<T>[] {
  return items.filter((i) => i.line.length >= 2).map((item) => ({ item, line: item.line, box: bounds(item.line) }));
}

/** The way a barrier at a point closes, out of tunnels: where ways meet, the narrowest */
function closingWay(roads: Candidate<Road>[]): (p: Point) => WayPoint | undefined {
  return (p) => {
    const on = nearest(roads, p, (road) => road.width);
    return on && wayPoint(on.item, on.segment, p);
  };
}

/** The way a barrier node such as a gate or a bollard stands on, where it is on one: as a gate's (placeStreetNodes) */
export function barrierWays(roads: Road[]): (p: Point) => WayPoint | undefined {
  return closingWay(candidates(roads.filter((r) => !inTunnel(r))));
}

/**
 * The item whose line passes within ON_WAY_M of p nearest to it, and the segment it passes on; of items meeting at p,
 * the narrowest when `width` is given
 */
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
    const nearer = !best || distance < best.distance - MEET_M;
    const narrower = best !== undefined && width !== undefined && distance <= best.distance + MEET_M && width(item) < width(best.item);
    if (nearer || narrower) {
      best = { item, segment, distance };
    }
  }
  return best;
}

/** The direction of a one-way road's traffic along its line, or undefined for both */
function oneWay(road: Road): TrafficSignal["direction"] {
  if (road.oneway === 1) {
    return "forward";
  }
  return road.oneway === -1 ? "backward" : undefined;
}

/** p on a road: the road's direction on the segment, its kind and width, and its deck's height if any */
function wayPoint(road: Road, segment: number, p: Point): WayPoint {
  return {
    point: p,
    along: direction(road.line[segment], road.line[segment + 1]),
    kind: road.kind,
    width: road.width,
    ...(road.deck && { base: deckAt(road.line, road.deck, p) }),
  };
}

/** Degrees counter-clockwise from east from a to b, 0 .. 360 */
function direction(a: Point, b: Point): number {
  const degrees = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return ((degrees % 360) + 360) % 360;
}

