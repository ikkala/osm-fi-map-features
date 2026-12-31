// What stands in the landscape apart from buildings and ways. An optional field without a comment on when it is missing
// is missing where OSM does not tell it.
import {
  dedupe,
  distanceToSegment,
  grownRect,
  halfwayAlong,
  nearestPlace,
  pointInPolygon,
  polygonArea,
  ringArea,
  ringCentroid,
  segmentGrid,
  type Point,
  type Polygon,
  type Ring,
} from "./geometry.ts";
import { bounds, COMPASS, meters, multipolygons, truthy, unionQuery, type GeoBox, type OsmElement, type OverpassResponse, type Rail, type Road } from "./osm.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { COURSE_KINDS, RIDE_KINDS, setCourseHeights, type Ride } from "./rides.ts";
import { outOfTunnelsAndSpans } from "./profile.ts";
import { lower, parseSeamark, type Seamark } from "./seamarks.ts";
import { RAIL_WIDTH_M, WALKWAYS } from "./ways.ts";
import { FAIRWAY_SELECTORS } from "./waterRoutes.ts";

export type LandmarkKind = "flagpole" | "mast" | "tower" | "stone" | "fountain" | "artwork" | "memorial" | "power_tower" | "power_pole";

export interface Landmark {
  osm: string;
  kind: LandmarkKind;
  /**
   * Its own kind in lower case: a mast's or tower's tower:type (communication, lighting, ...), an
   * artwork's artwork_type (statue, sculpture, bust, ...), a memorial's memorial=* (stele, plaque, war_memorial, ...)
   * or monument (historic=monument), a fountain's fountain=*, a flagpole's flag:type,
   * a power tower's or pole's design=*
   */
  type?: string;
  /** Meters east and north of the origin: the node, or the middle of the way */
  point: Point;
  /** A closed way's, counter-clockwise */
  outline?: Ring;
  name?: string;
  /** Meters */
  height?: number;
  /** material=* in lower case */
  material?: string;
  /** A mast's or tower's tower:construction (lattice, freestanding, guyed_tube, ...) */
  construction?: string;
  /** Degrees counter-clockwise from east */
  facing?: number;
  wallMounted?: true;
  /** On a bridge: its deck's height there, meters above sea level */
  base?: number;
}

export interface Pier {
  osm: string;
  name?: string;
  /** An open way's line, `width` wide */
  line?: Point[];
  /** Meters: width=*, else the usual width of a pier */
  width?: number;
  /** A closed way's or a multipolygon's outer ring, counter-clockwise */
  outline?: Ring;
  /** Clockwise */
  holes?: Ring[];
  /** On pontoons, at the water's surface */
  floating?: boolean;
  /** Its deck's top over the water, in meters */
  height?: number;
  /** surface=*, else material=*, in lower case (wood, concrete, ...) */
  surface?: string;
  colour?: string;
  /** mooring=* in lower case (yes, no, guest, private, cruise, ...) */
  mooring?: string;
  /** The longest boat that moors there, in meters */
  mooringLength?: number;
  /** Missing where it is in none */
  harbour?: Harbour;
}

/** A marina (leisure=marina) or harbour (seamark:type=harbour) */
export interface Harbour {
  osm: string;
  name?: string;
  capacity?: number;
}

/** A mooring boom or a line of poles a boat is tied between (barrier=mooring) */
export interface Mooring {
  osm: string;
  line: Point[];
  /** material=* in lower case, the first of a list */
  material?: string;
}

/** Where boats are stored ashore (amenity=boat_storage), not a building */
export interface BoatStorage {
  osm: string;
  /** A closed way's or a multipolygon's outer ring, counter-clockwise */
  outline?: Ring;
  /** An open way's, the boats along it */
  line?: Point[];
  /** Clockwise */
  holes?: Ring[];
  name?: string;
  /** access=* in lower case (private, permit, ...) */
  access?: string;
  /** boat_storage=* in lower case, the kind of boats or of storage */
  type?: string;
  description?: string;
}

