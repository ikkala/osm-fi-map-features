import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { BridgeDeck, BridgeOutline, Rail, Road } from "./osm.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { defined } from "./testing.ts";
import { leastDecks, lowerUnderBridges, tramBedCeiling } from "./underbridges.ts";
import { DECK_EDGE_M, DECK_THICKNESS_M, FIXED_COVER_CLEARANCE_M, GRADE, RAIL_WIDTH_M } from "./ways.ts";

function road(osm: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

const bridge = () => road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [100, 100] });

test("a way under a bridge too low over it goes down into a cut under it, the deck staying straight", () => {
  const deck = bridge();
  const path = road("w2", [[0, -60], [0, 60]], { kind: "footway", width: 2.5 });
  const ways = [deck, path];
  assert.equal(lowerUnderBridges(ways, [deck], [], () => 98), 1);
  assert.deepEqual(deck.deck, [100, 100]);
  const cut = ways.find((w) => w.osm === "w2" && w.floor);
  assert.ok(cut?.floor);
  const bottom = 100 - DECK_THICKNESS_M - FIXED_COVER_CLEARANCE_M.people;
  assert.ok(Math.abs(Math.min(...cut.floor) - bottom) < 1e-9);
  assert.equal(cut.room, FIXED_COVER_CLEARANCE_M.people);
  assert.ok(Math.abs(firstOf(cut.floor) - 98) < 0.05 && Math.abs(lastOf(cut.floor) - 98) < 0.05);
  const n = cut.line.map(([, y]) => y);
  const [halfBottomM, rampM] = [5, (98 - bottom) / GRADE.people];
  assert.ok(Math.min(...n) < -halfBottomM - rampM + 2 && Math.max(...n) > halfBottomM + rampM - 2);
  assert.equal(ways.filter((w) => w.osm === "w2").length, 3);
});

test("a cut's ramps ease out of its bottom, with only the points its floor's shape needs: it bends no more than 0.16 m from the line 10 m either side", () => {
  for (const [kind, width] of [["footway", 2.5], ["primary", 6]] as const) {
    const deck = bridge();
    const way = road("w2", [[0, -100], [0, 100]], { kind, width });
    const ways = [deck, way];
    lowerUnderBridges(ways, [deck], [], () => 98.5);
    const cut = ways.find((w) => w.osm === "w2" && w.floor);
    assert.ok(cut?.floor);
    assert.ok(cut.line.length <= 16, `${kind}: ${cut.line.length} points`);
    const floor = cut.floor;
    const points = cut.line.map(([, y], i) => ({ y, h: itemAt(floor, i) }));
    const at = (y: number) => {
      const [a, b] = defined(pairsOf(points).find(([from, to]) => from.y <= y && to.y >= y));
      return a.h + ((b.h - a.h) * (y - a.y)) / (b.y - a.y || 1);
    };
    for (let y = firstOf(points).y + 10; y <= lastOf(points).y - 10; y += 0.5) {
      assert.ok(Math.abs(at(y) - (at(y - 10) + at(y + 10)) / 2) <= 0.16 + 1e-6, `${kind} at ${y}`);
    }
  }
});

test("a cut whose eased ramps would reach a junction has its ramps rise at once at the grade instead", () => {
  const deck = bridge();
  // ramps at the grade end 21 m past the bottom, eased ones 34 m
  const path = road("w2", [[0, -60], [0, 32], [0, 60]], { kind: "footway", width: 2.5 });
  const street = road("w3", [[-30, 32], [0, 32], [30, 32]]);
  const ways = [deck, path, street];
  assert.equal(lowerUnderBridges(ways, [deck], [], () => 98), 1);
  const cut = ways.find((w) => w.osm === "w2" && w.floor);
  assert.ok(cut?.floor);
  assert.ok(Math.abs(Math.min(...cut.floor) - 96.3) < 1e-9);
  assert.ok(Math.max(...cut.line.map(([, n]) => n)) < 32);
  assert.equal(street.floor, undefined);
});

