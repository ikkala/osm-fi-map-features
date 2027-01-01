// OSM draws rivers, canals and streams as lines the way they flow, and their water as areas; the elevation model has the
// surface, unevenly where an area takes in its banks. A still water gets one level; a flowing one falls along the
// waterways in it, never rising downstream, and each point of it is as high as the waterway nearest it.
import { deckAt as valueAt } from "./bridges.ts";
import { clipPolyline, distancesAlong, distanceToSegment, inRect, pointKey, polygonTest, pushTo, RectGrid, ringArea, type Point, type Polygon, type Rect } from "./geometry.ts";
import { bounds, type Area, type GeoBox, type OverpassResponse } from "./osm.ts";
import { inTunnel } from "./profile.ts";
import { LocalProjection, type GeoPoint } from "./projection.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { tileName, tileRect, type Tile } from "./tiles.ts";

export type WaterwayKind = "river" | "canal" | "stream";

export interface WaterwayLine {
  osm: string;
  kind: WaterwayKind;
  name?: string;
  /** Or a culvert */
  tunnel: boolean;
  /** Most of the time (intermittent=yes) */
  dry?: boolean;
  /** The way it flows */
  line: Point[];
}

/** A stretch of a waterway in the water of the map's areas */
export interface Waterway {
  osm: string;
  kind: WaterwayKind;
  name?: string;
  /** The lowest id of the waterways joined to it, rivers and canals together and streams apart */
  network: string;
  /** The way it flows */
  line: Point[];
  /** The water's surface at each point, meters above sea level */
  levels: number[];
  /** Of the water across it at each point, in meters */
  widths: number[];
}

export interface WaterLevels {
  waterways: Waterway[];
  /** Undefined out of the water, and in water left uneven */
  levelAt(point: Point): number | undefined;
  /** How many water areas are level, fall along their waterways, and are left as the elevation model has them */
  still: number;
  flowing: number;
  uneven: number;
}

const STEP_M = 2;
/**
 * A line coming out of a tunnel starts at its level past the mouth: nearer, the elevation model has the walls and the
 * embankment over the mouth rather than the water
 */
const TUNNEL_MOUTH_M = 6;
/** A surface that spreads more than this over its middle half is a slope, not a still water with banks */
const MAX_STILL_SPREAD_M = 0.5;
const MAX_LEVEL_SAMPLES = 20_000;
const MIN_FLOW_SAMPLES = 3;
const MAX_HALF_WIDTH_M = 150;
const TOLERANCE_M = { across: 0.5, level: 0.05, width: 2 };
const GRID_CELL_M = 250;
const MANY_HOLES = 16;
const HOLE_CELL_M = 100;

export function waterwayQuery(box: GeoBox): string {
  return `[out:json][timeout:60][bbox:${[box.south, box.west, box.north, box.east].join(",")}];\nway[waterway~"^(river|canal|stream)$"];\nout geom;`;
}

/** Areas may be tagged as waterways too: they are left out */
export function parseWaterways(elements: OverpassResponse["elements"], origin: GeoPoint): WaterwayLine[] {
  const projection = new LocalProjection(origin);
  const result: WaterwayLine[] = [];
  for (const element of elements) {
    if (element.type !== "way" || !element.geometry || element.geometry.length < 2) {
      continue;
    }
    const tags = element.tags ?? {};
    const kind = tags.waterway === "river" || tags.waterway === "canal" || tags.waterway === "stream" ? tags.waterway : undefined;
    const first = firstOf(element.geometry);
    const last = lastOf(element.geometry);
    if (!kind || tags.natural === "water" || tags.area === "yes" || (first.lat === last.lat && first.lon === last.lon)) {
      continue;
    }
    const tunnel = (tags.tunnel !== undefined && tags.tunnel !== "no") || tags.covered === "yes";
    const line = element.geometry.map((p) => projection.toMeters({ latitude: p.lat, longitude: p.lon }));
    result.push({ osm: `w${element.id}`, kind, ...(tags.name && { name: tags.name }), tunnel, ...(tags.intermittent === "yes" && { dry: true }), line });
  }
  return result;
}

interface Water {
  area: Area;
  box: Rect;
  inside: (point: Point) => boolean;
  stillLevel?: number;
  flowSamples?: RectGrid<Sample>;
}

interface Sample {
  point: Point;
  /** The way it flows there, a unit vector */
  along: Point;
  waters: Water[];
  level: number;
  width: number;
}