export interface Dam {
  osm: string;
  /** waterway=*: dam | weir | lock_gate */
  kind: string;
  name?: string;
  /** An open way's line, `width` wide */
  line?: Point[];
  width?: number;
  /** A closed way's, counter-clockwise */
  outline?: Ring;
  material?: string;
}

export interface PowerLine {
  osm: string;
  /** power=*: line | minor_line */
  kind: string;
  /** Volts, the highest of a list */
  voltage?: number;
  cables?: number;
  line: Point[];
}

export interface Piste {
  osm: string;
  /** piste:type=* in lower case: nordic | ice_skate | downhill | sled | ski_jump | ... */
  kind: string;
  /** piste:grooming=* in lower case (classic;skating, classic+skating, backcountry, ...) */
  grooming?: string;
  name?: string;
  line?: Point[];
  outline?: Ring;
  /** Meters */
  width?: number;
}

export interface Landmarks {
  seamarks: Seamark[];
  landmarks: Landmark[];
  piers: Pier[];
  dams: Dam[];
  rides: Ride[];
  powerLines: PowerLine[];
  pistes: Piste[];
  moorings: Mooring[];
  boatStorages: BoatStorage[];
}

/** Of a pier drawn as a line, where OSM does not tell */
export const PIER_WIDTH_M = 2;
/** Of a dam or weir drawn as a line, where OSM does not tell */
export const DAM_WIDTH_M = 3;
const NOT_PISTES = new Set(["construction", "proposed", "abandoned", "disused", "no"]);
const ROOM_M = 0.5;
const MAX_OFF_WAY_M = 6;
const OFF_WAY_STEP_M = 0.05;
/** A harbour mapped as a node takes in the piers this near it */
export const HARBOUR_REACH_M = 150;
/** They stand where their power line has its vertex */
const ON_LINES = new Set<LandmarkKind>(["power_tower", "power_pole"]);

export function landmarkQuery(box: GeoBox): string {
  const selectors = [
    'nwr[man_made~"^(lighthouse|mast|flagpole|pier)$"]',
    'node[man_made~"^(tower|communications_tower)$"]',
    'nwr["seamark:type"~"^(light|beacon_|buoy_)"]',
    'nwr[natural=stone]',
    "nwr[amenity=fountain]",
    "nwr[tourism=artwork]",
    'nwr[historic~"^(memorial|monument)$"]',
    'way[power~"^(line|minor_line)$"]',
    'node[power~"^(tower|pole)$"]',
    'way[waterway~"^(dam|weir|lock_gate)$"]',
    "nwr[attraction]",
    "way[roller_coaster=track]",
    'nwr["piste:type"]',
    "way[barrier=mooring]",
    "nwr[leisure=marina]",
    "nwr[amenity=boat_storage]",
    'nwr["seamark:type"=harbour]',
    ...FAIRWAY_SELECTORS,
  ];
  return unionQuery(box, 120, selectors);
}

export function parseLandmarks(elements: OverpassResponse["elements"], origin: GeoPoint): Landmarks {
  const toPoint = latLonMeters(origin);
  const result: Landmarks = { seamarks: [], landmarks: [], piers: [], dams: [], rides: [], powerLines: [], pistes: [], moorings: [], boatStorages: [] };
  const harbours: HarbourShape[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (tags.indoor === "yes") {
      continue;
    }
    for (const shape of shapesOf(element, tags, toPoint)) {
      if (tags.leisure === "marina" || lower(tags["seamark:type"]) === "harbour") {
        harbours.push(harbourShape(tags, shape));
      }
      if (element.type !== "relation" || tags.man_made === "pier" || tags.amenity === "boat_storage") {
        addElement(result, tags, shape);
      }
    }
  }
  for (const pier of result.piers) {
    const harbour = harbourOf(pier, harbours);
    if (harbour) {
      pier.harbour = harbour;
    }
  }
  setCourseHeights(result.rides);
  return result;
}

