// A plant's place comes from its grid cell alone, and what it is from the cell and the area's leaf type, so that every
// run plants the same.
import { bounds, type Area, type MapFeatures, type Rail, type Road, type Tree } from "./osm.ts";
import { distanceToRing, distanceToSegment, grownRect, pointInPolygon, polygonTest, pushTo, RectGrid, segmentGrid, type Point, type Rect } from "./geometry.ts";
import { inTunnel, outOfTunnelsAndSpans } from "./profile.ts";
import { RAIL_WIDTH_M } from "./ways.ts";

const SAME_TREE_M = 4;

interface Plant {
  kind: Tree["kind"];
  genus?: string;
  minHeight: number;
  maxHeight: number;
}

type Mix = (Plant & { cumulativeShare: number })[];

interface Planting {
  cellM: number;
  /** For glades and a less even look */
  emptyShare: number;
  mix: Mix;
}

const SPRUCE: Plant = { kind: "conifer", genus: "picea", minHeight: 12, maxHeight: 24 };
const PINE: Plant = { kind: "conifer", genus: "pinus", minHeight: 14, maxHeight: 26 };
const BIRCH: Plant = { kind: "broadleaved", genus: "betula", minHeight: 10, maxHeight: 20 };

const PLANTINGS: Record<NonNullable<Area["cover"]>, Planting> = {
  trees: {
    cellM: 9,
    emptyShare: 0.15,
    mix: [
      { cumulativeShare: 0.35, ...SPRUCE },
      { cumulativeShare: 0.7, ...PINE },
      { cumulativeShare: 1, ...BIRCH },
    ],
  },
  shrubs: {
    cellM: 5,
    emptyShare: 0.3,
    mix: [
      { cumulativeShare: 0.8, kind: "shrub", minHeight: 1, maxHeight: 3 },
      { cumulativeShare: 1, kind: "broadleaved", genus: "betula", minHeight: 3, maxHeight: 8 },
    ],
  },
};

const WOODS_MIXES: Record<NonNullable<Area["leafType"]>, Mix> = {
  needleleaved: [
    { cumulativeShare: 0.5, ...SPRUCE },
    { cumulativeShare: 1, ...PINE },
  ],
  // the rest aspen, alder, rowan and the like
  broadleaved: [
    { cumulativeShare: 0.75, ...BIRCH },
    { cumulativeShare: 1, kind: "broadleaved", minHeight: 8, maxHeight: 18 },
  ],
};

const PLANT_GAP_M = 2.5;
const ROAD_CLEARANCE_M = 1.5;
const BUILDING_CLEARANCE_M = 2;
const BARE_AREAS = new Set<Area["kind"]>(["water", "paved", "pitch"]);

class PointGrid {
  readonly #cell: number;
  readonly #cells = new Map<string, Point[]>();

  constructor(cell: number) {
    this.#cell = cell;
  }

