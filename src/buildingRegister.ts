// Storeys, facade and frame materials, uses and completion years from SYKE's Ryhti building register (OGC API
// Features, one point per building, CC BY 4.0), applied to the OSM outlines the points fall in, and the uses and
// materials to generic outlines adjoining them without points of their own.
import { requestKey, type CacheOptions } from "./cache.ts";
import { partOutlines } from "./buildingParts.ts";
import { bounds, LEVEL_HEIGHT_M, truthy, type Building, type BuildingUse, type GeoBox } from "./osm.ts";
import { indexBoxes, inRect, pointInPolygon, pointKey, pushTo, ringArea, type Point } from "./geometry.ts";
import { field, items, optionalNumber, optionalString, pointFeatures } from "./json.ts";
import { inGeoBox } from "./projection.ts";
import { allows } from "./startDates.ts";
import { GENERIC_KINDS } from "./windows.ts";

export const BUILDING_REGISTER_ATTRIBUTION = "Building register © Finnish Environment Institute SYKE, Ryhti (CC BY 4.0)";

const ITEMS_URL = "https://paikkatiedot.ymparisto.fi/geoserver/ryhti_building/ogc/features/v1/collections/avoimet_rakennukset/items";
/** Features asked for a page; the server gives up to this many */
const PAGE_SIZE = 10000;
/** Pages to follow at most */
const MAX_PAGES = 10;

/**
 * julkisivumateriaali: facade materials. "Lasi" (glass) is left out as unreliable (later permits for glazed
 * parts seem to overwrite the material); "Muu" (other) says nothing.
 */
const FACADES: Record<string, string> = {
  Betoni: "concrete",
  Tiili: "brick",
  Metallilevy: "metal",
  Kivi: "stone",
  Puu: "wood",
};

/** kantavien_rakenteiden_rakennusaine: the load-bearing frame's material; "Muu" (other) says nothing */
const FRAMES: Record<string, string> = {
  Betoni: "concrete",
  Tiili: "brick",
  Teräs: "steel",
  Puu: "wood",
};

/** paaasiallinen_kayttotarkoitus: the register's main use classes */
const USES: Record<string, BuildingUse> = {
  Pientalo: "house",
  "Vapaa-ajan asuinrakennus": "holiday",
  Kerrostalo: "apartments",
  // shops, restaurants, hotels, schools, churches, hospitals, ...
  "Julkinen rakennus": "public",
  // offices, factories, warehouses and whatever is not classified
  "Toimisto-, tuotanto-, yhdyskuntatekniikan tai muut rakennukset": "work",
  Talousrakennus: "ancillary",
  Saunarakennus: "sauna",
};

export interface RegisterBuilding {
  latitude: number;
  longitude: number;
  floors?: number;
  /** kokonaisala: the floor area of all its storeys (m²) */
  area?: number;
  /** brick | concrete | wood | metal | stone */
  facade?: string;
  /** The load-bearing frame's material: brick | concrete | steel | wood */
  frame?: string;
  use?: BuildingUse;
  /** The year of the completion date */
  year?: number;
}

/** Placeholder completion dates that stand for an unknown one */
const UNKNOWN_DATES = new Set(["1904-02-29", "1900-01-01"]);
/** Completion years before this are errors */
const FIRST_YEAR = 1700;

/** Reads the standing buildings of a GeoJSON page of the register. */
export function parseBuildingRegister(response: unknown): RegisterBuilding[] {
  const result: RegisterBuilding[] = [];
  for (const { properties, longitude, latitude } of pointFeatures(response)) {
    // "Purettu ..." (demolished); some demolished ones have only the date
    const inUse = optionalString(field(properties, "kaytossaolo"));
    if (optionalString(field(properties, "purkamispaivamaara")) !== undefined || inUse?.startsWith("Purettu")) {
      continue;
    }
    const floors = optionalNumber(field(properties, "kerrosluku"));
    const area = optionalNumber(field(properties, "kokonaisala"));
    const facade = FACADES[optionalString(field(properties, "julkisivumateriaali")) ?? ""];
    const frame = FRAMES[optionalString(field(properties, "kantavien_rakenteiden_rakennusaine")) ?? ""];
    const use = USES[optionalString(field(properties, "paaasiallinen_kayttotarkoitus")) ?? ""];
    const year = completionYear(optionalString(field(properties, "valmistumispaivamaara")));
    result.push({
      longitude,
      latitude,
      ...(floors !== undefined && floors > 0 && { floors }),
      ...(area !== undefined && area > 0 && { area }),
      ...truthy({ facade, frame, use }),
      ...(year !== undefined && { year }),
    });
  }
  return result;
}

