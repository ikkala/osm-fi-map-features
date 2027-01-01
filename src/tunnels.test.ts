import assert from "node:assert/strict";
import { test } from "node:test";
import { setBridgeDecks } from "./bridges.ts";
import type { Point, Polygon } from "./geometry.ts";
import type { Building, MapFeatures, Rail, Road } from "./osm.ts";
import { inTunnel } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { byNorthing, defined, without } from "./testing.ts";
import { cutIntoTiles } from "./tiles.ts";
import { easedDepth, solveFloors, type KnownFloor } from "./floors.ts";
import { loadLp } from "./lp.ts";
import { BED_M, CAR_PARK_CLEARANCE_M, COVER_M, WALL_FOOTING_M, fitRoomsUnderDecks, openPortals, portalWallsAt, raiseToWalls, splitRampsOut, roomHeight, setTunnelRooms, tunnelNetwork, uncoverAtGrade, WATER_DEPTH_M } from "./tunnels.ts";
import { BORED_TUNNEL_CLEARANCE_M, ROOF_THICKNESS_M, STAIRS_GRADE } from "./ways.ts";

function road(osm: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind: "primary", width: 8, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

function features(roads: Road[], rails: Rail[] = []): MapFeatures {
  return { roads, rails, buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
}

const lp = await loadLp();

function solveTunnels(
  map: MapFeatures,
  ground: (e: number, n: number) => number | undefined,
  levels: ReadonlyMap<Road | Rail, number[]> = new Map(),
  underBridge: (p: Point) => boolean = () => false,
  known: KnownFloor[] = [],
  deckOver?: (p: Point, layer: number) => { deck: number } | undefined,
) {
  const network = tunnelNetwork(map, ground, levels);
  const solved = solveFloors(map, network, lp, underBridge, known, deckOver);
  return { ...solved, ramps: splitRampsOut(map.roads, network) + splitRampsOut(map.rails, network), walls: network.walls };
}

const round = (values: number[] | undefined) => values?.map((v) => Math.round(v * 10) / 10);
const floorWhere = (way: Road, isThere: (p: Point) => boolean) => itemAt(defined(way.floor), way.line.findIndex(isThere));
const bendsOf = (way: Road) =>
  pairsOf(pairsOf(defined(way.floor))).map(([[before, h], [, after]], i) => ({ at: itemAt(way.line, i + 1)[0], bend: h - (before + after) / 2 }));
const counts = ({ floors, ramps }: { floors: number; ramps: number }) => ({ floors, ramps });

test("a tunnel's floor goes straight from portal to portal when the ground over it is high enough", () => {
  const ground = (e: number) => (e <= 0 ? 100 : e >= 200 ? 90 : 130);
  const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
  const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])]);
  assert.deepEqual(counts(solveTunnels(map, ground)), { floors: 1, ramps: 2 });
  assert.equal(tunnel.line.length, 21);
  const ramps = map.roads.filter((r) => r.floor && !r.tunnel).map((r) => [r.line, round(r.floor)]);
  assert.deepEqual(ramps, [[[[-2, 0], [0, 0]], [100, 100]], [[[200, 0], [202, 0]], [90, 90]]]);
  assert.deepEqual(round(tunnel.floor), tunnel.line.map(([e]) => Math.round((100 - e / 20) * 10) / 10));
});

test("vehicles' tunnels meeting at their points get a room as tall as their tallest maxheight, within reason, and walkways' tunnels by them", () => {
  const entrance = road("w1", [[0, 0], [10, 0]], { kind: "service", tunnel: true, maxHeight: 2.3 });
  const aisle = road("w2", [[10, 0], [30, 0]], { kind: "service", tunnel: true });
  const other = road("w3", [[30, 0], [30, 20]], { kind: "service", tunnel: true, maxHeight: 2.5 });
  const walkway = road("w4", [[30, 20], [40, 20]], { kind: "footway", width: 2.5, tunnel: true });
  const beside = road("w9", [[0, 3], [10, 3]], { kind: "footway", width: 2.5, tunnel: true });
  const apart = road("w10", [[0, 50], [10, 50]], { kind: "footway", width: 2.5, tunnel: true });
  const tall = road("w5", [[100, 0], [110, 0]], { tunnel: true, maxHeight: 6 });
  const low = road("w6", [[200, 0], [210, 0]], { tunnel: true, maxHeight: 1 });
  const street = road("w7", [[0, 0], [-10, 0]], { kind: "service" });
  assert.equal(setTunnelRooms([entrance, aisle, other, walkway, beside, apart, tall, low, street]), 6);
  assert.deepEqual(
    [entrance, aisle, other, walkway, beside, apart, tall, low, street].map(roomHeight),
    [2.5, 2.5, 2.5, 2.5, 2.5, 3, BORED_TUNNEL_CLEARANCE_M.vehicles, 2.2, BORED_TUNNEL_CLEARANCE_M.vehicles],
  );
  assert.equal(roomHeight({ osm: "w8", kind: "rail", layer: -1, bridge: false, tunnel: true, line: [] }), BORED_TUNNEL_CLEARANCE_M.trains);
});

test("a low tunnel under a low hill stays at its portals' level, where a road's full room would sink it", () => {
  const ground = (e: number) => (e <= 0 || e >= 200 ? 100 : 104);
  const floors = (extra: Partial<Road>) => {
    const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -1, kind: "service", ...extra });
    setTunnelRooms([tunnel]);
    solveTunnels(features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])]), ground);
    return defined(tunnel.floor);
  };
  assert.equal(Math.round(Math.min(...floors({ maxHeight: 2.3 })) * 10) / 10, 100);
  assert.ok(Math.min(...floors({})) < 104 - easedDepth(COVER_M + ROOF_THICKNESS_M + BORED_TUNNEL_CLEARANCE_M.vehicles, 100) + 1e-6);
});

test("a corridor on from a tunnel's end rises out of it as stairs do, and does not lift its floor to the ground", () => {
  const tunnel = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const corridor = road("w2", [[-14, 0], [0, 0]], { kind: "corridor", width: 3 });
  const map = features([corridor, tunnel, road("w3", [[100, 0], [150, 0]], { kind: "footway", width: 2.5 })]);
  solveTunnels(map, (e) => (e > 100 ? 92 : 96));
  assert.equal(round(tunnel.floor)?.[0], 96 - 3 - ROOF_THICKNESS_M - COVER_M);
  const rising = defined(map.roads.find((r) => r.osm === "w2" && r.floor));
  assert.deepEqual(lastOf(rising.line), [0, 0]);
  assert.equal(itemAt(defined(rising.floor), rising.line.length - 1), firstOf(defined(tunnel.floor)));
  assert.ok(Math.hypot(...firstOf(rising.line)) < 10);
});

test("a portal's floor is the ramp's just outside it, not the top of the portal's wall", () => {
  const ground = (e: number) => (e < 0 ? 95 + e / 2 : 120);
  const tunnel = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -1 });
  solveTunnels(features([road("w2", [[-20, 0], [0, 0]]), tunnel]), ground);
  assert.equal(round(tunnel.floor)?.[0], 93);
});

test("under a bridge the floor goes level between its portals, not down under the model's span", () => {
  const ground = byNorthing((n) => (n <= 0 || n >= 60 ? 83 : 86));
  const floors = (underBridge?: (p: Point) => boolean) => {
    const tunnel = road("w1", [[0, 0], [0, 60]], { kind: "footway", width: 5, tunnel: true, layer: -1 });
    solveTunnels(features([road("w2", [[0, -20], [0, 0]], { kind: "footway", width: 2.5 }), tunnel, road("w3", [[0, 60], [0, 80]], { kind: "footway", width: 2.5 })]), ground, new Map(), underBridge);
    return round(tunnel.floor);
  };
  assert.deepEqual(floors(([, n]) => n >= 0 && n <= 60), [83, 83, 83, 83, 83, 83, 83]);
});

test("a tunnel under a bridge's deck goes deep enough for its room and roof under the deck, coming up to its portals no steeper than a road tunnel", () => {
  const ground = () => 88;
  const deck = (p: Point, layer: number) => (layer < 1 && p[1] >= 15 && p[1] <= 25 ? { deck: 88.3 } : undefined);
  const floors = (deckOver?: (p: Point, layer: number) => { deck: number } | undefined) => {
    const tunnel = road("w1", [[0, 0], [0, 40]], { kind: "footway", width: 5, tunnel: true, layer: -1 });
    solveTunnels(features([road("w2", [[0, -20], [0, 0]], { kind: "footway", width: 2.5 }), tunnel, road("w3", [[0, 40], [0, 60]], { kind: "footway", width: 2.5 })]), ground, new Map(), ([, n]) => n >= 15 && n <= 25, [], deckOver);
    return { floor: defined(tunnel.floor), room: roomHeight(tunnel) };
  };
  const withoutDeck = floors();
  assert.ok(Math.min(...withoutDeck.floor) > 88.3 - ROOF_THICKNESS_M - withoutDeck.room);
  const under = floors(deck);
  const middle = itemAt(under.floor, Math.floor(under.floor.length / 2));
  assert.ok(middle <= 88.3 - ROOF_THICKNESS_M - under.room + 1e-9, String(middle));
  for (const [h, next] of pairsOf(under.floor)) {
    assert.ok(Math.abs(next - h) <= 0.07 * 10 + 1e-9, String(under.floor));
  }
});

test("a street ending at a bridge over a tunnel does not sink its floor under the model's ground there", () => {
  const ground = (e: number, n: number) => (n <= 0 || n >= 60 ? 83 : e > 4 ? 88 : 85);
  const floors = (underBridge?: (p: Point) => boolean) => {
    const tunnel = road("w1", [[0, 0], [0, 60]], { kind: "footway", width: 5, tunnel: true, layer: -1 });
    const street = road("w4", [[4, 30], [40, 30]], { kind: "residential", width: 7 });
    solveTunnels(features([road("w2", [[0, -20], [0, 0]], { kind: "footway", width: 2.5 }), tunnel, street, road("w3", [[0, 60], [0, 80]], { kind: "footway", width: 2.5 })]), ground, new Map(), underBridge);
    return round(tunnel.floor);
  };
  assert.ok(Math.min(...(floors(([e, n]) => e <= 4 && n >= 0 && n <= 60) ?? [])) >= 83 - 1e-9);
  assert.ok(Math.min(...(floors(([e, n]) => e < 4 && n >= 0 && n <= 60) ?? [])) < 83 - 0.5);
});

