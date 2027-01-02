import assert from "node:assert/strict";
import { test } from "node:test";
import { DeckIndex, UNDER_SIDE_M } from "./deckIndex.ts";
import type { Point } from "./geometry.ts";
import type { BridgeDeck, Road } from "./osm.ts";
import { DECK_EDGE_M } from "./ways.ts";

function road(osm: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm, kind: "residential", width: 6, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

const square = (e: number): Point[] => [
  [e, -5],
  [e + 10, -5],
  [e + 10, 5],
  [e, 5],
];

test("a point is under a bridge within its way's width and edges, or in its outline with a bridge way in it", () => {
  const outlines = [square(50), square(100)].map((outer, i) => ({ osm: `w${9 + i}`, polygon: { outer, holes: [] } }));
  const index = new DeckIndex([road("w1", [[-30, 0], [52, 0]], { layer: 1, bridge: true }), road("w2", [[-30, 20], [30, 20]]), road("w3", [[95, 0], [115, 0]])], outlines);
  const points: Point[] = [[0, 3.4], [0, -3.6], [0, 20], [58, 4], [45, 4], [105, 0]];
  assert.deepEqual(
    points.map((p) => index.under(p)),
    [true, false, false, true, false, false],
  );
});

test("the deck over a point is a bridge way's over its layer, as far as its edge and UNDER_SIDE_M past it", () => {
  const index = new DeckIndex([road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [100, 102] })]);
  assert.deepEqual(index.over([0, 0], 0), { deck: 101, osm: "w1" });
  assert.equal(index.over([0, 3 + DECK_EDGE_M + UNDER_SIDE_M - 0.01], 0)?.deck, 101);
  assert.equal(index.over([0, 3 + DECK_EDGE_M + UNDER_SIDE_M + 0.01], 0), undefined);
  assert.equal(index.over([0, 0], 1), undefined);
  const [justUnder, justInFront]: [Point, Point] = [[29.5, 0], [30.5, 0]];
  assert.equal(index.over(justUnder, 0)?.osm, "w1");
  assert.equal(index.over(justInFront, 0), undefined);
});

test("a narrow bridge way going on from a wide one is over the points past the wide one's end", () => {
  const wide = road("w1", [[-20, 0], [0, 0]], { layer: 1, bridge: true, width: 14, deck: [100, 100] });
  const narrow = road("w2", [[0, 0], [40, 0]], { layer: 1, bridge: true, width: 3, deck: [100, 104], roomUnder: 3 });
  const index = new DeckIndex([wide, narrow]);
  assert.deepEqual(index.over([1, 0], 0), { deck: 100.1, osm: "w2", taggedRoom: 3 });
  assert.equal(index.over([-1, 6], 0)?.osm, "w1");
  assert.equal(index.over([1, 6], 0), undefined);
});

test("an outline's deck as built is over its points, the lower where a bridge way's is there too, and none where it leaves the outline open", () => {
  const outline = { osm: "w9", polygon: { outer: square(-5), holes: [] } };
  const built: BridgeDeck[] = [{ osm: "w9", vertices: square(-5).slice(0, 3), triangles: [0, 1, 2], heights: [99, 99, 99] }];
  const bridge = road("w1", [[-30, 0], [30, 0]], { layer: 1, bridge: true, deck: [100, 100] });
  const index = new DeckIndex([bridge], [outline], built);
  assert.deepEqual(index.over([4, -4], 0), { deck: 99, osm: "w9" });
  assert.deepEqual(index.built([4, -4]), { deck: 99, osm: "w9" });
  assert.equal(index.built([-4, 4]), undefined);
  const notYetBuilt = new DeckIndex([bridge], [outline]);
  assert.deepEqual(notYetBuilt.over([0, 4.9], 0), { deck: 100, osm: "w1" });
});

