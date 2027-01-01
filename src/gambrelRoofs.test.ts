import assert from "node:assert/strict";
import { test } from "node:test";
import { drawableByFaces, drawTaggedGambrels, fitGambrel, gambrelFaces, GAMBREL_REACH_M, isGambrel, kneeShare, type GambrelFit } from "./gambrelRoofs.ts";
import { distanceToRing, pointInRing, ringArea, type Point, type Polygon } from "./geometry.ts";
import { applyLaserShapes, chooseRoofShape } from "./laserRoofShapes.ts";
import { type Building } from "./osm.ts";
import { LocalProjection } from "./projection.ts";
import type { RoofFaces } from "./roofRidges.ts";
import { itemAt } from "./sequences.ts";
import { defined, parseWorld, without } from "./testing.ts";

const ANGLE = (50 * Math.PI) / 180;
const [CX, CY] = [1000, 2000];
const toWorld = (u: number, v: number): Point => [CX + u * Math.cos(ANGLE) - v * Math.sin(ANGLE), CY + u * Math.sin(ANGLE) + v * Math.cos(ANGLE)];
const OUTLINE: Polygon = { outer: [toWorld(-7, -4.75), toWorld(7, -4.75), toWorld(7, 4.75), toWorld(-7, 4.75)], holes: [] };

function scan(z: (u: number, v: number) => number | undefined, seed = 7): [number, number, number][] {
  const pointsPerM2 = 0.5;
  const chimney: Point[] = [[3, 1], [3.3, 1.2]];
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const points: [number, number, number][] = [];
  const [a, b] = [7 + GAMBREL_REACH_M, 4.75 + GAMBREL_REACH_M];
  for (let i = 0; i < pointsPerM2 * 4 * a * b; i++) {
    const [u, v] = [(2 * random() - 1) * a, (2 * random() - 1) * b];
    const height = z(u, v);
    const p = toWorld(u, v);
    if (height !== undefined && (pointInRing(p, OUTLINE.outer) || distanceToRing(p, OUTLINE.outer) <= GAMBREL_REACH_M)) {
      points.push([...p, height + (random() - 0.5) * 0.15]);
    }
  }
  for (const [u, v] of chimney) {
    const height = z(u, v);
    if (height !== undefined) {
      points.push([...toWorld(u, v), height + 1.2]);
    }
  }
  return points;
}

function facePoints({ points }: RoofFaces): { e: number; n: number; share: number }[] {
  return Array.from({ length: points.length / 3 }, (_, i) => ({ e: itemAt(points, 3 * i), n: itemAt(points, 3 * i + 1), share: itemAt(points, 3 * i + 2) }));
}

const gambrel =
  (ridgeOffsetM: number) =>
  (u: number, v: number): number | undefined => {
    const d = Math.abs(v - ridgeOffsetM);
    if (Math.abs(u) > 7.4 || d > 5.1) {
      return undefined;
    }
    const [upper, lower] = [Math.tan((22 * Math.PI) / 180), Math.tan((65 * Math.PI) / 180)];
    return 127.4 - upper * Math.min(d, 3.3) - lower * Math.max(d - 3.3, 0);
  };

test("a gambrel roof is told from its points, its ridge found off the outline's middle", () => {
  const fit = fitGambrel(scan(gambrel(-0.7)), OUTLINE);
  assert.ok(fit && isGambrel(fit), JSON.stringify(fit));
  assert.equal(fit.angle, 0);
  assert.ok(Math.abs(fit.offset + 0.7) <= 0.25, JSON.stringify(fit));
  assert.ok(Math.abs(fit.knee * 4.75 - 3.3) < 0.5 && Math.abs(fit.top - 127.4) < 0.2, JSON.stringify(fit));
  assert.ok(Math.abs((Math.atan(fit.slope) * 180) / Math.PI - 22) < 4 && Math.abs((Math.atan(fit.lowerSlope) * 180) / Math.PI - 65) < 10, JSON.stringify(fit));
  const shape = chooseRoofShape([], fit);
  assert.ok(shape && shape.shape === "gabled" && shape.gambrel && Math.abs(shape.gambrel.height - kneeShare(fit)) < 0.001, JSON.stringify(shape));
});

