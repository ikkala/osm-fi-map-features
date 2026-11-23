import assert from "node:assert/strict";
import { test } from "node:test";
import { bridgeSpans, deckAt } from "./bridges.ts";
import type { Point } from "./geometry.ts";
import { solveHeights } from "./heights.ts";
import type { Rail, Road } from "./osm.ts";
import { defined } from "./testing.ts";
import { DECK_THICKNESS_M, GRADE, MIN_CLEARANCE_M } from "./ways.ts";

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
  const slope = (e: number) => 100 + e / 10;
  const bridge = road("w1", [[0, 0], [40, 0]], { layer: 1, bridge: true });
  const roads = [road("w2", [[-40, 0], [0, 0]]), bridge, road("w3", [[40, 0], [80, 0]])];
  const { conflicts } = solved(roads, [], slope);
  const deck = defined(bridge.deck);
  assert.ok(near(deckAt(bridge.line, deck, [0, 0]), 100) && near(deckAt(bridge.line, deck, [20, 0]), 102) && near(deckAt(bridge.line, deck, [40, 0]), 104));
  assert.equal(roads.length, 3);
  assert.deepEqual(conflicts, []);
});

test("a wide road under a narrow footbridge too low over it keeps to the ground: the deck and its approaches rise", () => {
  // a 2.5 m footbridge 1 m over the ground, over a 12 m wide primary
  const bridge = road("w1", [[-10, 0], [10, 0]], { kind: "footway", width: 2.5, layer: 1, bridge: true });
  const west = road("w2", [[-100, 0], [-10, 0]], { kind: "footway", width: 2.5 });
  const east = road("w3", [[10, 0], [100, 0]], { kind: "footway", width: 2.5 });
  const primary = road("w4", [[0, -100], [0, 100]], { kind: "primary", width: 12 });
  const roads = [bridge, west, east, primary];
  const { raised, cut } = solved(roads, [], flat);
  assert.deepEqual([[...raised], [...cut]], [["w1"], []]);
  assert.ok(roads.every((r) => r.floor === undefined));
  // the room people's ways keep under a deck isn't the road's: the deck's underside a road's room over it
  const deck = defined(bridge.deck);
  assert.ok(deckAt(bridge.line, deck, [0, 0]) >= 100 + MIN_CLEARANCE_M.vehicles + DECK_THICKNESS_M - 0.02);
  // the approaches down at people's grade to the ground
  const ramps = roads.filter((r) => r.kind === "footway" && !r.bridge && r.deck);
  assert.equal(ramps.length, 2);
  for (const ramp of ramps) {
    const heights = defined(ramp.deck);
    const length = Math.hypot(ramp.line[0][0] - ramp.line[ramp.line.length - 1][0], ramp.line[0][1] - ramp.line[ramp.line.length - 1][1]);
    assert.ok(near(Math.abs(heights[0] - heights[heights.length - 1]) / length, GRADE.people, 0.005));
  }
});

test("a narrow path under a railway's bridge too low over it goes down into a cut, the railway staying as it is", () => {
  const railway: Rail = { osm: "w1", kind: "rail", layer: 1, bridge: true, tunnel: false, line: [[-15, 0], [15, 0]] };
  const rails: Rail[] = [railway, { osm: "w2", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[-300, 0], [-15, 0]] }, { osm: "w3", kind: "rail", layer: 0, bridge: false, tunnel: false, line: [[15, 0], [300, 0]] }];
  const path = road("w4", [[0, -60], [0, 60]], { kind: "footway", width: 2 });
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
  assert.ok(near(deckAt(bridge.line, defined(bridge.deck), [20, 0]), 104));
});

test("a railway under a deck gets its bed's ceiling there", () => {
  const bridge = road("w1", [[0, -10], [0, 10]], { layer: 1, bridge: true });
  const roads = [bridge, road("w2", [[0, -100], [0, -10]]), road("w3", [[0, 10], [0, 100]])];
  const tram: Rail = { osm: "w4", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[-50, 0], [50, 0]] };
  const rails = [tram];
  const { ceiling } = solved(roads, rails, flat);
  const top = deckAt(bridge.line, defined(bridge.deck), [0, 0]);
  const at = ceiling([0, 0], 0);
  assert.ok(at !== undefined && near(at, top - DECK_THICKNESS_M - MIN_CLEARANCE_M.trams));
  assert.equal(ceiling([40, 0], 0), undefined);
});

test("where the constraints conflict the softest gives way, and the conflict is told with its place", () => {
  // steps hold the deck 2 m over a road tagged with 4.5 m of room: the road cannot keep to the ground
  const bridge = road("w1", [[-20, 0], [0, 0], [20, 0]], { layer: 1, bridge: true });
  const steps = road("w5", [[0, 0], [0, 10]], { kind: "steps", width: 2, stepCount: 12, incline: "down", layer: 1 });
  const tagged = road("w4", [[5, -60], [5, 60]], { kind: "service", width: 4, clearance: 4.5 });
  const roads = [road("w2", [[-60, 0], [-20, 0]]), bridge, road("w3", [[20, 0], [60, 0]]), steps, tagged];
  const { conflicts, cut } = solved(roads, [], flat);
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].what, /w4 under w1/);
  assert.ok(near(conflicts[0].at[0], 5) && near(conflicts[0].at[1], 0));
  assert.deepEqual([...cut], ["w1"]);
});