test("the floor sinks under a dip in the ground, no steeper than a road tunnel, and not at the portals", () => {
  const ground = (e: number) => (e <= 0 || e >= 300 ? 100 : e >= 140 && e <= 160 ? 102 : 110);
  const tunnel = road("w1", [[0, 0], [300, 0]], { tunnel: true, layer: -2 });
  solveTunnels(features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[300, 0], [350, 0]])]), ground);
  const floor = defined(tunnel.floor);
  // or a bend deeper, to round its bottom
  const deepest = 102 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M;
  assert.ok(Math.min(...floor) <= deepest + 1e-6 && Math.min(...floor) >= deepest - 0.1 - 1e-6, `${Math.min(...floor)}`);
  assert.deepEqual([floor[0], floor[floor.length - 1]], [100, 100]);
  for (const [i, [a, b]] of pairsOf(tunnel.line).entries()) {
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    assert.ok(Math.abs(itemAt(floor, i + 1) - itemAt(floor, i)) <= 0.07 * step + 1e-9, `grade at ${i + 1}`);
  }
});

test("past a dip the floor rises again no steeper than a road tunnel, and bends gently out of the dip and back", () => {
  const ground = (e: number) => (e <= 0 || e >= 400 ? 100 : e >= 90 && e <= 110 ? 96 : 110);
  const tunnel = road("w1", [[0, 0], [400, 0]], { tunnel: true, layer: -2 });
  const { conflicts } = solveTunnels(features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[400, 0], [450, 0]])]), ground);
  const floor = defined(tunnel.floor);
  // deeper than the grade reaches from the portal
  const deepest = 96 - easedDepth(BORED_TUNNEL_CLEARANCE_M.vehicles + ROOF_THICKNESS_M + COVER_M, 90);
  assert.ok(Math.min(...floor) <= 100 - 0.07 * 80 && Math.min(...floor) > deepest, `${Math.min(...floor)}`);
  const short = conflicts.find((c) => c.way === "w1" && c.bound === "cover");
  assert.ok(short && short.at[0] >= 80 && short.at[0] <= 120, JSON.stringify(conflicts));
  const back = floorWhere(tunnel, ([e]) => e === 300);
  assert.ok(Math.abs(back - 100) < 1e-6, `floor ${back} at 300`);
  // nearer the portals the floor comes down as the cover eases in
  const isInside = (e: number) => e > 30 && e < 370;
  for (const [i, [e]] of tunnel.line.entries()) {
    assert.ok(!isInside(e) || Math.abs(itemAt(floor, i) - itemAt(floor, i - 1)) <= 0.07 * 10 + 1e-9, `grade at ${e}`);
  }
  for (const { at, bend } of bendsOf(tunnel).filter(({ at }) => isInside(at))) {
    assert.ok(Math.abs(bend) <= 0.1 + 1e-3, `bend ${bend} at ${at}`);
  }
});

test("a floor under a way crossing over it bends gently: rounded deeper beside it, not a sharp dip", () => {
  const ground = (e: number) => (e <= 0 || e >= 400 ? 100 : Math.abs(e - 200) <= 4 ? 104 : 110);
  const tunnel = road("w1", [[0, 0], [400, 0]], { tunnel: true, layer: -2 });
  const street = road("w4", [[200, -30], [200, 30]], { kind: "residential", width: 6 });
  solveTunnels(features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[400, 0], [450, 0]]), street]), ground);
  const floor = defined(tunnel.floor);
  const under = 104 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M;
  assert.ok(Math.min(...floor) <= under + 1e-9);
  for (const { at, bend } of bendsOf(tunnel)) {
    assert.ok(Math.abs(bend) <= 0.1 + 1e-3, `bend ${bend} at ${at}`);
  }
  // deeper than the grade alone takes it
  const beside = floorWhere(tunnel, ([e]) => e === 220);
  assert.ok(beside < under + 0.07 * 20 - 0.1, `${beside}`);
});

test("a tunnel under another one crossing over it runs with its roof under the other's floor", () => {
  const ground = (e: number, n: number) => (Math.abs(e - 100) <= 60 && Math.abs(n) <= 60 ? 110 : 100);
  const lower = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
  const upper = road("w2", [[105, -100], [105, 100]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const ways = [lower, upper, road("w3", [[-50, 0], [0, 0]]), road("w4", [[200, 0], [250, 0]])];
  ways.push(road("w5", [[105, -150], [105, -100]], { kind: "footway", width: 2.5 }), road("w6", [[105, 100], [105, 150]], { kind: "footway", width: 2.5 }));
  solveTunnels(features(ways), ground);
  const at = (way: Road, e: number, n: number) => floorWhere(way, (p) => p[0] === e && p[1] === n);
  for (const e of [100, 110]) {
    assert.ok(at(lower, e, 0) + BORED_TUNNEL_CLEARANCE_M.vehicles + ROOF_THICKNESS_M <= at(upper, 105, 0) + 1e-6, `${at(lower, e, 0)} under ${at(upper, 105, 0)}`);
  }
});

test("a branching tunnel's junction hangs between its portals", () => {
  const a = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -2 });
  const b = road("w2", [[100, 0], [200, 0]], { tunnel: true, layer: -2 });
  const c = road("w3", [[100, 0], [100, 100]], { tunnel: true, layer: -2, kind: "footway", width: 2 });
  const portal = (osm: string, p: Point, h: number) => ({ way: road(osm, [[p[0] - 1, p[1] - 1], p]), p, h });
  const portals = [portal("w4", [0, 0], 100), portal("w5", [200, 0], 100), portal("w6", [100, 100], 94)];
  const at = (e: number, n: number) => portals.find(({ p }) => Math.hypot(p[0] - e, p[1] - n) < 2)?.h ?? 200;
  solveTunnels(features([a, b, c, ...portals.map((p) => p.way)]), at);
  // the inverse-distance average of the portals' heights is 98
  const junction = defined(a.floor).at(-1) ?? Infinity;
  assert.ok(junction <= 98 + 1e-6 && junction > 97, `${junction}`);
  assert.equal(round(c.floor)?.at(-1), 94);
});

test("tunnels in cuts and tunnels without known ground get no floor", () => {
  const cut = road("w1", [[0, 0], [50, 0]], { tunnel: true, layer: -1, lid: [100, 100] });
  const withoutGround = road("w2", [[0, 10], [50, 10]], { tunnel: true, layer: -1 });
  assert.deepEqual(counts(solveTunnels(features([cut, withoutGround]), () => undefined)), { floors: 0, ramps: 0 });
  assert.deepEqual([cut.floor, withoutGround.floor, cut.line.length], [undefined, undefined, 2]);
});

test("a way out of a portal comes down to the floor where the ground by the portal is the top of its wall", () => {
  const ground = (e: number) => (e < 0 ? 95 + e / 2 : 120);
  const tunnel = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -1 });
  const out = road("w2", [[-20, 0], [0, 0]]);
  const map = features([out, tunnel]);
  assert.deepEqual(counts(solveTunnels(map, ground)), { floors: 1, ramps: 1 });
  const ramp = defined(map.roads.find((r) => r.osm === "w2" && r.floor));
  assert.deepEqual(ramp.line, [[-4, 0], [0, 0]]);
  assert.deepEqual(ramp.floor, [93, 93]);
  assert.deepEqual([out.line, out.floor], [[[-20, 0], [-4, 0]], undefined]);
});

test("stairs up out of an underpass rise from its floor to the ground, and a lift's way is no portal", () => {
  const ground = (e: number) => (e <= 0 || e >= 100 ? 100 : 106);
  const hall = road("w1", [[0, 0], [50, 0], [100, 0]], { tunnel: true, layer: -1, kind: "footway", width: 4 });
  const branch = road("w2", [[50, 0], [50, -6]], { tunnel: true, layer: -1, kind: "footway", width: 2 });
  const stairs = road("w3", [[50, -6], [50, -20]], { kind: "steps", width: 2 });
  const shaft = road("w4", [[20, 0], [20, -3]], { tunnel: true, layer: -1, kind: "footway", width: 2 });
  const fromLift = road("w5", [[20, -3], [25, -3]], { kind: "footway", width: 2 });
  const outs = [road("w6", [[-20, 0], [0, 0]]), road("w7", [[100, 0], [120, 0]])];
  const map = features([hall, branch, stairs, shaft, fromLift, ...outs]);
  const levels = new Map([[hall, [0]], [branch, [0]], [stairs, [0, 1]], [shaft, [0]], [fromLift, [1]]]);
  solveTunnels(map, ground, levels);
  assert.deepEqual([round(hall.floor), round(branch.floor)], [hall.line.map(() => 100), branch.line.map(() => 100)]);
  const ramp = defined(map.roads.find((r) => r.osm === "w3" && r.floor));
  const climbM = 6;
  assert.deepEqual([ramp.line, round(ramp.floor)], [[[50, -6], [50, -6 - climbM / STAIRS_GRADE]], [100, 100 + climbM]]);
  assert.equal(fromLift.floor, undefined);
  assert.equal(round(shaft.floor)?.at(-1), round(shaft.floor)?.[0]);
});

