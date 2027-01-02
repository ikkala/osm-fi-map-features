import assert from "node:assert/strict";
import { test } from "node:test";
import { clipPolygon, clipPolyline, clipRing, crossing, dedupe, densify, halfwayAlong, indexBoxes, indexOwnBoxes, inRect, lineCrossings, lineStretch, MinHeap, nearestOnLine, nearestOnSegment, nearestPlace, orientedBox, orientRings, pointAt, pointInPolygon, pointInRing, pointsEveryMeter, polygonArea, polygonTest, RectGrid, rectsMeet, ringArea, ringCentroid, simplifyLine, simplifyRing, stitchRings, triangulate, type Point, type Polygon } from "./geometry.ts";
import { itemAt } from "./sequences.ts";
import { defined } from "./testing.ts";

const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

test("clipPolyline cuts a line at the rectangle edges", () => {
  assert.deepEqual(clipPolyline([[-5, 5], [5, 5], [15, 5]], rect), [[[0, 5], [5, 5], [10, 5]]]);
});

test("clipPolyline splits a line that leaves and comes back", () => {
  const line: Point[] = [[2, 2], [2, 20], [8, 20], [8, 2]];
  assert.deepEqual(clipPolyline(line, rect), [
    [[2, 2], [2, 10]],
    [[8, 10], [8, 2]],
  ]);
});

test("clipPolyline drops lines outside and lines that only touch a corner", () => {
  assert.deepEqual(clipPolyline([[20, 20], [30, 30]], rect), []);
  assert.deepEqual(clipPolyline([[-5, 5], [5, 15]], rect), []);
});

test("clipRing clips a polygon to the rectangle", () => {
  const clipped = defined(clipRing([[-5, -5], [5, -5], [5, 5], [-5, 5]], rect));
  assert.equal(ringArea(clipped), 25);
});

test("clipRing returns undefined for a ring outside", () => {
  assert.equal(clipRing([[20, 20], [30, 20], [30, 30]], rect), undefined);
});

test("stitchRings joins ways into closed rings, reversing ways as needed", () => {
  const same = (a: string, b: string) => a === b;
  const { rings, unclosed } = stitchRings([["a", "b"], ["c", "b"], ["c", "d", "a"], ["x", "y"]], same);
  assert.deepEqual(rings, [["c", "d", "a", "b"]]);
  assert.equal(unclosed, 1);
});

