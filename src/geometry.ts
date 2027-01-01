import earcut from "earcut";
import { firstOf, itemAt, lastOf, pairsOf, present } from "./sequences.ts";

/** [east, north] in meters */
export type Point = [number, number];
/** A closed ring without the repeated closing point. */
export type Ring = Point[];

export interface Polygon {
  outer: Ring;
  holes: Ring[];
}

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function pointsEveryMeter(a: Point, c: Point): Point[] {
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const points: Point[] = [];
  for (let d = 0; d <= length; d += 1) {
    points.push(length > 0 ? [a[0] + ((c[0] - a[0]) * d) / length, a[1] + ((c[1] - a[1]) * d) / length] : a);
  }
  return points;
}

export function densify(line: Point[], maxStep: number): Point[] {
  const out: Point[] = [firstOf(line)];
  for (const [a, c] of pairsOf(line)) {
    const pieces = Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / maxStep);
    for (let k = 1; k < pieces; k++) {
      out.push([a[0] + ((c[0] - a[0]) * k) / pieces, a[1] + ((c[1] - a[1]) * k) / pieces]);
    }
    out.push(c);
  }
  return out;
}

/** `along` is the line's distancesAlong, `d` a distance as they are */
export function pointAt(line: Point[], along: number[], d: number): Point {
  for (let i = 1; i < line.length; i++) {
    const end = present(along[i]);
    if (d <= end || i === line.length - 1) {
      const start = present(along[i - 1]);
      const [a, c] = [present(line[i - 1]), present(line[i])];
      const span = end - start;
      const t = span > 0 ? Math.min(Math.max((d - start) / span, 0), 1) : 0;
      return [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
    }
  }
  return firstOf(line);
}

export function lineStretch(line: Point[], along: number[], from: number, to: number): Point[] {
  const points: Point[] = [pointAt(line, along, from)];
  for (const [i, p] of line.entries()) {
    const d = present(along[i]);
    if (d > from && d < to) {
      points.push(p);
    }
  }
  points.push(pointAt(line, along, to));
  return points.filter((p, i) => {
    const previous = points[i - 1];
    return !previous || Math.hypot(p[0] - previous[0], p[1] - previous[1]) > 1e-6;
  });
}

export function lineLength(line: Point[]): number {
  let length = 0;
  let previous: Point | undefined;
  for (const p of line) {
    if (previous) {
      length += Math.hypot(p[0] - previous[0], p[1] - previous[1]);
    }
    previous = p;
  }
  return length;
}

export function distancesAlong(line: Point[], start = 0): number[] {
  const along = [start];
  let length = start;
  let previous: Point | undefined;
  for (const p of line) {
    if (previous) {
      length += Math.hypot(p[0] - previous[0], p[1] - previous[1]);
      along.push(length);
    }
    previous = p;
  }
  return along;
}

export function inRect([x, y]: Point, box: Rect): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

export function halfwayAlong(line: Point[]): Point {
  const segments = pairsOf(line).map(([a, c]) => ({ a, c, length: Math.hypot(c[0] - a[0], c[1] - a[1]) }));
  let left = segments.reduce((sum, { length }) => sum + length, 0) / 2;
  for (const { a, c, length } of segments) {
    if (left <= length && length > 0) {
      const t = left / length;
      return [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
    }
    left -= length;
  }
  return firstOf(line);
}

export function segmentGrid(lines: { line: Point[]; half: number }[], cell: number, over: Rect, margin: number): RectGrid<{ a: Point; b: Point; half: number }> {
  const grid = new RectGrid<{ a: Point; b: Point; half: number }>(cell, over);
  for (const { line, half } of lines) {
    for (const [a, b] of pairsOf(line)) {
      const r = half + margin;
      grid.add({ minX: Math.min(a[0], b[0]) - r, minY: Math.min(a[1], b[1]) - r, maxX: Math.max(a[0], b[0]) + r, maxY: Math.max(a[1], b[1]) + r }, { a, b, half });
    }
  }
  return grid;
}

export function rectsMeet(a: Rect, b: Rect, margin = 0): boolean {
  return a.minX <= b.maxX + margin && a.maxX >= b.minX - margin && a.minY <= b.maxY + margin && a.maxY >= b.minY - margin;
}

export function grownRect(box: Rect, by: number): Rect {
  return { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by };
}

export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function clipPolyline(line: Point[], rect: Rect): Point[][] {
  const result: Point[][] = [];
  let current: Point[] = [];
  for (const [from, to] of pairsOf(line)) {
    const segment = clipSegment(from, to, rect);
    if (!segment) {
      continue;
    }
    const [a, b] = segment;
    const last = current[current.length - 1];
    if (!last || last[0] !== a[0] || last[1] !== a[1]) {
      if (current.length >= 2) {
        result.push(current);
      }
      current = [a];
    }
    current.push(b);
  }
  if (current.length >= 2) {
    result.push(current);
  }
  return result;
}

/** Liang–Barsky */
function clipSegment(a: Point, b: Point, rect: Rect): [Point, Point] | undefined {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, a[0] - rect.minX],
    [dx, rect.maxX - a[0]],
    [-dy, a[1] - rect.minY],
    [dy, rect.maxY - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) {
        return undefined;
      }
    } else {
      const t = q / p;
      if (p < 0) {
        t0 = Math.max(t0, t);
      } else {
        t1 = Math.min(t1, t);
      }
    }
  }
  // t0 === t1 only touches the rectangle at one point
  if (t0 >= t1) {
    return undefined;
  }
  // keep the original endpoints exactly, so consecutive segments still join
  const start: Point = t0 === 0 ? a : [a[0] + t0 * dx, a[1] + t0 * dy];
  const end: Point = t1 === 1 ? b : [a[0] + t1 * dx, a[1] + t1 * dy];
  return [start, end];
}

