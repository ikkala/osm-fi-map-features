import assert from "node:assert/strict";
import { test } from "node:test";
import type { Area, Road } from "./osm.ts";
import { smoothPaved } from "./smoothGround.ts";

// a square 80 m a side on ground rising 2 % east, with bumps 0.3 m high every 6 m
const square: Area = { osm: "w1", kind: "paved", polygon: { outer: [[0, 0], [80, 0], [80, 80], [0, 80]], holes: [] } };
const slope = (e: number) => 90 + 0.02 * e;
const bumpy = (e: number, n: number) => slope(e) + 0.3 * Math.sin((2 * Math.PI * e) / 6) * Math.sin((2 * Math.PI * n) / 6);

test("a paved area's ground is smoothed to its shape, the bumps gone and the slope kept; outside it as it was", () => {
  const ground = smoothPaved([square], [], [], bumpy);
  for (const [e, n] of [[40, 40], [21.5, 57.5], [60, 25]]) {
    assert.ok(Math.abs((ground(e, n) ?? 0) - slope(e)) < 0.05, `at ${e}, ${n}: ${ground(e, n)} for ${slope(e)}`);
  }
  assert.equal(ground(-10, 40), bumpy(-10, 40));
  assert.equal(ground(40, 81.5), bumpy(40, 81.5));
  // at its edge as the ground around, eased in from it
  assert.ok(Math.abs((ground(0.01, 40.5) ?? 0) - bumpy(0.01, 40.5)) < 0.01);
});

test("near a flight of steps, a tunnel or a bridge the ground stays as it is, for the layers over it to step it", () => {
  const steps: Road = { osm: "w2", kind: "steps", line: [[40, 30], [40, 50]], width: 3, layer: 0, bridge: false, tunnel: false };
  const tunnel: Road = { osm: "w3", kind: "footway", line: [[20, 60], [30, 60]], width: 3, layer: -1, bridge: false, tunnel: true };
  const street: Road = { osm: "w4", kind: "residential", line: [[60, 10], [60, 20]], width: 6, layer: 0, bridge: false, tunnel: false };
  const ground = smoothPaved([square], [], [steps, tunnel, street], bumpy);
  assert.equal(ground(41.5, 40), bumpy(41.5, 40));
  assert.equal(ground(25, 61.5), bumpy(25, 61.5));
  assert.ok(Math.abs((ground(61.5, 15) ?? 0) - slope(61.5)) < 0.05);
  assert.ok(Math.abs((ground(60, 60) ?? 0) - slope(60)) < 0.05);
});

test("ground of other areas, or none, is left as it is", () => {
  const grass: Area = { ...square, kind: "grass" };
  assert.equal(smoothPaved([grass], [], [], bumpy)(40, 40), bumpy(40, 40));
  assert.equal(smoothPaved([square], [], [], () => undefined)(40, 40), undefined);
});
