import assert from "node:assert/strict";
import test from "node:test";
import { cutGroundSteps, Ground, latticed, stepLines, stepReach, tileGroundAt } from "./ground.ts";
import type { Point } from "./geometry.ts";
import type { GroundStep } from "./retainingWalls.ts";
import { BUILDING_WALL_REACH_M } from "./retainingWalls.ts";
import { cutIntoTiles, tileName, type Tile } from "./tiles.ts";
import type { Building } from "./osm.ts";

test("a ground's layers lie over those under them, in their order, and each stays as it was laid", () => {
  const ground = new Ground((e) => e);
  ground.lay("levelled", (below) => (e, n) => (below(e, n) ?? 0) + 1);
  const levelled = ground.at("levelled");
  ground.lay("walls", (below) => (e, n) => (below(e, n) ?? 0) * 2);
  assert.equal(ground.at("model")(3, 0), 3);
  assert.equal(levelled(3, 0), 4);
  assert.equal(ground.at("walls")(3, 0), 8);
  const passedOver = ground.at("bare");
  assert.equal(passedOver(3, 0), 4);
  assert.equal(ground.top(3, 0), 8);
});

test("a ground's layer cannot be laid out of order, nor asked for before it is laid", () => {
  const ground = new Ground(() => 0);
  ground.lay("portals", (below) => below);
  assert.throws(() => ground.lay("walls", (below) => below), /walls layer laid after its portals layer/);
  assert.throws(() => ground.at("buildings"), /buildings layer is not laid yet/);
});

test("latticed is the projection at the lattice's points and continuous across squares", () => {
  const toTm = (e: number, n: number): [number, number] => [e + 1e-4 * n * n, n + 1e-4 * e * e];
  const at = latticed(toTm, 100, 10);
  assert.deepEqual(at(30, 40), toTm(30, 40));
  for (const [e, n] of [
    [100, 55],
    [37, 200],
  ] as const) {
    const [a, b] = [at(e - 1e-9, n - 1e-9), at(e, n)];
    assert.ok(Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6);
  }
});

test("a tile's ground in a cell a step line crosses is the grid's out on the point's side, on the line its left side's", () => {
  const count = 5;
  const risingEastDm = Array.from({ length: count * count }, (_, i) => (i % count) * 10);
  const heights = { step: 2, count, values: risingEastDm };
  const lineNorth: Point[] = [
    [5, 0],
    [5, 8],
  ];
  const ground = tileGroundAt(heights, [lineNorth]);
  const plain = tileGroundAt(heights);
  const reach = stepReach(2);
  assert.equal(ground(5.5, 4), plain(5 + reach, 4));
  assert.equal(ground(4.5, 4), plain(5 - reach, 4));
  assert.equal(ground(5, 4), plain(5 - reach, 4));
  // the lines are to decimeters: a point that near is on it
  assert.equal(ground(5.05, 4), plain(5 - reach, 4));
  const [inUncrossedCell, pastLineEnd]: [Point, Point] = [[3.5, 4], [5.5, 9]];
  assert.equal(ground(...inUncrossedCell), plain(...inUncrossedCell));
  assert.equal(ground(...pastLineEnd), plain(...pastLineEnd));
  // a line on the grid's points has the step smoothed into the cells either side
  const onPoints = tileGroundAt(heights, [[[4, 0], [4, 8]]]);
  assert.equal(onPoints(3.5, 4), plain(4 - reach, 4));
});

const stretch = (wall: string, a: Point, b: Point, low: 1 | -1): GroundStep => ({
  wall,
  a,
  b,
  low,
  foot: 0,
  footOut: 2,
  top: 0,
  topIn: 0,
  shareA: 1,
  shareB: 1,
});

