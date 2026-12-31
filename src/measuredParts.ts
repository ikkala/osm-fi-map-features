import clipping from "polygon-clipping";
import { storeyHeight } from "./ages.ts";
import { distanceToRing, distanceToSegment, grownRect, lineLength, pointInPolygon, polygonArea, RectGrid, rectsMeet, ringCentroid, ringEdges, type Point, type Polygon, type Rect, type Ring } from "./geometry.ts";
import { bounds, type Building, type Road } from "./osm.ts";
import { measurable, MIN_FITTING_SHARE, partGrid, type MeasuredPart } from "./roofTops.ts";
import { inTunnel } from "./profile.ts";

const MIN_PIECE_M2 = 10;
const MIN_PART_M2 = 1;
const MIN_COVER = 0.8;
const SPLIT_HEIGHT_M = 4;
const SAME_HEIGHT_M = 1.5;
const MIN_TOP_M = 2;
/** Low, as mapped storeys may count an attic's. Tops lower still are of what stood there before the building */
const LENIENT_MIN_STOREY_M = 2;
/** A tunnel's room reaches this far out of its width */
const TUNNEL_ROOM_M = 1;
const CELL_M = 50;
/** Measured parts a little inside the outline leave a sliver along it */
const SLIVER_M = 1;
/** A narrower part, or a sliver, would stand as a thin wall over a lower one */
const NARROW_M = 2.5;
const TOUCH_M = 1e-6;

type ClipPolygon = [number, number][][];

function clip(polygon: Polygon): ClipPolygon {
  return [polygon.outer, ...polygon.holes];
}

function polygons(multi: ClipPolygon[]): Polygon[] {
  return multi.map(([outer, ...holes]): Polygon => ({ outer: withoutClosingPoint(outer), holes: holes.map(withoutClosingPoint) }));
}

function withoutClosingPoint(ring: Ring): Ring {
  const [first, last] = [ring[0], ring[ring.length - 1]];
  return ring.length > 1 && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
}

/** Their union is the polygon and what is within reach of it */
function grownPieces(polygon: ClipPolygon, reach: number): ClipPolygon[] {
  const shapes: ClipPolygon[] = [polygon];
  for (const ring of polygon) {
    for (const [a, b] of ringEdges(ring)) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 1e-9) {
        continue;
      }
      const [ux, uy] = [((b[0] - a[0]) / length) * reach, ((b[1] - a[1]) / length) * reach];
      shapes.push([[
        [a[0] - ux - uy, a[1] - uy + ux],
        [b[0] + ux - uy, b[1] + uy + ux],
        [b[0] + ux + uy, b[1] + uy - ux],
        [a[0] - ux + uy, a[1] - uy - ux],
      ]]);
    }
  }
  return shapes;
}

/** The width of the rectangle of the polygon's area and perimeter: about a strip's width, bent or not */
function stripWidth(polygon: Polygon): number {
  const area = polygonArea(polygon);
  const half = [polygon.outer, ...polygon.holes].reduce((sum, ring) => sum + lineLength([...ring, ring[0]]), 0) / 2;
  const d = half * half - 4 * area;
  return d > 0 ? (half - Math.sqrt(d)) / 2 : Math.sqrt(area);
}

function touches(polygon: ClipPolygon, others: ClipPolygon[]): boolean {
  return polygon[0].some((point) => others.some((other) => other.some((ring) => distanceToRing(point, ring) < TOUCH_M)));
}

function weightedMedian(items: { value: number; weight: number }[]): number {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const half = sorted.reduce((sum, item) => sum + item.weight, 0) / 2;
  let sum = 0;
  for (const item of sorted) {
    sum += item.weight;
    if (sum >= half) {
      return item.value;
    }
  }
  return sorted[sorted.length - 1].value;
}

export interface MeasuredSplit {
  split: number;
  failed: number;
  /** Of the split, those whose slivers could not be cut */
  slivers: number;
  parts: Building[];
}

