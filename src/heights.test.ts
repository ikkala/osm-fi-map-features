import assert from "node:assert/strict";
import { test } from "node:test";
import { bridgeSpans, deckAt } from "./bridges.ts";
import type { Point } from "./geometry.ts";
import { solveHeights } from "./heights.ts";
import type { Rail, Road } from "./osm.ts";
import { defined } from "./testing.ts";
import { DECK_THICKNESS_M, GRADE, LEAST_CLEARANCE_M, MIN_CLEARANCE_M } from "./ways.ts";

function road(osm: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

function solved(roads: Road[], rails: Rail[], heightAt: (e: number, n: number) => number | undefined) {
  const spans = [...bridgeSpans(roads, heightAt), ...bridgeSpans(rails, heightAt)];
  return solveHeights(roads, rails, spans, heightAt);
}

const flat = () => 100;
const near = (a: number, b: number, tolerance = 0.02) => Math.abs(a - b) <= tolerance;

test("a deck with nothing under it runs straight from the ground at one end to the other", () => {
  const slope = (e: number) => 100 + Math.min(Math.max(e, 0), 40) / 10;
  const bridge = road("w1", [[0, 0], [40, 0]], { layer: 1, bridge: true });
  const roads = [road("w2", [[-40, 0], [0, 0]]), bridge, road("w3", [[40, 0], [80, 0]])];
  const { conflicts } = solved(roads, [], slope);
  const deck = defined(bridge.deck);
  assert.ok(near(deckAt(bridge.line, deck, [0, 0]), 100) && near(deckAt(bridge.line, deck, [20, 0]), 102) && near(deckAt(bridge.line, deck, [40, 0]), 104));
  assert.equal(roads.length, 3);
  assert.deepEqual(conflicts, []);
});

test("a road under a footbridge too low over it goes down into a cut: raising a deck the data does not ask for costs more", () => {
  // a 2.5 m footbridge 1 m over the ground, over a 12 m wide primary
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const west = road("w2", [[-100, 0], [-10, 0]], { kind: "footway", width: 2.5 });
  const east = road("w3", [[10, 0], [100, 0]], { kind: "footway", width: 2.5 });
  const primary = road("w4", [[0, -100], [0, 100]], { kind: "primary", width: 12 });
  const roads = [bridge, west, east, primary];
  const { raised, cut } = solved(roads, [], flat);
  assert.deepEqual([[...raised], [...cut]], [[], ["w1"]]);
  assert.ok(defined(bridge.deck).every((h) => near(h, 100)));
  // the cut: a road's room and the deck under the deck's top, its ramps at vehicles' grade
  const floor = roads.find((r) => r.kind === "primary" && r.floor);
  assert.ok(floor?.floor && near(Math.min(...floor.floor), 100 - DECK_THICKNESS_M - MIN_CLEARANCE_M.vehicles));
  const ramp = defined(floor?.floor);
  const length = Math.hypot(floor.line[0][0] - floor.line[floor.line.length - 1][0], floor.line[0][1] - floor.line[floor.line.length - 1][1]);
  assert.ok(length >= (2 * (DECK_THICKNESS_M + MIN_CLEARANCE_M.vehicles)) / GRADE.vehicles && ramp.length > 2);
});

test("a narrow path under a railway's bridge too low over it goes down into a cut, the railway staying as it is", () => {
  const railway: Rail = { osm: "w1", kind: "rail", layer: 1, bridge: true, tunnel: false, line: [[-15, 0], [15, 0]] };
  const rails: Rail[] = [railway, { osm: "w2", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[-300, 0], [-15, 0]] }, { osm: "w3", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[15, 0], [300, 0]] }];
  const path = road("w4", [[0, -100], [0, 100]], { kind: "footway", width: 2 });
  const roads = [path];
  const { raised, cut } = solved(roads, rails, flat);
  assert.deepEqual([[...raised], [...cut]], [[], ["w1"]]);
  assert.ok(defined(railway.deck).every((h) => near(h, 100)));
  // the cut: people's room and the deck under the deck's top, ramping up at people's grade
  const floor = roads.find((r) => r.floor);
  assert.ok(floor?.floor && near(Math.min(...floor.floor), 100 - DECK_THICKNESS_M - MIN_CLEARANCE_M.people));
  assert.equal(roads.length, 3);
});