test("stairs are the portals of an underpass with no other way out, their foot as deep as the way needs", () => {
  const tunnel = road("w1", [[0, 0], [30, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2 });
  const stairs = [road("w2", [[0, 0], [-10, 0]], { kind: "steps", width: 2 }), road("w3", [[30, 0], [40, 0]], { kind: "steps", width: 2 })];
  const map = features([tunnel, ...stairs]);
  solveTunnels(map, () => 100);
  assert.deepEqual(round(tunnel.floor), tunnel.line.map(() => 100 - 3 - ROOF_THICKNESS_M - COVER_M));
  const ramps = map.roads.filter((r) => r.kind === "steps" && r.floor);
  assert.deepEqual(ramps.map((r) => [r.line, round(r.floor)]), [[[[0, 0], [-8, 0]], [96 - COVER_M, 100]], [[[30, 0], [38, 0]], [96 - COVER_M, 100]]]);
});

test("stairs up out of an underpass where it goes on past them rise from its floor there, once out of its room", () => {
  const ground = (e: number) => (e <= 0 || e >= 100 ? 100 : 106);
  const hall = road("w1", [[0, 0], [50, 0], [100, 0]], { tunnel: true, layer: -1, kind: "footway", width: 4 });
  const stairs = road("w2", [[50, 0], [50, -20]], { kind: "steps", width: 2 });
  const map = features([hall, stairs, road("w3", [[-20, 0], [0, 0]]), road("w4", [[100, 0], [120, 0]])]);
  solveTunnels(map, ground);
  assert.deepEqual(round(hall.floor), hall.line.map(() => 100));
  // level for the room's 3 m, then 10 m up at the stairs' grade, the ground met at the next 2 m step
  const ramp = defined(map.roads.find((r) => r.osm === "w2" && r.floor));
  assert.deepEqual([ramp.line, round(ramp.floor)], [[[50, 0], [50, -3], [50, -14]], [100, 100, 106]]);
});

test("a tunnel a bridge leads straight into, up a steep hill, goes by its floor, not by the bridge's approach", () => {
  const ground = (e: number) => (e < -30 ? 100 : e < 0 ? 90 : e < 100 ? 100 + Math.min(e, 20) : 100);
  const map = features([
    road("w2", [[-90, 50], [-30, 50]]),
    road("w3", [[-30, 50], [0, 50]], { bridge: true, layer: 1 }),
    road("w1", [[0, 50], [100, 50]], { tunnel: true, layer: -1 }),
    road("w4", [[100, 50], [150, 50]]),
  ]);
  const tunnelIn = (roads: readonly Road[]) => roads.filter(({ osm }) => osm === "w1");
  setBridgeDecks(map.roads, ground);
  assert.ok(tunnelIn(map.roads).some(({ deck }) => deck), "the approach reaches into the tunnel");
  solveTunnels(map, ground);
  const inTile = tunnelIn(cutIntoTiles(map, [{ x: 0, y: 0 }], 100).flatMap(({ roads }) => roads));
  for (const ways of [tunnelIn(map.roads), inTile]) {
    assert.ok(ways.length > 0);
    assert.deepEqual(ways.map(({ deck, floor }) => [deck, floor?.length]), ways.map(({ line }) => [undefined, line.length]));
  }
});

test("a boardwalk split at the ramp out of a tunnel has its deck's height at each point of both parts", () => {
  const ground = (e: number, n: number) => 104 - (Math.abs(e - 50) > 45 && Math.abs(n) < 3 ? 4 : 0);
  const hall = road("w1", [[0, 0], [50, 0], [100, 0]], { kind: "footway", width: 3, tunnel: true, layer: -1 });
  const stairs = road("w2", [[50, 0], [50, -30]], { kind: "steps", width: 2, bridge: true, boardwalk: true });
  const map = features([road("w3", [[-50, 0], [0, 0]], { kind: "footway" }), hall, road("w4", [[100, 0], [150, 0]], { kind: "footway" }), stairs]);
  setBridgeDecks(map.roads, ground);
  const [foot, head] = [firstOf(defined(stairs.deck)), lastOf(defined(stairs.deck))];
  solveTunnels(map, ground);
  const parts = map.roads.filter(({ osm }) => osm === "w2");
  assert.equal(parts.length, 2);
  for (const { line, deck } of parts) {
    assert.deepEqual(round(deck), round(line.map(([, n]) => foot + ((head - foot) * -n) / 30)));
  }
});

test("a way ending at a ramp on its way ramps on from the ramp's floor there; a way passing through does not", () => {
  const tunnel = road("w1", [[0, 0], [12, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const west = road("w3", [[-60, 0], [-20, 0], [-10, 0], [0, 0]], { kind: "footway", width: 2.5 });
  const joining = road("w5", [[-10, 0], [-10, -30]], { kind: "path", width: 1.5 });
  const across = road("w6", [[-20, -10], [-20, 0], [-20, 10]], { kind: "path", width: 1.5 });
  const map = features([west, tunnel, road("w4", [[12, 0], [72, 0]], { kind: "footway", width: 2.5 }), road("w2", [[6, -20], [6, 20]]), joining, across]);
  solveTunnels(map, () => 100);
  const ramp = defined(map.roads.find((r) => r.osm === "w3" && r.floor));
  const onRamp = floorWhere(ramp, ([e]) => e === -10);
  assert.ok(onRamp < 99, `the ramp at ${onRamp}`);
  assert.deepEqual([joining.line[0], defined(joining.floor)[0], defined(joining.floor).at(-1)], [[-10, 0], onRamp, 100]);
  assert.equal(across.floor, undefined);
});

test("under water the floor is deeper by the water's depth and a bed over the roof", () => {
  const tunnel = road("w1", [[0, 0], [600, 0]], { tunnel: true, layer: -2 });
  const lake: Polygon = { outer: [[200, -50], [400, -50], [400, 50], [200, 50]], holes: [] };
  const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[600, 0], [650, 0]])]);
  map.areas.push({ osm: "w4", kind: "water", polygon: lake });
  solveTunnels(map, () => 100);
  // in the middle: at the water's edge the bend out of the grade takes it a little deeper
  assert.equal(Math.round(floorWhere(tunnel, ([e]) => e === 300) * 10) / 10, 100 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M - WATER_DEPTH_M - BED_M);
});

test("water over only the side of a tunnel's room takes it under the water's surface there", () => {
  const tunnel = road("w1", [[0, 0], [600, 0]], { tunnel: true, layer: -2 });
  const river: Polygon = { outer: [[200, -50], [400, -50], [400, -3], [200, -3]], holes: [] };
  const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[600, 0], [650, 0]])]);
  map.areas.push({ osm: "w4", kind: "water", polygon: river });
  solveTunnels(map, (_, n) => (n < -3 ? 96 : 100));
  assert.equal(Math.round(floorWhere(tunnel, ([e]) => e === 300) * 10) / 10, 96 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M - WATER_DEPTH_M - BED_M);
});

test("tunnels on level ground run at the ground: railways anywhere, roads and paths under buildings", () => {
  const level = () => 100;
  const hill = (e: number) => (e > 20 && e < 80 ? 115 : 100);
  const outer: Point[] = [[20, -20], [80, -20], [80, 20], [20, 20]];
  const arena: Building = { osm: "w9", kind: "stadium", part: false, hasParts: false, height: 20, minHeight: 3, polygon: { outer, holes: [] } };
  const railway: Rail = { osm: "w1", kind: "rail", layer: -1, bridge: false, tunnel: true, line: [[0, 0], [100, 0]] };
  const underArena = road("w2", [[0, 10], [100, 10]], { tunnel: true, layer: -1 });
  const underStreet = road("w3", [[50, -60], [50, 60]], { tunnel: true, layer: -1, kind: "footway", width: 2 });
  const deep = road("w4", [[0, 30], [100, 30]], { tunnel: true, layer: -2 });
  const railwayDeckMappedAsRoof: Building = { osm: "w8", kind: "roof", part: true, hasParts: false, height: 5, minHeight: 0, shelter: "roof", polygon: { outer: [[85, -5], [95, -5], [95, 5], [85, 5]], holes: [] } };
  const houseOverRailway: Building = { osm: "w7", kind: "apartments", part: false, hasParts: false, height: 24, minHeight: 0, polygon: { outer: [[60, -5], [70, -5], [70, 5], [60, 5]], holes: [] } };
  const map = features([underArena, underStreet, deep], [railway]);
  map.buildings.push(arena, railwayDeckMappedAsRoof, houseOverRailway);
  assert.equal(uncoverAtGrade(map, level), 2);
  assert.deepEqual([railway, underArena, underStreet, deep].map(inTunnel), [false, false, true, true]);
  assert.deepEqual([railway.tunnel, underArena.atGrade], [true, true]);
  assert.ok(arena.passages?.some((o) => o.height === BORED_TUNNEL_CLEARANCE_M.trains));
  const { shelter, minHeight, height } = railwayDeckMappedAsRoof;
  assert.deepEqual([shelter, minHeight, height], [undefined, BORED_TUNNEL_CLEARANCE_M.trains, BORED_TUNNEL_CLEARANCE_M.trains + ROOF_THICKNESS_M]);
  assert.deepEqual([arena.minHeight, arena.height], [BORED_TUNNEL_CLEARANCE_M.trains, 20]);
  assert.deepEqual([houseOverRailway.minHeight, houseOverRailway.height], [BORED_TUNNEL_CLEARANCE_M.trains, 24]);
  const underHill: Rail = { osm: "w1", kind: "rail", layer: -1, bridge: false, tunnel: true, line: railway.line };
  assert.equal(uncoverAtGrade(features([], [underHill]), hill), 0);
});

