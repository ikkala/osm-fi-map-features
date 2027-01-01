import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import { fillLitWays } from "./litLamps.ts";
import type { BridgeOutline, Rail, Road, StreetLamp } from "./osm.ts";
import { firstOf, pairsOf } from "./sequences.ts";
import { without } from "./testing.ts";
import { ROOM_SIDE_M, widthOf } from "./ways.ts";

function road(kind: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind, width: 8, layer: 0, bridge: false, tunnel: false, line, lit: true, ...extra };
}

test("a lit street gets lamps beside it where OSM maps none near, every so often, on its right going along it", () => {
  const lamps: StreetLamp[] = [];
  const added = fillLitWays(lamps, [road("residential", [[0, 0], [300, 0]])]);
  assert.ok(added >= 8 && added <= 11, `${added} lamps along 300 m`);
  assert.ok(lamps.every((l) => l.implied && l.heightEstimated && Math.abs(l.point[1] + 4.5) < 1e-6), "beside its right edge");
  const xs = lamps.map((l) => l.point[0]).sort((a, b) => a - b);
  assert.ok(pairsOf(xs).every(([x, next]) => next - x > 20), `apart: ${xs}`);
});

test("where OSM maps lamps along it, a lit way gets none more there; an unlit way, a tunnel and steps get none", () => {
  const mapped: StreetLamp[] = [0, 25, 50, 75, 100].map((x) => ({ point: [x, 5], height: 8 }));
  const lamps = [...mapped];
  const added = fillLitWays(lamps, [
    road("residential", [[0, 0], [100, 0]]),
    without(road("residential", [[0, 200], [300, 200]]), "lit"),
    road("residential", [[0, 400], [300, 400]], { tunnel: true }),
    road("steps", [[0, 600], [300, 600]]),
  ]);
  assert.equal(added, 0);
  assert.equal(lamps.length, mapped.length);
  const halfMapped = [...mapped];
  assert.ok(fillLitWays(halfMapped, [road("footway", [[0, 0], [200, 0]], { width: 2 })]) >= 3);
  assert.ok(halfMapped.slice(mapped.length).every((l) => l.point[0] > 110 && Math.abs(l.point[1] + 1.5) < 1e-6), "past the mapped ones, beside the path's edge");
});

test("no lamp is put on another way or a rail's track beside the lit one, on the ground or on a bridge they share", () => {
  const lamps: StreetLamp[] = [];
  const path = road("footway", [[0, 0], [300, 0]], { width: 2 });
  const street = without(road("residential", [[0, -6], [300, -6]], { osm: "w2" }), "lit");
  const tram: Rail = { osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[0, 100 - 5.5], [300, 100 - 5.5]] };
  const lit = road("residential", [[0, 100], [300, 100]], { osm: "w4" });
  assert.equal(fillLitWays(lamps, [path, street, lit], [tram]), 0);
  assert.ok(fillLitWays([], [lit]) > 0, "without the track, the lit street gets its lamps");
  const bridged = { ...lit, bridge: true, layer: 1 };
  assert.equal(fillLitWays([], [bridged], [{ ...tram, bridge: true, layer: 1 }]), 0);
  assert.ok(fillLitWays([], [bridged], [tram]) > 0);
});

test("a lit way under a railway's or a tramway's bridge gets no pole in the tracks' room, nor under a road's deck", () => {
  const room = (rail: Rail) => widthOf(rail) / 2 + ROOM_SIDE_M;
  const across = (osm: string, kind: string, x: number): Rail => ({ osm, kind, layer: 1, bridge: true, tunnel: false, line: [[x, -50], [x, 50]] });
  const street = road("residential", [[0, 0], [300, 0]]);
  const rails = [across("w5", "rail", 75), across("w6", "tram", 165), across("w7", "light_rail", 255)];
  const free = fillLitWays([], [street]);
  const lamps: StreetLamp[] = [];
  assert.equal(fillLitWays(lamps, [street], rails), free - rails.length);
  for (const rail of rails) {
    const [x] = firstOf(rail.line);
    assert.ok(lamps.every((l) => Math.abs(l.point[0] - x) >= room(rail)), `clear of ${rail.kind}: ${lamps.map((l) => l.point[0])}`);
  }
  const path = road("cycleway", [[0, 200], [300, 200]], { osm: "w8", width: 2.5 });
  const along: Rail = { osm: "w9", kind: "light_rail", layer: 1, bridge: true, tunnel: false, line: [[0, 200 - 1.75], [300, 200 - 1.75]] };
  assert.equal(fillLitWays([], [path], [along]), 0);
  const deck = without(road("primary", [[105, 150], [105, 250]], { osm: "w10", bridge: true, layer: 1 }), "lit");
  const underDeck: StreetLamp[] = [];
  assert.equal(fillLitWays(underDeck, [path, deck]), fillLitWays([], [path]) - 1);
  assert.ok(underDeck.every((l) => Math.abs(l.point[0] - 105) >= deck.width / 2 + ROOM_SIDE_M));
});

