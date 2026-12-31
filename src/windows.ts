import { partOutlines } from "./buildingParts.ts";
import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { orientedBox, ringArea } from "./geometry.ts";
import type { Building, BuildingUse, WindowStyle } from "./osm.ts";

/** building=* values; other kinds are too varied to guess */
const BY_KIND: Record<string, WindowStyle> = {
  apartments: "apartments",
  residential: "apartments",
  dormitory: "apartments",
  hotel: "apartments",
  house: "house",
  detached: "house",
  semidetached_house: "house",
  terrace: "house",
  bungalow: "house",
  allotment_house: "house",
  cabin: "house",
  farm: "house",
  office: "office",
  commercial: "office",
  retail: "office",
  mixed_use: "office",
  school: "office",
  college: "office",
  university: "office",
  kindergarten: "office",
  public: "office",
  civic: "office",
  government: "office",
  townhall: "office",
  hospital: "office",
  clinic: "office",
  fire_station: "office",
  police: "office",
};

/** Not work, which is offices and factories alike */
const BY_USE: Partial<Record<BuildingUse, WindowStyle>> = {
  house: "house",
  holiday: "house",
  apartments: "apartments",
  public: "office",
};

const HOMES: ReadonlySet<BuildingUse | undefined> = new Set(["house", "holiday", "apartments"]);

/** A larger one is a hall: a warehouse, a shop on glued beams */
const MAX_WOODEN_HOUSE_M2 = 500;

function byUse(b: Building): WindowStyle | undefined {
  if (b.use === "work") {
    if ((b.levels ?? 0) >= FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.officeLevels) {
      return "office";
    }
    return woodenHouse(b) ? "house" : undefined;
  }
  return b.use === undefined ? undefined : BY_USE[b.use];
}

/** A low work building of wood is a house put to work rather than a factory, few of which are of wood */
function woodenHouse(b: Building): boolean {
  const wooden = b.material === undefined ? b.frameMaterial === "wood" : b.material === "wood";
  return wooden && Math.abs(ringArea(b.polygon.outer)) <= MAX_WOODEN_HOUSE_M2;
}

/** building=* values that say nothing of what a building is */
export const GENERIC_KINDS: ReadonlySet<string> = new Set(["yes", "building"]);

const TOWER_HEIGHT_TO_LENGTH = 5;

export function assignWindows(buildings: Building[]): number {
  // a place of worship may be a parish's flats with its hall
  const special = (b: Building) => b.special === true && !(b.worship === true && HOMES.has(b.use));
  // not asked of a part in an outline: a bay or a stairwell may well be slender
  const tower = (b: Building) => special(b) || b.height - b.minHeight > TOWER_HEIGHT_TO_LENGTH * orientedBox(b.polygon.outer).length;
  const unusual = (b: Building) => special(b) || b.windowless === true || b.shelter !== undefined || b.material === "glass";
  const own = (b: Building): WindowStyle | undefined =>
    GENERIC_KINDS.has(b.kind) ? byUse(b) : BY_KIND[b.kind];
  const outlines = partOutlines(buildings.filter((b) => b.part || b.hasParts));
  let count = 0;
  for (const b of buildings) {
    const outline = outlines.get(b);
    let windows: WindowStyle | undefined;
    if (!b.hasParts && !unusual(b) && !tower(outline ?? b)) {
      const takesOutlines = b.part && GENERIC_KINDS.has(b.kind) && b.use === undefined;
      windows = !takesOutlines ? own(b) : outline && !unusual(outline) ? own(outline) : undefined;
    }
    if (windows !== undefined) {
      b.windows = windows;
      count++;
    } else {
      delete b.windows;
    }
  }
  return count;
}