test("a tunnel's short branch into a building stays in the tunnel it leaves", () => {
  const tunnel = road("w1", [[0, -50], [0, 0], [0, 50]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const branch = road("w2", [[0, 0], [1.98, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const house: Building = { osm: "w9", kind: "yes", part: false, hasParts: false, height: 3, minHeight: 0, polygon: { outer: [[1.5, -5], [10, -5], [10, 5], [1.5, 5]], holes: [] } };
  const map = features([tunnel, branch]);
  map.buildings.push(house);
  assert.equal(uncoverAtGrade(map, () => 100), 0);
  assert.deepEqual([tunnel, branch].map(inTunnel), [true, true]);
  const alone = features([road("w3", branch.line, { tunnel: true, layer: -1, kind: "footway", width: 2.5 })]);
  alone.buildings.push(without(house, "passages"));
  assert.equal(uncoverAtGrade(alone, () => 100), 1);
});

test("under a way crossing over it the floor is deep enough under that way, falling to it from the portals", () => {
  const tunnel = road("w1", [[0, 0], [12, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const street = road("w2", [[6, -20], [6, 20]]);
  const west = road("w3", [[-60, 0], [0, 0]], { kind: "footway", width: 2.5 });
  const east = road("w4", [[12, 0], [72, 0]], { kind: "footway", width: 2.5 });
  const beyond = road("w5", [[-40, -20], [-40, 20]]);
  const under = road("w6", [[3, -20], [3, 20]], { tunnel: true, layer: -2 });
  const map = features([west, tunnel, east, street, beyond, under]);
  solveTunnels(map, () => 100);
  const depth = 3 + ROOF_THICKNESS_M;
  const floor = defined(tunnel.floor);
  const middle = tunnel.line.findIndex(([e]) => e === 6);
  for (const [i, [e]] of tunnel.line.entries()) {
    assert.ok(itemAt(floor, i) <= 100 - depth + 0.07 * Math.abs(e - 6) + 1e-9, `floor ${floor[i]} at ${e}`);
  }
  assert.ok(middle < 0 || itemAt(floor, middle) <= 100 - depth);
  const ramps = map.roads.filter((r) => (r.osm === "w3" || r.osm === "w4") && r.floor);
  assert.equal(ramps.length, 2);
  assert.equal(beyond.floor, undefined);
});

test("a tunnel under a bridge's deck gets the room the deck leaves over its floor under its roof, within reason", () => {
  const tunnel = road("w1", [[0, 0], [12, 0]], { tunnel: true, layer: -1, kind: "cycleway", width: 2.5, floor: [89.1, 88.8] });
  const deep = road("w2", [[0, 10], [12, 10]], { tunnel: true, layer: -1, kind: "footway", width: 2.5, floor: [80, 80] });
  const low = road("w3", [[0, 20], [12, 20]], { tunnel: true, layer: -1, kind: "footway", width: 2.5, floor: [90, 90] });
  const deckOver = ([e]: Point) => (e >= 4 && e <= 8 ? { deck: 92.4 } : undefined);
  assert.equal(fitRoomsUnderDecks([tunnel, deep, low], deckOver), 2);
  // its floor is highest, 89.0, under the deck's near end
  assert.ok(Math.abs(defined(tunnel.room) - 2.4) < 1e-9, `${tunnel.room}`);
  assert.equal(deep.room, undefined);
  assert.equal(low.room, 2.2);
});

test("a way beside a tunnel under an open roof over its portal is not over it: the tunnel is a covered cut there", () => {
  const floorWith = (roof: Building[], footwayEnd = 25) => {
    const tunnel = road("w1", [[0, 0], [20, 0]], { tunnel: true, layer: -1, kind: "service", width: 4 });
    const footway = road("w3", [[-5, -4], [footwayEnd, -4]], { kind: "footway", width: 2.5 });
    const map = { ...features([road("w2", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), tunnel, footway]), buildings: roof };
    solveTunnels(map, () => 100);
    return round(tunnel.floor)?.[0];
  };
  const roof = (outer: Point[]): Building => ({ osm: "w4", kind: "roof", part: false, hasParts: false, height: 5, minHeight: 0, shelter: "roof", polygon: { outer, holes: [] } });
  assert.ok((floorWith([]) ?? Infinity) <= 100 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M + 1e-6);
  assert.equal(floorWith([roof([[0, -3], [20, -3], [20, 3], [0, 3]])]), 100);
  // over the portal but not most of the tunnel, over its middle only, and over its end where no way leads on
  assert.ok((floorWith([roof([[-2, -3], [8, -3], [8, 3], [-2, 3]])], 6) ?? Infinity) <= 100 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M + 1e-6);
  assert.ok((floorWith([roof([[5, -3], [15, -3], [15, 3], [5, 3]])]) ?? Infinity) <= 100 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M + 1e-6);
  assert.ok((floorWith([roof([[15, -3], [20, -3], [20, 3], [15, 3]])]) ?? Infinity) <= 100 - BORED_TUNNEL_CLEARANCE_M.vehicles - ROOF_THICKNESS_M - COVER_M + 1e-6);
});

test("a roof over stairs up out of a tunnel (a platform's) covers no cut", () => {
  const floorAt = (buildings: Building[]) => {
    const tunnel = road("w1", [[0, 0], [10, 0]], { tunnel: true, layer: -1, kind: "footway", width: 3 });
    const stairs = road("w2", [[10, 0], [20, 0]], { kind: "steps", width: 2 });
    const path = road("w3", [[6, -3], [20, -3]], { kind: "footway", width: 2 });
    solveTunnels({ ...features([road("w4", [[-20, 0], [0, 0]], { kind: "footway", width: 3 }), tunnel, stairs, path]), buildings }, () => 100);
    return round(tunnel.floor)?.at(-1);
  };
  const outer: Point[] = [[5, -5], [25, -5], [25, 5], [5, 5]];
  assert.equal(floorAt([{ osm: "w5", kind: "roof", part: false, hasParts: false, height: 4, minHeight: 0, shelter: "roof", polygon: { outer, holes: [] } }]), 100 - 3 - ROOF_THICKNESS_M - COVER_M);
});

test("a tunnel's floor under a wavy hill does not rise with its waves, and is deep enough", () => {
  const ground = (e: number) => (e <= 0 || e >= 200 ? 100 : 104 + 2 * Math.sin((e * Math.PI) / 20));
  const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
  const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])]);
  solveTunnels(map, ground);
  const floor = defined(tunnel.floor);
  for (const { at, bend } of bendsOf(tunnel)) {
    assert.ok(bend <= 0.1 + 1e-3, `bend ${bend.toFixed(2)} at ${at}`);
  }
  for (const [i, [e]] of tunnel.line.entries()) {
    if (e > 0 && e < 200) {
      const depth = easedDepth(BORED_TUNNEL_CLEARANCE_M.vehicles + ROOF_THICKNESS_M + COVER_M, Math.min(e, 200 - e));
      assert.ok(itemAt(floor, i) <= Math.min(ground(e - 5), ground(e), ground(e + 5)) - depth + 1e-9);
    }
  }
});

const underpass = () => road("w1", [[0, 0], [40, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
const stub = () => road("w3", [[40, 0], [40.5, 0]], { kind: "pedestrian", width: 5 });

test("a way going on past a portal from a short way out of it is not over the tunnel", () => {
  const ground = (e: number) => (e <= 40 ? 104 : 100);
  const tunnel = underpass();
  const onward = road("w4", [[40.5, 0], [80, 0]], { kind: "cycleway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), tunnel, stub(), onward, road("w5", [[20, -20], [20, 20]])]);
  solveTunnels(map, ground);
  assert.ok((round(tunnel.floor)?.at(-1) ?? 0) > 99);
});

test("a ramp goes on past a short way out of a portal, up to the ground 8 m from the portal", () => {
  // the street over the tunnel by the portal takes the floor down to 100 less the cover
  const ground = (e: number) => (e <= 40 ? 104 : 102);
  const tunnel = underpass();
  const short = stub();
  const onward = road("w4", [[40.5, 0], [80, 0]], { kind: "cycleway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), tunnel, short, onward, road("w5", [[36, -20], [36, 20]])]);
  solveTunnels(map, ground);
  assert.equal(round(tunnel.floor)?.at(-1), 100 - COVER_M);
  assert.deepEqual(round(short.floor), [100 - COVER_M, 100 - COVER_M]);
  const ramp = defined(map.roads.find((r) => r.osm === "w4" && r.floor));
  assert.deepEqual([ramp.line, round(ramp.floor)], [[[40.5, 0], [48, 0]], [100 - COVER_M, 102]]);
  assert.deepEqual(onward.line, [[48, 0], [80, 0]]);
});

test("the ground over a tunnel's end is raised to the ground in from it, where the model slopes down to the portal", () => {
  const ground = (e: number) => (e <= 36 ? 104 : e >= 40 ? 100 : 104 - (e - 36));
  const tunnel = underpass();
  const over = road("w4", [[38.8, -20], [38.8, 20]], { kind: "cycleway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), tunnel, stub(), road("w5", [[40.5, 0], [80, 0]]), over]);
  const { walls } = solveTunnels(map, ground);
  const wallsAt = portalWallsAt(walls);
  const overRoom = [wallsAt(38, 0), wallsAt(34.5, 2)];
  const [beyondPortal, besideRoom, fartherIn] = [wallsAt(40.5, 0), wallsAt(35, 2.5), wallsAt(20, 0)];
  assert.deepEqual([...overRoom, beyondPortal, besideRoom, fartherIn], [104, 104, undefined, undefined, undefined]);
  assert.deepEqual([raiseToWalls(ground, wallsAt)(38.8, 0), raiseToWalls(ground, wallsAt)(42, 0)], [104, 100]);
  const portal = round(tunnel.floor)?.at(-1) ?? 0;
  assert.ok(portal <= 100 - COVER_M && portal > 99, `${portal}`);
});

test("a ramp does not go on where a way passes through the short way's end: the short way rises to the ground there", () => {
  const ground = (e: number) => (e <= 40 ? 104 : 102);
  const short = stub();
  const across = road("w6", [[40.5, -20], [40.5, 0], [40.5, 20]], { kind: "service", width: 4 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), underpass(), short, road("w4", [[40.5, 0], [80, 0]], { kind: "cycleway", width: 2.5 }), across, road("w5", [[36, -20], [36, 20]])]);
  solveTunnels(map, ground);
  assert.deepEqual(round(short.floor), [100 - COVER_M, 102]);
  assert.equal(map.roads.filter((r) => r.osm === "w4" && r.floor).length, 0);
});

test("a ramp goes on only past a way short enough to leave 4 m of the 8 to rise in; a longer way rises to the ground itself", () => {
  const ground = (e: number) => (e <= 40 ? 104 : 102);
  const longer = road("w3", [[40, 0], [46.5, 0]], { kind: "footway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), underpass(), longer, road("w4", [[46.5, 0], [80, 0]], { kind: "cycleway", width: 2.5 }), road("w5", [[36, -20], [36, 20]])]);
  solveTunnels(map, ground);
  assert.deepEqual(round(longer.floor), [100 - COVER_M, 102]);
  assert.equal(map.roads.filter((r) => r.osm === "w4" && r.floor).length, 0);
});

test("a way over a portal is level over the cut in front of it, wider than the tunnel, and the cut stays", () => {
  const ground = (e: number, n: number) => (Math.abs(n) > 6 || e <= 36 ? 104 : e >= 40 ? 100 : 104 - (e - 36));
  const over = road("w4", [[38.8, -20], [38.8, 20]], { kind: "cycleway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]]), underpass(), stub(), road("w5", [[40.5, 0], [80, 0]]), over]);
  const at = raiseToWalls(ground, portalWallsAt(solveTunnels(map, ground).walls));
  assert.deepEqual([at(38.8, 0), at(38.8, 4.5), at(38.8, -5.5), at(38.8, 9), at(41, 4), at(42, 0)], [104, 104, 104, 104, 100, 100]);
});

test("a way beside a portal, only its width reaching over the room, keeps its ground", () => {
  const ground = (e: number, n: number) => (Math.abs(n) > 3 ? 103 : e <= 36 ? 104 : e >= 40 ? 100 : 104 - (e - 36));
  const street = road("w4", [[0, 5.5], [60, 5.5]]);
  const map = features([road("w2", [[-20, 0], [0, 0]]), underpass(), stub(), road("w5", [[40.5, 0], [80, 0]]), street]);
  const at = raiseToWalls(ground, portalWallsAt(solveTunnels(map, ground).walls));
  assert.deepEqual([at(38, 0), at(36, 5.5), at(30, 5.5), at(45, 5.5)], [104, 103, 103, 103]);
});

test("a levelled way falls evenly to the model where its reach ends with the ground lower still, not in a step", () => {
  const ground = (e: number, n: number) => (Math.abs(n) > 3 ? 102 : e <= 36 ? 104 : e >= 40 ? 100 : 104 - (e - 36));
  const street = road("w4", [[38, -30], [38, 30]]);
  const map = features([road("w2", [[-20, 0], [0, 0]]), underpass(), stub(), road("w5", [[40.5, 0], [80, 0]]), street]);
  const at = raiseToWalls(ground, portalWallsAt(solveTunnels(map, ground).walls));
  // level where its width is over the wall (6.25 m either side), then down over the reach's 10 m
  assert.deepEqual([at(38, 0), at(38, -6), at(38, -11), at(38, -16), at(38, -18), at(38, 11), at(38, 18)], [104, 104, 103, 102, 102, 103, 102]);
});

test("a levelled way's ground is raised around its ends too, a portal's wall only from its face in", () => {
  const walls = [
    { line: [[40, 0], [34, 0]] satisfies Point[], halfWidth: 2, top: 104 },
    { line: [[38, -5], [38, 5]] satisfies Point[], halfWidth: 1, top: 104, roundEnds: true },
  ];
  const at = portalWallsAt(walls);
  assert.deepEqual([at(40.5, 0), at(38, 5.8), at(38, 6.5)], [undefined, 104, undefined]);
});

test("tunnels side by side in one hall get one floor, the lower, at their portals too; apart they keep their own", () => {
  const pair = (gap: number) => {
    const ground = (e: number, n: number) => (e <= 0 ? (n < gap / 2 ? 100 : 100.3) : e >= 200 ? 98 : 110);
    const footway = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
    const cycleway = road("w2", [[0, gap], [200, gap]], { tunnel: true, layer: -1, kind: "cycleway", width: 4 });
    const outs = [road("w3", [[-20, 0], [0, 0]]), road("w4", [[200, 0], [220, 0]]), road("w5", [[-20, gap], [0, gap]]), road("w6", [[200, gap], [220, gap]])];
    solveTunnels(features([footway, cycleway, ...outs]), ground);
    return [defined(footway.floor), defined(cycleway.floor)];
  };
  // their rooms reach 2.25 m and 3 m to either side: one hall
  const [footway, cycleway] = pair(3.5);
  assert.deepEqual(round(cycleway), round(footway));
  assert.deepEqual([round(footway)?.[0], round(footway)?.at(-1)], [100, 98]);
  const [, apart] = pair(20);
  assert.equal(round(apart)?.[0], 100.3);
});

test("tunnels side by side on different storeys keep their own floors, wherever along them their points are", () => {
  const apart = (shiftM: number, storeys: [number, number]) => {
    const upper = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
    const lower = road("w2", [[shiftM, 3], [200 + shiftM, 3]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
    const levels = new Map([[upper, [storeys[0]]], [lower, [storeys[1]]]]);
    const known: KnownFloor[] = [{ p: [100, 0], floor: 100, name: "w1" }, { p: [100 + shiftM, 3], floor: 96, name: "w2" }];
    solveTunnels(features([upper, lower]), () => 110, levels, () => false, known);
    const pastMiddle = ([e]: Point) => e >= 140;
    return Math.abs(floorWhere(upper, pastMiddle) - floorWhere(lower, pastMiddle));
  };
  assert.ok(apart(4, [-1, -1]) < 1);
  assert.deepEqual([apart(4, [-1, -2]), apart(0, [-1, -2])].map((m) => m > 3), [true, true]);
});

test("a hall makes no two points of one way one:beside one point of another, a way's points keep their own floors", () => {
  const footway = road("w1", [[0, 0], [79.55, 0], [80.45, 0], [160, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const cycleway = road("w2", [[80, 3], [160, 3]], { tunnel: true, layer: -1, kind: "cycleway", width: 3 });
  const outs = [road("w3", [[-20, 0], [0, 0]]), road("w4", [[160, 0], [180, 0]]), road("w5", [[160, 3], [180, 3]])];
  const known: KnownFloor[] = [
    { p: [79.55, 0], floor: 100, name: "w1" },
    { p: [80.45, 0], floor: 99, name: "w1" },
  ];
  solveTunnels(features([footway, cycleway, ...outs]), (e) => (e <= 0 || e >= 160 ? 100 : 110), new Map(), () => false, known);
  const at = (e: number) => floorWhere(footway, (p) => p[0] === e && p[1] === 0);
  assert.deepEqual([at(79.55), at(80.45)], [100, 99]);
});

test("a tunnel of two ways, one going on from the other, gets the floors it gets as one way: they are not side by side", () => {
  const ground = (e: number) => 100 + Math.min(Math.max(e, 0), 200) / 20;
  const floors = (lines: Point[][]) => {
    const ways = lines.map((line, i) => road(`w${i + 1}`, line, { kind: "trunk", width: 10, tunnel: true, layer: -1 }));
    solveTunnels(features([road("w8", [[-20, 0], [0, 0]]), ...ways, road("w9", [[200, 0], [220, 0]])]), ground);
    return round(ways.flatMap((way, i) => defined(way.floor).slice(i > 0 ? 1 : 0)));
  };
  assert.deepEqual(floors([[[0, 0], [100, 0]], [[100, 0], [200, 0]]]), floors([[[0, 0], [100, 0], [200, 0]]]));
});

test("stairs' feet in one hall have its floor, their stairs rising from it", () => {
  const pair = (gap: number): [footway: number[], cycleway: number[]] => {
    const ground = (e: number, n: number) => (e <= 0 ? (n < gap / 2 ? 100 : 100.3) : 106);
    const footway = road("w1", [[0, 0], [60, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
    const cycleway = road("w2", [[0, gap], [60, gap]], { tunnel: true, layer: -1, kind: "cycleway", width: 4 });
    const stairs = [road("w3", [[60, 0], [60, -15]], { kind: "steps", width: 2 }), road("w4", [[60, gap], [60, gap + 15]], { kind: "steps", width: 2 })];
    const outs = [road("w5", [[-20, 0], [0, 0]]), road("w6", [[-20, gap], [0, gap]])];
    solveTunnels(features([footway, cycleway, ...stairs, ...outs]), ground);
    return [defined(footway.floor), defined(cycleway.floor)];
  };
  const [footway, cycleway] = pair(3.5);
  assert.deepEqual(round(cycleway.slice(1)), round(footway.slice(1)));
  const [, apart] = pair(20);
  assert.ok(Math.abs(firstOf(apart) - 100.3) < 1e-6);
});

test("a trunk link beside the trunk in one hall has its floor, however far apart the ground over them would set them, its portal coming down to it", () => {
  const ground = (e: number, n: number) => (e <= 0 ? (n < 3 ? 100 : 101.2) : e >= 300 ? 100 : n < 3 ? 110 : 108.8);
  const trunk = road("w1", [[0, 0], [300, 0]], { kind: "trunk", width: 7, tunnel: true, layer: -1 });
  const link = road("w2", [[0, 6], [300, 6]], { kind: "trunk_link", width: 5, tunnel: true, layer: -1 });
  const outs = [road("w3", [[-20, 0], [0, 0]]), road("w4", [[300, 0], [320, 0]]), road("w5", [[-20, 6], [0, 6]]), road("w6", [[300, 6], [320, 6]])];
  solveTunnels(features([trunk, link, ...outs]), ground);
  // the link's portal, 1.2 m higher, comes down only as far as the floor's bend needs
  assert.deepEqual(round(link.floor?.slice(1)), round(trunk.floor?.slice(1)));
  const floor = defined(link.floor);
  assert.ok(firstOf(floor) < 101.2 - 0.5 && Math.abs(firstOf(bendsOf(link)).bend) <= 0.1 + 1e-6, `${floor}`);
});

test("a tunnel's floor does not depend on tunnels crossing elsewhere: each group of tunnels that touch goes through the passes on its own", () => {
  const bumps = [3, 3, 5.7, 18.6, 0.2, 17.8];
  const ground = (e: number, n: number) => (n > 500 ? 100 : e <= 0 ? (n > 3.5 ? 97.8 : 96.4) : e >= 60 ? (n > 3.5 ? 102.9 : 97.3) : 100 + itemAt(bumps, Math.min(5, Math.floor(e / 10))));
  const floors = (far: boolean) => {
    const a = road("w1", [[0, 0], [60, 0]], { tunnel: true, layer: -1 });
    const b = road("w2", [[0, 7], [46, 7]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
    const outs = [road("w3", [[-20, 0], [0, 0]]), road("w4", [[60, 0], [80, 0]]), road("w5", [[-20, 7], [0, 7]])];
    const crossing = far
      ? [road("w6", [[0, 1000], [100, 1000]], { tunnel: true, layer: -1 }), road("w7", [[55, 950], [55, 1050]], { tunnel: true, layer: -2 }), road("w8", [[-20, 1000], [0, 1000]]), road("w9", [[100, 1000], [120, 1000]]), road("w10", [[55, 930], [55, 950]]), road("w11", [[55, 1050], [55, 1070]])]
      : [];
    solveTunnels(features([a, b, ...outs, ...crossing]), ground);
    return [a.floor, b.floor].map((floor) => floor?.map((v) => Math.round(v * 100) / 100));
  };
  assert.deepEqual(floors(false), floors(true));
});

test("a ramp down from a portal in a building goes down as the cover eases in under the house, as from a portal in the open", () => {
  const floors = (building: "over the ramp" | "around the portal" | "none") => {
    const ramp = road("w1", [[0, 0], [25, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
    const corridor = road("w2", [[25, 0], [25, 20]], { kind: "corridor", width: 3, tunnel: true, layer: -1 });
    const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp, corridor]);
    const outer: Point[] = building === "over the ramp" ? [[0, -10], [30, -10], [30, 30], [0, 30]] : [[-3, -3], [3, -3], [3, 3], [-3, 3]];
    if (building !== "none") {
      map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer, holes: [] } });
    }
    const { basements } = solveTunnels(map, () => 100);
    const floor = defined(ramp.floor);
    return { grades: pairsOf(ramp.line).map(([[e], [next]], i) => (itemAt(floor, i) - itemAt(floor, i + 1)) / (next - e)), basements: basements.map((w) => w.osm) };
  };
  const steady = floors("over the ramp");
  const depth = easedDepth(COVER_M + ROOF_THICKNESS_M + CAR_PARK_CLEARANCE_M, 25);
  assert.ok(Math.abs(steady.grades.reduce((sum, g) => sum + g * (25 / steady.grades.length), 0) - depth) < 0.01);
  assert.deepEqual(steady.basements, ["w1", "w2"]);
  const open = floors("none");
  assert.ok(Math.abs(open.grades.reduce((sum, g) => sum + g * (25 / open.grades.length), 0) - easedDepth(COVER_M + ROOF_THICKNESS_M + BORED_TUNNEL_CLEARANCE_M.vehicles, 25)) < 0.01);
  assert.deepEqual(open.basements, []);
  assert.deepEqual(floors("around the portal"), open);
});

test("the cover over a ramp from a portal in a building eases in beside another tunnel's end too", () => {
  const ramp = road("w1", [[0, 0], [30, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const beside = road("w2", [[5, 5], [35, 5]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), beside, ramp]);
  map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[0, -10], [50, -10], [50, 15], [0, 15]], holes: [] } });
  const { conflicts } = solveTunnels(map, () => 100);
  assert.ok(ramp.line.some(([e]) => e === 5));
  assert.deepEqual(conflicts.filter(({ way }) => way === "w1"), []);
});

test("a ramp in through a house's front at a point of its outline, the front going on straight past it, opens it on both sides", () => {
  const house: Building = { osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[-6, 0], [0, 0], [6, 0], [6, 30], [-6, 30]], holes: [] } };
  const approach = road("w2", [[0, -10], [0, 0]], { kind: "service", width: 4 });
  const ramp = road("w1", [[0, 0], [0, 25]], { kind: "service", width: 4, tunnel: true, layer: -1, floor: [100, 95] });
  openPortals([house], [ramp], [ramp, approach], () => 100);
  const front = defined(house.passages).filter((o) => o.from[1] === 0 && o.to[1] === 0);
  const width = front.reduce((sum, o) => sum + Math.abs(o.to[0] - o.from[0]), 0);
  assert.ok(width >= 4 + 2 * 1 - 1e-6, `${JSON.stringify(front)}: as wide as the room`);
});

test("a ramp down into a basement opens the walls it crosses with its room over their lowest ground, from its floor there", () => {
  const house = (): Building => ({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[0, 0], [20, 0], [20, 30], [0, 30]], holes: [] } });
  const approach = road("w2", [[-10, -10], [0, 0]], { kind: "service", width: 4 });
  const ground = () => 100;
  const shallow = house();
  const ramp = road("w1", [[0, 0], [25, 25]], { kind: "service", width: 4, tunnel: true, layer: -1, floor: [100, 95] });
  assert.equal(openPortals([shallow], [ramp], [ramp, approach], ground) > 0, true);
  const openings = defined(shallow.passages);
  const at = (o: (typeof openings)[number]) => [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2];
  const portal = openings.filter((o) => Math.hypot(...at(o)) < 4);
  const east = openings.filter((o) => o.from[0] === 20 && o.to[0] === 20);
  assert.ok(portal.length > 0 && east.length > 0);
  assert.equal(portal.length + east.length, openings.length);
  for (const o of portal) {
    assert.ok(Math.abs((o.ground ?? 0) - 100) < 0.3, `${o.ground}`);
  }
  for (const o of east) {
    assert.ok(Math.abs((o.ground ?? 0) - 96) < 0.2, `${o.ground}`);
  }
  for (const o of openings) {
    assert.equal(o.height, roomHeight(ramp));
  }
  assert.equal(shallow.passageRooms, undefined);
  const deep = house();
  const steep = road("w1", [[0, 0], [25, 25]], { kind: "service", width: 4, tunnel: true, layer: -1, floor: [100, 85] });
  openPortals([deep], [steep], [steep, approach], ground);
  assert.ok(defined(deep.passages).every((o) => Math.hypot(...at(o)) < 4));
  const notched: Building = { ...house(), polygon: { outer: [[0, 0], [3, 0], [3, -1], [20, -1], [20, 30], [0, 30]], holes: [] } };
  openPortals([notched], [ramp], [ramp, approach], ground);
  const ends = defined(notched.passages).flatMap((o) => [o.from, o.to]);
  assert.ok(ends.some(([e, n]) => e === 3 && n === 0), `${JSON.stringify(ends)} reach the corner at (3, 0)`);
  assert.ok(!ends.some(([e, n]) => e === 0 && n === 30), "the long west wall stays");
  const closed = house();
  const noFloor = road("w5", [[0, 0], [25, 25]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const inside = road("w6", [[5, 5], [15, 15]], { kind: "corridor", width: 3, tunnel: true, layer: -1, floor: [95, 95] });
  assert.equal(openPortals([closed], [noFloor, inside], [noFloor, inside, approach], ground), 0);
  assert.equal(closed.passages, undefined);
});

test("from a portal in a building the floor eases in only under it: beyond its walls the cover is the open ground's, missed as far as the floor cannot bend down to it", () => {
  const floors = (inHouse: boolean) => {
    const ramp = road("w1", [[0, 0], [40, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
    const corridor = road("w2", [[40, 0], [40, 20]], { kind: "corridor", width: 3, tunnel: true, layer: -1 });
    const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp, corridor]);
    if (inHouse) {
      map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[-3, -10], [12, -10], [12, 10], [-3, 10]], holes: [] } });
    }
    const { conflicts } = solveTunnels(map, () => 100);
    return { ramp, floor: defined(ramp.floor), conflicts };
  };
  const { ramp, floor, conflicts } = floors(true);
  const short = conflicts.find((c) => c.way === "w1" && c.bound === "cover");
  assert.ok(short && short.at[0] > 12, JSON.stringify(conflicts));
  ramp.line.forEach(([e], i) => {
    if (e > 12) {
      assert.ok(itemAt(floor, i) + roomHeight(ramp) + ROOF_THICKNESS_M + COVER_M <= 100 + (short?.by ?? 0) + 1e-6, `at ${e} the floor ${floor[i]}`);
    }
  });
  const open = floors(false);
  const at20 = floorWhere(open.ramp, ([e]) => e >= 20);
  assert.ok(100 - at20 < roomHeight(open.ramp) + ROOF_THICKNESS_M + COVER_M - 0.5, `${at20}`);
});

test("the tunnels going down into a car park under a building get a car park's room, unless a road leads in", () => {
  const house: Building = { osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[-3, -10], [40, -10], [40, 30], [-3, 30]], holes: [] } };
  const map = (kind: string, inHouse: boolean) => {
    const ramp = road("w1", [[0, 0], [25, 0]], { kind, width: 4, tunnel: true, layer: -1 });
    const corridor = road("w2", [[25, 0], [25, 20]], { kind: "corridor", width: 3, tunnel: true, layer: -1 });
    const m = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp, corridor]);
    if (inHouse) {
      m.buildings.push(house);
    }
    solveTunnels(m, () => 100);
    return [ramp, corridor].map(roomHeight);
  };
  assert.deepEqual(map("service", true), [CAR_PARK_CLEARANCE_M, CAR_PARK_CLEARANCE_M]);
  assert.deepEqual(map("residential", true), [BORED_TUNNEL_CLEARANCE_M.vehicles, 3]);
  assert.deepEqual(map("service", false), [BORED_TUNNEL_CLEARANCE_M.vehicles, 3]);
  const twoLaneRampWidth = (inHouse: boolean, widthTagged = false) => {
    const way = road("w1", [[0, 0], [25, 0]], { kind: "service", width: 4, tunnel: true, layer: -1, lanes: 2, ...(widthTagged && { widthTagged: true as const }) });
    const m = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), way]);
    if (inHouse) {
      m.buildings.push(house);
    }
    solveTunnels(m, () => 100);
    return way.width;
  };
  assert.equal(twoLaneRampWidth(true), 6.5);
  assert.equal(twoLaneRampWidth(false), 4);
  assert.equal(twoLaneRampWidth(true, true), 4);
});

test("a basement's ramp opens a wall as wide as its room, and where its room reaches only the wall's footings", () => {
  const house = (): Building => ({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[0, -10], [20, -10], [20, 10], [0, 10]], holes: [] } });
  const approach = road("w2", [[-10, 0], [0, 0]], { kind: "service", width: 4 });
  const east = (floorThere: number) => {
    const b = house();
    const ramp = road("w1", [[0, 0], [30, 0]], { kind: "service", width: 4, tunnel: true, layer: -1, room: CAR_PARK_CLEARANCE_M, floor: [100, 100 - (100 - floorThere) * 1.5] });
    openPortals([b], [ramp], [ramp, approach], () => 100);
    return (b.passages ?? []).filter((o) => o.from[0] === 20 && o.to[0] === 20);
  };
  const footing = east(100 - CAR_PARK_CLEARANCE_M - 0.5);
  assert.equal(footing.length, 1);
  const { from, to } = firstOf(footing);
  assert.ok(Math.abs(Math.abs(to[1] - from[1]) - (4 + 2)) < 0.01, JSON.stringify(footing));
  assert.deepEqual(east(100 - CAR_PARK_CLEARANCE_M - WALL_FOOTING_M - 0.5), []);
});

test("a car park's floors stay at its level under its building, also under low ground beyond its walls: the roof is a lid there, the shortfall told", () => {
  const ramp = road("w1", [[0, 0], [25, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const aisle = road("w2", [[25, 0], [25, 60]], { kind: "service", service: "parking_aisle", width: 5, tunnel: true, layer: -1 });
  const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp, aisle]);
  map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[-3, -10], [40, -10], [40, 30], [-3, 30]], holes: [] } });
  const { conflicts } = solveTunnels(map, (_, n) => (n > 36 ? 96 : 100));
  const level = 100 - (COVER_M + ROOF_THICKNESS_M + CAR_PARK_CLEARANCE_M);
  assert.ok(Math.min(...defined(aisle.floor)) >= level - 1e-6, `${aisle.floor}`);
  const short = conflicts.find((c) => c.way === "w2" && c.bound === "cover");
  assert.ok(short && short.at[1] > 36 && Math.abs(short.by - 4) < 0.1, JSON.stringify(conflicts));
});

test("a car park entered from under its building's ground level is at the entrance's height", () => {
  const ramp = road("w1", [[0, 0], [80, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp]);
  map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[0, -10], [90, -10], [90, 10], [0, 10]], holes: [] } });
  const { conflicts } = solveTunnels(map, (e) => (e < 0 ? 94 : 100));
  assert.deepEqual(round(ramp.floor), ramp.line.map(() => 94));
  assert.deepEqual(conflicts, []);
});

test("a car park with a known floor under its level gets its floors", () => {
  const ramp = road("w1", [[0, 0], [40, 0]], { kind: "service", width: 4, tunnel: true, layer: -1 });
  const map = features([road("w3", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), ramp]);
  map.buildings.push({ osm: "w9", kind: "apartments", part: false, hasParts: false, height: 20, minHeight: 0, polygon: { outer: [[0, -10], [50, -10], [50, 10], [0, 10]], holes: [] } });
  solveTunnels(map, () => 100, new Map(), () => false, [{ p: [40, 0], floor: 90 }]);
  assert.equal(defined(ramp.floor).at(-1), 90);
});

test("a portal stays at its height: a hollow too near it for the floor to bend down to it leaves the roof a lid, the shortfall told", () => {
  const ground = (e: number) => (e <= 0 || e >= 200 ? 100 : e >= 18 && e <= 22 ? 95 : 106);
  const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
  const { conflicts } = solveTunnels(features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])]), ground);
  const floor = defined(tunnel.floor);
  assert.deepEqual([floor[0], floor.at(-1)], [100, 100]);
  for (const { at, bend } of bendsOf(tunnel)) {
    assert.ok(Math.abs(bend) <= 0.1 + 1e-6, `bend at ${at}`);
  }
  const short = conflicts.filter((c) => c.way === "w1" && c.bound === "cover");
  assert.ok(short.length > 0 && short.every((c) => c.at[0] >= 10 && c.at[0] <= 30), JSON.stringify(conflicts));
});

