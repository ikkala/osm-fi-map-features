// A user's place matched to the map's streets and waters is a Derivative Database under the ODbL (see the README's
// Licences).
import { distanceToRing, nearestOnLine, pointInRing, type Point } from "./geometry.ts";
import type { Area, Road } from "./osm.ts";
import { firstOf, itemAt, lastOf } from "./sequences.ts";

export type Compass = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

/** An end of a street or a stretch of a lake's shore: "the east end", "the southwest shore" */
export interface FeaturePart {
  kind: "end" | "shore";
  direction: Compass;
  point: Point;
}

export interface FeatureMatch<T> {
  /** Those of the given roads or areas that make up the street or the lake */
  pieces: T[];
  /** None for a short street or a small lake */
  parts: FeaturePart[];
}

export type PartRoad = Pick<Road, "line"> & Partial<Pick<Road, "name">>;
/** The pieces of a large area, cut apart, share osm */
export type PartArea = Pick<Area, "kind" | "polygon"> & Partial<Pick<Area, "osm" | "flowing">>;

const STREET_MATCH_M = 50;
/** Across a roundabout, between carriageways */
const STREET_JOIN_M = 60;
const MIN_STREET_WITH_PARTS_M = 200;
const LAKE_MATCH_M = 50;
const MIN_LAKE_WITH_PARTS_M = 150;
const SHORES_APART_M = 100;

/** The main directions first, so that a lake's north tip is its north shore rather than its northeast one */
const SHORE_ORDER: Compass[] = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
const COUNTER_CLOCKWISE: Compass[] = ["e", "ne", "n", "nw", "w", "sw", "s", "se"];

export function compassOf(east: number, north: number): Compass {
  const eighths = Math.round(Math.atan2(north, east) / (Math.PI / 4));
  return itemAt(COUNTER_CLOCKWISE, ((eighths % 8) + 8) % 8);
}

export function streetNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();
}

/** The street of the name that passes near the point, and its two ends, its points farthest apart */
export function streetParts<T extends PartRoad>(roads: T[], name: string, near: Point): FeatureMatch<T> | undefined {
  const key = streetNameKey(name);
  const named = roads.filter((road) => road.name !== undefined && road.line.length > 1 && streetNameKey(road.name) === key);
  const pieces = named.filter((road) => nearestOnLine(road.line, near).distance <= STREET_MATCH_M);
  if (pieces.length === 0) {
    return undefined;
  }
  const joined = (a: PartRoad, b: PartRoad) =>
    [firstOf(a.line), lastOf(a.line)].some((p) => nearestOnLine(b.line, p).distance <= STREET_JOIN_M) ||
    [firstOf(b.line), lastOf(b.line)].some((p) => nearestOnLine(a.line, p).distance <= STREET_JOIN_M);
  const left = new Set(named.filter((road) => !pieces.includes(road)));
  for (const piece of pieces) {
    for (const road of left) {
      if (joined(piece, road)) {
        pieces.push(road);
        left.delete(road);
      }
    }
  }
  const [a, b] = farthestApart(pieces.flatMap((road) => road.line));
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) < MIN_STREET_WITH_PARTS_M) {
    return { pieces, parts: [] };
  }
  return {
    pieces,
    parts: [
      { kind: "end", direction: compassOf(a[0] - b[0], a[1] - b[1]), point: a },
      { kind: "end", direction: compassOf(b[0] - a[0], b[1] - a[1]), point: b },
    ],
  };
}

/**
 * The lake or pond the point is in or beside, and its shores: its outline's farthest point in each direction, without
 * those near another shore
 */
export function lakeParts<T extends PartArea>(areas: T[], near: Point): FeatureMatch<T> | undefined {
  const still = areas.filter((area) => area.kind === "water" && area.flowing !== true && area.polygon.outer.length > 2);
  const inside = still.find((area) => pointInRing(near, area.polygon.outer));
  let found = inside;
  if (!found) {
    let best = LAKE_MATCH_M;
    for (const area of still) {
      const distance = distanceToRing(near, area.polygon.outer);
      if (distance <= best) {
        best = distance;
        found = area;
      }
    }
  }
  if (!found) {
    return undefined;
  }
  const lake = found;
  const pieces = lake.osm === undefined ? [lake] : still.filter((area) => area.osm === lake.osm);
  const points = pieces.flatMap((area) => area.polygon.outer);
  const farthest = (direction: Compass): Point => {
    const angle = (COUNTER_CLOCKWISE.indexOf(direction) * Math.PI) / 4;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    return points.reduce((best, p) => (p[0] * dx + p[1] * dy > best[0] * dx + best[1] * dy ? p : best));
  };
  const shores: FeaturePart[] = [];
  for (const direction of SHORE_ORDER) {
    const point = farthest(direction);
    if (!shores.some((shore) => Math.hypot(shore.point[0] - point[0], shore.point[1] - point[1]) < SHORES_APART_M)) {
      shores.push({ kind: "shore", direction, point });
    }
  }
  const [a, b] = farthestApart(shores.map((shore) => shore.point));
  return { pieces, parts: Math.hypot(a[0] - b[0], a[1] - b[1]) < MIN_LAKE_WITH_PARTS_M ? [] : shores };
}

function farthestApart(points: Point[]): [Point, Point] {
  let best: [Point, Point] = [firstOf(points), firstOf(points)];
  let most = 0;
  for (const [i, a] of points.entries()) {
    for (let j = i + 1; j < points.length; j++) {
      const b = itemAt(points, j);
      const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
      if (d > most) {
        most = d;
        best = [a, b];
      }
    }
  }
  return best;
}
