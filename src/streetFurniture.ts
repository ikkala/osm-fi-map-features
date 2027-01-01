import { dedupe, distanceToRing, grownRect, inRect, pointInRing, type Point } from "./geometry.ts";
import { counterClockwiseFromEastDeg } from "./landmarks.ts";
import { barrier, bounds, isClosed, meters, truthy, unionQuery, type Barrier, type Building, type GeoBox, type OverpassResponse, type Road } from "./osm.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { lower } from "./seamarks.ts";
import { firstOf } from "./sequences.ts";
import { barrierWays } from "./streets.ts";

export type StreetFurnitureKind =
  | "bench"
  | "waste_basket"
  | "recycling"
  | "post_box"
  | "street_cabinet"
  | "bollard"
  | "block"
  | "lift_gate"
  | "swing_gate"
  | "information"
  | "picnic_table"
  | "fitness_station"
  | "bus_stop";

/** An optional field without a comment on when it is missing is missing where OSM does not tell it */
export interface StreetFurniture {
  /** OSM element, e.g. "n123" */
  osm: string;
  kind: StreetFurnitureKind;
  /** Meters east and north of the origin */
  point: Point;
  /**
   * Its own kind in lower case: a bollard's bollard=* (rising, removable, flexible, ...), a street
   * cabinet's street_cabinet=* (power, telecom, ...), an information board's information=* (board, map), a fitness
   * station's fitness_station=*
   */
  type?: string;
  /** Degrees counter-clockwise from east */
  facing?: number;
  /** Of a barrier on a way: the way's direction there, degrees counter-clockwise from east */
  along?: number;
  /** Of a barrier on a way, in meters */
  wayWidth?: number;
  /** On a bridge: the deck's height it stands on, meters above sea level */
  base?: number;
  name?: string;
  /** A bus stop's number */
  ref?: string;
  operator?: string;
  /** material=* in lower case (wood, metal, stone, concrete, plastic, ...) */
  material?: string;
  /** #rrggbb or a name, as tagged */
  colour?: string;
  /** Meters */
  height?: number;
  backrest?: boolean;
  /** A bus stop's, as are bench and bin */
  shelter?: boolean;
  bench?: boolean;
  bin?: boolean;
  /** A bus stop's shelter is mapped as a way of its own: a building with shelter "public_transport" */
  shelterMapped?: true;
}

const KINDS: [key: string, value: string, kind: StreetFurnitureKind][] = [
  ["amenity", "bench", "bench"],
  ["amenity", "waste_basket", "waste_basket"],
  ["amenity", "recycling", "recycling"],
  ["amenity", "post_box", "post_box"],
  ["man_made", "street_cabinet", "street_cabinet"],
  ["barrier", "bollard", "bollard"],
  ["barrier", "block", "block"],
  ["barrier", "lift_gate", "lift_gate"],
  ["barrier", "swing_gate", "swing_gate"],
  ["tourism", "information", "information"],
  ["leisure", "picnic_table", "picnic_table"],
  ["leisure", "fitness_station", "fitness_station"],
  ["highway", "bus_stop", "bus_stop"],
];
const ACROSS_WAYS = new Set<StreetFurnitureKind>(["bollard", "block", "lift_gate", "swing_gate"]);
const TYPE_KEYS: Partial<Record<StreetFurnitureKind, string>> = {
  bollard: "bollard",
  street_cabinet: "street_cabinet",
  information: "information",
  fitness_station: "fitness_station",
};
const SHELTER_REACH_M = 8;

export function streetFurnitureQuery(box: GeoBox): string {
  const values = (key: string) => KINDS.filter(([k]) => k === key).map(([, value]) => value);
  return unionQuery(box, 90, [
    `node["amenity"~"^(${values("amenity").filter((v) => v !== "recycling").join("|")})$"]`,
    "node[amenity=recycling][recycling_type=container]",
    "node[man_made=street_cabinet]",
    `node["barrier"~"^(${values("barrier").join("|")})$"]`,
    "node[tourism=information][information~\"^(board|map)$\"]",
    `node["leisure"~"^(${values("leisure").join("|")})$"]`,
    "node[highway=bus_stop]",
    "way[barrier=guard_rail]",
  ]);
}

export function parseStreetFurniture(elements: OverpassResponse["elements"], origin: GeoPoint): { furniture: StreetFurniture[]; guardRails: Barrier[] } {
  const toPoint = latLonMeters(origin);
  const furniture: StreetFurniture[] = [];
  const guardRails: Barrier[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (element.type === "way" && tags.barrier === "guard_rail" && element.geometry) {
      const points = dedupe(element.geometry.map(toPoint));
      if (points.length >= 2) {
        guardRails.push(barrier(`w${element.id}`, "guard_rail", tags, isClosed(element.geometry) ? [...points, firstOf(points)] : points));
      }
      continue;
    }
    const kind = KINDS.find(([key, value]) => tags[key] === value)?.[2];
    if (element.type !== "node" || element.lat === undefined || element.lon === undefined || !kind || !wanted(kind, tags)) {
      continue;
    }
    const typeKey = TYPE_KEYS[kind];
    const facing = counterClockwiseFromEastDeg(tags.direction);
    const height = meters(tags.height);
    furniture.push({
      osm: `n${element.id}`,
      kind,
      point: toPoint({ lat: element.lat, lon: element.lon }),
      ...truthy({ type: typeKey && lower(tags[typeKey]) }),
      ...(facing !== undefined && { facing }),
      ...truthy({ name: tags.name?.trim(), ref: tags.ref?.trim(), operator: tags.operator?.trim(), material: lower(tags.material), colour: tags.colour?.trim() }),
      ...(height !== undefined && height > 0 && { height }),
      ...yesNo({ backrest: tags.backrest }),
      ...(kind === "bus_stop" && yesNo({ shelter: tags.shelter, bench: tags.bench, bin: tags.bin })),
    });
  }
  return { furniture, guardRails };
}

function wanted(kind: StreetFurnitureKind, tags: Record<string, string>): boolean {
  if (kind === "recycling") {
    return tags.recycling_type === "container";
  }
  return kind !== "information" || tags.information === "board" || tags.information === "map";
}

function yesNo<K extends string>(fields: Record<K, string | undefined>): Partial<Record<K, boolean>> {
  const result: Partial<Record<K, boolean>> = {};
  for (const key in fields) {
    const value = fields[key];
    if (value === "yes" || value === "no") {
      result[key] = value === "yes";
    }
  }
  return result;
}

/** Run after the ways' lines are simplified */
export function placeStreetFurniture(furniture: StreetFurniture[], roads: Road[], buildings: Building[]): { onWays: number; sheltered: number } {
  const onWay = barrierWays(roads);
  const shelters = buildings
    .filter((b) => b.shelter === "public_transport")
    .map((b) => ({ ring: b.polygon.outer, box: grownRect(bounds(b.polygon.outer), SHELTER_REACH_M) }));
  const counts = { onWays: 0, sheltered: 0 };
  for (const item of furniture) {
    const way = ACROSS_WAYS.has(item.kind) ? onWay(item.point) : undefined;
    if (way) {
      Object.assign(item, { along: way.along, wayWidth: way.width, ...(way.base !== undefined && { base: way.base }) });
      counts.onWays++;
    }
    const p = item.point;
    if (item.kind === "bus_stop" && shelters.some(({ ring, box }) => inRect(p, box) && (pointInRing(p, ring) || distanceToRing(p, ring) <= SHELTER_REACH_M))) {
      item.shelterMapped = true;
      counts.sheltered++;
    }
  }
  return counts;
}
