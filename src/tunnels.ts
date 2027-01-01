// OSM does not tell a tunnel's depth: the floors are solved (floors.ts) from the ground at its portals and over it.
import { deckAt, pointAlong } from "./bridges.ts";
import { densify, distancesAlong, distanceToRing, distanceToSegment, grownRect, inRect, lineLength, pointsEveryMeter, MinHeap, nearestOnLine, pointInPolygon, pointKey, pushTo, rectsMeet, ringEdges, type Point } from "./geometry.ts";
import { openPassages } from "./passages.ts";
import { inTunnel, offStructures, profileOf } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { bounds, LANE_WIDTH_M, type Building, type MapFeatures, type Opening, type Road } from "./osm.ts";
import { BORED_TUNNEL_CLEARANCE_M, isRoad, MIN_ROAD_CLEARANCE_M, ROOF_THICKNESS_M, ROOM_SIDE_M, STAIRS_GRADE, TUNNEL_GRADE, userOf, WALKWAYS, widthOf, type Way } from "./ways.ts";

export const CAR_PARK_CLEARANCE_M = 2.5;
/** Enough for the ground's surface, smoothed between the model's points, to stay over the roof */
export const COVER_M = 0.3;
/** Assumed: the elevation model has the water's surface, not its bed */
export const WATER_DEPTH_M = 3;
/** Enough for a coarser model of the ground to keep some between the water's bed and the roof */
export const BED_M = 2;
const FLOOR_STEP_M = 10;
/** A corridor goes on at the tunnel's level into a building and rises in it */
const RISING = new Set(["steps", "corridor"]);
const PORTAL_REACH_M = 4;
const PORTAL_STEP_M = 2;
const RAMP_TOLERANCE_M = 0.3;
const RAMP_STEP_M = 2;
const RAMP_REACH_M = 40;
const RAMP_PAST_SHORT_WAY_M = 8;
/** On a shorter one the rest of the rise would be a wall */
const MIN_RAMP_PAST_SHORT_WAY_M = 4;
const UNDER_BUILDINGS_SHARE = 0.5;
const AT_GRADE_RISE_M = 3;
const AT_GRADE_STEP_M = 2;
const MIN_RAISED_M = 3;
/** As far as the model smooths a portal's wall into a slope over the tunnel's end */
const PORTAL_WALL_M = 6;
const WALL_CELL_M = 20;
const LEVEL_REACH_M = 10;
const LEVEL_STEP_M = 1;

export interface TunnelNode {
  p: Point;
  next: { key: string; length: number }[];
  /** Of the floor under the ground: the cover, roof and room of the deepest way through */
  neededDepth: number;
  halfWidth: number;
  /** The floor's height, where this is a portal */
  portal?: number;
  stairs?: boolean;
  sideStairs?: boolean;
  storeys?: number[] | undefined;
  inBuilding?: boolean;
  houseGround?: number | undefined;
  carParkFloor?: number | undefined;
  known?: boolean;
  floor: number;
}

/**
 * The ground over a tunnel's end is raised to `top` within `halfWidth` of `line`, which runs from the portal in. `tops`
 * are the heights at the line's points where they differ, `top` then the highest of them.
 */
export interface PortalWall {
  line: Point[];
  halfWidth: number;
  top: number;
  roundEnds?: boolean;
  tops?: number[];
}

