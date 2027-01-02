import assert from "node:assert/strict";
import { test } from "node:test";
import { cellRandom, mergeTrees, moveTreesOffWays, plantForests } from "./forests.ts";
import { pointInPolygon, type Point } from "./geometry.ts";
import type { Area, MapFeatures, Road, Tree } from "./osm.ts";

const EVERYWHERE = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };

const tree = (e: number, n: number, kind: Tree["kind"] = "broadleaved"): Tree => ({ point: [e, n], kind, height: 10 });

function square(e: number, n: number, size: number): Point[] {
  return [[e, n], [e + size, n], [e + size, n + size], [e, n + size]];
}

function wood(e: number, n: number, size: number, cover: Area["cover"] = "trees"): Area {
  return { osm: `w${e}`, kind: "forest", cover, polygon: { outer: square(e, n, size), holes: [] } };
}

function features(extra: Partial<MapFeatures>): MapFeatures {
  return { roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [], ...extra };
}

test("mergeTrees keeps OSM trees only away from register trees, which take the denotation of those at them", () => {
  const merged = mergeTrees([tree(0, 0), tree(20, 0)], [{ ...tree(1, 1, "conifer"), denotation: "avenue" }, { ...tree(10, 0, "conifer"), denotation: "urban" }]);
  assert.deepEqual(merged.map((t) => [t.point, t.denotation]), [[[0, 0], "avenue"], [[20, 0], undefined], [[10, 0], "urban"]]);
});

test("cellRandom is the same for the same cell and spread over 0 .. 1", () => {
  assert.equal(cellRandom(3, -7, 1), cellRandom(3, -7, 1));
  const values = Array.from({ length: 1000 }, (_, k) => cellRandom(k % 40, Math.floor(k / 40), 2));
  assert.ok(values.every((v) => v >= 0 && v < 1));
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  assert.ok(Math.abs(mean - 0.5) < 0.05, `mean ${mean}`);
});

test("plantForests fills woods sparsely, the same way every time and where the map ends in the middle, only inside the area", () => {
  const first = features({ areas: [wood(0, 0, 90)] });
  const count = plantForests(first, EVERYWHERE);
  assert.ok(count > 50 && count <= 100, `${count} trees`);
  assert.equal(first.trees.length, count);
  assert.ok(first.trees.every(({ point: [e, n] }) => e > 0 && e < 90 && n > 0 && n < 90));
  assert.ok(first.trees.every((t) => t.kind === "conifer" || t.genus === "betula"));
  const again = features({ areas: [wood(0, 0, 90)] });
  plantForests(again, EVERYWHERE);
  assert.deepEqual(again.trees, first.trees);
  const half = features({ areas: [wood(0, 0, 90)] });
  plantForests(half, { minX: 0, minY: 0, maxX: 45, maxY: 90 });
  const west = first.trees.filter((t) => t.point[0] < 45);
  assert.deepEqual(half.trees.filter((t) => t.point[0] < 45), west);
  assert.ok(half.trees.length < west.length + 12);
});

test("plantForests plants conifers alone in needleleaved woods and broadleaved trees alone in broadleaved ones, at mixed woods' places", () => {
  const planted = (leafType?: Area["leafType"]) => {
    const map = features({ areas: [{ ...wood(0, 0, 90), ...(leafType && { leafType }) }] });
    plantForests(map, EVERYWHERE);
    return map.trees;
  };
  const mixed = planted();
  const needleleaved = planted("needleleaved");
  const broadleaved = planted("broadleaved");
  assert.ok(needleleaved.every((t) => t.kind === "conifer"));
  assert.ok(broadleaved.every((t) => t.kind === "broadleaved"));
  assert.ok(broadleaved.some((t) => t.genus === "betula") && broadleaved.some((t) => t.genus === undefined));
  assert.deepEqual(needleleaved.map((t) => t.point), mixed.map((t) => t.point));
  assert.deepEqual(broadleaved.map((t) => t.point), mixed.map((t) => t.point));
});

test("plantForests keeps off roads, buildings, water and existing trees", () => {
  const road = { osm: "w1", kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line: [[0, 45], [90, 45]] satisfies Point[] };
  const building = {
    osm: "w2",
    kind: "house",
    part: false,
    hasParts: false,
    height: 6,
    minHeight: 0,
    polygon: { outer: square(10, 10, 20), holes: [] },
  };
  const lake: Area = { osm: "w3", kind: "water", polygon: { outer: square(60, 60, 20), holes: [] } };
  const existing = tree(70, 20);
  const map = features({ roads: [road], buildings: [building], areas: [wood(0, 0, 90), lake], trees: [existing] });
  plantForests(map, EVERYWHERE);
  const planted = map.trees.slice(1);
  assert.ok(planted.length > 30);
  for (const { point: [e, n] } of planted) {
    assert.ok(Math.abs(n - 45) >= 4.5, `on the road at ${e}, ${n}`);
    assert.ok(!(e > 8 && e < 32 && n > 8 && n < 32), `in the building at ${e}, ${n}`);
    assert.ok(!(e > 60 && e < 80 && n > 60 && n < 80), `in the lake at ${e}, ${n}`);
    assert.ok(Math.hypot(e - 70, n - 20) >= 2.5, `on the tree at ${e}, ${n}`);
  }
});