interface HarbourShape {
  harbour: Harbour;
  point: Point;
  polygon?: Polygon;
}

function harbourShape(tags: Record<string, string>, { osm, point, outline, holes }: Shape): HarbourShape {
  const name = tags.name?.trim() || tags["seamark:name"]?.trim();
  const capacity = /\d+/.exec(tags.capacity ?? "");
  return {
    harbour: { osm, ...(name && { name }), ...(capacity && { capacity: Number(capacity[0]) }) },
    point,
    ...(outline && { polygon: { outer: outline, holes: holes ?? [] } }),
  };
}

function harbourOf(pier: Pier, harbours: HarbourShape[]): Harbour | undefined {
  const points = pier.line ?? pier.outline ?? [];
  const path = pier.line ? points : [...points, ...points.slice(0, 1)];
  const distance = (p: Point) => Math.min(...path.slice(1).map((b, i) => distanceToSegment(p, path[i], b)));
  const around = harbours.flatMap(({ harbour, polygon }) =>
    polygon && (harbour.osm === pier.osm || points.some((p) => pointInPolygon(p, polygon))) ? [{ harbour, size: polygonArea(polygon) }] : [],
  );
  const near = harbours.flatMap(({ harbour, point, polygon }) => (polygon ? [] : [{ harbour, size: distance(point) }])).filter((h) => h.size <= HARBOUR_REACH_M);
  const [first] = (around.length > 0 ? around : near).sort((a, b) => a.size - b.size);
  return first?.harbour;
}

function shapesOf(element: OsmElement, tags: Record<string, string>, toPoint: (p: { lat: number; lon: number }) => Point): Shape[] {
  if (element.type === "node") {
    return element.lat !== undefined && element.lon !== undefined ? [{ osm: `n${element.id}`, point: toPoint({ lat: element.lat, lon: element.lon }) }] : [];
  }
  if (element.type === "way") {
    const shape = element.geometry && element.geometry.length >= 2 ? wayShape(`w${element.id}`, element.geometry.map(toPoint), tags) : undefined;
    return shape ? [shape] : [];
  }
  if (tags.type !== "multipolygon") {
    return [];
  }
  return multipolygons(element.members ?? [], toPoint).polygons.map(({ outer, holes }) => ({
    osm: `r${element.id}`,
    point: ringCentroid(outer),
    outline: outer,
    ...(holes.length > 0 && { holes }),
  }));
}

/**
 * OSM maps an artwork at a stop on the platform's edge by the street, and a road's width is often only guessed from its
 * kind: a landmark's node may be on the road
 */
export function moveLandmarksOffWays(landmarks: Landmark[], roads: Road[], rails: Rail[]): { moved: number; leftOut: number } {
  const free = new Set(landmarks.filter((l) => l.base === undefined && !l.outline && !ON_LINES.has(l.kind)));
  const ways = [
    ...roads.filter((r) => outOfTunnelsAndSpans(r) && !WALKWAYS.has(r.kind)).map((r) => ({ line: r.line, half: r.width / 2 })),
    ...rails.filter(outOfTunnelsAndSpans).map((r) => ({ line: r.line, half: RAIL_WIDTH_M / 2 })),
  ];
  if (free.size === 0 || ways.length === 0) {
    return { moved: 0, leftOut: 0 };
  }
  const over = bounds([...free].map((l) => l.point));
  const reach = MAX_OFF_WAY_M + ROOM_M;
  const grid = segmentGrid(ways, 25, grownRect(over, reach), ROOM_M);
  const clear = (p: Point) => (grid.at(p).every((s) => distanceToSegment(p, s.a, s.b) >= s.half + ROOM_M) ? p : undefined);
  let [moved, leftOut] = [0, 0];
  const kept = landmarks.filter((landmark) => {
    if (!free.has(landmark) || clear(landmark.point)) {
      return true;
    }
    const place = nearestPlace(landmark.point, MAX_OFF_WAY_M, OFF_WAY_STEP_M, clear);
    if (!place) {
      leftOut++;
      return false;
    }
    landmark.point = place;
    moved++;
    return true;
  });
  landmarks.splice(0, landmarks.length, ...kept);
  return { moved, leftOut };
}