/** The elevation model leaves buildings out, so a tunnel at the ground under one has ground level with its ends */
export function uncoverAtGrade(features: MapFeatures, heightAt: (e: number, n: number) => number | undefined): number {
  const buildings = features.buildings
    .filter((b) => !b.part && b.shelter === undefined)
    .map((b) => ({ polygon: b.polygon, box: bounds(b.polygon.outer) }));
  const underBuilding = (p: Point) => buildings.some(({ polygon, box }) => inRect(p, box) && pointInPolygon(p, polygon));
  // a tunnel on a lower layer is a deep one, under the buildings
  const tunnels = [...features.roads, ...features.rails]
    .filter((way) => profileOf(way).kind === "bored" && way.layer >= -1 && way.line.length >= 2)
    .map((way) => {
      const points = densify(way.line, AT_GRADE_STEP_M);
      const ground = points.map((p) => heightAt(...p));
      const ends = [ground[0], ground[ground.length - 1]];
      const top = Math.max(...ends.map((h) => h ?? Infinity));
      const level = ground.every((h) => h !== undefined && h <= top + AT_GRADE_RISE_M);
      // a road under a street has the street's level in the model, so it must be mostly under buildings;
      // a railway need not: of tracks side by side under one deck some are only partly covered
      const road = isRoad(way);
      return { way, level, points: road ? points.length : 0, covered: road ? points.filter(underBuilding).length : 0 };
    });
  const networks = new Map<string, string>();
  const root = (k: string): string => {
    const parent = networks.get(k) ?? k;
    return parent === k ? k : root(parent);
  };
  for (const { way } of tunnels) {
    const roots = way.line.map((p) => root(pointKey(p)));
    for (const k of roots.slice(1)) {
      networks.set(k, firstOf(roots));
    }
  }
  const byNetwork = new Map<string, typeof tunnels>();
  for (const tunnel of tunnels) {
    const k = root(pointKey(firstOf(tunnel.way.line)));
    pushTo(byNetwork, k, tunnel);
  }
  const passages: { line: Point[]; width: number; height: number; railway: boolean }[] = [];
  for (const network of byNetwork.values()) {
    const points = network.reduce((sum, t) => sum + t.points, 0);
    const covered = network.reduce((sum, t) => sum + t.covered, 0);
    if (!network.every((t) => t.level) || covered < points * UNDER_BUILDINGS_SHARE) {
      continue;
    }
    for (const { way } of network) {
      way.atGrade = true;
      passages.push({
        line: way.line,
        width: widthOf(way),
        height: roomHeight(way),
        railway: !isRoad(way),
      });
    }
  }
  openPassages(features.buildings, passages);
  const rooms = passages.map((passage) => {
    const halfWidth = passage.width / 2 + ROOM_SIDE_M;
    const points = densify(passage.line, AT_GRADE_STEP_M).flatMap((p, i, all) => {
      const [a, c] = [itemAt(all, Math.max(0, i - 1)), itemAt(all, Math.min(all.length - 1, i + 1))];
      const length = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const [se, sn] = [(-(c[1] - a[1]) / length) * halfWidth, ((c[0] - a[0]) / length) * halfWidth];
      return [p, [p[0] + se, p[1] + sn], [p[0] - se, p[1] - sn]] satisfies Point[];
    });
    return { passage, points, box: bounds(points) };
  });
  for (const b of features.buildings) {
    const box = bounds(b.polygon.outer);
    const near = rooms.filter((r) => rectsMeet(r.box, box));
    if (near.length === 0) {
      continue;
    }
    const outline = densify([...b.polygon.outer, firstOf(b.polygon.outer)], AT_GRADE_STEP_M);
    const low = Math.min(...outline.map((p) => heightAt(...p) ?? Infinity));
    for (const { passage, points } of near) {
      const under = points.filter((p) => inRect(p, box) && pointInPolygon(p, b.polygon));
      const top = Math.max(...under.map((p) => heightAt(...p) ?? -Infinity));
      if (!Number.isFinite(low) || !Number.isFinite(top)) {
        continue;
      }
      const room = top - low + passage.height;
      if (b.shelter !== undefined && passage.railway) {
        // an open roof's posts would stand on the tracks
        delete b.shelter;
        b.minHeight = room;
        b.height = room + ROOF_THICKNESS_M;
      } else if (b.shelter !== undefined) {
        b.height = Math.max(b.height, room + ROOF_THICKNESS_M);
      } else if (b.minHeight < room && (b.minHeight > 0 || passage.railway)) {
        const deck = b.height - b.minHeight <= ROOF_THICKNESS_M;
        b.minHeight = room;
        b.height = deck ? room + ROOF_THICKNESS_M : Math.max(b.height, room + MIN_RAISED_M);
      }
    }
  }
  return passages.length;
}

const PORTAL_IN_WALL_M = 1;
const PORTAL_STUB_M = 2;

function toward(a: Point, c: Point, d: number): Point {
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const k = length > d ? d / length : 1;
  return [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k];
}

const OUTLINE_STEP_M = 2;
/** A shorter piece of wall left between an opening and a corner would stand like a door ajar */
const SHORT_PIER_M = 2;

function toCorners(rings: Point[][], o: Opening): Opening {
  for (const ring of rings) {
    for (const [a, c] of ringEdges(ring)) {
      const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const along = (p: Point) => ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / length;
      const off = (p: Point) => Math.abs((p[0] - a[0]) * (c[1] - a[1]) - (p[1] - a[1]) * (c[0] - a[0])) / length;
      const offEdge = (p: Point) => off(p) > 0.01 || along(p) < -0.01 || along(p) > length + 0.01;
      if (length === 0 || offEdge(o.from) || offEdge(o.to)) {
        continue;
      }
      const end = (p: Point): Point => {
        const d = along(p);
        return d < SHORT_PIER_M ? a : length - d < SHORT_PIER_M ? c : p;
      };
      return { ...o, from: end(o.from), to: end(o.to) };
    }
  }
  return o;
}

export function lowestGround(b: Building, heightAt: (e: number, n: number) => number | undefined): number {
  return Math.min(...densify([...b.polygon.outer, firstOf(b.polygon.outer)], OUTLINE_STEP_M).map((p) => heightAt(...p) ?? Infinity));
}

/** Of a building's walls, under its lowest ground */
export const WALL_FOOTING_M = 1.2;