/** Lines in tunnels, and dry ones, join waterways but have no water of their own */
export function setWaterLevels(areas: Area[], lines: WaterwayLine[], heightAt: (e: number, n: number) => number | undefined): WaterLevels {
  const waters: Water[] = areas
    .filter((a) => a.kind === "water")
    .map((area) => ({ area, box: bounds(area.polygon.outer), inside: insideTest(area.polygon) }));
  const over = waters.reduce<Rect>(
    (r, w) => ({ minX: Math.min(r.minX, w.box.minX), minY: Math.min(r.minY, w.box.minY), maxX: Math.max(r.maxX, w.box.maxX), maxY: Math.max(r.maxY, w.box.maxY) }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
  const grid = new RectGrid<Water>(GRID_CELL_M, over);
  for (const water of waters) {
    grid.add(water.box, water);
  }
  const watersAt = (p: Point) => grid.at(p).filter((w) => inRect(p, w.box) && w.inside(p));

  for (const water of waters) {
    const surface = surfaceOf(water, heightAt);
    if (surface && surface.spread <= MAX_STILL_SPREAD_M) {
      water.stillLevel = surface.median;
    }
  }

  const tunnelEnds = new Set(lines.filter(inTunnel).map((line) => pointKey(lastOf(line.line))));
  const runs = new Map<WaterwayLine, { point: Point; along: Point; waters: Water[]; height: number }[]>();
  for (const line of lines) {
    if (inTunnel(line) || line.dry) {
      continue;
    }
    const points = [];
    const start = firstOf(line.line);
    const mouth = tunnelEnds.has(pointKey(start)) ? start : undefined;
    let atMouth = 0;
    for (const { point, along } of resample(line.line, STEP_M)) {
      const at = watersAt(point);
      const still = at.flatMap((w) => (!w.area.flowing && w.stillLevel !== undefined ? [w.stillLevel] : []));
      const height = still.length > 0 ? Math.min(...still) : heightAt(point[0], point[1]);
      if (at.length > 0 && height !== undefined) {
        points.push({ point, along, waters: at.filter((w) => w.area.flowing), height });
        if (mouth && Math.hypot(point[0] - mouth[0], point[1] - mouth[1]) < TUNNEL_MOUTH_M) {
          atMouth = points.length;
        }
      }
    }
    const heightPastMouth = points[atMouth]?.height;
    if (heightPastMouth !== undefined) {
      for (const atTheMouth of points.slice(0, atMouth)) {
        atTheMouth.height = heightPastMouth;
      }
    }
    runs.set(line, points);
  }
  const levels = new Map<WaterwayLine, number[]>();
  for (const [line, points] of runs) {
    levels.set(line, nonIncreasing(points.map((p) => p.height)));
  }
  capAtJunctions(lines, levels);

  const samplesOf = new Map<WaterwayLine, Sample[]>();
  for (const [line, points] of runs) {
    const lineLevels = levels.get(line) ?? [];
    samplesOf.set(line, points.map(({ point, along, waters: at }, i) => ({ point, along, waters: at, level: itemAt(lineLevels, i), width: 0 })));
  }
  const samples = [...samplesOf.values()].flat();
  const counts = new Map<Water, number>();
  for (const sample of samples) {
    for (const water of sample.waters) {
      counts.set(water, (counts.get(water) ?? 0) + 1);
    }
  }
  for (const [water, count] of counts) {
    if (count >= MIN_FLOW_SAMPLES) {
      water.flowSamples = new RectGrid<Sample>(SAMPLE_CELL_M, water.box);
      delete water.stillLevel;
    }
  }
  for (const sample of samples) {
    for (const water of sample.waters) {
      water.flowSamples?.add({ minX: sample.point[0], minY: sample.point[1], maxX: sample.point[0], maxY: sample.point[1] }, sample);
    }
  }
  const inWater = (p: Point) => watersAt(p).length > 0;
  for (const sample of samples) {
    sample.width = widthAcross(sample.point, sample.along, inWater);
  }

  const networks = networksOf(lines);
  const waterways: Waterway[] = [];
  for (const line of lines) {
    for (const stretch of withoutGaps(samplesOf.get(line) ?? [])) {
      if (stretch.length >= 2) {
        const kept = simplified(stretch);
        waterways.push({
          osm: line.osm,
          kind: line.kind,
          ...(line.name && { name: line.name }),
          network: networks.get(line) ?? line.osm,
          line: kept.map((s) => s.point),
          levels: kept.map((s) => round(s.level, 100)),
          widths: kept.map((s) => round(s.width, 10)),
        });
      }
    }
  }

  const levelAt = (point: Point): number | undefined => {
    let best: number | undefined;
    for (const water of watersAt(point)) {
      const level = water.flowSamples ? nearestSample(water.flowSamples, point)?.level : water.stillLevel;
      if (level !== undefined && (best === undefined || level < best)) {
        best = level;
      }
    }
    return best;
  };
  const flowing = waters.filter((w) => w.flowSamples).length;
  const still = waters.filter((w) => w.stillLevel !== undefined).length;
  return { waterways, levelAt, still, flowing, uneven: waters.length - flowing - still };
}

function withoutGaps(samples: Sample[]): Sample[][] {
  const stretches: Sample[][] = [];
  for (const sample of samples) {
    const stretch = stretches.at(-1);
    const previous = stretch?.at(-1);
    if (stretch && previous && Math.hypot(sample.point[0] - previous.point[0], sample.point[1] - previous.point[1]) <= STEP_M * 1.5) {
      stretch.push(sample);
    } else {
      stretches.push([sample]);
    }
  }
  return stretches;
}

/** polygonTest, fast for a lake of many islands too */
export function insideTest(polygon: Polygon): (point: Point) => boolean {
  if (polygon.holes.length < MANY_HOLES) {
    return polygonTest(polygon);
  }
  const outer = polygonTest({ outer: polygon.outer, holes: [] });
  const holes = new RectGrid<{ box: Rect; inside: (point: Point) => boolean }>(HOLE_CELL_M, bounds(polygon.outer));
  for (const hole of polygon.holes) {
    const box = bounds(hole);
    holes.add(box, { box, inside: polygonTest({ outer: hole, holes: [] }) });
  }
  return (p) =>
    outer(p) && !holes.at(p).some(({ box, inside }) => inRect(p, box) && inside(p));
}

function surfaceOf(water: Water, heightAt: (e: number, n: number) => number | undefined): { median: number; spread: number } | undefined {
  const { box } = water;
  const step = Math.max(STEP_M, Math.sqrt(Math.abs(ringArea(water.area.polygon.outer)) / MAX_LEVEL_SAMPLES));
  const heights: number[] = [];
  for (let x = box.minX + step / 2; x < box.maxX; x += step) {
    for (let y = box.minY + step / 2; y < box.maxY; y += step) {
      if (water.inside([x, y])) {
        const h = heightAt(x, y);
        if (h !== undefined) {
          heights.push(h);
        }
      }
    }
  }
  if (heights.length === 0) {
    return undefined;
  }
  heights.sort((a, b) => a - b);
  const at = (f: number) => itemAt(heights, Math.floor(f * (heights.length - 1)));
  return { median: at(0.5), spread: at(0.75) - at(0.25) };
}

function resample(line: Point[], step: number): { point: Point; along: Point }[] {
  const result: { point: Point; along: Point }[] = [];
  for (const [i, [[ax, ay], end]] of pairsOf(line).entries()) {
    const [dx, dy] = [end[0] - ax, end[1] - ay];
    const length = Math.hypot(dx, dy);
    if (length === 0) {
      continue;
    }
    const along: Point = [dx / length, dy / length];
    const count = Math.ceil(length / step);
    for (let k = 0; k < count; k++) {
      result.push({ point: [ax + (dx * k) / count, ay + (dy * k) / count], along });
    }
    if (i + 2 === line.length) {
      result.push({ point: end, along });
    }
  }
  return result;
}

/**
 * The non-increasing sequence nearest to `values` in absolute differences: runs that would rise are
 * pooled at their median, so a few high points (a dam's crest, a bank) do not lift the water.
 */
export function nonIncreasing(values: number[]): number[] {
  const pools: number[][] = [];
  const median = (pool: number[]) => {
    const sorted = [...pool].sort((a, b) => a - b);
    return itemAt(sorted, Math.floor((sorted.length - 1) / 2));
  };
  for (const value of values) {
    let pool = [value];
    for (let before = pools.at(-1); before && median(before) < median(pool); before = pools.at(-1)) {
      pools.pop();
      before.push(...pool);
      pool = before;
    }
    pools.push(pool);
  }
  return pools.flatMap((pool) => pool.map(() => median(pool)));
}

/** No line starts higher than the lines flowing into it end, through tunnels too */
function capAtJunctions(lines: WaterwayLine[], levels: Map<WaterwayLine, number[]>): void {
  const endingAt = new Map<string, WaterwayLine[]>();
  for (const line of lines) {
    const key = pointKey(lastOf(line.line));
    pushTo(endingAt, key, line);
  }
  const caps = new Map<WaterwayLine, number>();
  const endLevel = (line: WaterwayLine) => levels.get(line)?.at(-1) ?? caps.get(line);
  for (let pass = 0; pass < lines.length; pass++) {
    let changed = false;
    for (const line of lines) {
      const upstream = (endingAt.get(pointKey(firstOf(line.line))) ?? []).flatMap((u) => {
        const level = u === line ? undefined : endLevel(u);
        return level === undefined ? [] : [level];
      });
      if (upstream.length === 0) {
        continue;
      }
      const cap = Math.min(...upstream);
      if (caps.get(line) !== cap) {
        caps.set(line, cap);
        changed = true;
      }
      const own = levels.get(line) ?? [];
      if (own.some((l) => l > cap)) {
        levels.set(line, own.map((l) => Math.min(l, cap)));
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
}

function widthAcross(point: Point, along: Point, inWater: (p: Point) => boolean): number {
  const side = (sign: number) => {
    for (let t = 1; t <= MAX_HALF_WIDTH_M; t++) {
      if (!inWater([point[0] - sign * along[1] * t, point[1] + sign * along[0] * t])) {
        return t - 0.5;
      }
    }
    return MAX_HALF_WIDTH_M;
  };
  return side(1) + side(-1);
}

function networksOf(lines: WaterwayLine[]): Map<WaterwayLine, string> {
  const parent = new Map<WaterwayLine, WaterwayLine>();
  const root = (line: WaterwayLine): WaterwayLine => {
    let r = line;
    while (parent.get(r) !== r) {
      r = parent.get(r) ?? r;
    }
    parent.set(line, r);
    return r;
  };
  const byPoint = new Map<string, WaterwayLine>();
  for (const line of lines) {
    parent.set(line, line);
  }
  for (const line of lines) {
    const group = line.kind === "stream" ? "s" : "r";
    for (const p of line.line) {
      const key = `${group}:${pointKey(p)}`;
      const other = byPoint.get(key);
      if (other) {
        parent.set(root(line), root(other));
      } else {
        byPoint.set(key, line);
      }
    }
  }
  const lowest = new Map<WaterwayLine, string>();
  for (const line of lines) {
    const r = root(line);
    const current = lowest.get(r);
    if (current === undefined || Number(line.osm.slice(1)) < Number(current.slice(1))) {
      lowest.set(r, line.osm);
    }
  }
  return new Map(lines.map((line) => [line, lowest.get(root(line)) ?? line.osm]));
}

const SAMPLE_CELL_M = 25;

function nearestSample(samples: RectGrid<Sample>, point: Point): Sample | undefined {
  for (let reach = SAMPLE_CELL_M; reach <= 64 * SAMPLE_CELL_M; reach *= 2) {
    let best: Sample | undefined;
    let bestDistance = Infinity;
    for (const sample of samples.within({ minX: point[0] - reach, minY: point[1] - reach, maxX: point[0] + reach, maxY: point[1] + reach })) {
      const distance = Math.hypot(sample.point[0] - point[0], sample.point[1] - point[1]);
      if (distance < bestDistance) {
        best = sample;
        bestDistance = distance;
      }
    }
    // one within the square may still be nearer than one found at its corner
    if (best && bestDistance <= reach) {
      return best;
    }
  }
  return undefined;
}

function simplified(samples: Sample[]): Sample[] {
  const along = distancesAlong(samples.map((s) => s.point));
  const keep = new Set([0, samples.length - 1]);
  const split = (a: number, b: number) => {
    const [from, to] = [itemAt(samples, a), itemAt(samples, b)];
    const [start, end] = [itemAt(along, a), itemAt(along, b)];
    let worst = -1;
    let worstError = 1;
    for (let i = a + 1; i < b; i++) {
      const sample = itemAt(samples, i);
      const t = end > start ? (itemAt(along, i) - start) / (end - start) : 0;
      const error = Math.max(
        distanceToSegment(sample.point, from.point, to.point) / TOLERANCE_M.across,
        Math.abs(sample.level - (from.level + (to.level - from.level) * t)) / TOLERANCE_M.level,
        Math.abs(sample.width - (from.width + (to.width - from.width) * t)) / TOLERANCE_M.width,
      );
      if (error > worstError) {
        worst = i;
        worstError = error;
      }
    }
    if (worst >= 0) {
      keep.add(worst);
      split(a, worst);
      split(worst, b);
    }
  };
  split(0, samples.length - 1);
  return samples.filter((_, i) => keep.has(i));
}

function round(value: number, per: number): number {
  return Math.round(value * per) / per;
}

export function cutWaterways(tiles: Map<string, Tile>, waterways: Waterway[], size: number): void {
  for (const tile of tiles.values()) {
    tile.waterways = [];
  }
  for (const waterway of waterways) {
    const box = bounds(waterway.line);
    for (let y = Math.floor(box.minY / size); y <= Math.floor(box.maxY / size); y++) {
      for (let x = Math.floor(box.minX / size); x <= Math.floor(box.maxX / size); x++) {
        const tile = tiles.get(tileName({ x, y }));
        if (!tile) {
          continue;
        }
        for (const piece of clipPolyline(waterway.line, tileRect(tile, size))) {
          tile.waterways?.push({
            ...waterway,
            line: piece,
            levels: piece.map((p) => round(valueAt(waterway.line, waterway.levels, p), 100)),
            widths: piece.map((p) => round(valueAt(waterway.line, waterway.widths, p), 10)),
          });
        }
      }
    }
  }
}

