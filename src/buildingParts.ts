import { distanceToRing, indexBoxes, inRect, pointInPolygon, pushTo, rectsMeet, ringArea, ringCentroid, type Point, type Polygon } from "./geometry.ts";
import { bounds, LEVEL_HEIGHT_M, type Building, type MapFeatures, type Road } from "./osm.ts";
import { inTunnel } from "./profile.ts";
import { itemAt } from "./sequences.ts";
import { WALKWAYS } from "./ways.ts";

/** Vehicles in Finland may be 4.4 m tall */
const ROOF_OVER_ROAD_M = 5;

export function raiseRoofsOverRoads(features: MapFeatures): void {
  const roofs = features.buildings.filter((b) => b.shelter !== undefined && b.shelter !== "carport" && b.heightEstimated && b.height < ROOF_OVER_ROAD_M);
  const roads = features.roads.filter((r) => !WALKWAYS.has(r.kind) && !inTunnel(r));
  const near = indexBoxes(roads.map((road) => bounds(road.line)), bounds(roofs.flatMap((roof) => roof.polygon.outer)));
  for (const roof of roofs) {
    const box = bounds(roof.polygon.outer);
    const under = near(box).some((index) =>
      itemAt(roads, index).line.some((p, i, line) => {
        const next = line[i + 1] ?? p;
        const steps = Math.max(1, Math.ceil(Math.hypot(next[0] - p[0], next[1] - p[1])));
        for (let k = 0; k < steps; k++) {
          const q: Point = [p[0] + ((next[0] - p[0]) * k) / steps, p[1] + ((next[1] - p[1]) * k) / steps];
          if (inRect(q, box) && pointInPolygon(q, roof.polygon)) {
            return true;
          }
        }
        return false;
      }),
    );
    if (under) {
      roof.height = ROOF_OVER_ROAD_M;
      delete roof.heightEstimated;
    }
  }
}

/**
 * An outline may hold a part's centroid but not the part: a chimney mapped inside its pedestal's parts holds only some
 * of them, the building around both all
 */
const PART_HOLDER_SLACK = 0.1;

/** The outlines a part is in, smallest first */
function partHolders(buildings: Building[]): Map<Building, Building[]> {
  const outlines = buildings.filter((b) => !b.part).map((b) => ({ b, box: bounds(b.polygon.outer), area: Math.abs(ringArea(b.polygon.outer)) }));
  const result = new Map<Building, Building[]>();
  for (const part of buildings.filter((b) => b.part)) {
    const centre = ringCentroid(part.polygon.outer);
    const around = outlines.filter(({ b, box }) => inRect(centre, box) && pointInPolygon(centre, b.polygon));
    if (around.length === 0) {
      continue;
    }
    const shares = around.length === 1 ? [1] : around.map((o) => shareCovered(part.polygon, [o]));
    const most = Math.max(...shares);
    const holders = around.filter((_, i) => itemAt(shares, i) >= most - PART_HOLDER_SLACK).sort((a, b) => a.area - b.area);
    result.set(part, holders.map(({ b }) => b));
  }
  return result;
}

/** By the part: the smallest of nested outlines */
export function partOutlines(buildings: Building[]): Map<Building, Building> {
  const result = new Map<Building, Building>();
  for (const [part, [outline]] of partHolders(buildings)) {
    if (outline) {
      result.set(part, outline);
    }
  }
  return result;
}

/** Mappers tag the materials, the colour and the year on the outline only. Returns how many parts got any of them */
export function inheritFromOutlines(buildings: Building[]): number {
  let count = 0;
  for (const [part, outline] of partOutlines(buildings)) {
    let got = false;
    if (part.material === undefined && outline.material !== undefined) {
      part.material = outline.material;
      if (outline.materialEstimated) {
        part.materialEstimated = true;
      }
      got = true;
    }
    if (part.colour === undefined && outline.colour !== undefined) {
      part.colour = outline.colour;
      got = true;
    }
    if (part.frameMaterial === undefined && outline.frameMaterial !== undefined) {
      part.frameMaterial = outline.frameMaterial;
      got = true;
    }
    if (part.roofMaterial === undefined && outline.roofMaterial !== undefined) {
      part.roofMaterial = outline.roofMaterial;
      got = true;
    }
    if (part.year === undefined && part.startDate === undefined && (outline.year !== undefined || outline.startDate !== undefined)) {
      if (outline.year !== undefined) {
        part.year = outline.year;
      }
      if (outline.startDate !== undefined) {
        part.startDate = outline.startDate;
      }
      got = true;
    }
    if (got) {
      count++;
    }
  }
  return count;
}

/** Mappers often give parts to only some of a building, whose outline must then be drawn too */
const MIN_PARTS_COVER = 0.5;

export function markBuildingsWithParts(buildings: Building[]): void {
  const inside = new Map<Building, { b: Building; box: ReturnType<typeof bounds> }[]>();
  for (const [part, outlines] of partHolders(buildings)) {
    for (const outline of outlines) {
      pushTo(inside, outline, { b: part, box: bounds(part.polygon.outer) });
    }
  }
  for (const [outline, parts] of inside) {
    outline.hasParts = shareCovered(outline.polygon, parts) >= MIN_PARTS_COVER;
  }
}

