import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { flightSteps, stepAtFlights } from "./flights.ts";

function steps(line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind: "steps", width: 4, layer: 0, bridge: false, tunnel: false, stepCount: 10, line, ...extra };
}

// a slab's edge at n = 0, which the model has as a slope
const smoothed = (_e: number, n: number) => (n >= 3 ? 102.2 : n <= -3 ? 100.6 : 100.6 + (1.6 * (n + 3)) / 6);

test("a flight of steps down off a slab the model smooths steps the ground: the slab up to its top, the square to its foot", () => {
  const flight = steps([[0, 0], [0, -4]]);
  const flights = flightSteps([flight], smoothed);
  assert.equal(flights.length, 1);
  const ground = stepAtFlights(smoothed, flights);
  const at = (e: number, n: number) => Math.round((ground(e, n) ?? NaN) * 100) / 100;
  assert.equal(at(0, 0), 102.2);
  assert.equal(at(0, 2), 102.2);
  assert.equal(at(0, -2), 101.4);
  assert.equal(at(0, -4), 100.6);
  assert.equal(at(0, -5), 100.6);
  const awayFromFlight: Point[] = [[10, -1], [0, 10], [0, -10]];
  for (const [e, n] of awayFromFlight) {
    assert.equal(ground(e, n), smoothed(e, n));
  }
  const drawnUp = stepAtFlights(smoothed, flightSteps([steps([[0, -4], [0, 0]])], smoothed));
  assert.equal(Math.round((drawnUp(0, -2) ?? NaN) * 100) / 100, 101.4);
});

test("steps up a slope the model has as it is, or without a step count, on a bridge, or turning, step nothing", () => {
  // ten risers' climb in 10 m
  const hill = (_e: number, n: number) => 100 + 0.16 * n;
  assert.deepEqual(flightSteps([steps([[0, 0], [0, 10]])], hill), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, -4]], { stepCount: undefined })], smoothed), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, -4]], { bridge: true, layer: 1 })], smoothed), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [3, -2], [0, -4]])], smoothed), []);
  // a bank going on past the flight's ends, the ground there further apart than ten risers climb
  const bank = (_e: number, n: number) => 100 + 0.3 * n;
  assert.deepEqual(flightSteps([steps([[0, 1], [0, -1]])], bank), []);
});
