import { applyAges } from "./ages.ts";
import { applyRegister, BUILDING_REGISTER_ATTRIBUTION, fetchBuildingRegister } from "./buildingRegister.ts";
import { leaveOutOnDecks, openBarriers } from "./barriers.ts";
import { MAX_PLINTH_M, setBuildingBases } from "./bases.ts";
import { bareUnderBridges } from "./bareGround.ts";
import { DeckIndex } from "./deckIndex.ts";
import { inheritFromOutlines } from "./buildingParts.ts";
import { buildingSteps } from "./buildingSteps.ts";
import { setBridgeDecks } from "./bridges.ts";
import { onOutline, setOutlineDecks, standOnDecks } from "./decks.ts";
import { bicycleParkingQuery, parseBicycleParking } from "./bicycleParking.ts";
import type { Logger } from "./builder.ts";
import { businessQuery, parseBusinesses, placeBusinesses } from "./businesses.ts";
import type { SourceCache } from "./cache.ts";
import { coverCutTunnels, fitLidsToDecks } from "./cuts.ts";
import { toTm35fin } from "./elevation.ts";
import { assignEntrances, entranceQuery, guessEntrances, parseEntrances } from "./entrances.ts";
import { flightSteps, stepAtFlights, type FlightStep } from "./flights.ts";
import { estimateCycling, estimateFootfall } from "./footfall.ts";
import { mergeTrees, moveTreesOffWays, plantForests } from "./forests.ts";
import type { Ground, HeightAt } from "./ground.ts";
import { drawTaggedGambrels } from "./gambrelRoofs.ts";
import { drawTaggedRounds } from "./roundRoofs.ts";
import { grownRect, inRect, pointInPolygon, pointKey, simplifyLine, type Point, type Polygon, type Rect } from "./geometry.ts";
import { placeLamps } from "./lamps.ts";
import { fillLitWays } from "./litLamps.ts";
import { landmarkQuery, moveLandmarksOffWays, parseLandmarks } from "./landmarks.ts";
import { applyLaserShapes, type LaserRoofShape } from "./laserRoofShapes.ts";
import { fetchLaserRoofs, LASER_ATTRIBUTION } from "./laserScanning.ts";
import { fetchLaserTrees } from "./laserTrees.ts";
import { splitByMeasuredParts } from "./measuredParts.ts";
import type { OpenGround } from "./cells.ts";
import { ASKED_M, fetchGround, openGrounds } from "./openGround.ts";
import { fetchRoofColours, ORTHO_ATTRIBUTION } from "./ortho.ts";
import { bounds, LEVEL_HEIGHT_M, parseOsm, type Building, type GeoBox, type OsmElement, type OverpassResponse, type Tree } from "./osm.ts";
import { widenForParked } from "./parkedWidths.ts";
import { openBuildings, openDoorways, openRailHalls, type ThroughBuildings } from "./passages.ts";
import { pitchBoxes, setLevelTops } from "./pitches.ts";
import { setPlatformTops } from "./platforms.ts";
import { parsePlayEquipment, placePlayEquipment, playgroundQuery } from "./playgrounds.ts";
import { inTunnel, isBridge } from "./profile.ts";
import type { GeoPoint } from "./projection.ts";
import { raisePassagesUpSlopes, raisePassages } from "./raisedPassages.ts";
import { groundSteps, stepAtWalls, type GroundStep } from "./retainingWalls.ts";
import { withoutCourseWater } from "./rides.ts";
import { applyRoofTops, fetchRoofTops, measurable, type RoofTopSource } from "./roofTops.ts";
import { dropStepsInParts, setStaircaseDecks } from "./stairs.ts";
import { placeStreetNodes } from "./streets.ts";
import { parseStreetFurniture, placeStreetFurniture, streetFurnitureQuery } from "./streetFurniture.ts";
import { setTrackBeds } from "./trackbeds.ts";
import { fetchTreeRegister, type RegisterTree, type TreeRegisterSource } from "./treeRegister.ts";
import { solveFloors, type KnownFloor } from "./floors.ts";
import type { SolveLp } from "./lp.ts";
import { fillOverUnderpasses } from "./underpasses.ts";
import { setPierDecks } from "./pierDecks.ts";
import { itemAt } from "./sequences.ts";
import { fitRoomsUnderDecks, openPortals, portalWallsAt, raiseToWalls, splitRampsOut, setTunnelRooms, tunnelNetwork, uncoverAtGrade } from "./tunnels.ts";
import { leastDecks, lowerUnderBridges, tramBedCeiling } from "./underbridges.ts";
import { parseWaterways, setWaterLevels, waterwayQuery, type WaterLevels } from "./waterways.ts";
import { parseFairways, waterRoutes, type Fairway, type WaterRoutes } from "./waterRoutes.ts";
import { tileName, tileRect, tilesRect, type TileKey } from "./tiles.ts";
import { GRADE, isRoad, userOf, type Way } from "./ways.ts";
import { assignWindows } from "./windows.ts";
import { messageOf } from "./json.ts";

const LINE_TOLERANCE_M = 0.3;