test("pointInPolygon honours holes", () => {
  const outer: Point[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const hole: Point[] = [[4, 4], [6, 4], [6, 6], [4, 6]];
  const polygon = { outer, holes: [hole] };
  assert.equal(pointInPolygon([2, 2], polygon), true);
  assert.equal(pointInPolygon([5, 5], polygon), false);
  assert.equal(pointInPolygon([12, 5], polygon), false);
});

test("polygonTest answers as pointInPolygon on a large jagged polygon with a hole", () => {
  // rounded to whole meters for flat runs and points on band edges
  const star = (n: number, r: number, cx: number, cy: number): Point[] =>
    Array.from({ length: n }, (_, k) => {
      const a = (2 * Math.PI * k) / n;
      const rk = k % 7 === 0 ? r : r * (0.6 + 0.4 * Math.abs(Math.sin(k * 1.7)));
      return [cx + Math.round(rk * Math.cos(a)), cy + Math.round(rk * Math.sin(a))];
    });
  const polygon: Polygon = { outer: star(400, 1000, 0, 0), holes: [star(200, 300, 100, -50)] };
  const test = polygonTest(polygon);
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2400 - 1200;
  for (let k = 0; k < 20000; k++) {
    // every fourth point at a vertex's height, where rays meet vertices
    const p: Point = k % 4 === 0 ? [random(), itemAt(polygon.outer, k % 400)[1]] :[random(), random()];
    assert.equal(test(p), pointInPolygon(p, polygon), `at ${p}`);
  }
});

test("RectGrid finds the things whose boxes meet a rectangle", () => {
  const grid = new RectGrid<string>(10, { minX: 0, minY: 0, maxX: 100, maxY: 100 });
  grid.add({ minX: 5, minY: 5, maxX: 25, maxY: 8 }, "long");
  grid.add({ minX: 60, minY: 60, maxX: 61, maxY: 61 }, "far");
  assert.deepEqual(grid.at([22, 6]), ["long"]);
  assert.deepEqual(new Set(grid.within({ minX: 0, minY: 0, maxX: 30, maxY: 30 })), new Set(["long"]));
  assert.deepEqual(new Set(grid.within({ minX: 15, minY: 0, maxX: 65, maxY: 65 })), new Set(["long", "far"]));
});

test("indexBoxes gives the boxes that may meet a rectangle once each, in their order", () => {
  const boxes = [
    { minX: 200, minY: 0, maxX: 210, maxY: 10 },
    { minX: 0, minY: 0, maxX: 300, maxY: 5 },
    { minX: 1000, minY: 1000, maxX: 1010, maxY: 1010 },
    { minX: 205, minY: 2, maxX: 206, maxY: 3 },
  ];
  const near = indexBoxes(boxes, { minX: 0, minY: 0, maxX: 1100, maxY: 1100 });
  assert.deepEqual(near({ minX: 190, minY: 0, maxX: 220, maxY: 20 }), [0, 1, 3]);
  assert.deepEqual(near({ minX: 990, minY: 990, maxX: 1020, maxY: 1020 }), [2]);
  assert.deepEqual(near({ minX: 500, minY: 500, maxX: 510, maxY: 510 }), []);
});

test("simplifyLine drops points closer than the tolerance, but not the ones it is told to keep", () => {
  assert.deepEqual(simplifyLine([[0, 0], [5, 0.1], [10, 0], [10, 10]], 0.5), [[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual(simplifyLine([[0, 0], [5, 0], [10, 0], [20, 0.1], [30, 0]], 0.5, ([e]) => e === 5), [[0, 0], [5, 0], [30, 0]]);
});

test("simplifyRing keeps the shape of a ring", () => {
  const ring: Point[] = [[0, 0], [5, 0.05], [10, 0], [10, 10], [0, 10]];
  assert.deepEqual(simplifyRing(ring, 0.25), [[0, 0], [10, 0], [10, 10], [0, 10]]);
});

test("triangulate covers a polygon with a hole", () => {
  const outer: Point[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const hole: Point[] = [[4, 4], [4, 6], [6, 6], [6, 4]];
  const indices = triangulate({ outer, holes: [hole] });
  const vertices = [...outer, ...hole];
  const corners = indices.map((i) => itemAt(vertices, i));
  let area = 0;
  for (let i = 0; i < corners.length; i += 3) {
    area += Math.abs(ringArea(corners.slice(i, i + 3)));
  }
  assert.equal(indices.length, 8 * 3);
  assert.equal(area, 100 - 4);
});

test("orientedBox finds a turned rectangle's long side", () => {
  const turn30Deg = (x: number, y: number): Point => [x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6), x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6)];
  const box = orientedBox([turn30Deg(0, 0), turn30Deg(8, 0), turn30Deg(8, 2), turn30Deg(0, 2)]);
  assert.deepEqual([((box.angle * 180) / Math.PI).toFixed(1), box.length.toFixed(3), box.width.toFixed(3)], ["30.0", "8.000", "2.000"]);
  assert.equal(((orientedBox([[0, 0], [2, 0], [2, 8], [0, 8]]).angle * 180) / Math.PI).toFixed(1), "90.0");
});

test("densify adds points so none are further apart than the step", () => {
  assert.deepEqual(densify([[0, 0], [25, 0], [30, 0]], 10), [[0, 0], [25 / 3, 0], [50 / 3, 0], [25, 0], [30, 0]]);
});

const rounded = (points: Point[]): Point[] => points.map(([e, n]) => [Number(e.toFixed(6)), Number(n.toFixed(6))]);
const square = (x: number, y: number, side: number): Point[] => [[x, y], [x + side, y], [x + side, y + side], [x, y + side]];

test("pointsEveryMeter walks a slanted line from its start, and gives a point for no length", () => {
  assert.deepEqual(rounded(pointsEveryMeter([10, 20], [13, 24])), [[10, 20], [10.6, 20.8], [11.2, 21.6], [11.8, 22.4], [12.4, 23.2], [13, 24]]);
  assert.deepEqual(pointsEveryMeter([7, 7], [7, 7]), [[7, 7]]);
});

test("pointAt and lineStretch measure along a line, staying at its ends", () => {
  const line: Point[] = [[0, 0], [10, 0], [10, 10]];
  const along = [0, 10, 20];
  assert.deepEqual([-5, 4, 10, 15, 99].map((d) => pointAt(line, along, d)), [[0, 0], [4, 0], [10, 0], [10, 5], [10, 10]]);
  assert.deepEqual(pointAt([[3, 3], [3, 3]], [0, 0], 0), [3, 3]);
  assert.deepEqual(lineStretch(line, along, 4, 15), [[4, 0], [10, 0], [10, 5]]);
  assert.deepEqual(lineStretch(line, along, 10, 20), [[10, 0], [10, 10]]);
  assert.deepEqual(lineStretch(line, along, 2, 8), [[2, 0], [8, 0]]);
});

test("halfwayAlong is half the length from the start, over segments of no length", () => {
  assert.deepEqual(halfwayAlong([[1, 1], [4, 5], [4, 20]]), [4, 10]);
  assert.deepEqual(halfwayAlong([[0, 0], [6, 8], [6, 8], [12, 16]]), [6, 8]);
  assert.deepEqual(halfwayAlong([[2, 2], [2, 2]]), [2, 2]);
});

test("inRect and rectsMeet take in the edges, and nothing past any side", () => {
  assert.deepEqual(([[0, 0], [10, 10], [-1, 5], [11, 5], [5, -1], [5, 11]] as Point[]).map((p) => inRect(p, rect)), [true, true, false, false, false, false]);
  const at = (x: number, y: number) => ({ minX: x, minY: y, maxX: x + 2, maxY: y + 2 });
  for (const [x, y] of [[-2, 4], [10, 4], [4, -2], [4, 10]] as Point[]) {
    assert.ok(rectsMeet(rect, at(x, y)), `touching at ${x},${y}`);
  }
  for (const [x, y] of [[-3, 4], [11, 4], [4, -3], [4, 11]] as Point[]) {
    assert.ok(!rectsMeet(rect, at(x, y)), `apart at ${x},${y}`);
    assert.ok(rectsMeet(rect, at(x, y), 1), `within the margin at ${x},${y}`);
  }
});

test("clipping cuts a slanted edge where it crosses each side", () => {
  const diamond: Point[] = [[5, -3], [13, 5], [5, 13], [-3, 5]];
  assert.deepEqual(defined(clipRing(diamond, rect)), [[0, 2], [2, 0], [8, 0], [10, 2], [10, 8], [8, 10], [2, 10], [0, 8]]);
  assert.deepEqual(clipPolyline([[-2, 2], [6, 10], [10, 14]], rect), [[[0, 4], [6, 10]]]);
  assert.deepEqual(clipPolyline([[4, -2], [8, 6]], rect), [[[5, 0], [8, 6]]]);
  assert.deepEqual(clipPolyline([[0, 0], [10, 0]], rect), [[[0, 0], [10, 0]]]);
});

test("a polygon loses the holes outside the rectangle, and is none when only its edge is in it", () => {
  const polygon = { outer: square(-5, -5, 30), holes: [square(2, 2, 2), square(15, 15, 2)] };
  const clipped = defined(clipPolygon(polygon, rect));
  assert.deepEqual([polygonArea(clipped), clipped.holes.length], [96, 1]);
  assert.equal(clipPolygon({ outer: square(20, 0, 5), holes: [] }, rect), undefined);
  assert.equal(clipRing(square(10, 2, 5), rect), undefined);
  assert.deepEqual(clipRing([[0, 0], [10, 0], [0, 10]], rect), [[0, 0], [10, 0], [0, 10]]);
});

test("dedupe drops repeats and closing points, orientRings turns outers left and holes right", () => {
  assert.deepEqual(dedupe([[0, 0], [0, 0], [1, 0], [1, 1], [1, 1], [0, 0], [0, 0]]), [[0, 0], [1, 0], [1, 1]]);
  assert.deepEqual(dedupe([[4, 4], [4, 4]]), [[4, 4]]);
  const left = square(0, 0, 10);
  const right = [...square(2, 2, 2)].reverse();
  const turned = orientRings({ outer: [...left].reverse(), holes: [[...right].reverse(), right] });
  assert.deepEqual([ringArea(turned.outer), ...turned.holes.map(ringArea)], [100, -4, -4]);
  assert.equal(polygonArea(turned), 92);
});

test("rings of no area or no points have a centroid and hold nothing", () => {
  assert.deepEqual(ringCentroid([[3, 4], [5, 6], [7, 8]]), [3, 4]);
  assert.deepEqual(ringCentroid(square(2, 6, 4)), [4, 8]);
  assert.equal(pointInRing([0, 0], []), false);
});

test("polygonTest answers as pointInPolygon on the lowest and highest edges of a large ring", () => {
  const comb: Point[] = [...Array.from({ length: 41 }, (_, i): Point => [i, 0]), ...Array.from({ length: 41 }, (_, i): Point => [40 - i, 8])];
  const polygon = { outer: comb, holes: [] };
  const inBanded = polygonTest(polygon);
  for (const y of [-1, 0, 4, 8, 9]) {
    assert.equal(inBanded([20.5, y]), pointInPolygon([20.5, y], polygon), `at height ${y}`);
  }
});

test("indexOwnBoxes covers whatever the boxes span", () => {
  assert.deepEqual(indexOwnBoxes([])(rect), []);
  const near = indexOwnBoxes([{ minX: -500, minY: -500, maxX: -490, maxY: -490 }, { minX: 700, minY: 900, maxX: 710, maxY: 910 }]);
  assert.deepEqual(near({ minX: -495, minY: -495, maxX: -494, maxY: -494 }), [0]);
  assert.deepEqual(near({ minX: 705, minY: 905, maxX: 706, maxY: 906 }), [1]);
});

test("stitchRings takes a triangle, not a way out and back", () => {
  const same = (a: string, b: string) => a === b;
  assert.deepEqual(stitchRings([["a", "b", "c", "a"]], same), { rings: [["a", "b", "c"]], unclosed: 0 });
  assert.deepEqual(stitchRings([["a", "b", "a"], ["z"]], same), { rings: [], unclosed: 1 });
});

test("triangulate takes each hole from where its points start", () => {
  const outer = square(0, 0, 20);
  const holes = [[...square(2, 2, 4)].reverse(), [...square(10, 10, 4)].reverse()];
  const vertices = [outer, ...holes].flat();
  const corners = triangulate({ outer, holes }).map((i) => itemAt(vertices, i));
  let area = 0;
  for (let i = 0; i < corners.length; i += 3) {
    area += Math.abs(ringArea(corners.slice(i, i + 3)));
  }
  assert.equal(area, 400 - 2 * 16);
});

test("simplifying leaves what has nothing to lose", () => {
  const line: Point[] = [[0, 0], [1, 0], [2, 0]];
  assert.equal(simplifyLine(line, 0), line);
  assert.deepEqual(simplifyLine([[0, 0], [1, 1], [2, 0]], 1), [[0, 0], [2, 0]]);
  const triangle: Point[] = [[0, 0], [1, 0], [0, 1]];
  assert.equal(simplifyRing(triangle, 5), triangle);
  const sliver: Point[] = [[0, 0], [5, 0.1], [10, 0], [5, -0.1]];
  assert.equal(simplifyRing(sliver, 1), sliver);
  assert.deepEqual(simplifyRing([[0, 0], [10, 0], [20, 10], [10, 10.01], [0, 10]], 0.5), [[0, 0], [10, 0], [20, 10], [0, 10]]);
});

test("the nearest point of a line is on its segment, the first one of equals", () => {
  assert.deepEqual(nearestOnSegment([5, 5], [1, 1], [1, 1]), [1, 1]);
  assert.deepEqual(nearestOnLine([[10, 10], [20, 10], [20, 30]], [23, 25]), { point: [20, 25], distance: 3, segment: 1 });
  assert.deepEqual(nearestOnLine([[10, 10], [20, 10]], [7, 6]), { point: [10, 10], distance: 5, segment: 0 });
  assert.deepEqual(nearestOnLine([[0, 0], [10, 0], [10, 10], [0, 10]], [5, 5]), { point: [5, 0], distance: 5, segment: 0 });
});

test("nearestPlace takes the point itself, else the middle of the nearest hits, within its reach", () => {
  const p: Point = [100, 100];
  const where = (holds: (e: number, n: number) => boolean) => (q: Point) => (holds(q[0] - p[0], q[1] - p[1]) ? q : undefined);
  assert.deepEqual(nearestPlace(p, 10, 1, where(() => true)), p);
  for (const [east, north] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Point[]) {
    const [e, n] = defined(nearestPlace(p, 10, 1, where((x, y) => x * east + y * north >= 2.5)));
    const [outward, aside] = [(e - p[0]) * east + (n - p[1]) * north, (e - p[0]) * north - (n - p[1]) * east];
    assert.ok(Math.abs(outward - 3) < 0.05 && Math.abs(aside) < 0.4, `towards ${east},${north}: ${outward}, ${aside}`);
  }
  assert.ok(nearestPlace(p, 3, 1, where((x) => x >= 3)));
  assert.equal(nearestPlace(p, 2.9, 1, where((x) => x >= 3)), undefined);
  const either = defined(nearestPlace(p, 10, 1, where((x) => Math.abs(x) >= 2)));
  assert.equal(Math.abs(either[0] - p[0]), 2);
});

test("MinHeap gives the items in the order of their values", () => {
  const heap = new MinHeap<number>();
  assert.equal(heap.pop(), undefined);
  const values = Array.from({ length: 200 }, (_, i) => (i * 73) % 101);
  values.forEach((value) => heap.push(value, value));
  const popped = values.map(() => defined(heap.pop()).item);
  assert.deepEqual(popped, [...values].sort((a, b) => a - b));
  assert.equal(heap.pop(), undefined);
});

test("lines cross where they meet, and a wall opens as wide as the slant needs, up to a limit", () => {
  assert.deepEqual(lineCrossings([[0, 0], [10, 10]], [[0, 8], [8, 0], [9, 20]]).map(([e]) => Number(e.toFixed(2))), [4, 8.42]);
  const through = (p: Point, q: Point) => crossing([0, 0], [10, 0], p, q, 2);
  assert.deepEqual(through([3, -5], [3, 5]), { at: 0.3, half: 1 });
  assert.equal(defined(through([0, -4], [8, 4])).half.toFixed(3), Math.SQRT2.toFixed(3));
  assert.equal(defined(through([0, -0.1], [9, 0.1])).half, 3);
  assert.deepEqual(through([10, -5], [10, 5]), { at: 1, half: 1 });
  assert.equal(through([0, 1], [10, 1]), undefined);
  assert.equal(through([2, 0], [8, 0]), undefined);
  for (const [p, q] of [[[-1, -5], [-1, 5]], [[11, -5], [11, 5]], [[5, 1], [5, 5]], [[5, -5], [5, -1]]] as [Point, Point][]) {
    assert.equal(through(p, q), undefined, `${p} to ${q}`);
  }
});

test("clipping works on a rectangle away from the origin", () => {
  const tile = { minX: 100, minY: 200, maxX: 110, maxY: 210 };
  assert.deepEqual(clipPolyline([[104, 190], [104, 220]], tile), [[[104, 200], [104, 210]]]);
  assert.deepEqual(clipPolyline([[90, 203], [120, 203]], tile), [[[100, 203], [110, 203]]]);
  assert.equal(polygonArea(defined(clipPolygon({ outer: square(95, 195, 30), holes: [] }, tile))), 100);
});

test("orientedBox takes the edge that gives the smallest box, whichever it is", () => {
  const leaning: Point[] = [[0, 0], [10, 0], [12, 3], [2, 3]];
  const box = orientedBox([...leaning, [1, 1.5]]);
  assert.deepEqual([box.angle, box.length, Number(box.width.toFixed(6))], [0, 12, 3]);
});