test("a gabled roof, a flat one by a lower wing, too few points and an outline with a hole are no gambrel roof", () => {
  const gabled = fitGambrel(
    scan((u, v) => (Math.abs(u) <= 7.4 && Math.abs(v) <= 5.1 ? 127 - 0.7 * Math.abs(v) : undefined)),
    OUTLINE,
  );
  assert.ok(gabled && !isGambrel(gabled), JSON.stringify(gabled));
  const flat = fitGambrel(
    scan((u, v) => (Math.abs(u) > 7.4 ? undefined : v < 3.5 ? 120 - 0.05 * Math.abs(v) : 116)),
    OUTLINE,
  );
  assert.ok(!flat || !isGambrel(flat), JSON.stringify(flat));
  assert.equal(fitGambrel(scan(gambrel(0)).slice(0, 10), OUTLINE), undefined);
  assert.equal(fitGambrel(scan(gambrel(0)), { ...OUTLINE, holes: [[toWorld(-1, -1), toWorld(1, -1), toWorld(1, 1)]] }), undefined);
});

test("a gambrel roof's faces cover its outline, the knee's share of the height along the gable ends", () => {
  const outer: Point[] = [[0, 0], [10, 0], [10, 8], [0, 8]];
  const faces = gambrelFaces(outer, 0, 0.6, 0.75);
  const points = facePoints(faces);
  const corners = faces.triangles.map((i): Point => {
    const { e, n } = itemAt(points, i);
    return [e, n];
  });
  let area = 0;
  for (let t = 0; t < corners.length; t += 3) {
    area += Math.abs(ringArea(corners.slice(t, t + 3)));
  }
  assert.ok(Math.abs(area - 80) < 1e-6, String(area));
  const shareAt = (e: number, n: number) => points.find((p) => Math.abs(p.e - e) < 1e-6 && Math.abs(p.n - n) < 1e-6)?.share;
  assert.deepEqual([0, 1.6, 4, 6.4, 8].map((n) => shareAt(0, n)), [0, 0.75, 1, 0.75, 0]);
});

test("a building given a gambrel roof is drawn by its faces, one of its storeys in the roof unless OSM tells those", () => {
  const b: Building = {
    osm: "w3",
    kind: "house",
    part: false,
    hasParts: false,
    height: 8.5,
    minHeight: 0,
    base: 119,
    levels: 2,
    roofShapeEstimated: true,
    roofShape: "gabled",
    roofHeightEstimated: true,
    polygon: { outer: [[0, 0], [14, 0], [14, 9.5], [0, 9.5]], holes: [] },
  };
  const result = applyLaserShapes([b], () => ({ shape: "gabled", angle: 0, rise: 4.6, top: 127.5, gambrel: { knee: 0.7, height: 0.65 } }));
  assert.deepEqual(result, { pitched: 1, flattened: 0, gambrel: 1 });
  assert.ok(b.roofFaces && b.roofFaces.triangles.length >= 12, JSON.stringify(b.roofFaces));
  assert.deepEqual([b.roofShape, b.roofAngle, b.roofHeight, b.levels, b.roofLevels], [undefined, undefined, 4.6, 1, 1]);
  const tagged: Building = { ...without(b, "roofFaces"), levels: 2, roofLevels: 1, roofShape: "gabled", roofShapeEstimated: true };
  applyLaserShapes([tagged], () => ({ shape: "gabled", angle: 0, rise: 4.6, top: 127.5, gambrel: { knee: 0.7, height: 0.65 } }));
  assert.deepEqual([tagged.levels, tagged.roofLevels], [2, 1]);
});