export interface Sources {
  cache: SourceCache;
  refresh: boolean;
  /** Maanmittauslaitos open interfaces' key, without which the stages that need it leave their work out */
  mmlApiKey: string | undefined;
  origin: GeoPoint;
  /** With the local edits of the OSM data applied */
  overpass(asked: { what: string; query: (box: GeoBox) => string; addNew?: boolean; report?: boolean }): Promise<{ cached: boolean; response: OverpassResponse }>;
  inPieces<T>(what: string, fetchPiece: (box: GeoBox) => Promise<{ cached: boolean } & T>, covers?: GeoBox): Promise<{ cached: boolean; pieces: T[] }>;
  /** Those within the part of the map being built */
  near<T extends GeoPoint>(points: T[]): T[];
  toMeters(latitude: number, longitude: number): Point;
  toGeo(point: Point): GeoPoint;
  uniques<T>(pieces: T[][]): T[];
}

export type OsmWorld = ReturnType<typeof parseOsm> & ThroughBuildings;

export function osmWorld(elements: OsmElement[], origin: GeoPoint, logger: Logger): OsmWorld {
  const parsed = parseOsm(elements, origin);
  const world = { ...parsed, ...openBuildings(parsed) };
  for (const warning of world.warnings) {
    logger.warn(`warning: ${warning}`);
  }
  const { features } = world;
  logger.log(`${dropStepsInParts(features.roads, features.buildings)} ways of steps inside steps mapped as building parts left out`);
  logger.log(`${widenForParked(features.roads)} streets widened for the cars parked on their carriageway`);
  // the points other ways join at are kept: tunnel networks are found by shared points
  const ways = [...features.roads, ...features.rails];
  const uses = new Map<string, number>();
  for (const way of ways) {
    for (const k of new Set(way.line.map(pointKey))) {
      uses.set(k, (uses.get(k) ?? 0) + 1);
    }
  }
  const joined = (p: Point) => (uses.get(pointKey(p)) ?? 0) > 1;
  for (const way of ways) {
    way.line = simplifyLine(way.line, LINE_TOLERANCE_M, joined);
  }
  for (const barrier of features.barriers) {
    barrier.line = simplifyLine(barrier.line, LINE_TOLERANCE_M);
  }
  return world;
}

/** The elevation model has no bare ground under the bridges */
export function bareStage(world: OsmWorld, ground: Ground, logger: Logger): void {
  const ways = [...world.features.roads, ...world.features.rails];
  ground.lay("bare", (below) => bareUnderBridges(ways, world.bridgeOutlines, below));
  logger.log(`${ways.filter(isBridge).length} bridge ways with the ground spanned across under them`);
}

export interface SteppedGround {
  steps: GroundStep[];
  flights: FlightStep[];
  ground: Ground;
}

/** The elevation model smooths retaining walls, and the edges flights of steps climb, into slopes */
export function groundStepStage(world: OsmWorld, ground: Ground, logger: Logger): SteppedGround {
  const { features } = world;
  let steps: GroundStep[] = [];
  ground.lay("walls", (below) => {
    steps = groundSteps(features.barriers, below);
    return stepAtWalls(below, steps);
  });
  const stepping = steps.filter((s) => s.footOut > 0 || s.topIn > 0);
  logger.log(`${new Set(stepping.map((s) => s.wall)).size} retaining walls step the ground, in ${stepping.length} stretches`);
  let flights: FlightStep[] = [];
  ground.lay("flights", (below) => {
    flights = flightSteps(features.roads, below);
    return stepAtFlights(below, flights);
  });
  logger.log(`${flights.length} flights of steps step the ground the model smooths`);
  return { steps, flights, ground };
}

export interface Tunnelled {
  ground: Ground;
}

export interface Covered {
  ground: Ground;
}

export function coverStage(world: OsmWorld, stepped: SteppedGround, logger: Logger): Covered {
  const { features } = world;
  const { ground } = stepped;
  const heightAt = ground.at("flights");
  logger.log(`${setTunnelRooms(features.roads)} tunnels get a lower room by their maxheight`);
  const covered = coverCutTunnels(features, heightAt);
  logger.log(`${covered.tunnels} tunnels in cuts get lids, ${covered.crossings} ways over them become bridges`);
  logger.log(`${uncoverAtGrade(features, heightAt)} tunnels run at the ground under buildings`);
  ground.lay("underpasses", (below) => {
    const filled = fillOverUnderpasses([...features.roads, ...features.rails], below);
    logger.log(`${filled.count} underpass tunnels get the gully over them filled`);
    return filled.heightAt;
  });
  return { ground };
}

export interface Spanned {
  ground: Ground;
}

/**
 * After the lids, as the ways over them are bridges, and before the tunnels' floors, which go under the decks. On the
 * ground before the portals' walls raise it: with no hump under the bridges to lift a tunnel's end into a deck
 */
