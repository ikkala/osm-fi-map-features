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