test("a way's floor bends no more than MAX_BEND_M through a junction too, where a branch to a lower portal pulls it down", () => {
  const trunk = road("w1", [[0, 0], [200, 0], [400, 0]], { tunnel: true, layer: -2 });
  const branch = road("w2", [[200, 0], [200, 100]], { tunnel: true, layer: -2 });
  const portal = (osm: string, p: Point, h: number) => ({ way: road(osm, [[p[0] - 1, p[1] + 1], p]), p, h });
  const portals = [portal("w4", [0, 0], 100), portal("w5", [400, 0], 100), portal("w6", [200, 100], 94)];
  const at = (e: number, n: number) => portals.find(({ p }) => Math.hypot(p[0] - e, p[1] - n) < 2)?.h ?? 130;
  solveTunnels(features([trunk, branch, ...portals.map((p) => p.way)]), at);
  const junction = floorWhere(trunk, ([e]) => e === 200);
  assert.ok(junction < 99, `${junction}`);
  for (const { at, bend } of bendsOf(trunk)) {
    assert.ok(Math.abs(bend) <= 0.1 + 1e-6, `bend ${bend} at ${at}`);
  }
});

test("at a junction a branch keeps the floor of the way running through it as far as their rooms overlap, which keeps its grade", () => {
  const main = road("w1", [[0, 0], [100, 0], [200, 0]], { tunnel: true, layer: -2 });
  const branch = road("w2", [[100, 0], [100, -100]], { tunnel: true, layer: -2, kind: "footway", width: 2.5 });
  const portal = (osm: string, p: Point, h: number) => ({ way: road(osm, [[p[0] - 1, p[1] - 1], p]), p, h });
  const portals = [portal("w4", [0, 0], 100), portal("w5", [200, 0], 92), portal("w6", [100, -100], 96)];
  const at = (e: number, n: number) => portals.find(({ p }) => Math.hypot(p[0] - e, p[1] - n) < 2)?.h ?? 130;
  solveTunnels(features([main, branch, ...portals.map((p) => p.way)]), at);
  const floorAt = (e: number) => floorWhere(main, ([x]) => x === e);
  const [before, junction, after] = [floorAt(90), floorAt(100), floorAt(110)];
  assert.ok(Math.abs(junction - (before + after) / 2) < 0.1, `${[before, junction, after]}`);
  const edge = branch.line.findIndex(([, n]) => n < 0 && n > -10);
  assert.ok(edge > 0 && Math.abs(itemAt(defined(branch.floor), edge) - junction) < 1e-6, `${branch.line[edge]} ${branch.floor}`);
});