/**
 * Sutherland–Hodgman: a concave ring that crosses the rectangle more than twice comes out as one ring with zero-width
 * connecting edges, which still fills correctly
 */
export function clipRing(ring: Ring, rect: Rect): Ring | undefined {
  const edges = [
    { inside: (p: Point) => p[0] >= rect.minX, intersect: (a: Point, b: Point) => atX(a, b, rect.minX) },
    { inside: (p: Point) => p[0] <= rect.maxX, intersect: (a: Point, b: Point) => atX(a, b, rect.maxX) },
    { inside: (p: Point) => p[1] >= rect.minY, intersect: (a: Point, b: Point) => atY(a, b, rect.minY) },
    { inside: (p: Point) => p[1] <= rect.maxY, intersect: (a: Point, b: Point) => atY(a, b, rect.maxY) },
  ];
  let output = ring;
  for (const { inside, intersect } of edges) {
    const input = output;
    output = [];
    let previous = input[input.length - 1];
    for (const current of input) {
      const currentIn = inside(current);
      if (previous && currentIn !== inside(previous)) {
        output.push(intersect(previous, current));
      }
      if (currentIn) {
        output.push(current);
      }
      previous = current;
    }
  }
  const cleaned = dedupe(output);
  return cleaned.length >= 3 && Math.abs(ringArea(cleaned)) > 1e-6 ? cleaned : undefined;
}

function atX(a: Point, b: Point, x: number): Point {
  return [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
}

function atY(a: Point, b: Point, y: number): Point {
  return [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];
}

export function clipPolygon(polygon: Polygon, rect: Rect): Polygon | undefined {
  const outer = clipRing(polygon.outer, rect);
  if (!outer) {
    return undefined;
  }
  const holes = polygon.holes.map((hole) => clipRing(hole, rect)).filter((hole) => hole !== undefined);
  return { outer, holes };
}

/** What the map's tiles keep coordinates and heights to: points nearer than it are one there */
export const RESOLUTION_M = 0.1;

/** Not rounded, as ways that join share the point exactly */
export function pointKey(p: Point): string {
  return `${p[0]},${p[1]}`;
}

/** Drops a closing point equal to the first, too */
export function dedupe(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const p of points) {
    const last = result[result.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) {
      result.push(p);
    }
  }
  while (result.length > 1 && samePoint(firstOf(result), lastOf(result))) {
    result.pop();
  }
  return result;
}

