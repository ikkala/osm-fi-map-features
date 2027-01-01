import { storeyHeight } from "./ages.ts";
import { builtBefore } from "./startDates.ts";
import { fetchWfs, type CacheOptions } from "./cache.ts";
import { inRect, orientedBox, pointInPolygon, RectGrid, ringArea, type Point, type Polygon, type Rect } from "./geometry.ts";
import { field, items, optionalNumber, optionalString } from "./json.ts";
import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { bounds, GUESS_MIN_FILL, roofDegrees, type Building, type GeoBox } from "./osm.ts";
import type { GeoPoint } from "./projection.ts";
import { itemAt } from "./sequences.ts";

/** A WFS layer of 3D building parts */
export interface RoofTopSource {
  /** Starts the cache keys */
  name: string;
  /** For logs and error messages */
  title: string;
  url: string;
  layer: string;
  /** The layer's geometry property */
  geometry: string;
  /** What a map with its heights must credit */
  attribution: string;
  /** Around the area the layer covers, so that it is not asked for maps elsewhere */
  covers: GeoBox;
  /** Asks for up to this many features; without it the server decides */
  count?: number;
}

export const TAMPERE_ROOF_TOPS: RoofTopSource = {
  name: "tampere-roof-tops",
  title: "Tampere 3D building parts",
  url: "https://geodata.tampere.fi/geoserver/wfs",
  layer: "julkinen:mml_rakennusten_osat_3d_polygon_kaytossa",
  geometry: "geom",
  attribution: "3D building parts © City of Tampere (CC BY 4.0)",
  covers: { south: 61.35, west: 23.45, north: 61.9, east: 24.25 },
  count: 200000,
};

/** A map uses those whose area it reaches into */
export const ROOF_TOP_SOURCES: RoofTopSource[] = [TAMPERE_ROOF_TOPS];

export interface RoofTopPart {
  outer: GeoPoint[];
  holes: GeoPoint[][];
  /** The roof's highest point, m above sea level */
  top: number;
}

export interface MeasuredPart {
  polygon: Polygon;
  /** m above sea level */
  top: number;
}

/** The layer's kattokorkeus is the roof's top, suhdemaanpintaan whether the part is on, over or under the ground */
export function parseRoofTops(response: unknown): RoofTopPart[] {
  const result: RoofTopPart[] = [];
  const ring = (value: unknown): GeoPoint[] =>
    items(value).flatMap((point) => {
      const [longitude, latitude] = items(point).map(optionalNumber);
      return longitude === undefined || latitude === undefined ? [] : [{ latitude, longitude }];
    });
  for (const feature of items(field(response, "features"))) {
    const top = optionalNumber(field(feature, "properties", "kattokorkeus"));
    if (top === undefined || optionalString(field(feature, "properties", "suhdemaanpintaan")) === "Pinnan alla") {
      continue;
    }
    const type = field(feature, "geometry", "type");
    const coordinates = items(field(feature, "geometry", "coordinates"));
    const polygons = type === "Polygon" ? [coordinates] : type === "MultiPolygon" ? coordinates.map(items) : [];
    for (const rings of polygons) {
      const [outer, ...holes] = rings.map(ring);
      if (outer && outer.length >= 3) {
        result.push({ outer, holes: holes.filter((hole) => hole.length >= 3), top });
      }
    }
  }
  return result;
}

export async function fetchRoofTops(source: RoofTopSource, box: GeoBox, options: CacheOptions): Promise<{ parts: RoofTopPart[]; cached: boolean }> {
  const { json, cached } = await fetchWfs(source, box, options, `${source.geometry},kattokorkeus,suhdemaanpintaan`);
  return { parts: parseRoofTops(json), cached };
}

const SAMPLE_M = 1;
const MIN_SAMPLES = 100;
const MIN_COVER = 0.5;
/** A top too low for storeys of this is a lower wing's */
const MIN_STOREY_M = 2.7;
export const MIN_FITTING_SHARE = 0.1;
const MIN_TOP_M = 2;
const MAX_PITCH_RAD = (50 * Math.PI) / 180;
/** A top further over the steepest roof is another building's */
const SLACK_M = 3;
/** A top further over the laser scanning's roof stands on a small part of it: a chimney, a lantern */
const OVER_ROOF_M = 1;
const CELL_M = 50;

export interface RoofTopMatch {
  heights: number;
  /** Of the heights, those with a new hipped roof */
  roofs: number;
  /** Of the heights, those brought down to the laser scanning's roof */
  lowered: number;
  uncovered: number;
  rejected: number;
}

export function measurable(b: Building): b is Building & { base: number } {
  return !(b.part || b.hasParts || b.base === undefined || b.special || b.shelter !== undefined || b.lattice || b.minHeight > 0);
}

export function lowestTopOverBaseM(b: Building): number {
  return Math.max(MIN_TOP_M, (b.levels ?? 0) * MIN_STOREY_M);
}

