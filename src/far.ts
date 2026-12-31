import { fillPolygon, fillSegment, growingCells } from "./cells.ts";
import { boxCentre, orientedBox, type Point, type Ring } from "./geometry.ts";
import type { AreaKind, Building } from "./osm.ts";
import { tileRect, type Heights, type Tile } from "./tiles.ts";
import { inTunnel } from "./profile.ts";
import { RAIL_WIDTH_M } from "./ways.ts";

/**
 * What a cell of FarTile.cover shows, by its index: new classes go at the end, so the indices stay.
 * Outside every area it is "growing" or "hard" where the tile tells (openGround), else "ground".
 */
export const FAR_CLASSES = ["ground", "grass", "forest", "sand", "rock", "pitch", "paved", "water", "road", "path", "rail", "field", "growing", "hard"] as const;
export type FarClass = (typeof FAR_CLASSES)[number];

/** A building as the box around its outline, a side along one of its edges */
export interface FarBox {
  /** Meters east and north of the map origin */
  center: Point;
  /** The direction of its long side, radians counter-clockwise from east (0 ... pi); a vessel's toward its bow (0 ... 2 pi) */
  angle: number;
  /** Meters along and across that direction */
  length: number;
  width: number;
  /** Meters above sea level it stands at (unset without an elevation model) */
  base?: number;
  /** Meters above base to its bottom and its top */
  minHeight: number;
  height: number;
  colour?: string;
  roofColour?: string;
  roofColourFromPhoto?: boolean;
  vessel?: true;
}

export interface FarTile {
  /** size × size cells from the north-west corner, row by row, each a base-36 index into FAR_CLASSES */
  cover: { size: number; cells: string };
  heights?: Heights;
  boxes: FarBox[];
}

export interface FarOptions {
  /** Cells along each side of the cover */
  coverSize?: number;
  /** Grid points along each side of the heights, edges included */
  heightCount?: number;
  /** Buildings whose box is smaller than this (m²) are left out */
  minArea?: number;
}

const COVER_SIZE = 128;
const HEIGHT_COUNT = 17;
const MIN_AREA_M2 = 40;
const PAINTING_ORDER: AreaKind[] = ["field", "grass", "forest", "sand", "rock", "pitch", "paved", "platform", "water"];
const AREA_CLASS: Record<AreaKind, FarClass> = {
  field: "field",
  grass: "grass",
  forest: "forest",
  sand: "sand",
  rock: "rock",
  pitch: "pitch",
  paved: "paved",
  platform: "paved",
  water: "water",
};
const PATHS = new Set(["footway", "pedestrian", "cycleway", "path", "track", "bridleway", "steps"]);
const PATH_WIDTH_M = 2;
const ROAD_WIDTH_M = 6;
const VESSEL_KINDS = new Set(["ship"]);
const BOW_SHARE_OF_LENGTH = 0.35;

export function isVessel(building: Building): boolean {
  return VESSEL_KINDS.has(building.kind);
}

/** `tileSize` in meters */
export function farTile(tile: Tile, tileSize: number, options: FarOptions = {}): FarTile {
  const far: FarTile = {
    cover: cover(tile, tileSize, options.coverSize ?? COVER_SIZE),
    boxes: boxes(tile, options.minArea ?? MIN_AREA_M2),
  };
  if (tile.heights) {
    far.heights = coarseHeights(tile.heights, tileSize, options.heightCount ?? HEIGHT_COUNT);
  }
  return far;
}

function classIndex(name: FarClass): number {
  return FAR_CLASSES.indexOf(name);
}

