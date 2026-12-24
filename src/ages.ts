// Older buildings have taller storeys, so a height counted from storeys is raised for them.
import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { LEVEL_HEIGHT_M, type Building } from "./osm.ts";
import { eraOf, type Built } from "./startDates.ts";

/** The height of a storey in a building, by when it was built, when that tells its era */
export function storeyHeight(built: Built): number {
  return eraOf(built, FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.oldStoreys)?.storey ?? LEVEL_HEIGHT_M;
}

/**
 * Makes storeys of old buildings whose height is counted from storeys taller. Parts keep their height so that
 * the parts of a building still meet. The heights stay marked as counted from storeys, for a measured one to replace.
 * Returns how many got taller.
 */
export function applyAges(buildings: Building[]): number {
  let taller = 0;
  for (const b of buildings) {
    const storey = storeyHeight(b);
    if (b.heightFromLevels && !b.part && !b.hasParts && storey !== LEVEL_HEIGHT_M) {
      const roof = b.roofHeight ?? 0;
      b.height = roof + ((b.height - roof) * storey) / LEVEL_HEIGHT_M;
      taller++;
    }
  }
  return taller;
}