export function openPortals(buildings: Building[], basements: Road[], roads: Road[], heightAt: (e: number, n: number) => number | undefined): number {
  const outside = new Map<string, Point>();
  for (const r of roads) {
    if (!inTunnel(r) && r.line.length >= 2) {
      outside.set(pointKey(firstOf(r.line)), itemAt(r.line, 1));
      outside.set(pointKey(lastOf(r.line)), itemAt(r.line, r.line.length - 2));
    }
  }
  const lows = new Map<Building, number>();
  const lowest = (b: Building) => lows.get(b) ?? lows.set(b, lowestGround(b, heightAt)).get(b) ?? Infinity;
  let count = 0;
  for (const r of basements) {
    const floor = r.floor;
    if (!floor || floor.length !== r.line.length || r.line.length < 2) {
      continue;
    }
    const line = [...r.line];
    const floors = [...floor];
    const [start, end] = [firstOf(r.line), lastOf(r.line)];
    const beforeStart = outside.get(pointKey(start));
    if (beforeStart) {
      line.unshift(toward(start, beforeStart, PORTAL_STUB_M));
      floors.unshift(firstOf(floor));
    }
    const pastEnd = outside.get(pointKey(end));
    if (pastEnd) {
      line.push(toward(end, pastEnd, PORTAL_STUB_M));
      floors.push(lastOf(floor));
    }
    const room = roomHeight(r);
    const reach = bounds(line);
    for (const b of buildings) {
      const box = bounds(b.polygon.outer);
      if (!rectsMeet(box, reach)) {
        continue;
      }
      const before = b.passages?.length ?? 0;
      openPassages([b], [{ line, width: r.width + 2 * ROOM_SIDE_M, height: room }], false);
      const added = b.passages?.splice(before) ?? [];
      for (const o of added) {
        const at = nearestOnLine(line, [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2]);
        const [a, c] = [itemAt(line, at.segment), itemAt(line, at.segment + 1)];
        const [floorA, floorC] = [itemAt(floors, at.segment), itemAt(floors, at.segment + 1)];
        const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const t = length > 0 ? Math.hypot(at.point[0] - a[0], at.point[1] - a[1]) / length : 0;
        const ground = floorA + (floorC - floorA) * t;
        if (ground + room > lowest(b) - WALL_FOOTING_M) {
          (b.passages ??= []).push(toCorners([b.polygon.outer, ...b.polygon.holes], { ...o, ground }));
          count++;
        }
      }
      if (b.passages?.length === 0) {
        delete b.passages;
      }
    }
  }
  return count;
}

/** The maps are by the points' keys (pointKey) */
export interface TunnelNetwork {
  tunnels: Way[];
  nodes: Map<string, TunnelNode>;
  through: Map<string, Way[]>;
  levels: ReadonlyMap<Way, number[]>;
  walls: PortalWall[];
  /** The ground, raised to the walls */
  heightAt: (e: number, n: number) => number | undefined;
}

export function tunnelNetwork(features: MapFeatures, modelAt: (e: number, n: number) => number | undefined, levels: ReadonlyMap<Way, number[]> = new Map()): TunnelNetwork {
  const tunnels: Way[] = [...features.roads, ...features.rails].filter((w) => profileOf(w).kind === "bored" && w.line.length >= 2);
  const { nodes, through } = linkPoints(tunnels, levels);
  findPortals(features, tunnels, nodes, modelAt, levels);
  findHouses(features.buildings, nodes, modelAt);
  fitCarParks(tunnels, nodes, through);
  const walls = portalWalls(features.roads, tunnels, nodes, modelAt);
  const heightAt = raiseToWalls(modelAt, portalWallsAt(walls));
  return { tunnels, nodes, through, levels, walls, heightAt };
}

function linkPoints(tunnels: Way[], levels: ReadonlyMap<Way, number[]>): { nodes: Map<string, TunnelNode>; through: Map<string, Way[]> } {
  const key = pointKey;
  const nodes = new Map<string, TunnelNode>();
  const through = new Map<string, Way[]>();
  for (const way of tunnels) {
    way.line = densify(way.line, FLOOR_STEP_M);
    delete way.deck;
    for (const p of way.line) {
      pushTo(through, key(p), way);
    }
    const neededDepth = COVER_M + ROOF_THICKNESS_M + roomHeight(way);
    const halfWidth = widthOf(way) / 2 + ROOM_SIDE_M;
    const storeys = levels.get(way);
    way.line.forEach((p, i) => {
      const node = nodes.get(key(p)) ?? { p, next: [], neededDepth: 0, halfWidth: 0, floor: Infinity };
      node.neededDepth = Math.max(node.neededDepth, neededDepth);
      node.halfWidth = Math.max(node.halfWidth, halfWidth);
      if (storeys) {
        node.storeys = [...(node.storeys ?? []), ...storeys];
      }
      for (const q of [way.line[i - 1], way.line[i + 1]]) {
        if (q && !node.next.some((n) => n.key === key(q))) {
          node.next.push({ key: key(q), length: Math.hypot(q[0] - p[0], q[1] - p[1]) });
        }
      }
      nodes.set(key(p), node);
    });
  }
  return { nodes, through };
}

