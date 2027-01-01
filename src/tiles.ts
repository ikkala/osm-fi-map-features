import { deckAt } from "./bridges.ts";
import { profileOf } from "./profile.ts";
import { clipPolygon, clipPolyline, ringCentroid, simplifyRing, type Point, type Polygon, type Rect, type Ring } from "./geometry.ts";
import {
  bounds,
  type Area,
  type Barrier,
  type BridgeDeck,
  type Building,
  type Crossing,
  type Gate,
  type MapFeatures,
  type PlayEquipment,
  type Rail,
  type Road,
  type StreetLamp,
  type TrafficSignal,
  type Tree,
} from "./osm.ts";
import type { OpenGround } from "./cells.ts";
import type { Waterway } from "./waterways.ts";

/** The tile covers east x * size .. (x + 1) * size and north y * size .. (y + 1) * size, in meters from the map's origin */
export interface TileKey {
  x: number;
  y: number;
}

/** Ground heights on a square grid over the tile, edges included. */
export interface Heights {
  /** Meters between grid points */
  step: number;
  /** Grid points along each side */
  count: number;
  /** Decimeters above sea level (N2000), row by row from the south-west corner, eastward then northward */
  values: number[];
}

/**
 * Lines and areas are cut at the tiles' edges; buildings, points and bridge deck pieces are whole in the tile of their
 * centre
 */
export interface Tile extends TileKey, MapFeatures {
  /** Unset without the elevation model */
  heights?: Heights;
  /** Those in the tile's water; unset without the elevation model */
  waterways?: Waterway[];
  /**
   * The lines where the ground steps, which its heights smooth into a slope (retaining walls and buildings' walls,
   * those of the tiles around within reach too), each with on its left the side a point on it takes (a retaining
   * wall's top, a building's outside): read the ground by tileGroundAt
   */
  groundSteps?: Point[][];
  /** Unset without the orthophoto */
  openGround?: OpenGround;
}

const AREA_TOLERANCE_M = 0.25;

export function tileName(tile: TileKey): string {
  return `${tile.x}_${tile.y}`;
}

export function tilesRect(tiles: TileKey[], size: number): Rect {
  return {
    minX: Math.min(...tiles.map((key) => key.x)) * size,
    minY: Math.min(...tiles.map((key) => key.y)) * size,
    maxX: (Math.max(...tiles.map((key) => key.x)) + 1) * size,
    maxY: (Math.max(...tiles.map((key) => key.y)) + 1) * size,
  };
}

export function tileRect(tile: TileKey, size: number): Rect {
  return { minX: tile.x * size, minY: tile.y * size, maxX: (tile.x + 1) * size, maxY: (tile.y + 1) * size };
}

export function tilesCovering(rect: Rect, size: number): TileKey[] {
  const tiles: TileKey[] = [];
  const range = tileRange(rect, size);
  for (let y = range.minY; y <= range.maxY; y++) {
    for (let x = range.minX; x <= range.maxX; x++) {
      tiles.push({ x, y });
    }
  }
  return tiles;
}

