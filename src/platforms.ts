// The elevation model has a railway platform as a ridge between the tracks, smoothed at its edges, but a platform is
// level: it gets one height. A tram stop's goes by the lowest bed of the tramways beside it instead, so that a tram's
// floor clears it all along, and rises with a tramway that rises along it, as in a street on a hill.
import { distanceToRing, orientedBox, pointInPolygon, rectsMeet, ringCentroid, type Point, type Polygon } from "./geometry.ts";
import { bounds, type Area, type Rail } from "./osm.ts";
import { itemAt, pairsOf } from "./sequences.ts";
import { TRAMWAYS } from "./ways.ts";

const SAMPLE_M = 2;
const TRAM_NEAR_M = 3;
/** Over the bed: the rails' tops about 0.15 m over it, the platform 0.25 m over them, under a low floor */
const TRAM_PLATFORM_HEIGHT_M = 0.4;
/** A tramway farther than this from the ground passes under or over the platform */
const TRAM_FROM_GROUND_M = 2;
const MIN_RISE_M = 0.1;

/** Run after the tramways have their beds (trackbeds.ts) */
export function setPlatformTops(areas: Area[], heightAt: (e: number, n: number) => number | undefined, rails: Rail[] = []): number {
  const trams = rails.filter((r) => TRAMWAYS.has(r.kind) && r.bed);
  let count = 0;
  for (const area of areas) {
    if (area.kind !== "platform") {
      continue;
    }
    const heights = groundInside(area.polygon, heightAt);
    const median = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : undefined;
    const beds = bedsBeside(area, trams, (h) => median === undefined || Math.abs(h + TRAM_PLATFORM_HEIGHT_M - median) <= TRAM_FROM_GROUND_M);
    const slope = beds.length > 0 ? rising(area, beds) : undefined;
    if (slope) {
      const tops: [number, number] = [slope.beds[0] + TRAM_PLATFORM_HEIGHT_M, slope.beds[1] + TRAM_PLATFORM_HEIGHT_M];
      area.top = Math.min(...tops);
      area.slope = { ends: slope.ends, tops };
      count++;
      continue;
    }
    const top = beds.length > 0 ? Math.min(...beds.map(({ h }) => h)) + TRAM_PLATFORM_HEIGHT_M : median;
    if (top !== undefined) {
      area.top = top;
      count++;
    }
  }
  return count;
}

/** The ground's heights inside a polygon, lowest first */
export function groundInside(polygon: Polygon, heightAt: (e: number, n: number) => number | undefined): number[] {
  const box = bounds(polygon.outer);
  const heights: number[] = [];
  for (let e = box.minX + SAMPLE_M / 2; e < box.maxX; e += SAMPLE_M) {
    for (let n = box.minY + SAMPLE_M / 2; n < box.maxY; n += SAMPLE_M) {
      const p: Point = [e, n];
      const h = pointInPolygon(p, polygon) ? heightAt(e, n) : undefined;
      if (h !== undefined) {
        heights.push(h);
      }
    }
  }
  return heights.sort((a, b) => a - b);
}

export function platformTopAt(area: Area, p: Point): number | undefined {
  const slope = area.slope;
  if (!slope) {
    return area.top;
  }
  const [[e1, n1], [e2, n2]] = slope.ends;
  const [de, dn] = [e2 - e1, n2 - n1];
  const length2 = de * de + dn * dn;
  const t = length2 > 0 ? ((p[0] - e1) * de + (p[1] - n1) * dn) / length2 : 0;
  return slope.tops[0] + (slope.tops[1] - slope.tops[0]) * t;
}

function bedsBeside(area: Area, trams: Rail[], keep: (h: number) => boolean): { p: Point; h: number }[] {
  const box = bounds(area.polygon.outer);
  const beds: { p: Point; h: number }[] = [];
  for (const tram of trams) {
    const bed = tram.bed;
    const near = bounds(tram.line);
    if (!bed || !rectsMeet(near, box, TRAM_NEAR_M)) {
      continue;
    }
    for (const [i, [a, b]] of pairsOf(tram.line).entries()) {
      const [bedA, bedB] = [itemAt(bed, i), itemAt(bed, i + 1)];
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / SAMPLE_M));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const p: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        if (distanceToRing(p, area.polygon.outer) <= TRAM_NEAR_M || pointInPolygon(p, area.polygon)) {
          const h = bedA + (bedB - bedA) * t;
          if (keep(h)) {
            beds.push({ p, h });
          }
        }
      }
    }
  }
  return beds;
}

/** A straight line under all the beds, along the platform's long side from end to end; undefined where they hardly rise */
function rising(area: Area, beds: { p: Point; h: number }[]): { ends: [Point, Point]; beds: [number, number] } | undefined {
  const { angle, length } = orientedBox(area.polygon.outer);
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const [ce, cn] = ringCentroid(area.polygon.outer);
  const places = beds.map(({ p, h }) => ({ s: (p[0] - ce) * dx + (p[1] - cn) * dy, h }));
  const meanS = places.reduce((sum, { s }) => sum + s, 0) / places.length;
  const meanH = places.reduce((sum, { h }) => sum + h, 0) / places.length;
  let spread = 0;
  let together = 0;
  for (const { s, h } of places) {
    spread += (s - meanS) ** 2;
    together += (s - meanS) * (h - meanH);
  }
  const grade = spread > 0 ? together / spread : 0;
  if (Math.abs(grade) * length < MIN_RISE_M) {
    return undefined;
  }
  const half = length / 2;
  // the platform is nowhere too high over a bed, and its lower end no higher than over the lowest of them (where a
  // street's rails at a junction lie lower than the bed)
  const fit = (s: number) => meanH + grade * (s - meanS);
  const over = Math.max(...places.map(({ s, h }) => fit(s) - h), Math.min(fit(-half), fit(half)) - Math.min(...places.map(({ h }) => h)));
  const bedAt = (s: number) => fit(s) - over;
  return {
    ends: [
      [ce - dx * half, cn - dy * half],
      [ce + dx * half, cn + dy * half],
    ],
    beds: [bedAt(-half), bedAt(half)],
  };
}