test("where no way runs through a junction, its two ways most in line do, and the third keeps their floor as a branch", () => {
  const west = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -2 });
  const east = road("w7", [[100, 0], [200, 0]], { tunnel: true, layer: -2 });
  const branch = road("w2", [[100, 0], [100, -100]], { tunnel: true, layer: -2, kind: "footway", width: 2.5 });
  const portal = (osm: string, p: Point, h: number) => ({ way: road(osm, [[p[0] - 1, p[1] - 1], p]), p, h });
  const portals = [portal("w4", [0, 0], 100), portal("w5", [200, 0], 92), portal("w6", [100, -100], 96)];
  const at = (e: number, n: number) => portals.find(({ p }) => Math.hypot(p[0] - e, p[1] - n) < 2)?.h ?? 130;
  solveTunnels(features([branch, west, east, ...portals.map((p) => p.way)]), at);
  const junction = floorWhere(west, ([e]) => e === 100);
  const edge = branch.line.findIndex(([, n]) => n < 0 && n > -10);
  assert.ok(edge > 0 && Math.abs(itemAt(defined(branch.floor), edge) - junction) < 1e-6, `${branch.line[edge]} ${branch.floor}`);
  assert.ok(Math.abs(junction - (floorWhere(west, ([e]) => e === 90) + floorWhere(east, ([e]) => e === 110)) / 2) < 0.1);
});