test("plantForests keeps off a lake far larger than the area without covering all of it", () => {
  // a grid over all of it would not fit in memory
  const lake: Area = { osm: "r1", kind: "water", polygon: { outer: square(45, -500_000, 1_000_000), holes: [] } };
  const map = features({ areas: [wood(0, 0, 90), lake] });
  plantForests(map, { minX: 0, minY: 0, maxX: 90, maxY: 90 });
  assert.ok(map.trees.length > 20);
  assert.ok(map.trees.every(({ point: [e] }) => e < 45), "a tree in the lake");
});

test("plantForests puts mostly shrubs in scrub, closer together", () => {
  const map = features({ areas: [wood(0, 0, 50, "shrubs")] });
  const count = plantForests(map, EVERYWHERE);
  assert.ok(count > 50, `${count} shrubs`);
  assert.ok(map.trees.filter((t) => t.kind === "shrub").length > count / 2);
  const park: Area = { osm: "w9", kind: "grass", polygon: { outer: square(0, 0, 50), holes: [] } };
  assert.equal(plantForests(features({ areas: [park] }), EVERYWHERE), 0);
});

test("moveTreesOffWays moves a tree standing on a way to beside it, and leaves out one with no room beside", () => {
  const path: Road = { osm: "w1", kind: "footway", width: 2, layer: 0, bridge: false, tunnel: false, line: [[0, 0], [20, 0]] };
  const tunnel: Road = { ...path, osm: "w2", tunnel: true, line: [[0, 10], [20, 10]] };
  const onPath: Tree = { point: [5, 0.4], kind: "broadleaved", height: 10 };
  const beside: Tree = { point: [5, 3], kind: "broadleaved", height: 10 };
  const overTunnel: Tree = { point: [5, 10], kind: "broadleaved", height: 10 };
  const other: Road = { ...path, osm: "w3", line: [[0, -2.2], [20, -2.2]] };
  const squeezed: Tree = { point: [15, -0.8], kind: "broadleaved", height: 10 };
  const trunkOverEdge: Tree = { point: [10, 1.2], kind: "broadleaved", height: 10 };
  const trees = moveTreesOffWays([onPath, beside, overTunnel, squeezed, trunkOverEdge], [path, tunnel, other], []);
  assert.deepEqual(trees.map((t) => t.point), [[5, 1 + 0.5], [5, 3], [5, 10], [10, 1 + 0.5]]);
});

test("mergeTrees gives a denotation to the nearest register tree", () => {
  const merged = mergeTrees([tree(3.9, 0), tree(0.2, 0)], [{ ...tree(0.1, 0), denotation: "avenue" }]);
  assert.deepEqual(merged.map((t) => t.denotation), [undefined, "avenue"]);
});

const way = (line: Point[], extra: Partial<Road> = {}): Road => ({ osm: "w1", kind: "footway", width: 2, layer: 0, bridge: false, tunnel: false, line, ...extra });
const rounded = (trees: Tree[]) => trees.map(({ point }) => point.map((v) => Math.round(v * 100) / 100));

test("a tree on a way running any way moves square off it, one past its end away from the end", () => {
  const slanting = way([[10, 20], [40, 60]]);
  const moved = (e: number, n: number) => rounded(moveTreesOffWays([tree(e, n)], [slanting], []))[0];
  assert.deepEqual(moved(22 - 0.8 * 0.4, 36 + 0.6 * 0.4), [22 - 0.8 * 1.5, 36 + 0.6 * 1.5].map((v) => Math.round(v * 100) / 100));
  assert.deepEqual(moved(22 + 0.8 * 0.4, 36 - 0.6 * 0.4), [23.2, 35.1]);
  assert.deepEqual(moved(22, 36), [20.8, 36.9]);
  assert.deepEqual(moved(9.7, 19.6), [9.1, 18.8]);
});