test("a height counted from storeys gives way to the measured top the storeys fit under", () => {
  const house = (fields: Partial<Building> = {}): Building => ({
    osm: "w4",
    kind: "yes",
    part: false,
    hasParts: false,
    height: 9.4,
    heightFromLevels: true,
    minHeight: 0,
    base: 100,
    levels: 2,
    roofShapeEstimated: true,
    roofShape: "gabled",
    roofHeight: 2.4,
    roofHeightEstimated: true,
    polygon: { outer: [[0, 0], [14, 0], [14, 9.5], [0, 9.5]], holes: [] },
    ...fields,
  });
  const measure = (b: Building) => applyLaserShapes([b], () => ({ shape: "gabled", angle: 0, rise: 4.75, top: 107.75, gambrel: { knee: 0.75, height: 0.3 } }));
  const counted = house();
  measure(counted);
  assert.deepEqual([counted.height, counted.roofHeight, counted.levels, counted.heightFromLevels], [7.75, 4.75, 1, undefined]);
  const kept: Building[] = [without(house(), "heightFromLevels"), house({ part: true }), house({ levels: 3 })];
  kept.forEach(measure);
  assert.deepEqual(kept.map((b) => b.height), [9.4, 9.4, 9.4]);
});

test("a gambrel roof's eaves are over the walls' storeys, its ridge and knee where they were measured", () => {
  const eavesAndKnee = (fields: Partial<Building>) => {
    const b: Building = {
      osm: "w5",
      kind: "house",
      part: false,
      hasParts: false,
      height: 8,
      minHeight: 0,
      base: 100,
      levels: 2,
      roofShapeEstimated: true,
      polygon: { outer: [[0, 0], [14, 0], [14, 9.5], [0, 9.5]], holes: [] },
      ...fields,
    };
    applyLaserShapes([b], () => ({ shape: "gabled", angle: 0, rise: 5, top: 108, gambrel: { knee: 0.75, height: 0.7 } }));
    const rise = defined(b.roofHeight);
    const shares = defined(b.roofFaces).points.filter((_, i) => i % 3 === 2);
    const knee = defined(shares.find((share) => share > 0.01 && share < 0.99));
    return [b.height - rise, b.height - rise + knee * rise].map((x) => Math.round(x * 100) / 100);
  };
  assert.deepEqual(eavesAndKnee({ height: 9 }), [4, 7.5]);
  assert.deepEqual(eavesAndKnee({}), [3.5, 6.5]);
  // an old house's storeys are taller
  assert.deepEqual(eavesAndKnee({ year: 1929 }), [4, 6.5]);
  // nothing under a building off the ground is a plinth
  assert.deepEqual(eavesAndKnee({ minHeight: 1 }), [4, 6.5]);
  // more storeys than there is room for leave the lower slopes their least rise
  assert.deepEqual(eavesAndKnee({ levels: 4 }), [5, 6.5]);
});

test("a roof OSM tags gambrel is gabled until its height is known, then drawn by its faces along its ridge", () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const { latitude, longitude } = projection.toGeo([east, north]);
    return { lat: latitude, lon: longitude };
  };
  const { features } = parseWorld(
    [{ type: "way", id: 40, tags: { building: "house", "roof:shape": "gambrel", "building:levels": "1", "roof:levels": "1" }, geometry: [at(0, 0), at(12, 0), at(12, 8), at(0, 8), at(0, 0)] }],
    origin,
  );
  const b = defined(features.buildings[0]);
  assert.deepEqual([b.roofShape, b.roofGambrel], ["gabled", true]);
  assert.equal(drawTaggedGambrels(features.buildings), 1);
  assert.ok(b.roofFaces && b.roofShape === undefined && b.roofHeight !== undefined, JSON.stringify(b));
  const westGableKnees = facePoints(b.roofFaces)
    .filter(({ e, share }) => Math.abs(e) < 0.05 && share > 0 && share < 1)
    .map(({ n }) => Math.round(n * 10) / 10);
  assert.deepEqual([...new Set(westGableKnees)].sort((x, y) => x - y), [1.4, 6.6]);
});

const [HALF_LONG, HALF_SHORT, KNEE_M] = [7, 4.75, 3.325];
const [UPPER_RUN, LOWER_RUN] = [Math.tan((22 * Math.PI) / 180), Math.tan((65 * Math.PI) / 180)];
const STRAIGHT: Polygon = { outer: [[993, 1995.25], [1007, 1995.25], [1007, 2004.75], [993, 2004.75]], holes: [] };
const cleanRoof = (d: number) => 127.4 - UPPER_RUN * Math.min(d, KNEE_M) - LOWER_RUN * Math.max(d - KNEE_M, 0);

