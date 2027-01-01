// A linear program for each group of tunnels that touch: every bound may be missed at its cost, so that those that
// cannot all hold give way by priority. A hall is where the rooms of tunnels of one layer overlap: they share a floor.
import { deckAt } from "./bridges.ts";
import { densify, distanceToRing, grownRect, indexOwnBoxes, inRect, pointsEveryMeter, MinHeap, nearestOnLine, nearestOnSegment, pointInPolygon, pointKey, pushTo, rectsMeet, RESOLUTION_M, type Point, type Rect } from "./geometry.ts";
import type { LinearProgram, SolveLp } from "./lp.ts";
import { bounds, type Building, type MapFeatures, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { acrossRoom, BED_M, COVER_M, lowestGround, pointsAround, leastCosts, WALL_FOOTING_M, WATER_DEPTH_M, type TunnelNetwork, type TunnelNode } from "./tunnels.ts";
import { isRoad, ROOM_SIDE_M, TUNNEL_GRADE, widthOf, type Way } from "./ways.ts";

const KNOWN_REACH_M = 6;
const OVER_PORTAL_M = 1;
const COVERED_SHARE = 0.5;
/** The junctions' heights settle in far fewer */
const MAX_HANG_ROUNDS = 1000;
/** A floor is at most MAX_BEND_M off the line between its heights BEND_SPAN_M before and after */
const BEND_SPAN_M = 10;
const MAX_BEND_M = 0.1;
/** Of missing a bound by a meter at a point, far enough apart for a more important bound to win over many lesser ones */
const HARD_COST = 1e5;
const ROOM_COST = 1e3;
const PORTAL_COST = 1e2;
const COVER_COST = 1;
/** Keeps the floors as high as their bounds let them */
const DEPTH_COST = 1e-3;
const PAST_END_M = 0.5;

/** From a plan or a survey rather than from the ground over the tunnel */
export interface KnownFloor {
  p: Point;
  /** The height of the way's surface */
  floor: number;
  /** The tunnel's name=*, or its way's OSM element (w123) where it has none: another tunnel may pass nearer */
  name?: string;
}

export interface FloorConflict {
  way: string;
  bound: "known" | "grade" | "bend" | "hall" | "room" | "portal" | "cover";
  at: Point;
  by: number;
}

/** On a sum of floors, each term a point's key and its floor's factor */
interface FloorBound {
  cost: number;
  bound: FloorConflict["bound"];
  k: string;
  terms: [pointKey: string, floorFactor: number][];
  lower: number;
  upper: number;
}

export function solveFloors(
  features: MapFeatures,
  network: TunnelNetwork,
  lp: SolveLp,
  underBridge: (p: Point) => boolean = () => false,
  known: readonly KnownFloor[] = [],
  deckOver?: (p: Point, layer: number) => { deck: number } | undefined,
): { floors: number; known: number; basements: Road[]; conflicts: FloorConflict[] } {
  const { tunnels, nodes, through, heightAt } = network;
  const { beside, under } = pairOverlappingRooms(network);
  const groups = touching(network, [...beside, ...under]);
  const basements = groups.filter(({ keys }) => keys.some((k) => nodes.get(k)?.inBuilding)).flatMap(({ ways }) => ways.filter(isRoad));
  const boundOf = (cost: number, bound: FloorConflict["bound"], lower: boolean) => ([k, v]: [string, number]): FloorBound =>
    ({ cost, bound, k, terms: [[k, 1]], lower: lower ? v : -Infinity, upper: lower ? Infinity : v });
  const floorBounds = [
    ...[
      ...underWays(features, tunnels, nodes, heightAt, underBridge),
      ...underDecks([...features.roads, ...features.rails], network, deckOver),
      ...underFootings(features.buildings, network, new Set(basements)),
    ].map(boundOf(ROOM_COST, "room", false)),
    ...under.map(([low, high]): FloorBound => ({ cost: ROOM_COST, bound: "room", k: low, terms: [[low, 1], [high, -1]], lower: -Infinity, upper: -(nodes.get(low)?.neededDepth ?? 0) })),
    ...[...covers(features, network, underBridge), ...hang(nodes)].map(boundOf(COVER_COST, "cover", false)),
  ];
  nodes.forEach((node) => (node.floor = node.portal ?? Infinity));
  const { count: knownAt, straight } = holdKnown(nodes, through, known);
  lowerCarParksToEntrances(nodes);
  floorBounds.push(...[...straight].map(([k, { from, to, share }]): FloorBound => ({ cost: ROOM_COST, bound: "known", k, terms: [[k, 1], [from, share - 1], [to, -share]], lower: 0, upper: 0 })));
  floorBounds.push(...[...nodes].filter(([, node]) => node.portal !== undefined && !node.known).map(([k, node]): [string, number] => [k, node.floor]).map(boundOf(PORTAL_COST, "portal", true)));
  floorBounds.push(...beside.filter(([p, q]) => p !== q && !(nodes.get(p)?.known && nodes.get(q)?.known)).map(([p, q]): FloorBound => ({ cost: HARD_COST, bound: "hall", k: p, terms: [[p, 1], [q, -1]], lower: 0, upper: 0 })));
  const { floors, conflicts } = optimize(network, groups, floorBounds, lp);
  for (const [k, node] of nodes) {
    node.floor = floors.get(k) ?? Infinity;
  }
  const floored = tunnels.filter((way) => way.line.every((p) => Number.isFinite(nodes.get(pointKey(p))?.floor)));
  floored.forEach((way) => (way.floor = way.line.map((p) => nodes.get(pointKey(p))?.floor ?? Infinity)));
  return { floors: floored.length, known: knownAt, basements, conflicts };
}

function optimize(network: TunnelNetwork, groups: { keys: string[]; ways: Way[] }[], floorBounds: FloorBound[], lp: SolveLp): { floors: Map<string, number>; conflicts: FloorConflict[] } {
  const { nodes, through } = network;
  const floors = new Map<string, number>();
  const missed = new Map<string, FloorConflict>();
  for (const { keys, ways } of groups) {
    const index = new Map(keys.map((k, i) => [k, i]));
    const columnOf = (k: string) => index.get(k) ?? -1;
    const program: LinearProgram = { cost: [], lower: [], upper: [], rows: [] };
    const column = (cost: number, lower: number, upper: number) => {
      program.lower.push(lower);
      program.upper.push(upper);
      return program.cost.push(cost) - 1;
    };
    keys.forEach((k) => {
      const node = nodes.get(k);
      const f = node?.known ? node.floor : undefined;
      column(f === undefined ? -DEPTH_COST : 0, f ?? node?.carParkFloor ?? -Infinity, node?.known || node?.portal !== undefined ? (node?.floor ?? Infinity) : Infinity);
    });
    const slacks: { column: number; k: string; bound: FloorConflict["bound"] }[] = [];
    const soft = ({ cost, bound, k, terms, lower, upper }: FloorBound) => {
      if (lower === -Infinity && upper === Infinity) {
        return;
      }
      const slack = column(cost, 0, Infinity);
      slacks.push({ column: slack, k, bound });
      const sum = new Map<number, number>();
      terms.forEach(([q, v]) => sum.set(columnOf(q), (sum.get(columnOf(q)) ?? 0) + v));
      if (upper < Infinity) {
        program.rows.push({ terms: new Map([...sum, [slack, -1]]), lower: -Infinity, upper });
      }
      if (lower > -Infinity) {
        program.rows.push({ terms: new Map([...sum, [slack, 1]]), lower, upper: Infinity });
      }
    };
    const grades = keys.flatMap((k) =>
      (nodes.get(k)?.next ?? []).filter(({ key }) => k < key).map(({ key, length }): FloorBound => ({ cost: HARD_COST, bound: "grade", k, terms: [[k, 1], [key, -1]], lower: -TUNNEL_GRADE * length, upper: TUNNEL_GRADE * length })),
    );
    const bent = ways.flatMap((way) => bends(way.line).map(({ k, terms, allowed }): FloorBound => ({ cost: HARD_COST, bound: "bend", k, terms, lower: -allowed, upper: allowed })));
    [...grades, ...bent, ...floorBounds.filter(({ k }) => index.has(k))].forEach(soft);
    const x = lp(program);
    if (!x) {
      // a group of tunnels with no bound
      continue;
    }
    keys.forEach((k, i) => floors.set(k, itemAt(x, i)));
    for (const { column: c, k, bound } of slacks) {
      const by = itemAt(x, c);
      const way = through.get(k)?.[0]?.osm ?? k;
      if (by >= RESOLUTION_M / 2 && by > (missed.get(`${way} ${bound}`)?.by ?? 0)) {
        missed.set(`${way} ${bound}`, { way, bound, at: nodes.get(k)?.p ?? [0, 0], by });
      }
    }
  }
  return { floors, conflicts: [...missed.values()] };
}

function bends(line: Point[]): { k: string; terms: [string, number][]; allowed: number }[] {
  const segments = pairsOf(line).map(([a, c]) => ({ from: pointKey(a), to: pointKey(c), length: Math.hypot(c[0] - a[0], c[1] - a[1]) }));
  return pairsOf(segments).flatMap(([{ from, to: k, length: before }, { to, length: after }]) => {
    const terms: [string, number][] = [[k, 1], [from, -after / (before + after)], [to, -before / (before + after)]];
    return before > 0 && after > 0 ? [{ k, terms, allowed: (MAX_BEND_M * before * after) / BEND_SPAN_M ** 2 }] : [];
  });
}

function pairOverlappingRooms(network: TunnelNetwork): { beside: [pointKey: string, otherPointKey: string][]; under: [lowerPointKey: string, higherPointKey: string][] } {
  const { tunnels, nodes, through } = network;
  const beside: [string, string][] = [];
  const under: [string, string][] = [];
  const rooms = tunnels.map((way) => ({ way, halfWidth: widthOf(way) / 2 + ROOM_SIDE_M, box: bounds(way.line), points: [...way.line] }));
  const branches = branchesAt(tunnels, nodes, through);
  for (const [i, a] of rooms.entries()) {
    for (const [j, b] of rooms.entries()) {
      const reach = a.halfWidth + b.halfWidth;
      // in a hall only one way's points are paired with the other's line: with both ways' the pairs would cross
      const branch = branches.get(a.way)?.has(b.way);
      const first = branch || (!branches.get(b.way)?.has(a.way) && i < j);
      if (a === b || (a.way.layer === b.way.layer && !first) || !rectsMeet(a.box, b.box, reach)) {
        continue;
      }
      const edges = branch ? hallEdges(a.way, b.way, reach, network) : [];
      for (const p of [...a.points, ...edges]) {
        const q = through.get(pointKey(p))?.includes(b.way) ? undefined : besideOn(b.way, p, reach, network);
        const [kp, kq] = [pointKey(p), q && pointKey(q)];
        if (kq === undefined) {
          continue;
        }
        const [sp, sq] = [nodes.get(kp)?.storeys, nodes.get(kq)?.storeys];
        if (a.way.layer === b.way.layer && (!sp || !sq || sp.some((x) => sq.includes(x)))) {
          beside.push([kp, kq]);
        } else if (a.way.layer !== b.way.layer) {
          under.push(a.way.layer < b.way.layer ? [kp, kq] : [kq, kp]);
        }
      }
    }
  }
  return { beside, under };
}

function branchesAt(tunnels: Way[], nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): Map<Way, Set<Way>> {
  const branches = new Map<Way, Set<Way>>();
  for (const [k, node] of nodes) {
    const ways = (through.get(k) ?? []).filter((w) => tunnels.includes(w));
    if (node.next.length < 3 || ways.length < 2) {
      continue;
    }
    const out = ways.map((way) => {
      const i = way.line.findIndex((p) => pointKey(p) === k);
      const q = itemAt(way.line, i === 0 ? 1 : i - 1);
      const length = Math.hypot(q[0] - node.p[0], q[1] - node.p[1]) || 1;
      return { way, runsThrough: i > 0 && i < way.line.length - 1, direction: [(q[0] - node.p[0]) / length, (q[1] - node.p[1]) / length] satisfies Point };
    });
    const runs = out.filter((o) => o.runsThrough);
    const straightest =
      out
        .flatMap((a, i) => out.slice(i + 1).map((b) => ({ pair: [a, b], cosine: a.direction[0] * b.direction[0] + a.direction[1] * b.direction[1] })))
        .sort((x, y) => x.cosine - y.cosine)[0]?.pair ?? [];
    const hosts = runs.length > 0 ? runs : straightest;
    for (const { way } of out.filter((o) => !hosts.includes(o))) {
      const hostsOfWay = branches.get(way) ?? new Set<Way>();
      hosts.filter((h) => h.way.layer === way.layer).forEach((h) => hostsOfWay.add(h.way));
      branches.set(way, hostsOfWay);
    }
  }
  return branches;
}

function hallEdges(a: Way, b: Way, reach: number, network: TunnelNetwork): Point[] {
  const inside = (x: Point) => nearestOnLine(b.line, x).distance < reach;
  const edges: Point[] = [];
  for (const [p, q] of pairsOf(a.line)) {
    const at = (t: number): Point => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    let [into, out] = inside(p) ? [0, 1] : [1, 0];
    while (inside(p) !== inside(q) && Math.abs(out - into) * Math.hypot(q[0] - p[0], q[1] - p[1]) > RESOLUTION_M) {
      const middle = (into + out) / 2;
      [into, out] = inside(at(middle)) ? [middle, out] : [into, middle];
    }
    const beside = inside(p) !== inside(q) && besideOn(b, at(into), reach, network, false) !== undefined;
    const edge = beside ? besideOn(a, at(into), Infinity, network) : undefined;
    edges.push(...(edge ? [edge] : []));
  }
  return edges;
}

function touching(network: TunnelNetwork, pairs: [string, string][]): { keys: string[]; ways: Way[] }[] {
  const links = new Map([...network.nodes].map(([k, node]) => [k, node.next.map((n) => n.key)]));
  for (const [p, q] of pairs) {
    pushTo(links, p, q);
    pushTo(links, q, p);
  }
  const groupOf = new Map<string, { keys: string[]; ways: Way[] }>();
  for (const start of network.nodes.keys()) {
    const group: { keys: string[]; ways: Way[] } = { keys: [], ways: [] };
    const queue = [start];
    for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
      if (!groupOf.has(k)) {
        groupOf.set(k, group);
        group.keys.push(k);
        queue.push(...(links.get(k) ?? []));
      }
    }
  }
  network.tunnels.forEach((way) => groupOf.get(pointKey(firstOf(way.line)))?.ways.push(way));
  return [...new Set(groupOf.values())];
}