function shareCovered(polygon: Polygon, buildings: { b: Building; box: ReturnType<typeof bounds> }[]): number {
  const box = bounds(polygon.outer);
  const step = Math.max(0.5, Math.sqrt(((box.maxX - box.minX) * (box.maxY - box.minY)) / 400));
  let points = 0;
  let covered = 0;
  for (let x = box.minX + step / 2; x < box.maxX; x += step) {
    for (let y = box.minY + step / 2; y < box.maxY; y += step) {
      const p: Point = [x, y];
      if (!pointInPolygon(p, polygon)) {
        continue;
      }
      points++;
      if (buildings.some(({ b, box: pb }) => inRect(p, pb) && pointInPolygon(p, b.polygon))) {
        covered++;
      }
    }
  }
  return points === 0 ? 1 : covered / points;
}

/**
 * Mappers often give parts only to what stands out, leaving nothing under one that starts higher. A tunnel or a
 * passage under it does not keep it floating: its room is opened through the filler (openPassages)
 */
export function fillUnderFloatingParts(features: MapFeatures): Building[] {
  const buildings = features.buildings;
  const outlines = buildings.filter((b) => b.hasParts).map((b) => ({ b, box: bounds(b.polygon.outer) }));
  const parts = buildings.filter((b) => b.part);
  const ways = [...features.roads.filter((road) => !road.passage), ...features.rails]
    .filter((w) => !inTunnel(w))
    .map((w) => ({ line: w.line, box: bounds(w.line) }));
  const fillers: Building[] = [];
  for (const part of parts) {
    if (part.minHeight <= 0 || OVERHANGING_PARTS.has(part.kind)) {
      continue;
    }
    const partBox = bounds(part.polygon.outer);
    const nearby = ways.filter(({ box }) => rectsMeet(box, partBox));
    if (nearby.some(({ line }) => lineEntersPolygon(line, part.polygon))) {
      continue;
    }
    const p = ringCentroid(part.polygon.outer);
    const outline = outlines.find(
      ({ b, box }) =>
        b.minHeight < part.minHeight && inRect(p, box) && pointInPolygon(p, b.polygon),
    )?.b;
    const below = parts.some((other) => other !== part && other.minHeight < part.minHeight && pointInPolygon(p, other.polygon));
    if (outline && !below) {
      fillers.push({
        osm: outline.osm,
        kind: outline.kind,
        part: true,
        hasParts: false,
        height: part.minHeight,
        minHeight: outline.minHeight,
        ...(outline.colour && { colour: outline.colour }),
        ...(outline.roofColour && { roofColour: outline.roofColour }),
        ...(outline.material && { material: outline.material }),
        ...(outline.frameMaterial && { frameMaterial: outline.frameMaterial }),
        ...(outline.special && { special: true }),
        ...(outline.worship && { worship: true }),
        ...(outline.lattice && { lattice: true }),
        polygon: part.polygon,
      });
    }
  }
  return fillers;
}

const MIN_OVER_BUILDINGS = 0.5;

/**
 * Mappers sometimes leave out a ground floor (building:min_level=1 over shops on the street). A passage through
 * buildings does not hold one up: its room is opened through the building on the ground (openPassages)
 */
export function groundFloatingBuildings(features: MapFeatures, throughBuildings: (road: Road) => boolean = () => false): void {
  const all = features.buildings.map((b) => ({ b, box: bounds(b.polygon.outer) }));
  const ways = [...features.roads.filter((road) => !throughBuildings(road)), ...features.rails]
    .filter((w) => !inTunnel(w))
    .map((w) => ({ line: w.line, box: bounds(w.line) }));
  for (const { b, box } of all) {
    if (b.part || b.hasParts || b.shelter !== undefined || b.minHeight <= 0 || OVERHANGING_PARTS.has(b.kind)) {
      continue;
    }
    if (ways.some((w) => rectsMeet(box, w.box) && lineEntersPolygon(w.line, b.polygon))) {
      continue;
    }
    const lower = all.filter((o) => o.b !== b && o.b.minHeight < b.minHeight && rectsMeet(box, o.box));
    if (lower.length > 0 && shareCovered(b.polygon, lower) >= MIN_OVER_BUILDINGS) {
      continue;
    }
    if (b.levels !== undefined) {
      b.levels += Math.round(b.minHeight / LEVEL_HEIGHT_M);
    }
    b.minHeight = 0;
  }
}

/** building:part=* values */
const OVERHANGING_PARTS = new Set(["balcony", "roof", "canopy", "antenna", "bridge", "corridor", "porch"]);

/** A way drawn to a building's corner is on its wall, not under it */
const ON_WALL_M = 0.1;

/** Looked at in steps short enough for a way across a narrow part, a gateway's mouth */
function lineEntersPolygon(line: Point[], polygon: Polygon): boolean {
  const rings = [polygon.outer, ...polygon.holes];
  const box = bounds(polygon.outer);
  for (const [i, p] of line.entries()) {
    const next = line[i + 1] ?? p;
    if (!rectsMeet(bounds([p, next]), box)) {
      continue;
    }
    const steps = Math.max(1, Math.ceil(Math.hypot(next[0] - p[0], next[1] - p[1]) / ON_WALL_M));
    for (let k = 0; k < steps; k++) {
      const q: Point = [p[0] + ((next[0] - p[0]) * k) / steps, p[1] + ((next[1] - p[1]) * k) / steps];
      if (inRect(q, box) && pointInPolygon(q, polygon) && rings.every((ring) => distanceToRing(q, ring) > ON_WALL_M)) {
        return true;
      }
    }
  }
  return false;
}