export function spanStage(world: OsmWorld, covered: Covered, logger: Logger): Spanned {
  const { features, indoors, throughBuildings, bridgeOutlines } = world;
  const { ground } = covered;
  const heightAt = ground.at("underpasses");
  const ramps = (lines: Way[]) => lines.filter((l) => l.deck && !isBridge(l)).length;
  const least = leastDecks([...features.roads, ...features.rails], heightAt);
  const raised = new Set<Way>();
  const users = new Map<string, Set<string>>();
  for (const way of [...features.roads, ...features.rails]) {
    for (const p of way.line) {
      users.set(pointKey(p), (users.get(pointKey(p)) ?? new Set<string>()).add(userOf(way)));
    }
  }
  const crosses = (l: Way, p: Point) => [...(users.get(pointKey(p)) ?? [])].some((user) => user !== userOf(l));
  // the spans on one outline rise together
  const outlines = bridgeOutlines.map((o) => ({ osm: o.osm, polygon: o.polygon, box: bounds(o.polygon.outer) }));
  const outlineOf = new Map<Way, string>();
  for (const way of [...features.roads, ...features.rails].filter((w) => isBridge(w) && w.line.length >= 2)) {
    const box = bounds(way.line);
    const on = outlines.find((o) => onOutline(way.line, o.polygon, box, o.box));
    if (on) {
      outlineOf.set(way, on.osm);
    }
  }
  const inOutline = (p: Point) => outlines.some(({ polygon, box }) => inRect(p, box) && pointInPolygon(p, polygon));
  const room = { least: (l: Way) => least.get(l) ?? [], grade: (l: Way) => GRADE[userOf(l)], crosses, raised: (l: Way) => raised.add(l), outline: (l: Way) => outlineOf.get(l), inOutline };
  const stepped = setBridgeDecks(features.roads, heightAt, indoors, throughBuildings, room) + setBridgeDecks(features.rails, heightAt, indoors, undefined, room);
  logger.log(`${ramps(features.roads) + ramps(features.rails)} bridge approaches raised out of the hollows under bridges, ${stepped} decks' heights told by steps, ${raised.size} bridge ways raised for the room OSM tells under them: ${[...new Set([...raised].map((w) => w.osm))].join(", ")}`);
  return { ground };
}

export function tunnelStage(world: OsmWorld, spanned: Spanned, knownFloors: KnownFloor[], lp: SolveLp, logger: Logger): Tunnelled {
  const { features, bridgeOutlines, levels } = world;
  const { ground } = spanned;
  const heightAt = ground.at("underpasses");
  const decks = new DeckIndex([...features.roads, ...features.rails], bridgeOutlines);
  const network = tunnelNetwork(features, heightAt, levels);
  const solved = solveFloors(features, network, lp, (p) => decks.under(p), knownFloors, (p, layer) => decks.over(p, layer));
  for (const { way, bound, at, by } of solved.conflicts) {
    logger.warn(`tunnel floor misses its ${bound} at (${at[0].toFixed(1)}, ${at[1].toFixed(1)}): ${way} by up to ${by.toFixed(1)} m`);
  }
  const ramps = splitRampsOut(features.roads, network) + splitRampsOut(features.rails, network);
  logger.log(`${solved.floors} tunnel ways under hills and lakes get floors, ${ramps} ways out of their portals ramps, ${network.walls.length} stretches of ground raised over portals`);
  if (knownFloors.length > 0) {
    logger.log(`${solved.known} of ${knownFloors.length} known tunnel floors on a tunnel`);
  }
  const opened = openPortals(features.buildings, solved.basements, features.roads, heightAt);
  logger.log(`${solved.basements.length} tunnel ways go down into basements from portals in buildings, opening ${opened} walls`);
  // from here on, and in the tiles' heights, the ground over the tunnels' ends is raised to their portals' walls
  const wallsAt = portalWallsAt(network.walls);
  ground.lay("portals", (below) => raiseToWalls(below, wallsAt));
  return { ground };
}

export interface Decked {
  bridges: Way[];
}

export function deckStage(world: OsmWorld, tunnelled: Tunnelled, logger: Logger): Decked {
  const { features, bridgeOutlines, throughBuildings } = world;
  const heightAt = tunnelled.ground.at("portals");
  const decked = [...features.roads, ...features.rails];
  const outlined = setOutlineDecks(bridgeOutlines, decked, heightAt, (w) => GRADE[userOf(w)]);
  // setOutlineDecks pushes the ramps it splits off the ways onto `decked`
  for (const piece of decked.slice(features.roads.length + features.rails.length)) {
    if (isRoad(piece)) {
      features.roads.push(piece);
    } else {
      features.rails.push(piece);
    }
  }
  features.bridgeDecks = outlined.decks;
  logger.log(`${bridgeOutlines.length} bridge outlines, ${new Set(outlined.decks.map((d) => d.osm)).size} with decks for the ${outlined.ways} ways on them`);
  logger.log(`${fitLidsToDecks([...features.roads, ...features.rails], heightAt)} lids fitted to the decks over them`);
  // ways carried through buildings on a span open their walls from the deck up
  const carried = features.roads.filter((r) => r.deck && !isBridge(r) && throughBuildings(r));
  raisePassages(features.buildings, carried);
  logger.log(`${carried.length} ways through buildings carried on bridges' spans`);
  logger.log(`${setStaircaseDecks(features.roads, heightAt)} staircases with landings out of line with the ground get decks, one riser all the way`);
  // the decks stay straight: a way under one with too little room goes down into a cut
  const bridges = [...features.roads, ...features.rails].filter((w) => isBridge(w) && w.deck);
  const over = new Set<string>();
  const cuts =
    lowerUnderBridges(features.roads, bridges, bridgeOutlines, heightAt, over, features.rails, features.bridgeDecks) +
    lowerUnderBridges(features.rails, bridges, bridgeOutlines, heightAt, over, features.roads, features.bridgeDecks);
  logger.log(`${cuts} ways lowered into cuts under ${over.size} bridges too low over them (their ends may be too low): ${[...over].join(", ")}`);
  const built = new DeckIndex(bridges, bridgeOutlines, features.bridgeDecks);
  logger.log(`${fitRoomsUnderDecks(features.roads, (p, layer) => built.over(p, layer))} tunnels under bridges' decks get a lower room`);
  return { bridges };
}