/** None past the line's ends: a way going on from it is not beside it. `add`: a point missing there goes into the line. */
function besideOn(way: Way, p: Point, reach: number, { nodes, through, levels }: TunnelNetwork, add = true): Point | undefined {
  const line = way.line;
  const { point, distance, segment } = nearestOnLine(line, p);
  const [a, c] = [itemAt(line, segment), itemAt(line, segment + 1)];
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const along = length > 0 ? ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / length : 0;
  const past = (segment === 0 && -along > PAST_END_M) || (segment === line.length - 2 && along - length > PAST_END_M);
  if (distance >= reach || past || !add) {
    return distance >= reach || past ? undefined : point;
  }
  const [na, nc] = [nodes.get(pointKey(a)), nodes.get(pointKey(c))];
  const off = (q: Point) => Math.hypot(q[0] - point[0], q[1] - point[1]);
  // two points a step of the tiles' resolution apart would make a step of their rounded heights
  const near = (q: Point) => Math.round(off(q) / RESOLUTION_M) <= 1;
  if (near(a) || near(c) || !na || !nc || nodes.has(pointKey(point))) {
    return off(a) <= off(c) ? a : c;
  }
  line.splice(segment + 1, 0, point);
  na.next = na.next.map((n) => (n.key === pointKey(c) ? { key: pointKey(point), length: off(a) } : n));
  nc.next = nc.next.map((n) => (n.key === pointKey(a) ? { key: pointKey(point), length: off(c) } : n));
  nodes.set(pointKey(point), {
    p: point,
    next: [{ key: pointKey(a), length: off(a) }, { key: pointKey(c), length: off(c) }],
    neededDepth: Math.min(na.neededDepth, nc.neededDepth),
    halfWidth: Math.min(na.halfWidth, nc.halfWidth),
    storeys: levels.get(way),
    houseGround: na.houseGround === undefined || nc.houseGround === undefined ? undefined : Math.min(na.houseGround, nc.houseGround),
    carParkFloor: na.carParkFloor,
    floor: Infinity,
  });
  through.set(pointKey(point), [way]);
  return point;
}