test("a known floor holds the tunnel's point nearest it, deeper or shallower than the ground asks, the floor around graded to it", () => {
  const floors = (known: { p: Point; floor: number }[]) => {
    const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
    const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])]);
    const result = solveTunnels(map, () => 100, new Map(), () => false, known);
    return { floor: defined(tunnel.floor), line: tunnel.line, known: result.known };
  };
  const plain = floors([]);
  const middle = plain.line.findIndex(([e]) => e === 100);
  const deepest = itemAt(plain.floor, middle) - 20;
  const deep = floors([{ p: [100, 2], floor: deepest }]);
  assert.equal(deep.known, 1);
  assert.equal(deep.floor[middle], deepest);
  const places = deep.line.map(([e], i) => ({ e, f: itemAt(deep.floor, i), plain: itemAt(plain.floor, i) }));
  for (const { e, f, plain: highest } of places) {
    assert.ok(f >= deepest - 1e-9 && f <= highest + 1e-9, `${f} at ${e}`);
  }
  for (const [before, { e, f }] of pairsOf(places)) {
    const grade = Math.abs(f - before.f) / (e - before.e);
    // nearer the portals the floor comes down as the cover eases in
    assert.ok(grade <= 0.07 + 1e-9 || e <= 30 || e >= 170, `${grade} at ${e}`);
  }
  const shallow = floors([{ p: [100, 0], floor: 98 }]);
  assert.equal(shallow.floor[middle], 98);
  const tooFar: Point = [100, 20];
  assert.equal(floors([{ p: tooFar, floor: 50 }]).known, 0);
});

