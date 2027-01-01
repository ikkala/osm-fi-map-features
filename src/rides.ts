// OSM seldom tells how high a ride's track runs, only its layer, so the heights are made up from the layers
import { distancesAlong, distanceToSegment, pointKey, pushTo, type Point, type Ring } from "./geometry.ts";
import type { Area } from "./osm.ts";
import { inTunnel } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";

/** Of the values of attraction=*, which also has animal, maze, ... */
export const RIDE_KINDS = new Set([
  "alpine_coaster", "amusement_ride", "big_wheel", "bumper_car", "carousel", "dark_ride", "drop_tower", "kiddie_ride",
  "log_flume", "pirate_ship", "river_rafting", "roller_coaster", "summer_toboggan", "swing_carousel", "train",
  "water_slide",
]);
/** Rides whose way is their course, also when closed (a train's loop) */
export const COURSE_KINDS = new Set(["alpine_coaster", "log_flume", "river_rafting", "summer_toboggan", "track", "train", "water_slide"]);

const HEIGHT_PER_LAYER_M = 6;
const LOWEST_COURSE_M = 1;
const CROSSING_CLEARANCE_M = 4;
/** One course moved off another can be pushed into a third */
const MAX_CROSSING_PASSES = 8;
const AT_POINT_SHARE = 1e-6;
const WATER_COURSES = new Set(["log_flume", "river_rafting", "water_slide"]);
const CHANNEL_REACH_M = 3;

export interface Ride {
  osm: string;
  /** attraction=* in lower case (roller_coaster, carousel, drop_tower, ...), or track: a piece of a roller coaster's track */
  kind: string;
  name?: string;
  /** Meters east and north of the origin: the node, or the middle of the way */
  point: Point;
  /** A closed way's outline, counter-clockwise */
  outline?: Ring;
  line?: Point[];
  /** At each point of line, over the ground (m) */
  heights?: number[];
  layer?: number;
  tunnel?: boolean;
  /** m */
  height?: number;
  /** Mapped as a building too, as a roof over bumper cars */
  building?: boolean;
}

