// Routes for boats on the map's waters, worked out for the whole map at once: points on the water and straight edges
// between them, each edge sampled along its length to keep clear of the shores, the islands, the dams, piers and
// moorings and the map's edge. Boats follow the fairways OSM maps (their speed limits on their edges) and cruise a grid
// over open water elsewhere; each harbour gets an entry in the water by its piers. Narrow water the grid misses (a bay,
// a strait between islands) is crossed by a path found on a fine lattice and straightened. Waters too small to cruise
// and the parts of the graph no harbour reaches are left out.
import {
  densify,
  distanceToSegment,
  grownRect,
  inRect,
  MinHeap,
  nearestPlace,
  pointKey,
  pushTo,
  polygonArea,
  rectsMeet,
  RectGrid,
  segmentGrid,
  simplifyLine,
  type Point,
  type Polygon,
  type Rect,
} from "./geometry.ts";
import { bounds, type OverpassResponse } from "./osm.ts";
import type { Dam, Mooring, Pier } from "./landmarks.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { insideTest } from "./waterways.ts";

export interface WaterRoutes {
  /** Meters east and north of the origin */
  nodes: Point[];
  edges: WaterRouteEdge[];
  /** The entry node of each harbour by its id (Harbour.osm), and of each pier to moor at in none (Pier.osm) */
  harbours: Record<string, { node: number; name?: string }>;
}

export interface WaterRouteEdge {
  /** The nodes it joins, by their index */
  a: number;
  b: number;
  /** m */
  length: number;
  /** km/h, along a fairway with a speed limit */
  maxSpeed?: number;
  /** m, how far the water is clear to either side of it all along, where less than over open water */
  clearance?: number;
}

/** A fairway or a recommended track as OSM draws it */
export interface Fairway {
  osm: string;
  line: Point[];
  /** km/h */
  maxSpeed?: number;
}

/** What the routes keep clear of, besides the shores and the map's edge */
export interface WaterObstacles {
  dams?: Dam[];
  piers?: Pier[];
  moorings?: Mooring[];
}

/** Edges over open water keep this far (m) from the shores and from what stands in the water */
const OPEN_CLEARANCE_M = 25;
/** Edges along a fairway, which leads through narrower water, this far (m) */
const FAIRWAY_CLEARANCE_M = 5;
/** Paths to a harbour's entry and through narrow water this far (m) */
const NARROW_CLEARANCE_M = 4;
/** The grid over open water (m) */
const GRID_M = 250;
/** Water areas smaller than this (m²) are not cruised */
const MIN_WATER_AREA_M2 = 200_000;
/** Fairways are simplified to this many meters, and get a node at least this often (m) */
const FAIRWAY_TOLERANCE_M = 5;
const FAIRWAY_STEP_M = GRID_M;
/** A harbour's entry is the nearest place in the water to the middle of its piers within this far (m), on rings this far apart */
const ENTRY_REACH_M = 200;
const ENTRY_STEP_M = 2;
/** Narrow water is crossed on a lattice this fine (m), along paths at most this long (m) */
const LATTICE_M = 10;
const LINK_REACH_M = 1500;
/** A path on the lattice ends at a node this near (m) */
const LINK_END_M = 2 * LATTICE_M;
/** A shore's side is looked at this far (m) off it: an edge between two water areas is no shore */
const SIDE_M = 0.5;
/** An edge's clearance is looked at this often along it (m) */
const ROOM_STEP_M = 2;
/** Nodes and lengths are rounded to this (m) */
const ROUNDING_M = 0.1;
/** The obstacles' segments and the water areas are found in cells this wide (m) */
const SEGMENT_CELL_M = 50;
const AREA_CELL_M = 500;
/** Speeds in OSM's units, in km/h */
const SPEED_UNITS: Record<string, number> = { "": 1, "km/h": 1, kmh: 1, knots: 1.852, kn: 1.852, mph: 1.609344 };

/** The fairways (waterway=fairway) and recommended tracks (seamark:type=*) a landmark query asks for */
export const FAIRWAY_SELECTORS = ["way[waterway=fairway]", 'way["seamark:type"~"^(fairway|recommended_track)$"]'];