/** Eased in from the portals, whose walls the elevation model smooths into slopes; where missed, the roof is a lid */
function covers(features: MapFeatures, network: TunnelNetwork, underBridge: (p: Point) => boolean): [string, number][] {
  const { nodes, heightAt } = network;
  const portalsOf = (inBuilding: boolean): [string, number][] =>
    [...nodes].filter(([, node]) => node.portal !== undefined && !node.stairs && (node.inBuilding === true) === inBuilding).map(([k]) => [k, 0]);
  const distancesFrom = (portals: [string, number][]) => leastCosts(nodes, portals, (length) => length);
  const [fromOpen, fromHouse] = [distancesFrom(portalsOf(false)), distancesFrom(portalsOf(true))];
  const waters = features.areas.filter((a) => a.kind === "water").map((a) => ({ polygon: a.polygon, box: bounds(a.polygon.outer) }));
  const inWater = (p: Point) => waters.some(({ polygon, box }) => inRect(p, box) && pointInPolygon(p, polygon));
  const cover: [string, number][] = [];
  for (const [k, node] of nodes) {
    const around = pointsAround(nodes, node);
    // across the room too: a flowing water's surface falls across it
    const wet = [...around, ...acrossRoom(nodes, node)].filter(inWater);
    // the model has no ground under a bridge
    const ground = [...around.filter((p) => !underBridge(p)), ...wet].map((p) => heightAt(...p)).filter((h) => h !== undefined);
    if (ground.length > 0) {
      // beyond the walls of the building a portal is in, the ground over the tunnel is the open ground
      const d = Math.min(fromOpen.get(k) ?? Infinity, node.houseGround === undefined ? Infinity : (fromHouse.get(k) ?? Infinity));
      cover.push([k, Math.min(...ground) - easedDepth(node.neededDepth, d) - (wet.length > 0 ? WATER_DEPTH_M + BED_M : 0)]);
    }
  }
  return cover;
}