test("a track's trees move off it, but not a way's over or at a bridge, nor a tree on a structure", () => {
  const track = { osm: "w2", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[0, 0], [20, 0]] satisfies Point[] };
  const [moved] = moveTreesOffWays([tree(5, 0.2)], [], [track]);
  assert.ok(moved && moved.point[1] > 1);
  const bridge = way([[0, 0], [20, 0]], { bridge: true });
  assert.deepEqual(rounded(moveTreesOffWays([tree(5, 0.2)], [bridge], [{ ...track, tunnel: true }])), [[5, 0.2]]);
  assert.deepEqual(rounded(moveTreesOffWays([{ ...tree(5, 0.2), base: 3 }], [way([[0, 0], [20, 0]])], [])), [[5, 0.2]]);
  const alone = [tree(1, 1)];
  assert.equal(moveTreesOffWays(alone, [], []), alone);
  assert.deepEqual(moveTreesOffWays([], [way([[0, 0], [20, 0]])], []), []);
});

test("a tree on two ways moves off the one it is deeper in", () => {
  const street = way([[0, 0], [20, 0]], { width: 8 });
  const path = way([[10, -20], [10, 2]]);
  for (const roads of [[street, path], [path, street]]) {
    assert.deepEqual(rounded(moveTreesOffWays([tree(11, 1)], roads, [])), [[11, 4.5]]);
  }
});

test("woods have their kinds of tree, each of its own height", () => {
  const planted = (leafType?: Area["leafType"]) => {
    const map = features({ areas: [{ ...wood(0, 0, 200), ...(leafType && { leafType }) }] });
    plantForests(map, EVERYWHERE);
    return map.trees;
  };
  const genera = (trees: Tree[]) => [...new Set(trees.map((t) => t.genus))].sort();
  assert.deepEqual(genera(planted()), ["betula", "picea", "pinus"]);
  assert.deepEqual(genera(planted("needleleaved")), ["picea", "pinus"]);
  const heights = planted("needleleaved").map((t) => t.height);
  assert.ok(Math.min(...heights) >= 12 && Math.max(...heights) <= 26);
  assert.ok(Math.max(...heights) - Math.min(...heights) > 10);
});

test("plantForests plants whole cells around the map's part it is asked for, keeping off what is just outside it", () => {
  const within = { minX: 8, minY: 8, maxX: 82, maxY: 82 };
  const planted = (buildings: MapFeatures["buildings"]) => {
    const map = features({ areas: [wood(-100, -100, 300)], buildings });
    plantForests(map, within);
    return map.trees;
  };
  const bare = planted([]);
  assert.ok(bare.every(({ point: [e, n] }) => e > 0 && e < 90 && n > 0 && n < 90));
  const strip = (minX: number, minY: number, maxX: number, maxY: number): Point[] => [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
  for (const outer of [strip(0, 8, 6, 82), strip(84, 8, 90, 82), strip(8, 0, 82, 6), strip(8, 84, 82, 90)]) {
    const inside = ([e, n]: Point) => pointInPolygon([e, n], { outer, holes: [] });
    assert.ok(bare.some((t) => inside(t.point)), `trees about ${outer[0]}`);
    const building = { osm: "w2", kind: "house", part: false, hasParts: false, height: 6, minHeight: 0, polygon: { outer, holes: [] } };
    assert.ok(!planted([building]).some((t) => inside(t.point)), `a tree in the building at ${outer[0]}`);
  }
});

test("plantForests keeps off tracks, but plants over tunnels", () => {
  const line: Point[] = [[0, 45], [90, 45]];
  const track = { osm: "w2", kind: "rail", layer: 0, bridge: false, tunnel: false, line };
  const near = (extra: Partial<MapFeatures>) => {
    const map = features({ areas: [wood(0, 0, 90)], ...extra });
    plantForests(map, EVERYWHERE);
    return map.trees.filter((t) => Math.abs(t.point[1] - 45) < 2.5).length;
  };
  assert.equal(near({ rails: [track] }), 0);
  assert.ok(near({ rails: [{ ...track, tunnel: true }] }) > 0);
  assert.ok(near({ roads: [way(line, { tunnel: true })] }) > 0);
});

test("woods are planted before the scrub inside them", () => {
  const map = features({ areas: [wood(0, 0, 90, "shrubs"), wood(0, 0, 90)] });
  plantForests(map, EVERYWHERE);
  const alone = features({ areas: [wood(0, 0, 90)] });
  plantForests(alone, EVERYWHERE);
  assert.deepEqual(map.trees.slice(0, alone.trees.length), alone.trees);
  assert.ok(map.trees.length > alone.trees.length);
});

test("nothing is planted by a tree already there", () => {
  const first = features({ areas: [wood(0, 0, 90)] });
  plantForests(first, EVERYWHERE);
  const existing = first.trees.map((t) => tree(t.point[0] + 1, t.point[1]));
  const map = features({ areas: [wood(0, 0, 90)], trees: [...existing] });
  plantForests(map, EVERYWHERE);
  assert.ok(map.trees.slice(existing.length).every(({ point }) => existing.every((t) => Math.hypot(point[0] - t.point[0], point[1] - t.point[1]) >= 2.5)));
});
