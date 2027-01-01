// A pitch, a parking lot or a square is really level where the elevation model has it level but for a little: it gets
// one height. One on a slope (a ski jump's, a sloping square) keeps the model's ground.
import { bounds, RUBBER_SURFACES, type Area, type AreaKind, type Building } from "./osm.ts";
import { boxCentre, distanceToRing, grownRect, inRect, orientedBox, pointInPolygon, RectGrid, ringArea, ringCentroid, type Point, type Polygon } from "./geometry.ts";
import { groundInside } from "./platforms.ts";
import { itemAt } from "./sequences.ts";

export interface Pitch {
  osm: string;
  /** sport=* in lower case, its values in their order (soccer, tennis, basketball, ...); empty when not tagged */
  sports: string[];
  surface?: string;
  /** The middle of the box it fills, meters east and north of the origin */
  point: Point;
  /** The direction of the box's long side, radians counter-clockwise from east, 0 .. pi */
  angle: number;
  /** The box's, in meters */
  length: number;
  width: number;
  /** Meters above sea level, when it is level */
  top?: number;
  /** By its own tags, or beside a floodlit stadium's stands */
  floodlit?: true;
}

export interface PitchOutline {
  osm: string;
  sports: string[];
  surface?: string;
  /** Or covered */
  indoor: boolean;
  floodlit?: true;
  polygon: Polygon;
}

const LEVEL_KINDS = new Set<AreaKind>(["pitch", "paved"]);
const LEVEL_WITHIN_M = 0.6;
const OUTLIER_SHARE = 0.05;
const RECTANGLE_SHARE = 0.85;
const MIN_LENGTH_M = 4;
const FLOODLIT_REACH_M = 60;

export function setLevelTops(areas: Area[], heightAt: (e: number, n: number) => number | undefined): number {
  let count = 0;
  for (const area of areas) {
    const rubberFollowingGround = area.kind === "paved" && RUBBER_SURFACES.has(area.surface);
    if (!LEVEL_KINDS.has(area.kind) || rubberFollowingGround) {
      continue;
    }
    const heights = groundInside(area.polygon, heightAt);
    if (heights.length === 0) {
      continue;
    }
    const cut = Math.floor(heights.length * OUTLIER_SHARE);
    if (itemAt(heights, heights.length - 1 - cut) - itemAt(heights, cut) <= LEVEL_WITHIN_M) {
      area.top = itemAt(heights, Math.floor(heights.length / 2));
      count++;
    }
  }
  return count;
}

/** Of the rectangles outdoors. Run after setLevelTops: a pitch takes its area's top */
export function pitchBoxes(outlines: PitchOutline[], areas: Area[], buildings: Building[], floodlit: Polygon[] = []): Pitch[] {
  if (outlines.length === 0) {
    return [];
  }
  const tops = new Map(areas.flatMap((area) => (area.kind === "pitch" && area.top !== undefined ? [[area.osm, area.top] as const] : [])));
  const over = bounds(outlines.flatMap((outline) => outline.polygon.outer));
  const grid = new RectGrid<Building>(100, over);
  for (const building of buildings) {
    if (!building.part) {
      grid.add(bounds(building.polygon.outer), building);
    }
  }
  const pitches: Pitch[] = [];
  const lights = floodlit.map((polygon) => ({ polygon, box: grownRect(bounds(polygon.outer), FLOODLIT_REACH_M) }));
  const lit = (point: Point) => lights.some(({ polygon, box }) => inRect(point, box) && (pointInPolygon(point, polygon) || distanceToRing(point, polygon.outer) <= FLOODLIT_REACH_M));
  for (const { osm, sports, surface, indoor, floodlit: tagged, polygon } of outlines) {
    const outer = polygon.outer;
    const { angle, length, width } = orientedBox(outer);
    const middle = ringCentroid(outer);
    if (indoor || length < MIN_LENGTH_M || Math.abs(ringArea(outer)) < RECTANGLE_SHARE * length * width) {
      continue;
    }
    if (grid.at(middle).some((building) => pointInPolygon(middle, building.polygon))) {
      continue;
    }
    const top = tops.get(osm);
    const point = boxCentre(outer, angle);
    const floodlights = tagged === true || lit(point);
    pitches.push({ osm, sports, ...(surface && { surface }), point, angle, length, width, ...(top !== undefined && { top }), ...(floodlights && { floodlit: true as const }) });
  }
  return pitches;
}