function findPortals(features: MapFeatures, tunnels: Way[], nodes: Map<string, TunnelNode>, modelAt: (e: number, n: number) => number | undefined, levels: ReadonlyMap<Way, number[]>): void {
  const key = pointKey;
  const inTunnels = new Set(tunnels);
  const byEnd = new Map<string, Way[]>();
  for (const way of [...features.roads, ...features.rails]) {
    if (!inTunnels.has(way) && way.line.length >= 2) {
      for (const p of [firstOf(way.line), lastOf(way.line)]) {
        pushTo(byEnd, key(p), way);
      }
    }
  }
  const outAt = (way: Way, outward: Point[], d: number): Point[] => {
    const p = pointAlong(outward, d);
    if (p) {
      return [p];
    }
    const end = lastOf(outward);
    const length = lineLength(outward);
    return (byEnd.get(key(end)) ?? [])
      .filter((next) => next !== way)
      .map((next) => pointAlong(key(firstOf(next.line)) === key(end) ? next.line : [...next.line].reverse(), d - length))
      .filter((q) => q !== undefined);
  };
  for (const way of [...features.roads, ...features.rails]) {
    if (inTunnels.has(way) || way.line.length < 2) {
      continue;
    }
    const storeys = levels.get(way);
    for (const outward of [way.line, [...way.line].reverse()]) {
      const node = nodes.get(key(firstOf(outward)));
      if (node && node.storeys && storeys && !storeys.some((s) => node.storeys?.includes(s))) {
        // on another storey: it goes on from a lift
        continue;
      }
      if (node && node.next.length === 1 && isRoad(way) && RISING.has(way.kind)) {
        const ground = modelAt(...node.p);
        if (ground !== undefined) {
          node.portal = Math.min(node.portal ?? Infinity, ground - node.neededDepth);
          node.stairs = true;
        }
      } else if (node && node.next.length === 1) {
        const heights = [modelAt(...node.p)];
        for (let d = PORTAL_STEP_M; d <= PORTAL_REACH_M; d += PORTAL_STEP_M) {
          heights.push(...outAt(way, outward, d).map((p) => modelAt(...p)));
        }
        const known = heights.filter((h) => h !== undefined);
        if (known.length > 0) {
          node.portal = Math.min(node.portal ?? Infinity, ...known);
        }
      } else if (node && isRoad(way) && way.kind === "steps") {
        node.sideStairs = true;
      }
    }
  }

  // stairs' feet are the portals only of a tunnel with no other way out
  const fromPortal = leastCosts(nodes, [...nodes].filter(([, node]) => node.portal !== undefined && !node.stairs).map(([k]) => [k, 0]), (length) => length);
  for (const [k, node] of nodes) {
    if (node.stairs && fromPortal.has(k)) {
      delete node.portal;
    }
  }
}

function findHouses(buildings: Building[], nodes: Map<string, TunnelNode>, modelAt: (e: number, n: number) => number | undefined): void {
  const grounded = buildings.filter((b) => b.shelter === undefined && b.minHeight === 0).map((b) => ({ b, box: bounds(b.polygon.outer) }));
  for (const node of nodes.values()) {
    const inward = node.next.map((next) => nodes.get(next.key)?.p).filter((p) => p !== undefined);
    const houses = grounded.filter(
      ({ b, box }) =>
        inRect(node.p, grownRect(box, PORTAL_IN_WALL_M)) && (pointInPolygon(node.p, b.polygon) || distanceToRing(node.p, b.polygon.outer) <= PORTAL_IN_WALL_M),
    );
    node.houseGround = houses.length > 0 ? Math.min(...houses.map(({ b }) => lowestGround(b, modelAt))) : undefined;
    node.inBuilding = node.portal !== undefined && !node.stairs && houses.some(({ b }) => inward.some((p) => pointInPolygon(p, b.polygon)));
  }
}

function fitCarParks(tunnels: Way[], nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): void {
  for (const group of meetingGroups(tunnels)) {
    const roads = group.ways.filter(isRoad);
    const vehicles = roads.filter((r) => !WALKWAYS.has(r.kind));
    if (
      roads.length === group.ways.length &&
      vehicles.length > 0 &&
      vehicles.every((r) => r.kind === "service") &&
      [...group.keys].some((k) => nodes.get(k)?.inBuilding)
    ) {
      for (const r of roads) {
        r.room = Math.min(roomHeight(r), CAR_PARK_CLEARANCE_M);
        if (r.kind === "service" && r.lanes !== undefined && r.lanes >= 2 && !r.widthTagged) {
          r.width = Math.max(r.width, r.lanes * LANE_WIDTH_M);
        }
      }
      for (const k of group.keys) {
        const node = nodes.get(k);
        if (node) {
          node.halfWidth = Math.max(node.halfWidth, ...(through.get(k) ?? []).map((way) => widthOf(way) / 2 + ROOM_SIDE_M));
          const neededDepth = Math.max(...(through.get(k) ?? []).map((way) => COVER_M + ROOF_THICKNESS_M + roomHeight(way)));
          if (node.stairs && node.portal !== undefined) {
            node.portal += node.neededDepth - neededDepth;
          }
          node.neededDepth = neededDepth;
        }
      }
      const inPark = [...group.keys].map((k) => nodes.get(k)).filter((node) => node !== undefined);
      const floor = Math.min(...inPark.map((node) => (node.houseGround === undefined ? Infinity : node.houseGround - node.neededDepth)));
      inPark.filter(() => Number.isFinite(floor)).forEach((node) => (node.carParkFloor = floor));
    }
  }
}