export function bedStage(world: OsmWorld, tunnelled: Tunnelled, decked: Decked, logger: Logger): void {
  const { features, bridgeOutlines } = world;
  const heightAt = tunnelled.ground.at("portals");
  const beds = setTrackBeds(
    features.rails,
    heightAt,
    tramBedCeiling(decked.bridges, bridgeOutlines, heightAt),
    features.roads.map((r) => r.line),
  );
  logger.log(`${beds} railway lines get smoothed track beds`);
  logger.log(`${setPlatformTops(features.areas, heightAt, features.rails)} railway platforms get their top`);
  logger.log(`${setLevelTops(features.areas, heightAt)} pitches and paved areas are level and get their top`);
}

export function pitchStage(world: OsmWorld, logger: Logger): void {
  const { features, pitches, floodlit } = world;
  features.pitches = pitchBoxes(pitches, features.areas, features.buildings, floodlit);
  logger.log(`${features.pitches.length} of ${pitches.length} pitches outdoors mapped as rectangles, ${features.pitches.filter((p) => p.floodlit).length} floodlit`);
}

export interface Registered {
  attributions: string[];
}

export async function registerStage(world: OsmWorld, sources: Sources, logger: Logger): Promise<Registered> {
  const { features } = world;
  const attributions: string[] = [];
  try {
    const asked = await sources.inPieces("building register", (box) => fetchBuildingRegister(box, sources));
    const register = sources.uniques(asked.pieces.map((p) => p.buildings));
    const match = applyRegister(features.buildings, sources.near(register), (r) => sources.toMeters(r.latitude, r.longitude));
    logger.log(
      `building register: ${register.length} buildings (${asked.cached ? "cached" : "fetched"}), ` +
        `${match.heights} heights, ${match.materials} wall materials and ${match.frames} frame materials set, ${match.unmatched} inside no OSM building, ` +
        `${match.elsewhere} mostly elsewhere (their storeys not taken), storeys left out of the count in ${match.attics} roofs and ` +
        `${match.uncounted} buildings, another wing's materials not taken in ${match.wings}, ` +
        `${match.adjoined} outlines without one took after one sharing a wall`,
    );
    if (match.matched > 0) {
      attributions.push(BUILDING_REGISTER_ATTRIBUTION);
    }
  } catch (err) {
    logger.warn(`warning: no building register data: ${messageOf(err)}`);
  }
  // the register gives the halls their heights, and the outlines their facades and years
  logger.log(`${openRailHalls(features.buildings, features.rails)} halls opened where railways run in`);
  logger.log(`${inheritFromOutlines(features.buildings)} building parts take a material, colour, frame, roof material or year from their outline`);
  return { attributions };
}

function mmlRequest(buildings: Building[], apiKey: string, sources: Sources, logger: Logger): [Polygon[], { apiKey: string; cache: SourceCache; refresh: boolean; log: (message: string) => void }] {
  const toTm = (ring: Point[]) => ring.map((p) => toTm35fin(sources.toGeo(p)));
  const outlines = buildings.map((b) => ({ outer: toTm(b.polygon.outer), holes: b.polygon.holes.map(toTm) }));
  return [outlines, { apiKey, cache: sources.cache, refresh: sources.refresh, log: (message) => logger.log(message) }];
}

/** After registerStage, where the parts take their outlines' roof colours, for those still without one */
export async function roofColourStage({ world, sources, logger }: { world: OsmWorld; sources: Sources; after: Registered; logger: Logger }): Promise<string[]> {
  const { mmlApiKey } = sources;
  if (!mmlApiKey) {
    return [];
  }
  const roofs = world.features.buildings.filter((b) => !b.hasParts && !b.roofColour);
  try {
    const { colours, cachedOutlines, fetchedSquares } = await fetchRoofColours(...mmlRequest(roofs, mmlApiKey, sources, logger));
    for (const [index, colour] of colours) {
      const roof = itemAt(roofs, index);
      roof.roofColour = colour;
      roof.roofColourFromPhoto = true;
    }
    logger.log(`orthophoto: ${colours.size} of ${roofs.length} roofs without roof:colour coloured (${cachedOutlines} cached, ${fetchedSquares} squares fetched)`);
    return colours.size > 0 ? [ORTHO_ATTRIBUTION] : [];
  } catch (err) {
    logger.warn(`warning: no roof colours from the orthophoto: ${messageOf(err)}`);
    return [];
  }
}

export async function openGroundStage(
  world: OsmWorld,
  sources: Sources,
  tiles: TileKey[],
  size: number,
  toTm: (e: number, n: number) => Point,
  logger: Logger,
): Promise<((tile: TileKey) => OpenGround) | undefined> {
  const { mmlApiKey: apiKey, cache, refresh } = sources;
  if (!apiKey) {
    return undefined;
  }
  const boxes = tiles.map((tile) => {
    const { minX, minY, maxX, maxY } = grownRect(tileRect(tile, size), ASKED_M);
    return bounds([toTm(minX, minY), toTm(minX, maxY), toTm(maxX, minY), toTm(maxX, maxY)]);
  });
  try {
    const { kindAt, cached, fetched } = await fetchGround(boxes, { apiKey, cache, refresh, log: (message) => logger.log(message) });
    logger.log(`the ground outside the areas told by the orthophoto (${cached} squares cached, ${fetched} fetched)`);
    return openGrounds(world.features, size, (e, n) => kindAt(...toTm(e, n)));
  } catch (err) {
    logger.warn(`warning: the orthophoto tells no ground: ${messageOf(err)}`);
    return undefined;
  }
}

