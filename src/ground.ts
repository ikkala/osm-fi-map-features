// One model of the ground for the whole build: the elevation model with layers over it, each correcting what the model
// has wrong or adding what the map builds into the ground. A stage lays its layer once and asks for the ground as of
// the layer it needs, so that every stage after it sees the same ground.
import { bounds } from "./osm.ts";
import { distanceToSegment, grownRect, indexBoxes, indexOwnBoxes, RectGrid, simplifyLine, type Point, type Rect } from "./geometry.ts";
import { BUILDING_WALL_REACH_M, type GroundStep } from "./retainingWalls.ts";
import { itemAt, lastOf, pairsOf } from "./sequences.ts";
import { latticeProjection, type Heights, type Tile } from "./tiles.ts";

/** The tiles have the step lines to decimeters */
const ON_LINE_M = 0.1;
const STEP_TOLERANCE_M = 0.05;
const STEP_CELL_M = 8;

export type HeightAt = (e: number, n: number) => number | undefined;

/** In the order they are laid; "bare" is the ground under bridges */
export const GROUND_LAYERS = ["model", "levelled", "bare", "walls", "flights", "underpasses", "portals", "buildings", "water"] as const;
export type GroundLayer = (typeof GROUND_LAYERS)[number];

export class Ground {
  readonly #at: HeightAt[];

  constructor(model: HeightAt) {
    this.#at = [model];
  }

  /** The layers left out between are the ground below them */
  lay(layer: GroundLayer, over: (below: HeightAt) => HeightAt): void {
    const index = GROUND_LAYERS.indexOf(layer);
    if (index < this.#at.length) {
      throw new Error(`the ground's ${layer} layer laid after its ${GROUND_LAYERS[this.#at.length - 1]} layer`);
    }
    const below = this.top;
    while (this.#at.length < index) {
      this.#at.push(below);
    }
    this.#at.push(over(below));
  }

  at(layer: GroundLayer): HeightAt {
    const at = this.#at[GROUND_LAYERS.indexOf(layer)];
    if (!at) {
      throw new Error(`the ground's ${layer} layer is not laid yet`);
    }
    return at;
  }