function portalWalls(roads: Road[], tunnels: Way[], nodes: Map<string, TunnelNode>, modelAt: (e: number, n: number) => number | undefined): PortalWall[] {
  const walls: PortalWall[] = [];
  for (const [k, node] of nodes) {
    if (node.portal !== undefined && !node.stairs) {
      const line = inFromPortal(nodes, k, PORTAL_WALL_M);
      const top = modelAt(...lastOf(line));
      if (top !== undefined && line.length >= 2) {
        walls.push({ line, halfWidth: node.halfWidth, top });
      }
    }
  }
  walls.push(...levelWaysOver(roads, tunnels, walls, modelAt));
  return walls;
}

export function roomHeight(way: Way): number {
  return (isRoad(way) ? way.room : undefined) ?? BORED_TUNNEL_CLEARANCE_M[userOf(way)];
}

/**
 * The tunnels' floors are set before the decks, from the elevation model, which has the ground under a bridge's end up
 * at its deck: a tunnel through its abutment may get more room than the deck leaves
 */
export function fitRoomsUnderDecks(roads: Road[], deckOver: (p: Point, layer: number) => { deck: number } | undefined): number {
  let count = 0;
  for (const way of roads) {
    const floor = way.floor;
    if (profileOf(way).kind !== "bored" || !floor || way.line.length < 2) {
      continue;
    }
    let room = roomHeight(way);
    for (const [i, [a, b]] of pairsOf(way.line).entries()) {
      const [floorA, floorB] = [itemAt(floor, i), itemAt(floor, i + 1)];
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const over = deckOver([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], way.layer);
        if (over) {
          room = Math.min(room, over.deck - ROOF_THICKNESS_M - (floorA + (floorB - floorA) * t));
        }
      }
    }
    if (room < roomHeight(way) - 1e-6) {
      way.room = Math.max(MIN_ROAD_CLEARANCE_M, room);
      count++;
    }
  }
  return count;
}

/** The signs (maxheight=*) at a car park's entrances tell the room inside, and tunnels sharing a hall share its height */
export function setTunnelRooms(roads: Road[]): number {
  const tunnels = roads.filter((r) => inTunnel(r) && !WALKWAYS.has(r.kind) && r.line.length >= 2);
  const lowered: Road[] = [];
  for (const { ways } of meetingGroups(tunnels)) {
    const heights = ways.flatMap((way) => ("maxHeight" in way && way.maxHeight !== undefined ? [way.maxHeight] : []));
    const height = heights.length > 0 ? Math.max(...heights) : undefined;
    for (const way of tunnels.filter((t) => ways.includes(t))) {
      if (height !== undefined && height < BORED_TUNNEL_CLEARANCE_M.vehicles) {
        way.room = Math.max(MIN_ROAD_CLEARANCE_M, height);
        lowered.push(way);
      }
    }
  }
  let walkways = 0;
  for (const way of roads.filter((r) => inTunnel(r) && WALKWAYS.has(r.kind) && r.line.length >= 2)) {
    const keys = new Set(way.line.map(pointKey));
    const touching = lowered.filter(
      (t) => t.line.some((p) => keys.has(pointKey(p))) || linesWithin(way.line, t.line, way.width / 2 + t.width / 2 + ROOM_SIDE_M * 2),
    );
    const room = Math.max(...touching.map((t) => t.room ?? BORED_TUNNEL_CLEARANCE_M.vehicles));
    if (touching.length > 0 && room < BORED_TUNNEL_CLEARANCE_M.people) {
      way.room = room;
      walkways++;
    }
  }
  return lowered.length + walkways;
}

export function acrossRoom(nodes: Map<string, TunnelNode>, node: TunnelNode): Point[] {
  const sides: Point[] = [];
  for (const { key: q } of node.next) {
    const other = nodes.get(q);
    if (!other) {
      continue;
    }
    const [de, dn] = [other.p[0] - node.p[0], other.p[1] - node.p[1]];
    const length = Math.hypot(de, dn);
    if (length === 0) {
      continue;
    }
    const [ae, an] = [(-dn / length) * node.halfWidth, (de / length) * node.halfWidth];
    for (const [e, n] of [node.p, [node.p[0] + de / 2, node.p[1] + dn / 2]] satisfies Point[]) {
      sides.push([e + ae, n + an], [e - ae, n - an]);
    }
  }
  return sides;
}

