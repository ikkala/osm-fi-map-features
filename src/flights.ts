// The elevation model's 2 m grid has the edge of a slab or a terrace as a slope several meters wide, so the ends of a
// flight of a few risers up it are partway up the slope: the ground is made to step along the flight.
import { grownRect, RectGrid, type Point } from "./geometry.ts";
import { bounds, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { firstOf, lastOf } from "./sequences.ts";

const MIN_RISER_M = 0.12;
/** Where the ground past the ends is further apart than risers this tall climb, it is a slope going on */
const MAX_RISER_M = 0.2;
const LOOK_PAST_ENDS_M = 4;
const LOOK_STEP_M = 1;
const MIN_EXTRA_CLIMB_M = 0.2;
const REACH_PAST_ENDS_M = 3;
const SIDE_EASE_M = 1;
const STRAIGHT_M = 0.5;
const CELL_M = 50;

export interface FlightStep {
  way: string;
  top: Point;
  foot: Point;
  half: number;
  topHeight: number;
  footHeight: number;
}

export function flightSteps(roads: readonly Road[], heightAt: (e: number, n: number) => number | undefined): FlightStep[] {
  const flights: FlightStep[] = [];
  for (const way of roads) {
    const count = way.stepCount;
    if (way.kind !== "steps" || count === undefined || inTunnel(way) || isBridge(way) || way.layer !== 0 || way.line.length < 2) {
      continue;
    }
    const [a, c] = [firstOf(way.line), lastOf(way.line)];
    const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (length === 0) {
      continue;
    }
    const [ue, un] = [(c[0] - a[0]) / length, (c[1] - a[1]) / length];
    if (way.line.some(([e, n]) => Math.abs((e - a[0]) * un - (n - a[1]) * ue) > STRAIGHT_M)) {
      continue;
    }
    const [ha, hc] = [heightAt(...a), heightAt(...c)];
    if (ha === undefined || hc === undefined || Math.abs(ha - hc) >= count * MIN_RISER_M) {
      continue;
    }
    const [top, foot, out] = ha >= hc ? [a, c, -1] : [c, a, 1];
    const groundPast = (from: Point, sign: number) => {
      const heights: number[] = [];
      for (let d = LOOK_STEP_M; d <= LOOK_PAST_ENDS_M; d += LOOK_STEP_M) {
        const h = heightAt(from[0] + ue * sign * d, from[1] + un * sign * d);
        if (h !== undefined) {
          heights.push(h);
        }
      }
      return heights;
    };
    const topHeight = Math.max(Math.max(ha, hc), ...groundPast(top, out));
    const footHeight = Math.min(Math.min(ha, hc), ...groundPast(foot, -out));
    const climb = topHeight - footHeight;
    if (climb < Math.abs(ha - hc) + MIN_EXTRA_CLIMB_M || climb > count * MAX_RISER_M) {
      continue;
    }
    flights.push({ way: way.osm, top, foot, half: way.width / 2, topHeight, footHeight });
  }
  return flights;
}

export function stepAtFlights(
  heightAt: (e: number, n: number) => number | undefined,
  flights: readonly FlightStep[],
): (e: number, n: number) => number | undefined {
  if (flights.length === 0) {
    return heightAt;
  }
  const cells = new RectGrid<FlightStep>(CELL_M);
  for (const flight of flights) {
    cells.add(grownRect(bounds([flight.top, flight.foot]), REACH_PAST_ENDS_M + flight.half + SIDE_EASE_M), flight);
  }
  return (e, n) => {
    let height = heightAt(e, n);
    if (height === undefined) {
      return height;
    }
    for (const { top, foot, half, topHeight, footHeight } of cells.at([e, n])) {
      const length = Math.hypot(foot[0] - top[0], foot[1] - top[1]);
      const [ue, un] = [(foot[0] - top[0]) / length, (foot[1] - top[1]) / length];
      const along = (e - top[0]) * ue + (n - top[1]) * un;
      const side = Math.abs((e - top[0]) * un - (n - top[1]) * ue);
      if (along < -REACH_PAST_ENDS_M || along > length + REACH_PAST_ENDS_M || side > half + SIDE_EASE_M) {
        continue;
      }
      const target =
        along < 0
          ? Math.max(height, topHeight)
          : along <= length
            ? topHeight + ((footHeight - topHeight) * along) / length
            : Math.min(height, footHeight);
      const share = side <= half ? 1 : 1 - (side - half) / SIDE_EASE_M;
      height += (target - height) * share;
    }
    return height;
  };
}
