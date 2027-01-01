// Boats follow the fairways OSM maps and cruise a grid over open water elsewhere. Narrow water the grid misses (a bay, a
// strait between islands) is crossed by a path found on a fine lattice and straightened. The parts of the graph no
// harbour reaches are left out.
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
  ringEdges,
  segmentGrid,
  simplifyLine,
  type Point,
  type Polygon,
  type Rect,
} from "./geometry.ts";
import { bounds, type OverpassResponse } from "./osm.ts";
import type { Dam, Mooring, Pier } from "./landmarks.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { firstOf, itemAt, lastOf } from "./sequences.ts";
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
  /** Meters */
  length: number;
  /** km/h, along a fairway with a speed limit */
  maxSpeed?: number;
  /** Meters the water is clear to either side of it all along; missing where as clear as open water */
  clearance?: number;
}

/** Or a recommended track */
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

const OPEN_CLEARANCE_M = 25;
/** A fairway leads through narrower water */
const FAIRWAY_CLEARANCE_M = 5;
const NARROW_CLEARANCE_M = 4;
const GRID_M = 250;
const MIN_WATER_AREA_M2 = 200_000;
const FAIRWAY_TOLERANCE_M = 5;
const FAIRWAY_STEP_M = GRID_M;
const ENTRY_REACH_M = 200;
const ENTRY_STEP_M = 2;
const LATTICE_M = 10;
const MAX_LINK_M = 1500;
const LINK_END_M = 2 * LATTICE_M;
const SIDE_M = 0.5;
const ROOM_STEP_M = 2;
const ROUNDING_M = 0.1;
const SEGMENT_CELL_M = 50;
const AREA_CELL_M = 500;
const KMH_BY_UNIT: Record<string, number> = { "": 1, "km/h": 1, kmh: 1, knots: 1.852, kn: 1.852, mph: 1.609344 };

export const FAIRWAY_SELECTORS = ["way[waterway=fairway]", 'way["seamark:type"~"^(fairway|recommended_track)$"]'];

/** In meters around origin, without those closed to boats */
export function parseFairways(elements: OverpassResponse["elements"], origin: GeoPoint): Fairway[] {
  const toPoint = latLonMeters(origin);
  const result: Fairway[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    const seamark = tags["seamark:type"];
    if (element.type !== "way" || !element.geometry || element.geometry.length < 2 || (tags.waterway !== "fairway" && seamark !== "fairway" && seamark !== "recommended_track")) {
      continue;
    }
    const [first, last] = [firstOf(element.geometry), lastOf(element.geometry)];
    if ((first.lat === last.lat && first.lon === last.lon) || tags.boat === "no" || tags.motorboat === "no" || tags.intermittent === "yes") {
      continue;
    }
    const maxSpeed = speedKmh(tags["maxspeed:navigation"]) ?? speedKmh(tags.maxspeed);
    result.push({ osm: `w${element.id}`, line: element.geometry.map(toPoint), ...(maxSpeed !== undefined && { maxSpeed }) });
  }
  return result;
}

export function speedKmh(value: string | undefined): number | undefined {
  const [, digits, unit] = /^\s*(\d+(?:[.,]\d+)?)\s*([a-z/]*)\s*$/i.exec(value ?? "") ?? [];
  const kmh = unit === undefined ? undefined : KMH_BY_UNIT[unit.toLowerCase()];
  return digits !== undefined && kmh !== undefined ? Math.round(Number(digits.replace(",", ".")) * kmh * 10) / 10 : undefined;
}

/** For the whole map at once: `over` is the rectangle around it, and the harbours are the piers' */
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

/** The least room along the edge, less how far a point on it may be from where it was looked at */
function withClearance(edge: WaterRouteEdge, nodes: Point[], waters: Waters): WaterRouteEdge {
  const [a, b] = [itemAt(nodes, edge.a), itemAt(nodes, edge.b)];
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / ROOM_STEP_M));
  let least = OPEN_CLEARANCE_M;
  for (let k = 0; k <= steps; k++) {
    least = Math.min(least, waters.roomM([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]));
  }
  return least < OPEN_CLEARANCE_M ? { ...edge, clearance: Math.max(0, Math.floor((least - ROOM_STEP_M / 2) / ROUNDING_M) / (1 / ROUNDING_M)) } : edge;
}

