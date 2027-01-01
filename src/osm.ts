import type { BicycleParking } from "./bicycleParking.ts";
import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { createHash } from "node:crypto";
import type { CacheOptions } from "./cache.ts";
import type { BoatStorage, Dam, Landmark, Mooring, Pier, Piste, PowerLine } from "./landmarks.ts";
import type { Pitch, PitchOutline } from "./pitches.ts";
import { inTunnel, type AsBuilt, type ProfileKind } from "./profile.ts";
import type { Ride } from "./rides.ts";
import type { Seamark } from "./seamarks.ts";
import type { StreetFurniture } from "./streetFurniture.ts";
import { field, isObject, items, optionalNumber, optionalString } from "./json.ts";
import { answerLocally } from "./localOverpass.ts";
import type { OsmData } from "./pbf.ts";
import { latLonMeters, type GeoPoint } from "./projection.ts";
import { exactYear } from "./startDates.ts";
import type { RoofFaces } from "./roofRidges.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { WALKWAYS } from "./ways.ts";
import { dedupe, extent, lineLength, orientedBox, orientRings, pointInRing, pointKey, ringArea, stitchRings, type Point, type Polygon, type Ring } from "./geometry.ts";

/** The main use classes of the Finnish building register; work includes the unclassified */
export type BuildingUse = "house" | "holiday" | "apartments" | "public" | "work" | "ancillary" | "sauna";

export interface GeoBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** `bridge` and `tunnel` are as OSM tags them; AsBuilt tells where the map is built otherwise */
export interface Road extends AsBuilt {
  /** OSM element, e.g. "w123" for way 123 */
  osm: string;
  /** highway=* value */
  kind: string;
  /** Meters */
  width: number;
  /** The width is OSM's (width=* or est_width=*), not its kind's */
  widthTagged?: true;
  layer: number;
  bridge: boolean;
  tunnel: boolean;
  name?: string;
  /** One-way roads: 1 when traffic goes along line, -1 against it */
  oneway?: 1 | -1;
  /** Roads for vehicles: which sides have a sidewalk, when OSM tells (separate: drawn as ways of their own) */
  sidewalks?: Sidewalks;
  /** Walkways: footway=* value, e.g. sidewalk (beside a street) or crossing */
  footway?: string;
  /** foot=* and bicycle=* values, e.g. designated on a cycleway shared with people walking, no, use_sidepath */
  foot?: string;
  bicycle?: string;
  /** A way shared by people walking and cycling: true when each has a side of its own (segregated=yes) */
  segregated?: boolean;
  line: Point[];
  /** Bridges: deck height (meters above sea level) at every point of line, when heights are known */
  deck?: number[];
  /** A tunnel in a cut in the elevation model: its lid's top (m above sea level) at every point of line */
  lid?: number[];
  /** A bridge's stretch over a tunnel's lid, which carries it */
  onLid?: boolean;
  /** Other tunnels and ramps to their portals: the floor (m above sea level) at every point of line, when known */
  floor?: number[];
  /** In a map's tiles: what the way's surface lies on, its heights in the field the kind names */
  profile?: ProfileKind;
  /** People walking along the way per average day, both directions, at every point of line */
  footfall?: number[];
  /** People cycling along the way on an average day of the year, as footfall */
  cycling?: number[];
  /** Roads for vehicles: who may drive on it, from motorcar=*, else motor_vehicle=*, vehicle=* or access=*, when OSM tells */
  motorVehicle?: string;
  /** service=* value of a service road, e.g. parking_aisle or driveway */
  service?: string;
  /** Roads for vehicles: the height a vehicle may have (maxheight=*, m), when OSM tells */
  maxHeight?: number;
  /** Roads for vehicles: how many lanes it has (lanes=*), when OSM tells */
  lanes?: number;
  /** One-way roads for vehicles: on which side of the others, going along line, its lane only for buses is (bus:lanes=*, else psv:lanes=*), when OSM tells */
  busLane?: "left" | "right";
  /** Tunnels: the room over the floor (m) where lower than its kind's, from maxheight=* */
  room?: number;
  /** Roads for vehicles: whether buses may drive on it, from bus=* or psv=*, when OSM tells (e.g. designated on a bus lane closed to others) */
  bus?: string;
  /** Roads for vehicles: on which side of line, going along it, a bus bay lies beside the road (bus_bay=*), when OSM tells */
  busBay?: "left" | "right" | "both";
  /** Roads for vehicles: where cars park on each side of line, going along it, when OSM tells */
  parking?: { left?: ParkingSide; right?: ParkingSide };
  /** Steps: how many (step_count=*), and whether they climb along line or go down it (incline=*), when OSM tells */
  stepCount?: number;
  incline?: "up" | "down";
  /** surface=* (asphalt, paving_stones, fine_gravel, ...), when OSM tells; steps without one take their material=* */
  surface?: string;
  /** Bridges: bridge:structure=* (beam, truss, arch, suspension, ...) and colour=*, when OSM tells */
  bridgeStructure?: string;
  bridgeColour?: string;
  /** A boardwalk (bridge=boardwalk): planks laid on the ground, which its deck follows */
  boardwalk?: boolean;
  /** The room over the way where it passes under a structure (maxheight:physical=*, else maxheight=*, m), when OSM tells */
  clearance?: number;
  /** Bridges: the room under the deck (min_height=*, m), when OSM tells */
  roomUnder?: number;
  /** lit=* other than no or disused */
  lit?: true;
}

export type Sidewalks = "both" | "left" | "right" | "none" | "separate";

/** Cars parked along a road's side: on its carriageway (lane) or beside it (street_side), and how they stand */
export interface ParkingSide {
  kind: "lane" | "street_side";
  orientation?: "parallel" | "diagonal" | "perpendicular";
}

export interface Rail extends AsBuilt {
  osm: string;
  /** railway=* value */
  kind: string;
  layer: number;
  bridge: boolean;
  tunnel: boolean;
  line: Point[];
  /** The way trains usually go on one track of a double track (railway:preferred_direction=*): 1 along line, -1 against it */
  preferredDirection?: 1 | -1;
  /** Bridges: deck height (meters above sea level) at every point of line, when heights are known */
  deck?: number[];
  /** A tunnel in a cut in the elevation model: its lid's top (m above sea level) at every point of line */
  lid?: number[];
  /** A bridge's stretch over a tunnel's lid, which carries it */
  onLid?: boolean;
  /** Other tunnels and ramps to their portals: the floor (m above sea level) at every point of line, when known */
  floor?: number[];
  /** Other railways: the track bed (m above sea level) at every point of line, the ground smoothed along it */
  bed?: number[];
  /** The room over the way where it passes under a structure (maxheight:physical=*, else maxheight=*, m), when OSM tells */
  clearance?: number;
  /** Bridges: the room under the deck (min_height=*, m), when OSM tells */
  roomUnder?: number;
  /** In a map's tiles: what the way's surface lies on, its heights in the field the kind names */
  profile?: ProfileKind;
}

export interface Building {
  osm: string;
  /** building=* or building:part=* value */
  kind: string;
  /** A building:part; parts describe the 3D shape of the building they are in. */
  part: boolean;
  /** An outline with parts inside it; draw the parts instead of the outline. */
  hasParts: boolean;
  /** Meters above the ground to the top of the roof */
  height: number;
  /** The height is a guess (no height or levels in OSM), which better data may replace */
  heightEstimated?: boolean;
  /** The estimated height comes from the building's type, which storeys would tell worse */
  heightByType?: boolean;
  /** The height is counted from storeys, which a measured one may replace */
  heightFromLevels?: boolean;
  /** Meters above the ground to the bottom (e.g. a part over a passage) */
  minHeight: number;
  /** Meters above sea level that height and minHeight count from; unset without elevations */
  base?: number;
  /** Meters above sea level of the lowest ground along its outline and holes, which its walls reach down to */
  low?: number;
  /** Storeys in the walls, from minHeight to the eaves, when OSM or a building register has them */
  levels?: number;
  /** Storeys in the roof (roof:levels), when OSM has any: an attic's, whose low knee walls may be in the walls */
  roofLevels?: number;
  /** Its main use in the building register */
  use?: BuildingUse;
  /** The year it was built, when known: start_date naming a year, or a building register's completion year that it allows */
  year?: number;
  /** start_date as tagged, also when it names no single year ("C20", "1890s") */
  startDate?: string;
  /** No windows when unset */
  windows?: WindowStyle;
  /** Tagged as no ordinary building: a tower, a chimney, a church, a monument, ... */
  special?: boolean;
  /** amenity=place_of_worship, which makes it special: a parish's block of flats may be one too */
  worship?: boolean;
  /** Flat when unset */
  roofShape?: RoofShape;
  /** OSM has no roof:shape: the shape is a guess, or flat by default */
  roofShapeEstimated?: boolean;
  /** roof:shape=gambrel: gabled until its height is known, then drawn by roofFaces */
  roofGambrel?: boolean;
  /** roof:shape=round: gabled until its height is known, then drawn by roofFaces */
  roofRound?: boolean;
  /** Meters from the eaves to the top of the roof (included in height) */
  roofHeight?: number;
  /** A pitched roof's height is a guess (no roof:height or roof:levels) */
  roofHeightEstimated?: boolean;
  /**
   * Degrees counter-clockwise from east: the ridge's direction, or for a skillion roof the direction
   * it slopes down to
   */
  roofAngle?: number;
  /** The roof's faces, instead of roofShape */
  roofFaces?: RoofFaces;
  /** Steps (building:part=steps): how many (step_count=*), when OSM tells; they climb against a skillion roof's slope */
  stepCount?: number;
  /** Wall colour: building:colour or colour */
  colour?: string;
  roofColour?: string;
  /** The roof's colour is the orthophoto's, as hazy as a photo from above, not OSM's */
  roofColourFromPhoto?: boolean;
  /** roof:material (roof_tiles, metal, copper, glass, grass, ...), when OSM tells */
  roofMaterial?: string;
  /** Wall material: building:material or material, or the building register's facade */
  material?: string;
  /** The material is a guess (brick for an untagged chimney), which a building register's facade replaces */
  materialEstimated?: boolean;
  /** The load-bearing frame's material in the building register (wood | brick | concrete | steel) */
  frameMaterial?: string;
  /**
   * An open structure, a roof on posts: "public_transport" for a bus or tram stop shelter, another
   * shelter_type (gazebo, ...) or "shelter" for other shelters, "roof" for building=roof (canopies), "carport" for building=carport
   */
  shelter?: string;
  /** A framework of bars, not a closed body (tower:construction=lattice or guyed_lattice) */
  lattice?: boolean;
  /** Walls without windows (window=no or windows=no) */
  windowless?: boolean;
  name?: string;
  /** Its street address (addr:street, else addr:place, and addr:housenumber as tagged: "4", "4 B", "4-6", "4;6") */
  address?: Address;
  /** Where ways run through the building (tunnel=building_passage): its walls are open there */
  passages?: Opening[];
  /** The rooms of the ways through the building, walled off from its insides */
  passageRooms?: PassageRoom[];
  /** Doors on the outline: OSM's entrance nodes, or guessed */
  entrances?: Entrance[];
  businesses?: Business[];
  polygon: Polygon;
}