function cover(tile: Tile, tileSize: number, size: number): { size: number; cells: string } {
  const cells = new Uint8Array(size * size);
  const rect = tileRect(tile, tileSize);
  const scale = size / tileSize;
  const toCell = ([e, n]: Point): Point => [(e - rect.minX) * scale, (rect.maxY - n) * scale];

  if (tile.openGround) {
    const growing = growingCells(tile.openGround);
    const { size: open } = tile.openGround;
    const [growingClass, hardClass] = [classIndex("growing"), classIndex("hard")];
    // the cover's rows run from the north, openGround's from the south
    for (let i = 0; i < cells.length; i++) {
      const row = Math.floor(((size - 0.5 - Math.floor(i / size)) * open) / size);
      cells[i] = growing[row * open + Math.floor((((i % size) + 0.5) * open) / size)] ? growingClass : hardClass;
    }
  }
  for (const kind of PAINTING_ORDER) {
    const value = classIndex(AREA_CLASS[kind]);
    for (const area of tile.areas) {
      if (area.kind !== kind) {
        continue;
      }
      fillPolygon(cells, size, value, area.polygon, toCell);
    }
  }
  const line = (value: number, points: Point[], widthM: number) => {
    const half = Math.max((widthM * scale) / 2, 0.5);
    const cellPoints = points.map(toCell);
    for (let i = 0; i + 1 < cellPoints.length; i++) {
      fillSegment(cells, size, value, cellPoints[i], cellPoints[i + 1], half);
    }
  };
  for (const road of tile.roads) {
    if (!inTunnel(road)) {
      const path = PATHS.has(road.kind);
      line(classIndex(path ? "path" : "road"), road.line, road.width || (path ? PATH_WIDTH_M : ROAD_WIDTH_M));
    }
  }
  for (const rail of tile.rails) {
    if (!inTunnel(rail)) {
      line(classIndex("rail"), rail.line, RAIL_WIDTH_M);
    }
  }
  let text = "";
  for (const value of cells) {
    text += value.toString(36);
  }
  return { size, cells: text };
}

function boxes(tile: Tile, minAreaM2: number): FarBox[] {
  const result: FarBox[] = [];
  for (const building of tile.buildings) {
    const outer = building.polygon.outer;
    if (building.hasParts || outer.length < 3 || building.height <= building.minHeight) {
      continue;
    }
    const { angle, length, width } = orientedBox(outer);
    if (length * width < minAreaM2) {
      continue;
    }
    const center = boxCentre(outer, angle);
    const vessel = isVessel(building);
    const box: FarBox = {
      center,
      angle: vessel ? bowAngle(outer, center, angle, length) : angle,
      length,
      width,
      minHeight: building.minHeight,
      height: building.height,
    };
    if (building.base !== undefined) {
      box.base = building.base;
    }
    if (building.colour !== undefined) {
      box.colour = building.colour;
    }
    if (building.roofColour !== undefined) {
      box.roofColour = building.roofColour;
      if (building.roofColourFromPhoto) {
        box.roofColourFromPhoto = true;
      }
    }
    if (vessel) {
      box.vessel = true;
    }
    result.push(box);
  }
  return result;
}

/** The bow is the outline's narrower end */
function bowAngle(ring: Ring, center: Point, angle: number, length: number): number {
  const reach = length * BOW_SHARE_OF_LENGTH;
  return widthAcross(ring, center, angle, -reach) < widthAcross(ring, center, angle, reach) ? angle + Math.PI : angle;
}

function widthAcross(ring: Ring, center: Point, angle: number, alongM: number): number {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const frame = ring.map(([e, n]): Point => [(e - center[0]) * cos + (n - center[1]) * sin, -(e - center[0]) * sin + (n - center[1]) * cos]);
  let [low, high] = [Infinity, -Infinity];
  for (let i = 0; i < frame.length; i++) {
    const [a, b] = [frame[i], frame[(i + 1) % frame.length]];
    if (a[0] <= alongM !== b[0] <= alongM) {
      const v = a[1] + ((b[1] - a[1]) * (alongM - a[0])) / (b[0] - a[0]);
      [low, high] = [Math.min(low, v), Math.max(high, v)];
    }
  }
  return high >= low ? high - low : 0;
}

function coarseHeights(heights: Heights, tileSize: number, count: number): Heights {
  const step = tileSize / (count - 1);
  const values: number[] = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      values.push(Math.round(heightDmAt(heights, col * step, row * step)));
    }
  }
  return { step, count, values };
}

/** At e, n meters from the grid's south-west corner */
function heightDmAt(heights: Heights, e: number, n: number): number {
  const last = heights.count - 1;
  const fc = Math.min(last, Math.max(0, e / heights.step));
  const fr = Math.min(last, Math.max(0, n / heights.step));
  const c0 = Math.min(Math.floor(fc), last - 1);
  const r0 = Math.min(Math.floor(fr), last - 1);
  const [tc, tr] = [fc - c0, fr - r0];
  const at = (r: number, c: number) => heights.values[r * heights.count + c];
  const south = at(r0, c0) + (at(r0, c0 + 1) - at(r0, c0)) * tc;
  const north = at(r0 + 1, c0) + (at(r0 + 1, c0 + 1) - at(r0 + 1, c0)) * tc;
  return south + (north - south) * tr;
}