function inFromPortal(nodes: Map<string, TunnelNode>, start: string, length: number): Point[] {
  const first = nodes.get(start);
  if (!first) {
    return [];
  }
  const line: Point[] = [first.p];
  let previous = start;
  let step: { key: string; length: number } | undefined = first.next[0];
  let along = 0;
  while (step) {
    const node = nodes.get(step.key);
    if (!node) {
      break;
    }
    if (along + step.length >= length) {
      const a = lastOf(line);
      const t = (length - along) / step.length;
      line.push([a[0] + (node.p[0] - a[0]) * t, a[1] + (node.p[1] - a[1]) * t]);
      break;
    }
    line.push(node.p);
    along += step.length;
    if (node.next.length !== 2) {
      break;
    }
    const onward = node.next.find((n) => n.key !== previous);
    previous = step.key;
    step = onward;
  }
  return line;
}

/** The cut in front of a portal is often wider than the tunnel, and the model slopes into it under a way over the portal */
function levelWaysOver(roads: Road[], tunnels: Way[], walls: PortalWall[], modelAt: (e: number, n: number) => number | undefined): PortalWall[] {
  const meeting = new Set(tunnels.flatMap((t) => t.line.map(pointKey)));
  const candidates = roads
    .filter((r) => offStructures(r) && r.line.length >= 2 && !r.line.some((p) => meeting.has(pointKey(p))))
    .map((road) => ({ road, box: bounds(road.line) }));
  const levelled: PortalWall[] = [];
  for (const wall of walls) {
    const box = bounds(wall.line);
    for (const { road, box: b } of candidates) {
      const halfWidth = road.width / 2;
      const margin = wall.halfWidth + halfWidth;
      if (!rectsMeet(b, box, margin)) {
        continue;
      }
      const reachOver = portalWallsAt([{ ...wall, halfWidth: margin }]);
      const lineOver = portalWallsAt([wall]);
      const length = lineLength(road.line);
      const onWall: number[] = [];
      let over = false;
      for (let d = 0; d <= length; d += LEVEL_STEP_M) {
        const p = pointAlong(road.line, d);
        if (p && reachOver(...p) !== undefined) {
          onWall.push(d);
          over ||= lineOver(...p) !== undefined;
        }
      }
      if (!over) {
        // a street along the tunnel, only its width over the room, may be lower than the ground over the tunnel
        continue;
      }
      const lower = (d: number) => {
        const p = pointAlong(road.line, d);
        const h = p && modelAt(...p);
        return h !== undefined && h < wall.top - RAMP_TOLERANCE_M;
      };
      const [first, last] = [firstOf(onWall), lastOf(onWall)];
      let [from, to] = [first, last];
      while (from > 0 && first - from < LEVEL_REACH_M && lower(from - LEVEL_STEP_M)) {
        from = Math.max(0, from - LEVEL_STEP_M);
      }
      while (to < length && to - last < LEVEL_REACH_M && lower(to + LEVEL_STEP_M)) {
        to = Math.min(length, to + LEVEL_STEP_M);
      }
      const lowAt = (d: number, beyond: number) => {
        const reached = Math.abs(d - (beyond < d ? first : last)) >= LEVEL_REACH_M;
        const p = reached && beyond >= 0 && beyond <= length && lower(beyond) ? pointAlong(road.line, d) : undefined;
        const h = p && modelAt(...p);
        return h === undefined ? wall.top : h;
      };
      const [lowFrom, lowTo] = [lowAt(from, from - LEVEL_STEP_M), lowAt(to, to + LEVEL_STEP_M)];
      if (lowFrom === wall.top && lowTo === wall.top) {
        const line = stretchOf(road.line, from, to);
        if (line.length >= 2) {
          levelled.push({ line, halfWidth, top: wall.top, roundEnds: true });
        }
        continue;
      }
      const line = [...stretchOf(road.line, from, first), ...stretchOf(road.line, first, last).slice(1), ...stretchOf(road.line, last, to).slice(1)];
      const along = distancesAlong(line, from);
      const tops = along.map((d) =>
        d < first ? lowFrom + ((wall.top - lowFrom) * (d - from)) / (first - from) : d > last ? lowTo + ((wall.top - lowTo) * (to - d)) / (to - last) : wall.top,
      );
      levelled.push({ line, halfWidth, top: wall.top, roundEnds: true, tops });
    }
  }
  return levelled;
}

function stretchOf(line: Point[], from: number, to: number): Point[] {
  const along = distancesAlong(line);
  const between = line.filter((_, i) => {
    const d = itemAt(along, i);
    return d > from && d < to;
  });
  const [a, c] = [pointAlong(line, from), pointAlong(line, to) ?? lastOf(line)];
  return [...(a ? [a] : []), ...between, c];
}

export function raiseToWalls(
  heightAt: (e: number, n: number) => number | undefined,
  wallsAt: (e: number, n: number) => number | undefined,
): (e: number, n: number) => number | undefined {
  return (e, n) => {
    const h = heightAt(e, n);
    const top = h === undefined ? undefined : wallsAt(e, n);
    return h === undefined || top === undefined ? h : Math.max(h, top);
  };
}