export interface Address {
  street: string;
  number: string;
}

export interface Entrance {
  at: Point;
  /** entrance=* value (main, staircase, shop, service, yes, ...) */
  kind: string;
  /** Its staircase's letter or number (ref=*), as on a plaque over the door */
  ref?: string;
  /** Its own house number (addr:housenumber), where it has one */
  housenumber?: string;
  /** Not in OSM: guessed from the building's shape and the street next to it */
  guessed?: boolean;
}

/** The OSM key that tells what a business is */
export type BusinessCategory = "shop" | "office" | "craft" | "amenity" | "healthcare" | "tourism" | "leisure";

export interface Business {
  osm: string;
  category: BusinessCategory;
  /** The category's value: supermarket, restaurant, hairdresser, ... (shop=vacant is an empty shop) */
  kind: string;
  name?: string;
  /** The chain it belongs to (brand=*), e.g. "K-Market" */
  brand?: string;
  /** The chain's Wikidata item (brand:wikidata=*), e.g. "Q1234", which tells its logo and colours */
  brandWikidata?: string;
  /** What a restaurant or cafe serves (cuisine=*), e.g. "pizza;burger" */
  cuisine?: string;
  /** The storey it is on (level=*, 0 the ground floor; the lowest of several), when OSM has it */
  level?: number;
  /** OSM's node, or the centre of the element */
  point: Point;
  /** Where on the building's outline it shows, e.g. for its sign, when it is near enough to a wall */
  front?: BusinessFront;
}

export interface BusinessFront {
  at: Point;
  /** Degrees counter-clockwise from east: straight out of the wall */
  toward: number;
  /** At an OSM entrance of the building (entrance=shop, restaurant, main or yes) */
  entrance?: boolean;
}

/** A guess, as there is no data on windows: a row per storey, few and far apart (house) or narrow and close together (office) */
export type WindowStyle = "house" | "apartments" | "office";

/** A stretch of a building's outline from `from` to `to` (on one edge) that is open up to height meters */
export interface Opening {
  from: Point;
  to: Point;
  height: number;
  /**
   * Where the opening does not start at the building's base (a door up a slope into a stair hall, a passage up a
   * slope, a way on a deck): the ground there (m above sea level), which its height counts from
   */
  ground?: number;
}

/**
 * The room of a way through a building, so its wall openings do not show the hollow inside: walls along
 * the way's sides and a ceiling at height meters over the quadrilaterals between consecutive sections.
 */
export interface PassageRoom {
  /** Across the way, in order along it: where it comes in, its corners, where it goes out; [left, right] */
  sections: [Point, Point][];
  height: number;
  /** Whether the way ends inside the building at its first or last section, so a wall closes the room there */
  closed: [boolean, boolean];
  /** The room's walls, each with the room on its right (solid side left), less where in another room */
  walls: [Point, Point][];
  /**
   * Where the way runs on a deck through the building, or up a slope over its base: the deck's or the ground's
   * highest along the room (m above sea level), which height counts from
   */
  ground?: number;
  /** Where that slopes along the room: each section's (m above sea level), the ceiling height over each */
  grounds?: number[];
}

export type AreaKind = "water" | "grass" | "forest" | "field" | "sand" | "rock" | "pitch" | "paved" | "platform";

export interface Area {
  osm: string;
  kind: AreaKind;
  /** What grows there: trees in woods, shrubs in scrub */
  cover?: "trees" | "shrubs";
  /** Woods of conifers or of broadleaved trees alone (leaf_type); unset in mixed woods and where not known */
  leafType?: "needleleaved" | "broadleaved";
  /** A platform's top, or a level pitch's or paved area's ground, meters above sea level */
  top?: number;
  /** A tram stop's platform rising with the tramway beside it: its top (m above sea level) at the two ends of its long
   * side's middle line, and along that line between them, level across; top is the lower one */
  slope?: { ends: [Point, Point]; tops: [number, number] };
  /** surface=* (artificial_turf, sand, asphalt, paving_stones, ...), when OSM tells */
  surface?: string;
  colour?: string;
  /** Water that flows: a river, canal or stream mapped as an area, not a lake or pond */
  flowing?: boolean;
  /** A car park in the open: amenity=parking on the ground, not under it, in a parking garage or on a roof */
  parking?: boolean;
  /** A road for vehicles drawn as an area: highway=* with area=yes, or area:highway=*, of a kind not for people alone */
  carriageway?: boolean;
  polygon: Polygon;
}

export type TreeKind = "broadleaved" | "conifer" | "shrub";

export interface Tree {
  point: Point;
  kind: TreeKind;
  /** Meters from the ground to the top */
  height: number;
  /** Latin genus in lower case, e.g. "betula", when known */
  genus?: string;
  /** Meters around the trunk at chest height, when known */
  trunk?: number;
  /** Meters across the crown (diameter_crown), when known */
  crown?: number;
  /** It forks into several stems by the ground, as a tree register tells */
  manyStemmed?: true;
  /** denotation=* in lower case: avenue, street, urban, natural_monument, ..., when OSM tells */
  denotation?: string;
  /** A tree on a bridge: the deck's height (m above sea level) it stands on */
  base?: number;
}

/** A bridge's outline (man_made=bridge): the whole deck, of which OSM's ways on the bridge are lines */
export interface BridgeOutline {
  osm: string;
  name?: string;
  /** bridge:structure=* and colour=*, when OSM tells */
  structure?: string;
  colour?: string;
  polygon: Polygon;
}

/** A piece of a bridge's deck, whose outline is cut across the bridge into short pieces */
export interface BridgeDeck {
  osm: string;
  name?: string;
  /** Its bridge's bridge:structure=* and colour=*, when OSM tells */
  structure?: string;
  colour?: string;
  vertices: Point[];
  /** Three vertex numbers (from 0) each */
  triangles: number[];
  /** The deck's top (m above sea level) at each vertex */
  heights: number[];
}

/**
 * How a street lamp is held up: on a straight pole (the light on top), on a pole with an arm reaching
 * out, on a pole bent over at its top (a swan neck, the light hanging from it), on a high mast (squares,
 * junctions), on a tram or railway catenary mast (with an arm), on a wall, or hung from a wire
 */
export type LampMount = "straight" | "angled" | "bent" | "high" | "catenary" | "wall" | "wire";

export interface StreetLamp {
  point: Point;
  /** Meters from its base to the light */
  height: number;
  /** Not in OSM: guessed from the mount and the street next to it */
  heightEstimated?: boolean;
  /** Not in OSM: put by a lit way where OSM has no lamp near */
  implied?: true;
  /** When OSM tells it (lamp_mount, support, power=catenary_mast) */
  mount?: LampMount;
  /** Where the light faces: degrees counter-clockwise from east, toward the street next to it or OSM's direction */
  toward?: number;
  /** A lamp on a bridge: the deck's height (m above sea level) it stands on */
  base?: number;
  /** lamp_type=* in lower case (led, sodium, mercury, ...), when known */
  lampType?: string;
  /** light:shape=* in lower case (spherical, cylindrical, directed), when known */
  shape?: string;
  /** Its mast's structure=* in lower case (lattice, tubular, ...), when known */
  structure?: string;
  /** colour=* as OSM has it (a name or #rrggbb), when known */
  colour?: string;
}

export interface WayPoint {
  /** On the way's centre line */
  point: Point;
  /** The way's direction there: degrees counter-clockwise from east, along its line */
  along: number;
  /** The way's highway=* value and width (m) */
  kind: string;
  width: number;
  /** On a bridge: the deck's height (m above sea level) there */
  base?: number;
}

/** A crossing painted on a street (highway=crossing, not unmarked) */
export interface Crossing extends WayPoint {
  /** Lights for those crossing it (crossing=traffic_signals, crossing:signals or crossing_signals yes) */
  signals?: true;
}

export interface TrafficSignal extends WayPoint {
  /** The traffic the lights are for: going along the way's line, against it, or both when unset */
  direction?: "forward" | "backward";
}

/** A gate (barrier=gate): across the way it is on, or in the fence or wall it is on */
export interface Gate {
  point: Point;
  /** The direction the gate spans, degrees counter-clockwise from east */
  across: number;
  /** Meters from post to post */
  width: number;
  base?: number;
  /** Usually locked (locked=yes): closed */
  locked?: true;
}

export type BarrierKind = "fence" | "wall" | "retaining_wall" | "hedge" | "guard_rail";

export interface Barrier {
  osm: string;
  kind: BarrierKind;
  /** Meters above the ground */
  height: number;
  /** Not in OSM: the usual height of its kind */
  heightEstimated?: boolean;
  /** fence_type, material or wall=* in lower case (railing, wire, wood, brick, noise_barrier, ...), when known */
  material?: string;
  /** material=* in lower case when fence_type stands in `material` (a railing of cast_iron or steel) */
  madeOf?: string;
  /** colour=* as tagged (#rrggbb or a name) */
  colour?: string;
  /** wall=parapet: a wall along a bridge's edge, standing on its deck */
  parapet?: boolean;
  /** layer=* when over 0: on a bridge, over the ways under it */
  layer?: number;
  /** design=* in lower case: a railing's pattern (rosette, ...), when known */
  design?: string;
  /** A railing's stretch on a bridge's deck: not on the ground, the look of the bridge's railing */
  onDeck?: boolean;
  /** Cut open where ways cross it and at its gates */
  line: Point[];
}