/** The fairways of an Overpass response ("out geom") in meters around origin: open ways, not closed to boats */
export function parseFairways(elements: OverpassResponse["elements"], origin: GeoPoint): Fairway[] {
  const toPoint = latLonMeters(origin);
  const result: Fairway[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    const seamark = tags["seamark:type"];
    if (element.type !== "way" || !element.geometry || element.geometry.length < 2 || (tags.waterway !== "fairway" && seamark !== "fairway" && seamark !== "recommended_track")) {
      continue;
    }
    const [first, last] = [element.geometry[0], element.geometry[element.geometry.length - 1]];
    if ((first.lat === last.lat && first.lon === last.lon) || tags.boat === "no" || tags.motorboat === "no" || tags.intermittent === "yes") {
      continue;
    }
    const maxSpeed = speedOf(tags["maxspeed:navigation"]) ?? speedOf(tags.maxspeed);
    result.push({ osm: `w${element.id}`, line: element.geometry.map(toPoint), ...(maxSpeed !== undefined && { maxSpeed }) });
  }
  return result;
}

/** A speed limit (maxspeed=*: a number, km/h unless a unit follows) in km/h */
export function speedOf(value: string | undefined): number | undefined {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([a-z/]*)\s*$/i.exec(value ?? "");
  const unit = match ? SPEED_UNITS[match[2].toLowerCase()] : undefined;
  return match && unit !== undefined ? Math.round(Number(match[1].replace(",", ".")) * unit * 10) / 10 : undefined;
}

/**
 * The routes over the water areas' polygons (their holes the islands) within the map (inMap, over the rectangle
 * `over`), along the fairways, to the harbours of the piers
 */
export function waterRoutes(
  water: Polygon[],
  fairways: Fairway[],
  obstacles: WaterObstacles,
  inMap: (point: Point) => boolean,
  over: Rect,
): WaterRoutes {
  const near = water.filter((polygon) => rectsMeet(bounds(polygon.outer), over));
  const waters = new Waters(near, obstacleLines(obstacles), inMap, over);
  const graph = new Graph();
  gridNodes(graph, waters, near.filter((polygon) => Math.abs(polygonArea(polygon)) >= MIN_WATER_AREA_M2), over);
  fairwayNodes(graph, waters, fairways);
  joinParts(graph, waters);
  const entries = harbourEntries(graph, waters, obstacles.piers ?? []);
  const routes = graph.routes(entries);
  return { ...routes, edges: routes.edges.map((edge) => withClearance(edge, routes.nodes, waters)) };
}

/** The edge with its clearance where some of it is less clear than open water: the least room along it, less how far a point on it may be from where it was looked at */
function withClearance(edge: WaterRouteEdge, nodes: Point[], waters: Waters): WaterRouteEdge {
  const [a, b] = [nodes[edge.a], nodes[edge.b]];
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / ROOM_STEP_M));
  let least = OPEN_CLEARANCE_M;
  for (let k = 0; k <= steps; k++) {
    least = Math.min(least, waters.room([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]));
  }
  return least < OPEN_CLEARANCE_M ? { ...edge, clearance: Math.max(0, Math.floor((least - ROOM_STEP_M / 2) / ROUNDING_M) / (1 / ROUNDING_M)) } : edge;
}

/** The dams', piers' and moorings' lines, and their outlines and holes closed */
function obstacleLines({ dams = [], piers = [], moorings = [] }: WaterObstacles): Point[][] {
  const closed = (ring: Point[]) => [...ring, ring[0]];
  return [...dams, ...piers, ...moorings].flatMap((o) => [
    ...("line" in o && o.line ? [o.line] : []),
    ...("outline" in o && o.outline ? [closed(o.outline)] : []),
    ...("holes" in o && o.holes ? o.holes.map(closed) : []),
  ]);
}