function grid(height: (x: number, y: number) => number | undefined): [number, number, number][] {
  const points: [number, number, number][] = [];
  for (let x = -6.25; x <= 6.25; x += 1.25) {
    for (let y = -4.25; y <= 4.25; y += 0.5) {
      const z = height(x, y);
      if (z !== undefined) {
        points.push([1000 + x, 2000 + y, z]);
      }
    }
  }
  return points;
}

const values = (fit: GambrelFit) => [fit.angle, fit.offset, fit.knee, fit.rise, fit.top, fit.slope, fit.lowerSlope, fit.miss, fit.lowerMiss];
const riseM = Math.round((UPPER_RUN * KNEE_M + LOWER_RUN * (HALF_SHORT - KNEE_M)) * 100) / 100;
const exact = [0, 0, 0.7, riseM, 127.4, Math.round(UPPER_RUN * 1000) / 1000, Math.round(LOWER_RUN * 1000) / 1000, 0, 0];

test("a roof measured without noise is fitted as it is, points of trees over it and beyond its ends and eaves left out", () => {
  const plain = defined(fitGambrel(grid((_, y) => cleanRoof(Math.abs(y))), STRAIGHT));
  assert.deepEqual(values(plain), exact);
  assert.ok(plain.gabledLowerMiss > plain.lowerMiss, `${plain.gabledLowerMiss}`);
  const treed = grid((x, y) => cleanRoof(Math.abs(y)) + (x === 0 && y > 0 && y < 2 ? 5 : 0));
  assert.deepEqual(values(defined(fitGambrel(treed, STRAIGHT))).slice(0, 7), exact.slice(0, 7));
  const beyond: [number, number, number][] = [-HALF_LONG + 0.2, HALF_LONG - 0.2].flatMap((x) => [-1, 0, 1].map((y): [number, number, number] => [1000 + x, 2000 + y, 140]));
  assert.deepEqual(values(defined(fitGambrel([...grid((_, y) => cleanRoof(Math.abs(y))), ...beyond], STRAIGHT))), exact);
});

test("a ridge across the outline's long side is found across it", () => {
  const fit = defined(fitGambrel(grid((x) => 120 - 0.5 * Math.abs(x)), STRAIGHT));
  assert.deepEqual([fit.angle, fit.offset, fit.top, fit.slope, fit.miss], [90, 0, 120, 0.5, 0]);
});

test("a gabled roof's fit tells its lower points as near a gabled roof as a gambrel one", () => {
  const fit = defined(fitGambrel(grid((_, y) => 127 - 0.7 * Math.abs(y)), STRAIGHT));
  assert.deepEqual([fit.slope, fit.lowerSlope, fit.gabledLowerMiss, fit.miss], [0.7, 0.7, 0, 0]);
});

test("the lower slopes' points are counted on the side with fewer of them", () => {
  const few = grid((x, y) => (y > KNEE_M && Math.abs(x) > 2 ? undefined : cleanRoof(Math.abs(y))));
  const northLower = few.filter(([, n]) => n - 2000 > KNEE_M).length;
  const fit = defined(fitGambrel(few, STRAIGHT));
  assert.deepEqual([fit.offset, fit.lowerPoints], [0, northLower]);
});

test("an outline filling little of the box around it gets no fit", () => {
  const triangle: Polygon = { outer: [[993, 1995.25], [1007, 1995.25], [993, 2004.75]], holes: [] };
  assert.equal(fitGambrel(grid((_, y) => cleanRoof(Math.abs(y))), triangle), undefined);
});