test("a way with the room OSM tells keeps to the ground under the deck, which rises for it", () => {
  // a railway bridge over a road tagged with its clearance: a cut would be cheaper, but the road keeps to the ground
  const railway: Rail = { osm: "w1", kind: "rail", layer: 1, bridge: true, tunnel: false, line: [[-15, 0], [15, 0]] };
  const rails: Rail[] = [railway, { osm: "w2", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[-400, 0], [-15, 0]] }, { osm: "w3", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[15, 0], [400, 0]] }];
  const tagged = road("w4", [[0, -60], [0, 60]], { kind: "service", width: 4, clearance: 4.5 });
  const roads = [tagged];
  solved(roads, rails, flat);
  assert.equal(roads.length, 1);
  assert.equal(tagged.floor, undefined);
  assert.ok(deckAt(railway.line, defined(railway.deck), [0, 0]) >= 100 + 4.5 + DECK_THICKNESS_M - 0.02);
});

test("an embankment raises a way it crosses at grade too: where that moves more, the way under goes down instead", () => {
  // as the footbridge over the primary, but a wide street crossing each approach 15 m out
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const west = road("w2", [[-100, 0], [-25, 0], [-10, 0]], { kind: "footway", width: 2.5 });
  const east = road("w3", [[10, 0], [25, 0], [100, 0]], { kind: "footway", width: 2.5 });
  const streets = [-25, 25].map((e, i) => road(`w${5 + i}`, [[e, -300], [e, 0], [e, 300]], { kind: "secondary", width: 20 }));
  const primary = road("w4", [[0, -40], [0, 40]], { kind: "primary", width: 6 });
  const roads = [bridge, west, east, primary, ...streets];
  const { cut } = solved(roads, [], flat);
  assert.deepEqual([...cut], ["w1"]);
  assert.ok(roads.filter((r) => r.kind === "secondary").every((r) => r.deck === undefined && r.floor === undefined));
});

test("steps telling a deck's height hold it there", () => {
  const bridge = road("w1", [[0, 0], [20, 0], [40, 0]], { layer: 1, bridge: true });
  const steps = road("w4", [[20, 0], [20, 10]], { kind: "steps", width: 2, stepCount: 25, incline: "down" });
  const roads = [road("w2", [[-40, 0], [0, 0]]), bridge, road("w3", [[40, 0], [80, 0]]), steps];
  solved(roads, [], flat);
  // a little under it, the crest rounded
  const top = deckAt(bridge.line, defined(bridge.deck), [20, 0]);
  assert.ok(top >= 103 - 0.01 && top <= 104);
});

test("a railway under a deck gets its bed's ceiling there", () => {
  const bridge = road("w1", [[0, -10], [0, 10]], { layer: 1, bridge: true });
  const roads = [bridge, road("w2", [[0, -100], [0, -10]]), road("w3", [[0, 10], [0, 100]])];
  const tram: Rail = { osm: "w4", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[-50, 0], [50, 0]] };
  const rails = [tram];
  const { ceiling } = solved(roads, rails, flat);
  const top = deckAt(bridge.line, defined(bridge.deck), [0, 0]);
  const at = ceiling([0, 0], 0);
  assert.ok(at !== undefined && near(at, top - DECK_THICKNESS_M - LEAST_CLEARANCE_M.trams));
  assert.equal(ceiling([40, 0], 0), undefined);
});

test("where the constraints conflict the softest gives way, and the conflict is told with its place", () => {
  // a short bridge between two ways whose decks hold its ends at 100, over a road tagged with 4.5 m of room: the
  // deck cannot rise, and the road cannot keep to the ground
  const bridge = road("w1", [[-5, 0], [5, 0]], { layer: 1, bridge: true });
  const held = [road("w2", [[-30, 0], [-5, 0]], { deck: [100, 100] }), road("w3", [[5, 0], [30, 0]], { deck: [100, 100] })];
  const tagged = road("w4", [[0, -60], [0, 60]], { kind: "service", width: 4, clearance: 4.5 });
  const roads = [...held, bridge, tagged];
  const { conflicts, cut } = solved(roads, [], flat);
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].what, /w4 under w1/);
  assert.ok(near(conflicts[0].at[0], 0) && near(conflicts[0].at[1], 0));
  assert.deepEqual([...cut], ["w1"]);
});