function obstacleLines({ dams = [], piers = [], moorings = [] }: WaterObstacles): Point[][] {
  const closed = (ring: Point[]) => [...ring, firstOf(ring)];
  return [...dams, ...piers, ...moorings].flatMap((o) => [
    ...("line" in o && o.line ? [o.line] : []),
    ...("outline" in o && o.outline ? [closed(o.outline)] : []),
    ...("holes" in o && o.holes ? o.holes.map(closed) : []),
  ]);
}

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
    // an edge between two water areas is no shore
    const shores: Point[][] = [];
    for (const ring of polygons.flatMap((polygon) => [polygon.outer, ...polygon.holes])) {
      for (const [a, b] of ringEdges(ring)) {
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

  /** `margin` is at most OPEN_CLEARANCE_M: no segments are found farther off */
  clear(p: Point, margin: number): boolean {
    return (
      this.#inWater(p) &&
      this.#inMap(p) &&
      this.#clearOfMapEdge(p, margin) &&
      this.#segments.at(p).every(({ a, b }) => distanceToSegment(p, a, b) >= margin)
    );
  }

  #clearOfMapEdge([x, y]: Point, margin: number): boolean {
    const inMap = this.#inMap;
    return inMap([x - margin, y]) && inMap([x + margin, y]) && inMap([x, y - margin]) && inMap([x, y + margin]);
  }

  /** How far p is clear all round, at most OPEN_CLEARANCE_M; 0 out of the water */
  roomM(p: Point): number {
    if (!this.#inWater(p) || !this.#inMap(p)) {
      return 0;
    }
    let room = OPEN_CLEARANCE_M;
    for (const { a, b } of this.#segments.at(p)) {
      room = Math.min(room, distanceToSegment(p, a, b));
    }
    if (this.#clearOfMapEdge(p, room)) {
      return room;
    }
    let [low, high] = [0, room];
    while (high - low > ROUNDING_M) {
      const middle = (low + high) / 2;
      [low, high] = this.#clearOfMapEdge(p, middle) ? [middle, high] : [low, middle];
    }
    return low;
  }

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

/** A part is the nodes that edges join, directly or through others (a union-find) */
class Graph {
  readonly nodes: Point[] = [];
  readonly #edges = new Map<string, WaterRouteEdge>();
  readonly #parent: number[] = [];
  readonly #near = new RectGrid<number>(GRID_M);

  add(p: Point): number {
    const node = this.nodes.length;
    this.nodes.push([round(p[0]), round(p[1])]);
    this.#parent.push(node);
    this.#near.add({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, node);
    return node;
  }

  pointOf(node: number): Point {
    return itemAt(this.nodes, node);
  }

  join(a: number, b: number, maxSpeed?: number): void {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (a === b || this.#edges.has(key)) {
      return;
    }
    const [p, q] = [this.pointOf(a), this.pointOf(b)];
    this.#edges.set(key, { a: Math.min(a, b), b: Math.max(a, b), length: round(Math.hypot(q[0] - p[0], q[1] - p[1])), ...(maxSpeed !== undefined && { maxSpeed }) });
    this.#parent[this.part(a)] = this.part(b);
  }

  /** Known by one of its nodes, until the next join */
  part(node: number): number {
    let root = node;
    for (let up = this.#parentOf(root); up !== root; up = this.#parentOf(root)) {
      root = up;
    }
    let n = node;
    for (let up = this.#parentOf(n); up !== root; up = this.#parentOf(n)) {
      this.#parent[n] = root;
      n = up;
    }
    return root;
  }

  #parentOf(node: number): number {
    const parent = this.#parent[node];
    if (parent === undefined) {
      throw new RangeError(`no node ${node} on the water`);
    }
    return parent;
  }

  nearestFirst(p: Point, reach: number): number[] {
    return this.#near
      .within(grownRect({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, reach))
      .map((node) => {
        const [e, n] = this.pointOf(node);
        return { node, d: Math.hypot(e - p[0], n - p[1]) };
      })
      .filter(({ d }) => d <= reach)
      .sort((x, y) => x.d - y.d || x.node - y.node)
      .map(({ node }) => node);
  }

  partsSmallestFirst(): number[][] {
    const byPart = new Map<number, number[]>();
    this.nodes.forEach((_, node) => {
      pushTo(byPart, this.part(node), node);
    });
    return [...byPart.values()].sort((a, b) => a.length - b.length || firstOf(a) - firstOf(b));
  }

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
    for (const [id, { node: entry, name }] of [...entries].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
      const node = index.get(entry);
      if (node === undefined) {
        throw new Error(`the harbour ${id} has its entry on no route`);
      }
      harbours[id] = { node, ...(name && { name }) };
    }
    return { nodes, edges, harbours };
  }
}