/** A kerb drawn as a way (barrier=kerb): where a carriageway's edge is, not a barrier standing */
export interface Kerb {
  osm: string;
  line: Point[];
}

export interface PlayEquipment {
  osm: string;
  /** playground=* value in lower case: swing, basketswing, slide, sandpit, climbingframe, springy, structure, ... */
  kind: string;
  /** The node, the middle of the way's line or of its outline's box */
  point: Point;
  /** Degrees counter-clockwise from east: the way it runs (a swing's beam, a slide's run); unset when nothing tells */
  along?: number;
  /** Mapped as a way: meters along `along` and across it */
  length?: number;
  width?: number;
  /** A closed way's outline, counter-clockwise */
  outline?: Ring;
  /** Seats (capacity=*), when OSM tells */
  capacity?: number;
  /** A swing with a seat for babies (baby=yes), or without (baby=no), when OSM tells */
  baby?: boolean;
  /** material=* in lower case (wood, metal, rope, plastic, ...), when known */
  material?: string;
  /** Meters, when OSM tells */
  height?: number;
  /** playground:theme=* in lower case (ship, train, whale, ...), when known */
  theme?: string;
  /** colour=* as tagged (#rrggbb or a name, several separated by ;), when known */
  colour?: string;
  /** On a bridge: the deck's height there, meters above sea level */
  base?: number;
}

/** Every point is in meters east and north of the map's origin */
export interface MapFeatures {
  roads: Road[];
  rails: Rail[];
  buildings: Building[];
  areas: Area[];
  trees: Tree[];
  lamps: StreetLamp[];
  crossings: Crossing[];
  signals: TrafficSignal[];
  gates: Gate[];
  barriers: Barrier[];
  playEquipment: PlayEquipment[];
  bridgeDecks: BridgeDeck[];
  kerbs?: Kerb[];
  /** This and the sections down to boatStorages are unset when the landmarks' query failed */
  seamarks?: Seamark[];
  landmarks?: Landmark[];
  piers?: Pier[];
  dams?: Dam[];
  rides?: Ride[];
  powerLines?: PowerLine[];
  pistes?: Piste[];
  moorings?: Mooring[];
  boatStorages?: BoatStorage[];
  /** Unset when their query failed */
  bicycleParkings?: BicycleParking[];
  /** Pitches outdoors mapped as rectangles */
  pitches?: Pitch[];
  /** Benches, bins, bollards, bus stops and the like; unset when their query failed */
  streetFurniture?: StreetFurniture[];
}

/** The most important first: an element matching several rules gets the first one; "*" matches any value */
const AREA_RULES: [key: string, values: Record<string, AreaKind>][] = [
  ["railway", { platform: "platform" }],
  ["natural", { water: "water" }],
  ["waterway", { riverbank: "water" }],
  ["landuse", { reservoir: "water", basin: "water" }],
  ["amenity", { parking: "paved" }],
  ["place", { square: "paved" }],
  ["area:highway", { "*": "paved" }],
  ["leisure", { outdoor_seating: "paved" }],
  ["leisure", { pitch: "pitch", playground: "sand", park: "grass", garden: "grass", golf_course: "grass" }],
  ["natural", { sand: "sand", beach: "sand", shingle: "rock", bare_rock: "rock", scree: "rock" }],
  ["natural", { wood: "forest", scrub: "forest", grassland: "grass", heath: "grass", wetland: "grass" }],
  ["landuse", { forest: "forest" }],
  ["landuse", { grass: "grass", meadow: "grass", village_green: "grass", flowerbed: "grass", allotments: "grass", cemetery: "grass", orchard: "grass" }],
  ["landuse", { farmland: "field" }],
];

export const RUBBER_SURFACES: ReadonlySet<string | undefined> = new Set(["rubber", "tartan"]);

/** By highway=* value; a way of any other value is no road */
const DEFAULT_ROAD_WIDTHS_M: Record<string, number> = {
  motorway: 11,
  trunk: 10,
  primary: 9,
  secondary: 8,
  tertiary: 7,
  motorway_link: 5,
  trunk_link: 5,
  primary_link: 5,
  secondary_link: 5,
  tertiary_link: 5,
  unclassified: 6,
  residential: 6,
  living_street: 5,
  service: 4,
  pedestrian: 5,
  track: 3,
  cycleway: 2.5,
  footway: 2.5,
  path: 1.5,
  bridleway: 2,
  steps: 2,
  corridor: 3,
};

export const LANE_WIDTH_M = 3.25;

/** OSM has only the row's line */
const TREE_ROW_SPACING_M = 8;
const DEFAULT_TREE_HEIGHTS_M: Record<TreeKind, number> = { broadleaved: 10, conifer: 12, shrub: 2 };

const RAIL_KINDS = new Set(["rail", "tram", "light_rail", "narrow_gauge", "subway", "monorail"]);

export const LEVEL_HEIGHT_M = 3;
const ONE_STOREY_BUILDINGS = new Set(["shed", "kiosk", "garage", "garages", "carport", "roof", "hut", "cabin", "service", "toilets"]);
const DEFAULT_STOP_SHELTER_HEIGHT_M = 2.7;
/** man_made=* values drawn as buildings even without building=* */
const STRUCTURES = new Set(["chimney", "ventilation_shaft", "storage_tank", "silo", "water_tower", "tower", "gasometer"]);
const LATTICES = new Set(["lattice", "guyed_lattice"]);
/** perWidth times the base's longest side, at most max meters; fitted to tagged heights in OSM */
const HEIGHTS_BY_TYPE = new Map<string, { perWidth: number; max: number }>([
  ["chimney", FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.chimneyHeight],
  ["water_tower", { perWidth: 1.3, max: 45 }],
  ["gasometer", { perWidth: 1, max: 40 }],
  ["silo", { perWidth: 1.2, max: 40 }],
  ["storage_tank", { perWidth: 0.8, max: 15 }],
  ["tower", { perWidth: 3.9, max: 50 }],
  ["bell_tower", { perWidth: 3.9, max: 50 }],
  ["church", { perWidth: 0.45, max: 30 }],
  ["cathedral", { perWidth: 0.45, max: 30 }],
  ["chapel", { perWidth: 0.45, max: 30 }],
]);

export const PASSAGE_HEIGHT_M = 4;
export const WALKWAY_PASSAGE_HEIGHT_M = 3;
const INDOOR_REACH_M = 30;
const OUT_OF_TUNNEL_M = 1;
const HOUSES = new Set(["house", "detached", "semidetached_house", "terrace", "bungalow"]);

/**
 * gabled (a ridge along the roof's angle), hipped (the ends slope too), pyramidal (four faces meeting at the top) and
 * skillion (one face)
 */
export type RoofShape = "gabled" | "hipped" | "pyramidal" | "skillion";
/** Other values of roof:shape (flat, many, butterfly, ...) are flat */
const ROOF_SHAPES: Record<string, RoofShape> = {
  gabled: "gabled",
  saltbox: "gabled",
  double_saltbox: "gabled",
  quadruple_saltbox: "gabled",
  gambrel: "gabled",
  round: "gabled",
  hipped: "hipped",
  "half-hipped": "hipped",
  side_hipped: "hipped",
  mansard: "hipped",
  pyramidal: "pyramidal",
  cone: "pyramidal",
  dome: "pyramidal",
  onion: "pyramidal",
  skillion: "skillion",
  lean_to: "skillion",
};
const GABLED_BUILDINGS = new Set([
  ...HOUSES,
  "cabin",
  "hut",
  "shed",
  "garage",
  "farm",
  "farm_auxiliary",
  "barn",
  "stable",
  "cowshed",
  "sauna",
  "allotment_house",
  "church",
  "chapel",
]);
const SMALL_GABLED_AREA_M2 = 150;
/** A guessed roof needs an outline that fills this much of the rectangle around it */
export const GUESS_MIN_FILL = 0.85;
const GUESSED_ROOF_PITCH_RAD = (27 * Math.PI) / 180;
const GUESSED_SKILLION_PITCH_RAD = (10 * Math.PI) / 180;
const MAX_GUESSED_ROOF_M = 6;
export const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

export function estimatedLevels(kind: string, areaM2: number): number {
  if (ONE_STOREY_BUILDINGS.has(kind) || areaM2 < 40) {
    return 1;
  }
  if (HOUSES.has(kind) || areaM2 < 150) {
    return 2;
  }
  return 3;
}

export function unionQuery(box: GeoBox, timeoutSeconds: number, selectors: string[], out = "geom"): string {
  const bbox = [box.south, box.west, box.north, box.east].join(",");
  return `[out:json][timeout:${timeoutSeconds}][bbox:${bbox}];\n(\n${selectors.map((s) => `  ${s};`).join("\n")}\n);\nout ${out};`;
}

export function overpassQuery(box: GeoBox): string {
  const selectors = ["way[highway]", "way[railway]", "way[building]", "way[\"building:part\"]", "way[amenity=shelter][shelter_type=public_transport]", "node[natural~\"^(tree|shrub)$\"]", "way[natural=tree_row]", "node[highway=street_lamp]",
    "node[highway~\"^(crossing|traffic_signals)$\"]", "node[barrier=gate]", "way[barrier~\"^(fence|wall|retaining_wall|hedge|kerb)$\"]", "way[man_made=bridge]", `way[man_made~"^(${[...STRUCTURES].join("|")})$"]`, "way[\"roof:ridge\"=yes]"];
  const relations = ["relation[building][type=multipolygon]", "relation[\"building:part\"][type=multipolygon]", "relation[man_made=bridge][type=multipolygon]", "relation[highway][type=multipolygon]"];
  const byKey = new Map<string, string[]>();
  for (const [key, values] of AREA_RULES) {
    byKey.set(key, [...(byKey.get(key) ?? []), ...Object.keys(values)]);
  }
  for (const [key, values] of byKey) {
    const filter = values.includes("*") ? `["${key}"]` : `["${key}"~"^(${values.join("|")})$"]`;
    selectors.push(`way${filter}`);
    relations.push(`relation${filter}[type=multipolygon]`);
  }
  return unionQuery(box, 180, [...selectors, ...relations]);
}