export function easedDepth(fullDepth: number, fromPortalM: number): number {
  const curve = (2 * MAX_BEND_M) / BEND_SPAN_M ** 2;
  const bendLength = Math.min(TUNNEL_GRADE / curve, Math.sqrt(fullDepth / curve));
  const bendDepth = (curve * bendLength * bendLength) / 2;
  const straight = (fullDepth - 2 * bendDepth) / TUNNEL_GRADE;
  if (fromPortalM < bendLength) {
    return (curve * fromPortalM * fromPortalM) / 2;
  }
  if (fromPortalM < bendLength + straight) {
    return bendDepth + TUNNEL_GRADE * (fromPortalM - bendLength);
  }
  const left = Math.max(0, 2 * bendLength + straight - fromPortalM);
  return fullDepth - (curve * left * left) / 2;
}

function underFootings(buildings: Building[], network: TunnelNetwork, basements: Set<Way>): [string, number][] {
  const { nodes, through, heightAt } = network;
  const standing = buildings.filter((b) => b.shelter === undefined && b.minHeight === 0 && !b.hasParts && b.polygon.outer.length >= 3);
  if (standing.length === 0) {
    return [];
  }
  const boxes = standing.map((b) => bounds(b.polygon.outer));
  const near = indexOwnBoxes(boxes);
  const under = (node: TunnelNode) => near(grownRect(bounds([node.p]), node.halfWidth)).filter((i) => {
    const { polygon } = itemAt(standing, i);
    return pointInPolygon(node.p, polygon) || distanceToRing(node.p, polygon.outer) < node.halfWidth;
  });
  // a tunnel that ends at a building, or a car park under it, goes into it rather than under its footings
  const aisles = new Set(network.tunnels.filter((w) => isRoad(w) && w.service === "parking_aisle"));
  const entered = new Set(
    [...nodes].filter(([k, node]) => node.next.length === 1 || node.stairs || node.sideStairs || (through.get(k) ?? []).some((w) => aisles.has(w))).flatMap(([, node]) => under(node)),
  );
  const lows = new Map<number, number>();
  const lowest = (i: number) => lows.get(i) ?? lows.set(i, lowestGround(itemAt(standing, i), heightAt)).get(i) ?? Infinity;
  const found: [string, number][] = [];
  for (const [k, node] of nodes) {
    if (!(through.get(k) ?? []).some((w) => basements.has(w))) {
      for (const i of under(node).filter((i) => !entered.has(i))) {
        found.push([k, lowest(i) - WALL_FOOTING_M - (node.neededDepth - COVER_M)]);
      }
    }
  }
  return found;
}

