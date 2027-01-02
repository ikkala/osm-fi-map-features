import assert from "node:assert/strict";
import { test } from "node:test";
import { fillPolygon, fillSegment, growingCells } from "./cells.ts";
import { distanceToSegment, pointInPolygon, type Point, type Polygon } from "./geometry.ts";

const SIZE = 12;

function picture(cells: Uint8Array): string[] {
  return Array.from({ length: SIZE }, (_, y) => cells.slice(y * SIZE, (y + 1) * SIZE).join(""));
}

function wanted(value: number, holds: (centre: Point) => boolean): string[] {
  return picture(Uint8Array.from({ length: SIZE * SIZE }, (_, i) => (holds([(i % SIZE) + 0.5, Math.floor(i / SIZE) + 0.5]) ? value : 0)));
}

test("fillSegment fills the cells with their centres within half the width, and none over the grid's edges", () => {
  const segments: [Point, Point, number][] = [
    [[1.2, 2.1], [9.7, 7.8], 1.3],
    [[9.7, 7.8], [1.2, 2.1], 1.3],
    [[3.1, 10.2], [8.9, 1.4], 0.8],
    [[-4, 5.2], [4, 6.1], 2.2],
    [[8, 3.2], [16, 2.9], 2.2],
    [[5.3, -4], [6.1, 3], 1.7],
    [[6.2, 9], [5.4, 17], 1.7],
    [[4.2, 4.4], [4.2, 4.4], 2.1],
    [[20, 5], [30, 5], 2],
    [[-20, 5], [-9, 5], 2],
  ];
  for (const [a, b, half] of segments) {
    const cells = new Uint8Array(SIZE * SIZE);
    fillSegment(cells, SIZE, 3, a, b, half);
    assert.deepEqual(picture(cells), wanted(3, (p) => distanceToSegment(p, a, b) <= half), `${a} to ${b}`);
  }
});

test("fillSegment takes in a centre just at half the width", () => {
  const cells = new Uint8Array(SIZE * SIZE);
  fillSegment(cells, SIZE, 1, [2.5, 4.5], [6.5, 4.5], 1);
  assert.deepEqual(picture(cells).slice(2, 7), ["000000000000", "001111100000", "011111110000", "001111100000", "000000000000"]);
});

test("fillPolygon fills the cells with their centres in the polygon, not in its holes nor over the grid's edges", () => {
  const polygons: Polygon[] = [
    { outer: [[1.2, 1.1], [10.8, 2.3], [6.1, 10.7]], holes: [] },
    { outer: [[1.2, 1.1], [6.1, 10.7], [10.8, 2.3]], holes: [] },
    { outer: [[0.8, 0.7], [11.3, 0.9], [11.1, 11.2], [0.9, 10.9]], holes: [[[3.2, 3.1], [8.3, 3.4], [7.9, 8.2], [3.4, 7.8]]] },
    { outer: [[-5.3, -4.1], [7.2, -3.3], [6.4, 6.2], [-4.1, 7.3]], holes: [] },
    { outer: [[5.2, 6.1], [19, 5.3], [18.2, 17.4], [6.3, 18.9]], holes: [] },
    { outer: [[15, 1], [19, 1], [19, 9]], holes: [] },
  ];
  const toCell = ([e, n]: Point): Point => [e, n];
  for (const polygon of polygons) {
    const cells = new Uint8Array(SIZE * SIZE);
    fillPolygon(cells, SIZE, 2, polygon, toCell);
    assert.deepEqual(picture(cells), wanted(2, (p) => pointInPolygon(p, polygon)), `${polygon.outer}`);
  }
});

test("fillPolygon puts the polygon where toCell says", () => {
  const cells = new Uint8Array(SIZE * SIZE);
  fillPolygon(cells, SIZE, 1, { outer: [[100, 200], [108, 200], [108, 204], [100, 204]], holes: [] }, ([e, n]) => [(e - 100) / 2 + 1, (n - 200) / 2 + 3]);
  assert.deepEqual(picture(cells), wanted(1, ([x, y]) => x > 1 && x < 5 && y > 3 && y < 5));
});

test("growingCells reads the runs in turn, growing first", () => {
  assert.deepEqual([...growingCells({ size: 3, runs: [2, 3, 4] })], [1, 1, 0, 0, 0, 1, 1, 1, 1]);
  assert.deepEqual([...growingCells({ size: 2, runs: [0, 3, 1] })], [0, 0, 0, 1]);
});