export interface OverpassResponse {
  osm3s?: { timestamp_osm_base?: string | undefined };
  remark?: string | undefined;
  elements: OsmElement[];
}

interface LatLon {
  lat: number;
  lon: number;
}

type Tags = Record<string, string>;

export type OsmElement =
  | { type: "node"; id: number; tags?: Tags | undefined; lat?: number | undefined; lon?: number | undefined }
  | { type: "way"; id: number; tags?: Tags | undefined; geometry?: LatLon[] | undefined; center?: LatLon }
  | { type: "relation"; id: number; tags?: Tags | undefined; members?: RelationMember[]; center?: LatLon };

export interface RelationMember {
  type: string;
  ref?: number;
  role: string;
  geometry?: LatLon[] | undefined;
  lat?: number;
  lon?: number;
}

export function multipolygonRings(members: RelationMember[], toPoint: (p: LatLon) => Point): { outers: Ring[]; holes: Ring[]; unclosed: number } {
  const ways = members.flatMap((m) => (m.type === "way" && m.geometry && m.geometry.length >= 2 ? [{ role: m.role, geometry: m.geometry }] : []));
  const stitch = (inner: boolean) => stitchRings(ways.filter((m) => inner === (m.role === "inner")).map((m) => m.geometry), sameLatLon);
  const [outer, inner] = [stitch(false), stitch(true)];
  const rings = (stitched: { rings: LatLon[][] }) => stitched.rings.map((ring) => dedupe(ring.map(toPoint))).filter((ring) => ring.length >= 3);
  return { outers: rings(outer), holes: rings(inner), unclosed: outer.unclosed + inner.unclosed };
}

export function multipolygons(members: RelationMember[], toPoint: (p: LatLon) => Point): { polygons: Polygon[]; unclosed: number } {
  const { outers, holes, unclosed } = multipolygonRings(members, toPoint);
  return { polygons: outers.map((ring) => orientRings({ outer: ring, holes: holes.filter((hole) => pointInRing(firstOf(hole), ring)) })), unclosed };
}

export interface FetchOptions extends CacheOptions {
  url: string;
  /** Answers the queries in place of Overpass at `url` */
  local?: OsmData;
}

/** Elements it cannot use are left out */
export function parseOverpassResponse(value: unknown): OverpassResponse {
  const elements: OsmElement[] = [];
  for (const item of items(field(value, "elements"))) {
    const type = field(item, "type");
    const id = optionalNumber(field(item, "id"));
    if (id === undefined) {
      continue;
    }
    const tags = parseTags(field(item, "tags"));
    // "out center" gives ways and relations their centre instead of their geometry
    const center = parseLatLon(field(item, "center"));
    if (type === "node") {
      elements.push({ type, id, tags, lat: optionalNumber(field(item, "lat")), lon: optionalNumber(field(item, "lon")) });
    } else if (type === "way") {
      elements.push({ type, id, tags, geometry: parseGeometry(field(item, "geometry")), ...(center && { center }) });
    } else if (type === "relation") {
      const members = items(field(item, "members")).map((member) => {
        const nodePoint = parseLatLon(member);
        const ref = optionalNumber(field(member, "ref"));
        return {
          type: String(field(member, "type")),
          ...(ref !== undefined && { ref }),
          role: String(field(member, "role") ?? ""),
          geometry: parseGeometry(field(member, "geometry")),
          ...(nodePoint && { lat: nodePoint.lat, lon: nodePoint.lon }),
        };
      });
      elements.push({ type, id, tags, members, ...(center && { center }) });
    }
  }
  return {
    osm3s: { timestamp_osm_base: optionalString(field(value, "osm3s", "timestamp_osm_base")) },
    remark: optionalString(field(value, "remark")),
    elements,
  };
}

/**
 * An element without a place is kept, and so are the tunnels' ways wherever they are: their networks' floors are worked
 * out from end to end
 */
export function elementsWithin(elements: OsmElement[], box: GeoBox): OsmElement[] {
  return elements.filter((element) => {
    if (element.type === "way" && layering(element.tags ?? {}).tunnel) {
      return true;
    }
    const points: LatLon[] =
      element.type === "node"
        ? element.lat === undefined || element.lon === undefined ? [] : [{ lat: element.lat, lon: element.lon }]
        : element.type === "way"
          ? element.geometry ?? []
          : (element.members ?? []).flatMap((m) => m.geometry ?? (m.lat === undefined || m.lon === undefined ? [] : [{ lat: m.lat, lon: m.lon }]));
    const placed = points.length > 0 ? points : element.type !== "node" && element.center ? [element.center] : [];
    if (placed.length === 0) {
      return true;
    }
    let [south, west, north, east] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { lat, lon } of placed) {
      [south, west, north, east] = [Math.min(south, lat), Math.min(west, lon), Math.max(north, lat), Math.max(east, lon)];
    }
    return north >= box.south && south <= box.north && east >= box.west && west <= box.east;
  });
}

const TYPE_ORDER = { node: 0, way: 1, relation: 2 };

/** As one response over the whole area: each element once, in Overpass' order, with the oldest piece's timestamp */
export function mergeOverpass(responses: OverpassResponse[]): OverpassResponse {
  if (responses.length === 1) {
    return firstOf(responses);
  }
  const elements = new Map<string, OsmElement>();
  for (const response of responses) {
    for (const element of response.elements) {
      const key = `${element.type}/${element.id}`;
      if (!elements.has(key)) {
        elements.set(key, element);
      }
    }
  }
  const timestamps = responses.flatMap((r) => (r.osm3s?.timestamp_osm_base === undefined ? [] : [r.osm3s.timestamp_osm_base])).sort();
  return {
    ...(timestamps.length > 0 && { osm3s: { timestamp_osm_base: timestamps[0] } }),
    elements: [...elements.values()].sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.id - b.id),
  };
}

function parseTags(value: unknown): Tags | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const tags: Tags = {};
  for (const [key, tag] of Object.entries(value)) {
    if (typeof tag === "string") {
      tags[key] = tag;
    }
  }
  return tags;
}

function parseGeometry(value: unknown): LatLon[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return items(value).flatMap((point) => parseLatLon(point) ?? []);
}

function parseLatLon(value: unknown): LatLon | undefined {
  const lat = optionalNumber(field(value, "lat"));
  const lon = optionalNumber(field(value, "lon"));
  return lat !== undefined && lon !== undefined ? { lat, lon } : undefined;
}

/** Overpass may send a refusal, such as a ban of the client, as JSON with a 200 status */
export function overpassRefusal(value: unknown): string | undefined {
  const error = field(value, "error");
  if (error !== undefined) {
    return `Overpass refused the query: ${String(error)}`;
  }
  return Array.isArray(field(value, "elements")) ? undefined : "Overpass answered with no elements";
}

