// What stands along streets and paths, from a query of its own: benches, bins, recycling containers, post boxes,
// street cabinets, bollards and blocks, lift and swing gates, information boards, picnic tables, fitness stations and
// bus stops, each a node with the tags that tell its look. A barrier on a way (a vertex of a highway) gets the way's
// direction there, so that a lift gate's arm lies across it; a bus stop tells whether its shelter is mapped as a way
// of its own, which is among the buildings. Guard rails come with the same query and join the fences and walls.
import { dedupe, distanceToRing, grownRect, inRect, pointInRing, type Point } from "./geometry.ts";
import { degreesOf } from "./landmarks.ts";
import { barrier, bounds, isClosed, meters, truthy, unionQuery, type Barrier, type Building, type GeoBox, type OverpassResponse, type Road } from "./osm.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { lower } from "./seamarks.ts";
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

export interface StreetFurniture {
  /** OSM element, e.g. "n123" */
  osm: string;
  kind: StreetFurnitureKind;
  /** Meters east and north of the origin */
  point: Point;
  /**
   * Its own kind in lower case, when OSM tells: a bollard's bollard=* (rising, removable, flexible, ...), a street
   * cabinet's street_cabinet=* (power, telecom, ...), an information board's information=* (board, map), a fitness
   * station's fitness_station=*
   */
  type?: string;
  /** The way it faces (direction=*), degrees counter-clockwise from east, when OSM tells */
  facing?: number;
  /** A barrier on a way: the way's direction there, degrees counter-clockwise from east, along its line */
  along?: number;
  /** A barrier on a way: the way's width (m) there */
  wayWidth?: number;
  /** On a bridge: the deck's height (m above sea level) it stands on */
  base?: number;
  name?: string;
  /** ref=*: a bus stop's number, when OSM tells */
  ref?: string;
  /** operator=*, e.g. who empties a post box or a recycling container, when OSM tells */
  operator?: string;
  /** material=* in lower case (wood, metal, stone, concrete, plastic, ...), when OSM tells */
  material?: string;
  /** colour=* as tagged (#rrggbb or a name) */
  colour?: string;
  /** Meters, when OSM tells */
  height?: number;
  /** A bench's backrest=yes or no, when OSM tells */
  backrest?: boolean;
  /** A bus stop's shelter=*, bench=* and bin=*, yes or no, when OSM tells */
  shelter?: boolean;
  bench?: boolean;
  bin?: boolean;
  /** A bus stop whose shelter is mapped as a way of its own, within SHELTER_REACH_M: a building with shelter "public_transport" */
  shelterMapped?: true;
}

/** The tag that makes a node each kind of street furniture */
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
/** The kinds that stand across the way they are on */
const ON_WAYS = new Set<StreetFurnitureKind>(["bollard", "block", "lift_gate", "swing_gate"]);
/** The key telling each kind's own kind (StreetFurniture.type) */
const TYPE_KEYS: Partial<Record<StreetFurnitureKind, string>> = {
  bollard: "bollard",
  street_cabinet: "street_cabinet",
  information: "information",
  fitness_station: "fitness_station",
};
/** A bus stop's shelter mapped this close (m) to it is its own */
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

/** The street furniture and guard rails of an Overpass response ("out geom"), in meters around origin */
export function parseStreetFurniture(elements: OverpassResponse["elements"], origin: GeoPoint): { furniture: StreetFurniture[]; guardRails: Barrier[] } {
  const toPoint = latLonMeters(origin);
  const furniture: StreetFurniture[] = [];
  const guardRails: Barrier[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (element.type === "way" && tags.barrier === "guard_rail" && element.geometry) {
      const points = dedupe(element.geometry.map(toPoint));
      if (points.length >= 2) {
        guardRails.push(barrier(`w${element.id}`, "guard_rail", tags, isClosed(element.geometry) ? [...points, points[0]] : points));
      }
      continue;
    }
    const kind = KINDS.find(([key, value]) => tags[key] === value)?.[2];
    if (element.type !== "node" || element.lat === undefined || element.lon === undefined || !kind || !wanted(kind, tags)) {
      continue;
    }
    const typeKey = TYPE_KEYS[kind];
    const facing = degreesOf(tags.direction);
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

/** The fields tagged yes or no, as booleans */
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

/**
 * Puts the barriers among the street furniture on the ways they stand on (along, wayWidth, base) and tells the bus
 * stops whose shelters are mapped. After the ways' lines are simplified.
 */
export function placeStreetFurniture(furniture: StreetFurniture[], roads: Road[], buildings: Building[]): { onWays: number; sheltered: number } {
  const onWay = barrierWays(roads);
  const shelters = buildings
    .filter((b) => b.shelter === "public_transport")
    .map((b) => ({ ring: b.polygon.outer, box: grownRect(bounds(b.polygon.outer), SHELTER_REACH_M) }));
  const counts = { onWays: 0, sheltered: 0 };
  for (const item of furniture) {
    const way = ON_WAYS.has(item.kind) ? onWay(item.point) : undefined;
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