export interface Windowed {
  windowed: number;
}

export function buildingLookStage({ world, logger }: { world: OsmWorld; after: Registered; logger: Logger }): Windowed {
  const { buildings } = world.features;
  // TODO: measure guessed heights and roof shapes from the MML laser scanning point cloud too, not only bring
  // measured tops down to it (laserScanning.ts; mind trees and newer buildings).
  const aged = applyAges(buildings);
  const dated = buildings.filter((b) => (b.year !== undefined || b.startDate !== undefined) && !b.hasParts).length;
  logger.log(`${dated} buildings have a year, ${aged} old ones with storeys taller than ${LEVEL_HEIGHT_M} m`);
  const estimated = buildings.filter((b) => b.heightEstimated && !b.hasParts).length;
  logger.log(`${estimated} buildings have a height estimated from their type and floor area`);
  const windowed = assignWindows(buildings);
  logger.log(`${windowed} of ${buildings.filter((b) => !b.hasParts).length} buildings get windows`);
  return { windowed };
}

/** After the windows, as doors are guessed for the buildings that have them */
export async function detailStage({ world, sources, logger }: { world: OsmWorld; sources: Sources; after: Windowed; logger: Logger }): Promise<Fairway[]> {
  const { features, playgrounds } = world;
  const { origin } = sources;
  let fairways: Fairway[] = [];
  try {
    const { response, cached } = await sources.overpass({ what: "OSM entrances", query: entranceQuery, addNew: true, report: false });
    const entrances = parseEntrances(response.elements, origin);
    const placed = assignEntrances(features.buildings, entrances);
    const guessed = guessEntrances(features.buildings, features.roads);
    logger.log(`${entrances.length} OSM entrances (${cached ? "cached" : "fetched"}), ${placed} on a building; doors guessed for ${guessed} buildings`);
  } catch (err) {
    logger.warn(`warning: no entrances: ${messageOf(err)}`);
  }
  // businesses after the entrances they show at
  try {
    const { response, cached } = await sources.overpass({ what: "OSM businesses", query: businessQuery, addNew: true, report: false });
    const businesses = parseBusinesses(response.elements, origin);
    const placed = placeBusinesses(features.buildings, businesses, features.roads);
    logger.log(
      `${businesses.length} OSM businesses (${cached ? "cached" : "fetched"}), ${placed.placed} in a building, ` +
        `${placed.fronts} of them showing on a wall (${placed.atDoors} at their door)`,
    );
  } catch (err) {
    logger.warn(`warning: no businesses: ${messageOf(err)}`);
  }
  try {
    const { response, cached } = await sources.overpass({ what: "playground equipment", query: playgroundQuery, addNew: true, report: false });
    const placed = placePlayEquipment(parsePlayEquipment(response.elements, origin), playgrounds);
    features.playEquipment = placed.equipment;
    logger.log(
      `${placed.equipment.length} pieces of playground equipment (${cached ? "cached" : "fetched"}) in ${playgrounds.length} playgrounds: ` +
        `${placed.merged} mapped twice merged, ${placed.rows} swings lined up in rows, ${placed.edges} with their playground's nearest edge`,
    );
  } catch (err) {
    logger.warn(`warning: no playground equipment: ${messageOf(err)}`);
  }
  try {
    const { response, cached } = await sources.overpass({ what: "landmarks", query: landmarkQuery, addNew: true, report: false });
    const found = parseLandmarks(response.elements, origin);
    Object.assign(features, found);
    fairways = parseFairways(response.elements, origin);
    const areas = features.areas.length;
    features.areas = withoutCourseWater(features.areas, found.rides);
    const lit = found.seamarks.filter((s) => s.light).length;
    logger.log(
      `landmarks (${cached ? "cached" : "fetched"}): ${found.seamarks.length} seamarks (${lit} lit), ${found.landmarks.length} masts, ` +
        `flagpoles, stones, fountains, artworks and memorials, ${found.piers.length} piers, ${found.dams.length} dams and weirs, ` +
        `${found.rides.length} rides and tracks (${areas - features.areas.length} water areas along flumes left to them), ` +
        `${found.powerLines.length} power lines, ${found.pistes.length} pistes, ${found.moorings.length} moorings, ` +
        `${found.boatStorages.length} boat storages, ${fairways.length} fairways`,
    );
  } catch (err) {
    logger.warn(`warning: no landmarks: ${messageOf(err)}`);
  }
  try {
    const { response, cached } = await sources.overpass({ what: "bicycle parkings", query: bicycleParkingQuery, addNew: true, report: false });
    features.bicycleParkings = parseBicycleParking(response.elements, origin);
    const capacity = features.bicycleParkings.reduce((sum, p) => sum + (p.capacity ?? 0), 0);
    logger.log(`${features.bicycleParkings.length} bicycle parkings (${cached ? "cached" : "fetched"}), ${capacity} places where OSM tells`);
  } catch (err) {
    logger.warn(`warning: no bicycle parking: ${messageOf(err)}`);
  }
  try {
    const { response, cached } = await sources.overpass({ what: "street furniture", query: streetFurnitureQuery, addNew: true, report: false });
    const { furniture, guardRails } = parseStreetFurniture(response.elements, origin);
    features.streetFurniture = furniture;
    for (const rail of guardRails) {
      rail.line = simplifyLine(rail.line, LINE_TOLERANCE_M);
    }
    features.barriers.push(...guardRails);
    logger.log(`${furniture.length} pieces of street furniture and bus stops, ${guardRails.length} guard rails (${cached ? "cached" : "fetched"})`);
  } catch (err) {
    logger.warn(`warning: no street furniture: ${messageOf(err)}`);
  }
  return fairways;
}

