// A street's width where cars park on its carriageway (parking:*=lane) and OSM does not tell the width: its kind's
// has no room for them, so it is widened to a lane for each way it is driven beside them, as far as the walkways drawn
// along both its sides leave room, and up to the nearer of them where only a strip would be left: cars park at its
// kerb. A street without walkways keeps its width: nothing tells how far it may reach.
import { grownRect, segmentGrid, type Point } from "./geometry.ts";
import { bounds, LANE_WIDTH_M, type ParkingSide, type Road } from "./osm.ts";
import { WALKWAYS } from "./ways.ts";

/** The carriageway (m) cars parked on it take, by how they stand */
const PARKED_M = { parallel: 2.3, diagonal: 5.4, perpendicular: 5.5 } as const;
/** Walkways are looked for this far (m) from the street's line, at points this far (m) apart along it */
const REACH_M = 15;
const STEP_M = 5;
/** Left between the street and the nearer walkway, this much (m) or less is the street's */
const STRIP_M = 2;
/** A walkway within this of the street's direction (cosine of the angle) runs along it */
const PARALLEL_COS = Math.cos((20 * Math.PI) / 180);

function parkedWidth(side: ParkingSide | undefined): number {
  return side?.kind === "lane" ? PARKED_M[side.orientation ?? "parallel"] : 0;
}

/** Widens the streets cars park on; returns how many */
export function widenForParked(roads: readonly Road[]): number {
  const wanted = roads.flatMap((road) => {
    const parked = parkedWidth(road.parking?.left) + parkedWidth(road.parking?.right);
    const width = parked + Math.max(road.lanes ?? 0, road.oneway === undefined ? 2 : 1) * LANE_WIDTH_M;
    return parked > 0 && !road.widthTagged && !road.bridge && !road.tunnel && width > road.width ? [{ road, width }] : [];
  });
  if (wanted.length === 0) {
    return 0;
  }
  const over = bounds(wanted.flatMap(({ road }) => road.line));
  const walkways = segmentGrid(
    roads.filter((r) => WALKWAYS.has(r.kind) && !r.bridge && !r.tunnel).map((r) => ({ line: r.line, half: r.width / 2 })),
    2 * REACH_M,
    grownRect(over, REACH_M),
    REACH_M,
  );
  let widened = 0;
  for (const { road, width } of wanted) {
    const room = 2 * Math.min(...roomBeside(road.line, (p) => walkways.at(p)));
    const fitting = Math.floor((room - width <= 2 * STRIP_M ? room : width) * 100) / 100;
    if (fitting > road.width) {
      road.width = fitting;
      widened += 1;
    }
  }
  return widened;
}

/**
 * The least room (m) right and left of a line up to the near edges of the walkways along it; none (0) on a side with
 * no walkway along it
 */
function roomBeside(line: Point[], walkwaysAt: (p: Point) => readonly { a: Point; b: Point; half: number }[]): [number, number] {
  let [right, left] = [Infinity, Infinity];
  for (let i = 0; i + 1 < line.length; i++) {
    const [[ae, an], [be, bn]] = [line[i], line[i + 1]];
    const length = Math.hypot(be - ae, bn - an);
    if (length === 0) {
      continue;
    }
    const [ue, un] = [(be - ae) / length, (bn - an) / length];
    const steps = Math.ceil(length / STEP_M);
    for (let k = 0; k <= steps; k++) {
      const [pe, pn] = [ae + ((be - ae) * k) / steps, an + ((bn - an) * k) / steps];
      for (const { a, b, half } of walkwaysAt([pe, pn])) {
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const [ve, vn] = [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
        const along = (pe - a[0]) * ve + (pn - a[1]) * vn;
        if (!(Math.abs(ve * ue + vn * un) >= PARALLEL_COS) || along < 0 || along > span) {
          continue;
        }
        const out = (a[0] + ve * along - pe) * un - (a[1] + vn * along - pn) * ue;
        const near = Math.max(0, Math.abs(out) - half);
        if (near <= REACH_M) {
          [right, left] = out > 0 ? [Math.min(right, near), left] : [right, Math.min(left, near)];
        }
      }
    }
  }
  return [Number.isFinite(right) ? right : 0, Number.isFinite(left) ? left : 0];
}
