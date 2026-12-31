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
/** The most the server gives */
const PAGE_SIZE = 10000;
const MAX_PAGES = 10;

/**
 * julkisivumateriaali. "Lasi" (glass) is left out as unreliable: later permits for glazed parts seem to overwrite the
 * material. "Muu" (other) says nothing
 */
const FACADES: Record<string, string> = {
  Betoni: "concrete",
  Tiili: "brick",
  Metallilevy: "metal",
  Kivi: "stone",
  Puu: "wood",
};

/** kantavien_rakenteiden_rakennusaine: the load-bearing frame's material */
const FRAMES: Record<string, string> = {
  Betoni: "concrete",
  Tiili: "brick",
  Teräs: "steel",
  Puu: "wood",
};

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
  /** The floor area of all its storeys (m²) */
  area?: number;
  facade?: string;
  frame?: string;
  use?: BuildingUse;
  year?: number;
}

/** The register's placeholders for an unknown completion date */
const UNKNOWN_DATES = new Set(["1904-02-29", "1900-01-01"]);
const FIRST_CREDIBLE_YEAR = 1700;

export function parseBuildingRegister(response: unknown): RegisterBuilding[] {
  const result: RegisterBuilding[] = [];
  for (const { properties, longitude, latitude } of pointFeatures(response)) {
    // some demolished ("Purettu ...") buildings have only the date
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

function completionYear(date: string | undefined): number | undefined {
  const match = date?.match(/^(\d{4})-\d\d-\d\d/);
  if (!match || UNKNOWN_DATES.has(match[0])) {
    return undefined;
  }
  const year = Number(match[1]);
  return year >= FIRST_CREDIBLE_YEAR ? year : undefined;
}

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

function nextPage(page: unknown): string | undefined {
  for (const link of items(field(page, "links"))) {
    if (field(link, "rel") === "next") {
      return optionalString(field(link, "href"));
    }
  }
  return undefined;
}

/** Counts of OSM buildings, but unmatched of the register's */
export interface RegisterMatch {
  matched: number;
  heights: number;
  materials: number;
  frames: number;
  /** Those with uncounted storeys in a guessed pitched roof */
  attics: number;
  /** Those with uncounted storeys in the walls */
  uncounted: number;
  unmatched: number;
  /** Those whose register building is mostly elsewhere */
  elsewhere: number;
  /** Those whose register building is another wing's */
  wings: number;
  adjoined: number;
}

/**
 * A later wing's point may fall in the old one's outline: a register building completed further outside the years the
 * outline's start_date allows, with more floor area than it holds, is an adjoining outline's
 */
const WING_YEAR_SLACK = 5;

/** With more floor area on its storeys it is a car park under the ground, say, whose point is in its entrance's kiosk */
const ELSEWHERE_SHARE = 8;

/**
 * The register's count leaves out an attic or a half storey, which its floor area tells; but an area many times what
 * the storeys hold is elsewhere, and the count right
 */
const UNCOUNTED_MIN_LEVELS = 0.5;
const UNCOUNTED_MAX_SHARE = 3;
const MAX_ATTIC_LEVELS = 1;

/** OSM's values stay, and so do heights guessed by type */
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

function outlinesByPoint(outlines: Building[]): Map<string, Building[]> {
  const byPoint = new Map<string, Building[]>();
  for (const b of outlines) {
    for (const p of b.polygon.outer) {
      pushTo(byPoint, pointKey(p), b);
    }
  }
  return byPoint;
}

/** One register building may stand for several adjoining outlines, such as a row of houses */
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

/** A smaller one is a porch, a shed or a bin store rather than rooms of the building */
const MIN_ROOMS_M2 = 40;

/** For outlines without a register building of their own, such as a stairwell between two wings. Returns how many took something */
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