function lowerCarParksToEntrances(nodes: Map<string, TunnelNode>): void {
  const fixed = [...nodes].filter(([, node]) => node.portal !== undefined || node.known).map(([k, node]): [string, number] => [k, node.floor]);
  const lowestFixed = leastCosts(nodes, fixed, () => 0);
  for (const [k, node] of nodes) {
    if (node.carParkFloor !== undefined) {
      node.carParkFloor = Math.min(node.carParkFloor, lowestFixed.get(k) ?? Infinity);
    }
  }
}

function holdKnown(nodes: Map<string, TunnelNode>, through: Map<string, Way[]>, known: readonly KnownFloor[]): { count: number; straight: Map<string, Straight> } {
  const knownByName = new Map<string, string[]>();
  const named = (k: string, name: string | undefined) =>
    name === undefined || (through.get(k) ?? []).some((way) => ("name" in way && way.name === name) || way.osm === name);
  let count = 0;
  for (const { p, floor, name } of known) {
    const off = (q: Point) => Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [nearest] = [...nodes].filter(([k, node]) => off(node.p) <= KNOWN_REACH_M && named(k, name)).sort(([, a], [, b]) => off(a.p) - off(b.p));
    if (nearest) {
      nearest[1].floor = floor;
      nearest[1].known = true;
      count++;
      if (name !== undefined) {
        pushTo(knownByName, name, nearest[0]);
      }
    }
  }
  const toKnown = leastCosts(nodes, [...nodes].filter(([, node]) => node.known).map(([k, node]) => [k, node.floor]), (length) => TUNNEL_GRADE * length);
  for (const [k, node] of nodes) {
    if (node.portal !== undefined && !node.known) {
      node.floor = Math.min(node.floor, toKnown.get(k) ?? Infinity);
    }
  }
  const straight = new Map([...knownByName].flatMap(([name, at]) => [...betweenKnown(nodes, at, (q) => named(q, name))]));
  return { count, straight: new Map([...straight].filter(([k]) => !nodes.get(k)?.known)) };
}

