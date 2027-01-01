import { ringArea, ringCentroid, type Point, type Ring } from "./geometry.ts";
import { shapeOf, unionQuery, type GeoBox, type OverpassResponse } from "./osm.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { firstOf, lastOf } from "./sequences.ts";

export interface BicycleParking {
  /** OSM element, e.g. "n123" */
  osm: string;
  /** An area's middle */
  point: Point;
  /** An area's, counterclockwise */
  outline?: Ring;
  /** bicycle_parking=*: stands, wall_loops, rack, shed, building, ... */
  kind?: string;
  capacity?: number;
  /** covered=yes, or a shed or building of its own */
  covered?: boolean;
  /** access=* when not for everyone (private, customers, ...) */
  access?: string;
  /** level=* when not 0, the ground floor */
  level?: number;
  /** layer=* when not 0: 1 or more on a bridge */
  layer?: number;
  /** The height of the bridge deck it stands on */
  base?: number;
}

export function bicycleParkingQuery(box: GeoBox): string {
  return unionQuery(box, 60, ["node[amenity=bicycle_parking]", "way[amenity=bicycle_parking]"]);
}

const PUBLIC_ACCESS = new Set(["yes", "public", "permissive"]);
const ROOFED = new Set(["shed", "building", "lockers"]);

export function parseBicycleParking(elements: OverpassResponse["elements"], origin: GeoPoint): BicycleParking[] {
  const toPoint = latLonMeters(origin);
  const result: BicycleParking[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (tags.amenity !== "bicycle_parking") {
      continue;
    }
    const kind = tags.bicycle_parking?.trim().toLowerCase();
    const capacity = /^[0-9]+$/.test(tags.capacity ?? "") ? Number(tags.capacity) : undefined;
    const access = tags.access?.trim().toLowerCase();
    const level = Number.parseFloat(tags.level ?? "");
    const layer = Number.parseInt(tags.layer ?? "", 10);
    const details = {
      ...(kind && { kind }),
      ...(capacity !== undefined && capacity > 0 && { capacity }),
      ...((tags.covered === "yes" || (kind !== undefined && ROOFED.has(kind))) && { covered: true }),
      ...(access && !PUBLIC_ACCESS.has(access) && { access }),
      ...(Number.isFinite(level) && level !== 0 && { level }),
      ...(Number.isFinite(layer) && layer !== 0 && { layer }),
    };
    const shape = shapeOf(element, toPoint);
    if (shape?.closed) {
      const outline = ringArea(shape.points) > 0 ? shape.points : [...shape.points].reverse();
      result.push({ osm: shape.osm, point: ringCentroid(outline), outline, ...details });
    } else if (shape) {
      // a row of stands drawn as a line
      const [a, b] = [firstOf(shape.points), lastOf(shape.points)];
      result.push({ osm: shape.osm, point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ...details });
    }
  }
  return result;
}