test("the walls' stretches join into lines along their walls, a straight wall's one segment, each with the side a point on it takes on its left", () => {
  const lines = stepLines(
    [stretch("w1", [0, 0], [1, 0], 1), stretch("w1", [1, 0], [2, 0], 1), stretch("w1", [3, 0], [4, 0], 1), stretch("w2", [4, 0], [5, 0], -1)],
    "high",
  );
  assert.deepEqual(lines, [
    [
      [2, 0],
      [0, 0],
    ],
    [
      [4, 0],
      [3, 0],
    ],
    [
      [4, 0],
      [5, 0],
    ],
  ]);
  const buildingWall = stretch("w3", [0, 0], [1, 0], -1);
  assert.deepEqual(stepLines([buildingWall], "low"), [
    [
      [1, 0],
      [0, 0],
    ],
  ]);
});

test("with the walls' lines standing, only the stretches on them join", () => {
  const steps = [stretch("w1", [0, 0], [1, 0], -1), stretch("w1", [1, 0], [2, 0], -1), stretch("w1", [2, 0], [3, 0], -1)];
  const standing: Point[][] = [
    [
      [0, 0],
      [1.2, 0],
    ],
    [
      [2.2, 0],
      [3, 0],
    ],
  ];
  assert.deepEqual(stepLines(steps, "high", standing), [
    [
      [0, 0],
      [1, 0],
    ],
    [
      [2, 0],
      [3, 0],
    ],
  ]);
});

test("a tile gets the pieces of the step lines within reach of it", () => {
  const empty = {
    roads: [],
    rails: [],
    buildings: [],
    areas: [],
    trees: [],
    lamps: [],
    crossings: [],
    signals: [],
    gates: [],
    barriers: [],
    playEquipment: [],
    bridgeDecks: [],
  };
  const tiles = new Map(
    cutIntoTiles(
      empty,
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
      100,
    ).map((tile) => [tileName(tile), tile]),
  );
  const line: Point[] = [
    [10, 50],
    [90, 50],
    [150, 50],
    [150, 99 - BUILDING_WALL_REACH_M],
  ];
  cutGroundSteps(tiles, [line], 100);
  assert.deepEqual(tiles.get("0_0")?.groundSteps, [line.slice(0, 3)]);
  assert.deepEqual(tiles.get("1_0")?.groundSteps, [line.slice(1)]);
  assert.equal(tiles.get("0_1")?.groundSteps, undefined);
});

test("a tile gets the step lines under a building of its own that reaches far past its edge, not those beside it", () => {
  const outer: Point[] = [[20, 40], [190, 40], [190, 60], [20, 60]];
  const longBuilding: Building = { osm: "w1", kind: "yes", part: false, hasParts: false, height: 10, minHeight: 0, polygon: { outer, holes: [] } };
  const tile = (x: number, buildings: Building[]): Tile => ({ x, y: 0, roads: [], rails: [], buildings, areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] });
  const [own, beside] = [tile(0, [longBuilding]), tile(1, [])];
  const [under, farFromBuilding]: [Point[], Point[]] = [[[180, 45], [180, 55]], [[180, 80], [180, 90]]];
  cutGroundSteps(new Map([["0_0", own], ["1_0", beside]]), [under, farFromBuilding], 100);
  assert.deepEqual(own.groundSteps, [under]);
  assert.deepEqual(beside.groundSteps, [under, farFromBuilding]);
});

const planeDm = (columns: number, rows: number, step: number, at: (e: number, n: number) => number) =>
  Array.from({ length: columns * rows }, (_, i) => at((i % columns) * step, Math.floor(i / columns) * step) * 10);