/** After detailStage, which finds the piers */
export function pierStage(world: OsmWorld, tunnelled: Tunnelled, logger: Logger): void {
  const { roads, piers = [] } = world.features;
  logger.log(`${setPierDecks(roads, piers, tunnelled.ground.at("portals"))} ways on piers that tell their height, and their gangways, lie on their decks`);
}

export interface BuildingGround {
  steps: GroundStep[];
  ground: Ground;
}

/**
 * Cuts the ground at buildings' walls out of the heaps the elevation model has against them. After detailStage, which
 * finds the dams.
 */
export function buildingGroundStage(world: OsmWorld, tunnelled: Tunnelled, logger: Logger): BuildingGround {
  const { features } = world;
  const water = features.areas.filter((a) => a.kind === "water").map((a) => a.polygon);
  const { ground } = tunnelled;
  let walls: GroundStep[] = [];
  ground.lay("buildings", (below) => {
    walls = buildingSteps(features.buildings, [...features.roads, ...features.rails], below, water, features.dams);
    return stepAtWalls(below, walls);
  });
  logger.log(`${new Set(walls.map((s) => s.wall)).size} buildings step the ground outside their walls, in ${walls.length} stretches`);
  return { steps: walls, ground };
}

/** The measured tops are above sea level, so they come after the bases; returns the attributions of the sources used */
export async function buildingHeightStage(
  world: OsmWorld,
  sources: Sources,
  tunnelled: Tunnelled,
  buildingGround: BuildingGround,
  roofTopSources: RoofTopSource[],
  logger: Logger,
): Promise<string[]> {
  const { features, covered } = world;
  const heightAt = tunnelled.ground.at("portals");
  const { mmlApiKey } = sources;
  const attributions: string[] = [];
  const lids = [...features.roads, ...features.rails].flatMap((w) => (w.lid ? [{ line: w.line, lid: w.lid }] : []));
  const raised: Building[] = [];
  const platforms = features.areas.filter((a) => a.kind === "platform");
  const ways = [...features.roads, ...features.rails].filter((w) => !inTunnel(w) && !isBridge(w));
  const based = setBuildingBases(features.buildings, heightAt, lids, raised, platforms, ways, buildingGround.ground.at("buildings"));
  logger.log(`${based} buildings stand at their OSM entrance or highest ground (at most ${MAX_PLINTH_M} m above their lowest)`);
  // buildings raised to a door up a slope are stair halls
  const openings = openDoorways(raised, covered, heightAt);
  logger.log(`${raised.length} buildings raised over a door up a slope, ${openings} openings where covered ways come in at their doors`);
  logger.log(`${raisePassagesUpSlopes(features.buildings, heightAt)} passage openings and rooms count from the ground up a slope`);
  const notRaised = features.buildings.filter((b) => !raised.includes(b));
  // a measured top may be a chimney's or a lantern's: it comes down to the laser scanning's roof
  let laserRoof: ((b: Building) => number | undefined) | undefined;
  let laserShape: ((b: Building) => LaserRoofShape | undefined) | undefined;
  if (mmlApiKey) {
    // the parts too, for their roofs' shapes
    const measured = notRaised.filter((b) => measurable(b) || (b.part && b.base !== undefined && !b.special && b.shelter === undefined && !b.lattice));
    try {
      const { roofs, shapes, cachedOutlines, fetchedSheets, failedSheets } = await fetchLaserRoofs(...mmlRequest(measured, mmlApiKey, sources, logger));
      const byBuilding = new Map<Building, number | undefined>(measured.map((b, index) => [b, roofs.get(index)]));
      laserRoof = (b) => byBuilding.get(b);
      const shapeByBuilding = new Map<Building, LaserRoofShape | undefined>(measured.map((b, index) => [b, shapes.get(index)]));
      laserShape = (b) => shapeByBuilding.get(b);
      logger.log(`laser scanning: ${roofs.size} of ${measured.length} roofs measured (${cachedOutlines} cached, ${fetchedSheets} sheets fetched${failedSheets > 0 ? `, ${failedSheets} failed` : ""})`);
    } catch (err) {
      logger.warn(`warning: no roofs from the laser scanning: ${messageOf(err)}`);
    }
  }
  let lowered = 0;
  for (const source of roofTopSources) {
    try {
      const asked = await sources.inPieces(source.title, (box) => fetchRoofTops(source, box, sources), source.covers);
      const parts = sources.uniques(asked.pieces.map((p) => p.parts));
      const ring = (points: GeoPoint[]) => points.map((p) => sources.toMeters(p.latitude, p.longitude));
      const nearParts = parts.filter((p) => sources.near(p.outer).length > 0);
      const measuredParts = nearParts.map((p) => ({ polygon: { outer: ring(p.outer), holes: p.holes.map(ring) }, top: p.top }));
      const split = splitByMeasuredParts(notRaised, measuredParts, features.roads);
      for (const part of split.parts) {
        features.buildings.push(part);
      }
      const match = applyRoofTops(notRaised, measuredParts, laserRoof);
      lowered += match.lowered;
      logger.log(
        `${source.title}: ${parts.length} parts (${asked.cached ? "cached" : "fetched"}), ${match.heights} buildings' heights measured ` +
          `(${match.roofs} given a hipped roof, ${match.lowered} down to the laser scanning's roof), ` +
          `${match.uncovered} too little covered, ${match.rejected} with tops fitting neither their storeys nor a roof, ` +
          `${split.split} split into ${split.parts.length} parts of their heights (${split.failed} that could not be cut, ` +
          `${split.slivers} whose slivers could not be)`,
      );
      if (match.heights > 0 || split.split > 0) {
        attributions.push(source.attribution);
      }
    } catch (err) {
      logger.warn(`warning: no data from the ${source.title}: ${messageOf(err)}`);
    }
  }
  // after the heights: a roof rises at most half of its building's
  const shaped = laserShape ? applyLaserShapes(notRaised, laserShape) : { pitched: 0, flattened: 0, gambrel: 0 };
  if (laserShape) {
    logger.log(`laser scanning: ${shaped.pitched} roofs given the pitched shape their points tell (${shaped.gambrel} gambrel), ${shaped.flattened} guessed ones told flat`);
  }
  if (lowered > 0 || shaped.pitched > 0 || shaped.flattened > 0) {
    attributions.push(LASER_ATTRIBUTION);
  }
  return attributions;
}