test("a cut reaches no junction with ways of other users away from the decks: the room shrinks to what it gives short of it", () => {
  // a footbridge 4 m over a primary in a hollow, a path meeting the primary 15 m out: the cut the room needs would
  // reach the junction, and goes only as deep as the grade from there allows
  const valley = (e: number) => 100 + 0.4 * Math.min(Math.abs(e), 10);
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const west = road("w2", [[-100, 0], [-10, 0]], { kind: "footway", width: 2.5 });
  const east = road("w3", [[10, 0], [100, 0]], { kind: "footway", width: 2.5 });
  const primary = road("w4", [[0, -100], [0, 15], [0, 100]], { kind: "primary", width: 6 });
  const street = road("w5", [[0, 15], [-80, 15]], { kind: "footway", width: 2.5 });
  const roads = [bridge, west, east, primary, street];
  const { conflicts, cut } = solved(roads, [], valley);
  assert.deepEqual([...cut], ["w1"]);
  assert.ok(defined(bridge.deck).every((h) => near(h, 104)));
  assert.ok(roads.filter((r) => r.osm === "w5").every((r) => r.floor === undefined && r.deck === undefined));
  // the primary keeps to the ground at the junction, its floor no deeper than the grade from there
  const floors = roads.filter((r) => r.kind === "primary" && r.floor);
  assert.equal(floors.length, 1);
  const floor = defined(floors[0].floor);
  assert.ok(Math.min(...floor) >= 100 - GRADE.vehicles * 15 - 0.02 && Math.min(...floor) < 100 - 0.5);
  assert.ok(floors[0].line.every((p) => p[1] <= 15 + 1e-9));
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].what, /w4 under w1 keeps 3\.\d m/);
});

test("ways meeting under a deck go down into the cut together", () => {
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const west = road("w2", [[-100, 0], [-10, 0]], { kind: "footway", width: 2.5 });
  const east = road("w3", [[10, 0], [100, 0]], { kind: "footway", width: 2.5 });
  const primary = road("w4", [[0, -100], [0, 0], [0, 100]], { kind: "primary", width: 6 });
  const street = road("w5", [[0, 0], [-80, -60]], { kind: "residential", width: 6 });
  const roads = [bridge, west, east, primary, street];
  const { conflicts } = solved(roads, [], flat);
  assert.deepEqual(conflicts, []);
  const lowest = (kind: string) => Math.min(...roads.filter((r) => r.kind === kind && r.floor).flatMap((r) => defined(r.floor)));
  assert.ok(near(lowest("primary"), 100 - DECK_THICKNESS_M - MIN_CLEARANCE_M.vehicles) && near(lowest("residential"), lowest("primary")));
});

test("ways of one user meeting away from the deck go down into the cut together", () => {
  const valley = (e: number) => 100 + 0.4 * Math.min(Math.abs(e), 10);
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const footways = [road("w2", [[-100, 0], [-10, 0]], { kind: "footway", width: 2.5 }), road("w3", [[10, 0], [100, 0]], { kind: "footway", width: 2.5 })];
  const primary = road("w4", [[0, -100], [0, 15], [0, 100]], { kind: "primary", width: 6 });
  const link = road("w5", [[0, 15], [-80, 15]], { kind: "primary_link", width: 6 });
  const roads = [bridge, ...footways, primary, link];
  const { conflicts } = solved(roads, [], valley);
  assert.deepEqual(conflicts, []);
  const floors = roads.filter((r) => r.kind === "primary" && r.floor).flatMap((r) => defined(r.floor));
  assert.ok(near(Math.min(...floors), 104 - DECK_THICKNESS_M - MIN_CLEARANCE_M.vehicles));
  assert.ok(roads.some((r) => r.kind === "primary_link" && r.floor));
});