/** A tunnel mostly under an open roof that is over its portal too is a covered ramp, with no ground over it */
function underWays(
  features: MapFeatures,
  tunnels: Way[],
  nodes: Map<string, TunnelNode>,
  heightAt: (e: number, n: number) => number | undefined,
  underBridge: (p: Point) => boolean,
): [string, number][] {
  const inTunnels = new Set(tunnels);
  const over = [...features.roads, ...features.rails]
    .filter((w) => !inTunnels.has(w) && !inTunnel(w) && !isBridge(w) && w.line.length >= 2)
    .map((way) => ({ way, box: bounds(way.line), halfWidth: widthOf(way) / 2 }));
  const roofs = features.buildings
    .filter((b) => b.shelter !== undefined)
    .map((b) => ({ polygon: b.polygon, box: bounds(b.polygon.outer) }));
  const inBox = (p: Point, { box }: { box: Rect }, margin = 0) => inRect(p, grownRect(box, margin));
  const endUnder = (q: Point, roof: (typeof roofs)[number]) =>
    inBox(q, roof, OVER_PORTAL_M) && (pointInPolygon(q, roof.polygon) || distanceToRing(q, roof.polygon.outer) < OVER_PORTAL_M);
  const floors: [string, number][] = [];
  for (const tunnel of tunnels) {
    const reach = widthOf(tunnel) / 2 + ROOM_SIDE_M;
    const box = bounds(tunnel.line);
    const points = new Set(tunnel.line.map(pointKey));
    const last = tunnel.line.length - 1;
    const freeEnds = [
      { q: firstOf(tunnel.line), r: itemAt(tunnel.line, 1) },
      { q: itemAt(tunnel.line, last), r: itemAt(tunnel.line, last - 1) },
    ]
      .filter(({ q }) => nodes.get(pointKey(q))?.next.length === 1)
      .map(({ q, r }) => {
        const length = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1;
        return { q, inward: [(r[0] - q[0]) / length, (r[1] - q[1]) / length] satisfies Point };
      });
    const portals = freeEnds.filter(({ q }) => {
      const node = nodes.get(pointKey(q));
      return node?.portal !== undefined && !node.stairs;
    });
    const portalRoofs = roofs.filter((roof) => portals.some(({ q }) => endUnder(q, roof)));
    const underPortalRoof = (p: Point) => portalRoofs.some((roof) => inBox(p, roof) && pointInPolygon(p, roof.polygon));
    const along = portalRoofs.length > 0 ? densify(tunnel.line, 1) : [];
    const covered = along.length > 0 && along.filter(underPortalRoof).length >= along.length * COVERED_SHARE;
    const underRoof = (p: Point) => covered && underPortalRoof(p);
    const pastPortal = (p: Point, at: Point, margin: number) =>
      freeEnds.some(
        ({ q, inward }) =>
          Math.hypot(p[0] - q[0], p[1] - q[1]) <= margin + OVER_PORTAL_M && (at[0] - q[0]) * inward[0] + (at[1] - q[1]) * inward[1] < OVER_PORTAL_M,
      );
    for (const { way, box: b, halfWidth } of over) {
      const margin = reach + halfWidth;
      if (
        way.layer <= tunnel.layer ||
        !rectsMeet(b, box, margin) ||
        way.line.some((p) => points.has(pointKey(p)))
      ) {
        continue;
      }
      const waySegments = pairsOf(way.line);
      for (const [a, c] of pairsOf(tunnel.line)) {
        let deepest = Infinity;
        for (const p of pointsEveryMeter(a, c)) {
          if (freeEnds.some(({ q }) => Math.hypot(q[0] - p[0], q[1] - p[1]) < OVER_PORTAL_M) || underRoof(p)) {
            continue;
          }
          for (const [from, to] of waySegments) {
            const at = nearestOnSegment(p, from, to);
            const distance = Math.hypot(at[0] - p[0], at[1] - p[1]);
            const ground = distance <= margin && !pastPortal(p, at, margin) && !underBridge(at) ? heightAt(...at) : undefined;
            if (ground !== undefined) {
              deepest = Math.min(deepest, ground);
            }
          }
        }
        if (Number.isFinite(deepest)) {
          for (const q of [a, c]) {
            const node = nodes.get(pointKey(q));
            if (node) {
              floors.push([pointKey(q), deepest - node.neededDepth]);
            }
          }
        }
      }
    }
  }
  return floors;
}