/** The year of a date such as "1965-05-01Z", unless the date stands for an unknown one */
function completionYear(date: string | undefined): number | undefined {
  const match = date?.match(/^(\d{4})-\d\d-\d\d/);
  if (!match || UNKNOWN_DATES.has(match[0])) {
    return undefined;
  }
  const year = Number(match[1]);
  return year >= FIRST_YEAR ? year : undefined;
}

/** Fetches the register's buildings in a box a page at a time, caching each page by its request. */
export async function fetchBuildingRegister(box: GeoBox, options: CacheOptions): Promise<{ buildings: RegisterBuilding[]; cached: boolean }> {
  const query = new URLSearchParams({
    f: "application/geo+json",
    limit: String(PAGE_SIZE),
    bbox: `${box.west},${box.south},${box.east},${box.north}`,
  });
  let url: string | undefined = `${ITEMS_URL}?${query}`;
  const buildings: RegisterBuilding[] = [];
  let cached = true;
  for (let page = 0; url !== undefined; page++) {
    if (page === MAX_PAGES) {
      throw new Error(`building register: more than ${MAX_PAGES * PAGE_SIZE} buildings in the box`);
    }
    const cacheKey = requestKey("ryhti-buildings", url, "json");
    let text = options.refresh ? undefined : await options.cache.get(cacheKey);
    if (text === undefined) {
      cached = false;
      const res = await fetch(url);
      text = await res.text();
      if (!res.ok || !text.startsWith("{")) {
        throw new Error(`building register request failed (${res.status}): ${text.slice(0, 500)}`);
      }
      await options.cache.put(cacheKey, text);
    }
    const json: unknown = JSON.parse(text);
    buildings.push(...parseBuildingRegister(json));
    url = nextPage(json);
  }
  return { buildings: inGeoBox(buildings, box), cached };
}

/** The link to a page's next page, if there is one */
function nextPage(page: unknown): string | undefined {
  for (const link of items(field(page, "links"))) {
    if (field(link, "rel") === "next") {
      return optionalString(field(link, "href"));
    }
  }
  return undefined;
}

export interface RegisterMatch {
  /** OSM buildings with register buildings inside */
  matched: number;
  /** Buildings whose estimated height the register replaced */
  heights: number;
  /** Buildings that got a wall material from the register */
  materials: number;
  /** Buildings that got a frame material from the register */
  frames: number;
  /** Buildings whose guessed pitched roof got the storeys the register's count leaves out (see UNCOUNTED_MAX_SHARE) */
  attics: number;
  /** Buildings without a pitched roof that got them as storeys */
  uncounted: number;
  /** Register buildings inside no OSM outline */
  unmatched: number;
  /** OSM buildings whose register buildings are mostly elsewhere, their storeys not taken */
  elsewhere: number;
  /** OSM buildings whose register building is another wing's (see WING_YEAR_SLACK), its materials not taken */
  wings: number;
  /** Generic outlines without a register building that took after one they share a wall with (takeAfterAdjoining) */
  adjoined: number;
}

/**
 * A register building spanning the outlines adjoining its own, with more floor area than its own holds on its
 * storeys, and completed more than this many years outside those its outline's start_date allows, is another of
 * them, such as a later wing whose point fell in the old one: its facade and frame are not taken.
 */
const WING_YEAR_SLACK = 5;

/**
 * A register building with this many times the floor area its outline holds on its storeys (and the outlines
 * adjoining it without one of their own, which it may span) is mostly elsewhere: a car park under the ground
 * whose point is in its entrance's kiosk. Its storeys are not the outline's.
 */
const ELSEWHERE_SHARE = 8;

/**
 * A register building with more floor area than its storeys hold on its outline has storeys its count leaves out,
 * above the ground as measured roof tops show (an attic, a storey and a half): from half a storey more, up to
 * UNCOUNTED_MAX_SHARE times what its storeys hold (beyond that the area is elsewhere and the count right). A
 * guessed pitched roof gets them in it, at most MAX_ATTIC_LEVELS; a building without one gets them as storeys.
 */
const UNCOUNTED_MIN_LEVELS = 0.5;
const UNCOUNTED_MAX_SHARE = 3;
const MAX_ATTIC_LEVELS = 1;

