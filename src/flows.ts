// The map's estimates are pulled towards a user's counts at use time rather than built into the map: the flows are a
// Derivative Database under the ODbL (see the README's Licences), the counts stay a database of their own.
import { FINNISH_DEFAULTS_MEASURED_IN_TAMPERE } from "./measuredDefaults.ts";
import { type Road } from "./osm.ts";
import { pushTo, type Point } from "./geometry.ts";
import { WALKWAYS } from "./ways.ts";
import { inTunnel } from "./profile.ts";
import { falloff } from "./footfall.ts";
import { itemAt, pairsOf } from "./sequences.ts";

export type FlowMode = "walking" | "cycling" | "driving";

export type FlowRoad = Pick<Road, "kind" | "line"> &
  Partial<Pick<Road, "osm" | "name" | "footfall" | "cycling" | "motorVehicle" | "service" | "sidewalks" | "tunnel" | "atGrade" | "passage" | "floor" | "lid">>;

/** A count at a point, made the year's average day */
export interface FlowCount {
  mode: FlowMode;
  point: Point;
  /** People or vehicles a day, both ways */
  daily: number;
  /** Walking and cycling: counted across the whole street; else on one path or sidewalk */
  whole: boolean;
}

/** People or vehicles a day at each point of the road's line; unset where no one goes that way */
export interface RoadFlows {
  /** Among the roads given */
  index: number;
  footfall?: number[];
  cycling?: number[];
  motor?: number[];
}

interface ModeSettings {
  estimateField?: "footfall" | "cycling";
  flowField: "footfall" | "cycling" | "motor";
  sameRoadReachM: number;
  otherRoadReachM: number;
  otherRoadPull: number;
  estimateWeight: number;
}

const MODES: FlowMode[] = ["walking", "cycling", "driving"];
const SETTINGS: Record<FlowMode, ModeSettings> = {
  walking: { estimateField: "footfall", flowField: "footfall", sameRoadReachM: 80, otherRoadReachM: 80, otherRoadPull: 0.3, estimateWeight: 0.1 },
  cycling: { estimateField: "cycling", flowField: "cycling", sameRoadReachM: 80, otherRoadReachM: 80, otherRoadPull: 0.3, estimateWeight: 0.1 },
  driving: { flowField: "motor", sameRoadReachM: 250, otherRoadReachM: 60, otherRoadPull: 0.2, estimateWeight: 0.05 },
};
/** Counts this far from a road can pull it */
export const FLOW_REACH_M = 250;
const MATCH_M = 25;
const IN_LINE_M = 6;

const DAILY_VEHICLES_BY_SERVICE: Record<string, number> = { parking_aisle: 30, driveway: 15, alley: 30, "drive-through": 40 };
const NOT_ALLOWED = new Set(["no", "private", "agricultural", "forestry", "emergency", "psv", "bus"]);
const FEW_ALLOWED = new Set(["destination", "delivery", "customers", "permit"]);
const FEW_ALLOWED_SHARE = 0.2;

/** Vehicles a day; 0 where cars may not drive and in tunnels neither on a floor nor under a lid */
export function estimateMotorTraffic(road: FlowRoad): number {
  const byKind = FINNISH_DEFAULTS_MEASURED_IN_TAMPERE.vehiclesByRoadKind;
  const byService = road.kind === "service" && road.service !== undefined ? DAILY_VEHICLES_BY_SERVICE[road.service] : undefined;
  const base = byService ?? byKind[road.kind] ?? 0;
  const hidden = inTunnel(road) && road.floor === undefined && road.lid === undefined;
  if (hidden || (road.motorVehicle !== undefined && NOT_ALLOWED.has(road.motorVehicle))) {
    return 0;
  }
  return road.motorVehicle !== undefined && FEW_ALLOWED.has(road.motorVehicle) ? base * FEW_ALLOWED_SHARE : base;
}

function restricted(road: FlowRoad): boolean {
  return road.motorVehicle !== undefined && FEW_ALLOWED.has(road.motorVehicle);
}

function estimates(road: FlowRoad, mode: FlowMode): number[] | undefined {
  const fieldName = SETTINGS[mode].estimateField;
  if (fieldName) {
    return road[fieldName];
  }
  const base = estimateMotorTraffic(road);
  return base > 0 ? road.line.map(() => base) : undefined;
}

interface Match {
  road: FlowRoad;
  at: Point;
  a: Point;
  b: Point;
  value: number;
}

type Grid = Map<string, { road: FlowRoad; a: Point; b: Point; valueAtA: number; valueAtB: number }[]>;