export async function fetchOverpass(query: string, options: FetchOptions): Promise<{ response: OverpassResponse; cached: boolean }> {
  if (options.local) {
    return { response: answerLocally(options.local, query), cached: true };
  }
  const hash = createHash("sha256").update(options.url).update("\n").update(query).digest("hex").slice(0, 16);
  const cacheKey = `overpass-${hash}.json`;
  const cachedText = options.refresh ? undefined : await options.cache.get(cacheKey);
  const cachedValue: unknown = cachedText === undefined ? undefined : JSON.parse(cachedText);
  if (cachedText !== undefined && overpassRefusal(cachedValue) === undefined) {
    return { response: parseOverpassResponse(cachedValue), cached: true };
  }
  const res = await fetch(options.url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "osm-fi-map-features" },
    body: new URLSearchParams({ data: query }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Overpass answered ${res.status}: ${text.slice(0, 500)}`);
  }
  const value: unknown = JSON.parse(text);
  const refusal = overpassRefusal(value);
  if (refusal) {
    throw new Error(`${refusal.slice(0, 500)}`);
  }
  const response = parseOverpassResponse(value);
  // Overpass reports timeouts and memory errors in "remark" with a 200 status and partial data
  if (response.remark && /error/i.test(response.remark)) {
    throw new Error(`Overpass query failed: ${response.remark}`);
  }
  await options.cache.put(cacheKey, text);
  return { response, cached: false };
}

export interface ParseResult {
  features: MapFeatures;
  /** Crossings, traffic signals and gates, not yet on their ways */
  streetNodes: StreetNode[];
  bridgeOutlines: BridgeOutline[];
  playgrounds: Polygon[];
  pitches: PitchOutline[];
  /** Other floodlit outlines, such as a stadium's stands, which light the pitches beside them */
  floodlit: Polygon[];
  warnings: string[];
  /** The storeys (level=*) of the roads and rails that OSM tells them for */
  levels: Map<Road | Rail, number[]>;
  /** Whether a point is an end of a way indoors left out: a bridge ending there goes into a building */
  indoors: (p: Point) => boolean;
  /** Ways with roof:ridge=yes */
  ridges: Point[][];
  /** Not yet open in the buildings: the passages tagged so, and the ways indoors kept out of tunnels */
  passages: Passage[];
  /** The building passages tagged so, to which openBuildings adds those it finds */
  tagged: { road: Road; passage: Passage }[];
  /** Tunnels and covered ways (arcades too) that may be passages through buildings tagged otherwise */
  maybePassages: { road: Road; passage: Passage; arcade: boolean }[];
  /** The ends of ways indoors under the ground that go on in a tunnel down into a basement (pointKey) */
  basements: ReadonlySet<string>;
  /** Covered ways (covered=yes) on the ground, of which those that are no passages may come in at a door */
  covered: Road[];
  /** The roads tagged as building passages */
  through: Set<Road>;
}

function surfaceOf(tags: Record<string, string>): { surface?: string } {
  const surface = tags.surface ?? (tags.highway === "steps" ? tags.material : undefined);
  return surface ? { surface } : {};
}

function stepping(tags: Record<string, string>): { stepCount?: number; incline?: "up" | "down" } {
  const count = /^[0-9]+$/.test(tags.step_count ?? "") ? Number(tags.step_count) : undefined;
  const slope = Number.parseFloat(tags.incline ?? "");
  const incline = tags.incline === "up" || slope > 0 ? "up" : tags.incline === "down" || slope < 0 ? "down" : undefined;
  return { ...(count !== undefined && count > 0 && { stepCount: count }), ...(incline && { incline }) };
}

export function parseOsm(elements: OsmElement[], origin: GeoPoint): ParseResult {
  const warnings: string[] = [];
  const toPoint = latLonMeters(origin);
  const kerbs: Kerb[] = [];
  const features: MapFeatures = { roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [], kerbs };
  const streetNodes: StreetNode[] = [];
  const bridgeOutlines: BridgeOutline[] = [];
  const playgrounds: Polygon[] = [];
  const pitches: PitchOutline[] = [];
  const floodlit: Polygon[] = [];
  const passages: Passage[] = [];
  const maybePassages: { road: Road; passage: Passage; arcade: boolean }[] = [];
  const tagged: { road: Road; passage: Passage }[] = [];
  const covered: Road[] = [];
  const levels = new Map<Road | Rail, number[]>();
  const through = new Set<Road>();
  const indoorWays: Road[] = [];
  const ridges: Point[][] = [];

  for (const element of elements) {
    const tags = element.tags ?? {};
    if (element.type === "node") {
      if ((tags.natural === "tree" || tags.natural === "shrub") && element.lat !== undefined && element.lon !== undefined) {
        features.trees.push(tree(tags, toPoint({ lat: element.lat, lon: element.lon })));
      }
      if (tags.highway === "street_lamp" && element.lat !== undefined && element.lon !== undefined) {
        features.lamps.push(lamp(tags, toPoint({ lat: element.lat, lon: element.lon })));
      }
      const street = element.lat !== undefined && element.lon !== undefined ? streetNode(tags, toPoint({ lat: element.lat, lon: element.lon })) : undefined;
      if (street) {
        streetNodes.push(street);
      }
    } else if (element.type === "way") {
      const osm = `w${element.id}`;
      const points = dedupe((element.geometry ?? []).map(toPoint));
      if (points.length < 2) {
        continue;
      }
      const closed = isClosed(element.geometry ?? []);
      const polygon = orientRings({ outer: points, holes: [] });
      const isRing = closed && points.length >= 3;
      const line = isRing ? [...points, firstOf(points)] : points;
      const road = finishedRoadTags(tags);
      const kindWidth = road.highway && DEFAULT_ROAD_WIDTHS_M[road.highway];
      if (road.highway && closed && road.area === "yes") {
        addArea(features, osm, "paved", polygon, { surface: road.surface, carriageway: forVehicles(road.highway) });
      } else if (road.highway && kindWidth) {
        const width = roadWidth(road, kindWidth);
        const walkway = WALKWAYS.has(road.highway);
        const osmWidth = (meters(road.width) ?? meters(road["est_width"]) ?? 0) > 0;
        const way: Road = {
          osm,
          kind: road.highway,
          width,
          ...(osmWidth && { widthTagged: true as const }),
          ...layering(road),
          ...optionalName(road),
          ...oneway(road),
          ...(walkway ? (road.footway ? { footway: road.footway } : {}) : { ...sidewalks(road), ...motorAccess(road), ...maxHeight(road), ...lanesOf(road), ...busLaneOf(road), ...parkingOf(road) }),
          ...access(road),
          ...(road.highway === "steps" ? stepping(road) : {}),
          ...surfaceOf(road),
          ...bridgeLooks(road),
          ...clearances(road),
          ...(litOf(road) && { lit: true as const }),
          line,
        };
        const storeys = storeysOf(road);
        if (storeys) {
          levels.set(way, storeys);
        }
        if (road.indoor === "yes" || road.highway === "corridor") {
          indoorWays.push(way);
        } else {
          features.roads.push(way);
          const passage = { line, width, height: meters(road.maxheight) ?? (walkway ? WALKWAY_PASSAGE_HEIGHT_M : PASSAGE_HEIGHT_M) };
          if (road.tunnel === "building_passage") {
            passages.push(passage);
            tagged.push({ road: way, passage });
            through.add(way);
          } else if ((inTunnel(way) || road.covered === "yes" || road.covered === "arcade") && way.layer >= -1) {
            // a tunnel on a lower layer is a deep one, under the buildings
            maybePassages.push({ road: way, passage, arcade: road.covered === "arcade" });
            if (road.covered === "yes" && !inTunnel(way)) {
              covered.push(way);
            }
          }
        }
      }
      if (tags.railway && RAIL_KINDS.has(tags.railway)) {
        const rail: Rail = { osm, kind: tags.railway, ...layering(tags), line, ...preferredDirection(tags), ...clearances(tags) };
        const storeys = storeysOf(tags);
        if (storeys) {
          levels.set(rail, storeys);
        }
        features.rails.push(rail);
      }
      if (tags.natural === "tree_row") {
        // a closed row's last tree would stand on its first
        const row = alongLine(line, TREE_ROW_SPACING_M);
        features.trees.push(...(isRing ? row.slice(1) : row).map((point) => tree(tags, point)));
      }
      if (tags["roof:ridge"] === "yes") {
        ridges.push(line);
      }
      const kind = BARRIER_KINDS.get(tags.barrier ?? "");
      if (kind) {
        features.barriers.push(barrier(osm, kind, tags, line));
      }
      if (tags.barrier === "kerb") {
        kerbs.push({ osm, line });
      }
      if (isRing) {
        addPolygonFeature(features, bridgeOutlines, playgrounds, pitches, floodlit, osm, tags, polygon);
      }
    } else if (element.type === "relation" && tags.type === "multipolygon") {
      const osm = `r${element.id}`;
      const { polygons, unclosed } = multipolygons(element.members ?? [], toPoint);
      if (unclosed > 0) {
        warnings.push(`${osm} (${tags.name ?? "unnamed"}): ${unclosed} unclosed ring(s) dropped`);
      }
      const road = finishedRoadTags(tags);
      // a multipolygon is an area without area=yes, but one of services or a rest area is not a road's
      const square = road.highway !== undefined && DEFAULT_ROAD_WIDTHS_M[road.highway] !== undefined;
      for (const polygon of polygons) {
        if (square) {
          addArea(features, osm, "paved", polygon, { surface: road.surface, carriageway: forVehicles(road.highway) });
        }
        addPolygonFeature(features, bridgeOutlines, playgrounds, pitches, floodlit, osm, tags, polygon);
      }
    }
  }

  // an underpass may come out through a building: the ways indoors near its end are kept, as passages from
  // OUT_OF_TUNNEL_M on, so that the wall stays whole where they come up from under the ground. A way over the ground
  // out of a basement goes on from a lift, which OSM does not have.
  const belowGround = (r: Road) => (levels.get(r) ?? [0]).every((storey) => storey < 0);
  const overGround = (r: Road) => (levels.get(r) ?? [0]).every((storey) => storey >= 0);
  const reachedM = new Map<string, number>();
  const undergroundEnds = new Set<string>();
  const basements = new Set<string>();
  for (const r of features.roads.filter(inTunnel)) {
    for (const p of [firstOf(r.line), lastOf(r.line)]) {
      reachedM.set(pointKey(p), 0);
      if (!levels.has(r)) {
        undergroundEnds.add(pointKey(p));
      }
    }
  }
  const leftOut = new Map(indoorWays.map((r): [Road, [string, string]] => [r, [pointKey(firstOf(r.line)), pointKey(lastOf(r.line))]]));
  const nearestIndoors = () => {
    let nearest: { r: Road; ends: [string, string]; from: number; intoBasement: boolean } | undefined;
    for (const [r, ends] of leftOut) {
      const from = Math.min(...ends.map((k) => reachedM.get(k) ?? Infinity));
      if (from >= INDOOR_REACH_M || (overGround(r) && ends.some((k) => basements.has(k)))) {
        continue;
      }
      const intoBasement = belowGround(r) && ends.some((k) => undergroundEnds.has(k));
      if (!nearest || from < nearest.from || (from === nearest.from && intoBasement && !nearest.intoBasement)) {
        nearest = { r, ends, from, intoBasement };
      }
    }
    return nearest;
  };
  for (let next = nearestIndoors(); next; next = nearestIndoors()) {
    const { r, ends, from, intoBasement } = next;
    leftOut.delete(r);
    const to = from + lineLength(r.line);
    for (const k of ends) {
      reachedM.set(k, Math.min(reachedM.get(k) ?? Infinity, to));
    }
    features.roads.push(r);
    if (intoBasement) {
      r.tunnel = true;
      for (const k of ends) {
        undergroundEnds.add(k);
        basements.add(k);
      }
      continue;
    }
    const height = WALKWAYS.has(r.kind) ? WALKWAY_PASSAGE_HEIGHT_M : PASSAGE_HEIGHT_M;
    const outward = reachedM.get(ends[1]) === 0 && reachedM.get(ends[0]) !== 0 ? [...r.line].reverse() : r.line;
    const line = from === 0 ? withoutStart(outward, OUT_OF_TUNNEL_M) : outward;
    if (line.length >= 2) {
      passages.push({ line, width: r.width, height });
    }
  }

  const indoorEnds = new Set([...leftOut.values()].flat());

  return {
    features,
    streetNodes,
    bridgeOutlines,
    playgrounds,
    pitches,
    floodlit,
    warnings,
    levels,
    indoors: (p) => indoorEnds.has(pointKey(p)),
    ridges,
    passages,
    tagged,
    maybePassages,
    basements,
    covered,
    through,
  };
}

function pitchOutline(osm: string, tags: Tags, polygon: Polygon): PitchOutline {
  const sports = (tags.sport ?? "")
    .toLowerCase()
    .split(";")
    .map((sport) => sport.trim())
    .filter((sport) => sport !== "");
  const indoor = (tags.indoor !== undefined && tags.indoor !== "no") || tags.covered === "yes" || tags.location === "indoor" || tags.location === "underground";
  return { osm, sports, ...(tags.surface && { surface: tags.surface }), indoor, ...(floodlitOf(tags) && { floodlit: true as const }), polygon };
}

function floodlitOf(tags: Tags): boolean {
  return [tags.floodlit, tags.floodlight].some((value) => value !== undefined && value !== "no");
}

function litOf(tags: Tags): boolean {
  return tags.lit !== undefined && tags.lit !== "no" && tags.lit !== "disused";
}

function addPolygonFeature(features: MapFeatures, bridgeOutlines: BridgeOutline[], playgrounds: Polygon[], pitches: PitchOutline[], floodlit: Polygon[], osm: string, tags: Tags, polygon: Polygon): void {
  if (tags.leisure === "playground") {
    playgrounds.push(polygon);
  }
  if (tags.leisure === "pitch") {
    pitches.push(pitchOutline(osm, tags, polygon));
  } else if (floodlitOf(tags)) {
    floodlit.push(polygon);
  }
  if (tags.man_made === "bridge") {
    const { bridgeStructure, bridgeColour } = bridgeLooks({ ...tags, bridge: "yes" });
    bridgeOutlines.push({ osm, ...optionalName(tags), ...(bridgeStructure && { structure: bridgeStructure }), ...(bridgeColour && { colour: bridgeColour }), polygon });
    return;
  }
  // a building under construction is drawn as the building it will be, as a road is
  const buildingTag = tags.building === "construction" && tags.construction ? tags.construction : tags.building;
  const buildingKind = buildingTag && buildingTag !== "no" ? buildingTag : undefined;
  const partKind = tags["building:part"] && tags["building:part"] !== "no" ? tags["building:part"] : undefined;
  // many chimneys, tanks and towers are mapped as man_made=* alone, and stop shelters as amenity=shelter alone
  const structure = tags.man_made !== undefined && STRUCTURES.has(tags.man_made) ? tags.man_made : undefined;
  const stopShelter = tags.amenity === "shelter" && tags.shelter_type === "public_transport" && tags.building !== "no" ? "roof" : undefined;
  const buildingOrPart = partKind ?? buildingKind ?? structure ?? stopShelter;
  if (buildingOrPart) {
    if (!underground(tags)) {
      features.buildings.push(building(osm, tags, buildingOrPart, partKind !== undefined, polygon));
    }
    return;
  }
  const rubber = rubberGround(tags);
  const tagged = rubber ? "paved" : areaKind(tags);
  // a river's bed that is dry most of the time is its stones
  const kind = tagged === "water" && flowingWater(tags) && tags.intermittent === "yes" ? "rock" : tagged;
  if (kind) {
    addArea(features, osm, kind, polygon, {
      cover: areaCover(tags),
      leafType: woodsLeafType(tags),
      surface: tags.surface,
      colour: rubber && tags.colour,
      flowing: kind === "water" && flowingWater(tags),
      parking: kind === "paved" && openParking(tags),
      carriageway: kind === "paved" && forVehicles(tags["area:highway"]),
    });
  }
}

function addArea(features: MapFeatures, osm: string, kind: AreaKind, polygon: Polygon, extra: { [K in "cover" | "leafType" | "surface" | "colour" | "flowing" | "parking" | "carriageway"]?: Area[K] | false | undefined } = {}): void {
  const { cover, leafType, surface, colour, flowing, parking, carriageway } = extra;
  const details = truthy({ cover, leafType, surface, colour, flowing, parking, carriageway });
  const last = features.areas[features.areas.length - 1];
  if (last && last.polygon === polygon && last.kind === kind) {
    Object.assign(last, details);
  } else {
    features.areas.push({ osm, kind, ...details, polygon });
  }
}

/** A road under construction is mostly there, and in use between works */
function finishedRoadTags(tags: Tags): Tags {
  return tags.highway === "construction" && tags.construction ? { ...tags, highway: tags.construction } : tags;
}

function forVehicles(highway: string | undefined): boolean {
  return highway !== undefined && DEFAULT_ROAD_WIDTHS_M[highway] !== undefined && !WALKWAYS.has(highway);
}

const PARKING_OFF_THE_GROUND = new Set(["underground", "multi-storey", "rooftop"]);

function openParking(tags: Tags): boolean {
  const layer = firstNumber(tags.layer);
  return (
    tags.amenity === "parking" &&
    !PARKING_OFF_THE_GROUND.has(tags.parking ?? "") &&
    tags.location !== "underground" &&
    tags.location !== "rooftop" &&
    !(layer !== undefined && layer < 0)
  );
}

const FLOWING_WATERS = new Set(["river", "canal", "stream", "rapids", "ditch", "drain", "fish_pass", "lock"]);

function flowingWater(tags: Tags): boolean {
  return tags.waterway === "riverbank" || FLOWING_WATERS.has(tags.water ?? "") || FLOWING_WATERS.has(tags.waterway ?? "");
}

function areaCover(tags: Tags): Area["cover"] {
  if (tags.natural === "wood" || tags.landuse === "forest") {
    return "trees";
  }
  return tags.natural === "scrub" ? "shrubs" : undefined;
}

function woodsLeafType(tags: Tags): Area["leafType"] {
  const leafType = tags.leaf_type;
  return areaCover(tags) === "trees" && (leafType === "needleleaved" || leafType === "broadleaved") ? leafType : undefined;
}

function tree(tags: Tags, point: Point): Tree {
  const kind: TreeKind = tags.natural === "shrub" ? "shrub" : tags.leaf_type === "needleleaved" ? "conifer" : "broadleaved";
  const genus = (tags.genus ?? tags.species)?.split(/\s+/)[0]?.toLowerCase();
  const height = meters(tags.height);
  const trunk = meters(tags.circumference);
  const crown = meters(tags.diameter_crown);
  const denotation = tags.denotation?.trim().toLowerCase();
  return {
    point,
    kind,
    height: height !== undefined && height > 0 ? height : DEFAULT_TREE_HEIGHTS_M[kind],
    ...(genus && { genus }),
    ...(kind !== "shrub" && trunk !== undefined && trunk > 0 && { trunk }),
    ...(crown !== undefined && crown > 0 && { crown }),
    ...(denotation && { denotation }),
  };
}

const LAMP_MOUNTS = new Map<string, LampMount>([
  ["straight_mast", "straight"],
  ["cast_steel_mast", "straight"],
  ["angled_mast", "angled"],
  ["high_mast", "high"],
  ["wall", "wall"],
  ["wall_mounted", "wall"],
  ["suspended", "wire"],
  ["wire", "wire"],
  ["catenary", "catenary"],
  ["bent_mast", "bent"],
]);
/** Until the street next to the lamp tells better (lamps.ts) */
export const DEFAULT_LAMP_HEIGHTS_M: Record<LampMount | "unknown", number> = {
  straight: 5,
  angled: 8,
  bent: 5,
  high: 20,
  catenary: 8,
  wall: 4,
  wire: 7,
  unknown: 5,
};

function lamp(tags: Tags, point: Point): StreetLamp {
  const mount = tags.power === "catenary_mast" ? "catenary" : (LAMP_MOUNTS.get(tags.lamp_mount ?? "") ?? LAMP_MOUNTS.get(tags.support ?? ""));
  const height = meters(tags.height);
  const clockwiseFromNorthDeg = compassDegrees(tags.direction);
  const lampType = tags.lamp_type?.trim().toLowerCase();
  const shape = tags["light:shape"]?.trim().toLowerCase();
  const structure = tags.structure?.trim().toLowerCase();
  const colour = tags.colour?.trim();
  return {
    point,
    ...(height !== undefined && height > 0 ? { height } : { height: DEFAULT_LAMP_HEIGHTS_M[mount ?? "unknown"], heightEstimated: true }),
    ...(mount && { mount }),
    ...(clockwiseFromNorthDeg !== undefined && { toward: (((90 - clockwiseFromNorthDeg) % 360) + 360) % 360 }),
    ...truthy({ lampType, shape, structure, colour }),
  };
}

/** As OSM has it, not yet put on its way */
export type StreetNode =
  | { kind: "crossing"; point: Point; signals?: true }
  | { kind: "signal"; point: Point; direction?: TrafficSignal["direction"] }
  | { kind: "gate"; point: Point; width?: number; locked?: true };

function streetNode(tags: Tags, point: Point): StreetNode | undefined {
  if (tags.highway === "crossing") {
    const markings = tags["crossing:markings"];
    const striped = markings === undefined ? !UNMARKED_CROSSINGS.has(tags.crossing ?? "") : STRIPED_MARKINGS.has(markings);
    const signals = tags.crossing === "traffic_signals" || tags["crossing:signals"] === "yes" || tags.crossing_signals === "yes";
    return striped ? { kind: "crossing", point, ...(signals && { signals: true as const }) } : undefined;
  }
  if (tags.highway === "traffic_signals") {
    const direction = tags["traffic_signals:direction"];
    return { kind: "signal", point, ...((direction === "forward" || direction === "backward") && { direction }) };
  }
  if (tags.barrier === "gate") {
    const width = meters(tags.width);
    return { kind: "gate", point, ...(width !== undefined && width > 0 && { width }), ...(tags.locked === "yes" && { locked: true as const }) };
  }
  return undefined;
}
const UNMARKED_CROSSINGS = new Set(["unmarked", "no", "informal"]);
const STRIPED_MARKINGS = new Set(["yes", "zebra", "zebra:double", "zebra:paired", "zebra:bicolour", "lines", "ladder"]);

/** Without guard rails, which come with the street furniture's query */
const BARRIER_KINDS = new Map<string, BarrierKind>([
  ["fence", "fence"],
  ["wall", "wall"],
  ["retaining_wall", "retaining_wall"],
  ["hedge", "hedge"],
]);
export const DEFAULT_BARRIER_HEIGHTS_M: Record<BarrierKind, number> = { fence: 1.2, wall: 1.5, retaining_wall: 1, hedge: 1.2, guard_rail: 0.75 };
const DEFAULT_NOISE_BARRIER_HEIGHT_M = 3;

export function barrier(osm: string, kind: BarrierKind, tags: Tags, line: Point[]): Barrier {
  const material = (tags.fence_type ?? tags.material ?? tags.wall)?.trim().toLowerCase();
  const madeOf = tags.fence_type !== undefined ? tags.material?.trim().toLowerCase() : undefined;
  const colour = tags.colour?.trim();
  const design = tags.design?.trim().toLowerCase();
  const layer = Number(tags.layer);
  const height = meters(tags.height);
  const guess = material === "noise_barrier" ? DEFAULT_NOISE_BARRIER_HEIGHT_M : DEFAULT_BARRIER_HEIGHTS_M[kind];
  return {
    osm,
    kind,
    ...(height !== undefined && height > 0 ? { height } : { height: guess, heightEstimated: true }),
    ...truthy({ material, madeOf, colour }),
    ...(tags.wall?.trim().toLowerCase() === "parapet" && { parapet: true }),
    ...(Number.isFinite(layer) && layer > 0 && { layer }),
    ...(design && { design }),
    line,
  };
}

export function alongLine(line: Point[], maxSpacingM: number): Point[] {
  const segments = pairsOf(line).map(([a, b]) => ({ a, b, length: Math.hypot(b[0] - a[0], b[1] - a[1]) }));
  const total = segments.reduce((sum, { length }) => sum + length, 0);
  const count = Math.max(1, Math.ceil(total / maxSpacingM));
  const points: Point[] = [];
  let index = 0;
  let start = 0;
  for (let k = 0; k <= count; k++) {
    const at = (total * k) / count;
    let segment = itemAt(segments, index);
    while (index < segments.length - 1 && start + segment.length < at) {
      start += segment.length;
      index++;
      segment = itemAt(segments, index);
    }
    const { a, b, length } = segment;
    const t = length > 0 ? Math.min(1, (at - start) / length) : 0;
    points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return points;
}

export function areaKind(tags: Tags): AreaKind | undefined {
  for (const [key, values] of AREA_RULES) {
    const value = tags[key];
    if (value !== undefined) {
      const kind = values[value] ?? values["*"];
      if (kind) {
        return kind;
      }
    }
  }
  return undefined;
}

function rubberGround(tags: Tags): boolean {
  return RUBBER_SURFACES.has(tags.surface) && (tags.leisure === "playground" || (tags.area === "yes" && areaKind(tags) === undefined));
}

function building(osm: string, tags: Tags, kind: string, part: boolean, polygon: Polygon): Building {
  const taggedRoofHeight = meters(tags["roof:height"]);
  const roofLevels = firstNumber(tags["roof:levels"]);
  const levelCount = firstNumber(tags["building:levels"]);
  const taggedHeight = meters(tags.height) ?? meters(tags["building:height"]);
  let height = taggedHeight;
  const shelter = tags.amenity === "shelter" ? (tags.shelter_type ?? "shelter") : kind === "roof" || kind === "carport" ? kind : undefined;
  if (height === undefined && levelCount === undefined && shelter === "public_transport") {
    height = DEFAULT_STOP_SHELTER_HEIGHT_M;
  }
  // levels say little about how tall an open roof is
  const heightEstimated = height === undefined && (levelCount === undefined || shelter !== undefined);
  const heightFromLevels = height === undefined && !heightEstimated;
  const chimney = tags.man_made === "chimney" || kind === "chimney";
  const structure = tags.man_made !== undefined && STRUCTURES.has(tags.man_made);
  // a building of another kind tagged as a tower is that building with its tower: as tall as its kind
  const ofType = structure && (tags.man_made !== "tower" || kind === "yes") ? (tags.man_made ?? kind) : kind;
  // a church's parts are its tower, nave, ... (a chimney part is a chimney)
  const byType = heightEstimated && (!part || chimney) ? HEIGHTS_BY_TYPE.get(ofType) : undefined;
  if (byType) {
    height = Math.max(LEVEL_HEIGHT_M, Math.min(byType.max, byType.perWidth * orientedBox(polygon.outer).length));
  }
  const area = Math.abs(ringArea(polygon.outer));
  const roof = pitchedRoof(tags, kind, part || shelter !== undefined || structure || chimney, polygon, area, levelCount, taggedHeight);
  // roof:levels=0 is a roof without a storey in it, not a flat one
  let roofHeight = taggedRoofHeight ?? (roof && roofLevels ? roofLevels * LEVEL_HEIGHT_M : undefined);
  if (height === undefined) {
    const levelsTall = (levelCount ?? estimatedLevels(kind, area)) * LEVEL_HEIGHT_M;
    roofHeight ??= roof?.guessedHeight;
    height = levelsTall + (roofHeight ?? (roofLevels ?? 0) * LEVEL_HEIGHT_M);
  }
  const minLevel = firstNumber(tags["building:min_level"]);
  const startDate = tags.start_date?.trim() || undefined;
  const year = exactYear(startDate);
  const minHeight = meters(tags.min_height) ?? (minLevel !== undefined ? minLevel * LEVEL_HEIGHT_M : 0);
  if (height <= minHeight) {
    height = minHeight + LEVEL_HEIGHT_M;
  }
  // building:levels counts from the ground, also in a part that starts higher up
  const wallLevels = levelCount !== undefined ? levelCount - (minLevel ?? 0) : undefined;
  if (roof) {
    // a tagged height includes the roof: a guessed roof takes at most half of it
    roofHeight = Math.min(roofHeight ?? Math.min(roof.guessedHeight, (height - minHeight) / 2), height - minHeight);
  }
  const roofHeightEstimated = roof !== undefined && taggedRoofHeight === undefined && !roofLevels;
  const stepCount = kind === "steps" ? stepping(tags).stepCount : undefined;
  const colour = tags["building:colour"] ?? tags.colour;
  return {
    osm,
    kind,
    part,
    hasParts: false,
    height,
    ...(heightEstimated && { heightEstimated }),
    ...(byType && { heightByType: true }),
    ...(heightFromLevels && { heightFromLevels }),
    minHeight,
    ...(wallLevels !== undefined && wallLevels >= 1 && { levels: Math.round(wallLevels) }),
    ...(roofLevels !== undefined && roofLevels >= 1 && { roofLevels: Math.round(roofLevels) }),
    ...(roof && { roofShape: roof.shape, roofAngle: roof.angle }),
    ...(roof && tags["roof:shape"] === "gambrel" && { roofGambrel: true }),
    ...(roof && tags["roof:shape"] === "round" && { roofRound: true }),
    ...(tags["roof:shape"] === undefined && { roofShapeEstimated: true }),
    ...(roofHeight !== undefined && { roofHeight }),
    ...(roofHeightEstimated && { roofHeightEstimated }),
    ...(stepCount !== undefined && { stepCount }),
    ...(colour && { colour }),
    ...(tags["roof:colour"] && { roofColour: tags["roof:colour"] }),
    ...(tags["roof:material"] && { roofMaterial: tags["roof:material"] }),
    ...wallMaterial(tags, chimney),
    ...(year !== undefined && { year }),
    ...(startDate !== undefined && { startDate }),
    ...(shelter && { shelter }),
    ...(LATTICES.has(tags["tower:construction"] ?? "") && { lattice: true }),
    ...((tags.window === "no" || tags.windows === "no") && { windowless: true }),
    ...(isSpecial(tags) && { special: true }),
    ...(tags.amenity === "place_of_worship" && { worship: true }),
    ...optionalName(tags),
    ...optionalAddress(tags),
    polygon,
  };
}

function optionalAddress(tags: Tags): { address?: Address } {
  const street = (tags["addr:street"] ?? tags["addr:place"])?.trim();
  const houseNumber = tags["addr:housenumber"]?.trim();
  return street && houseNumber ? { address: { street, number: houseNumber } } : {};
}

function wallMaterial(tags: Tags, chimney: boolean): { material?: string; materialEstimated?: boolean } {
  const tagged = tags["building:material"] ?? tags.material;
  if (tagged) {
    return { material: tagged };
  }
  if (chimney) {
    return { material: FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.chimneyMaterial, materialEstimated: true };
  }
  return {};
}

export function isSpecial(tags: Tags): boolean {
  return (
    (tags.man_made !== undefined && tags.man_made !== "no") ||
    tags.amenity === "place_of_worship" ||
    (tags.historic !== undefined && tags.historic !== "no" && tags.historic !== "building") ||
    tags.tourism === "attraction" ||
    tags.tourism === "museum"
  );
}

function pitchedRoof(
  tags: Tags,
  kind: string,
  onlyTagged: boolean,
  polygon: Polygon,
  area: number,
  levelCount: number | undefined,
  taggedHeight: number | undefined,
): { shape: RoofShape; angle: number; guessedHeight: number } | undefined {
  const box = orientedBox(polygon.outer);
  let shape: RoofShape | undefined;
  if (tags["roof:shape"] !== undefined) {
    shape = ROOF_SHAPES[tags["roof:shape"]];
  } else if (!onlyTagged && polygon.holes.length === 0 && area >= GUESS_MIN_FILL * box.length * box.width) {
    const small = (kind === "yes" || kind === "residential") && area <= SMALL_GABLED_AREA_M2 && (levelCount ?? 1) <= 2;
    const low = taggedHeight === undefined || taggedHeight <= 2 * LEVEL_HEIGHT_M + MAX_GUESSED_ROOF_M;
    shape = (GABLED_BUILDINGS.has(kind) || small) && low ? "gabled" : undefined;
  }
  // steps are often narrow, and their roof tells which way they climb
  if (shape === undefined || (box.width < 1 && kind !== "steps")) {
    return undefined;
  }
  let angle = tags["roof:orientation"] === "across" ? box.angle + Math.PI / 2 : box.angle;
  let rise: number;
  if (shape === "skillion") {
    const bearing = compassDegrees(tags["roof:direction"]);
    angle = bearing !== undefined ? ((90 - bearing) * Math.PI) / 180 : box.angle - Math.PI / 2;
    rise = extent(polygon.outer, angle) * Math.tan(GUESSED_SKILLION_PITCH_RAD);
  } else {
    const across = extent(polygon.outer, angle + Math.PI / 2);
    const halfSpan = shape === "pyramidal" ? Math.min(across, extent(polygon.outer, angle)) / 2 : across / 2;
    rise = halfSpan * Math.tan(GUESSED_ROOF_PITCH_RAD);
  }
  return { shape, angle: roofDegrees(angle), guessedHeight: Math.min(rise, MAX_GUESSED_ROOF_M) };
}

export function roofDegrees(angleRad: number): number {
  const degrees = (((angleRad * 180) / Math.PI) % 360 + 360) % 360;
  return Math.round(degrees * 10) / 10;
}

/** Clockwise from north, from degrees ("135") or a compass point ("SE") */
export function compassDegrees(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const point = COMPASS.indexOf(value.trim().toUpperCase());
  if (point >= 0) {
    return point * 22.5;
  }
  const degrees = firstNumber(value);
  return degrees !== undefined ? ((degrees % 360) + 360) % 360 : undefined;
}

/** A way through a building; its width and height are in meters */
export interface Passage {
  line: Point[];
  width: number;
  height: number;
}

export function bounds(points: Point[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function roadWidth(tags: Tags, kindWidth: number): number {
  const width = meters(tags.width) ?? meters(tags["est_width"]);
  if (width !== undefined && width > 0) {
    return width;
  }
  const lanes = firstNumber(tags.lanes);
  return lanes !== undefined && lanes > 0 && kindWidth >= 6 ? Math.max(kindWidth, lanes * LANE_WIDTH_M) : kindWidth;
}

function withoutStart(line: Point[], lengthM: number): Point[] {
  let left = lengthM;
  for (const [i, [a, b]] of pairsOf(line).entries()) {
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (step > left) {
      const t = left / step;
      return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], ...line.slice(i + 1)];
    }
    left -= step;
  }
  return [];
}

function storeysOf(tags: Tags): number[] | undefined {
  const storeys = (tags.level ?? "").split(";").map((s) => Number.parseFloat(s)).filter(Number.isFinite);
  return storeys.length > 0 ? storeys : undefined;
}

/**
 * A building on a slope or under a bridge may have a negative layer or level alone, and the roof over an underground
 * car park's ramp is tagged as the car park is
 */
function underground(tags: Tags): boolean {
  if (tags.location === "underground") {
    return true;
  }
  if (layering(tags).layer >= 0) {
    return false;
  }
  const storeys = storeysOf(tags);
  if (storeys !== undefined) {
    return storeys.every((storey) => storey < 0);
  }
  return tags.parking === "underground" && tags.building !== "roof" && tags.building !== "carport";
}

function bridgeLooks(tags: Tags): { bridgeStructure?: string; bridgeColour?: string; boardwalk?: boolean } {
  const { bridge, tunnel } = layering(tags);
  if (!bridge) {
    return {};
  }
  const structure = tags["bridge:structure"];
  return { ...(structure && { bridgeStructure: structure }), ...(tags.colour && { bridgeColour: tags.colour }), ...(tags.bridge === "boardwalk" && !tunnel && { boardwalk: true }) };
}

function clearances(tags: Tags): { clearance?: number; roomUnder?: number } {
  const clearance = meters(tags["maxheight:physical"]) ?? meters(tags.maxheight);
  const roomUnder = layering(tags).bridge ? meters(tags.min_height) : undefined;
  return { ...(clearance !== undefined && { clearance }), ...(roomUnder !== undefined && { roomUnder }) };
}

function layering(tags: Tags): { layer: number; bridge: boolean; tunnel: boolean } {
  const layer = Number.parseInt(tags.layer ?? "0", 10);
  return {
    layer: Number.isFinite(layer) ? layer : 0,
    bridge: tags.bridge !== undefined && tags.bridge !== "no",
    // a passage through a building is on the ground
    tunnel: tags.tunnel !== undefined && tags.tunnel !== "no" && tags.tunnel !== "building_passage",
  };
}

export function truthy<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], false | "" | 0 | null | undefined> } {
  const kept: { [K in keyof T]?: Exclude<T[K], false | "" | 0 | null | undefined> } = {};
  for (const key in fields) {
    const value = fields[key];
    if (isTruthy(value)) {
      kept[key] = value;
    }
  }
  return kept;
}

function isTruthy<V>(value: V): value is Exclude<V, false | "" | 0 | null | undefined> {
  return Boolean(value);
}

function optionalName(tags: Tags): { name?: string } {
  return tags.name ? { name: tags.name } : {};
}

/** Motorways and roundabouts are one-way unless tagged otherwise */
function oneway(tags: Tags): { oneway?: 1 | -1 } {
  const value = tags.oneway;
  if (value === "yes" || value === "1" || value === "true") {
    return { oneway: 1 };
  }
  if (value === "-1" || value === "reverse") {
    return { oneway: -1 };
  }
  if (value === undefined && (tags.highway === "motorway" || tags.junction === "roundabout" || tags.junction === "circular")) {
    return { oneway: 1 };
  }
  return {};
}

function preferredDirection(tags: Tags): { preferredDirection?: 1 | -1 } {
  const value = tags["railway:preferred_direction"];
  return value === "forward" ? { preferredDirection: 1 } : value === "backward" ? { preferredDirection: -1 } : {};
}

export function access(tags: Tags): { foot?: string; bicycle?: string; segregated?: boolean } {
  return {
    ...(tags.foot && { foot: tags.foot }),
    ...(tags.bicycle && { bicycle: tags.bicycle }),
    ...(tags.segregated === "yes" ? { segregated: true } : tags.segregated === "no" ? { segregated: false } : {}),
  };
}

export function motorAccess(tags: Tags): { motorVehicle?: string; service?: string; bus?: string; busBay?: "left" | "right" | "both" } {
  const value = tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle ?? tags.access;
  const bus = tags.bus ?? tags.psv;
  const bay = tags.bus_bay;
  return {
    ...(value && { motorVehicle: value }),
    ...(bus && { bus }),
    ...(tags.highway === "service" && tags.service && { service: tags.service }),
    ...((bay === "left" || bay === "right" || bay === "both") && { busBay: bay }),
  };
}

function lanesOf(tags: Tags): { lanes?: number } {
  const lanes = firstNumber(tags.lanes);
  return lanes !== undefined && Number.isInteger(lanes) && lanes > 0 ? { lanes } : {};
}

/** bus:lanes=* and psv:lanes=* list the lanes from the left */
function busLaneOf(tags: Tags): { busLane?: "left" | "right" } {
  const lanes = (tags["bus:lanes"] ?? tags["psv:lanes"])?.split("|").map((lane) => lane.trim() === "designated");
  if (!lanes || oneway(tags).oneway === undefined || lanes[0] === lanes[lanes.length - 1]) {
    return {};
  }
  return { busLane: lanes[0] ? "left" : "right" };
}

function maxHeight(tags: Tags): { maxHeight?: number } {
  const height = meters(tags.maxheight);
  return height === undefined ? {} : { maxHeight: height };
}

function isParkingKind(value: string | undefined): value is ParkingSide["kind"] {
  return value === "lane" || value === "street_side";
}

function isOrientation(value: string | undefined): value is NonNullable<ParkingSide["orientation"]> {
  return value === "parallel" || value === "diagonal" || value === "perpendicular";
}

/** The value of the older parking:lane:<side>=* is the cars' orientation, not where they stand */
function parkingSide(tags: Tags, side: "left" | "right"): ParkingSide | undefined {
  const kind = tags[`parking:${side}`] ?? tags["parking:both"];
  if (kind !== undefined) {
    const orientation = tags[`parking:${side}:orientation`] ?? tags["parking:both:orientation"];
    return isParkingKind(kind) ? { kind, ...(isOrientation(orientation) && { orientation }) } : undefined;
  }
  const older = tags[`parking:lane:${side}`] ?? tags["parking:lane:both"];
  if (!isOrientation(older)) {
    return undefined;
  }
  const position = tags[`parking:lane:${side}:${older}`] ?? tags[`parking:lane:both:${older}`];
  const besideCarriageway = position === "street_side" || position === "lay_by" || position === "on_kerb";
  return { kind: besideCarriageway ? "street_side" : "lane", orientation: older };
}

function parkingOf(tags: Tags): { parking?: { left?: ParkingSide; right?: ParkingSide } } {
  const left = parkingSide(tags, "left");
  const right = parkingSide(tags, "right");
  return left || right ? { parking: { ...(left && { left }), ...(right && { right }) } } : {};
}

export function sidewalks(tags: Tags): { sidewalks?: Sidewalks } {
  const side = (value: string | undefined) => (value === "yes" ? "yes" : value === "no" || value === "none" ? "no" : value === "separate" ? "separate" : undefined);
  const both = tags.sidewalk ?? tags["sidewalk:both"];
  if (both === "both" || both === "yes") {
    return { sidewalks: "both" };
  }
  if (both === "left" || both === "right" || both === "separate") {
    return { sidewalks: both };
  }
  if (both === "no" || both === "none") {
    return { sidewalks: "none" };
  }
  const left = side(tags["sidewalk:left"]);
  const right = side(tags["sidewalk:right"]);
  if (left === "yes" || right === "yes") {
    return { sidewalks: left === "yes" && right === "yes" ? "both" : left === "yes" ? "left" : "right" };
  }
  if (left === "separate" || right === "separate") {
    return { sidewalks: "separate" };
  }
  return left === "no" && right === "no" ? { sidewalks: "none" } : {};
}

export function meters(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const [, digits, unit] = /^\s*(\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/.exec(value) ?? [];
  if (digits === undefined) {
    return undefined;
  }
  const amount = Number(digits.replace(",", "."));
  return unit === "ft" || unit === "'" ? amount * 0.3048 : amount;
}

/** The first of a list such as "3;4" */
export function firstNumber(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const first = firstOf(value.split(";")).trim();
  const n = Number(first.replace(",", "."));
  return first !== "" && Number.isFinite(n) ? n : undefined;
}

export function shapeOf(element: OsmElement, toPoint: (at: LatLon) => Point): { osm: string; points: Point[]; closed: boolean } | undefined {
  if (element.type === "node" && element.lat !== undefined && element.lon !== undefined) {
    return { osm: `n${element.id}`, points: [toPoint({ lat: element.lat, lon: element.lon })], closed: false };
  }
  if (element.type !== "way" || !element.geometry) {
    return undefined;
  }
  const points = dedupe(element.geometry.map(toPoint));
  return points.length < 2 ? undefined : { osm: `w${element.id}`, points, closed: isClosed(element.geometry) && points.length >= 3 };
}

export function isClosed(geometry: LatLon[]): boolean {
  return geometry.length >= 4 && sameLatLon(firstOf(geometry), lastOf(geometry));
}

function sameLatLon(a: LatLon, b: LatLon): boolean {
  return a.lat === b.lat && a.lon === b.lon;
}
