import { drawableByFaces, profileFaces } from "./gambrelRoofs.ts";
import type { Building } from "./osm.ts";

export const SLOPES_PER_SIDE = 6;

/** Steps even in the arc's angle, so the slopes are shorter where it is steeper */
export function roundProfile(rise: number, run: number, slopes = SLOPES_PER_SIDE): [runShare: number, heightShare: number][] {
  const radius = (run * run + rise * rise) / (2 * rise);
  const halfArcRad = Math.asin(Math.min(1, run / radius));
  const profile: [number, number][] = [];
  for (let i = 0; i <= slopes; i++) {
    const x = i === slopes ? run : radius * Math.sin((halfArcRad * i) / slopes);
    const height = Math.sqrt(Math.max(0, radius * radius - x * x)) - (radius - rise);
    profile.push([x / run, i === slopes ? 0 : Math.max(0, height / rise)]);
  }
  return profile;
}

export function drawTaggedRounds(buildings: Building[]): number {
  let count = 0;
  for (const b of buildings) {
    if (!b.roofRound || b.roofAngle === undefined || b.roofHeight === undefined || !drawableByFaces(b)) {
      continue;
    }
    const angle = (b.roofAngle * Math.PI) / 180;
    // the same as profileFaces takes: half the outline's extent across the ridge
    const across = b.polygon.outer.map(([e, n]) => -e * Math.sin(angle) + n * Math.cos(angle));
    const run = (Math.max(...across) - Math.min(...across)) / 2;
    b.roofFaces = profileFaces(b.polygon.outer, angle, roundProfile(b.roofHeight, run));
    delete b.roofShape;
    delete b.roofAngle;
    count++;
  }
  return count;
}
