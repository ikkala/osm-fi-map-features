import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { flightSteps, stepAtFlights } from "./flights.ts";
import { byNorthing, without } from "./testing.ts";

function steps(line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind: "steps", width: 4, layer: 0, bridge: false, tunnel: false, stepCount: 10, line, ...extra };
}

const smoothedSlabEdge = byNorthing((n) => (n >= 3 ? 102.2 : n <= -3 ? 100.6 : 100.6 + (1.6 * (n + 3)) / 6));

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
  const hill = byNorthing((n) => 100 + 0.16 * n);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, 10]])], hill), []);
  assert.deepEqual(flightSteps([without(steps([[0, 0], [0, -4]]), "stepCount")], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, -4]], { bridge: true, layer: 1 })], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [3, -2], [0, -4]])], smoothedSlabEdge), []);
  // a bank going on past the flight's ends, the ground there further apart than ten risers climb
  const bank = byNorthing((n) => 100 + 0.3 * n);
  assert.deepEqual(flightSteps([steps([[0, 1], [0, -1]])], bank), []);
});

const smoothed = (s: number) => (s <= -3 ? 102.2 : s >= 3 ? 100.6 : 101.4 - (1.6 * s) / 6);
const alongOf = (e: number, n: number) => 0.6 * (e - 500) + 0.8 * (n + 900) - 2;
const place = (s: number, across = 0): Point => [500 + 0.6 * (s + 2) - 0.8 * across, -900 + 0.8 * (s + 2) + 0.6 * across];
const slanted = (e: number, n: number): number => smoothed(alongOf(e, n));

test("a flight steps the ground along its own line wherever it lies, easing off beside its width", () => {
  const flight = steps([place(-2), place(2)]);
  const ground = stepAtFlights(slanted, flightSteps([flight], slanted));
  const moved = (s: number, across: number) => (ground(...place(s, across)) ?? NaN) - slanted(...place(s, across));
  const full = moved(-2.5, 0);
  assert.ok(Math.abs(full - (102.2 - smoothed(-2.5))) < 1e-6, String(full));
  for (const across of [-1.9, 1.9]) {
    assert.ok(Math.abs(moved(-2.5, across) - full) < 1e-6);
  }
  for (const across of [-2.5, 2.5]) {
    assert.ok(Math.abs(moved(-2.5, across) - full / 2) < 1e-6, String(moved(-2.5, across)));
  }
  for (const [s, across] of [[-2.5, 3.2], [-2.5, -3.2], [-5.2, 0], [5.2, 0]] as const) {
    assert.equal(moved(s, across), 0, `${s} ${across}`);
  }
  assert.ok(Math.abs((ground(...place(0)) ?? NaN) - 101.4) < 1e-6);
  assert.ok(Math.abs((ground(...place(2.5)) ?? NaN) - 100.6) < 1e-6);
});

test("no flight is made of other ways, and none where the ground is unknown or climbs more than the steps do", () => {
  const line: Point[] = [[0, 0], [0, -4]];
  assert.deepEqual(flightSteps([steps(line, { kind: "footway" })], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps(line, { tunnel: true })], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps(line, { layer: 1 })], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps([[0, 0], [0, 0]])], smoothedSlabEdge), []);
  assert.deepEqual(flightSteps([steps(line, { stepCount: 7 })], smoothedSlabEdge), []);
  assert.equal(flightSteps([steps(line, { stepCount: 9 })], smoothedSlabEdge).length, 1);
  const unknownAt = (gap: number) => (e: number, n: number) => (n === gap ? undefined : smoothedSlabEdge(e, n));
  assert.deepEqual(flightSteps([steps(line)], unknownAt(0)), []);
  assert.deepEqual(flightSteps([steps(line)], unknownAt(-4)), []);
  const flights = flightSteps([steps(line)], smoothedSlabEdge);
  assert.equal(stepAtFlights(unknownAt(-2), flights)(0, -2), undefined);
});
