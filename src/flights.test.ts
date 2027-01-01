import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { flightSteps, stepAtFlights } from "./flights.ts";
import { without } from "./testing.ts";

function steps(line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind: "steps", width: 4, layer: 0, bridge: false, tunnel: false, stepCount: 10, line, ...extra };
}

const smoothedSlabEdge = (_e: number, n: number) => (n >= 3 ? 102.2 : n <= -3 ? 100.6 : 100.6 + (1.6 * (n + 3)) / 6);

test("a flight of steps down off a slab the model smooths steps the ground: the slab up to its top, the square to its foot", () => {
  const flight = steps([[0, 0], [0, -4]]);
  const flights = flightSteps([flight], smoothedSlabEdge);
  assert.equal(flights.length, 1);
  const ground = stepAtFlights(smoothedSlabEdge, flights);
  const at = (e: number, n: number) => Math.round((ground(e, n) ?? NaN) * 100) / 100;
  assert.equal(at(0, 0), 102.2);
  assert.equal(at(0, 2), 102.2);
  assert.equal(at(0, -2), 101.4);
  assert.equal(at(0, -4), 100.6);
  assert.equal(at(0, -5), 100.6);
  const awayFromFlight: Point[] = [[10, -1], [0, 10], [0, -10]];
  for (const [e, n] of awayFromFlight) {
    assert.equal(ground(e, n), smoothedSlabEdge(e, n));
  }
  const drawnUp = stepAtFlights(smoothedSlabEdge, flightSteps([steps([[0, -4], [0, 0]])], smoothedSlabEdge));
  assert.equal(Math.round((drawnUp(0, -2) ?? NaN) * 100) / 100, 101.4);
});

test("steps up a slope the model has as it is, or without a step count, on a bridge, or turning, step nothing", () => {
  // ten risers' climb in 10 m
  const hill = (_e: number, n: number) => 100 + 0.16 * n;
  assert.deepEqual(flightSteps([steps([[0, 0], [0, 10]])], hill), []);
  assert.deepEqual(flightSteps([without(steps([[0, 0], [0, -4]]), "stepCount")], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, -4]], { bridge: true, layer: 1 })], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [3, -2], [0, -4]])], smoothedSlabEdge), []);
  // a bank going on past the flight's ends, the ground there further apart than ten risers climb
  const bank = (_e: number, n: number) => 100 + 0.3 * n;
  assert.deepEqual(flightSteps([steps([[0, 1], [0, -1]])], bank), []);
});