function samePoint(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

export function orientRings(polygon: Polygon): Polygon {
  const orient = (ring: Ring, ccw: boolean) => (ringArea(ring) > 0 === ccw ? ring : [...ring].reverse());
  return { outer: orient(polygon.outer, true), holes: polygon.holes.map((hole) => orient(hole, false)) };
}

export function polygonArea(polygon: Polygon): number {
  return Math.abs(ringArea(polygon.outer)) - polygon.holes.reduce((sum, hole) => sum + Math.abs(ringArea(hole)), 0);
}

export function ringEdges<P extends {} | null>(ring: readonly P[]): [P, P][] {
  return ring.map((p, i) => [p, present(ring[(i + 1) % ring.length])]);
}

/** Positive for counter-clockwise rings, negative for clockwise */
export function ringArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = present(ring[i]);
    const [x2, y2] = present(ring[(i + 1) % ring.length]);
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export function ringCentroid(ring: Ring): Point {
  const area = ringArea(ring);
  if (Math.abs(area) < 1e-9) {
    return firstOf(ring);
  }
  let cx = 0;
  let cy = 0;
  for (const [[x1, y1], [x2, y2]] of ringEdges(ring)) {
    const cross = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  return [cx / (6 * area), cy / (6 * area)];
}

export function extent(ring: Ring, angleRad: number): number {
  const [dx, dy] = [Math.cos(angleRad), Math.sin(angleRad)];
  let min = Infinity;
  let max = -Infinity;
  for (const [x, y] of ring) {
    min = Math.min(min, x * dx + y * dy);
    max = Math.max(max, x * dx + y * dy);
  }
  return max - min;
}

export function inBoxFrame(points: [east: number, north: number, value: number][], ring: Ring, angleRad: number): [along: number, across: number, value: number][] {
  const centre = boxCentre(ring, angleRad);
  const [cos, sin] = [Math.cos(angleRad), Math.sin(angleRad)];
  return points.map(([e, n, z]) => {
    const [de, dn] = [e - centre[0], n - centre[1]];
    return [de * cos + dn * sin, -de * sin + dn * cos, z];
  });
}

/** The smallest with a side along one of the ring's edges; `angle` is its long side's, in radians, 0 .. pi */
export function orientedBox(ring: Ring): { angle: number; length: number; width: number } {
  const box = (angle: number) => {
    const along = extent(ring, angle);
    const across = extent(ring, angle + Math.PI / 2);
    return along >= across ? { angle, length: along, width: across } : { angle: angle + Math.PI / 2, length: across, width: along };
  };
  let best = box(0);
  for (const [[x1, y1], [x2, y2]] of ringEdges(ring)) {
    if (x1 !== x2 || y1 !== y2) {
      const candidate = box(Math.atan2(y2 - y1, x2 - x1));
      if (candidate.length * candidate.width < best.length * best.width - 1e-9) {
        best = candidate;
      }
    }
  }
  const angle = ((best.angle % Math.PI) + Math.PI) % Math.PI;
  return { ...best, angle };
}

export function boxCentre(ring: Ring, angleRad: number): Point {
  const along: Point = [Math.cos(angleRad), Math.sin(angleRad)];
  const across: Point = [-along[1], along[0]];
  let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [e, n] of ring) {
    const u = e * along[0] + n * along[1];
    const v = e * across[0] + n * across[1];
    [u0, u1, v0, v1] = [Math.min(u0, u), Math.max(u1, u), Math.min(v0, v), Math.max(v1, v)];
  }
  const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
  return [u * along[0] + v * across[0], u * along[1] + v * across[1]];
}

export function distanceToRing(point: Point, ring: Ring): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const c = ring[i + 1] ?? ring[0];
    if (a && c) {
      best = Math.min(best, distanceToSegment(point, a, c));
    }
  }
  return best;
}

export function pointInRing(point: Point, ring: Ring): boolean {
  const [x, y] = point;
  let previous = ring[ring.length - 1];
  if (!previous) {
    return false;
  }
  let inside = false;
  for (const current of ring) {
    const [xi, yi] = current;
    const [xj, yj] = previous;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
    previous = current;
  }
  return inside;
}

export function pointInPolygon(point: Point, polygon: Polygon): boolean {
  return pointInRing(point, polygon.outer) && !polygon.holes.some((hole) => pointInRing(point, hole));
}