test("a known floor with the tunnel's name holds that tunnel's point, not another tunnel's passing nearer", () => {
  const floorAt100 = (name?: string) => {
    const main = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2, name: "Main" });
    const service = road("w4", [[100.5, -30], [100.5, 30]], { kind: "service", width: 4, tunnel: true, layer: -1 });
    const map = features([road("w2", [[-50, 0], [0, 0]]), main, road("w3", [[200, 0], [250, 0]]), road("w5", [[100.5, -80], [100.5, -30]]), service, road("w6", [[100.5, 30], [100.5, 80]])]);
    solveTunnels(map, () => 100, new Map(), () => false, [{ p: [100.6, 0.5], floor: 80, ...(name !== undefined && { name }) }]);
    return defined(main.floor)[main.line.findIndex(([e]) => e === 100)];
  };
  assert.notEqual(floorAt100(), 80);
  assert.equal(floorAt100("Main"), 80);
  assert.equal(floorAt100("w1"), 80);
});

test("between two known floors of a tunnel's name, and on to its portals, the floor runs straight, past a junction too", () => {
  const west = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -2, name: "Main" });
  const east = road("w9", [[100, 0], [200, 0]], { tunnel: true, layer: -2, name: "Main" });
  const branch = road("w7", [[100, 0], [100, -60]], { kind: "trunk_link", width: 6, tunnel: true, layer: -2 });
  const map = features([road("w2", [[-50, 0], [0, 0]]), west, east, road("w3", [[200, 0], [250, 0]]), branch, road("w8", [[100, -60], [100, -110]])]);
  solveTunnels(map, () => 100, new Map(), () => false, [
    { p: [50, 0], floor: 80, name: "Main" },
    { p: [150, 0], floor: 84, name: "Main" },
  ]);
  const line = [...west.line, ...east.line.slice(1)];
  const floor = [...defined(west.floor), ...defined(east.floor).slice(1)];
  const [first, last] = [firstOf(floor), lastOf(floor)];
  line.forEach(([e], i) => {
    const straight = e <= 50 ? first + ((80 - first) * e) / 50 : e <= 150 ? 80 + (4 * (e - 50)) / 100 : 84 + ((last - 84) * (e - 150)) / 50;
    assert.ok(Math.abs(itemAt(floor, i) - straight) < 1e-6, `${floor[i]} at ${e}`);
  });
});

const through = (extra: Partial<Road> = {}) => {
  const tunnel = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2, ...extra });
  return { tunnel, ways: [road("w2", [[-50, 0], [0, 0]]), tunnel, road("w3", [[200, 0], [250, 0]])] };
};
const midFloor = (way: Road) => floorWhere(way, ([e]) => e === 100);
const fullDepthM = COVER_M + ROOF_THICKNESS_M + BORED_TUNNEL_CLEARANCE_M.vehicles;

test("a floor eases down from a portal to its full depth without a step, no steeper than a road tunnel", () => {
  for (const depth of [2, fullDepthM, 12]) {
    const at = Array.from({ length: 8000 }, (_, i) => easedDepth(depth, i / 20));
    assert.equal(firstOf(at), 0);
    assert.ok(Math.abs(lastOf(at) - depth) < 1e-9);
    assert.ok(easedDepth(depth, 1) < 0.02);
    for (const [a, b] of pairsOf(at)) {
      assert.ok(b >= a - 1e-9 && b - a <= 0.07 * 0.05 + 1e-9, `${a} then ${b} of ${depth}`);
    }
  }
});

test("a tunnel goes under the floor of a cut over it, not of a cut below it or beside it", () => {
  const under = (cut: Partial<Road>, south = -30) => {
    const { tunnel, ways } = through();
    const inCut = road("w4", [[100, south], [100, south + 60]], { layer: -1, lid: [100, 100], floor: [90, 90], ...cut });
    solveTunnels(features([...ways, inCut]), () => 100);
    return midFloor(tunnel);
  };
  assert.ok(under({}) <= 90 - (fullDepthM - COVER_M) + 1e-6, `${under({})}`);
  for (const floor of [under({ layer: -3 }), under({}, 30)]) {
    assert.ok(floor > 100 - fullDepthM - 0.1, `${floor}`);
  }
});

test("of two tunnels crossing, the one on the lower layer goes under, whichever comes first", () => {
  const lower = road("w1", [[0, 0], [200, 0]], { tunnel: true, layer: -2 });
  const upper = road("w2", [[105, -100], [105, 100]], { tunnel: true, layer: -1 });
  const outs = [road("w3", [[-50, 0], [0, 0]]), road("w4", [[200, 0], [250, 0]]), road("w5", [[105, -150], [105, -100]]), road("w6", [[105, 100], [105, 150]])];
  solveTunnels(features([upper, lower, ...outs]), () => 100);
  const upperM = floorWhere(upper, ([, n]) => n === 0);
  assert.ok(upperM > 100 - fullDepthM - 0.1, `the upper at ${upperM}`);
  assert.ok(midFloor(lower) <= upperM - fullDepthM + COVER_M + 1e-6, `the lower at ${midFloor(lower)}`);
});

test("only water takes a tunnel deeper, not another area or water that only its box reaches", () => {
  const floorsWith = (areas: MapFeatures["areas"]) => {
    const { tunnel, ways } = through();
    solveTunnels({ ...features(ways), areas }, () => 100);
    return round(tunnel.floor);
  };
  const dry = floorsWith([
    { osm: "w4", kind: "grass", polygon: { outer: box(60, -50, 140, 50), holes: [] } },
    { osm: "w5", kind: "water", polygon: { outer: [[20, -50], [300, -50], [300, 50], [290, 50], [290, -40], [20, -40]], holes: [] } },
  ]);
  assert.deepEqual(dry, floorsWith([]));
});

const house = (outer: Point[], extra: Partial<Building> = {}): Building =>
  ({ osm: "w9", kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra });
const box = (west: number, south: number, east: number, north: number): Point[] => [[west, south], [east, south], [east, north], [west, north]];

test("a tunnel passing under a building goes under its footings, at its lowest ground", () => {
  const floorUnder = (building: Building, extra: Partial<Road> = {}) => {
    const { tunnel, ways } = through(extra);
    const map = features(ways);
    map.buildings.push(building);
    solveTunnels(map, (_, n) => (n < -20 ? 94 : 100));
    return midFloor(tunnel);
  };
  const underFootingsM = 94 - WALL_FOOTING_M - (fullDepthM - COVER_M);
  const outer = box(80, -30, 120, 10);
  assert.ok(Math.abs(floorUnder(house(outer)) - underFootingsM) < 0.5, `${floorUnder(house(outer))}`);
  assert.ok(floorUnder(house(box(80, -30, 120, -4))) <= underFootingsM + 0.5);
  const notOnIt = [
    floorUnder(house(box(80, -30, 120, -9))),
    floorUnder(house(outer, { shelter: "roof" })),
    floorUnder(house(outer, { minHeight: 3 })),
    floorUnder(house(outer, { hasParts: true })),
    floorUnder(house(outer), { kind: "service", service: "parking_aisle" }),
  ];
  for (const floor of notOnIt) {
    assert.ok(floor > underFootingsM + 2, `${floor}`);
  }
});

test("a tunnel ending at a building goes into it, not under its footings", () => {
  const tunnel = road("w1", [[0, 0], [100, 0]], { tunnel: true, layer: -1 });
  const map = features([road("w2", [[-50, 0], [0, 0]]), tunnel]);
  map.buildings.push(house(box(90, -30, 130, 10)));
  solveTunnels(map, (_, n) => (n < -20 ? 94 : 100));
  assert.ok(lastOf(defined(tunnel.floor)) > 94 - WALL_FOOTING_M - 1, `${tunnel.floor}`);
});

test("a house over a tunnel's portal makes no covered cut of it", () => {
  const tunnel = road("w1", [[0, 0], [20, 0]], { tunnel: true, layer: -1, kind: "service", width: 4 });
  const footway = road("w3", [[-5, -4], [25, -4]], { kind: "footway", width: 2.5 });
  const map = features([road("w2", [[-20, 0], [0, 0]], { kind: "service", width: 4 }), tunnel, footway]);
  map.buildings.push(house(box(0, -3, 20, 3)));
  solveTunnels(map, () => 100);
  assert.ok(Math.max(...defined(tunnel.floor)) < 99, `${tunnel.floor}`);
});

test("a tunnel goes deep enough under the ground of a way over it, not of one on a bridge, no higher up or joined to it", () => {
  const beside = (extra: Partial<Road>, line: Point[] = [[60, 11], [140, 11]]) => {
    const { tunnel, ways } = through({ layer: -1 });
    solveTunnels(features([...ways, road("w4", line, { width: 16, ...extra })]), (_, n) => (n > 10 ? 95 : 100));
    return midFloor(tunnel);
  };
  const levelM = 100 - fullDepthM;
  assert.ok(beside({}) < levelM - 4, `${beside({})}`);
  for (const floor of [beside({ bridge: true }), beside({ layer: -1 }), beside({}, [[100, 0], [100, 11], [140, 11]])]) {
    assert.ok(floor > levelM - 0.2, `${floor}`);
  }
});

test("a known floor deeper than the grade reaches from a portal takes the portal down with it", () => {
  const { tunnel, ways } = through();
  solveTunnels(features(ways), () => 100, new Map(), () => false, [{ p: [50, 0], floor: 80 }]);
  assert.ok(firstOf(defined(tunnel.floor)) <= 80 + 0.07 * 50 + 1e-6, `${tunnel.floor}`);
  assert.ok(lastOf(defined(tunnel.floor)) <= 80 + 0.07 * 150 + 1e-6, `${tunnel.floor}`);
});

test("a tunnel going on past the end of one beside it is not held at that end's floor", () => {
  const long = road("w1", [[0, 0], [300, 0]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const short = road("w4", [[0, 3], [100, 3]], { tunnel: true, layer: -1, kind: "footway", width: 2.5 });
  const ways = [long, short, road("w2", [[-50, 0], [0, 0]]), road("w3", [[300, 0], [350, 0]]), road("w5", [[-50, 3], [0, 3]]), road("w6", [[100, 3], [150, 3]])];
  solveTunnels(features(ways), () => 110, new Map(), () => false, [{ p: [100, 3], floor: 105 }, { p: [200, 0], floor: 95 }]);
  assert.ok(floorWhere(long, ([e]) => e === 150) < 101, `${long.floor}`);
});