/** An outline a way crosses is not split: its parts would stand in the way's room or block it */
export function splitByMeasuredParts(buildings: Building[], parts: MeasuredPart[], roads: Road[] = []): MeasuredSplit {
  const near = partsNear(parts);
  const crossedBy = waysCrossing(roads);
  const result: MeasuredSplit = { split: 0, failed: 0, slivers: 0, parts: [] };
  for (const b of buildings) {
    if (!measurable(b) || (b.passages?.length ?? 0) > 0 || b.roofFaces || crossedBy(b.polygon)) {
      continue;
    }
    let made: Building[] | undefined;
    const pieces = near(bounds(b.polygon.outer));
    // polygon-clipping throws on some shapes
    try {
      made = split(b, b.base, pieces, true);
    } catch {
      try {
        made = split(b, b.base, pieces, false);
        result.slivers += made ? 1 : 0;
      } catch {
        result.failed++;
      }
    }
    if (made) {
      b.hasParts = true;
      moveEntrancesToParts(b, made);
      result.split++;
      for (const part of made) {
        result.parts.push(part);
      }
    }
  }
  return result;
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** For segments that do not cross */
function segmentsWithin(a: Point, b: Point, c: Point, d: Point, reach: number): boolean {
  return Math.min(distanceToSegment(a, c, d), distanceToSegment(b, c, d), distanceToSegment(c, a, b), distanceToSegment(d, a, b)) <= reach;
}

function waysCrossing(roads: Road[]): (polygon: Polygon) => boolean {
  const index = new RectGrid<{ segment: Point[]; reach: number }>(CELL_M);
  for (const road of roads) {
    const reach = inTunnel(road) ? road.width / 2 + TUNNEL_ROOM_M : 0;
    for (let i = 0; i + 1 < road.line.length; i++) {
      const segment = [road.line[i], road.line[i + 1]];
      index.add(grownRect(bounds(segment), reach), { segment, reach });
    }
  }
  return (polygon) => {
    const rings = [polygon.outer, ...polygon.holes];
    for (const { segment, reach } of index.within(bounds(polygon.outer))) {
      const [a, b] = segment;
      if (pointInPolygon(a, polygon) || pointInPolygon(b, polygon)) {
        return true;
      }
      for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
          const [c, d] = [ring[i], ring[(i + 1) % ring.length]];
          if (segmentsCross(a, b, c, d) || (reach > 0 && segmentsWithin(a, b, c, d, reach))) {
            return true;
          }
        }
      }
    }
    return false;
  };
}

function partsNear(parts: MeasuredPart[]): (box: Rect) => MeasuredPart[] {
  const cells = partGrid(parts);
  return (box) => {
    const near = cells.within(box).filter((entry) => rectsMeet(box, entry.box));
    return [...new Set(near.map((entry) => entry.part))];
  };
}

/** Pieces of about one height */
interface Group {
  polygons: ClipPolygon[];
  /** Weighted by area */
  tops: { value: number; weight: number }[];
}

/** Returns the rest. Only what touches the group is given: a sliver beyond another group's piece is that one's */
function giveNear(group: Group, area: ClipPolygon[], reach: number): ClipPolygon[] {
  const [first, ...others] = group.polygons.flatMap((polygon) => grownPieces(polygon, reach));
  if (area.length === 0 || first === undefined) {
    return area;
  }
  let near = clipping.intersection(area, clipping.union(first, ...others));
  const taken: ClipPolygon[] = [];
  for (let found = true; found; ) {
    found = false;
    for (const polygon of near) {
      if (touches(polygon, group.polygons)) {
        group.polygons.push(polygon);
        taken.push(polygon);
        found = true;
      }
    }
    near = near.filter((polygon) => !taken.includes(polygon));
  }
  return taken.length > 0 ? clipping.difference(area, ...taken) : area;
}

/** The groups from the lowest. What is narrow beside a higher group stays: a ledge, not a wall */
function giveNarrowToLower(groups: Group[]): void {
  for (const [i, group] of groups.entries()) {
    const [first, ...others] = group.polygons;
    const merged = i > 0 && first ? clipping.union(first, ...others) : [];
    const narrow = merged.filter((polygon) => polygons([polygon]).every((p) => stripWidth(p) < NARROW_M));
    if (narrow.length === 0) {
      continue;
    }
    const [lower, higher] = [groups.slice(0, i), groups.slice(i + 1)];
    let rest: ClipPolygon[] = narrow;
    for (const other of lower) {
      rest = giveNear(other, rest, NARROW_M);
    }
    const kept: ClipPolygon[] = [];
    for (const polygon of rest) {
      const under = lower.find((other) => touches(polygon, other.polygons));
      if (under && !higher.some((other) => touches(polygon, other.polygons))) {
        under.polygons.push(polygon);
      } else {
        kept.push(polygon);
      }
    }
    group.polygons = [...merged.filter((polygon) => !narrow.includes(polygon)), ...kept];
  }
}