/** Also adds points to the courses' lines, halfway along and where they cross. Returns how many courses there are. */
export function setCourseHeights(rides: Ride[]): number {
  const courses = rides.filter((r) => r.line && r.line.length >= 2);
  const layerHeight = (r: Ride) => (inTunnel(r) ? 0 : r.layer !== undefined && r.layer > 0 ? r.layer * HEIGHT_PER_LAYER_M : LOWEST_COURSE_M);
  const atEnds = new Map<string, number[]>();
  for (const course of courses) {
    const line = course.line ?? [];
    for (const end of [firstOf(line), lastOf(line)]) {
      const key = pointKey(end);
      pushTo(atEnds, key, layerHeight(course));
    }
  }
  const mean = (p: Point) => {
    const values = atEnds.get(pointKey(p)) ?? [];
    return values.reduce((sum, v) => sum + v, 0) / values.length;
  };
  const entries: Course[] = [];
  for (const ride of courses) {
    const line = [...(ride.line ?? [])];
    let along = distancesAlong(line);
    const half = lastOf(along) / 2;
    const after = along.findIndex((d) => d >= half);
    if (after > 0) {
      const [start, end] = [itemAt(along, after - 1), itemAt(along, after)];
      if (end - half > 0.01 && half - start > 0.01) {
        const t = (half - start) / (end - start);
        const [a, b] = [itemAt(line, after - 1), itemAt(line, after)];
        line.splice(after, 0, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        along = distancesAlong(line);
      }
    }
    ride.line = line;
    const anchors = inTunnel(ride)
      ? new Map([[0, 0]])
      : new Map([
          [0, mean(firstOf(line))],
          [half, layerHeight(ride)],
          [lastOf(along), mean(lastOf(line))],
        ]);
    entries.push({ ride, anchors });
  }
  const crossings = crossCourses(entries.filter((c) => !inTunnel(c.ride))).map(({ a, b }) => {
    const [ha, hb] = [heightAt(a.course, a.along), heightAt(b.course, b.along)];
    const [la, lb] = [a.course.ride.layer ?? 0, b.course.ride.layer ?? 0];
    const aOver = la !== lb ? la > lb : ha !== hb ? ha > hb : a.along > b.along;
    return aOver ? { upper: a, lower: b } : { upper: b, lower: a };
  });
  for (let pass = 0; pass < MAX_CROSSING_PASSES; pass++) {
    let moved = false;
    for (const { upper, lower } of crossings) {
      const [hu, hl] = [heightAt(upper.course, upper.along), heightAt(lower.course, lower.along)];
      const need = hl + CROSSING_CLEARANCE_M - hu;
      if (need > 0.01) {
        const lowered = Math.min(need / 2, Math.max(0, hl - LOWEST_COURSE_M));
        lower.course.anchors.set(lower.along, hl - lowered);
        upper.course.anchors.set(upper.along, hu + need - lowered);
        moved = true;
      }
    }
    if (!moved) {
      break;
    }
  }
  for (const course of entries) {
    course.ride.heights = distancesAlong(course.ride.line ?? []).map((d) => heightAt(course, d));
  }
  return courses.length;
}

interface Course {
  ride: Ride;
  /** Heights over the ground by distances along the line, straight between them */
  anchors: Map<number, number>;
}

interface OnCourse {
  course: Course;
  along: number;
}

function heightAt(course: Course, along: number): number {
  const sorted = [...course.anchors].sort((x, y) => x[0] - y[0]);
  const after = sorted.findIndex(([d]) => d >= along);
  if (after <= 0) {
    const [, height] = after < 0 ? lastOf(sorted) : firstOf(sorted);
    return height;
  }
  const [[d0, h0], [d1, h1]] = [itemAt(sorted, after - 1), itemAt(sorted, after)];
  return h0 + ((h1 - h0) * (along - d0)) / (d1 - d0);
}

/** A course may cross itself too. Each crossing becomes a point of both lines. */
function crossCourses(courses: Course[]): { a: OnCourse; b: OnCourse }[] {
  const found: { a: Course; b: Course; pa: Point; pb: Point }[] = [];
  const added = new Map<Course, { segment: number; t: number; point: Point }[]>();
  const add = (course: Course, segment: number, t: number, from: Point, to: Point): Point => {
    const point: Point = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    pushTo(added, course, { segment, t, point });
    return point;
  };
  const drawn = courses.map((course) => {
    const line = course.ride.line ?? [];
    return { course, box: boxOf(line), segments: pairsOf(line) };
  });
  for (const [x, a] of drawn.entries()) {
    for (const b of drawn.slice(x)) {
      if (!boxesMeet(a.box, b.box)) {
        continue;
      }
      for (const [i, [a0, a1]] of a.segments.entries()) {
        for (const [j, [b0, b1]] of b.segments.entries()) {
          if (a === b && j < i + 2) {
            continue;
          }
          const cross = segmentsCross(a0, a1, b0, b1);
          // at a point of both lines they meet; at a line's start, it ends there
          if (!cross || (cross.t < AT_POINT_SHARE && (cross.u < AT_POINT_SHARE || i === 0)) || (cross.u < AT_POINT_SHARE && j === 0)) {
            continue;
          }
          const pa = cross.t < AT_POINT_SHARE ? a0 : add(a.course, i, cross.t, a0, a1);
          const pb = cross.u < AT_POINT_SHARE ? b0 : add(b.course, j, cross.u, b0, b1);
          found.push({ a: a.course, b: b.course, pa, pb });
        }
      }
    }
  }
  for (const [course, points] of added) {
    const line = [...(course.ride.line ?? [])];
    for (const { segment, point } of [...points].sort((p, q) => q.segment - p.segment || q.t - p.t)) {
      line.splice(segment + 1, 0, point);
    }
    course.ride.line = line;
  }
  const alongs = new Map(courses.map((c) => [c, distancesAlong(c.ride.line ?? [])]));
  const on = (course: Course, point: Point): OnCourse => ({ course, along: alongs.get(course)?.[(course.ride.line ?? []).indexOf(point)] ?? 0 });
  return found.map(({ a, b, pa, pb }) => ({ a: on(a, pa), b: on(b, pb) }));
}

/** As the shares t of ab and u of cd; a crossing at b or d belongs to the next segment */
function segmentsCross(a: Point, b: Point, c: Point, d: Point): { t: number; u: number } | undefined {
  const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
  if (Math.abs(den) < 1e-12) {
    return undefined;
  }
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den;
  const inside = (v: number) => v > -AT_POINT_SHARE && v < 1 - AT_POINT_SHARE;
  return inside(t) && inside(u) ? { t, u } : undefined;
}

type Box = [number, number, number, number];

function boxOf(line: Point[]): Box {
  const es = line.map((p) => p[0]);
  const ns = line.map((p) => p[1]);
  return [Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns)];
}

function boxesMeet(a: Box, b: Box): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

/** A flume's water may be mapped as an area too, under its raised channel */
export function withoutCourseWater(areas: Area[], rides: Ride[]): Area[] {
  const lines = rides.filter((r) => r.line && !inTunnel(r) && WATER_COURSES.has(r.kind)).map((r) => r.line ?? []);
  if (lines.length === 0) {
    return areas;
  }
  const near = (p: Point) => lines.some((line) => pairsOf(line).some(([a, b]) => distanceToSegment(p, a, b) <= CHANNEL_REACH_M));
  return areas.filter((area) => area.kind !== "water" || !area.polygon.outer.every(near));
}