interface Shape {
  osm: string;
  /** The node, or the middle of the way or the outline */
  point: Point;
  outline?: Ring;
  holes?: Ring[];
  line?: Point[];
}

function wayShape(osm: string, raw: Point[], tags: Record<string, string>): Shape | undefined {
  const closed = raw.length >= 4 && raw[0][0] === raw[raw.length - 1][0] && raw[0][1] === raw[raw.length - 1][1];
  const points = dedupe(raw);
  // its loop is a line, no area
  const course =
    COURSE_KINDS.has(tags.attraction ?? "") || tags.roller_coaster === "track" || tags.power !== undefined || (tags["piste:type"] !== undefined && tags.area !== "yes");
  if (closed && points.length >= 3 && !course && tags.area !== "no") {
    const outline = ringArea(points) > 0 ? points : [...points].reverse();
    return { osm, point: ringCentroid(outline), outline };
  }
  const line = closed && course ? [...points, points[0]] : points;
  if (line.length < 2) {
    return undefined;
  }
  return { osm, point: halfwayAlong(line), line };
}

function addElement(result: Landmarks, tags: Record<string, string>, shape: Shape): void {
  const { osm, point, outline, holes, line } = shape;
  const name = tags.name?.trim() || undefined;
  const height = positive(meters(tags.height));
  const width = positive(meters(tags.width));
  const material = lower(tags.material);
  const seamark = parseSeamark(tags, osm, point);
  if (seamark) {
    result.seamarks.push(seamark);
    return;
  }
  const attraction = lower(tags.attraction);
  if ((attraction && RIDE_KINDS.has(attraction)) || tags.roller_coaster === "track") {
    const layer = Number(tags.layer?.trim().replace("−", "-"));
    result.rides.push({
      osm,
      kind: attraction && RIDE_KINDS.has(attraction) ? attraction : "track",
      ...(name && { name }),
      point,
      ...truthy({ outline, line }),
      ...(Number.isInteger(layer) && layer !== 0 && { layer }),
      ...(tags.tunnel === "yes" && { tunnel: true }),
      ...(height !== undefined && { height }),
      ...(tags.building && tags.building !== "no" && { building: true }),
    });
    return;
  }
  if (tags.man_made === "pier") {
    if (outline || line) {
      const surface = lower(tags.surface) ?? material;
      const mooring = lower(tags.mooring);
      const mooringLength = positive(meters(tags["mooring:max_length"]));
      result.piers.push({
        osm,
        ...(name && { name }),
        ...(line && { line, width: width ?? PIER_WIDTH_M }),
        ...truthy({ outline, holes }),
        ...(tags.floating === "yes" && { floating: true }),
        ...(height !== undefined && { height }),
        ...truthy({ surface, colour: tags.colour?.trim(), mooring }),
        ...(mooringLength !== undefined && { mooringLength }),
      });
    }
    return;
  }
  if (tags.barrier === "mooring") {
    if (line) {
      const first = lower(tags.material?.split(/;| \/ /)[0]);
      result.moorings.push({ osm, line, ...(first && { material: first }) });
    }
    return;
  }
  if (tags.amenity === "boat_storage") {
    if ((outline || line) && !(tags.building && tags.building !== "no")) {
      const [access, type] = [lower(tags.access), lower(tags.boat_storage)];
      const description = tags.description?.trim();
      result.boatStorages.push({ osm, ...truthy({ outline, line, holes, name, access, type, description }) });
    }
    return;
  }
  const waterway = lower(tags.waterway);
  if (waterway === "dam" || waterway === "weir" || waterway === "lock_gate") {
    if (outline || line) {
      result.dams.push({
        osm,
        kind: waterway,
        ...(name && { name }),
        ...(line && { line, width: width ?? DAM_WIDTH_M }),
        ...truthy({ outline, material }),
      });
    }
    return;
  }
  if ((tags.power === "line" || tags.power === "minor_line") && line) {
    const voltages = (tags.voltage ?? "").split(";").map(Number).filter((v) => Number.isFinite(v) && v > 0);
    const cables = Number(tags.cables?.split(";")[0]);
    result.powerLines.push({
      osm,
      kind: tags.power,
      ...(voltages.length > 0 && { voltage: Math.max(...voltages) }),
      ...(Number.isInteger(cables) && cables > 0 && { cables }),
      line,
    });
    return;
  }
  const piste = lower(tags["piste:type"]);
  if (piste) {
    if (!NOT_PISTES.has(piste) && (line || outline)) {
      const pisteName = tags["piste:name"]?.trim() || name;
      result.pistes.push({
        osm,
        kind: piste,
        ...(lower(tags["piste:grooming"]) && { grooming: lower(tags["piste:grooming"]) }),
        ...(pisteName && { name: pisteName }),
        ...truthy({ line, outline }),
        ...(width !== undefined && { width }),
      });
    }
    return;
  }
  const drawnAsBuilding = [tags.building, tags["building:part"]].some((value) => value && value !== "no");
  if (drawnAsBuilding) {
    return;
  }
  const landmark = landmarkKind(tags);
  if (landmark) {
    const construction = lower(tags["tower:construction"]);
    const facing = degreesOf(tags.direction);
    result.landmarks.push({
      osm,
      kind: landmark.kind,
      ...(landmark.type && { type: landmark.type }),
      point,
      ...truthy({ outline, name }),
      ...(height !== undefined && { height }),
      ...truthy({ material, construction }),
      ...(facing !== undefined && { facing }),
      ...(tags.support === "wall_mounted" && { wallMounted: true as const }),
    });
  }
}