test("a lit way by the water gets its lamps on its other side, none between two waters, and at its edge over the water", () => {
  const shore = (minY: number, maxY: number) => ({ outer: [[-10, minY], [310, minY], [310, maxY], [-10, maxY]] as Point[], holes: [] });
  const path = road("footway", [[0, 0], [300, 0]], { width: 2 });
  const free = fillLitWays([], [path]);
  const right = shore(-40, -1.2);
  const lamps: StreetLamp[] = [];
  assert.equal(fillLitWays(lamps, [path], [], [right]), free);
  assert.ok(lamps.every((l) => Math.abs(l.point[1] - 1.5) < 1e-6), "on its left, on land");
  assert.equal(fillLitWays([], [path], [], [right, shore(1.2, 40)]), 0);
  const overWater: StreetLamp[] = [];
  assert.equal(fillLitWays(overWater, [path], [], [shore(-40, 40)]), free);
  assert.ok(overWater.every((l) => Math.abs(l.point[1] + 1.5) < 1e-6), "on its right as elsewhere");
});

test("a lit way on a wider bridge outline gets its lamps at the deck's edge, on the deck, not beside itself in its middle", () => {
  const outline = (south: number): BridgeOutline => ({ osm: "w2", polygon: { outer: [[-5, south], [305, south], [305, 4], [-5, 4]], holes: [] } });
  const path = road("cycleway", [[0, 0], [300, 0]], { width: 2.5, bridge: true, layer: 1, deck: [10, 13] });
  const lamps: StreetLamp[] = [];
  const count = fillLitWays(lamps, [path], [], [], [outline(-4)]);
  assert.equal(count, fillLitWays([], [path]));
  for (const lamp of lamps) {
    assert.ok(lamp.point[1] > -4 && lamp.point[1] < -3.5, `at the edge: ${lamp.point}`);
    assert.ok(Math.abs((lamp.base ?? 0) - (10 + lamp.point[0] / 100)) < 1e-6, "at the deck's height there");
  }
  // over water past the deck's end on land, too
  const byWater: StreetLamp[] = [];
  fillLitWays(byWater, [path], [], [{ outer: [[20, -40], [310, -40], [310, 40], [20, 40]], holes: [] }, { outer: [[-10, -40], [20, -40], [20, -3], [-10, -3]], holes: [] }], [outline(-4)]);
  assert.deepEqual(byWater, lamps);
  // beside the way: a deck hardly wider than it, one whose edge is far from it, and a way under the bridge
  for (const [way, over] of [[path, outline(-1.5)], [path, outline(-20)], [{ ...without(path, "deck"), bridge: false, layer: 0 }, outline(-4)]] as const) {
    const beside: StreetLamp[] = [];
    fillLitWays(beside, [way], [], [], [over]);
    assert.ok(beside.length > 0 && beside.every((l) => Math.abs(l.point[1] + 1.75) < 1e-6));
  }
});

test("no lamp is put on the track of a railway tunnel built at the ground", () => {
  const street = road("residential", [[0, 0], [300, 0]]);
  const track: Rail = { osm: "w2", kind: "rail", layer: 0, bridge: false, tunnel: true, line: [[0, -5.5], [300, -5.5]] };
  assert.ok(fillLitWays([], [street], [track]) > 0);
  assert.equal(fillLitWays([], [street], [{ ...track, atGrade: true }]), 0);
});