test("under an outline the deck is the one built there: lower than its bridge way's, or none where it is left open", () => {
  const outline: BridgeOutline = { osm: "w9", polygon: { outer: [[-10, -20], [10, -20], [10, 20], [-10, 20]], holes: [] } };
  const builtNorthOnly: BridgeDeck = { osm: "w9", vertices: [[-10, 10], [10, 10], [10, 20], [-10, 20]], triangles: [0, 1, 2, 0, 2, 3], heights: [99.5, 99.5, 99.5, 99.5] };
  const path = () => road("w2", [[-60, 15], [60, 15]], { kind: "footway", width: 2.5 });
  const high = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [102, 102] });
  assert.equal(lowerUnderBridges([high, path()], [high], [outline], () => 98), 0);
  const cut = [high, path()];
  assert.equal(lowerUnderBridges(cut, [high], [outline], () => 98, undefined, undefined, [builtNorthOnly]), 1);
  const floor = cut.find((w) => w.osm === "w2" && w.floor)?.floor;
  assert.ok(floor && Math.abs(Math.min(...floor) - (99.5 - 1 - 2.7)) < 1e-9);
  const low = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [100, 100] });
  const south = () => road("w3", [[-60, -15], [60, -15]], { kind: "footway", width: 2.5 });
  assert.equal(lowerUnderBridges([low, south()], [low], [outline], () => 98), 1);
  assert.equal(lowerUnderBridges([low, south()], [low], [outline], () => 98, undefined, undefined, [builtNorthOnly]), 0);
});

test("a way whose room would need a cut deeper than 3 m goes down 3 m even where that leaves it less than a bus's; one ending under the bridge is left as it is", () => {
  const deck = bridge();
  const deep = road("w2", [[0, -60], [0, 60]], { kind: "primary" });
  const ending = road("w3", [[10, -60], [10, 1]], { kind: "footway", width: 2.5 });
  const ways = [deck, deep, ending];
  const neededDepth = 99 - (100 - DECK_THICKNESS_M - FIXED_COVER_CLEARANCE_M.vehicles);
  assert.ok(neededDepth > 3);
  assert.equal(lowerUnderBridges(ways, [deck], [], () => 99), 1);
  const cut = ways.find((w) => w.osm === "w2" && w.floor);
  assert.ok(cut?.floor && cut.room !== undefined);
  assert.ok(Math.abs(Math.min(...cut.floor) - 96) < 1e-9);
  assert.ok(Math.abs(cut.room - 3) < 1e-9);
  assert.equal(ending.floor, undefined);
});

test("a way whose room would need a cut deeper than 3 m goes down 3 m where that leaves it the least room of its kind", () => {
  const deck = bridge();
  const road2 = road("w2", [[0, -80], [0, 80]], { kind: "primary" });
  const ways = [deck, road2];
  const underside = 100 - DECK_THICKNESS_M;
  assert.equal(lowerUnderBridges(ways, [deck], [], () => underside - 0.5), 1);
  const cut = ways.find((w) => w.osm === "w2" && w.floor);
  assert.ok(cut?.floor);
  assert.ok(Math.abs(Math.min(...cut.floor) - 95.5) < 1e-9);
  assert.ok(cut.room !== undefined && Math.abs(cut.room - 3.5) < 1e-9);
});

test("ways joined end to end under a bridge go down as one, across where they meet", () => {
  const deck = bridge();
  const a: Rail = { osm: "w2", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[0, -120], [0, 1]] };
  const b: Rail = { osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[0, 1], [0, 120]] };
  const rails = [a, b];
  assert.equal(lowerUnderBridges(rails, [deck], [], () => 97), 1);
  const floors = rails.filter((r) => r.floor);
  assert.equal(floors.length, 2);
  const ofA = floors.find((r) => r.osm === "w2");
  const ofB = floors.find((r) => r.osm === "w3");
  assert.ok(ofA?.floor && ofB?.floor);
  assert.ok(Math.abs(lastOf(ofA.floor) - firstOf(ofB.floor)) < 1e-9);
});

test("a way meeting a road or a way of another layer in the cut it would need is left as it is", () => {
  const deck = bridge();
  const path = road("w2", [[0, -60], [0, -10], [0, 60]], { kind: "footway", width: 2.5 });
  const across = road("w3", [[-20, -10], [0, -10], [20, -10]]);
  assert.equal(lowerUnderBridges([deck, path, across], [deck], [], () => 98), 0);
  assert.equal(path.floor, undefined);
  const other = road("w4", [[0, -60], [0, 10], [0, 60]], { kind: "footway", width: 2.5 });
  const above = road("w5", [[-20, 10], [0, 10], [20, 10]], { kind: "footway", width: 2.5, layer: 1 });
  assert.equal(lowerUnderBridges([deck, other, above], [deck], [], () => 98), 0);
});

