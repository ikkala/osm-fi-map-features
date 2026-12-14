import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalProjection } from "./projection.ts";
import { roundProfile, taggedRounds, ROUND_PIECES } from "./roundRoofs.ts";
import { defined, parseWorld } from "./testing.ts";

test("a round roof's profile follows a circle's arc from the ridge down to the eaves", () => {
  const [rise, run] = [3, 7.5];
  const profile = roundProfile(rise, run);
  assert.equal(profile.length, ROUND_PIECES + 1);
  assert.deepEqual(profile[0], [0, 1]);
  assert.deepEqual(profile[ROUND_PIECES], [1, 0]);
  const radius = (run * run + rise * rise) / (2 * rise);
  for (const [d, share] of profile) {
    const x = d * run;
    assert.ok(Math.abs(share * rise - (Math.sqrt(radius * radius - x * x) - (radius - rise))) < 1e-9, String([d, share]));
  }
  // steeper towards the eaves, so the steps out are shorter there
  const steps = profile.slice(1).map(([d], i) => d - profile[i][0]);
  assert.ok(steps[ROUND_PIECES - 1] < steps[0], JSON.stringify(steps));
});

test("a roof OSM tags round is gabled until its height is known, then drawn by its faces, the gables' tops an arc", () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const { latitude, longitude } = projection.toGeo([east, north]);
    return { lat: latitude, lon: longitude };
  };
  // 20 m east to west by 10, its ridge so
  const { features } = parseWorld(
    [{ type: "way", id: 41, tags: { building: "yes", "roof:shape": "round", "roof:height": "3", height: "12" }, geometry: [at(0, 0), at(20, 0), at(20, 10), at(0, 10), at(0, 0)] }],
    origin,
  );
  const b = defined(features.buildings[0]);
  assert.deepEqual([b.roofShape, b.roofRound], ["gabled", true]);
  assert.equal(taggedRounds(features.buildings), 1);
  assert.ok(b.roofFaces && b.roofShape === undefined && b.roofHeight === 3, JSON.stringify(b));
  // the west gable's top: the arc's points, highest at the ridge
  const gable = new Map<number, number>();
  for (let i = 0; i < b.roofFaces.points.length; i += 3) {
    if (Math.abs(b.roofFaces.points[i]) < 0.05) {
      gable.set(Math.round(b.roofFaces.points[i + 1] * 100) / 100, b.roofFaces.points[i + 2]);
    }
  }
  const tops = [...gable.entries()].sort(([n1], [n2]) => n1 - n2);
  assert.equal(tops.length, 2 * ROUND_PIECES + 1);
  assert.deepEqual([tops[0][1], tops[ROUND_PIECES][1], tops[2 * ROUND_PIECES][1]], [0, 1, 0]);
  assert.ok(tops[1][1] > 1 / ROUND_PIECES, JSON.stringify(tops));
});
