import assert from "node:assert/strict";
import { test } from "node:test";
import { coverCutTunnels, cutLid, fitLidsToDecks } from "./cuts.ts";
import { LID_EDGE_M, LID_THICKNESS_M, FITTED_LID_CLEARANCE_M, FIXED_COVER_CLEARANCE_M, RAIL_WIDTH_M } from "./ways.ts";
import type { Point } from "./geometry.ts";
import type { Building, MapFeatures, Rail, Road } from "./osm.ts";
import { isBridge } from "./profile.ts";
import { firstOf, lastOf } from "./sequences.ts";
import { byNorthing } from "./testing.ts";

const cut = (e: number, n: number) => (e >= 0 && Math.abs(n) <= 4 ? 95 : 102);
const hill = () => 110;

function rail(osm: string, line: Point[], extra: Partial<Rail> = {}): Rail {
  return { osm, kind: "rail", layer: 0, bridge: false, tunnel: false, line, ...extra };
}

function road(osm: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

test("cutLid covers a tunnel in a cut at the ground beside it, and not one under a hill", () => {
  assert.deepEqual(cutLid([[10, 0], [50, 0]], cut, FIXED_COVER_CLEARANCE_M.vehicles), [102, 102]);
  assert.equal(cutLid([[10, 0], [50, 0]], hill, FIXED_COVER_CLEARANCE_M.vehicles), undefined);
});

test("cutLid leaves room for vehicles under a lid over a shallow cut", () => {
  const shallow = byNorthing((n) => (Math.abs(n) <= 4 ? 95 : 99));
  assert.deepEqual(cutLid([[10, 0], [50, 0]], shallow, FIXED_COVER_CLEARANCE_M.vehicles), [95 + FIXED_COVER_CLEARANCE_M.vehicles + LID_THICKNESS_M, 95 + FIXED_COVER_CLEARANCE_M.vehicles + LID_THICKNESS_M]);
});

test("coverCutTunnels leaves each tunnel in a shallow cut its users' least room under the lid", () => {
  const shallow = byNorthing((n) => (Math.abs(n) <= 4 ? 95 : 99));
  const path = road("w1", [[10, 0], [50, 0]], { kind: "footway", width: 2, layer: -1, tunnel: true });
  const tram = rail("w2", [[10, 1], [50, 1]], { kind: "tram", layer: -1, tunnel: true });
  const features: MapFeatures = { roads: [path], rails: [tram], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  coverCutTunnels(features, shallow);
  assert.deepEqual(path.lid, [99, 99]);
  assert.deepEqual(tram.lid, [95 + FIXED_COVER_CLEARANCE_M.trams + LID_THICKNESS_M, 95 + FIXED_COVER_CLEARANCE_M.trams + LID_THICKNESS_M]);
});

test("coverCutTunnels gives the tunnel a lid, builds the ways over it as bridges and opens walls over it", () => {
  const tram = rail("w1", [[10, 0], [60, 0]], { kind: "light_rail", layer: -1, tunnel: true });
  const railway = rail("w2", [[30, -40], [30, 40]]);
  const streetFromPortal = road("w3", [[60, 0], [80, 10]]);
  const deep = rail("w4", [[10, 2], [60, 2]], { layer: -2, tunnel: true });
  const outer: Point[] = [[40, -10], [50, -10], [50, 10], [40, 10]];
  const station: Building = { osm: "w5", kind: "train_station", part: false, hasParts: false, height: 10, minHeight: 0, polygon: { outer, holes: [] } };
  const features: MapFeatures = { roads: [streetFromPortal], rails: [tram, railway, deep], buildings: [station], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  assert.deepEqual(coverCutTunnels(features, cut), { tunnels: 1, crossings: 1 });
  assert.deepEqual(tram.lid, [102, 102]);
  assert.equal(deep.lid, undefined);
  const halfLidM = RAIL_WIDTH_M / 2 + LID_EDGE_M;
  const pieces = features.rails.filter((r) => r.osm === "w2");
  assert.deepEqual(
    pieces.map((r) => [firstOf(r.line)[1], lastOf(r.line)[1], r.bridge, isBridge(r)]),
    [[-40, -halfLidM, false, false], [-halfLidM, halfLidM, false, true], [halfLidM, 40, false, false]],
  );
  assert.deepEqual(pieces.map((r) => r.onLid), [undefined, true, undefined]);
  assert.deepEqual([streetFromPortal.bridge, streetFromPortal.line.length], [false, 2]);
  assert.deepEqual(station.passages?.map((o) => o.height), [0, 0]);
});

test("a tunnel beside one in a cut is in the same cut, under the same lid", () => {
  // the elevation model has the platform, 101, over the pavement
  const tram = rail("w1", [[10, 0], [60, 0]], { kind: "light_rail", layer: -1, tunnel: true });
  const pavement = road("w2", [[10, -5], [60, -5]], { kind: "footway", width: 2.5, layer: -1, tunnel: true });
  const apart = road("w3", [[10, -40], [60, -40]], { kind: "footway", width: 2.5, layer: -1, tunnel: true });
  const features: MapFeatures = { roads: [pavement, apart], rails: [tram], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  const wide = (e: number, n: number) => (e >= 0 && Math.abs(n) <= 4 ? 95 : e >= 0 && n < -4 && n > -7 ? 101 : 102);
  assert.equal(cutLid(pavement.line, wide, FIXED_COVER_CLEARANCE_M.people), undefined);
  assert.equal(coverCutTunnels(features, wide).tunnels, 2);
  assert.deepEqual(pavement.lid, tram.lid);
  assert.deepEqual(pavement.floor, [95, 95]);
  assert.equal(apart.lid, undefined);
});

test("a tunnel in a cut has a floor at the cut's bottom, not on the cut's side the elevation model has under it", () => {
  const sloped = (e: number, n: number) => (e < 0 ? 102 : Math.min(102, 95 + Math.max(0, Math.abs(n) - 2) * 1.75));
  // mapped 3.5 m off the cut's middle; at its ends, where it leads on, it is on the ground
  const tram = rail("w1", [[10, 3.5], [30, 3.5], [45, 3.5], [60, 3.5]], { kind: "light_rail", layer: -1, tunnel: true });
  const features: MapFeatures = { roads: [], rails: [tram], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  coverCutTunnels(features, sloped);
  assert.deepEqual(tram.floor, [sloped(10, 3.5), 95, 95, sloped(60, 3.5)]);
});

test("fitLidsToDecks lowers a lid to the decks of the bridges over it, leaving room under it", () => {
  const underpass = road("w1", [[0, 0], [20, 0]], { kind: "cycleway", width: 2.5, layer: -1, tunnel: true, lid: [105.3, 105.3], floor: [100.8, 100.8] });
  const street = road("w2", [[10, -5], [10, 5]], { bridge: true, deck: [104.5, 104.5] });
  const low = road("w3", [[0, 10], [20, 10]], { kind: "footway", width: 2.5, layer: -1, tunnel: true, lid: [105.3, 105.3], floor: [100.8, 100.8] });
  const lowStreet = road("w4", [[10, 5], [10, 15]], { bridge: true, deck: [102, 102] });
  assert.equal(fitLidsToDecks([underpass, street, low, lowStreet], () => 105.3), 2);
  assert.deepEqual(underpass.lid, [104.5, 104.5]);
  assert.deepEqual(low.lid, [100.8 + FITTED_LID_CLEARANCE_M.people + LID_THICKNESS_M, 100.8 + FITTED_LID_CLEARANCE_M.people + LID_THICKNESS_M]);
});

test("fitLidsToDecks lowers a road's lid to a street over it where a car still fits under, and not to one too low for that", () => {
  const underpass = (osm: string, n: number) => road(osm, [[0, n], [20, n]], { layer: -1, tunnel: true, lid: [105.3, 105.3], floor: [100.8, 100.8] });
  const [tight, tooLow] = [underpass("w1", 0), underpass("w2", 20)];
  const street = road("w3", [[10, -5], [10, 5]], { bridge: true, deck: [104.5, 104.5] });
  const lowPath = road("w4", [[10, 15], [10, 25]], { kind: "path", width: 1.5, bridge: true, deck: [101, 101] });
  fitLidsToDecks([tight, tooLow, street, lowPath], () => 105.3);
  assert.deepEqual(tight.lid, [104.5, 104.5]);
  const kept = 100.8 + FITTED_LID_CLEARANCE_M.vehicles + LID_THICKNESS_M;
  assert.deepEqual(tooLow.lid, [kept, kept]);
});

test("fitLidsToDecks leaves the room over a boardwalk's deck in the cut, not over the floor under it", () => {
  const boardwalk = road("w1", [[0, 0], [20, 0]], { kind: "path", width: 1.5, layer: -1, bridge: true, tunnel: true, deck: [101.1, 101.1], lid: [105.3, 105.3], floor: [100.8, 100.8] });
  const lowStreet = road("w2", [[10, -5], [10, 5]], { bridge: true, deck: [102, 102] });
  assert.equal(fitLidsToDecks([boardwalk, lowStreet], () => 105.3), 1);
  assert.deepEqual(boardwalk.lid, [101.1 + FITTED_LID_CLEARANCE_M.people + LID_THICKNESS_M, 101.1 + FITTED_LID_CLEARANCE_M.people + LID_THICKNESS_M]);
});

test("fitLidsToDecks raises a lid at the lower rim to the decks over it, no higher than the higher rim", () => {
  // west of e = 12 the ground has no rims: they are to be taken where the decks cross, not at the line's ends
  const rims = (e: number, n: number) => (e < 12 || Math.abs(n) <= 4 || Math.abs(n - 20) <= 4 ? 95 : n < 0 ? 101 : 102);
  const tram = rail("w1", [[10, 0], [30, 0], [50, 0]], { kind: "light_rail", layer: -1, tunnel: true, lid: [101, 101, 101], floor: [95, 95, 95] });
  const railway = rail("w2", [[20, -10], [20, 10]], { bridge: true, deck: [101.6, 101.4] });
  const high = rail("w3", [[10, 20], [50, 20]], { kind: "light_rail", layer: -1, tunnel: true, lid: [101, 101], floor: [95, 95] });
  const footbridge = road("w4", [[30, 10], [30, 30]], { kind: "footway", width: 2.5, bridge: true, deck: [108, 108] });
  assert.equal(fitLidsToDecks([tram, railway, high, footbridge], rims), 2);
  // the last point has no deck beside it
  assert.deepEqual(tram.lid?.map((h) => Math.round(h * 1000) / 1000), [101.465, 101.465, 101]);
  assert.deepEqual(high.lid, [102, 102]);
});

function mapped(roads: Road[], rails: Rail[] = []): MapFeatures {
  return { roads, rails, buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
}

const underground = { layer: -1, tunnel: true };

test("a cut's tunnel, and the ways over it, come out the same on ground turned and moved", () => {
  const turn = ([e, n]: Point): Point => [1000 + e * 0.8 - n * 0.6, 2000 + e * 0.6 + n * 0.8];
  const back = ([e, n]: Point): Point => [(e - 1000) * 0.8 + (n - 2000) * 0.6, (n - 2000) * 0.8 - (e - 1000) * 0.6];
  const trench = (e: number, n: number) => (n > 4.7 ? 104 : n < -4.7 ? 101 : n > 2 && n < 3 ? 94 : 95) + e / 100;
  const made = (point: (p: Point) => Point, heightAt: (e: number, n: number) => number) => {
    const line = (points: Point[]) => points.map(point);
    const tram = rail("w1", line([[10, 0], [22, 0.3], [31, 0], [60, 0]]), underground);
    const street = road("w2", line([[30, -30], [34, 0], [33, 30]]));
    const features = mapped([street], [tram]);
    const result = coverCutTunnels(features, heightAt);
    return { result, tram, streets: features.roads };
  };
  const straight = made((p) => p, trench);
  const turned = made(turn, (e, n) => trench(...back([e, n])));
  const rounded = (values: number[] | undefined) => values?.map((v) => Math.round(v * 1e6) / 1e6);
  assert.deepEqual(straight.result, { tunnels: 1, crossings: 1 });
  assert.deepEqual(turned.result, straight.result);
  assert.deepEqual(rounded(turned.tram.lid), rounded(straight.tram.lid));
  assert.deepEqual(rounded(turned.tram.floor), rounded(straight.tram.floor));
  assert.deepEqual(
    turned.streets.map((r) => rounded(r.line.flatMap(back))),
    straight.streets.map((r) => rounded(r.line.flat())),
  );
});

test("a lid is at the cut's lower rim, past a ledge on the way up and short of a hill behind, unknown ground aside", () => {
  const terraced = byNorthing((n) => {
    if (Math.abs(n) <= 4) {
      return 95;
    }
    if (n < 0) {
      return n >= -8 ? 96 : n >= -14 ? 101 : 108;
    }
    return n <= 14 ? 104 : 108;
  });
  assert.deepEqual(cutLid([[10, 0], [50, 0]], terraced, FIXED_COVER_CLEARANCE_M.people), [101, 101]);
  const holed = (e: number, n: number) => (Math.abs(n - 2) < 0.5 || Math.abs(n + 2) < 0.5 ? undefined : cut(e, n));
  assert.deepEqual(cutLid([[10, 0], [50, 0]], holed, FIXED_COVER_CLEARANCE_M.people), [102, 102]);
});

test("a tunnel half in a cut is covered", () => {
  const half = (e: number, n: number) => (e < 2 && Math.abs(n) <= 4 ? 95 : 102);
  assert.ok(cutLid([[0, 0], [4, 0]], half, FIXED_COVER_CLEARANCE_M.people));
});

test("a cut's floor is not taken from ground farther from the line than the cut's sides", () => {
  const ditch = byNorthing((n) => (n >= 7 && n <= 9 ? 90 : Math.abs(n) <= 4 ? 95 : 102));
  const tram = rail("w1", [[10, 0], [30, 0], [50, 0]], underground);
  coverCutTunnels(mapped([], [tram]), ditch);
  assert.equal(tram.floor?.[1], 95);
});

test("a tunnel shares the nearest cut's lid and floor, when its side is within a couple of meters of it", () => {
  const twoCuts = byNorthing((n) => (Math.abs(n) <= 4 ? 95 : Math.abs(n - 40) <= 4 ? 85 : n < 20 ? 102 : 92));
  const ground = (e: number, n: number) => (e < 0 ? 102 : twoCuts(e, n));
  const beside = (n: number) => road(`w${n}`, [[10, n], [60, n]], { kind: "footway", width: 2.5, ...underground });
  const [near, far] = [rail("w1", [[10, 0], [60, 0]], underground), rail("w2", [[10, 40], [60, 40]], underground)];
  const [byNear, byFar, within, past] = [beside(6), beside(34), beside(-6.5), beside(-7)];
  coverCutTunnels(mapped([byNear, byFar, within, past], [near, far]), ground);
  assert.deepEqual([byNear.lid, byNear.floor], [near.lid, near.floor]);
  assert.deepEqual([byFar.lid, byFar.floor], [far.lid, far.floor]);
  assert.deepEqual(within.lid, near.lid);
  assert.equal(past.lid, undefined);
});

test("ways over two tunnels side by side have one bridge, over two apart one over each, in order along them", () => {
  const ground = (_e: number, n: number) => (Math.abs(n) <= 4 || Math.abs(n - 40) <= 4 ? 95 : 102);
  const features = mapped(
    [road("w3", [[30, -20], [30, 60]]), road("w4", [[40, 60], [40, -20]])],
    [rail("w1", [[10, 40], [60, 40]], underground), rail("w2", [[10, 0], [60, 0]], underground), rail("w5", [[10, 2], [60, 2]], underground)],
  );
  assert.deepEqual(coverCutTunnels(features, ground), { tunnels: 3, crossings: 4 });
  for (const osm of ["w3", "w4"]) {
    const pieces = features.roads.filter((r) => r.osm === osm).sort((a, b) => firstOf(a.line)[1] - firstOf(b.line)[1]);
    assert.deepEqual(pieces.map((r) => r.overLid === true), [false, true, false, true, false]);
  }
});

test("a way starting over a tunnel starts as a bridge, and bridges and ways with lids over one are left whole", () => {
  const tram = rail("w1", [[10, 0], [60, 0]], underground);
  const starting = road("w2", [[30, 0], [30, 20]]);
  const bridge = road("w3", [[40, -20], [40, 20]], { bridge: true });
  const features = mapped([starting, bridge], [tram]);
  assert.deepEqual(coverCutTunnels(features, cut), { tunnels: 1, crossings: 1 });
  assert.deepEqual(features.roads.map((r) => [r.osm, r.overLid]), [["w2", true], ["w3", undefined], ["w2", undefined]]);
  assert.deepEqual(features.roads.map((r) => r.onLid), [true, undefined, undefined]);
  assert.ok(firstOf(starting.line)[1] === 0 && lastOf(starting.line)[1] < 20);
});

test("a way on a lid before it starts over a tunnel is on a lid past the bridge too", () => {
  const features = mapped([road("w2", [[30, 0], [30, 20]], { onLid: true })], [rail("w1", [[10, 0], [60, 0]], underground)]);
  coverCutTunnels(features, cut);
  assert.deepEqual(features.roads.map((r) => [r.overLid, r.onLid]), [[true, true], [undefined, true]]);
});

test("fitLidsToDecks takes a deck's lower side, whichever way its bridge runs", () => {
  const lids = [false, true].map((reversed) => {
    const underpass = road("w1", [[0, 0], [20, 0]], { ...underground, lid: [105.3, 105.3], floor: [100.8, 100.8] });
    const slanted = road("w2", [[0, -5], [20, 5]], { bridge: true, deck: reversed ? [105, 104] : [104, 105] });
    fitLidsToDecks([underpass, { ...slanted, line: reversed ? [...slanted.line].reverse() : slanted.line }], () => 105.3);
    return underpass.lid?.map((h) => Math.round(h * 1e6) / 1e6);
  });
  assert.deepEqual(lids[0], lids[1]);
  assert.ok((lids[0]?.[0] ?? Infinity) < 104.5);
});

test("fitLidsToDecks keeps a train's room under a deck that would leave only a car's, and counts no lid left as it was", () => {
  const under = () => rail("w1", [[0, 0], [20, 0]], { ...underground, lid: [107, 107], floor: [100, 100] });
  const over = (deck: number) => road("w2", [[10, -5], [10, 5]], { bridge: true, deck: [deck, deck] });
  const low = under();
  fitLidsToDecks([low, over(104)], () => 107);
  assert.deepEqual(low.lid, [100 + FITTED_LID_CLEARANCE_M.trains + LID_THICKNESS_M, 100 + FITTED_LID_CLEARANCE_M.trains + LID_THICKNESS_M]);
  const roomy = under();
  assert.equal(fitLidsToDecks([roomy], () => 107), 0);
  assert.deepEqual(roomy.lid, [107, 107]);
});