test("paths meeting under a bridge go down together, at one height where they meet", () => {
  const deck = bridge();
  const path = road("w2", [[0, -60], [0, 2], [0, 12], [0, 60]], { kind: "footway", width: 2.5 });
  const joining = road("w3", [[0, 2], [80, 2]], { kind: "cycleway", width: 3 });
  const across = road("w4", [[-40, 12], [0, 12], [40, 12]], { kind: "footway", width: 2.5 });
  const ways = [deck, path, joining, across];
  assert.equal(lowerUnderBridges(ways, [deck], [], () => 98), 1);
  const floorAt = (osm: string, p: Point) => {
    for (const way of ways.filter((w) => w.osm === osm && w.floor)) {
      const i = way.line.findIndex(([e, n]) => e === p[0] && n === p[1]);
      if (i >= 0 && way.floor) {
        return way.floor[i];
      }
    }
    return undefined;
  };
  // the bottom ends 4 m from the deck's middle; 8 m on the ramp still eases into its grade
  assert.ok(Math.abs((floorAt("w2", [0, 2]) ?? 0) - 96.3) < 1e-9);
  assert.equal(floorAt("w3", [0, 2]), floorAt("w2", [0, 2]));
  const crossing = floorAt("w4", [0, 12]);
  assert.ok(crossing !== undefined && Math.abs(crossing - (96.3 + 0.0012 * (12 - 4) ** 2)) < 1e-9);
  assert.equal(floorAt("w2", [0, 12]), crossing);
  for (const way of ways.filter((w) => w.floor)) {
    assert.ok(way.floor && Math.max(...way.floor) <= 98 && Math.min(...way.floor) >= 96.3 - 1e-9);
  }
  assert.ok(ways.filter((w) => w.osm === "w4" && w.floor).length === 1);
  const lone = bridge();
  const main = road("w6", [[0, -60], [0, 2], [0, 60]], { kind: "footway", width: 2.5 });
  const endingInCut = road("w7", [[0, 2], [15, 2]], { kind: "footway", width: 2.5 });
  assert.equal(lowerUnderBridges([lone, main, endingInCut], [lone], [], () => 98), 0);
  assert.equal(main.floor, undefined);
});

test("a way under a bridge with room enough stays on its ground", () => {
  const deck = bridge();
  const path = road("w2", [[0, -60], [0, 60]], { kind: "footway", width: 2.5 });
  assert.equal(lowerUnderBridges([deck, path], [deck], [], () => 95), 0);
  assert.equal(path.floor, undefined);
});


test("a way under a deck leaving the room OSM tells (its maxheight, the bridge's min_height) stays on the ground, with no cut", () => {
  // the deck's underside is 4 m over the ground, less than a road's 4.2 m
  const deck = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [103, 103] });
  const tagged = road("w2", [[0, -60], [0, 60]], { kind: "primary", clearance: 4 });
  assert.equal(lowerUnderBridges([deck, tagged], [deck], [], () => 98), 0);
  assert.equal(tagged.floor, undefined);
  const told = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [103, 103], roomUnder: 4 });
  const under = road("w3", [[0, -60], [0, 60]], { kind: "primary" });
  assert.equal(lowerUnderBridges([told, under], [told], [], () => 98), 0);
  assert.equal(under.floor, undefined);
  const low = bridge();
  const short = road("w4", [[0, -60], [0, 60]], { kind: "primary", clearance: 4 });
  assert.equal(lowerUnderBridges([low, short], [low], [], () => 98), 1);
});