export function portalWallsAt(walls: readonly PortalWall[]): (e: number, n: number) => number | undefined {
  const cell = (v: number) => Math.floor(v / WALL_CELL_M);
  const cellKey = (x: number, y: number) => (x + 0x8000) * 0x10000 + (y + 0x8000);
  const cells = new Map<number, PortalWall[]>();
  for (const wall of walls) {
    const box = bounds(wall.line);
    for (let x = cell(box.minX - wall.halfWidth); x <= cell(box.maxX + wall.halfWidth); x++) {
      for (let y = cell(box.minY - wall.halfWidth); y <= cell(box.maxY + wall.halfWidth); y++) {
        pushTo(cells, cellKey(x, y), wall);
      }
    }
  }
  const over = (wall: PortalWall, e: number, n: number) => {
    const at = (i: number) => wall.tops?.[i] ?? wall.top;
    let top: number | undefined;
    const raise = (h: number) => {
      top = Math.max(top ?? -Infinity, h);
    };
    wall.line.forEach((a, i) => {
      const c = wall.line[i + 1];
      if (!c) {
        return;
      }
      const [dx, dy] = [c[0] - a[0], c[1] - a[1]];
      const lengthSq = dx * dx + dy * dy;
      const t = lengthSq > 0 ? ((e - a[0]) * dx + (n - a[1]) * dy) / lengthSq : -1;
      if (t >= 0 && t <= 1) {
        if (Math.abs((e - a[0]) * dy - (n - a[1]) * dx) <= wall.halfWidth * Math.sqrt(lengthSq)) {
          raise(at(i) + (at(i + 1) - at(i)) * t);
        }
      } else if (wall.roundEnds === true) {
        if (Math.hypot(e - a[0], n - a[1]) <= wall.halfWidth) {
          raise(at(i));
        }
        if (Math.hypot(e - c[0], n - c[1]) <= wall.halfWidth) {
          raise(at(i + 1));
        }
      }
    });
    return top;
  };
  return (e, n) => {
    let top: number | undefined;
    for (const wall of cells.get(cellKey(cell(e), cell(n))) ?? []) {
      if (wall.top > (top ?? -Infinity)) {
        const h = over(wall, e, n);
        if (h !== undefined && h > (top ?? -Infinity)) {
          top = h;
        }
      }
    }
    return top;
  };
}

export function pointsAround(nodes: Map<string, TunnelNode>, node: TunnelNode): Point[] {
  return [node.p, ...node.next.map(({ key: q }) => nodes.get(q)?.p).filter((q) => q !== undefined).map((q): Point => [(node.p[0] + q[0]) / 2, (node.p[1] + q[1]) / 2])];
}

export function meetingGroups(tunnels: Way[]): { ways: Way[]; keys: Set<string> }[] {
  const parent = tunnels.map((_, i) => i);
  const find = (i: number): number => {
    const next = itemAt(parent, i);
    return next === i ? i : (parent[i] = find(next));
  };
  const byKey = new Map<string, number>();
  tunnels.forEach((way, i) => {
    for (const p of way.line) {
      const other = byKey.get(pointKey(p));
      if (other === undefined) {
        byKey.set(pointKey(p), i);
      } else {
        parent[find(i)] = find(other);
      }
    }
  });
  const groups = new Map<number, { ways: Way[]; keys: Set<string> }>();
  tunnels.forEach((way, i) => {
    const group = groups.get(find(i)) ?? { ways: [], keys: new Set<string>() };
    group.ways.push(way);
    for (const p of way.line) {
      group.keys.add(pointKey(p));
    }
    groups.set(find(i), group);
  });
  return [...groups.values()];
}

function linesWithin(line: Point[], other: Point[], reach: number): boolean {
  const segments = pairsOf(other);
  return pairsOf(line).some(([a, c]) => pointsEveryMeter(a, c).some((p) => segments.some(([from, to]) => distanceToSegment(p, from, to) < reach)));
}