/** Once the buildings' heights are known, which the roofs' faces are drawn by */
export function gambrelStage(world: OsmWorld, logger: Logger): void {
  const gambrels = drawTaggedGambrels(world.features.buildings);
  const rounds = drawTaggedRounds(world.features.buildings);
  if (gambrels + rounds > 0) {
    logger.log(`${gambrels} roofs tagged gambrel and ${rounds} tagged round drawn so`);
  }
}

export function footfallStage(world: OsmWorld, logger: Logger): void {
  const { features } = world;
  const footfall = estimateFootfall(features.roads, features.buildings);
  logger.log(`footfall on ${footfall.ways} ways (${footfall.separate} streets with their sidewalks drawn apart get none)`);
  const cycling = estimateCycling(features.roads, features.buildings);
  logger.log(`cycling on ${cycling.ways} ways`);
}

/** Sets the register trees' heights and crowns; returns whether any was measured */
async function measureTrees(trees: RegisterTree[], osmTrees: Tree[], buildings: Building[], apiKey: string, sources: Sources, logger: Logger): Promise<boolean> {
  const upright = trees.filter(({ kind }) => kind !== "shrub");
  const known = upright.map((tree) => ({ at: toTm35fin(tree), ...(!tree.heightGuessed && { height: tree.height }) }));
  // an OSM tree at a register tree is the same one
  const others = mergeTrees(trees.map((tree) => ({ ...tree, point: sources.toMeters(tree.latitude, tree.longitude) })), osmTrees)
    .slice(trees.length)
    .filter(({ kind }) => kind !== "shrub")
    .map(({ point }) => ({ at: toTm35fin(sources.toGeo(point)), neighbourOnly: true }));
  const [outlines, options] = mmlRequest(buildings, apiKey, sources, logger);
  const { trees: measured, cachedSheets, fetchedSheets, failedSheets } = await fetchLaserTrees([...known, ...others], outlines.map((outline, k) => ({ outline, height: itemAt(buildings, k).height })), options);
  let crowns = 0;
  for (const [index, { height, crown }] of measured) {
    const tree = itemAt(upright, index);
    tree.height = height;
    if (crown !== undefined) {
      tree.crown = crown;
      crowns++;
    }
  }
  logger.log(
    `laser scanning: ${measured.size} of ${upright.length} register trees' heights measured, ${crowns} with their crowns ` +
      `(${cachedSheets} sheets cached, ${fetchedSheets} fetched${failedSheets > 0 ? `, ${failedSheets} failed` : ""})`,
  );
  return measured.size > 0;
}