test("leastDecks: the deck's least top over a way under it, its room over the way's ground and its thickness, as wide as both reach", () => {
  const deck = bridge();
  const tagged = road("w2", [[0, -60], [0, 60]], { kind: "primary", width: 9, clearance: 5 });
  const untagged = road("w3", [[20, -60], [20, 60]], { kind: "primary", width: 9 });
  const least = leastDecks([deck, tagged, untagged], () => 98).get(deck) ?? [];
  const es = least.map(({ p }) => p[0]);
  const reach = tagged.width / 2 + deck.width / 2 + DECK_EDGE_M;
  assert.ok(Math.min(...es) >= -reach - 1e-9 && Math.min(...es) < -reach + 1 && Math.max(...es) <= reach + 1e-9 && Math.max(...es) > reach - 1);
  assert.ok(least.every(({ h }) => Math.abs(h - (98 + 5 + DECK_THICKNESS_M)) < 1e-9));
  const leading = road("w4", [[30, 0], [90, 0]], { kind: "primary", clearance: 4 });
  const ending = road("w5", [[40, -1], [31, 0]], { kind: "primary", clearance: 4 });
  const beside = road("w6", [[-20, 5], [20, 5]], { kind: "primary", clearance: 4 });
  assert.equal(leastDecks([deck, leading, ending, beside], () => 98).get(deck), undefined);
  const railway: Rail = { osm: "w7", kind: "rail", layer: 1, bridge: true, tunnel: false, line: [[-30, 0], [30, 0]], deck: [100, 100] };
  const rail = leastDecks([railway, tagged], () => 98).get(railway) ?? [];
  const railReach = tagged.width / 2 + RAIL_WIDTH_M / 2 + DECK_EDGE_M;
  assert.ok(rail.length > 0 && rail.every(({ p, h }) => Math.abs(p[0]) <= railReach + 1e-9 && Math.abs(h - (98 + 5 + DECK_THICKNESS_M)) < 1e-9));
  assert.equal(leastDecks([railway, untagged], () => 98).get(railway), undefined);
  const high = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, roomUnder: 4.5 });
  const room = leastDecks([high, untagged], () => 98).get(high) ?? [];
  assert.ok(room.length > 0 && room.every(({ p, h }) => Math.abs(p[0] - 20) <= reach + 1e-9 && Math.abs(h - (98 + 4.5 + DECK_THICKNESS_M)) < 1e-9));
});

test("a way of a group whose cut is left out does not cost another way of the group, under another bridge, its cut", () => {
  // the ending road's cut under the other bridge would reach back into the through road's
  const deck = bridge();
  const other = road("w4", [[50, 20], [50, 120]], { layer: 1, bridge: true, deck: [100, 100] });
  const through = road("w2", [[0, -150], [0, 55], [0, 200]], { kind: "primary" });
  const ending = road("w3", [[0, 55], [50, 55]], { kind: "primary" });
  const ways = [deck, other, through, ending];
  assert.equal(lowerUnderBridges(ways, [deck, other], [], () => 98), 1);
  assert.ok(ways.some((w) => w.osm === "w2" && w.floor));
  assert.ok(ways.filter((w) => w.osm === "w3" && w.floor).every((w) => w.line.every(([e]) => e < 40)));
});

test("leastDecks: nothing under a boardwalk, of a tunnel or of the bridge's own layer raises a deck, and of two ways the higher one's need counts", () => {
  const way = road("w2", [[0, -60], [0, 60]], { clearance: 5 });
  const needs = (deck: Road, under: Road, heightAt = () => 98 as number | undefined) => leastDecks([deck, under], heightAt).get(deck);
  assert.ok(needs(bridge(), way));
  assert.equal(needs({ ...bridge(), boardwalk: true }, way), undefined);
  assert.equal(needs(bridge(), { ...way, tunnel: true }), undefined);
  assert.equal(needs(bridge(), { ...way, layer: 1 }), undefined);
  assert.ok(needs({ ...bridge(), layer: 2 }, { ...way, layer: 1 }));
  assert.equal(needs(bridge(), way, () => undefined), undefined);
  const lower = road("w3", [[2, -60], [2, 60]], { clearance: 3 });
  const both = leastDecks([bridge(), way, lower], () => 98).values().next().value ?? [];
  assert.equal(Math.max(...both.map(({ h }) => h)), 98 + 5 + DECK_THICKNESS_M);
  const long = leastDecks([road("w1", [[-30, 40], [0, 40], [30, 40]], { layer: 1, bridge: true }), way], () => 98).values().next().value ?? [];
  assert.ok(long.length > 5 && long.every(({ p }) => p[1] === 40));
});

test("a tramway's bed is held under a deck over it, but not by a tramway's own bridge, nor dug absurdly deep for one", () => {
  const at = (deck: number, kind: string, p: Point = [0, 0], layer = 0, ground: number | null = 100) =>
    tramBedCeiling([{ osm: "w1", kind, layer: 1, bridge: true, tunnel: false, line: [[-30, 0], [30, 0]], width: 6, deck: [deck, deck] } as Road], [], () => ground ?? undefined)(p, layer);
  const under = DECK_THICKNESS_M + FIXED_COVER_CLEARANCE_M.trams;
  assert.equal(at(104, "primary"), 104 - under);
  assert.equal(at(104, "tram"), undefined);
  assert.equal(at(104, "primary", [0, 40]), undefined);
  assert.equal(at(104, "primary", [0, 0], 1), undefined);
  assert.equal(at(104, "primary", [0, 0], 0, null), undefined);
  assert.equal(at(97 + under, "primary"), 97);
  assert.equal(at(96.9 + under, "primary"), undefined);
});
