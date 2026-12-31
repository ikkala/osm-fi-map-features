import { inRect, pointInPolygon, rectsMeet, ringCentroid, type Point, type Polygon, type Ring } from "./geometry.ts";
import { bounds, LEVEL_HEIGHT_M, type Area, type Building, type Entrance } from "./osm.ts";
import { platformTopAt } from "./platforms.ts";

/** So that a building does not tower on a steep slope */
export const MAX_PLINTH_M = 6;
const SAMPLE_M = 2;
/** Often down to a basement or up a ramp: they say nothing of the floor */
const NOT_FLOOR_ENTRANCES = new Set(["service", "emergency", "exit", "garage", "underground"]);
const ROOM_OVER_DOOR_M = 2.5;
const ROOM_UNDER_ROOF_M = 2.5;
const ROOF_THICKNESS_M = 0.3;

/**
 * Returns how many buildings got a base. Those made taller for a door up the slope are pushed to raised. lowAt is the
 * ground stepped at the buildings' walls, which the walls reach down to
 */
export function setBuildingBases(
  buildings: Building[],
  heightAt: (e: number, n: number) => number | undefined,
  lids: { line: Point[]; lid: number[] }[] = [],
  raised: Building[] = [],
  platforms: Area[] = [],
  ways: { line: Point[] }[] = [],
  lowAt: (e: number, n: number) => number | undefined = heightAt,
): number {
  const baseOf = (b: Building, entrances: Entrance[]) => {
    const range = groundRange(b.polygon.outer, heightAt);
    if (!range) {
      return undefined;
    }
    const top = Math.min(range.high, range.low + MAX_PLINTH_M);
    const mapped = entrances.filter((e) => !e.guessed && !NOT_FLOOR_ENTRANCES.has(e.kind));
    const door = mapped.find((e) => e.kind === "main") ?? mapped[0];
    const atDoor = door && heightAt(...door.at);
    const base = atDoor === undefined ? top : Math.max(range.low, Math.min(top, atDoor));
    return Math.max(base, highestLidUnder(b, lids));
  };
  const outlines = buildings.filter((b) => b.hasParts).map((b) => ({ b, box: bounds(b.polygon.outer), entrances: [...(b.entrances ?? [])] }));
  const outlineOf = (part: Building) => {
    const centre = ringCentroid(part.polygon.outer);
    return outlines.find(({ b: o, box }) => inRect(centre, box) && pointInPolygon(centre, o.polygon));
  };
  const partOutline = new Map<Building, (typeof outlines)[number]>();
  for (const b of buildings) {
    const outline = b.part ? outlineOf(b) : undefined;
    if (outline) {
      partOutline.set(b, outline);
      outline.entrances.push(...(b.entrances ?? []));
    }
  }
  const outlineBases = new Map(outlines.map((o) => [o, baseOf(o.b, o.entrances)]));
  const drawn = buildings.filter((b) => !b.hasParts).map((b) => ({ b, box: bounds(b.polygon.outer) }));
  const floating = (b: Building) => {
    const centre = ringCentroid(b.polygon.outer);
    return !drawn.some(
      ({ b: o, box }) =>
        o !== b && o.minHeight < b.minHeight && inRect(centre, box) && pointInPolygon(centre, o.polygon),
    );
  };
  let count = 0;
  for (const b of buildings) {
    delete b.base;
    delete b.low;
    // a carport stands as a building does, at its highest ground: there is room for a car under all of it on a slope
    if (b.shelter !== undefined && b.shelter !== "carport") {
      // on a lid its posts do not reach down into the tunnel
      const under = Math.max(highestLidUnder(b, lids), highestPlatformUnder(b, platforms));
      if (Number.isFinite(under)) {
        b.base = under;
        count++;
      }
      if (b.heightEstimated) {
        raiseOverWays(b, ways, heightAt);
      }
      continue;
    }
    const outline = partOutline.get(b) ?? outlines.find((o) => o.b === b);
    const base = outline ? outlineBases.get(outline) : baseOf(b, b.entrances ?? []);
    if (base !== undefined) {
      b.base = base;
      const low = lowestGround(b.polygon, lowAt);
      if (low !== undefined) {
        b.low = low;
      }
      count++;
      const high = b.minHeight > 0 && !b.hasParts ? groundRange(b.polygon.outer, heightAt)?.high : undefined;
      if (high !== undefined && high > base && floating(b)) {
        const thickness = b.height - b.minHeight;
        b.minHeight += high - base;
        b.height = Math.max(b.height, b.minHeight + Math.min(thickness, LEVEL_HEIGHT_M));
      }
      if (!b.part) {
        const doors = (b.entrances ?? []).filter((e) => !e.guessed).map((e) => heightAt(...e.at)).filter((h) => h !== undefined);
        const door = Math.max(...doors);
        if (doors.length > 0 && base + b.height < door + ROOM_OVER_DOOR_M) {
          b.height = door - base + b.height;
          raised.push(b);
        }
      }
    }
  }
  return count;
}