export function tilesCoveringAny(rects: Rect[], size: number): TileKey[] {
  const tiles = new Map<string, TileKey>();
  for (const rect of rects) {
    for (const tile of tilesCovering(rect, size)) {
      tiles.set(tileName(tile), tile);
    }
  }
  return [...tiles.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}

export function tilePieces(tiles: TileKey[], pieceTiles: number): TileKey[][] {
  const pieces = new Map<string, TileKey[]>();
  for (const tile of tiles) {
    const key = `${Math.floor(tile.x / pieceTiles)}_${Math.floor(tile.y / pieceTiles)}`;
    const piece = pieces.get(key);
    if (piece) {
      piece.push(tile);
    } else {
      pieces.set(key, [tile]);
    }
  }
  return [...pieces.values()];
}

function tileRange(rect: Rect, size: number): Rect {
  const minX = Math.floor(rect.minX / size);
  const minY = Math.floor(rect.minY / size);
  // a rectangle ending exactly on a tile edge does not reach into the next tile
  return { minX, minY, maxX: Math.max(minX, Math.ceil(rect.maxX / size) - 1), maxY: Math.max(minY, Math.ceil(rect.maxY / size) - 1) };
}

function clippedHeights(
  feature: { line: Point[]; deck?: number[]; lid?: number[]; floor?: number[]; bed?: number[] },
  piece: Point[],
): { deck?: number[]; lid?: number[]; floor?: number[]; bed?: number[] } {
  const { deck, lid, floor, bed } = feature;
  return {
    ...(deck && { deck: piece.map((p) => deckAt(feature.line, deck, p)) }),
    ...(lid && { lid: piece.map((p) => deckAt(feature.line, lid, p)) }),
    ...(floor && { floor: piece.map((p) => deckAt(feature.line, floor, p)) }),
    ...(bed && { bed: piece.map((p) => deckAt(feature.line, bed, p)) }),
  };
}

export function cutIntoTiles(features: MapFeatures, keys: TileKey[], size: number): Tile[] {
  const tiles = new Map<string, Tile>();
  for (const key of keys) {
    tiles.set(tileName(key), { ...key, roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] });
  }
  const touched = (points: Point[]) => tilesCovering(bounds(points), size).flatMap((key) => tiles.get(tileName(key)) ?? []);
  const tileAt = ([e, n]: Point) => tiles.get(tileName({ x: Math.floor(e / size), y: Math.floor(n / size) }));

  for (const road of features.roads) {
    for (const tile of touched(road.line)) {
      for (const line of clipPolyline(road.line, tileRect(tile, size))) {
        const { footfall, cycling } = road;
        const piece = { ...road, line, ...clippedHeights(road, line) };
        tile.roads.push({
          ...piece,
          profile: profileOf(piece).kind,
          ...(footfall && { footfall: line.map((p) => Math.round(deckAt(road.line, footfall, p))) }),
          ...(cycling && { cycling: line.map((p) => Math.round(deckAt(road.line, cycling, p))) }),
        } satisfies Road);
      }
    }
  }
  for (const rail of features.rails) {
    for (const tile of touched(rail.line)) {
      for (const line of clipPolyline(rail.line, tileRect(tile, size))) {
        const piece = { ...rail, line, ...clippedHeights(rail, line) };
        tile.rails.push({ ...piece, profile: profileOf(piece).kind } satisfies Rail);
      }
    }
  }
  for (const building of features.buildings) {
    tileAt(ringCentroid(building.polygon.outer))?.buildings.push(building satisfies Building);
  }
  for (const area of features.areas) {
    const simplified: Polygon = {
      outer: simplifyRing(area.polygon.outer, AREA_TOLERANCE_M),
      holes: area.polygon.holes.map((hole) => simplifyRing(hole, AREA_TOLERANCE_M)),
    };
    for (const tile of touched(simplified.outer)) {
      const polygon = clipPolygon(simplified, tileRect(tile, size));
      if (polygon) {
        tile.areas.push({ ...area, polygon } satisfies Area);
      }
    }
  }
  for (const tree of features.trees) {
    tileAt(tree.point)?.trees.push(tree satisfies Tree);
  }
  for (const lamp of features.lamps) {
    tileAt(lamp.point)?.lamps.push(lamp satisfies StreetLamp);
  }
  for (const crossing of features.crossings) {
    tileAt(crossing.point)?.crossings.push(crossing satisfies Crossing);
  }
  for (const signal of features.signals) {
    tileAt(signal.point)?.signals.push(signal satisfies TrafficSignal);
  }
  for (const gate of features.gates) {
    tileAt(gate.point)?.gates.push(gate satisfies Gate);
  }
  for (const piece of features.playEquipment) {
    tileAt(piece.point)?.playEquipment.push(piece satisfies PlayEquipment);
  }
  for (const barrier of features.barriers) {
    for (const tile of touched(barrier.line)) {
      for (const line of clipPolyline(barrier.line, tileRect(tile, size))) {
        tile.barriers.push({ ...barrier, line } satisfies Barrier);
      }
    }
  }

  for (const deck of features.bridgeDecks) {
    const [e, n] = deck.vertices.reduce(([se, sn], [ve, vn]) => [se + ve, sn + vn], [0, 0]);
    tileAt([e / deck.vertices.length, n / deck.vertices.length])?.bridgeDecks.push(deck satisfies BridgeDeck);
  }
  cutLandmarks(features, tiles, tileAt, touched, size);

  const byOsmId = (a: { osm: string }, b: { osm: string }) => compareOsmIds(a.osm, b.osm);
  // trees, lamps and the points on ways have no ids
  const byPlace = (a: { point: Point }, b: { point: Point }) => a.point[1] - b.point[1] || a.point[0] - b.point[0];
  for (const tile of tiles.values()) {
    for (const key of ["roads", "rails", "buildings", "areas", "barriers", "playEquipment", "bridgeDecks"] as const) {
      tile[key].sort(byOsmId);
    }
    for (const key of ["trees", "lamps", "crossings", "signals", "gates"] as const) {
      tile[key].sort(byPlace);
    }
    for (const key of LANDMARK_SECTIONS) {
      tile[key]?.sort(byOsmId);
    }
  }
  return [...tiles.values()];
}

const LANDMARK_SECTIONS = ["seamarks", "landmarks", "piers", "dams", "rides", "powerLines", "pistes", "moorings", "boatStorages", "bicycleParkings", "pitches", "streetFurniture", "kerbs"] as const;