function segmentGrid(roads: FlowRoad[], mode: FlowMode): Grid {
  const cells: Grid = new Map();
  for (const road of roads) {
    const values = estimates(road, mode);
    if (!values) {
      continue;
    }
    for (const [k, [a, b]] of pairsOf(road.line).entries()) {
      const [[ae, an], [be, bn]] = [a, b];
      const segment = { road, a, b, valueAtA: itemAt(values, k), valueAtB: itemAt(values, k + 1) };
      for (let i = Math.floor(Math.min(ae, be) / MATCH_M); i <= Math.floor(Math.max(ae, be) / MATCH_M); i++) {
        for (let j = Math.floor(Math.min(an, bn) / MATCH_M); j <= Math.floor(Math.max(an, bn) / MATCH_M); j++) {
          pushTo(cells, `${i},${j}`, segment);
        }
      }
    }
  }
  return cells;
}

function nearestRoad(cells: Grid, [e, n]: Point): Match | undefined {
  let best: Match | undefined;
  let bestDistance = MATCH_M;
  const [ci, cj] = [Math.floor(e / MATCH_M), Math.floor(n / MATCH_M)];
  for (let i = ci - 1; i <= ci + 1; i++) {
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (const { road, a, b, valueAtA, valueAtB } of cells.get(`${i},${j}`) ?? []) {
        const [de, dn] = [b[0] - a[0], b[1] - a[1]];
        const lengthSq = de * de + dn * dn;
        const t = lengthSq > 0 ? Math.min(1, Math.max(0, ((e - a[0]) * de + (n - a[1]) * dn) / lengthSq)) : 0;
        const at: Point = [a[0] + de * t, a[1] + dn * t];
        const distance = Math.hypot(e - at[0], n - at[1]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = { road, at, a, b, value: valueAtA + (valueAtB - valueAtA) * t };
        }
      }
    }
  }
  return best;
}

function sameOrInLine(r: Match, road: FlowRoad, p: Point, mode: FlowMode): boolean {
  if ((r.road.osm !== undefined && r.road.osm === road.osm) || (r.road.name !== undefined && r.road.name === road.name)) {
    return true;
  }
  if (mode === "driving" || road.kind !== r.road.kind || !WALKWAYS.has(road.kind)) {
    return false;
  }
  const [a, b] = [r.a, r.b];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return length > 0 && Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / length <= IN_LINE_M;
}

/**
 * The flows of `roads` pulled towards `counts`, and whether any count matched. `others` are the roads counts
 * match on: `roads` and those around them, for counts near the area's edge.
 */
export function pullFlows(roads: FlowRoad[], others: FlowRoad[], counts: FlowCount[]): { flows: RoadFlows[]; counted: boolean } {
  const residuals: Record<FlowMode, (Match & { log: number })[]> = { walking: [], cycling: [], driving: [] };
  const grids = new Map<FlowMode, Grid>();
  for (const count of counts) {
    let grid = grids.get(count.mode);
    if (!grid) {
      grid = segmentGrid(others, count.mode);
      grids.set(count.mode, grid);
    }
    const match = nearestRoad(grid, count.point);
    // a motor count on a restricted road is of buses and deliveries, not cars
    if (!match || (count.mode === "driving" && restricted(match.road))) {
      continue;
    }
    const street = !WALKWAYS.has(match.road.kind) && match.road.kind !== "living_street";
    const sides = match.road.sidewalks === "left" || match.road.sidewalks === "right" ? 1 : 2;
    const daily = count.mode !== "driving" && street && !count.whole ? count.daily * sides : count.daily;
    residuals[count.mode].push({ ...match, log: Math.log(Math.max(daily, 1) / Math.max(match.value, 1)) });
  }

  const flows: RoadFlows[] = [];
  roads.forEach((road, index) => {
    const result: RoadFlows = { index };
    for (const mode of MODES) {
      const settings = SETTINGS[mode];
      const values = estimates(road, mode);
      if (!values) {
        continue;
      }
      if (mode === "driving" && restricted(road)) {
        result[settings.flowField] = values.map((value) => Math.round(value));
        continue;
      }
      const farthest = Math.max(settings.sameRoadReachM, settings.otherRoadReachM);
      result[settings.flowField] = values.map((value, i) => {
        const p = itemAt(road.line, i);
        let pull = 0;
        let weight = settings.estimateWeight;
        for (const r of residuals[mode]) {
          const distance = Math.hypot(r.at[0] - p[0], r.at[1] - p[1]);
          if (distance >= farthest) {
            continue;
          }
          const same = sameOrInLine(r, road, p, mode);
          const reach = same ? settings.sameRoadReachM : settings.otherRoadReachM;
          if (distance < reach) {
            const w = falloff(distance, reach) * (same ? 1 : settings.otherRoadPull);
            pull += w * r.log;
            weight += w;
          }
        }
        return Math.max(0, Math.round(value * Math.exp(pull / weight)));
      });
    }
    if (result.footfall || result.cycling || result.motor) {
      flows.push(result);
    }
  });
  return { flows, counted: residuals.walking.length + residuals.cycling.length + residuals.driving.length > 0 };
}