/** The water: where a point is in it, and how clear of its shores and obstacles */
class Waters {
  readonly #areas = new RectGrid<{ box: Rect; inside: (point: Point) => boolean }>(AREA_CELL_M);
  readonly #segments: RectGrid<{ a: Point; b: Point }>;
  readonly #inMap: (point: Point) => boolean;

  constructor(polygons: Polygon[], obstacles: Point[][], inMap: (point: Point) => boolean, over: Rect) {
    this.#inMap = inMap;
    const reach = grownRect(over, OPEN_CLEARANCE_M);
    for (const polygon of polygons) {
      const box = bounds(polygon.outer);
      this.#areas.add(box, { box, inside: insideTest(polygon) });
    }
    // the rings' edges with land on a side: not those between two water areas
    const shores: Point[][] = [];
    for (const ring of polygons.flatMap((polygon) => [polygon.outer, ...polygon.holes])) {
      for (let i = 0; i < ring.length; i++) {
        const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
        if (rectsMeet(bounds([a, b]), reach) && !this.#bothSidesWet(a, b)) {
          shores.push([a, b]);
        }
      }
    }
    this.#segments = segmentGrid([...shores, ...obstacles].map((line) => ({ line, half: 0 })), SEGMENT_CELL_M, reach, OPEN_CLEARANCE_M);
  }

  #inWater(p: Point): boolean {
    return this.#areas.at(p).some(({ box, inside }) => inRect(p, box) && inside(p));
  }

  #bothSidesWet(a: Point, b: Point): boolean {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) {
      return true;
    }
    const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const [nx, ny] = [((a[1] - b[1]) / length) * SIDE_M, ((b[0] - a[0]) / length) * SIDE_M];
    return this.#inWater([mx + nx, my + ny]) && this.#inWater([mx - nx, my - ny]);
  }

  /** In the water within the map, at least `margin` (m, at most OPEN_CLEARANCE_M) from its shores, obstacles and the map's edge */
  clear(p: Point, margin: number): boolean {
    const [x, y] = p;
    const inMap = this.#inMap;
    return (
      this.#inWater(p) &&
      inMap(p) &&
      inMap([x - margin, y]) &&
      inMap([x + margin, y]) &&
      inMap([x, y - margin]) &&
      inMap([x, y + margin]) &&
      this.#segments.at(p).every(({ a, b }) => distanceToSegment(p, a, b) >= margin)
    );
  }

  /** How far p is clear of the shores, obstacles and the map's edge (m, at most OPEN_CLEARANCE_M): 0 out of the water */
  room(p: Point): number {
    if (!this.#inWater(p) || !this.#inMap(p)) {
      return 0;
    }
    let room = OPEN_CLEARANCE_M;
    for (const { a, b } of this.#segments.at(p)) {
      room = Math.min(room, distanceToSegment(p, a, b));
    }
    // the map's edge, looked at as clear does, the most room found by halving
    const [x, y] = p;
    const inMap = this.#inMap;
    const fits = (m: number) => inMap([x - m, y]) && inMap([x + m, y]) && inMap([x, y - m]) && inMap([x, y + m]);
    if (fits(room)) {
      return room;
    }
    let [low, high] = [0, room];
    while (high - low > ROUNDING_M) {
      const middle = (low + high) / 2;
      [low, high] = fits(middle) ? [middle, high] : [low, middle];
    }
    return low;
  }

  /** The straight way from a to b clear by `margin`, looked at every `margin` along it */
  clearLine(a: Point, b: Point, margin: number): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / margin));
    for (let k = 0; k <= steps; k++) {
      if (!this.clear([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps], margin)) {
        return false;
      }
    }
    return true;
  }
}

/** The routes as they are found: nodes, edges, and the parts the edges join (a union-find) */
class Graph {
  readonly nodes: Point[] = [];
  readonly #edges = new Map<string, WaterRouteEdge>();
  readonly #parent: number[] = [];
  /** The nodes by where they are, to find those near a point */
  readonly #near = new RectGrid<number>(GRID_M);

  add(p: Point): number {
    const node = this.nodes.length;
    this.nodes.push([round(p[0]), round(p[1])]);
    this.#parent.push(node);
    this.#near.add({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, node);
    return node;
  }

