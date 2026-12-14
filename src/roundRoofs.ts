// Round roofs (roof:shape=round): a barrel over the outline along the gabled roof's ridge, its section a circle's arc
// from eave to eave rising the roof's height, drawn by its faces (profileFaces) in ROUND_PIECES slopes on either side,
// so that the gable walls under it rise in the same arc.
import { drawableByFaces, profileFaces } from "./gambrelRoofs.ts";
import type { Building } from "./osm.ts";

/** The slopes on either side of a round roof's ridge */
export const ROUND_PIECES = 6;

/**
 * The profile of an arc rising `rise` over `run` (m, from the ridge to the eaves): [distance, share] from the ridge
 * out, as profileFaces takes it, at even steps of the arc's angle, so the slopes are shorter where it is steeper
 */
export function roundProfile(rise: number, run: number, pieces = ROUND_PIECES): [number, number][] {
  const radius = (run * run + rise * rise) / (2 * rise);
  const half = Math.asin(Math.min(1, run / radius));
  const profile: [number, number][] = [];
  for (let i = 0; i <= pieces; i++) {
    const x = i === pieces ? run : radius * Math.sin((half * i) / pieces);
    const height = Math.sqrt(Math.max(0, radius * radius - x * x)) - (radius - rise);
    profile.push([x / run, i === pieces ? 0 : Math.max(0, height / rise)]);
  }
  return profile;
}

/** Draws the gabled roofs OSM tags round (roofRound) by their faces, once their height is known. Returns how many. */
export function taggedRounds(buildings: Building[]): number {
  let count = 0;
  for (const b of buildings) {
    if (!b.roofRound || b.roofAngle === undefined || b.roofHeight === undefined || !drawableByFaces(b)) {
      continue;
    }
    const angle = (b.roofAngle * Math.PI) / 180;
    // from the ridge to the eaves: half the outline's extent across the ridge, as profileFaces takes it
    const across = b.polygon.outer.map(([e, n]) => -e * Math.sin(angle) + n * Math.cos(angle));
    const run = (Math.max(...across) - Math.min(...across)) / 2;
    b.roofFaces = profileFaces(b.polygon.outer, angle, roundProfile(b.roofHeight, run));
    delete b.roofShape;
    delete b.roofAngle;
    count++;
  }
  return count;
}