test("a fit is a gambrel roof only with its slopes, their bend, its misses, points and rise all as a gambrel's", () => {
  const slopeOf = (degrees: number) => Math.tan((degrees * Math.PI) / 180);
  const fit: GambrelFit = { angle: 0, offset: 0, knee: 0.65, rise: 4.4, top: 127, slope: slopeOf(25), lowerSlope: slopeOf(65), miss: 0.1, lowerMiss: 0.1, gabledLowerMiss: 0.9, lowerPoints: 12 };
  assert.ok(isGambrel(fit));
  const not: Partial<GambrelFit>[] = [
    { slope: slopeOf(5) },
    { slope: slopeOf(46), lowerSlope: slopeOf(70) },
    { slope: slopeOf(15), lowerSlope: slopeOf(37) },
    { lowerSlope: slopeOf(85) },
    { slope: slopeOf(35), lowerSlope: slopeOf(45) },
    { miss: 0.4 },
    { lowerMiss: 0.6, gabledLowerMiss: 2 },
    { lowerMiss: 0.3, gabledLowerMiss: 0.5 },
    { gabledLowerMiss: 0.3 },
    { lowerPoints: 2 },
    { rise: 1.8, knee: 0.1 },
    { knee: 0.9 },
  ];
  for (const change of not) {
    assert.ok(!isGambrel({ ...fit, ...change }), JSON.stringify(change));
  }
});

test("the knee's share of the roof's height is the lower slopes' part of its rise", () => {
  assert.ok(Math.abs(kneeShare({ knee: 0.5, slope: 1, lowerSlope: 3 }) - 0.75) < 1e-9);
  assert.ok(Math.abs(kneeShare({ knee: 0.8, slope: 0.5, lowerSlope: 2 }) - 0.5) < 1e-9);
});

test("only a gabled building with its ridge and roof height, no faces yet, no hole and a filled outline is drawn by faces", () => {
  const gabled: Building = {
    osm: "w6",
    kind: "house",
    part: false,
    hasParts: false,
    height: 8,
    minHeight: 0,
    roofShape: "gabled",
    roofAngle: 0,
    roofHeight: 3,
    polygon: STRAIGHT,
  };
  assert.ok(drawableByFaces(gabled));
  const not: Building[] = [
    without(gabled, "roofShape"),
    without(gabled, "roofAngle"),
    without(gabled, "roofHeight"),
    { ...gabled, roofHeight: 0 },
    { ...gabled, roofFaces: { points: [], triangles: [] } },
    { ...gabled, polygon: { ...STRAIGHT, holes: [[[999, 1999], [1001, 1999], [1001, 2001]]] } },
    { ...gabled, polygon: { outer: [[993, 1995], [1007, 1995], [993, 2005]], holes: [] } },
  ];
  assert.deepEqual(not.map(drawableByFaces), not.map(() => false));
  assert.equal(drawTaggedGambrels([{ ...gabled }, { ...without(gabled, "roofAngle"), roofGambrel: true }]), 0);
  assert.equal(drawTaggedGambrels([{ ...gabled, roofGambrel: true }]), 1);
});

test("the faces of a slanted outline far from the origin lie in it, with the shares of one lying east", () => {
  const outer: Point[] = [toWorld(-7, -4), toWorld(7, -4), toWorld(7, 4), toWorld(-7, 4)];
  const straight: Point[] = [[-7, -4], [7, -4], [7, 4], [-7, 4]];
  const sharesBy = (faces: RoofFaces, local: (e: number, n: number) => Point) =>
    facePoints(faces)
      .map(({ e, n, share }) => [...local(e, n).map((x) => Math.round(x * 1000) / 1000 + 0), share])
      .sort((a, b) => itemAt(a, 0) - itemAt(b, 0) || itemAt(a, 1) - itemAt(b, 1));
  const slanted = sharesBy(gambrelFaces(outer, ANGLE, 0.6, 0.75), (e, n) => [
    (e - CX) * Math.cos(ANGLE) + (n - CY) * Math.sin(ANGLE),
    -(e - CX) * Math.sin(ANGLE) + (n - CY) * Math.cos(ANGLE),
  ]);
  assert.deepEqual(slanted, sharesBy(gambrelFaces(straight, 0, 0.6, 0.75), (e, n) => [e, n]));
});