/**
 * Gives OSM buildings the storeys, facades, frames, uses and years of the register buildings inside them (most
 * storeys, most common facade, frame and use, earliest year); a part in an outline gets nothing, its outline does.
 * OSM values and heights guessed by type are kept, and storeys of register buildings mostly elsewhere (see
 * ELSEWHERE_SHARE) are not taken; generic outlines with none take after one adjoining them (takeAfterAdjoining).
 * toPoint maps a register building to map meters.
 */
export function applyRegister(buildings: Building[], register: RegisterBuilding[], toPoint: (r: RegisterBuilding) => Point): RegisterMatch {
  const inside = new Map<Building, RegisterBuilding[]>();
  let unmatched = 0;
  // a register building is the whole building: its parts take after the outline (inheritFromOutlines)
  const inOutline = partOutlines(buildings);
  const boxes = buildings.filter((b) => !inOutline.has(b)).map((b) => ({ b, box: bounds(b.polygon.outer) }));
  const points = register.map(toPoint);
  const near = indexBoxes(boxes.map(({ box }) => box), bounds(points));
  for (const [i, r] of register.entries()) {
    const p = points[i];
    let found = false;
    for (const { b, box } of near({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }).map((index) => boxes[index])) {
      if (inRect(p, box) && pointInPolygon(p, b.polygon)) {
        pushTo(inside, b, r);
        found = true;
      }
    }
    if (!found) {
      unmatched++;
    }
  }
  const result: RegisterMatch = { matched: inside.size, heights: 0, materials: 0, frames: 0, unmatched, elsewhere: 0, attics: 0, uncounted: 0, wings: 0, adjoined: 0 };
  const outlines = boxes.map(({ b }) => b);
  const byPoint = outlinesByPoint(outlines);
  const hasOwn = (b: Building) => inside.has(b);
  const groundArea = adjoiningArea(byPoint, hasOwn);
  for (const [b, rs] of inside) {
    const area = rs.reduce((sum, r) => sum + (r.area ?? 0), 0);
    const most = Math.max(0, ...rs.map((r) => r.floors ?? 0));
    const ground = groundArea(b);
    const elsewhere = most > 0 && area > ground * most * ELSEWHERE_SHARE;
    if (elsewhere) {
      result.elsewhere++;
    }
    let floors = elsewhere ? 0 : most;
    if (b.heightEstimated && !b.heightByType && !b.part && floors > 0) {
      const uncounted = area / ground - floors;
      if (uncounted >= UNCOUNTED_MIN_LEVELS && area < ground * floors * UNCOUNTED_MAX_SHARE) {
        if (b.roofShape && b.roofHeightEstimated) {
          b.roofLevels = Math.min(Math.round(uncounted), MAX_ATTIC_LEVELS);
          b.roofHeight = b.roofLevels * LEVEL_HEIGHT_M;
          result.attics++;
        } else if (!b.roofShape) {
          floors += Math.round(uncounted);
          result.uncounted++;
        }
      }
      b.height = Math.max(floors * LEVEL_HEIGHT_M + (b.roofHeight ?? 0), b.minHeight + LEVEL_HEIGHT_M);
      delete b.heightEstimated;
      b.heightFromLevels = true;
      result.heights++;
    }
    if (b.levels === undefined && !b.part && b.minHeight === 0 && floors > 0) {
      b.levels = floors;
    }
    const use = mostCommon(rs.map((r) => r.use).filter((u) => u !== undefined));
    if (use) {
      b.use = use;
    }
    // a completion year start_date does not allow is the register's error, or another building's
    const { startDate } = b;
    const years = rs
      .map((r) => r.year)
      .filter((y) => y !== undefined)
      .filter((y) => startDate === undefined || allows(startDate, y));
    if (b.year === undefined && years.length > 0) {
      b.year = Math.min(...years);
    }
    const ownArea = floorArea(b);
    const wing = (r: RegisterBuilding) =>
      startDate !== undefined &&
      r.year !== undefined &&
      !allows(startDate, r.year, WING_YEAR_SLACK) &&
      ground > ownArea &&
      (r.area ?? 0) > ownArea * (r.floors ?? 1);
    const own = rs.filter((r) => !wing(r));
    if (rs.some((r) => wing(r) && (r.facade !== undefined || r.frame !== undefined))) {
      result.wings++;
    }
    const facade = mostCommon(own.map((r) => r.facade).filter((f) => f !== undefined));
    if (facade && (!b.material || b.materialEstimated)) {
      b.material = facade;
      delete b.materialEstimated;
      result.materials++;
    }
    const frame = mostCommon(own.map((r) => r.frame).filter((f) => f !== undefined));
    if (frame) {
      b.frameMaterial = frame;
      result.frames++;
    }
  }
  result.adjoined = takeAfterAdjoining(outlines, byPoint, hasOwn);
  return result;
}

