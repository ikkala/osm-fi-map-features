import type { Rail, Road } from "./osm.ts";

export type Way = Road | Rail;

/** People: on foot, by bicycle or on horseback */
export type WayUser = "people" | "vehicles" | "trams" | "trains";

export const WALKWAYS: ReadonlySet<string> = new Set(["footway", "pedestrian", "cycleway", "path", "track", "bridleway", "steps", "corridor"]);
export const TRAMWAYS: ReadonlySet<string> = new Set(["tram", "light_rail"]);

/** The ballast's, which a railway's bridge deck, lid and room in a tunnel are as wide as */
export const RAIL_WIDTH_M = 3;
/** How far a way's room in a tunnel reaches past its sides */
export const ROOM_SIDE_M = 1;
/** How far a bridge's deck reaches past its way's sides */
export const DECK_EDGE_M = 0.5;
export const DECK_THICKNESS_M = 1;
/** How far a cut tunnel's lid reaches past its way's sides */
export const LID_EDGE_M = 2;
export const LID_THICKNESS_M = 0.5;
/** A bored tunnel's */
export const ROOF_THICKNESS_M = 1;

/** Where the map chooses the depth. A tram's is a train's, as both run under an overhead line */
export const BORED_TUNNEL_CLEARANCE_M: Readonly<Record<WayUser, number>> = { people: 3, vehicles: 4.8, trams: 6, trains: 6 };
/**
 * The least room a way keeps under a cover that the data fixes (a bridge's deck, a cut's lid): for the users' tallest
 * vehicles, a lorry, a tram, a train with its overhead line
 */
export const FIXED_COVER_CLEARANCE_M: Readonly<Record<WayUser, number>> = { people: 2.7, vehicles: 4.2, trams: 4, trains: 5.5 };
/** The room under a cut's lid fitted down to the decks over it: a person's, a bus's, a tram's, a train's */
export const FITTED_LID_CLEARANCE_M: Readonly<Record<WayUser, number>> = { people: 2.2, vehicles: 3.5, trams: FIXED_COVER_CLEARANCE_M.trams, trains: 4.8 };
/** A lower maxheight=* is a mistake in the data */
export const MIN_ROAD_CLEARANCE_M = 2.2;
/**
 * A tramway goes down into a cut where a deck leaves it less than this. More than its least room, with which one of
 * two tracks side by side under a deck could stay up beside the other's cut
 */
export const TRAM_CUT_CLEARANCE_M = 4.7;
/** The steepest a way's ramps run, up to a bridge's deck or down into a cut (rise over run) */
export const GRADE: Readonly<Record<WayUser, number>> = { people: 0.08, vehicles: 0.06, trams: 0.03, trains: 0.03 };
/** The steepest of a bored tunnel's floor, which the ways of its network share: a road tunnel's */
export const TUNNEL_GRADE = 0.07;
/** Of corridors out of a tunnel, too */
export const STAIRS_GRADE = 0.6;

export function isRoad(way: Way): way is Road {
  return "width" in way;
}

export function userOf(way: Way): WayUser {
  if (isRoad(way)) {
    return WALKWAYS.has(way.kind) ? "people" : "vehicles";
  }
  return TRAMWAYS.has(way.kind) ? "trams" : "trains";
}

export function widthOf(way: Way): number {
  return isRoad(way) ? way.width : RAIL_WIDTH_M;
}

/** In meters, the grades as rise over run, the kinds as highway=* and railway=* values */
export const WAY_DIMENSIONS = {
  railWidth: RAIL_WIDTH_M,
  roomSide: ROOM_SIDE_M,
  deckEdge: DECK_EDGE_M,
  deckThickness: DECK_THICKNESS_M,
  lidEdge: LID_EDGE_M,
  lidThickness: LID_THICKNESS_M,
  roof: ROOF_THICKNESS_M,
  clearance: BORED_TUNNEL_CLEARANCE_M,
  minClearance: FIXED_COVER_CLEARANCE_M,
  grade: GRADE,
  walkways: [...WALKWAYS],
  tramways: [...TRAMWAYS],
} as const;