function split(b: Building, base: number, parts: MeasuredPart[], cutSlivers: boolean): Building[] | undefined {
  const outline = clip(b.polygon);
  const outlineArea = polygonArea(b.polygon);
  const pieces: { polygon: Polygon; top: number; area: number }[] = [];
  for (const part of parts) {
    if (part.top - base < MIN_TOP_M) {
      continue;
    }
    for (const polygon of polygons(clipping.intersection(outline, clip(part.polygon)))) {
      const a = polygonArea(polygon);
      if (a >= MIN_PIECE_M2) {
        pieces.push({ polygon, top: part.top - base, area: a });
      }
    }
  }
  if (pieces.length < 2 || pieces.reduce((sum, p) => sum + p.area, 0) < MIN_COVER * outlineArea) {
    return undefined;
  }
  const tops = pieces.map((p) => p.top);
  if (Math.max(...tops) - Math.min(...tops) <= SPLIT_HEIGHT_M) {
    return undefined;
  }
  const reaching = pieces.filter((p) => p.top >= (b.levels ?? 0) * LENIENT_MIN_STOREY_M);
  if (reaching.reduce((sum, p) => sum + p.area, 0) < MIN_FITTING_SHARE * outlineArea) {
    return undefined;
  }
  pieces.sort((p, q) => p.top - q.top);
  const all: Group[] = [];
  for (const piece of pieces) {
    const last = all[all.length - 1];
    if (last && piece.top - last.tops[last.tops.length - 1].value <= SAME_HEIGHT_M) {
      last.polygons.push(clip(piece.polygon));
      last.tops.push({ value: piece.top, weight: piece.area });
    } else {
      all.push({ polygons: [clip(piece.polygon)], tops: [{ value: piece.top, weight: piece.area }] });
    }
  }
  giveNarrowToLower(all);
  const groups = all.filter((group) => group.polygons.length > 0);
  if (groups.length < 2) {
    return undefined;
  }
  const covered = clipping.union(clip(pieces[0].polygon), ...pieces.slice(1).map((p) => clip(p.polygon)));
  let uncovered = clipping.difference(outline, covered);
  for (const group of cutSlivers ? groups : []) {
    uncovered = giveNear(group, uncovered, SLIVER_M);
  }
  for (const rest of polygons(uncovered)) {
    const centre: Point = ringCentroid(rest.outer);
    let nearest = groups[0];
    let distance = Infinity;
    for (const group of groups) {
      for (const [outer] of group.polygons) {
        const d = distanceToRing(centre, withoutClosingPoint(outer));
        if (d < distance) {
          [nearest, distance] = [group, d];
        }
      }
    }
    nearest.polygons.push(clip(rest));
  }
  const made: Building[] = [];
  for (const group of groups) {
    const height = weightedMedian(group.tops);
    const [first, ...others] = group.polygons;
    for (const polygon of polygons(clipping.union(first, ...others))) {
      if (polygonArea(polygon) < MIN_PART_M2) {
        continue;
      }
      made.push(partOf(b, polygon, height, made.length + 1));
    }
  }
  return made.length < 2 ? undefined : made;
}

/** An outline with parts is drawn by them, and its doors with them */
function moveEntrancesToParts(b: Building, parts: Building[]): void {
  for (const entrance of b.entrances ?? []) {
    let best: Building | undefined;
    let nearest = Infinity;
    for (const part of parts) {
      const d = Math.min(...[part.polygon.outer, ...part.polygon.holes].map((ring) => distanceToRing(entrance.at, ring)));
      if (d < nearest) {
        nearest = d;
        best = part;
      }
    }
    if (best) {
      (best.entrances ??= []).push(entrance);
    }
  }
  delete b.entrances;
}

function partOf(b: Building, polygon: Polygon, height: number, k: number): Building {
  const part: Building = { ...b, osm: `${b.osm}:${k}`, part: true, hasParts: false, polygon, height };
  for (const key of ["roofShape", "roofGambrel", "roofRound", "roofHeight", "roofHeightEstimated", "roofAngle", "roofLevels", "heightEstimated", "heightByType", "heightFromLevels", "passages", "passageRooms", "entrances", "businesses", "name"] as const) {
    delete part[key];
  }
  part.roofShapeEstimated = true;
  part.levels = Math.max(1, Math.round(height / storeyHeight(b)));
  return part;
}