/** direction=* (degrees clockwise from north, or a point of the compass) as degrees counter-clockwise from east */
export function degreesOf(direction: string | undefined): number | undefined {
  const value = direction?.trim().toUpperCase();
  if (!value) {
    return undefined;
  }
  const point = COMPASS.indexOf(value);
  const clockwise = point >= 0 ? point * 22.5 : /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
  return clockwise === undefined ? undefined : (((90 - clockwise) % 360) + 360) % 360;
}

/** The first match decides: a fountain that is an artwork is a fountain */
function landmarkKind(tags: Record<string, string>): { kind: LandmarkKind; type?: string } | undefined {
  const manMade = tags.man_made;
  if (tags.amenity === "fountain") {
    return { kind: "fountain", type: lower(tags.fountain) };
  }
  if (manMade === "flagpole") {
    return { kind: "flagpole", type: lower(tags["flag:type"]) };
  }
  if (manMade === "mast" || manMade === "tower" || manMade === "communications_tower") {
    return { kind: manMade === "mast" ? "mast" : "tower", type: lower(tags["tower:type"]) };
  }
  if (tags.power === "tower" || tags.power === "pole") {
    return { kind: tags.power === "tower" ? "power_tower" : "power_pole", type: lower(tags.design) };
  }
  if (tags.natural === "stone") {
    return { kind: "stone" };
  }
  if (tags.tourism === "artwork") {
    return { kind: "artwork", type: lower(tags.artwork_type) };
  }
  if (tags.historic === "memorial" || tags.historic === "monument") {
    return { kind: "memorial", type: tags.historic === "monument" ? "monument" : lower(tags.memorial) };
  }
  return undefined;
}

function positive(value: number | undefined): number | undefined {
  return value !== undefined && value > 0 ? value : undefined;
}
