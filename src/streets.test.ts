import assert from "node:assert/strict";
import { test } from "node:test";
import { leaveOutOnDecks, openBarriers } from "./barriers.ts";
import type { Point } from "./geometry.ts";
import type { Barrier, MapFeatures, Road } from "./osm.ts";
import { placeStreetNodes } from "./streets.ts";

function road(osm: string, kind: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind, width: 8, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

function fence(osm: string, line: Point[]): Barrier {
  return { osm, kind: "fence", height: 1.2, line };
}

function features(roads: Road[], barriers: Barrier[] = []): MapFeatures {
  return { roads, rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers, playEquipment: [], bridgeDecks: [] };
}

test("a crossing and a traffic signal go on the street, not on the footway across it", () => {
  const map = features([road("w1", "footway", [[50, -20], [50, 20]], { width: 2 }), road("w2", "tertiary", [[100, 0], [0, 0]], { width: 7 })]);
  const { dropped } = placeStreetNodes(
    [
      { kind: "crossing", point: [50, 0], signals: true },
      { kind: "signal", point: [60, 0.4], direction: "forward" },
      // on the footway only
      { kind: "crossing", point: [50, 15] },
    ],
    map,
  );
  assert.equal(dropped, 1);
  assert.deepEqual(map.crossings.map((c) => [c.along, c.kind, c.width]), [[180, "tertiary", 7]]);
  assert.equal(map.crossings[0].signals, true);
  assert.deepEqual(map.signals.map((s) => [s.point, s.along, s.direction]), [[[60, 0.4], 180, "forward"]]);
});

test("a traffic signal on a one-way road is for its traffic only, unless tagged otherwise", () => {
  const map = features([
    road("w1", "unclassified", [[0, 0], [100, 0]], { oneway: 1 }),
    road("w2", "unclassified", [[0, 20], [100, 20]], { oneway: -1 }),
    road("w3", "unclassified", [[0, 40], [100, 40]]),
  ]);
  placeStreetNodes(
    [
      { kind: "signal", point: [50, 0] },
      { kind: "signal", point: [60, 0], direction: "backward" },
      { kind: "signal", point: [50, 20] },
      { kind: "signal", point: [50, 40] },
    ],
    map,
  );
  assert.deepEqual(map.signals.map((s) => s.direction), ["forward", "backward", "backward", undefined]);
});

test("a gate spans the way it is on, or lies in its fence, and a crossing on a bridge gets the deck's height", () => {
  const bridge = road("w3", "residential", [[0, 50], [100, 50]], { bridge: true, deck: [100, 110] });
  const map = features([road("w1", "service", [[0, 0], [0, 100]], { width: 4 }), bridge], [fence("w2", [[20, 0], [20, 40]])]);
  placeStreetNodes(
    [
      { kind: "gate", point: [0, 30] },
      { kind: "gate", point: [20, 10], width: 1, locked: true },
      { kind: "gate", point: [60, 60] },
      { kind: "crossing", point: [50, 50] },
    ],
    map,
  );
  assert.deepEqual(map.gates.map((g) => [g.point, g.across, g.width, g.locked]), [[[0, 30], 180, 4, undefined], [[20, 10], 90, 1, true]]);
  assert.equal(map.crossings[0].base, 105);
});

test("a gate where ways meet spans the narrowest of them", () => {
  const map = features([road("w1", "footway", [[0, 0], [10, 0]], { width: 2.5 }), road("w2", "steps", [[0, 0], [0, -6]], { width: 1.4 })], []);
  placeStreetNodes([{ kind: "gate", point: [0, 0] }], map);
  assert.deepEqual(map.gates.map((g) => [g.across, g.width]), [[0, 1.4]]);
});

test("fences open where ways cross them and at their gates, but not for bridges or tunnels", () => {
  const map = features(
    [
      road("w1", "footway", [[10, -5], [10, 5]], { width: 2 }),
      road("w2", "primary", [[30, -5], [30, 5]], { bridge: true }),
      road("w3", "primary", [[40, -5], [40, 5]], { tunnel: true }),
    ],
    [fence("w4", [[0, 0], [100, 0]])],
  );
  map.gates.push({ point: [70, 0.5], across: 0, width: 3 });
  assert.equal(openBarriers(map), 2);
  // the footway's 2 m and a 0.4 m margin, and the gate's 3 m
  assert.deepEqual(
    map.barriers.map((b) => b.line.map(([e]) => Math.round(e * 10) / 10)),
    [[0, 8.8], [11.2, 68.5], [71.5, 100]],
  );
  assert.ok(map.barriers.every((b) => b.osm === "w4"));
});

test("a gate opens a fence it spans along only, from post to post: not a wall it stands across from, nor a fence going on from its post", () => {
  // a wall along n = 0; a gate 0.9 m north of it spanning north from it, 1.4 m from post to post; a fence going on
  // north from its far post
  const map = features([], [fence("w1", [[0, 0], [20, 0]]), fence("w2", [[10, 1.6], [10, 2.4]])]);
  map.gates.push({ point: [10, 0.9], across: 90, width: 1.4 });
  assert.equal(openBarriers(map), 0);
  assert.deepEqual(
    map.barriers.map((b) => b.line),
    [
      [[0, 0], [20, 0]],
      [[10, 1.6], [10, 2.4]],
    ],
  );
});

test("a bridge's parapet stays whole over a path passing under the deck, opening at its gates alone", () => {
  const map = features([road("w1", "footway", [[10, -5], [10, 5]], { width: 2 })], [{ osm: "w2", kind: "wall", height: 1.1, parapet: true, line: [[0, 0], [100, 0]] }]);
  assert.equal(openBarriers(map), 0);
  assert.deepEqual(map.barriers.map((b) => b.line), [[[0, 0], [100, 0]]]);
  map.gates.push({ point: [70, 0.5], across: 0, width: 3 });
  assert.equal(openBarriers(map), 1);
  assert.equal(map.barriers.length, 2);
});

test("a wall opens at a tunnel's portal in it, as wide as the tunnel's room, not where a tunnel passes deep under it", () => {
  // a tunnel ending 1 m south of the wall (its portal), another passing under it, joined to a third tunnel
  const map = features(
    [
      road("w1", "footway", [[10, 1], [10, 30]], { width: 2.5, tunnel: true }),
      road("w2", "service", [[40, -30], [40, 30]], { width: 4, tunnel: true }),
      road("w3", "service", [[40, 30], [60, 30]], { width: 4, tunnel: true }),
    ],
    [{ osm: "w4", kind: "retaining_wall", height: 1, line: [[0, 0], [100, 0]] }],
  );
  assert.equal(openBarriers(map), 1);
  // the footway's 2.5 m, its room 1 m wider on both sides, and a 0.4 m margin: 10 -+ 2.45
  assert.deepEqual(
    map.barriers.map((b) => b.line.map(([e]) => Math.round(e * 10) / 10)),
    [[0, 7.6], [12.5, 100]],
  );
});

test("leaveOutOnDecks leaves out a barrier's stretch on a bridge's deck or a tunnel's lid, over the ground", () => {
  // a railing along a bridge 4 m over the ground between e = 20 and 40, and on along the ground beyond
  const bridge = road("w1", "primary", [[20, 0], [40, 0]], { bridge: true, deck: [104, 104] });
  const lidded = road("w2", "cycleway", [[60, -20], [60, 20]], { width: 2.5, tunnel: true, lid: [104, 104] });
  const railing = fence("w3", [[0, 4.5], [80, 4.5]]);
  const map: MapFeatures = { roads: [bridge, lidded], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [railing], playEquipment: [], bridgeDecks: [] };
  assert.equal(leaveOutOnDecks(map, () => 100), 2);
  // the deck reaches 4 m and its edge 0.5 m out, the lid 1.25 m and its edges 2 m: 1.5 m more on both, round its
  // ends too (sampled every meter)
  assert.deepEqual(
    map.barriers.map((b) => b.line.map(([e]) => Math.round(e))),
    [[0, 17], [44, 56], [65, 80]],
  );
});

test("leaveOutOnDecks keeps a railing's stretch on a deck as the look of the bridge's railing there", () => {
  const bridge = road("w1", "primary", [[20, 0], [40, 0]], { bridge: true, deck: [104, 104] });
  const railing: Barrier = { ...fence("w3", [[0, 4.5], [60, 4.5]]), material: "railing", madeOf: "cast_iron", design: "rosette" };
  const map: MapFeatures = { roads: [bridge], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [railing], playEquipment: [], bridgeDecks: [] };
  assert.equal(leaveOutOnDecks(map, () => 100), 1);
  assert.deepEqual(
    map.barriers.map((b) => [b.line.map(([e]) => Math.round(e)), b.onDeck, b.madeOf, b.design]),
    [
      [[0, 17], undefined, "cast_iron", "rosette"],
      [[44, 60], undefined, "cast_iron", "rosette"],
      [[17, 44], true, "cast_iron", "rosette"],
    ],
  );
});

test("a railing on a layer over the ground opens at its gates alone, not for the ways under it; another barrier does", () => {
  const railing = { ...fence("w2", [[0, 0], [100, 0]]), material: "railing", layer: 1 };
  const wall: Barrier = { osm: "w3", kind: "wall", height: 3, layer: 1, line: [[0, 2], [100, 2]] };
  const map = features([road("w1", "footway", [[10, -5], [10, 5]], { width: 2 })], [railing, wall]);
  assert.equal(openBarriers(map), 1);
  assert.deepEqual(map.barriers.map((b) => b.osm), ["w2", "w3", "w3"]);
});

test("leaveOutOnDecks takes a railing on a layer along a deck as on it, however little over the ground", () => {
  const bridge = road("w1", "primary", [[20, 0], [40, 0]], { bridge: true, deck: [100.5, 100.5] });
  const railing: Barrier = { ...fence("w2", [[20, 4.5], [40, 4.5]]), material: "railing", layer: 1 };
  const map: MapFeatures = { roads: [bridge], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [railing], playEquipment: [], bridgeDecks: [] };
  leaveOutOnDecks(map, () => 100);
  assert.ok(map.barriers.length > 0 && map.barriers.every((b) => b.onDeck));
});

test("leaveOutOnDecks takes a railing on a layer a little past a deck's edge as on it, and leaves it out off the decks", () => {
  // a bridge's deck reaching 4.5 m out of its line, and a railing on a layer far from it
  const bridge = road("w1", "motorway", [[20, 0], [60, 0]], { bridge: true, deck: [108, 108] });
  const railing = (osm: string, line: Point[]): Barrier => ({ ...fence(osm, line), material: "railing", layer: 1 });
  // 2 m past the deck's edge, more than other barriers reach
  const beside = railing("w2", [[20, 6.5], [60, 6.5]]);
  const farther = fence("w3", [[20, 6.5], [60, 6.5]]);
  const away = railing("w4", [[80, -20], [80, 20]]);
  const map = features([bridge], [beside, farther, away]);
  assert.equal(leaveOutOnDecks(map, () => 100), 2);
  assert.deepEqual(
    map.barriers.map((b) => [b.osm, b.onDeck]),
    [["w2", true], ["w3", undefined]],
  );
  assert.deepEqual(map.barriers[0].line, [[20, 6.5], [60, 6.5]]);
});

test("leaveOutOnDecks keeps a barrier passing under a bridge high over it", () => {
  // a bridge 8 m over the ground, a fence crossing under it and one along its side
  const bridge = road("w1", "primary", [[20, 0], [60, 0]], { width: 8, bridge: true, deck: [108, 108] });
  const under = fence("w2", [[40, -20], [40, 20]]);
  const along = fence("w3", [[20, 4.5], [60, 4.5]]);
  const map: MapFeatures = { roads: [bridge], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [under, along], playEquipment: [], bridgeDecks: [] };
  assert.equal(leaveOutOnDecks(map, () => 100), 1);
  assert.deepEqual(
    map.barriers.map((b) => b.osm),
    ["w2"],
  );
  assert.deepEqual(map.barriers[0].line, [[40, -20], [40, 20]]);
});

test("leaveOutOnDecks leaves out a barrier across a bridge's way where it lands, and keeps a retaining wall under it", () => {
  // a footbridge landing at e = 20, rising to 4 m over the ground at e = 40
  const bridge = road("w1", "footway", [[20, 0], [40, 0]], { width: 2.5, bridge: true, deck: [100.2, 104] });
  const railing = fence("w2", [[21, -10], [21, 10]]);
  const wall: Barrier = { osm: "w3", kind: "retaining_wall", height: 3, line: [[30, -10], [30, 10]] };
  // a parapet along its edge stands on the deck
  const parapet: Barrier = { osm: "w4", kind: "wall", height: 1.1, parapet: true, line: [[20, 1], [40, 1]] };
  const map: MapFeatures = { roads: [bridge], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [railing, wall, parapet], playEquipment: [], bridgeDecks: [] };
  assert.equal(leaveOutOnDecks(map, () => 100), 1);
  // the way's 1.25 m and its edge 0.5 m out (sampled every meter)
  assert.deepEqual(
    map.barriers.map((b) => [b.osm, b.line.map(([, n]) => n)]),
    [["w2", [-10, -1.5]], ["w2", [1.5, 10]], ["w3", [-10, 10]], ["w4", [1, 1]]],
  );
});
