import assert from "node:assert/strict";
import { test } from "node:test";
import { assignEntrances, guessEntrances, parseEntrances } from "./entrances.ts";
import type { Point } from "./geometry.ts";
import type { Building, Entrance, Road } from "./osm.ts";
import { firstOf } from "./sequences.ts";

function rectangle(x: number, y: number, width: number, depth: number, extra: Partial<Building> = {}): Building {
  const outer: Point[] = [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]];
  return { osm: `w${x}_${y}`, kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

const street = (line: Point[]): Road => ({ osm: "w1", kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line });
const near = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;

test("parseEntrances keeps entrance nodes in meters, without entrance=no", () => {
  const origin = { latitude: 61.5, longitude: 23.7 };
  const entrances = parseEntrances(
    [
      { type: "node", id: 1, lat: 61.5, lon: 23.7, tags: { entrance: "main" } },
      { type: "node", id: 2, lat: 61.5, lon: 23.7, tags: { entrance: "no" } },
      { type: "node", id: 3, lat: 61.5, lon: 23.7, tags: { natural: "tree" } },
    ],
    origin,
  );
  assert.equal(entrances.length, 1);
  const entrance = firstOf(entrances);
  assert.equal(entrance.kind, "main");
  assert.ok(near(entrance.at, [0, 0]));
});

test("parseEntrances keeps an entrance's staircase letter and its own house number", () => {
  const entrances = parseEntrances(
    [
      { type: "node", id: 1, lat: 61.5, lon: 23.7, tags: { entrance: "staircase", ref: "A" } },
      { type: "node", id: 2, lat: 61.5, lon: 23.7, tags: { entrance: "main", "addr:housenumber": "5 b", ref: " " } },
    ],
    { latitude: 61.5, longitude: 23.7 },
  );
  assert.deepEqual(entrances.map(({ kind, ref, housenumber }) => ({ kind, ref, housenumber })), [
    { kind: "staircase", ref: "A", housenumber: undefined },
    { kind: "main", ref: undefined, housenumber: "5 b" },
  ]);
});

test("assignEntrances puts entrances on the outlines they are on", () => {
  const a = rectangle(0, 0, 10, 10);
  const b = rectangle(10, 0, 10, 10);
  const onSharedWall: Entrance = { at: [10, 5], kind: "yes" };
  const placed = assignEntrances([a, b], [{ at: [5, 0.2], kind: "staircase" }, onSharedWall, { at: [5, 5], kind: "yes" }]);
  assert.equal(placed, 2);
  assert.deepEqual(a.entrances?.map((e) => [e.at, e.kind]), [[[5, 0], "staircase"], [[10, 5], "yes"]]);
  assert.deepEqual(b.entrances?.map((e) => e.kind), ["yes"]);
});

test("guessEntrances: staircases 18 m apart on a slab's street side, one main door on others", () => {
  const slab = rectangle(0, 0, 72, 12, { windows: "apartments" });
  const house = rectangle(0, 100, 10, 8, { windows: "house" });
  const wideBlock = rectangle(200, 0, 40, 40, { windows: "apartments" });
  const mapped = rectangle(300, 0, 20, 10, { windows: "office", entrances: [{ at: [310, 10], kind: "main" }] });
  const part = rectangle(400, 0, 20, 10, { windows: "office", part: true });
  const windowless = rectangle(500, 0, 20, 10);
  const roads = [street([[-50, -20], [600, -20]]), street([[30, 90], [30, 120]])];
  assert.equal(guessEntrances([slab, house, wideBlock, mapped, part, windowless], roads), 2);
  assert.deepEqual(slab.entrances?.map((e) => [e.at[0], e.at[1], e.kind, e.guessed]), [
    [9, 0, "staircase", true],
    [27, 0, "staircase", true],
    [45, 0, "staircase", true],
    [63, 0, "staircase", true],
  ]);
  assert.equal(house.entrances?.length, 1);
  assert.ok(near(house.entrances?.[0]?.at ?? [0, 0], [10, 104]));
  assert.deepEqual([wideBlock.entrances, mapped.entrances?.length, part.entrances, windowless.entrances], [undefined, 1, undefined, undefined]);
});

const ring = (b: Building) => b.polygon.outer;
const doorsOf = (b: Building) => b.entrances?.map(({ at }) => at.map((v) => Math.round(v * 10) / 10));

function guessed(b: Building, roads: Road[]) {
  guessEntrances([b], roads);
  return doorsOf(b);
}

test("parseEntrances passes over elements with no tags or no place", () => {
  const entrances = parseEntrances(
    [
      { type: "node", id: 1, lat: 61.5, lon: 23.7 },
      { type: "node", id: 2, lon: 23.7, tags: { entrance: "main" } },
      { type: "node", id: 3, lat: 61.5, tags: { entrance: "main" } },
    ],
    { latitude: 61.5, longitude: 23.7 },
  );
  assert.deepEqual(entrances, []);
});

test("assignEntrances takes an entrance within reach of any side of a building, its yard's walls too", () => {
  const b = rectangle(0, 0, 30, 20);
  b.polygon.holes = [[[10, 5], [10, 15], [20, 15], [20, 5]]];
  const at: Point[] = [[-0.4, 10], [30.4, 10], [15, -0.4], [15, 20.4], [10.4, 10], [-0.6, 10], [30.6, 10], [15, -0.6], [15, 20.6], [15, 10]];
  assert.equal(assignEntrances([b], at.map((p) => ({ at: p, kind: "yes" }))), 5);
  assert.deepEqual(doorsOf(b), [[0, 10], [30, 10], [15, 0], [15, 20], [10, 10]]);
});

test("a house's door is on whichever of its sides faces the nearest street, turned houses' too", () => {
  const house = () => rectangle(0, 0, 10, 6, { windows: "house" });
  assert.deepEqual(guessed(house(), [street([[-50, -20], [50, -20]])]), [[5, 0]]);
  assert.deepEqual(guessed(house(), [street([[-50, 30], [50, 30]])]), [[5, 6]]);
  assert.deepEqual(guessed(house(), [street([[-20, -50], [-20, 50]])]), [[0, 3]]);
  assert.deepEqual(guessed(house(), [street([[30, -50], [30, 50]])]), [[10, 3]]);
  assert.deepEqual(guessed(house(), [street([[-50, -40], [50, -40]]), street([[25, -50], [25, 50]])]), [[10, 3]]);
  const turned = house();
  turned.polygon.outer = ring(turned).map(([x, y]): Point => [100 + 0.8 * x - 0.6 * y, 200 + 0.6 * x + 0.8 * y]);
  assert.deepEqual(guessed(turned, [street([[50, 150], [170, 240]])]), [[104, 203]]);
});

test("only a street people's doors face counts, and only within reach of the outline", () => {
  const house = () => rectangle(0, 0, 10, 6, { windows: "house" });
  const south: Point[] = [[-50, -20], [50, -20]];
  for (const extra of [{ kind: "footway" }, { tunnel: true }, { bridge: true }]) {
    assert.equal(guessed(house(), [{ ...street(south), ...extra }]), undefined, JSON.stringify(extra));
  }
  assert.ok(guessed(house(), [street([[-50, -149], [50, -149]])]));
  assert.equal(guessed(house(), [street([[-50, -151], [50, -151]])]), undefined);
  assert.equal(guessed(house(), []), undefined);
  assert.ok(guessed(rectangle(0, 0, 300, 10, { windows: "office" }), [street([[300, -145], [400, -145]])]));
});

test("no doors are guessed for a shelter, a building with parts or a very small one", () => {
  const roads = [street([[-50, -20], [50, -20]])];
  assert.equal(guessed(rectangle(0, 0, 10, 6, { windows: "house", shelter: "roof" }), roads), undefined);
  assert.equal(guessed(rectangle(0, 0, 10, 6, { windows: "house", hasParts: true }), roads), undefined);
  assert.equal(guessed(rectangle(0, 0, 4, 4, { windows: "house" }), roads), undefined);
  assert.ok(guessed(rectangle(0, 0, 5, 4, { windows: "house" }), roads));
});

test("only a narrow, solid block of flats gets staircases, at least one, on the side of its street", () => {
  const roads = [street([[-50, 40], [90, 40]])];
  const flats = (width: number, depth: number) => rectangle(0, 0, width, depth, { windows: "apartments" });
  assert.deepEqual(guessed(flats(36, 19.5), roads), [[9, 19.5], [27, 19.5]]);
  assert.deepEqual(guessed(flats(15, 8), roads), [[7.5, 8]]);
  assert.equal(guessed(flats(36, 20.5), roads), undefined);
  const angled = flats(36, 12);
  angled.polygon.outer = [[0, 0], [36, 0], [36, 12], [30, 12], [30, 3], [0, 3]];
  assert.equal(guessed(angled, roads), undefined);
  const yard = flats(36, 12);
  yard.polygon.holes = [[[10, 4], [10, 8], [20, 8], [20, 4]]];
  assert.equal(guessed(yard, roads), undefined);
});