export function splitRampsOut<T extends Way>(ways: T[], network: TunnelNetwork): number {
  const { nodes, heightAt } = network;
  const tunnels = new Set<Way>(network.tunnels);
  const added: T[] = [];
  let count = 0;
  // a boardwalk lies on the ground, though it has a deck
  const free = (way: T) => !tunnels.has(way) && way.line.length >= 2 && (!way.deck || (isRoad(way) && way.boardwalk === true)) && !way.lid && !way.floor;
  const ends = new Map<string, number>();
  const held = new Set<string>();
  for (const way of ways) {
    way.line.forEach((p, i) => {
      if (free(way) && (i === 0 || i === way.line.length - 1)) {
        ends.set(pointKey(p), (ends.get(pointKey(p)) ?? 0) + 1);
      } else {
        held.add(pointKey(p));
      }
    });
  }
  let startAt = (p: Point): { floor: number; reach: number; fromRamp?: boolean; levelLength?: number } | undefined => {
    const node = nodes.get(pointKey(p));
    const portal = node && Number.isFinite(node.floor) && (node.portal !== undefined || node.stairs || node.sideStairs);
    return portal ? { floor: node.floor, levelLength: node.sideStairs ? node.halfWidth : 0, reach: RAMP_REACH_M } : undefined;
  };
  for (;;) {
    const onward = new Map<string, { floor: number; reach: number; fromRamp: boolean }>();
    for (const way of ways) {
      for (const atStart of [true, false]) {
        if (!free(way)) {
          break;
        }
        const outward = atStart ? way.line : [...way.line].reverse();
        const first = firstOf(outward);
        const start = startAt(first);
        if (start === undefined || (heightAt(...first) ?? start.floor) <= start.floor + RAMP_TOLERANCE_M) {
          continue;
        }
        const floor = start.floor;
        const along = distancesAlong(outward);
        const length = lastOf(along);
        const reach = Math.min(start.reach, length);
        const grade = isRoad(way) && RISING.has(way.kind) ? STAIRS_GRADE : TUNNEL_GRADE;
        const flat = Math.min(start.levelLength ?? 0, length);
        const rise = (d: number) => grade * Math.max(0, d - flat);
        let end = reach;
        let met = false;
        for (let d = RAMP_STEP_M; d < reach; d += RAMP_STEP_M) {
          const p = pointAlong(outward, d);
          const h = p && heightAt(...p);
          if (h !== undefined && h <= floor + rise(d)) {
            end = d;
            met = true;
            break;
          }
        }
        const last = lastOf(outward);
        const endPoint = end >= length - 0.01 ? last : (pointAlong(outward, end) ?? last);
        const ground = heightAt(...endPoint) ?? floor;
        const goesOn =
          !met &&
          end >= length - 0.01 &&
          (start.fromRamp ? start.reach : RAMP_PAST_SHORT_WAY_M) - length >= MIN_RAMP_PAST_SHORT_WAY_M &&
          ground > floor + rise(length) + RAMP_TOLERANCE_M &&
          (ends.get(pointKey(last)) ?? 0) > 1 &&
          !held.has(pointKey(last));
        const top = goesOn ? floor + rise(length) : ground;
        if (goesOn) {
          const reachOn = (start.fromRamp ? start.reach : RAMP_PAST_SHORT_WAY_M) - length;
          onward.set(pointKey(last), { floor: Math.min(top, onward.get(pointKey(last))?.floor ?? Infinity), reach: reachOn, fromRamp: true });
        }
        const ramp: Point[] = [...outward.filter((_, i) => itemAt(along, i) < end), endPoint];
        const level = flat < end ? flat : 0;
        const rising = along.findIndex((a) => a >= level);
        if (level > 0 && itemAt(along, rising) - level > 0.01) {
          ramp.splice(rising, 0, pointAlong(outward, level) ?? itemAt(outward, rising));
        }
        const heights = distancesAlong(ramp).map((d) => (end > level ? floor + ((top - floor) * Math.max(0, d - level)) / (end - level) : floor));
        ramp.forEach((p, i) => {
          if (i > 0 && i < ramp.length - 1 && (ends.get(pointKey(p)) ?? 0) > 0) {
            onward.set(pointKey(p), { floor: Math.min(itemAt(heights, i), onward.get(pointKey(p))?.floor ?? Infinity), reach: RAMP_REACH_M, fromRamp: true });
          }
        });
        count++;
        if (end >= length - 0.01) {
          way.floor = atStart ? heights : heights.reverse();
          break;
        }
        const rest = [endPoint, ...outward.filter((_, i) => itemAt(along, i) > end)];
        const { line, deck } = way;
        const deckAlong = (points: Point[]) => deck && { deck: points.map((p) => deckAt(line, deck, p)) };
        if (!atStart) {
          [rest, ramp, heights].forEach((list) => list.reverse());
        }
        added.push({ ...way, line: ramp, floor: heights, ...deckAlong(ramp) });
        Object.assign(way, { line: rest, ...deckAlong(rest) });
      }
    }
    if (onward.size === 0) {
      break;
    }
    startAt = (p) => onward.get(pointKey(p));
  }
  ways.push(...added);
  return count;
}

export function leastCosts(nodes: Map<string, TunnelNode>, starts: [string, number][], cost: (length: number) => number): Map<string, number> {
  const best = new Map<string, number>();
  const heap = new MinHeap<string>();
  const reach = (k: string, value: number) => {
    if (value < (best.get(k) ?? Infinity)) {
      best.set(k, value);
      heap.push(k, value);
    }
  };
  starts.forEach(([k, value]) => reach(k, value));
  for (let top = heap.pop(); top; top = heap.pop()) {
    if (top.value > (best.get(top.item) ?? Infinity)) {
      continue;
    }
    for (const { key: k, length } of nodes.get(top.item)?.next ?? []) {
      reach(k, top.value + cost(length));
    }
  }
  return best;
}
