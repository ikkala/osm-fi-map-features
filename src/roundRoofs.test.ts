import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalProjection } from "./projection.ts";
import { roundProfile, drawTaggedRounds, SLOPES_PER_SIDE } from "./roundRoofs.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { defined, parseWorld } from "./testing.ts";

test("a round roof's profile follows a circle's arc from the ridge down to the eaves", () => {
  const [rise, run] = [3, 7.5];
  const profile = roundProfile(rise, run);
  assert.equal(profile.length, SLOPES_PER_SIDE + 1);
  assert.deepEqual(profile[0], [0, 1]);
  assert.deepEqual(profile[SLOPES_PER_SIDE], [1, 0]);
  const radius = (run * run + rise * rise) / (2 * rise);
  for (const [d, share] of profile) {
    const x = d * run;
    assert.ok(Math.abs(share * rise - (Math.sqrt(radius * radius - x * x) - (radius - rise))) < 1e-9, String([d, share]));
  }
  const steps = pairsOf(profile).map(([[d], [next]]) => next - d);
  assert.ok(lastOf(steps) < firstOf(steps), JSON.stringify(steps));
});

test("a roof OSM tags round is gabled until its height is known, then drawn by its faces, the gables' tops an arc", () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const { latitude, longitude } = projection.toGeo([east, north]);
    return { lat: latitude, lon: longitude };
  };
  const { features } = parseWorld(
    [{ type: "way", id: 41, tags: { building: "yes", "roof:shape": "round", "roof:height": "3", height: "12" }, geometry: [at(0, 0), at(20, 0), at(20, 10), at(0, 10), at(0, 0)] }],
    origin,
  );
  const b = defined(features.buildings[0]);
  assert.deepEqual([b.roofShape, b.roofRound], ["gabled", true]);
  assert.equal(drawTaggedRounds(features.buildings), 1);
  assert.ok(b.roofFaces && b.roofShape === undefined && b.roofHeight === 3, JSON.stringify(b));
  const westGable = new Map<number, number>();
  const { points } = b.roofFaces;
  for (let i = 0; i < points.length; i += 3) {
    if (Math.abs(itemAt(points, i)) < 0.05) {
      westGable.set(Math.round(itemAt(points, i + 1) * 100) / 100, itemAt(points, i + 2));
    }
  }
  const tops = [...westGable].sort(([n1], [n2]) => n1 - n2).map(([, top]) => top);
  assert.equal(tops.length, 2 * SLOPES_PER_SIDE + 1);
  assert.deepEqual([tops[0], tops[SLOPES_PER_SIDE], tops[2 * SLOPES_PER_SIDE]], [0, 1, 0]);
  assert.ok(itemAt(tops, 1) > 1 / SLOPES_PER_SIDE, JSON.stringify(tops));
});

function buildingOf(corners: readonly (readonly [east: number, north: number])[], tags: Record<string, string>) {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const geometry = [...corners, ...corners.slice(0, 1)].map(([east, north]) => {
    const { latitude, longitude } = projection.toGeo([east, north]);
    return { lat: latitude, lon: longitude };
  });
  const { features } = parseWorld([{ type: "way", id: 42, tags: { building: "yes", height: "12", "roof:height": "3", ...tags }, geometry }], origin);
  return defined(features.buildings[0]);
}

test("a round roof turned and away from the origin has its arc across its own ridge", () => {
  const [rise, halfLength, run, turnRad] = [3, 10, 5, Math.PI / 6];
  const [middleEast, middleNorth] = [100, -40];
  const turned = (along: number, across: number) =>
    [middleEast + along * Math.cos(turnRad) - across * Math.sin(turnRad), middleNorth + along * Math.sin(turnRad) + across * Math.cos(turnRad)] as const;
  const b = buildingOf([turned(-halfLength, -run), turned(halfLength, -run), turned(halfLength, run), turned(-halfLength, run)], { "roof:shape": "round" });
  assert.equal(drawTaggedRounds([b]), 1);
  const { points } = defined(b.roofFaces);
  const radius = (run * run + rise * rise) / (2 * rise);
  for (let i = 0; i < points.length; i += 3) {
    const across = -(itemAt(points, i) - middleEast) * Math.sin(turnRad) + (itemAt(points, i + 1) - middleNorth) * Math.cos(turnRad);
    const arc = Math.sqrt(Math.max(0, radius * radius - across * across)) - (radius - rise);
    assert.ok(Math.abs(itemAt(points, i + 2) * rise - arc) < 0.05, `${across} m from the ridge: ${itemAt(points, i + 2) * rise}, not ${arc}`);
  }
});

test("a building not tagged round, or with no height of its roof, is left as it is", () => {
  const gabled = buildingOf([[0, 0], [20, 0], [20, 10], [0, 10]], { "roof:shape": "gabled" });
  const { roofHeight: _, ...unmeasured } = { ...gabled, roofRound: true };
  assert.equal(drawTaggedRounds([gabled, unmeasured]), 0);
  assert.deepEqual([gabled.roofShape, gabled.roofFaces, unmeasured.roofFaces], ["gabled", undefined, undefined]);
});
