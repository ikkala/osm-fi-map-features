// Apart from openGround.ts, so that a web page can load it without the modules of Node that one needs. The grids are
// size × size cells, row by row, a cell one unit wide.
import { triangulate, type Point, type Polygon } from "./geometry.ts";
import { present } from "./sequences.ts";

function fillTriangle(cells: Uint8Array, size: number, value: number, a: Point, b: Point, c: Point): void {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-12) {
    return;
  }
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const w0 = (b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px);
      const w1 = (c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px);
      const w2 = (a[0] - px) * (b[1] - py) - (a[1] - py) * (b[0] - px);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
        cells[y * size + x] = value;
      }
    }
  }
}

export function fillSegment(cells: Uint8Array, size: number, value: number, a: Point, b: Point, halfWidth: number): void {
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - halfWidth));
  const x1 = Math.min(size - 1, Math.ceil(Math.max(a[0], b[0]) + halfWidth));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - halfWidth));
  const y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1]) + halfWidth));
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const lengthSq = dx * dx + dy * dy;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const t = lengthSq > 0 ? Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / lengthSq)) : 0;
      const [ex, ey] = [a[0] + dx * t - px, a[1] + dy * t - py];
      if (ex * ex + ey * ey <= halfWidth * halfWidth) {
        cells[y * size + x] = value;
      }
    }
  }
}

export function fillPolygon(cells: Uint8Array, size: number, value: number, polygon: Polygon, toCell: (p: Point) => Point): void {
  const points = [polygon.outer, ...polygon.holes].flat().map(toCell);
  const triangles = triangulate(polygon);
  const corner = (i: number) => present(points[present(triangles[i])]);
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    fillTriangle(cells, size, value, corner(i), corner(i + 1), corner(i + 2));
  }
}

/** Tells of the ground outside the tile's areas: what it has inside them and under buildings and ways means nothing */
export interface OpenGround {
  /** Cells along each side of the tile */
  size: number;
  /**
   * size × size cells row by row from the south-west corner, eastward then northward, as the lengths of runs: growing
   * and hard in turn, growing first (0 when the first cell is hard)
   */
  runs: number[];
}

/** 1 for growing, 0 for hard, in the runs' order */
export function growingCells({ size, runs }: OpenGround): Uint8Array {
  const cells = new Uint8Array(size * size);
  let at = 0;
  runs.forEach((length, i) => {
    cells.fill(i % 2 === 0 ? 1 : 0, at, at + length);
    at += length;
  });
  return cells;
}
