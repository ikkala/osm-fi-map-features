// Sports pitches (leisure=pitch), and level ground. A pitch, a parking lot or a square is level where it can be: one
// whose ground the elevation model has level but for a little (a pitch or a paved area) gets one height, its top, the
// ground's median inside its outline, as a railway platform does (platforms.ts); one on a slope (a ski jump's, a
// sloping square) keeps the model's ground. A pitch outdoors mapped as a rectangle also goes to the tiles' pitches,
// with its sports and the box it fills.
import { bounds, type Area, type AreaKind, type Building } from "./osm.ts";
import { boxCentre, distanceToRing, grownRect, inRect, orientedBox, pointInPolygon, RectGrid, ringArea, ringCentroid, type Point, type Polygon } from "./geometry.ts";
import { groundInside, groundSamples } from "./platforms.ts";

export interface Pitch {
  osm: string;
  /** sport=* in lower case, its values in their order (soccer, tennis, basketball, ...); empty when not tagged */
  sports: string[];
  /** surface=*, when OSM tells */
  surface?: string;
  /** The middle of the box it fills, meters east and north of the origin */
  point: Point;
  /** The direction of the box's long side, radians counter-clockwise from east, 0 .. pi */
  angle: number;
  /** The box's length and width (m) */
  length: number;
  width: number;
  /** Its area's top, when it is level (m above sea level) */
  top?: number;
  /** Floodlit, by its own tags or a floodlit outline's beside it (a stadium's stands) */
  floodlit?: true;
}

/** A pitch as parsed (osm.ts), before it gets its box */
export interface PitchOutline {
  osm: string;
  sports: string[];
  surface?: string;
  /** Tagged as indoors or covered */
  indoor: boolean;
  /** Tagged floodlit (floodlit=* or floodlight=*) */
  floodlit?: true;
  polygon: Polygon;
}

/** Areas of these kinds are level when they can be */
const LEVEL_KINDS = new Set<AreaKind>(["pitch", "paved"]);
/** An area is level when all but the highest and lowest OUTLIER_SHARE of its ground's heights lie within this (m) */
const LEVEL_WITHIN_M = 0.6;
const OUTLIER_SHARE = 0.05;
/** A pitch is a rectangle when its outline fills this share of its box */
const RECTANGLE_SHARE = 0.85;
/** A pitch shorter than this (m) is left out of the pitches */
const MIN_LENGTH_M = 4;
/** A floodlit outline (a stadium's stands) lights the pitches whose middle is this near it (m) */
const FLOODLIT_REACH_M = 60;

/** A paved area on a slope is a plane no steeper than this (rise over run) */
const MAX_PLANE_GRADE = 0.08;

/** Sets `top` on the pitches and paved areas that are level. Returns how many got one. */
export function setLevelTops(areas: Area[], heightAt: (e: number, n: number) => number | undefined): number {
  let count = 0;
  for (const area of areas) {
    if (!LEVEL_KINDS.has(area.kind)) {
      continue;
    }
    const heights = groundInside(area.polygon, heightAt);
    if (heights.length === 0) {
      continue;
    }
    const cut = Math.floor(heights.length * OUTLIER_SHARE);
    if (heights[heights.length - 1 - cut] - heights[cut] <= LEVEL_WITHIN_M) {
      area.top = heights[Math.floor(heights.length / 2)];
      count++;
    }
  }
  return count;
}

/**
 * Gives the paved areas on a slope, not level (setLevelTops first), the plane fitted to their ground, where the ground
 * lies near it as a level one's lies near its top (but for OUTLIER_SHARE of it within LEVEL_WITHIN_M) and it is no
 * steeper than MAX_PLANE_GRADE: a square sloping evenly, not one in terraces or on a hill; but those `left` as they are
 * (byTunnelsOrBridges). Returns how many got one.
 */
export function setPlanes(areas: Area[], heightAt: (e: number, n: number) => number | undefined, left: ReadonlySet<Area> = new Set()): number {
  let count = 0;
  for (const area of areas) {
    if (area.kind !== "paved" || area.top !== undefined || left.has(area)) {
      continue;
    }
    const plane = fittedPlane(groundSamples(area.polygon, heightAt));
    if (!plane || Math.hypot(...plane.grade) > MAX_PLANE_GRADE) {
      continue;
    }
    const off = plane.offsets.sort((a, b) => a - b);
    const cut = Math.floor(off.length * OUTLIER_SHARE);
    if (off[off.length - 1 - cut] - off[cut] <= LEVEL_WITHIN_M) {
      // through the median of the ground's offsets from it, as a level area's top is the ground's median
      area.plane = { at: plane.at, top: plane.top + off[Math.floor(off.length / 2)], grade: plane.grade };
      count++;
    }
  }
  return count;
}

/** The least squares plane through points with heights, and each one's height over it; undefined for too few */
function fittedPlane(samples: [Point, number][]): { at: Point; top: number; grade: Point; offsets: number[] } | undefined {
  if (samples.length < 3) {
    return undefined;
  }
  const [me, mn, mh] = [0, 1, 2].map((k) => samples.reduce((sum, [p, h]) => sum + (k < 2 ? p[k] : h), 0) / samples.length);
  let ee = 0;
  let nn = 0;
  let en = 0;
  let eh = 0;
  let nh = 0;
  for (const [[e, n], h] of samples) {
    const [de, dn, dh] = [e - me, n - mn, h - mh];
    ee += de * de;
    nn += dn * dn;
    en += de * dn;
    eh += de * dh;
    nh += dn * dh;
  }
  const det = ee * nn - en * en;
  if (Math.abs(det) < 1e-9) {
    return undefined;
  }
  const grade: Point = [(eh * nn - nh * en) / det, (nh * ee - eh * en) / det];
  const offsets = samples.map(([[e, n], h]) => h - mh - grade[0] * (e - me) - grade[1] * (n - mn));
  return { at: [me, mn], top: mh, grade, offsets };
}

/**
 * The pitches of the outlines outdoors (not tagged so, nor with their middle in a building) that are rectangles, each
 * with its area's top (setLevelTops first).
 */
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
  // a floodlit outline lights a pitch within FLOODLIT_REACH_M of it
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