export async function treeStage(world: OsmWorld, sources: Sources, treeSources: TreeRegisterSource[], logger: Logger): Promise<string[]> {
  const { features } = world;
  const attributions: string[] = [];
  const osmTrees = features.trees.length;
  const registerTrees: RegisterTree[] = [];
  for (const source of treeSources) {
    try {
      const asked = await sources.inPieces(source.title, (box) => fetchTreeRegister(source, box, sources), source.covers);
      const trees = sources.uniques(asked.pieces.map((p) => p.trees));
      logger.log(`${source.title}: ${trees.length} trees and shrubs (${asked.cached ? "cached" : "fetched"})`);
      registerTrees.push(...sources.near(trees));
      if (trees.length > 0) {
        attributions.push(source.attribution);
      }
    } catch (err) {
      logger.warn(`warning: no data from the ${source.title}: ${messageOf(err)}`);
    }
  }
  if (registerTrees.length > 0) {
    if (sources.mmlApiKey) {
      try {
        if (await measureTrees(registerTrees, features.trees, features.buildings, sources.mmlApiKey, sources, logger)) {
          attributions.push(LASER_ATTRIBUTION);
        }
      } catch (err) {
        logger.warn(`warning: no trees from the laser scanning: ${messageOf(err)}`);
      }
    }
    features.trees = mergeTrees(
      registerTrees.map(({ latitude, longitude, heightGuessed: _, ...tree }) => ({ point: sources.toMeters(latitude, longitude), ...tree })),
      features.trees,
    );
    logger.log(`${osmTrees - (features.trees.length - registerTrees.length)} of ${osmTrees} OSM trees at a register tree`);
  }
  const standing = features.trees.length;
  features.trees = moveTreesOffWays(features.trees, features.roads, features.rails);
  logger.log(`trees on ways moved beside them, ${standing - features.trees.length} with no room there left out`);
  return attributions;
}

export function streetStage({ world, heightAt, within, logger }: { world: OsmWorld; heightAt: HeightAt | undefined; after: Decked | undefined; within: Rect; logger: Logger }): void {
  const { features, streetNodes } = world;
  const water = features.areas.filter((area) => area.kind === "water").map((area) => area.polygon);
  const implied = fillLitWays(features.lamps, features.roads, features.rails, water, world.bridgeOutlines);
  logger.log(`${implied} street lamps put along lit ways where OSM has none near`);
  const lamps = placeLamps(features.lamps, features.roads);
  logger.log(
    `${features.lamps.length} street lamps: ${lamps.heights} with heights and ${lamps.facing} facing guessed from the street ` +
      `next to them, ${lamps.onDecks} on bridges`,
  );
  // the gates before the barriers, which open for them
  const { dropped } = placeStreetNodes(streetNodes, features);
  const furniture = placeStreetFurniture(features.streetFurniture ?? [], features.roads, features.buildings);
  logger.log(`${furniture.onWays} pieces of street furniture across their ways, ${furniture.sheltered} bus stops with their shelters mapped`);
  const openings = openBarriers(features);
  // a railing along a bridge stands on its deck, not on the ground under it
  const offDecks = heightAt ? leaveOutOnDecks(features, heightAt) : 0;
  logger.log(
    `${features.crossings.length} crossings, ${features.signals.length} traffic signals and ${features.gates.length} gates on their ways ` +
      `(${dropped} on none left out); ${openings} openings cut into fences and walls, ${offDecks} stretches on bridges and lids left out, ` +
      `in ${features.barriers.length} pieces`,
  );
  const planted = plantForests(features, within);
  logger.log(`${planted} trees and shrubs planted in woods and scrub`);
  const play = [...features.playEquipment, ...(features.streetFurniture ?? [])];
  const onDecks = standOnDecks(features.bridgeDecks, features.trees, features.lamps, play, features.landmarks, features.roads, features.rails, features.bicycleParkings);
  logger.log(
    `${onDecks.trees} trees, ${onDecks.lamps} more street lamps, ${onDecks.play} pieces of playground equipment or street furniture, ` +
      `${onDecks.parkings} bicycle parkings, ${onDecks.landmarks} landmarks on bridge decks, ${onDecks.aside} landmarks with no room there clear of their ways left out`,
  );
  const offWays = moveLandmarksOffWays(features.landmarks ?? [], features.roads, features.rails);
  logger.log(`${offWays.moved} landmarks on roads for vehicles and railways moved off them, ${offWays.leftOut} with no room beside them left out`);
}

export function waterRouteStage(world: OsmWorld, fairways: Fairway[], tiles: TileKey[], size: number, logger: Logger): WaterRoutes {
  const { features } = world;
  const names = new Set(tiles.map(tileName));
  const inMap = ([e, n]: Point) => names.has(tileName({ x: Math.floor(e / size), y: Math.floor(n / size) }));
  const water = features.areas.filter((area) => area.kind === "water").map((area) => area.polygon);
  const routes = waterRoutes(water, fairways, features, inMap, tilesRect(tiles, size));
  logger.log(`water routes: ${routes.nodes.length} nodes, ${routes.edges.length} edges, ${Object.keys(routes.harbours).length} harbours`);
  return routes;
}

/** The elevation model has the water's surface uneven */
export async function waterStage(world: OsmWorld, sources: Sources, after: BuildingGround, logger: Logger): Promise<WaterLevels | undefined> {
  try {
    const { response, cached } = await sources.overpass({ what: "OSM waterways", query: waterwayQuery, addNew: true, report: false });
    const lines = parseWaterways(response.elements, sources.origin);
    const water = setWaterLevels(world.features.areas, lines, after.ground.at("buildings"));
    after.ground.lay("water", (below) => (e, n) => water.levelAt([e, n]) ?? below(e, n));
    logger.log(
      `${lines.length} OSM waterways (${cached ? "cached" : "fetched"}), ${water.waterways.length} stretches of them in the water; ` +
        `${water.still} still waters level, ${water.flowing} flowing ones falling along their waterways, ${water.uneven} left uneven`,
    );
    return water;
  } catch (err) {
    logger.warn(`warning: no waterways: ${messageOf(err)}`);
    return undefined;
  }
}