function raiseOverWays(b: Building, ways: { line: Point[] }[], heightAt: (e: number, n: number) => number | undefined): void {
  const box = bounds(b.polygon.outer);
  const corners = b.polygon.outer.map((p) => heightAt(...p)).filter((h) => h !== undefined);
  const base = b.base ?? (corners.length > 0 ? Math.min(...corners) : undefined);
  if (base === undefined) {
    return;
  }
  let high = -Infinity;
  for (const { line } of ways) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, c] = [line[i], line[i + 1]];
      if (Math.max(a[0], c[0]) < box.minX || Math.min(a[0], c[0]) > box.maxX || Math.max(a[1], c[1]) < box.minY || Math.min(a[1], c[1]) > box.maxY) {
        continue;
      }
      const steps = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1])));
      for (let k = 0; k <= steps; k++) {
        const p: Point = [a[0] + ((c[0] - a[0]) * k) / steps, a[1] + ((c[1] - a[1]) * k) / steps];
        const h = pointInPolygon(p, b.polygon) ? heightAt(...p) : undefined;
        if (h !== undefined) {
          high = Math.max(high, h);
        }
      }
    }
  }
  b.height = Math.max(b.height, high + ROOM_UNDER_ROOF_M + ROOF_THICKNESS_M - base);
}

function highestPlatformUnder(b: Building, platforms: Area[]): number {
  const box = bounds(b.polygon.outer);
  let top = -Infinity;
  for (const platform of platforms) {
    if (platform.top === undefined) {
      continue;
    }
    const p = bounds(platform.polygon.outer);
    if (!rectsMeet(p, box)) {
      continue;
    }
    const samples = [ringCentroid(b.polygon.outer), ...alongRing(b.polygon.outer)];
    for (const s of samples) {
      if (pointInPolygon(s, platform.polygon)) {
        top = Math.max(top, platformTopAt(platform, s) ?? -Infinity);
      }
    }
  }
  return top;
}

function alongRing(ring: Ring): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < ring.length; i++) {
    const [a, c] = [ring[i], ring[(i + 1) % ring.length]];
    const steps = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / SAMPLE_M));
    for (let k = 0; k < steps; k++) {
      points.push([a[0] + ((c[0] - a[0]) * k) / steps, a[1] + ((c[1] - a[1]) * k) / steps]);
    }
  }
  return points;
}

function highestLidUnder(b: Building, lids: { line: Point[]; lid: number[] }[]): number {
  const box = bounds(b.polygon.outer);
  let top = -Infinity;
  for (const { line, lid } of lids) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, c] = [line[i], line[i + 1]];
      const steps = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / SAMPLE_M));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const p: Point = [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
        if (inRect(p, box) && pointInPolygon(p, b.polygon)) {
          top = Math.max(top, lid[i] + (lid[i + 1] - lid[i]) * t);
        }
      }
    }
  }
  return top;
}

function lowestGround(polygon: Polygon, heightAt: (e: number, n: number) => number | undefined): number | undefined {
  const lows = [polygon.outer, ...polygon.holes].flatMap((ring) => groundRange(ring, heightAt)?.low ?? []);
  return lows.length > 0 ? Math.min(...lows) : undefined;
}

function groundRange(ring: Ring, heightAt: (e: number, n: number) => number | undefined): { low: number; high: number } | undefined {
  let low = Infinity;
  let high = -Infinity;
  for (const p of alongRing(ring)) {
    const h = heightAt(...p);
    if (h !== undefined) {
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
  }
  return high >= low ? { low, high } : undefined;
}