  get top(): HeightAt {
    return lastOf(this.#at);
  }
}

/** toTm interpolated within each square: squares side by side share their edges' points, so it is continuous across them */
export function latticed(toTm: (e: number, n: number) => [number, number], size: number, spacing: number): (e: number, n: number) => [number, number] {
  const squares = new Map<string, (e: number, n: number) => [number, number]>();
  return (e, n) => {
    const x = Math.floor(e / size);
    const y = Math.floor(n / size);
    const key = `${x},${y}`;
    let at = squares.get(key);
    if (!at) {
      at = latticeProjection({ x, y }, size, spacing, toTm);
      squares.set(key, at);
    }
    return at(e, n);
  };
}

/**
 * The walls' stretches joined into lines, each turned to have on its left the side a point on it takes (tileGroundAt):
 * the high side at a retaining wall, on whose top what is on its line stands, the low side, the outside, at a
 * building's. With `standing`, only the stretches on those lines: a retaining wall's pieces left once it is opened for
 * the ways through it.
 */
export function stepLines(steps: readonly GroundStep[], leftSide: "high" | "low", standing?: readonly Point[][]): Point[][] {
  const pieces = (standing ?? []).flatMap((line) => pairsOf(line).map(([a, b]) => ({ a, b, box: bounds([a, b]) })));
  const near = pieces.length > 0 ? indexBoxes(pieces.map(({ box }) => box), bounds(pieces.flatMap(({ a, b }) => [a, b]))) : () => [];
  const stands = ({ a, b }: GroundStep) => {
    const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const box = { minX: mid[0] - ON_LINE_M, minY: mid[1] - ON_LINE_M, maxX: mid[0] + ON_LINE_M, maxY: mid[1] + ON_LINE_M };
    return near(box).some((i) => {
      const piece = itemAt(pieces, i);
      return distanceToSegment(mid, piece.a, piece.b) <= ON_LINE_M;
    });
  };
  const lines: { line: Point[]; low: number }[] = [];
  let last: GroundStep | undefined;
  for (const step of steps) {
    if (standing && !stands(step)) {
      last = undefined;
      continue;
    }
    const goesOn = last && last.wall === step.wall && last.low === step.low && last.b[0] === step.a[0] && last.b[1] === step.a[1];
    if (goesOn) {
      lastOf(lines).line.push(step.b);
    } else {
      lines.push({ line: [step.a, step.b], low: step.low });
    }
    last = step;
  }
  // low 1 is on a stretch's left; a straight wall becomes one segment, so that no point falls between its stretches
  return lines.map(({ line, low }) => simplifyLine((low === 1) === (leftSide === "high") ? line.reverse() : line, STEP_TOLERANCE_M));
}

/**
 * A tile gets the step lines past its edges too, so that the ground beside them, and under its buildings reaching past
 * them, steps where the neighbours' does
 */
export function cutGroundSteps(tiles: Map<string, Tile>, lines: readonly Point[][], size: number): void {
  const grounds = [...tiles.values()].flatMap((tile) => groundBoxes(tile, size).map((box) => ({ tile, box })));
  const groundsNear = indexOwnBoxes(grounds.map(({ box }) => box));
  for (const line of lines) {
    const pieces = new Map<Tile, Point[][]>();
    for (const [a, b] of pairsOf(line)) {
      const segment = bounds([a, b]);
      const near = groundsNear(segment).map((k) => itemAt(grounds, k)).filter(({ box }) => boxesMeet(box, segment));
      for (const tile of new Set(near.map(({ tile }) => tile))) {
        const own = pieces.get(tile) ?? [];
        const piece = own[own.length - 1];
        if (piece && piece[piece.length - 1] === a) {
          piece.push(b);
        } else {
          own.push([a, b]);
        }
        pieces.set(tile, own);
      }
    }
    for (const [tile, own] of pieces) {
      (tile.groundSteps ??= []).push(...own);
    }
  }
}

function groundBoxes({ x, y, buildings }: Tile, size: number): Rect[] {
  const nearTile = grownRect({ minX: x * size, minY: y * size, maxX: (x + 1) * size, maxY: (y + 1) * size }, BUILDING_WALL_REACH_M);
  const reachingFarther = buildings
    .map(({ polygon }) => bounds(polygon.outer))
    .filter((box) => box.minX < nearTile.minX || box.minY < nearTile.minY || box.maxX > nearTile.maxX || box.maxY > nearTile.maxY);
  return [nearTile, ...reachingFarther.map((box) => grownRect(box, BUILDING_WALL_REACH_M))];
}

function boxesMeet(a: Rect, b: Rect): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

/**
 * A tile's ground in meters, at `e` and `n` meters from the grid's south-west point: the rule for all who read the
 * tiles, so that they agree on it. The grid smooths a step into a slope over the cells its line crosses: there the
 * height is taken from beyond the slope, on the point's side; a point on the line is on its left side.
 */
export function tileGroundAt(heights: Heights & { columns?: number; rows?: number }, steps: readonly Point[][] = []): (e: number, n: number) => number {
  const { step, values } = heights;
  const columns = heights.columns ?? heights.count;
  const rows = heights.rows ?? heights.count;
  const reach = stepReach(step);
  const cells = new RectGrid<{ a: Point; ue: number; un: number; length: number }>(STEP_CELL_M);
  for (const line of steps) {
    for (const [a, b] of pairsOf(line)) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length <= 1e-3) {
        continue;
      }
      const segment = { a, ue: (b[0] - a[0]) / length, un: (b[1] - a[1]) / length, length };
      cells.add(grownRect(bounds([a, b]), reach), segment);
    }
  }
  const cellCrossed = (e: number, n: number, { a, ue, un }: { a: Point; ue: number; un: number }, left: boolean) => {
    const c0 = Math.floor(Math.max(0, Math.min(columns - 2, e / step)));
    const r0 = Math.floor(Math.max(0, Math.min(rows - 2, n / step)));
    return [0, 1].some((dc) =>
      [0, 1].some((dr) => {
        const across = ((r0 + dr) * step - a[1]) * ue - ((c0 + dc) * step - a[0]) * un;
        return Math.abs(across) < ON_LINE_M || across < 0 === left;
      }),
    );
  };
  return (e, n) => {
    let nearest = reach;
    let best: { a: Point; ue: number; un: number; t: number; left: boolean } | undefined;
    for (const { a, ue, un, length } of cells.at([e, n])) {
      const t = (e - a[0]) * ue + (n - a[1]) * un;
      const across = (n - a[1]) * ue - (e - a[0]) * un;
      if (t >= 0 && t <= length && Math.abs(across) < nearest) {
        nearest = Math.abs(across);
        best = { a, ue, un, t, left: across > -ON_LINE_M };
      }
    }
    let [pe, pn] = [e, n];
    if (best && cellCrossed(e, n, best, best.left)) {
      const out = best.left ? reach : -reach;
      [pe, pn] = [best.a[0] + best.ue * best.t - best.un * out, best.a[1] + best.un * best.t + best.ue * out];
    }
    const fc = Math.max(0, Math.min(columns - 1, pe / step));
    const fr = Math.max(0, Math.min(rows - 1, pn / step));
    const c0 = Math.min(Math.floor(fc), columns - 2);
    const r0 = Math.min(Math.floor(fr), rows - 2);
    const [tc, tr] = [fc - c0, fr - r0];
    const i = r0 * columns + c0;
    const southWest = itemAt(values, i);
    const northWest = itemAt(values, i + columns);
    const south = southWest + (itemAt(values, i + 1) - southWest) * tc;
    const north = northWest + (itemAt(values, i + columns + 1) - northWest) * tc;
    return (south + (north - south) * tr) / 10;
  };
}

/** A cell's diagonal: that far from a step line, a cell is all on one side of it */
export function stepReach(step: number): number {
  return step * Math.SQRT2;
}