const close = (actual: number, expected: number, what = "") => assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} for ${expected}`);

test("a tile's ground is the grid's between its points, held at its edges beyond them", () => {
  const twisted = { step: 2, count: 3, values: [10, 20, 30, 40, 60, 80, 70, 100, 130] };
  const ground = tileGroundAt(twisted);
  close(ground(0, 0), 1);
  close(ground(1, 1), 3.25);
  close(ground(3, 1), 4.75);
  close(ground(1, 3), 6.75);
  close(ground(4, 4), 13);
  close(ground(-3, 2), 4);
  close(ground(9, 2), 8);
  close(ground(2, -3), 2);
  close(ground(2, 9), 10);
  const oblong = tileGroundAt({ step: 2, count: 0, columns: 4, rows: 2, values: planeDm(4, 2, 2, (e, n) => e + 10 * n) });
  close(oblong(5, 1), 15);
  close(oblong(9, 9), 26);
});

test("a step line running any way has its ground from the point's own side", () => {
  const along = (e: number, n: number) => 0.6 * e + 0.8 * n;
  const across = (e: number, n: number) => 0.6 * n - 0.8 * e;
  const heights = { step: 2, count: 11, values: planeDm(11, 11, 2, (e, n) => across(e, n) + 20) };
  const line: Point[] = [[3, 4], [3, 4], [12, 16]];
  const ground = tileGroundAt(heights, [line]);
  const reach = stepReach(2);
  for (const t of [2, 7.5, 13]) {
    const [e, n] = [3 + 0.6 * t, 4 + 0.8 * t];
    for (const side of [1, -1]) {
      const [pe, pn] = [e - 0.8 * 0.5 * side, n + 0.6 * 0.5 * side];
      close(along(pe, pn), along(e, n), "along");
      close(ground(pe, pn), 20 + side * reach, `${t} ${side}`);
    }
  }
});

test("the nearest of two step lines has the say, up to the grid's edges", () => {
  const heights = { step: 2, count: 5, values: planeDm(5, 5, 2, (e) => e) };
  const north = (e: number): Point[] => [[e, -4], [e, 12]];
  const ground = tileGroundAt(heights, [north(3), north(4.6)]);
  const reach = stepReach(2);
  close(ground(3.5, 4), 3 + reach);
  close(ground(4.4, 4), 4.6 - reach);
  close(tileGroundAt(heights, [north(7.5)])(7.8, 7.8), 8);
  close(tileGroundAt(heights, [north(0.5)])(0.8, 0.2), 0.5 + reach);
  const topEdge = tileGroundAt({ step: 2, count: 5, values: planeDm(5, 5, 2, (_, n) => n) }, [[[0, 7], [8, 7]]]);
  close(topEdge(4, 7.5), 8);
  close(topEdge(4, 6.5), 7 - reach);
});

test("stretches of another wall, or with the other side low, start a line of their own", () => {
  const lines = stepLines([stretch("w1", [0, 0], [1, 0], -1), stretch("w2", [1, 0], [2, 0], -1), stretch("w2", [2, 0], [3, 0], 1)], "high");
  assert.equal(lines.length, 3);
});

test("a building reaching past any side of its tile gets the step lines under it", () => {
  const building = (outer: Point[]): Building => ({ osm: "w1", kind: "yes", part: false, hasParts: false, height: 10, minHeight: 0, polygon: { outer, holes: [] } });
  const empty = { roads: [], rails: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] };
  const reaching: [Point, Point][] = [[[-50, 40], [20, 60]], [[80, 40], [150, 60]], [[40, -50], [60, 20]], [[40, 80], [60, 150]]];
  for (const [[x0, y0], [x1, y1]] of reaching) {
    const tile: Tile = { x: 0, y: 0, ...empty, buildings: [building([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])] };
    const out: Point = [x0 < 0 ? -40 : x1 > 100 ? 140 : 50, y0 < 0 ? -40 : y1 > 100 ? 140 : 50];
    const line: Point[] = [[out[0] - 1, out[1]], [out[0] + 1, out[1]]];
    cutGroundSteps(new Map([["0_0", tile]]), [line], 100);
    assert.deepEqual(tile.groundSteps, [line], `at ${out}`);
  }
});

test("a wall standing at a slant keeps its stretches' line", () => {
  const lines = stepLines([stretch("w1", [10, 20], [13, 24], -1), stretch("w1", [13, 24], [16, 28], -1)], "high", [[[10, 20], [13, 24]]]);
  assert.deepEqual(lines, [[[10, 20], [13, 24]]]);
});