function gridNodes(graph: Graph, waters: Waters, polygons: Polygon[], over: Rect): void {
  const at = new Map<string, { i: number; j: number; node: number }>();
  for (const polygon of polygons) {
    const box = bounds(polygon.outer);
    const inside = insideTest(polygon);
    for (let j = Math.ceil(Math.max(box.minY, over.minY) / GRID_M); j * GRID_M <= Math.min(box.maxY, over.maxY); j++) {
      for (let i = Math.ceil(Math.max(box.minX, over.minX) / GRID_M); i * GRID_M <= Math.min(box.maxX, over.maxX); i++) {
        const p: Point = [i * GRID_M, j * GRID_M];
        if (!at.has(`${i},${j}`) && inside(p) && waters.clear(p, OPEN_CLEARANCE_M)) {
          at.set(`${i},${j}`, { i, j, node: graph.add(p) });
        }
      }
    }
  }
  for (const { i, j, node } of at.values()) {
    for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]] satisfies Point[]) {
      const other = at.get(`${i + di},${j + dj}`);
      if (other !== undefined && waters.clearLine(graph.pointOf(node), graph.pointOf(other.node), OPEN_CLEARANCE_M)) {
        graph.join(node, other.node);
      }
    }
  }
}

function fairwayNodes(graph: Graph, waters: Waters, fairways: Fairway[]): void {
  const gridNodeCount = graph.nodes.length;
  const at = new Map<string, number>();
  const nodeAt = (p: Point) => {
    const key = pointKey(p);
    let node = at.get(key);
    if (node === undefined && waters.clear(p, FAIRWAY_CLEARANCE_M)) {
      node = graph.add(p);
      at.set(key, node);
      const nearest = graph.nearestFirst(p, GRID_M * Math.SQRT2).find((n) => n < gridNodeCount && waters.clearLine(p, graph.pointOf(n), FAIRWAY_CLEARANCE_M));
      if (nearest !== undefined) {
        graph.join(node, nearest);
      }
    }
    return node;
  };
  for (const { line, maxSpeed } of fairways) {
    const nodes = densify(simplifyLine(line, FAIRWAY_TOLERANCE_M), FAIRWAY_STEP_M).map(nodeAt);
    let previous: number | undefined;
    for (const node of nodes) {
      if (previous !== undefined && node !== undefined && waters.clearLine(graph.pointOf(previous), graph.pointOf(node), FAIRWAY_CLEARANCE_M)) {
        graph.join(previous, node, maxSpeed);
      }
      previous = node;
    }
  }
}

function joinParts(graph: Graph, waters: Waters): void {
  for (const nodes of graph.partsSmallestFirst()) {
    const part = graph.part(firstOf(nodes));
    const box = grownRect(bounds(nodes.map((n) => graph.pointOf(n))), MAX_LINK_M);
    const others = graph.nodes.some((p, n) => inRect(p, box) && graph.part(n) !== part);
    if (others) {
      linkPath(graph, waters, nodes.map((n) => ({ p: graph.pointOf(n), node: n })), (n) => graph.part(n) !== part);
    }
  }
}

/** A pier to moor at that is in no harbour is one of its own */
function harbourEntries(graph: Graph, waters: Waters, piers: Pier[]): Map<string, { node: number; name?: string }> {
  const harbours = new Map<string, { name: string | undefined; points: Point[] }>();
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
    if (linkPath(graph, waters, [{ p: graph.pointOf(node), node }], (n) => n !== node && !unjoined.has(n))) {
      entries.set(id, { node, ...(name && { name }) });
    } else {
      unjoined.add(node);
    }
  }
  return entries;
}

/** Adds the shortest path through narrow water from the sources to a node `goal` takes; whether there was one */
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
    const end = graph.nearestFirst(p, LINK_END_M).find((n) => goal(n) && waters.clearLine(p, graph.pointOf(n), NARROW_CLEARANCE_M));
    if (end !== undefined) {
      addPath(graph, waters, [...pathBefore(key, from), p], startOf(key, from), end);
      return true;
    }
    const [i, j] = latticeIndex(key);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] satisfies Point[]) {
      const next = latticeKey(i + di, j + dj);
      const nd = d + LATTICE_M * Math.hypot(di, dj);
      if (nd <= MAX_LINK_M && nd < (distance.get(next) ?? Infinity) && isClear(next)) {
        distance.set(next, nd);
        from.set(next, key);
        heap.push(next, nd);
      }
    }
  }
  return false;
}

function pathBefore(key: number, from: Map<number, number | { node: number }>): Point[] {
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
  if (at === undefined) {
    throw new Error("a path on the water starts at no node");
  }
  return at.node;
}

/** Straightened: from each turn on to the farthest point it sees */
function addPath(graph: Graph, waters: Waters, points: Point[], start: number, end: number): void {
  const path = [graph.pointOf(start), ...points, graph.pointOf(end)];
  const last = path.length - 1;
  let previous = start;
  for (let i = 0; i < last; ) {
    let farthestSeen = last;
    while (farthestSeen > i + 1 && !waters.clearLine(itemAt(path, i), itemAt(path, farthestSeen), NARROW_CLEARANCE_M)) {
      farthestSeen--;
    }
    const node = farthestSeen === last ? end : graph.add(itemAt(path, farthestSeen));
    graph.join(previous, node);
    [previous, i] = [node, farthestSeen];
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
