import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { LEVEL_HEIGHT_M, type Building } from "./osm.ts";
import { eraOf, type Built } from "./startDates.ts";

export function storeyHeight(built: Built): number {
  return eraOf(built, FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.oldStoreys)?.storey ?? LEVEL_HEIGHT_M;
}

/**
 * Older buildings have taller storeys. Parts keep their height so that the parts of a building still meet. The heights
 * stay marked as counted from storeys, for a measured one to replace. Returns how many got taller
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