/** laserRoof: m above sea level, undefined where not measured */
export function applyRoofTops(buildings: Building[], parts: MeasuredPart[], laserRoof?: (b: Building) => number | undefined): RoofTopMatch {
  const highestTop = highestTopIndex(parts);
  const result: RoofTopMatch = { heights: 0, roofs: 0, lowered: 0, uncovered: 0, rejected: 0 };
  for (const b of buildings) {
    if (!measurable(b)) {
      continue;
    }
    const base = b.base;
    const { tops, samples } = sampleTops(b.polygon, highestTop);
    if (samples === 0 || tops.length < MIN_COVER * samples) {
      result.uncovered++;
      continue;
    }
    const lowest = lowestTopOverBaseM(b);
    const fitting = tops.map((t) => t - base).filter((t) => t >= lowest);
    if (fitting.length < MIN_FITTING_SHARE * samples) {
      result.rejected++;
      continue;
    }
    const box = orientedBox(b.polygon.outer);
    const maxRise = (box.width / 2) * Math.tan(MAX_PITCH_RAD);
    const old = builtBefore(b, FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.pitchedRoofsBefore) === true;
    const rectangular = b.polygon.holes.length === 0 && Math.abs(ringArea(b.polygon.outer)) >= GUESS_MIN_FILL * box.length * box.width;
    const riseOf = (top: number) => (b.levels === undefined ? undefined : top - b.levels * storeyHeight(b));
    const pitched = (rise: number | undefined): rise is number => rise !== undefined && rise > FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.flatRoofRiseM && !b.roofShape;
    const roofHeightTagged = b.roofShape !== undefined && !b.roofHeightEstimated;
    const highestRise = roofHeightTagged ? Math.max(maxRise, b.roofHeight ?? 0) : maxRise;
    // a later building's top this far over its storeys is mostly a machine room's, on a flat roof
    const rejects = (rise: number | undefined) =>
      b.roofShape
        ? rise !== undefined && rise > highestRise + SLACK_M
        : pitched(rise) && (!b.roofShapeEstimated || !old || !rectangular || rise > maxRise + SLACK_M);
    const roof = laserRoof?.(b);
    const lowered = roof !== undefined && b.levels !== undefined && roof - base >= lowest && median(fitting) > roof - base + OVER_ROOF_M;
    const top = lowered ? roof - base : median(fitting);
    const rise = riseOf(top);
    if (rejects(roofHeightTagged ? rise : riseOf(median(fitting)))) {
      result.rejected++;
      continue;
    }
    if (b.roofShape && b.roofHeightEstimated) {
      // the storeys tell the eaves too roughly to make a guessed roof lower
      b.roofHeight = Math.min(Math.max(b.roofHeight ?? 0, Math.min(rise ?? 0, maxRise)), top / 2);
    } else if (pitched(rise)) {
      b.roofShape = "hipped";
      b.roofAngle = roofDegrees(box.angle);
      b.roofHeight = Math.min(rise, maxRise);
      b.roofHeightEstimated = true;
      result.roofs++;
    }
    if (b.roofHeight !== undefined) {
      b.roofHeight = Math.min(b.roofHeight, top);
    }
    // OSM's height gives way too: it is mostly a rule of thumb from the storeys
    b.height = top;
    delete b.heightEstimated;
    delete b.heightFromLevels;
    delete b.heightByType;
    result.heights++;
    if (lowered) {
      result.lowered++;
    }
  }
  return result;
}

export function partGrid(parts: MeasuredPart[]): RectGrid<{ part: MeasuredPart; box: Rect }> {
  const cells = new RectGrid<{ part: MeasuredPart; box: Rect }>(CELL_M);
  for (const part of parts) {
    const box = bounds(part.polygon.outer);
    cells.add(box, { part, box });
  }
  return cells;
}

function highestTopIndex(parts: MeasuredPart[]): (p: Point) => number | undefined {
  const cells = partGrid(parts);
  return (p) => {
    let highest: number | undefined;
    for (const { part, box } of cells.at(p)) {
      if (inRect(p, box) && (highest === undefined || part.top > highest) && pointInPolygon(p, part.polygon)) {
        highest = part.top;
      }
    }
    return highest;
  };
}

function sampleTops(polygon: Polygon, highestTop: (p: Point) => number | undefined): { tops: number[]; samples: number } {
  const step = Math.min(SAMPLE_M, Math.sqrt(Math.abs(ringArea(polygon.outer)) / MIN_SAMPLES));
  const box = bounds(polygon.outer);
  const tops: number[] = [];
  let samples = 0;
  if (!(step > 0)) {
    return { tops, samples };
  }
  for (let x = box.minX + step / 2; x < box.maxX; x += step) {
    for (let y = box.minY + step / 2; y < box.maxY; y += step) {
      if (pointInPolygon([x, y], polygon)) {
        samples++;
        const top = highestTop([x, y]);
        if (top !== undefined) {
          tops.push(top);
        }
      }
    }
  }
  return { tops, samples };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return itemAt(sorted, Math.floor(sorted.length / 2));
}