  add(point: Point): void {
    const key = `${Math.floor(point[0] / this.#cell)},${Math.floor(point[1] / this.#cell)}`;
    pushTo(this.#cells, key, point);
  }

  near(point: Point, distance: number): boolean {
    return this.nearest(point, distance) !== undefined;
  }

  nearest(point: Point, distance: number): Point | undefined {
    const [x, y] = point;
    let best: Point | undefined;
    let bestDistance = distance;
    for (let i = Math.floor((x - distance) / this.#cell); i <= Math.floor((x + distance) / this.#cell); i++) {
      for (let j = Math.floor((y - distance) / this.#cell); j <= Math.floor((y + distance) / this.#cell); j++) {
        for (const p of this.#cells.get(`${i},${j}`) ?? []) {
          const d = Math.hypot(p[0] - x, p[1] - y);
          if (d < bestDistance) {
            best = p;
            bestDistance = d;
          }
        }
      }
    }
    return best;
  }
}

export function mergeTrees(register: Tree[], osm: Tree[]): Tree[] {
  const grid = new PointGrid(SAME_TREE_M);
  const byPoint = new Map<Point, Tree>();
  for (const tree of register) {
    grid.add(tree.point);
    byPoint.set(tree.point, tree);
  }
  return [
    ...register,
    ...osm.filter((tree) => {
      const at = grid.nearest(tree.point, SAME_TREE_M);
      const same = at && byPoint.get(at);
      if (same && tree.denotation && !same.denotation) {
        same.denotation = tree.denotation;
      }
      return !at;
    }),
  ];
}

const OFF_WAY_M = 0.5;
const TRUNK_RADIUS_M = 0.3;

/**
 * OSM draws a path as a line, which may pass a tree that the path really goes round. A tree at a bridge or over a
 * tunnel does not stand on that way.
 */
export function moveTreesOffWays(trees: Tree[], roads: Road[], rails: Rail[]): Tree[] {
  const lines = [
    ...roads.filter(outOfTunnelsAndSpans).map((r) => ({ line: r.line, half: r.width / 2 })),
    ...rails.filter(outOfTunnelsAndSpans).map((r) => ({ line: r.line, half: RAIL_WIDTH_M / 2 })),
  ];
  if (trees.length === 0 || lines.length === 0) {
    return trees;
  }
  const over = bounds(trees.map((t) => t.point));
  const reach = 20;
  const grid = segmentGrid(lines, 25, grownRect(over, reach), TRUNK_RADIUS_M);
  const segmentUnder = (p: Point) => {
    let best: { a: Point; b: Point; half: number; d: number } | undefined;
    for (const s of grid.at(p)) {
      const d = distanceToSegment(p, s.a, s.b);
      if (d < s.half + TRUNK_RADIUS_M && (!best || d - s.half < best.d - best.half)) {
        best = { ...s, d };
      }
    }
    return best;
  };
  const kept: Tree[] = [];
  for (const tree of trees) {
    const s = tree.base === undefined ? segmentUnder(tree.point) : undefined;
    if (!s) {
      kept.push(tree);
      continue;
    }
    const [dx, dy] = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
    const length = Math.hypot(dx, dy) || 1;
    const t = Math.min(Math.max(((tree.point[0] - s.a[0]) * dx + (tree.point[1] - s.a[1]) * dy) / (length * length), 0), 1);
    const foot: Point = [s.a[0] + dx * t, s.a[1] + dy * t];
    let [nx, ny] = [tree.point[0] - foot[0], tree.point[1] - foot[1]];
    const off = Math.hypot(nx, ny);
    [nx, ny] = off > 1e-6 ? [nx / off, ny / off] : [-dy / length, dx / length];
    const moved: Point = [foot[0] + nx * (s.half + OFF_WAY_M), foot[1] + ny * (s.half + OFF_WAY_M)];
    if (!segmentUnder(moved)) {
      kept.push({ ...tree, point: moved });
    }
  }
  return kept;
}

/** 0 .. 1, the same on every run */
export function cellRandom(i: number, j: number, salt: number): number {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(salt, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

export function plantForests(features: MapFeatures, within: Rect): number {
  const plants = new PointGrid(10);
  for (const tree of features.trees) {
    plants.add(tree.point);
  }
  // a plant lands anywhere in its cell, so up to a cell outside `within`
  const widestCell = Math.max(...Object.values(PLANTINGS).map((planting) => planting.cellM));
  const blockers = new RectGrid<(p: Point) => boolean>(25, {
    minX: within.minX - widestCell,
    minY: within.minY - widestCell,
    maxX: within.maxX + widestCell,
    maxY: within.maxY + widestCell,
  });
  for (const building of features.buildings) {
    const { outer } = building.polygon;
    blockers.add(grownRect(bounds(outer), BUILDING_CLEARANCE_M), (p) => pointInPolygon(p, building.polygon) || distanceToRing(p, outer) < BUILDING_CLEARANCE_M);
  }
  for (const area of features.areas) {
    if (BARE_AREAS.has(area.kind)) {
      blockers.add(bounds(area.polygon.outer), polygonTest(area.polygon));
    }
  }
  const lines = [
    ...features.roads.filter((road) => !inTunnel(road)).map((road) => ({ line: road.line, clearance: road.width / 2 + ROAD_CLEARANCE_M })),
    ...features.rails.filter((rail) => !inTunnel(rail)).map((rail) => ({ line: rail.line, clearance: RAIL_WIDTH_M / 2 + ROAD_CLEARANCE_M })),
  ];
  for (const { line, clearance } of lines) {
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k];
      const b = line[k + 1];
      blockers.add(grownRect(bounds([a, b]), clearance), (p) => distanceToSegment(p, a, b) < clearance);
    }
  }

  let planted = 0;
  // woods first, so scrub inside woods does not crowd out the trees
  const covered = features.areas.filter((area) => area.cover !== undefined);
  covered.sort((a, b) => (a.cover === b.cover ? 0 : a.cover === "trees" ? -1 : 1));
  for (const area of covered) {
    const planting = PLANTINGS[area.cover ?? "trees"];
    const { cellM } = planting;
    const mix = area.leafType ? WOODS_MIXES[area.leafType] : planting.mix;
    const inArea = polygonTest(area.polygon);
    // woods reach far outside the map
    const box = bounds(area.polygon.outer);
    const minX = Math.max(box.minX, within.minX);
    const minY = Math.max(box.minY, within.minY);
    const maxX = Math.min(box.maxX, within.maxX);
    const maxY = Math.min(box.maxY, within.maxY);
    for (let i = Math.floor(minX / cellM); i <= Math.floor(maxX / cellM); i++) {
      for (let j = Math.floor(minY / cellM); j <= Math.floor(maxY / cellM); j++) {
        if (cellRandom(i, j, 1) < planting.emptyShare) {
          continue;
        }
        // off the cell's edges, not too close to the neighbouring cells' plants
        const point: Point = [(i + 0.15 + 0.7 * cellRandom(i, j, 2)) * cellM, (j + 0.15 + 0.7 * cellRandom(i, j, 3)) * cellM];
        if (
          !inArea(point) ||
          plants.near(point, PLANT_GAP_M) ||
          blockers.at(point).some((blocks) => blocks(point))
        ) {
          continue;
        }
        const r = cellRandom(i, j, 4);
        const plant = mix.find((m) => r < m.cumulativeShare) ?? mix[mix.length - 1];
        const height = plant.minHeight + (plant.maxHeight - plant.minHeight) * cellRandom(i, j, 5);
        features.trees.push({ point, kind: plant.kind, height, ...(plant.genus && { genus: plant.genus }) });
        plants.add(point);
        planted++;
      }
    }
  }
  return planted;
}