/** Banding a ring of fewer points would not pay */
const MIN_BANDED_RING_POINTS = 32;
const EDGES_PER_BAND = 8;
const MAX_BANDS = 4096;

/** Answers as pointInPolygon, faster for many points in one large polygon */
export function polygonTest(polygon: Polygon): (point: Point) => boolean {
  const outer = ringTest(polygon.outer);
  const holes = polygon.holes.map(ringTest);
  return (point) => outer(point) && !holes.some((hole) => hole(point));
}

function ringTest(ring: Ring): (point: Point) => boolean {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of ring) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const count = Math.min(MAX_BANDS, Math.ceil(ring.length / EDGES_PER_BAND));
  const height = (maxY - minY) / count;
  if (ring.length < MIN_BANDED_RING_POINTS || !(height > 0)) {
    return (point) => pointInRing(point, ring);
  }
  // monotonic in y, so an edge from y1 to y2 is in the bands of every y between them
  const bandOf = (y: number) => Math.min(count - 1, Math.floor((y - minY) / height));
  // each edge as xi, yi, xj, yj, as pointInRing has them
  const bands: [xi: number, yi: number, xj: number, yj: number][][] = Array.from({ length: count }, () => []);
  for (const [[xj, yj], [xi, yi]] of ringEdges(ring)) {
    if (yi !== yj) {
      const edge: [number, number, number, number] = [xi, yi, xj, yj];
      for (let band = bandOf(Math.min(yi, yj)); band <= bandOf(Math.max(yi, yj)); band++) {
        itemAt(bands, band).push(edge);
      }
    }
  }
  return ([x, y]) => {
    // no edge reaches a point outside the ring's heights
    if (!(y >= minY && y < maxY)) {
      return false;
    }
    let inside = false;
    for (const edge of itemAt(bands, bandOf(y))) {
      const xi = edge[0];
      const yi = edge[1];
      const xj = edge[2];
      const yj = edge[3];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
}

const EVERYWHERE: Rect = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

/** Things by their bounding boxes; those outside `over` are not kept */
export class RectGrid<T> {
  readonly #cell: number;
  readonly #over: Rect;
  readonly #cells = new Map<string, T[]>();

  constructor(cell: number, over: Rect = EVERYWHERE) {
    this.#cell = cell;
    this.#over = over;
  }

  add(rect: Rect, item: T): void {
    const over = this.#over;
    const minI = Math.floor(Math.max(rect.minX, over.minX) / this.#cell);
    const maxI = Math.floor(Math.min(rect.maxX, over.maxX) / this.#cell);
    const minJ = Math.floor(Math.max(rect.minY, over.minY) / this.#cell);
    const maxJ = Math.floor(Math.min(rect.maxY, over.maxY) / this.#cell);
    for (let i = minI; i <= maxI; i++) {
      for (let j = minJ; j <= maxJ; j++) {
        pushTo(this.#cells, `${i},${j}`, item);
      }
    }
  }

  /** The things whose box may hold the point */
  at(point: Point): T[] {
    return this.#cells.get(`${Math.floor(point[0] / this.#cell)},${Math.floor(point[1] / this.#cell)}`) ?? [];
  }

  /** The things whose box may meet the rectangle; one over several cells comes once for each */
  within(rect: Rect): T[] {
    const result: T[] = [];
    for (let i = Math.floor(rect.minX / this.#cell); i <= Math.floor(rect.maxX / this.#cell); i++) {
      for (let j = Math.floor(rect.minY / this.#cell); j <= Math.floor(rect.maxY / this.#cell); j++) {
        result.push(...(this.#cells.get(`${i},${j}`) ?? []));
      }
    }
    return result;
  }
}

const BOX_CELL_M = 50;

/** The indices of the boxes that may meet a rectangle inside `over`, ascending, as a loop over all would meet them */
export function indexBoxes(boxes: readonly Rect[], over: Rect): (rect: Rect) => number[] {
  const grid = new RectGrid<number>(BOX_CELL_M, over);
  boxes.forEach((box, index) => grid.add(box, index));
  return (rect) => [...new Set(grid.within(rect))].sort((a, b) => a - b);
}

export function indexOwnBoxes(boxes: readonly Rect[]): (rect: Rect) => number[] {
  if (boxes.length === 0) {
    return () => [];
  }
  const over = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { minX, minY, maxX, maxY } of boxes) {
    over.minX = Math.min(over.minX, minX, maxX);
    over.minY = Math.min(over.minY, minY, maxY);
    over.maxX = Math.max(over.maxX, minX, maxX);
    over.maxY = Math.max(over.maxY, minY, maxY);
  }
  return indexBoxes(boxes, over);
}

export function stitchRings<T extends {} | null>(ways: T[][], same: (a: T, b: T) => boolean): { rings: T[][]; unclosed: number } {
  const rings: T[][] = [];
  const open = ways.filter((way) => way.length >= 2).map((way) => [...way]);
  let unclosed = 0;
  for (let ring = open.pop(); ring !== undefined; ring = open.pop()) {
    while (!same(firstOf(ring), lastOf(ring))) {
      const end = lastOf(ring);
      const index = open.findIndex((way) => same(firstOf(way), end) || same(lastOf(way), end));
      if (index < 0) {
        break;
      }
      const next = itemAt(open, index);
      open.splice(index, 1);
      if (!same(firstOf(next), end)) {
        next.reverse();
      }
      ring.push(...next.slice(1));
    }
    if (same(firstOf(ring), lastOf(ring)) && ring.length >= 4) {
      rings.push(ring.slice(0, -1));
    } else {
      unclosed++;
    }
  }
  return { rings, unclosed };
}

/** Vertex indices, three per triangle, into the outer ring followed by the holes in order */
export function triangulate(polygon: Polygon): number[] {
  const rings = [polygon.outer, ...polygon.holes];
  const holeStarts: number[] = [];
  let count = polygon.outer.length;
  for (const hole of polygon.holes) {
    holeStarts.push(count);
    count += hole.length;
  }
  return earcut(rings.flat(2), holeStarts);
}

/** Douglas–Peucker */
export function simplifyLine(line: Point[], tolerance: number, kept: (p: Point) => boolean = () => false): Point[] {
  if (line.length <= 2 || tolerance <= 0) {
    return line;
  }
  const keep = line.map((p, i) => i === 0 || i === line.length - 1 || kept(p));
  const stack: [number, number][] = [];
  for (let first = 0, i = 1; i < line.length; i++) {
    if (keep[i]) {
      stack.push([first, i]);
      first = i;
    }
  }
  for (let range = stack.pop(); range !== undefined; range = stack.pop()) {
    const [first, last] = range;
    const [a, c] = [itemAt(line, first), itemAt(line, last)];
    let maxDistance = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const p = line[i];
      const distance = p ? distanceToSegment(p, a, c) : 0;
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }
    if (index >= 0 && maxDistance > tolerance) {
      keep[index] = true;
      stack.push([first, index], [index, last]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

export function simplifyRing(ring: Ring, tolerance: number): Ring {
  if (ring.length <= 3) {
    return ring;
  }
  // split at the point farthest from the first one so both halves are open lines
  const start = firstOf(ring);
  let far = 1;
  let farthest = squaredDistance(itemAt(ring, far), start);
  for (const [i, p] of ring.entries()) {
    const distance = squaredDistance(p, start);
    if (distance > farthest) {
      far = i;
      farthest = distance;
    }
  }
  const a = simplifyLine(ring.slice(0, far + 1), tolerance);
  const b = simplifyLine([...ring.slice(far), start], tolerance);
  const result = [...a, ...b.slice(1, -1)];
  return result.length >= 3 ? result : ring;
}

function squaredDistance(a: Point, b: Point): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
}

export function nearestOnSegment(p: Point, a: Point, c: Point): Point {
  const dx = c[0] - a[0];
  const dy = c[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return [a[0] + t * dx, a[1] + t * dy];
}

/** `segment` is the index of the point the segment starts at */
export function nearestOnLine(line: Point[], p: Point): { point: Point; distance: number; segment: number } {
  let a = firstOf(line);
  let best = { point: a, distance: Math.hypot(a[0] - p[0], a[1] - p[1]), segment: 0 };
  for (let i = 1; i < line.length; i++) {
    const c = itemAt(line, i);
    const q = nearestOnSegment(p, a, c);
    const distance = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (distance < best.distance) {
      best = { point: q, distance, segment: i - 1 };
    }
    a = c;
  }
  return best;
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return Math.sqrt(squaredDistance(p, a));
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return Math.sqrt(squaredDistance(p, [a[0] + t * dx, a[1] + t * dy]));
}

/** place(p), else from the nearest ring with a hit: place in its hits' mean direction, or else its first hit */
export function nearestPlace<T>(p: Point, reach: number, step: number, place: (q: Point) => T | undefined): T | undefined {
  const here = place(p);
  if (here !== undefined) {
    return here;
  }
  for (let ring = 1; ring * step <= reach + 1e-9; ring++) {
    const r = ring * step;
    const count = Math.max(16, Math.ceil((2 * Math.PI * r) / step));
    let [sx, sy] = [0, 0];
    let first: T | undefined;
    for (let k = 0; k < count; k++) {
      const a = (2 * Math.PI * k) / count;
      const found = place([p[0] + r * Math.cos(a), p[1] + r * Math.sin(a)]);
      if (found !== undefined) {
        sx += Math.cos(a);
        sy += Math.sin(a);
        first ??= found;
      }
    }
    if (first !== undefined) {
      const length = Math.hypot(sx, sy);
      return (length > 1e-9 ? place([p[0] + (r * sx) / length, p[1] + (r * sy) / length]) : undefined) ?? first;
    }
  }
  return undefined;
}

export class MinHeap<T> {
  readonly #entries: { item: T; value: number }[] = [];

  push(item: T, value: number): void {
    const entries = this.#entries;
    entries.push({ item, value });
    for (let i = entries.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      const above = itemAt(entries, parent);
      const entry = itemAt(entries, i);
      if (above.value <= entry.value) {
        break;
      }
      entries[parent] = entry;
      entries[i] = above;
      i = parent;
    }
  }

  pop(): { item: T; value: number } | undefined {
    const entries = this.#entries;
    const top = entries[0];
    const last = entries.pop();
    if (entries.length > 0 && last) {
      entries[0] = last;
      for (let i = 0; ; ) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
        const [left, right] = [entries[l], entries[r]];
        let smallest = i;
        let least = last;
        if (left && left.value < least.value) {
          smallest = l;
          least = left;
        }
        if (right && right.value < least.value) {
          smallest = r;
          least = right;
        }
        if (smallest === i) {
          break;
        }
        entries[smallest] = last;
        entries[i] = least;
        i = smallest;
      }
    }
    return top;
  }
}

export function lineCrossings(a: Point[], b: Point[]): Point[] {
  const found: Point[] = [];
  const others = pairsOf(b);
  for (const [from, to] of pairsOf(a)) {
    for (const [p, q] of others) {
      const hit = crossing(from, to, p, q, 0);
      if (hit) {
        found.push([from[0] + (to[0] - from[0]) * hit.at, from[1] + (to[1] - from[1]) * hit.at]);
      }
    }
  }
  return found;
}

/** A way crossing a wall at a slant opens it at most this many times as wide as the way */
const MAX_SLANT_WIDENING = 3;

/** Of the way p -> q and the wall a -> c: `at` is 0 .. 1 along the wall, `half` half the stretch of wall it needs */
export function crossing(a: Point, c: Point, p: Point, q: Point, width: number): { at: number; half: number } | undefined {
  const [ux, uy] = [c[0] - a[0], c[1] - a[1]];
  const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
  const cross = ux * dy - uy * dx;
  const wall = Math.hypot(ux, uy);
  const way = Math.hypot(dx, dy);
  if (Math.abs(cross) < 1e-9 * wall * way) {
    return undefined;
  }
  const t = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / cross;
  const s = ((p[0] - a[0]) * uy - (p[1] - a[1]) * ux) / cross;
  if (t < 0 || t > 1 || s < 0 || s > 1) {
    return undefined;
  }
  const sine = Math.abs(cross) / (wall * way);
  return { at: t, half: Math.min(width / 2 / sine, (width / 2) * MAX_SLANT_WIDENING) };
}