/** The outlines at each point of theirs */
function outlinesByPoint(outlines: Building[]): Map<string, Building[]> {
  const byPoint = new Map<string, Building[]>();
  for (const b of outlines) {
    for (const p of b.polygon.outer) {
      pushTo(byPoint, pointKey(p), b);
    }
  }
  return byPoint;
}

/**
 * The floor area of an outline and of those adjoining it (sharing a point), and so on, that have no register
 * building of their own (hasOwn): one register building may stand for several outlines, such as a row of houses.
 */
function adjoiningArea(byPoint: Map<string, Building[]>, hasOwn: (b: Building) => boolean): (b: Building) => number {
  return (start) => {
    const group = new Set([start]);
    const todo = [start];
    for (let b = todo.pop(); b !== undefined; b = todo.pop()) {
      for (const p of b.polygon.outer) {
        for (const next of byPoint.get(pointKey(p)) ?? []) {
          if (!group.has(next) && !hasOwn(next)) {
            group.add(next);
            todo.push(next);
          }
        }
      }
    }
    return [...group].reduce((sum, b) => sum + floorArea(b), 0);
  };
}

/** An adjoining outline smaller than this (m²) is a porch, a shed or a bin store rather than rooms of the building */
const MIN_ROOMS_M2 = 40;

/**
 * An outline of a generic kind without a register building of its own (hasOwn) takes the use, facade and frame of
 * the one with a register building it shares the longest wall with, as one register building may stand for several
 * outlines (adjoiningArea), such as a stairwell between two wings; one smaller than MIN_ROOMS_M2 takes no use.
 * Special buildings and open structures take nothing. Returns how many took something.
 */
function takeAfterAdjoining(outlines: Building[], byPoint: Map<string, Building[]>, hasOwn: (b: Building) => boolean): number {
  let count = 0;
  for (const b of outlines) {
    if (hasOwn(b) || !GENERIC_KINDS.has(b.kind) || b.special || b.shelter !== undefined || b.lattice) {
      continue;
    }
    const lender = longestSharedWall(b, byPoint, hasOwn);
    if (lender === undefined) {
      continue;
    }
    let took = false;
    if (lender.use !== undefined && floorArea(b) >= MIN_ROOMS_M2) {
      b.use = lender.use;
      took = true;
    }
    if (lender.material !== undefined && !lender.materialEstimated && (b.material === undefined || b.materialEstimated)) {
      b.material = lender.material;
      delete b.materialEstimated;
      took = true;
    }
    if (lender.frameMaterial !== undefined && b.frameMaterial === undefined) {
      b.frameMaterial = lender.frameMaterial;
      took = true;
    }
    if (took) {
      count++;
    }
  }
  return count;
}

/** Of the outlines that may lend (lends), the one b shares the longest wall with: b's edges between points of both */
function longestSharedWall(b: Building, byPoint: Map<string, Building[]>, lends: (other: Building) => boolean): Building | undefined {
  const ring = b.polygon.outer;
  const walls = new Map<Building, number>();
  for (const [i, p] of ring.entries()) {
    const q = ring[(i + 1) % ring.length];
    const atQ = byPoint.get(pointKey(q)) ?? [];
    for (const other of byPoint.get(pointKey(p)) ?? []) {
      if (other !== b && lends(other) && atQ.includes(other)) {
        walls.set(other, (walls.get(other) ?? 0) + Math.hypot(q[0] - p[0], q[1] - p[1]));
      }
    }
  }
  let longest: Building | undefined;
  let length = 0;
  for (const [other, wall] of walls) {
    if (wall > length) {
      longest = other;
      length = wall;
    }
  }
  return longest;
}

/** An outline's area without its holes */
function floorArea(b: Building): number {
  return Math.abs(ringArea(b.polygon.outer)) - b.polygon.holes.reduce((sum, h) => sum + Math.abs(ringArea(h)), 0);
}

function mostCommon<T extends string>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const v of values) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: T | undefined;
  let bestCount = 0;
  for (const [v, count] of counts) {
    if (count > bestCount) {
      best = v;
      bestCount = count;
    }
  }
  return best;
}