/** The elevation model has the ground at a bridge's end up at its deck, and a tunnel there would come out at its height */
function underDecks(ways: Way[], network: TunnelNetwork, deckOver?: (p: Point, layer: number) => { deck: number } | undefined): [string, number][] {
  const { nodes, through } = network;
  const leadsIntoTunnels = (w: Way) => w.line.some((p) => nodes.has(pointKey(p)));
  const cuts = ways.filter((w) => w.lid !== undefined && w.line.length >= 2 && !leadsIntoTunnels(w));
  const found: [string, number][] = [];
  for (const [k, node] of nodes) {
    const layer = Math.max(...(through.get(k) ?? []).map((w) => w.layer));
    const decks = deckOver ? pointsAround(nodes, node).map((p) => deckOver(p, layer)?.deck) : [];
    const cutFloors = cuts.map((way) => (way.floor && way.layer > layer && nearestOnLine(way.line, node.p).distance < node.halfWidth + widthOf(way) / 2 ? deckAt(way.line, way.floor, node.p) : undefined));
    const over = [...decks, ...cutFloors].filter((d) => d !== undefined);
    if (over.length > 0) {
      found.push([k, Math.min(...over) - (node.neededDepth - COVER_M)]);
    }
  }
  return found;
}

function hang(nodes: Map<string, TunnelNode>): [string, number][] {
  const { stretches, keys } = stretchesBetween(nodes, (node) => node.next.length !== 2 || node.portal !== undefined);

  const value = new Map<string, number>();
  for (const k of keys) {
    const portal = nodes.get(k)?.portal;
    if (portal !== undefined) {
      value.set(k, portal);
    }
  }
  const ends = new Map<string, { other: string; length: number }[]>();
  for (const { keys: s, along } of stretches) {
    const [a, b, length] = [firstOf(s), lastOf(s), lastOf(along)];
    if (a !== b && length > 0) {
      pushTo(ends, a, { other: b, length });
      pushTo(ends, b, { other: a, length });
    }
  }
  for (let round = 0; round < MAX_HANG_ROUNDS; round++) {
    let moved = 0;
    for (const k of keys) {
      if (nodes.get(k)?.portal !== undefined) {
        continue;
      }
      let sum = 0;
      let weight = 0;
      for (const { other, length } of ends.get(k) ?? []) {
        const v = value.get(other);
        if (v !== undefined) {
          sum += v / length;
          weight += 1 / length;
        }
      }
      if (weight > 0) {
        const v = sum / weight;
        moved = Math.max(moved, Math.abs(v - (value.get(k) ?? Infinity)));
        value.set(k, v);
      }
    }
    if (moved < 0.001) {
      break;
    }
  }

  return stretches.flatMap(({ keys: s, along }) => {
    const [a, b] = [value.get(firstOf(s)), value.get(lastOf(s))];
    const total = lastOf(along);
    return s.map((k, i): [string, number] => [k, a !== undefined && b !== undefined ? a + (b - a) * (total > 0 ? itemAt(along, i) / total : 0) : (a ?? b ?? Infinity)]);
  });
}

