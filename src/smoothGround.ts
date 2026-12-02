// The ground smoothed over the paved areas (the ground's smoothed layer): a square, a car park or a street drawn as an
// area is laid even, where the elevation model has its small bumps and dips. Over each paved area the ground is the
// mean of the ground below within SMOOTH_RADIUS_M, so that what is left is its shape, a slope or a gentle curve;
// towards the area's edge it eases back to the ground below over EDGE_M, so that it meets the ground around it, and
// near a retaining wall or a flight of steps (KEEP_M) it is the ground below, which the layers over it step there. A
// paved area a tunnel or a bridge runs through or by (byTunnelsOrBridges) is left as it is: the layers over it shape
// its ground, an underpass's cut, a bridge's end.
import { bounds, type Area, type Barrier, type Rail, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { distanceToRing, distanceToSegment, grownRect, indexBoxes, pointInPolygon, type Point, type Rect } from "./geometry.ts";
import type { HeightAt } from "./ground.ts";

/** Meters around a point whose ground is its mean */
export const SMOOTH_RADIUS_M = 10;
/** Meters in from a paved area's edge over which the smoothed ground eases back to the ground below */
const EDGE_M = 4;
/** Meters from a retaining wall or a flight of steps within which the ground stays as it is below, and from a tunnel or a
 * bridge within which a paved area is left as it is */
const KEEP_M = 6;
/** Meters between the points the ground is smoothed on */
const SPACING_M = 2;

/** The ground smoothed over the paved areas, as a layer over `below` */
export function smoothPaved(areas: readonly Area[], barriers: readonly Barrier[], ways: readonly (Road | Rail)[], below: HeightAt): HeightAt {
  const left = byTunnelsOrBridges(areas, ways);
  const paved = areas.filter((a) => a.kind === "paved" && a.polygon.outer.length >= 3 && !left.has(a));
  if (paved.length === 0) {
    return below;
  }
  const boxes = paved.map((a) => bounds(a.polygon.outer));
  const near = indexBoxes(boxes, mergeRects(boxes));
  const keep = [...barriers.filter((b) => b.kind === "retaining_wall").map((b) => b.line), ...ways.filter((w) => w.kind === "steps").map((w) => w.line)]
    .flatMap((line) => line.slice(1).map((b, i): [Point, Point] => [line[i], b]));
  const keepBoxes = keep.map(([a, b]) => grownRect(bounds([a, b]), KEEP_M));
  const nearKeep = keep.length > 0 ? indexBoxes(keepBoxes, mergeRects(keepBoxes)) : () => [];
  const grids = new Map<number, Smoothed>();
  return (e, n) => {
    const height = below(e, n);
    if (height === undefined) {
      return height;
    }
    const p: Point = [e, n];
    const i = near({ minX: e, minY: n, maxX: e, maxY: n }).find((k) => pointInPolygon(p, paved[k].polygon));
    if (i === undefined) {
      return height;
    }
    const kept = nearKeep({ minX: e, minY: n, maxX: e, maxY: n }).reduce((d, k) => Math.min(d, distanceToSegment(p, keep[k][0], keep[k][1])), Infinity);
    const area = paved[i];
    const edge = Math.min(distanceToRing(p, area.polygon.outer), ...area.polygon.holes.map((hole) => distanceToRing(p, hole)));
    const weight = Math.min(1, edge / EDGE_M, Math.max(0, (kept - KEEP_M / 2) / (KEEP_M / 2)));
    if (weight <= 0) {
      return height;
    }
    let grid = grids.get(i);
    if (!grid) {
      grid = smoothed(boxes[i], below);
      grids.set(i, grid);
    }
    const smooth = grid.at(e, n);
    return smooth === undefined ? height : height + (smooth - height) * weight;
  };
}

/** The paved areas a tunnel or a bridge runs through or by, within KEEP_M of them */
export function byTunnelsOrBridges(areas: readonly Area[], ways: readonly (Road | Rail)[]): Set<Area> {
  const segments = ways
    .filter((w) => inTunnel(w) || isBridge(w))
    .flatMap((w) => w.line.slice(1).map((b, i): [Point, Point] => [w.line[i], b]));
  const left = new Set<Area>();
  if (segments.length === 0) {
    return left;
  }
  const boxes = segments.map(([a, b]) => grownRect(bounds([a, b]), KEEP_M));
  const near = indexBoxes(boxes, mergeRects(boxes));
  for (const area of areas) {
    if (area.kind !== "paved") {
      continue;
    }
    const rings = [area.polygon.outer, ...area.polygon.holes];
    const by = near(bounds(area.polygon.outer)).some((k) => {
      const [a, b] = segments[k];
      return pointInPolygon(a, area.polygon) || pointInPolygon(b, area.polygon) || rings.some((ring) => ring.some((p, j) => segmentsWithin(a, b, p, ring[(j + 1) % ring.length], KEEP_M)));
    });
    if (by) {
      left.add(area);
    }
  }
  return left;
}

/** Whether two segments come within `reach` of each other */
function segmentsWithin(a: Point, b: Point, c: Point, d: Point, reach: number): boolean {
  const side = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const crossing = side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  return crossing || Math.min(distanceToSegment(a, c, d), distanceToSegment(b, c, d), distanceToSegment(c, a, b), distanceToSegment(d, a, b)) <= reach;
}

interface Smoothed {
  at(e: number, n: number): number | undefined;
}

/** The ground below over a box, each point the mean within SMOOTH_RADIUS_M of it, on a lattice SPACING_M apart */
function smoothed(box: Rect, below: HeightAt): Smoothed {
  const over = grownRect(box, SMOOTH_RADIUS_M);
  const cols = Math.ceil((over.maxX - over.minX) / SPACING_M) + 1;
  const rows = Math.ceil((over.maxY - over.minY) / SPACING_M) + 1;
  const sums = new Float64Array(cols * rows);
  const counts = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const h = below(over.minX + c * SPACING_M, over.minY + r * SPACING_M);
      if (h !== undefined) {
        sums[r * cols + c] = h;
        counts[r * cols + c] = 1;
      }
    }
  }
  // a box's mean along the rows, then along the columns: near enough a disc's for ground this even
  const reach = Math.round(SMOOTH_RADIUS_M / SPACING_M);
  const along = (values: Float64Array, step: number, length: number, lines: number, next: number) => {
    const out = new Float64Array(values.length);
    for (let line = 0; line < lines; line++) {
      for (let k = 0; k < length; k++) {
        let sum = 0;
        for (let j = Math.max(0, k - reach); j <= Math.min(length - 1, k + reach); j++) {
          sum += values[line * next + j * step];
        }
        out[line * next + k * step] = sum;
      }
    }
    return out;
  };
  const rowSums = along(sums, 1, cols, rows, cols);
  const rowCounts = along(counts, 1, cols, rows, cols);
  const totals = along(rowSums, cols, rows, cols, 1);
  const weights = along(rowCounts, cols, rows, cols, 1);
  const mean = (c: number, r: number) => (weights[r * cols + c] > 0 ? totals[r * cols + c] / weights[r * cols + c] : undefined);
  return {
    at(e, n) {
      const x = Math.min(cols - 1.000001, Math.max(0, (e - over.minX) / SPACING_M));
      const y = Math.min(rows - 1.000001, Math.max(0, (n - over.minY) / SPACING_M));
      const c = Math.floor(x);
      const r = Math.floor(y);
      const corners = [mean(c, r), mean(c + 1, r), mean(c, r + 1), mean(c + 1, r + 1)];
      if (corners.some((v) => v === undefined)) {
        return corners.find((v) => v !== undefined);
      }
      const [a, b, d, f] = corners.map((v) => v ?? 0);
      const [tx, ty] = [x - c, y - r];
      return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + f * tx) * ty;
    },
  };
}

function mergeRects(rects: readonly Rect[]): Rect {
  return rects.reduce((m, r) => ({ minX: Math.min(m.minX, r.minX), minY: Math.min(m.minY, r.minY), maxX: Math.max(m.maxX, r.maxX), maxY: Math.max(m.maxY, r.maxY) }), {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  });
}
