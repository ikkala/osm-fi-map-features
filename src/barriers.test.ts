import assert from "node:assert/strict";
import { test } from "node:test";
import { leaveOutOnDecks, openBarriers } from "./barriers.ts";
import type { Point } from "./geometry.ts";
import type { Barrier, MapFeatures, Road } from "./osm.ts";

function road(line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind: "footway", width: 2, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

function barrier(line: Point[], extra: Partial<Barrier> = {}): Barrier {
  return { osm: "w2", kind: "fence", height: 1.2, line, ...extra };
}

function features(extra: Partial<MapFeatures>): MapFeatures {
  return { roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [], ...extra };
}

const linesOf = (map: MapFeatures) => map.barriers.map((b) => b.line.map((p) => p.map((v) => Math.round(v * 10) / 10)));

function opened(line: Point[], extra: Partial<MapFeatures>, barrierTags: Partial<Barrier> = {}) {
  const map = features({ ...extra, barriers: [barrier(line, barrierTags)] });
  openBarriers(map);
  return linesOf(map);
}

test("a fence with corners keeps them on both sides of an opening in any of its legs", () => {
  const bent: Point[] = [[0, 0], [20, 0], [20, 20], [40, 20]];
  assert.deepEqual(opened(bent, { roads: [road([[15, 10], [25, 10]])] }), [
    [[0, 0], [20, 0], [20, 8.8]],
    [[20, 11.2], [20, 20], [40, 20]],
  ]);
  assert.deepEqual(opened(bent, { roads: [road([[30, 15], [30, 25]])] }), [
    [[0, 0], [20, 0], [20, 20], [28.8, 20]],
    [[31.2, 20], [40, 20]],
  ]);
});

test("openings that overlap are one, and leave no slivers between or at the ends", () => {
  const across = (e: number) => road([[e, -5], [e, 5]]);
  const line: Point[] = [[0, 0], [30, 0]];
  assert.deepEqual(opened(line, { roads: [across(12), across(10)] }), [[[0, 0], [8.8, 0]], [[13.2, 0], [30, 0]]]);
  assert.deepEqual(opened(line, { roads: [across(12.6), across(10)] }), [[[0, 0], [8.8, 0]], [[13.8, 0], [30, 0]]]);
  assert.deepEqual(opened(line, { roads: [across(13), across(10)] }), [[[0, 0], [8.8, 0]], [[11.2, 0], [11.8, 0]], [[14.2, 0], [30, 0]]]);
  assert.deepEqual(opened(line, { roads: [across(1), across(29)] }), [[[2.2, 0], [27.8, 0]]]);
  assert.deepEqual(opened(line, { roads: [across(0), across(30)] }), [[[1.2, 0], [28.8, 0]]]);
});

test("a track opens a fence as a road does", () => {
  const pieces = opened([[0, 0], [30, 0]], { rails: [{ osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[10, -5], [10, 5]] }] });
  assert.equal(pieces.length, 2);
});

test("a gate opens a fence running any way, as far as the fence goes on under it", () => {
  const north: Point[] = [[0, 0], [0, 20]];
  const gate = (point: Point, across: number) => ({ gates: [{ point, across, width: 4 }] });
  assert.deepEqual(opened(north, gate([0, 10], 90)), [[[0, 0], [0, 8]], [[0, 12], [0, 20]]]);
  assert.deepEqual(opened(north, gate([0.9, 10], 270)), [[[0, 0], [0, 8]], [[0, 12], [0, 20]]]);
  assert.deepEqual(opened(north, gate([1.1, 10], 90)), [[[0, 0], [0, 20]]]);
  assert.deepEqual(opened(north, gate([0, 1], 90)), [[[0, 3], [0, 20]]]);
  assert.deepEqual(opened(north, gate([0, 19], 90)), [[[0, 0], [0, 17]]]);
  assert.deepEqual(opened(north, gate([0, 10], 50)), [[[0, 0], [0, 8.5]], [[0, 11.5], [0, 20]]]);
  assert.deepEqual(opened(north, gate([0, 10], 40)), [[[0, 0], [0, 20]]]);
  assert.deepEqual(opened([[5, 5], [17, 21]], gate([11, 13], 53.13)), [[[5, 5], [9.8, 11.4]], [[12.2, 14.6], [17, 21]]]);
  assert.deepEqual(opened([[0, 0], [10, 0], [10, 0], [20, 0]], gate([10, 0], 0)), [[[0, 0], [8, 0]], [[12, 0], [20, 0]]]);
});