test("the decks and lids near a point, each with its way's nearest segment and how far it is", () => {
  const index = new DeckIndex([
    road("w1", [[-30, 0], [0, 0], [30, 10]], { layer: 1, bridge: true, deck: [100, 100, 101] }),
    road("w2", [[-30, 40], [30, 40]], { layer: -1, tunnel: true, lid: [95, 95] }),
    road("w3", [[-30, 80], [30, 80]], { deck: [99, 99] }),
  ]);
  assert.deepEqual(
    index.coversNear([20, 9], 1.5).map(({ kind, segment, distance }) => [kind, segment, Math.round(distance * 10) / 10]),
    [["deck", 1, 2.2]],
  );
  assert.deepEqual(
    index.coversNear([0, 45], 1.5).map(({ kind, edge }) => [kind, edge]),
    [["lid", 2]],
  );
  assert.deepEqual(index.coversNear([0, 80], 1.5), []);
});

const turn = ([e, n]: Point): Point => [1000 + e * 0.8 - n * 0.6, 2000 + e * 0.6 + n * 0.8];
const bridging = { layer: 1, bridge: true };

test("the deck over a point is the same for bridges turned and moved, round their bends and not past their ends", () => {
  const index = new DeckIndex([road("w1", [[-30, 0], [0, 0], [20, 20]].map((p) => turn(p as Point)), { ...bridging, deck: [100, 103, 105] })]);
  const height = (p: Point) => {
    const over = index.over(turn(p), 0);
    return over && Math.round(over.deck * 10) / 10;
  };
  assert.deepEqual([height([-15, 2]), height([-29, -2]), height([10, 10]), height([19, 19]), height([1, -2])], [101.5, 100.1, 104, 104.9, 103]);
  assert.deepEqual([height([-31, 0]), height([21, 21]), height([-15, 8])], [undefined, undefined, undefined]);
});

test("of two decks over a point the one it is farther inside is taken, and none from a way without a deck", () => {
  const near = road("w1", [[-30, 0], [30, 0]], { ...bridging, deck: [100, 100] });
  const far = road("w2", [[-30, 4], [30, 4]], { ...bridging, deck: [108, 108] });
  for (const ways of [[near, far], [far, near]]) {
    const index = new DeckIndex([...ways, road("w3", [[0, -30], [0, 30]], bridging)]);
    assert.deepEqual([index.over([0, 1], 0)?.osm, index.over([0, 3], 0)?.osm], ["w1", "w2"]);
  }
  assert.equal(new DeckIndex([road("w3", [[0, -30], [0, 30]], bridging)]).over([0, 0], 0), undefined);
  assert.equal(new DeckIndex([road("w4", [[-30, 0], [30, 0]], { bridge: true, deck: [100, 100] })]).over([0, 0], 0)?.deck, 100);
});

test("an outline not yet built has its nearest bridge way's deck over its points within reach of the way", () => {
  const wide = { osm: "w9", polygon: { outer: [[-20, -5], [20, -5], [20, 60], [-20, 60]] satisfies Point[], holes: [] } };
  const ways = [
    road("w1", [[-30, 0], [30, 0]], { ...bridging, deck: [100, 100] }),
    road("w2", [[-30, -8], [30, -8]], { ...bridging, deck: [90, 90] }),
  ];
  for (const order of [ways, [...ways].reverse()]) {
    const index = new DeckIndex(order, [wide]);
    assert.deepEqual(index.over([0, 20], 0), { deck: 100, osm: "w1" });
    assert.equal(index.over([0, 50], 0), undefined);
    assert.equal(index.over([25, 20], 0), undefined);
  }
});