function stretchesBetween(nodes: Map<string, TunnelNode>, isKey: (node: TunnelNode) => boolean): { stretches: { keys: string[]; along: number[] }[]; keys: string[] } {
  const stretches: { keys: string[]; along: number[] }[] = [];
  const walked = new Set<string>();
  const edge = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const walkFrom = (start: string) => {
    for (const first of nodes.get(start)?.next ?? []) {
      if (walked.has(edge(start, first.key))) {
        continue;
      }
      const keys = [start];
      const along = [0];
      let step = first;
      for (;;) {
        const previous = lastOf(keys);
        walked.add(edge(previous, step.key));
        keys.push(step.key);
        along.push(lastOf(along) + step.length);
        const node = nodes.get(step.key);
        if (!node || isKey(node) || step.key === start) {
          break;
        }
        const onward = node.next.find((n) => n.key !== previous);
        if (!onward) {
          break;
        }
        step = onward;
      }
      stretches.push({ keys, along });
    }
  };
  const keys = [...nodes].filter(([, node]) => isKey(node)).map(([k]) => k);
  keys.forEach(walkFrom);
  // of a loop without a key node any node will do
  for (const [k, node] of nodes) {
    if (node.next.some((n) => !walked.has(edge(k, n.key)))) {
      keys.push(k);
      walkFrom(k);
    }
  }
  return { stretches, keys };
}

function betweenKnown(nodes: Map<string, TunnelNode>, known: string[], on: (k: string) => boolean): Map<string, Straight> {
  const portals = [...nodes].filter(([k, node]) => node.portal !== undefined && !node.stairs && on(k)).map(([k]) => k);
  const isKnown = new Set(known);
  const found = new Map<string, Straight & { span: number }>();
  for (const start of known) {
    const best = new Map<string, number>([[start, 0]]);
    const previous = new Map<string, string>();
    const heap = new MinHeap<string>();
    heap.push(start, 0);
    for (let top = heap.pop(); top; top = heap.pop()) {
      if (top.value > (best.get(top.item) ?? Infinity) || (top.item !== start && isKnown.has(top.item))) {
        continue;
      }
      for (const { key: k, length } of nodes.get(top.item)?.next ?? []) {
        const value = top.value + length;
        if (on(k) && value < (best.get(k) ?? Infinity)) {
          best.set(k, value);
          previous.set(k, top.item);
          heap.push(k, value);
        }
      }
    }
    for (const end of [...known, ...portals]) {
      const span = best.get(end);
      if (end === start || span === undefined || span === 0) {
        continue;
      }
      for (let k = previous.get(end); k !== undefined && k !== start; k = previous.get(k)) {
        if (span < (found.get(k)?.span ?? Infinity)) {
          found.set(k, { from: start, to: end, share: (best.get(k) ?? 0) / span, span });
        }
      }
    }
  }
  return found;
}

/** A floor on the line between two others, `share` (0 to 1) of the way from one to the other */
interface Straight {
  from: string;
  to: string;
  share: number;
}