test("a wall is open at both portals of a bored tunnel, where its lines end", () => {
  const tunnel = (line: Point[], extra: Partial<Road> = {}) => road(line, { tunnel: true, ...extra });
  const beforeMouth = (e: number): Point[] => [[e, -10], [e, 10]];
  const roads = [tunnel([[10, 0], [30, 0], [50, 0]])];
  for (const e of [8, 52]) {
    assert.equal(opened(beforeMouth(e), { roads }).length, 2, `at ${e}`);
  }
  for (const e of [6, 20, 30, 54]) {
    assert.equal(opened(beforeMouth(e), { roads }).length, 1, `at ${e}`);
  }
  const slanting = [tunnel([[10, 10], [16, 18]])];
  assert.equal(opened([[5, 10], [11, 5.5]], { roads: slanting }).length, 2);
  const joined = [tunnel([[10, 0], [30, 0]]), tunnel([[30, 0], [30, 20]])];
  assert.equal(opened(beforeMouth(29), { roads: joined }).length, 1);
  assert.equal(opened(beforeMouth(8), { roads: joined }).length, 2);
  assert.equal(opened(beforeMouth(8), { roads: [tunnel([[10, 0], [30, 0]], { lid: [1, 1] })] }).length, 1);
});

test("only a railing fence on a layer is taken to be on a bridge", () => {
  const roads = [road([[10, -5], [10, 5]])];
  const line: Point[] = [[0, 0], [30, 0]];
  assert.equal(opened(line, { roads }, { material: "railing", layer: 1 }).length, 1);
  assert.equal(opened(line, { roads }, { material: "railing" }).length, 2);
  assert.equal(opened(line, { roads }, { material: "wood", layer: 1 }).length, 2);
  assert.equal(opened(line, { roads }, { material: "railing", layer: 1, kind: "wall" }).length, 2);
});

const bridge = (height: number) => road([[20, 0], [40, 0]], { bridge: true, deck: [height, height], width: 8 });

function onDecks(line: Point[], roads: Road[], barrierTags: Partial<Barrier> = {}, ground: number | null = 100) {
  const map = features({ roads, barriers: [barrier(line, barrierTags)] });
  const count = leaveOutOnDecks(map, () => ground ?? undefined);
  return { count, lines: linesOf(map), onDeck: map.barriers.filter((b) => b.onDeck).length };
}

test("a wall along a deck is left out only where the deck is clear of the ground", () => {
  const along: Point[] = [[0, 3], [60, 3]];
  assert.deepEqual(onDecks(along, [bridge(101)], { kind: "wall" }), { count: 1, lines: [[[0, 3], [14.5, 3]], [[45.5, 3], [60, 3]]], onDeck: 0 });
  assert.equal(onDecks(along, [bridge(100.9)], { kind: "wall" }).count, 0);
  assert.equal(onDecks(along, [bridge(104)], { kind: "wall" }, null).count, 0);
  assert.equal(onDecks(along, [], { kind: "wall" }).count, 0);
});

test("a barrier along a deck is on it up to its own length from the deck's edge", () => {
  const along = (n: number): Point[] => [[25, n], [35, n]];
  assert.deepEqual(onDecks(along(6), [bridge(104)]).lines, []);
  assert.equal(onDecks(along(6.1), [bridge(104)]).count, 0);
});

test("a barrier across a low deck is left out unless the deck is clear over its top", () => {
  const across: Point[] = [[30, -10], [30, 10]];
  assert.deepEqual(onDecks(across, [bridge(101.6)], { kind: "wall" }), { count: 1, lines: [[[30, -10], [30, -4.5]], [[30, 4.5], [30, 10]]], onDeck: 0 });
  assert.equal(onDecks(across, [bridge(101.8)], { kind: "wall" }).count, 0);
  assert.equal(onDecks(across, [bridge(100)], { kind: "wall" }, null).count, 0);
});

test("a retaining wall is left out on a lid, its stretches out to the lid's edges", () => {
  const lidded = road([[20, 0], [40, 0]], { tunnel: true, lid: [104, 104], width: 2 });
  const { lines } = onDecks([[30, -10], [30, 10]], [lidded], { kind: "retaining_wall" });
  assert.deepEqual(lines, [[[30, -10], [30, -4.5]], [[30, 4.5], [30, 10]]]);
  assert.equal(onDecks([[30, -10], [30, 10]], [road([[20, 0], [40, 0]], { tunnel: true, lid: [100.5, 100.5] })], { kind: "retaining_wall" }).count, 0);
});

test("a railing starting on a deck keeps that stretch as the deck's, with its corners", () => {
  const line: Point[] = [[30, 3], [35, 3.5], [60, 3.5]];
  const { lines, onDeck } = onDecks(line, [bridge(104)], { material: "railing" });
  assert.equal(onDeck, 1);
  assert.deepEqual(lines, [
    [[44.5, 3.5], [60, 3.5]],
    [[30, 3], [35, 3.5], [44.5, 3.5]],
  ]);
});