  join(a: number, b: number, maxSpeed?: number): void {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (a === b || this.#edges.has(key)) {
      return;
    }
    const [p, q] = [this.nodes[a], this.nodes[b]];
    this.#edges.set(key, { a: Math.min(a, b), b: Math.max(a, b), length: round(Math.hypot(q[0] - p[0], q[1] - p[1])), ...(maxSpeed !== undefined && { maxSpeed }) });
    this.#parent[this.part(a)] = this.part(b);
  }

  /** The part a node is in, by one of its nodes */
  part(node: number): number {
    let root = node;
    while (this.#parent[root] !== root) {
      root = this.#parent[root];
    }
    for (let n = node; this.#parent[n] !== root; ) {
      [n, this.#parent[n]] = [this.#parent[n], root];
    }
    return root;
  }

  /** The nodes within `reach` of p, nearest first */
  near(p: Point, reach: number): number[] {
    return this.#near
      .within(grownRect({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, reach))
      .map((node) => ({ node, d: Math.hypot(this.nodes[node][0] - p[0], this.nodes[node][1] - p[1]) }))
      .filter(({ d }) => d <= reach)
      .sort((x, y) => x.d - y.d || x.node - y.node)
      .map(({ node }) => node);
  }

  /** The parts by one of their nodes, with their nodes, smallest first */
  parts(): number[][] {
    const byPart = new Map<number, number[]>();
    this.nodes.forEach((_, node) => {
      pushTo(byPart, this.part(node), node);
    });
    return [...byPart.values()].sort((a, b) => a.length - b.length || a[0] - b[0]);
  }

  /** The nodes and edges of the parts that have a harbour, numbered again in the order they were found */
  routes(entries: Map<string, { node: number; name?: string }>): WaterRoutes {
    const harboured = new Set([...entries.values()].map(({ node }) => this.part(node)));
    const index = new Map<number, number>();
    const nodes: Point[] = [];
    this.nodes.forEach((p, node) => {
      if (harboured.has(this.part(node))) {
        index.set(node, nodes.length);
        nodes.push(p);
      }
    });
    const edges = [...this.#edges.values()]
      .flatMap((edge) => {
        const [a, b] = [index.get(edge.a), index.get(edge.b)];
        return a === undefined || b === undefined ? [] : [{ ...edge, a, b }];
      })
      .sort((x, y) => x.a - y.a || x.b - y.b);
    const harbours: WaterRoutes["harbours"] = {};
    for (const [id, { node, name }] of [...entries].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
      harbours[id] = { node: index.get(node) ?? 0, ...(name && { name }) };
    }
    return { nodes, edges, harbours };
  }
}

/**
 * The grid's points on open water in the polygons (those large enough to cruise), joined to their neighbours, the
 * diagonal ones too, where the way between is clear
 */
function gridNodes(graph: Graph, waters: Waters, polygons: Polygon[], over: Rect): void {
  const at = new Map<string, number>();
  for (const polygon of polygons) {
    const box = bounds(polygon.outer);
    const inside = insideTest(polygon);
    for (let j = Math.ceil(Math.max(box.minY, over.minY) / GRID_M); j * GRID_M <= Math.min(box.maxY, over.maxY); j++) {
      for (let i = Math.ceil(Math.max(box.minX, over.minX) / GRID_M); i * GRID_M <= Math.min(box.maxX, over.maxX); i++) {
        const p: Point = [i * GRID_M, j * GRID_M];
        if (!at.has(`${i},${j}`) && inside(p) && waters.clear(p, OPEN_CLEARANCE_M)) {
          at.set(`${i},${j}`, graph.add(p));
        }
      }
    }
  }
  for (const [key, node] of at) {
    const [i, j] = key.split(",").map(Number);
    for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const other = at.get(`${i + di},${j + dj}`);
      if (other !== undefined && waters.clearLine(graph.nodes[node], graph.nodes[other], OPEN_CLEARANCE_M)) {
        graph.join(node, other);
      }
    }
  }
}

/**
 * The fairways' points where they are clear, a point where fairways meet once, joined along them where the way
 * between is clear, and each to the nearest grid point it reaches
 */
function fairwayNodes(graph: Graph, waters: Waters, fairways: Fairway[]): void {
  const grid = graph.nodes.length;
  const at = new Map<string, number>();
  const nodeAt = (p: Point) => {
    const key = pointKey(p);
    let node = at.get(key);
    if (node === undefined && waters.clear(p, FAIRWAY_CLEARANCE_M)) {
      node = graph.add(p);
      at.set(key, node);
      const nearest = graph.near(p, GRID_M * Math.SQRT2).find((n) => n < grid && waters.clearLine(p, graph.nodes[n], FAIRWAY_CLEARANCE_M));
      if (nearest !== undefined) {
        graph.join(node, nearest);
      }
    }
    return node;
  };
  for (const { line, maxSpeed } of fairways) {
    const nodes = densify(simplifyLine(line, FAIRWAY_TOLERANCE_M), FAIRWAY_STEP_M).map(nodeAt);
    for (let k = 1; k < nodes.length; k++) {
      const [a, b] = [nodes[k - 1], nodes[k]];
      if (a !== undefined && b !== undefined && waters.clearLine(graph.nodes[a], graph.nodes[b], FAIRWAY_CLEARANCE_M)) {
        graph.join(a, b, maxSpeed);
      }
    }
  }
}

/** Each part of the graph, smallest first, joined to another part that a path through narrow water reaches */
function joinParts(graph: Graph, waters: Waters): void {
  for (const nodes of graph.parts()) {
    const part = graph.part(nodes[0]);
    const box = grownRect(bounds(nodes.map((n) => graph.nodes[n])), LINK_REACH_M);
    const others = graph.nodes.some((p, n) => inRect(p, box) && graph.part(n) !== part);
    if (others) {
      linkPath(graph, waters, nodes.map((n) => ({ p: graph.nodes[n], node: n })), (n) => graph.part(n) !== part);
    }
  }
}

/**
 * The entries of the harbours (the piers' harbour, else a pier to moor at), each the nearest place in the water to the
 * middle of its piers, joined to the graph through narrow water; those that reach none are left out
 */
function harbourEntries(graph: Graph, waters: Waters, piers: Pier[]): Map<string, { node: number; name?: string }> {
  const harbours = new Map<string, { name?: string; points: Point[] }>();
  for (const pier of piers) {
    const id = pier.harbour?.osm ?? (pier.mooring && pier.mooring !== "no" ? pier.osm : undefined);
    if (id === undefined) {
      continue;
    }
    const harbour = harbours.get(id) ?? { name: pier.harbour ? pier.harbour.name : pier.name, points: [] };
    harbour.points.push(...(pier.line ?? pier.outline ?? []));
    harbours.set(id, harbour);
  }
  const entries = new Map<string, { node: number; name?: string }>();
  const unjoined = new Set<number>();
  for (const [id, { name, points }] of [...harbours].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const middle: Point = [points.reduce((sum, p) => sum + p[0], 0) / points.length, points.reduce((sum, p) => sum + p[1], 0) / points.length];
    const entry = nearestPlace(middle, ENTRY_REACH_M, ENTRY_STEP_M, (q) => (waters.clear(q, NARROW_CLEARANCE_M) ? q : undefined));
    if (entry === undefined) {
      continue;
    }
    const node = graph.add(entry);
    if (linkPath(graph, waters, [{ p: graph.nodes[node], node }], (n) => n !== node && !unjoined.has(n))) {
      entries.set(id, { node, ...(name && { name }) });
    } else {
      unjoined.add(node);
    }
  }
  return entries;
}

/**
 * The shortest path on the lattice through water clear by NARROW_CLEARANCE_M from the sources to a node `goal` takes,
 * at most LINK_REACH_M long, straightened and added to the graph; whether there was one
 */
function linkPath(graph: Graph, waters: Waters, sources: { p: Point; node: number }[], goal: (node: number) => boolean): boolean {
  const clear = new Map<number, boolean>();
  const isClear = (key: number) => {
    let known = clear.get(key);
    if (known === undefined) {
      known = waters.clear(latticePoint(key), NARROW_CLEARANCE_M);
      clear.set(key, known);
    }
    return known;
  };
  const distance = new Map<number, number>();
  const from = new Map<number, number | { node: number }>();
  const heap = new MinHeap<number>();
  for (const { p, node } of sources) {
    for (const key of latticeAround(p)) {
      const d = Math.hypot(latticePoint(key)[0] - p[0], latticePoint(key)[1] - p[1]);
      if (d < (distance.get(key) ?? Infinity) && isClear(key) && waters.clearLine(p, latticePoint(key), NARROW_CLEARANCE_M)) {
        distance.set(key, d);
        from.set(key, { node });
        heap.push(key, d);
      }
    }
  }
  for (let top = heap.pop(); top !== undefined; top = heap.pop()) {
    const { item: key, value: d } = top;
    if (d > (distance.get(key) ?? Infinity)) {
      continue;
    }
    const p = latticePoint(key);
    const end = graph.near(p, LINK_END_M).find((n) => goal(n) && waters.clearLine(p, graph.nodes[n], NARROW_CLEARANCE_M));
    if (end !== undefined) {
      addPath(graph, waters, [...pathTo(key, from), p], startOf(key, from), end);
      return true;
    }
    const [i, j] = latticeIndex(key);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const next = latticeKey(i + di, j + dj);
      const nd = d + LATTICE_M * Math.hypot(di, dj);
      if (nd <= LINK_REACH_M && nd < (distance.get(next) ?? Infinity) && isClear(next)) {
        distance.set(next, nd);
        from.set(next, key);
        heap.push(next, nd);
      }
    }
  }
  return false;
}

/** The points of the path on the lattice before `key`, from its source node's */
function pathTo(key: number, from: Map<number, number | { node: number }>): Point[] {
  const points: Point[] = [];
  for (let at = from.get(key); typeof at === "number"; at = from.get(at)) {
    points.unshift(latticePoint(at));
  }
  return points;
}

function startOf(key: number, from: Map<number, number | { node: number }>): number {
  let at = from.get(key);
  while (typeof at === "number") {
    at = from.get(at);
  }
  return at?.node ?? -1;
}

/** A path from node `start` through the points to node `end`, straightened: from each turn on to the farthest point it sees */
function addPath(graph: Graph, waters: Waters, points: Point[], start: number, end: number): void {
  const path = [graph.nodes[start], ...points, graph.nodes[end]];
  const last = path.length - 1;
  let previous = start;
  for (let i = 0; i < last; ) {
    let j = last;
    while (j > i + 1 && !waters.clearLine(path[i], path[j], NARROW_CLEARANCE_M)) {
      j--;
    }
    const node = j === last ? end : graph.add(path[j]);
    graph.join(previous, node);
    [previous, i] = [node, j];
  }
}

const LATTICE_SPAN = 2 ** 20;
const LATTICE_OFFSET = 2 ** 19;

function latticeKey(i: number, j: number): number {
  return (i + LATTICE_OFFSET) * LATTICE_SPAN + (j + LATTICE_OFFSET);
}

function latticeIndex(key: number): [number, number] {
  return [Math.floor(key / LATTICE_SPAN) - LATTICE_OFFSET, (key % LATTICE_SPAN) - LATTICE_OFFSET];
}

function latticePoint(key: number): Point {
  const [i, j] = latticeIndex(key);
  return [i * LATTICE_M, j * LATTICE_M];
}

/** The lattice's points around p, two rings of them */
function latticeAround(p: Point): number[] {
  const [i, j] = [Math.floor(p[0] / LATTICE_M), Math.floor(p[1] / LATTICE_M)];
  const keys: number[] = [];
  for (let di = -1; di <= 2; di++) {
    for (let dj = -1; dj <= 2; dj++) {
      keys.push(latticeKey(i + di, j + dj));
    }
  }
  return keys;
}

function round(value: number): number {
  return Math.round(value / ROUNDING_M) / (1 / ROUNDING_M);
}