test("a built deck's height is interpolated across its triangles, the lowest where they overlap, none off them", () => {
  const corners: Point[] = [[0, 0], [10, 0], [0, 10], [5, 5], [5, 5]].map((p) => turn(p as Point));
  const built: BridgeDeck[] = [
    { osm: "w8", vertices: corners, triangles: [3, 4, 3, 0, 1, 2], heights: [100, 110, 120, 0, 0] },
    { osm: "w9", vertices: [[0, 0], [4, 0], [0, 4]].map((p) => turn(p as Point)), triangles: [0, 1, 2], heights: [104, 104, 104] },
  ];
  for (const decks of [built, [...built].reverse()]) {
    const index = new DeckIndex([], [], decks);
    const at = (p: Point) => {
      const found = index.built(turn(p));
      return found && [found.osm, Math.round(found.deck * 1e6) / 1e6];
    };
    assert.deepEqual([at([6, 2]), at([2, 6]), at([1, 1]), at([3, 0.5])], [["w8", 110], ["w8", 114], ["w8", 103], ["w9", 104]]);
    assert.deepEqual([at([6, 6]), at([-1, 5]), at([5, -1])], [undefined, undefined, undefined]);
  }
});

test("a built deck is over the ground's ways only, and gives way to a lower bridge way's", () => {
  const built: BridgeDeck[] = [{ osm: "w9", vertices: square(-5), triangles: [0, 1, 2, 0, 2, 3], heights: [104, 104, 104, 104] }];
  const way = (deck: number) => road("w1", [[-30, 0], [30, 0]], { layer: 2, bridge: true, deck: [deck, deck], roomUnder: 4 });
  assert.deepEqual(new DeckIndex([way(100)], [], built).over([0, 0], 0), { deck: 100, osm: "w1", taggedRoom: 4 });
  assert.equal(new DeckIndex([way(108)], [], built).over([0, 0], 0)?.deck, 104);
  assert.deepEqual(new DeckIndex([way(108)], [], built).over([0, 0], 1)?.osm, "w1");
  assert.equal(new DeckIndex([], [], built).over([0, 0], 1), undefined);
});

test("the way on a point is the nearest decked one within its sides and the margin, not one in a tunnel", () => {
  const ways = [
    road("w1", [[-30, 0], [30, 0]], { deck: [100, 102] }),
    road("w2", [[-30, 5], [30, 5]], { deck: [110, 110] }),
    road("w3", [[-30, 2], [30, 2]]),
    road("w4", [[-30, 2], [30, 2]], { tunnel: true, layer: -1, deck: [90, 90] }),
    road("w5", [[0, 2]], { deck: [80] }),
  ];
  for (const order of [ways, [...ways].reverse()]) {
    const index = new DeckIndex(order);
    const on = (p: Point, margin: number) => {
      const found = index.on(p, margin);
      return found && [found.way.osm, found.deck];
    };
    assert.deepEqual([on([0, 2], 0), on([0, 3], 0), on([0, -3], 0), on([0, -4.5], 1.5)], [["w1", 101], ["w2", 110], ["w1", 101], ["w1", 101]]);
    assert.equal(on([0, -4], 0), undefined);
  }
  assert.equal(new DeckIndex([]).on([0, 0], 5), undefined);
});

test("a cover is near as far as its edge and the reach past its way's side, each of its way's nearest segment", () => {
  const index = new DeckIndex([road("w1", [[-30, 0], [0, 0], [0, 30]], { ...bridging, deck: [100, 100, 101] }), road("w2", [[50, 0]], { ...bridging, deck: [100] })]);
  const segments = (p: Point, reach: number) => index.coversNear(p, reach).map((c) => c.segment);
  assert.deepEqual([segments([-10, 3 + DECK_EDGE_M + 1], 1), segments([-10, 3 + DECK_EDGE_M + 1.1], 1), segments([2, 20], 0), segments([50, 0], 5)], [[0], [], [1], []]);
});

test("a point is under a bridge way's segments turned and moved, and not in the box they span", () => {
  const index = new DeckIndex([road("w1", [[0, 0], [20, 0], [20, 20]].map((p) => turn(p as Point)), bridging)]);
  assert.deepEqual(([[10, 3], [23, 10], [20 + 3 + DECK_EDGE_M - 0.01, 10], [10, 10], [-2, 0], [24, 10]] as Point[]).map((p) => index.under(turn(p))), [true, true, true, false, true, false]);
});