function cutLandmarks(
  features: MapFeatures,
  tiles: Map<string, Tile>,
  tileAt: (point: Point) => Tile | undefined,
  touched: (points: Point[]) => Tile[],
  size: number,
): void {
  for (const tile of tiles.values()) {
    for (const key of LANDMARK_SECTIONS) {
      if (features[key]) {
        tile[key] = [];
      }
    }
  }
  const place = <T extends { line?: Point[]; outline?: Ring }>(list: T[] | undefined, section: (tile: Tile) => T[] | undefined) => {
    for (const feature of list ?? []) {
      const { line, outline } = feature;
      for (const tile of line ? touched(line) : []) {
        for (const piece of line ? clipPolyline(line, tileRect(tile, size)) : []) {
          section(tile)?.push({ ...feature, line: piece });
        }
      }
      const target = !line && outline ? tileAt(ringCentroid(outline)) : undefined;
      if (target) {
        section(target)?.push(feature);
      }
    }
  };
  for (const seamark of features.seamarks ?? []) {
    tileAt(seamark.point)?.seamarks?.push(seamark);
  }
  for (const landmark of features.landmarks ?? []) {
    tileAt(landmark.point)?.landmarks?.push(landmark);
  }
  for (const pitch of features.pitches ?? []) {
    tileAt(pitch.point)?.pitches?.push(pitch);
  }
  for (const parking of features.bicycleParkings ?? []) {
    tileAt(parking.point)?.bicycleParkings?.push(parking);
  }
  for (const item of features.streetFurniture ?? []) {
    tileAt(item.point)?.streetFurniture?.push(item);
  }
  for (const ride of features.rides ?? []) {
    const { line, heights } = ride;
    for (const tile of line ? touched(line) : []) {
      for (const piece of line ? clipPolyline(line, tileRect(tile, size)) : []) {
        tile.rides?.push({ ...ride, line: piece, ...(line && heights && { heights: piece.map((p) => deckAt(line, heights, p)) }) });
      }
    }
    if (!line) {
      tileAt(ride.point)?.rides?.push(ride);
    }
  }
  place(features.piers, (tile) => tile.piers);
  place(features.dams, (tile) => tile.dams);
  place(features.pistes, (tile) => tile.pistes);
  place(features.powerLines, (tile) => tile.powerLines);
  place(features.moorings, (tile) => tile.moorings);
  place(features.kerbs, (tile) => tile.kerbs);
  place(
    features.boatStorages?.filter((storage) => storage.line),
    (tile) => tile.boatStorages,
  );
  for (const storage of features.boatStorages ?? []) {
    const { outline, holes, ...rest } = storage;
    for (const tile of outline ? touched(outline) : []) {
      const piece = outline && clipPolygon({ outer: outline, holes: holes ?? [] }, tileRect(tile, size));
      if (piece) {
        tile.boatStorages?.push({ ...rest, outline: piece.outer, ...(piece.holes.length > 0 && { holes: piece.holes }) });
      }
    }
  }
}

/** Points where heightAt has no height get the tile's average, and are counted in `missing` */
export function tileHeights(
  tile: TileKey,
  size: number,
  step: number,
  heightAt: (e: number, n: number) => number | undefined,
): { heights: Heights; missing: number } {
  const count = Math.round(size / step) + 1;
  const spacing = size / (count - 1);
  const samples: (number | undefined)[] = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      samples.push(heightAt(tile.x * size + col * spacing, tile.y * size + row * spacing));
    }
  }
  const valid = samples.filter((h) => h !== undefined);
  const average = valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  return {
    heights: { step: spacing, count, values: samples.map((h) => Math.round((h ?? average) * 10)) },
    missing: samples.length - valid.length,
  };
}

/** "w12" before "w100", and ways before relations */
function compareOsmIds(a: string, b: string): number {
  return a[0] === b[0] ? Number(a.slice(1)) - Number(b.slice(1)) : a < b ? 1 : -1;
}

export function latticeProjection(
  tile: TileKey,
  size: number,
  spacing: number,
  toTm: (e: number, n: number) => [number, number],
): (e: number, n: number) => [number, number] {
  const cells = Math.max(1, Math.round(size / spacing));
  const step = size / cells;
  const x0 = tile.x * size;
  const y0 = tile.y * size;
  const lattice: [number, number][] = [];
  for (let row = 0; row <= cells; row++) {
    for (let col = 0; col <= cells; col++) {
      lattice.push(toTm(x0 + col * step, y0 + row * step));
    }
  }
  const at = (col: number, row: number) => {
    const point = lattice[row * (cells + 1) + col];
    if (!point) {
      throw new RangeError(`no column ${col} on row ${row} of the lattice`);
    }
    return point;
  };
  return (e, n) => {
    const u = (e - x0) / step;
    const v = (n - y0) / step;
    const col = Math.min(Math.max(Math.floor(u), 0), cells - 1);
    const row = Math.min(Math.max(Math.floor(v), 0), cells - 1);
    const s = u - col;
    const t = v - row;
    const [a, b, c, d] = [at(col, row), at(col + 1, row), at(col, row + 1), at(col + 1, row + 1)];
    return [
      (1 - t) * ((1 - s) * a[0] + s * b[0]) + t * ((1 - s) * c[0] + s * d[0]),
      (1 - t) * ((1 - s) * a[1] + s * b[1]) + t * ((1 - s) * c[1] + s * d[1]),
    ];
  };
}
