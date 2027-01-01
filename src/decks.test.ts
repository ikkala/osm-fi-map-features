import assert from "node:assert/strict";
import { test } from "node:test";
import { deckAt } from "./bridges.ts";
import { onOutline, setOutlineDecks, standOnDecks, type DeckLine } from "./decks.ts";
import type { Point } from "./geometry.ts";
import type { BridgeDeck, BridgeOutline } from "./osm.ts";
import { firstOf, itemAt, lastOf } from "./sequences.ts";

const outline: BridgeOutline = { osm: "w1", name: "Silta", polygon: { outer: [[-1, -10], [101, -10], [101, 10], [-1, 10]], holes: [] } };

function ways(): { road: DeckLine; footway: DeckLine; ramp: DeckLine; beside: DeckLine } {
  const riverUnderBridge = 90;
  return {
    road: { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 100] },
    footway: { bridge: true, line: [[0, 5], [100, 5]], deck: [98, 98] },
    ramp: { bridge: true, line: [[30, 0], [50, -5], [70, 0]], deck: [riverUnderBridge, riverUnderBridge, riverUnderBridge] },
    beside: { bridge: true, line: [[0, 30], [100, 30]], deck: [80, 80] },
  };
}

const round = (h: number) => Math.round(h * 100) / 100;

test("the ways on a bridge's outline get one straight deck, also at their free ends", () => {
  const { road, footway, ramp, beside } = ways();
  const { decks, ways: on } = setOutlineDecks([outline], [road, footway, ramp, beside]);
  assert.equal(on, 3);
  const at = (w: DeckLine, p: Point) => round(deckAt(w.line, w.deck ?? [], p));
  assert.deepEqual([at(footway, [0, 5]), at(footway, [5, 5]), at(footway, [50, 5]), at(footway, [100, 5])], [100, 100, 100, 100]);
  assert.deepEqual([at(ramp, [30, 0]), at(ramp, [50, -5])], [100, 100]);
  assert.deepEqual([at(road, [0, 0]), at(road, [50, 0])], [100, 100]);
  assert.deepEqual(beside.deck, [80, 80]);
  assert.equal(footway.line.length, 21);
  assert.ok(decks.length > 0);
  const truss = setOutlineDecks([{ ...outline, structure: "truss", colour: "maroon" }], [ways().footway]).decks;
  assert.ok(truss.length > 0 && truss.every((d) => d.structure === "truss" && d.colour === "maroon"));
  assert.ok(decks.every((d) => d.structure === undefined && d.colour === undefined));
});

function triangles(decks: BridgeDeck[]): [Point, Point, Point][] {
  return decks.flatMap((deck) => {
    const result: [Point, Point, Point][] = [];
    const corner = (i: number) => itemAt(deck.vertices, itemAt(deck.triangles, i));
    for (let i = 0; i + 2 < deck.triangles.length; i += 3) {
      result.push([corner(i), corner(i + 1), corner(i + 2)]);
    }
    return result;
  });
}

const area = ([a, b, c]: [Point, Point, Point]) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;

test("an outline is cut across the bridge into pieces of triangles with the deck's height at their corners", () => {
  const { road, footway, ramp } = ways();
  const { decks } = setOutlineDecks([outline], [road, footway, ramp]);
  assert.equal(decks.length, 26);
  assert.equal(Math.round(triangles(decks).reduce((sum, t) => sum + area(t), 0)), 102 * 20);
  for (const deck of decks) {
    assert.equal(deck.osm, "w1");
    assert.equal(deck.name, "Silta");
    assert.equal(deck.heights.length, deck.vertices.length);
    assert.equal(deck.vertices.length, 4);
  }
  for (const deck of decks) {
    const es = deck.vertices.map(([e]) => e);
    assert.ok(Math.max(...es) - Math.min(...es) <= 4 + 1e-9);
  }
  const middle = decks.flatMap((d) => d.vertices.flatMap(([e], i) => (e > 40 && e < 60 ? [itemAt(d.heights, i)] : [])));
  assert.ok(middle.length > 0 && middle.every((h) => round(h) === 100));
});

test("an outline with no bridge way with a deck on it gets no deck", () => {
  const road: DeckLine = { bridge: false, line: [[0, 0], [100, 0]] };
  assert.deepEqual(setOutlineDecks([outline], [road]), { decks: [], ways: 0 });
});

test("trees, lamps and playground equipment on a deck stand on it; lamps on a way's deck already keep theirs", () => {
  const { road, footway } = ways();
  const { decks } = setOutlineDecks([outline], [road, footway]);
  const trees: { point: Point; base?: number }[] = [{ point: [50, 8] }, { point: [50, 20] }];
  const lamps: { point: Point; base?: number }[] = [{ point: [50, -8] }, { point: [60, 0], base: 101 }];
  const play: { point: Point; base?: number }[] = [{ point: [40, 6] }, { point: [40, -20] }];
  assert.deepEqual(standOnDecks(decks, trees, lamps, play), { trees: 1, lamps: 1, play: 1, landmarks: 0, aside: 0, parkings: 0 });
  assert.deepEqual(trees.map((t) => t.base && round(t.base)), [100, undefined]);
  assert.deepEqual(lamps.map((l) => l.base && round(l.base)), [100, 101]);
  assert.deepEqual(play.map((p) => p.base && round(p.base)), [100, undefined]);
});

test("a bicycle parking on a deck stands on it when its layer is over the ground's, else it is under", () => {
  const { road, footway } = ways();
  const { decks } = setOutlineDecks([outline], [road, footway]);
  const parkings: { point: Point; base?: number; layer?: number }[] = [{ point: [50, 8], layer: 1 }, { point: [50, 8] }, { point: [50, 20], layer: 1 }];
  assert.equal(standOnDecks(decks, [], [], [], [], [], [], parkings).parkings, 1);
  assert.deepEqual(parkings.map((p) => p.base && round(p.base)), [100, undefined, undefined]);
});

test("landmarks on a deck or by its edge stand on it, a node's moved in to where it has room clear of the road", () => {
  const { road, footway } = ways();
  const { decks } = setOutlineDecks([outline], [road, footway]);
  const street = { ...road, kind: "secondary", width: 7 };
  const path = { ...footway, kind: "footway", width: 3 };
  const landmarks: { point: Point; base?: number; outline?: Point[] }[] = [
    { point: [50, 10.04] },
    { point: [50, 6] },
    { point: [50, 11.5] },
    { point: [50, 10.5], outline: [[49, 10.2], [51, 10.2], [51, 11], [49, 11]] },
    // on the road, with no place clear of it within reach
    { point: [50, 1] },
  ];
  assert.deepEqual(standOnDecks(decks, [], [], [], landmarks, [street, path]), { trees: 0, lamps: 0, play: 0, landmarks: 2, aside: 1, parkings: 0 });
  assert.equal(landmarks.length, 4);
  const [edge, beside, off, area] = landmarks;
  assert.ok(edge && beside && off && area);
  assert.ok(Math.abs(edge.point[0] - 50) < 0.05 && edge.point[1] <= 9 && edge.point[1] > 8.5, `moved to ${edge.point.join(", ")}`);
  assert.deepEqual([edge.base && round(edge.base), beside.base && round(beside.base)], [100, 100]);
  assert.deepEqual(beside.point, [50, 6]);
  assert.deepEqual([off.point, off.base, area.base], [[50, 11.5], undefined, undefined]);
});

test("a landmark by a deck with no room on it clear of its track is on the bridge's side, left out", () => {
  const narrow: BridgeOutline = { osm: "w9", polygon: { outer: [[-1, -2.4], [101, -2.4], [101, 2.4], [-1, 2.4]], holes: [] } };
  const track: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 100] };
  const { decks } = setOutlineDecks([narrow], [track]);
  const landmarks: { point: Point; base?: number }[] = [{ point: [50, 2.45] }, { point: [50, 30] }];
  const counts = standOnDecks(decks, [], [], [], landmarks, [], [track]);
  assert.deepEqual([counts.landmarks, counts.aside], [0, 1]);
  assert.deepEqual(landmarks, [{ point: [50, 30] }]);
});

test("an outline with a notch (two decks side by side) gets no triangles over the gap", () => {
  const notched: BridgeOutline = {
    osm: "r2",
    polygon: { outer: [[0, -10], [100, -10], [100, -0.5], [10, -0.5], [10, 0.5], [100, 0.5], [100, 10], [0, 10]], holes: [] },
  };
  const south: DeckLine = { bridge: true, line: [[0, -6], [100, -6]], deck: [100, 100] };
  const north: DeckLine = { bridge: true, line: [[0, 6], [100, 6]], deck: [100, 100] };
  const { decks } = setOutlineDecks([notched], [south, north]);
  for (const [a, b, c] of triangles(decks)) {
    const centroid: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    assert.ok(centroid[0] < 10 || Math.abs(centroid[1]) > 0.5, `a triangle over the gap at ${centroid.join(", ")}`);
  }
  assert.equal(Math.round(triangles(decks).reduce((sum, t) => sum + area(t), 0)), 100 * 20 - 90 * 1);
});

test("an outline with a hole gets no triangles over the hole", () => {
  const holed: BridgeOutline = {
    osm: "r3",
    polygon: { outer: [[0, -10], [100, -10], [100, 10], [0, 10]], holes: [[[40, -3], [40, 3], [60, 3], [60, -3]]] },
  };
  const road: DeckLine = { bridge: true, line: [[0, -6], [100, -6]], deck: [100, 100] };
  const { decks } = setOutlineDecks([holed], [road]);
  for (const [a, b, c] of triangles(decks)) {
    const [e, n] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    assert.ok(!(e > 40 && e < 60 && n > -3 && n < 3), `a triangle over the hole at ${e}, ${n}`);
  }
  assert.equal(Math.round(triangles(decks).reduce((sum, t) => sum + area(t), 0)), 100 * 20 - 20 * 6);
});

test("an outline's deck is straight from its ends' highest decks, not bent where the ways' decks cross", () => {
  const square: Point[] = [[0, -10], [100, -10], [100, 10], [0, 10]];
  const level: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 100] };
  const rising: DeckLine = { bridge: true, line: [[0, 5], [100, 5]], deck: [98, 102] };
  setOutlineDecks([{ osm: "w9", polygon: { outer: square, holes: [] } }], [level, rising]);
  const [highestAtStart, highestAtEnd] = [100, 102];
  assert.ok(Math.abs(deckAt(level.line, level.deck ?? [], [50, 0]) - (highestAtStart + highestAtEnd) / 2) < 0.05);
});

test("the ways leading on from an outline's ways meet its deck: an approach's deck is tilted, a way on the ground gets a ramp", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const east: DeckLine = { bridge: false, line: [[100, 5], [110, 5]], deck: [98, 98] };
  const lines = [road, footway, west, east];
  const [climbM, grade] = [2, 0.08];
  setOutlineDecks([outline], lines, () => 100 - climbM, () => grade);
  const rampLengthM = climbM / grade;
  assert.equal(lines.length, 5);
  assert.deepEqual(west.line, [[-40, 5], [-rampLengthM, 5]]);
  assert.equal(west.deck, undefined);
  const ramp = itemAt(lines, 4);
  assert.equal(firstOf(ramp.line)[0], -rampLengthM);
  assert.equal(lastOf(ramp.line)[0], 0);
  assert.deepEqual([ramp.deck?.[0], ramp.deck?.[ramp.line.length - 1]], [98, 100]);
  assert.deepEqual(east.deck, [100, 98]);
});

test("a way passing under an outline's bridge, with a node of its own just beside the bridge's line, does not meet the deck", () => {
  const { road, footway } = ways();
  const approach: DeckLine = { bridge: false, line: [[50, -40], [50, -0.48]], deck: [90, 90] };
  const onward: DeckLine = { bridge: false, line: [[50, -0.48], [50, 40]] };
  const lines = [road, footway, approach, onward];
  const { decks } = setOutlineDecks([outline], lines, () => 90, () => 0.06);
  assert.equal(lines.length, 4);
  assert.deepEqual(approach.deck, [90, 90]);
  assert.equal(onward.deck, undefined);
  assert.deepEqual(onward.line, [[50, -0.48], [50, 40]]);
  assert.ok(decks.length > 0 && decks.every((d) => d.heights.every((h) => h === 100)));
});

test("a way on the ground higher than the deck it meets goes down to it in a cut", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const lines = [road, footway, west];
  setOutlineDecks([outline], lines, (e) => (e <= 0 ? 101 : 98), () => 0.08);
  const ramp = itemAt(lines, 3);
  assert.equal(ramp.deck, undefined);
  assert.equal(firstOf(ramp.line)[0], -12.5);
  assert.deepEqual([ramp.floor?.[0], ramp.floor?.[ramp.line.length - 1]], [101, 100]);
});

test("a way on an outline reaching on past it goes from the deck at the outline's edge to its own end", () => {
  const { road } = ways();
  const long: DeckLine = { bridge: true, line: [[0, -5], [130, -5]], deck: [100, 94] };
  setOutlineDecks([outline], [road, long]);
  const at = (p: Point) => round(deckAt(long.line, long.deck ?? [], p));
  assert.equal(at([50, -5]), 100);
  assert.equal(at([130, -5]), 94);
  assert.ok(Math.abs(at([115, -5]) - (100 + (94 - 100) * (115 - 100) / 30)) < 0.05);
});

test("a way on the ground in a hollow at the deck's end ramps up to it, even where the ground beyond is higher", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const lines = [road, footway, west];
  setOutlineDecks([outline], lines, (e) => (e >= -10 ? 98 : 101), () => 0.08);
  const ramp = itemAt(lines, 3);
  assert.equal(ramp.floor, undefined);
  assert.deepEqual([ramp.deck?.[0], ramp.deck?.[ramp.line.length - 1]], [101, 100]);
});

test("a ramp that would cross another way on the ground is not made", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const rails: DeckLine = { bridge: false, line: [[-10, -20], [-10, 20]] };
  const lines = [road, footway, west, rails];
  setOutlineDecks([outline], lines, () => 98, () => 0.08);
  assert.equal(lines.length, 4);
  assert.equal(west.deck, undefined);
  assert.deepEqual(west.line, [[-40, 5], [0, 5]]);
});

test("a way on the ground ending on a ramp meets it in turn", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [-5, 5], [0, 5]] };
  const stairs: DeckLine = { bridge: false, line: [[-5, 5], [-5, 9]] };
  const lines = [road, footway, west, stairs];
  const [grade, downTheRampM] = [0.08, 5];
  setOutlineDecks([outline], lines, () => 98, () => grade);
  assert.ok(stairs.deck);
  assert.ok(Math.abs(firstOf(stairs.deck) - (100 - downTheRampM * grade)) < 0.01);
  assert.equal(stairs.deck[stairs.deck.length - 1], 98);
});

test("a way on the ground from one ramp to another meets both", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [-5, 5], [0, 5]] };
  const east: DeckLine = { bridge: false, line: [[100, 5], [105, 5], [140, 5]] };
  const link: DeckLine = { bridge: false, line: [[-5, 5], [-5, 60], [105, 60], [105, 5]] };
  const lines = [road, footway, west, link, east];
  setOutlineDecks([outline], lines, () => 98, () => 0.08);
  const heightsAt = ([e, n]: Point) => lines.flatMap(({ line, deck }) => line.flatMap((p, i) => (deck && p[0] === e && p[1] === n ? [round(itemAt(deck, i))] : [])));
  assert.deepEqual([heightsAt([-5, 5]), heightsAt([105, 5])], [[99.6, 99.6], [99.6, 99.6]]);
});

test("a way between two decks too short to come down to the ground and up again runs straight from deck to deck", () => {
  const outlineOver = (from: number, to: number): BridgeOutline => ({ osm: `w${from}`, polygon: { outer: [[from, 0], [to, 0], [to, 10], [from, 10]], holes: [] } });
  const [west, east] = [outlineOver(0, 40), outlineOver(42, 80)];
  const westBridge: DeckLine = { bridge: true, line: [[0, 5], [40, 5]], deck: [100, 100] };
  const eastBridge: DeckLine = { bridge: true, line: [[42, 5], [80, 5]], deck: [101, 101] };
  const between: DeckLine = { bridge: false, line: [[40, 5], [41, 5], [42, 5]] };
  setOutlineDecks([west, east], [westBridge, eastBridge, between], () => 98, () => 0.08);
  assert.deepEqual(between.line, [[40, 5], [41, 5], [42, 5]]);
  assert.deepEqual(between.deck, [100, 100.5, 101]);
});

test("a way on the ground ending under a ramp, with a node of its own just beside the ramp's line, stays on the ground", () => {
  const { road, footway } = ways();
  const stairs: DeckLine = { bridge: false, line: [[-30, 5], [0, 5]] };
  const path: DeckLine = { bridge: false, line: [[-5, 5.4], [-5, 30]] };
  const lines = [road, footway, stairs, path];
  setOutlineDecks([outline], lines, () => 98, () => 0.08);
  assert.ok(lines.some((l) => !l.bridge && l.deck));
  assert.equal(path.deck, undefined);
  assert.deepEqual(path.line, [[-5, 5.4], [-5, 30]]);
});

test("an outline over two bridges and the way on the ground between them has no deck over that way, and follows its ramps", () => {
  const first: DeckLine = { bridge: true, line: [[0, 0], [30, 0]], deck: [105, 105] };
  const second: DeckLine = { bridge: true, line: [[70, 0], [100, 0]], deck: [102, 102] };
  const between: DeckLine = { bridge: false, line: [[30, 0], [70, 0]] };
  const lines = [first, second, between];
  const { decks } = setOutlineDecks([outline], lines, () => 103);
  assert.equal(lines.length, 5);
  const [ramp, level, rampUp] = [itemAt(lines, 2), itemAt(lines, 3), itemAt(lines, 4)];
  assert.equal(ramp, between);
  assert.ok(ramp.deck && !level.deck && rampUp.deck);
  const middles = triangles(decks).map(([a, b, c]): Point => [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]);
  const [from, to] = [firstOf(level.line)[0], lastOf(level.line)[0]];
  const pieceLengthM = 4;
  assert.ok(!middles.some(([e]) => e > from + pieceLengthM && e < to - pieceLengthM), `a triangle over the ground between ${from} and ${to}`);
  assert.ok(middles.some(([e]) => e < 2) && middles.some(([e]) => e > 98));
  for (const deck of decks) {
    deck.vertices.forEach((p, k) => {
      if (p[0] > 32 && p[0] < from - 1) {
        assert.ok(Math.abs(itemAt(deck.heights, k) - deckAt(ramp.line, ramp.deck ?? [], p)) < 0.01, `${deck.heights[k]} at ${p.join(", ")}`);
      }
    });
  }
});

test("an outline over two bridges has no deck over the way on the ground past their approaches either", () => {
  const first: DeckLine = { bridge: true, line: [[0, 0], [30, 0]], deck: [105, 105] };
  const second: DeckLine = { bridge: true, line: [[70, 0], [100, 0]], deck: [102, 102] };
  const down: DeckLine = { bridge: false, line: [[30, 0], [40, 0]], deck: [104, 103] };
  const level: DeckLine = { bridge: false, line: [[40, 0], [60, 0]] };
  const up: DeckLine = { bridge: false, line: [[60, 0], [70, 0]], deck: [103, 103] };
  const { decks } = setOutlineDecks([outline], [first, second, down, level, up], () => 103);
  const middles = triangles(decks).map(([a, b, c]): Point => [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]);
  assert.ok(!middles.some(([e]) => e > 44 && e < 56), "a triangle over the ground between the approaches");
  for (const deck of decks) {
    deck.vertices.forEach((p, k) => {
      if (p[0] > 32 && p[0] < 39) {
        assert.ok(Math.abs(itemAt(deck.heights, k) - deckAt(down.line, down.deck ?? [], p)) < 0.01, `${deck.heights[k]} at ${p.join(", ")}`);
      }
    });
  }
});

test("a way on a sloping outline reaching a little past it goes on at the same slope", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 110] };
  const footway: DeckLine = { bridge: true, line: [[0, 5], [104, 5]], deck: [100, 110.4] };
  setOutlineDecks([outline], [road, footway]);
  const at = (x: number) => deckAt(footway.line, footway.deck ?? [], [x, 5]);
  assert.ok(Math.abs((at(104) - at(100)) / 4 - (at(100) - at(50)) / 50) < 0.001);
});

test("an outline's deck keeps a crest its ways' decks have, bending one way only, rounded as a bridge's", () => {
  const crest: DeckLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]], deck: [100, 104, 100] };
  const dip: DeckLine = { bridge: true, line: [[0, 5], [50, 5], [100, 5]], deck: [100, 99, 100] };
  setOutlineDecks([outline], [crest, dip]);
  const at = (w: DeckLine, p: Point) => deckAt(w.line, w.deck ?? [], p);
  // the curve is as long as the stretches beside it allow, so the crest is 1 m under where they meet
  assert.ok(Math.abs(at(crest, [50, 0]) - 103) < 0.1, `${at(crest, [50, 0])}`);
  assert.ok(Math.abs(at(dip, [50, 5]) - 103) < 0.1);
  assert.ok(Math.abs(at(dip, [25, 5]) - 102) < 0.1);
  // unrounded it would bend 0.8 m
  const bend = at(crest, [50, 0]) - (at(crest, [40, 0]) + at(crest, [60, 0])) / 2;
  assert.ok(bend < 0.25, `bends ${bend} m`);
});

test("a way reaching a little past an outline where its ways end at different heights goes on at the deck's slope, not plunging", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 100] };
  const low: DeckLine = { bridge: true, line: [[0, 8], [100.5, 8]], deck: [100, 99] };
  const past: DeckLine = { bridge: true, line: [[0, -5], [104, -5]], deck: [100, 100] };
  setOutlineDecks([outline], [road, low, past]);
  const at = (p: Point) => deckAt(past.line, past.deck ?? [], p);
  assert.ok(Math.abs(at([104, -5]) - 100) < 0.2, `at the end ${at([104, -5])}`);
});

test("an outline wider than long (a wide road over a narrow one) has its deck along its ways, not across them", () => {
  const wide: BridgeOutline = { osm: "w2", polygon: { outer: [[-30, -1], [30, -1], [30, 35], [-30, 35]], holes: [] } };
  const west: DeckLine = { bridge: true, line: [[-8, 0], [-8, 34]], deck: [100, 101.2] };
  const east: DeckLine = { bridge: true, line: [[8, 0], [8, 34]], deck: [100, 101.2] };
  setOutlineDecks([wide], [west, east]);
  // at the lower end the deck is a little higher: at the highest within 2 m of it
  const near = (w: DeckLine, p: Point, h: number) => assert.ok(Math.abs(deckAt(w.line, w.deck ?? [], p) - h) < 0.1, `${deckAt(w.line, w.deck ?? [], p)} at ${p}, not ${h}`);
  near(west, [-8, 0], 100);
  near(west, [-8, 17], 100.6);
  near(west, [-8, 34], 101.2);
  near(east, [8, 0], 100);
  near(east, [8, 34], 101.2);
});

test("an outline whose ways run many ways (a junction on a bridge) has its deck along its longer side", () => {
  const junction: BridgeOutline = { osm: "w3", polygon: { outer: [[-1, -25], [61, -25], [61, 25], [-1, 25]], holes: [] } };
  const along: DeckLine = { bridge: true, line: [[0, 0], [50, 0]], deck: [100, 103] };
  const west: DeckLine = { bridge: true, line: [[15, -24], [15, 24]], deck: [100.9, 100.9] };
  const east: DeckLine = { bridge: true, line: [[45, -24], [45, 24]], deck: [102.7, 102.7] };
  setOutlineDecks([junction], [along, west, east]);
  const near = (w: DeckLine, p: Point, h: number) => assert.ok(Math.abs(deckAt(w.line, w.deck ?? [], p) - h) < 0.15, `${deckAt(w.line, w.deck ?? [], p)} at ${p}, not ${h}`);
  near(along, [0, 0], 100);
  near(along, [25, 0], 101.5);
  near(along, [50, 0], 103);
});

const middlesOf = (decks: BridgeDeck[]) => triangles(decks).map(([a, b, c]): Point => [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]);
const areaOf = (decks: BridgeDeck[]) => triangles(decks).reduce((sum, t) => sum + area(t), 0);
const heightsOf = (way: DeckLine) => (way.deck ?? way.floor ?? []).map(round);
const over = (from: number, to: number): BridgeOutline => ({ osm: `w${from}`, polygon: { outer: [[from, 0], [to, 0], [to, 10], [from, 10]], holes: [] } });
const span = (from: number, to: number, height: number): DeckLine => ({ bridge: true, line: [[from, 5], [to, 5]], deck: [height, height] });

test("only ways on the ground that cross a ramp stop it: not ways near it, bridges or tunnels", () => {
  const harmless: DeckLine[] = [
    { bridge: false, line: [[-50, 20], [-50, -20], [-10, -20]] },
    { bridge: false, line: [[-50, -20], [-10, -20], [-10, 4]] },
    { bridge: true, line: [[-10, -20], [-10, 20]] },
    { bridge: false, line: [[-10, -20], [-10, 20]], deck: [90, 90] },
    { bridge: false, line: [[-10, -20], [-10, 20]], lid: [90, 90] },
    { bridge: false, line: [[-10, -20], [-10, 20]], floor: [90, 90] },
  ];
  for (const other of harmless) {
    const { road, footway } = ways();
    const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
    setOutlineDecks([outline], [road, footway, west, other], () => 98, () => 0.08);
    assert.deepEqual(west.line, [[-40, 5], [-25, 5]], JSON.stringify(other));
  }
});

test("tunnel ways keep their points and heights, on an outline or leading from it", () => {
  const { road } = ways();
  const lidded: DeckLine = { bridge: true, line: [[0, 5], [100, 5]], deck: [99, 99], lid: [90, 90] };
  const floored: DeckLine = { bridge: true, line: [[0, -5], [100, -5]], deck: [99, 99], floor: [90, 90] };
  const into: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]], floor: [90, 90] };
  const under: DeckLine = { bridge: false, line: [[100, 0], [140, 0]], lid: [90, 90] };
  const lines = [road, lidded, floored, into, under];
  setOutlineDecks([outline], lines, () => 98, () => 0.08);
  assert.equal(lines.length, 5);
  assert.deepEqual([lidded.line.length, floored.line.length], [2, 2]);
  assert.deepEqual([into.line, into.deck, under.line, under.deck], [[[-40, 5], [0, 5]], undefined, [[100, 0], [140, 0]], undefined]);
});

test("with no ground known a way on the ground gets no ramp", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const lines = [road, footway, west];
  setOutlineDecks([outline], lines);
  assert.equal(lines.length, 3);
  assert.deepEqual([west.line, west.deck], [[[-40, 5], [0, 5]], undefined]);
});

test("an approach with a deck is tilted to meet the bridge at whichever end is on it", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-10, 5], [0, 5]], deck: [97, 98] };
  setOutlineDecks([outline], [road, footway, west]);
  assert.deepEqual(west.deck, [97, 100]);
});

test("a ramp at a way's start goes down to the ground in an embankment or a cut, and the rest stays on the ground", () => {
  for (const [ground, made] of [[98, "deck"], [102, "floor"]] as const) {
    const { road, footway } = ways();
    const east: DeckLine = { bridge: false, line: [[100, 5], [140, 5]] };
    const lines = [road, footway, east];
    setOutlineDecks([outline], lines, () => ground, () => 0.08);
    assert.equal(lines.length, 4);
    assert.deepEqual(east.line[0], [100, 5]);
    assert.deepEqual([east[made]?.[0], east[made]?.at(-1)], [100, ground]);
    const rest = itemAt(lines, 3);
    assert.deepEqual([rest.line, rest.deck, rest.floor], [[lastOf(east.line), [140, 5]], undefined, undefined]);
  }
});

test("a ramp follows ground that rises over its straight slope", () => {
  const { road, footway } = ways();
  const west: DeckLine = { bridge: false, line: [[-40, 5], [0, 5]] };
  const lines = [road, footway, west];
  const moundTopM = 99.8;
  setOutlineDecks([outline], lines, (e) => (e > -22 && e < -18 ? moundTopM : 98), () => 0.08);
  assert.ok(Math.max(...heightsOf(itemAt(lines, 3))) === 100);
  assert.ok(heightsOf(itemAt(lines, 3)).includes(moundTopM));
});

test("a way too short for its ramps, under the ground at one end, has both steeper, each as long as its climb is of both", () => {
  const between: DeckLine = { bridge: false, line: [[40, 5], [50, 5]] };
  const lines = [span(0, 40, 100), span(50, 80, 103), between];
  setOutlineDecks([over(0, 40), over(50, 80)], lines, () => 101, () => 0.08);
  const up = itemAt(lines, 3);
  const oneThirdOfTheWay = 40 + 10 / 3;
  assert.ok(Math.abs(lastOf(between.line)[0] - oneThirdOfTheWay) < 0.01, `${lastOf(between.line)}`);
  assert.ok(Math.abs(firstOf(up.line)[0] - oneThirdOfTheWay) < 0.01);
  assert.deepEqual([between.floor?.[0], between.floor?.at(-1), up.deck?.[0], up.deck?.at(-1)], [100, 101, 101, 103]);
});

test("between two decks, only the ramp that would cross a way on the ground is left out", () => {
  for (const [crossingAtM, rampFromM, rampToM] of [[50, 115, 140], [130, 40, 65]] as const) {
    const between: DeckLine = { bridge: false, line: [[40, 5], [140, 5]] };
    const rails: DeckLine = { bridge: false, line: [[crossingAtM, -20], [crossingAtM, 20]] };
    const lines = [span(0, 40, 100), span(140, 180, 100), between, rails];
    setOutlineDecks([over(0, 40), over(140, 180)], lines, () => 98, () => 0.08);
    const ramps = lines.filter((l) => !l.bridge && l.deck);
    assert.deepEqual(ramps.map((r) => [firstOf(r.line)[0], lastOf(r.line)[0]]), [[rampFromM, rampToM]]);
    assert.equal(lines.length, 5);
  }
});

test("a way between two decks follows ground over the line between them, and a way ending there meets it", () => {
  for (const [groundUnderItM, heightM] of [[98, 100.5], [100.8, 100.8]] as const) {
    const between: DeckLine = { bridge: false, line: [[40, 5], [41, 5], [42, 5]] };
    const side: DeckLine = { bridge: false, line: [[41, 5], [41, 40]] };
    const lines = [span(0, 40, 100), span(42, 80, 101), between, side];
    setOutlineDecks([over(0, 40), over(42, 80)], lines, (e, n) => (e === 41 && n === 5 ? groundUnderItM : 98), () => 0.08);
    assert.deepEqual(between.deck, [100, heightM, 101]);
    assert.equal(side.deck?.[0], groundUnderItM === heightM ? undefined : heightM);
  }
});

test("a way reaching far before its outline goes from its own start to the deck at the outline's edge", () => {
  const { road } = ways();
  const long: DeckLine = { bridge: true, line: [[-30, -5], [100, -5]], deck: [94, 100] };
  setOutlineDecks([outline], [road, long]);
  const at = (x: number) => round(deckAt(long.line, long.deck ?? [], [x, -5]));
  assert.deepEqual([at(-30), at(-15), at(0), at(50)], [94, 97, 100, 100]);
});

test("a way leaving its outline and coming back climbs evenly over its whole way out, not by its place along the bridge", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 110] };
  const detour: DeckLine = { bridge: true, line: [[0, 5], [45, 5], [45, 20], [55, 20], [55, 5], [100, 5]], deck: [100, 104, 105, 106, 107, 110] };
  setOutlineDecks([outline], [road, detour]);
  const at = (p: Point) => deckAt(detour.line, detour.deck ?? [], p);
  assert.ok(at([45, 20]) - at([45, 10]) > 0.2, `${at([45, 10])} then ${at([45, 20])}`);
  assert.ok(at([55, 20]) - at([45, 20]) > 0.2);
});

test("a way reaching a little before a sloping outline starts at the same slope", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [100, 0]], deck: [100, 110] };
  const footway: DeckLine = { bridge: true, line: [[-4, 5], [100, 5]], deck: [99.6, 110] };
  setOutlineDecks([outline], [road, footway]);
  const at = (x: number) => deckAt(footway.line, footway.deck ?? [], [x, 5]);
  assert.ok(Math.abs((at(0) - at(-4)) / 4 - (at(50) - at(0)) / 50) < 0.001);
});

test("ways near an outline's ways but not joined to them change nothing of its deck", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [90, 0]], deck: [100, 100] };
  const approach: DeckLine = { bridge: false, line: [[0, 0], [-10, 0]], deck: [100, 100] };
  const under: DeckLine = { bridge: false, line: [[96, -20], [96, 20]], deck: [90, 90] };
  const passing: DeckLine = { bridge: false, line: [[99, -20], [99, 20]] };
  const { decks } = setOutlineDecks([outline], [road, approach, under, passing]);
  assert.ok(decks.every((d) => d.heights.every((h) => h === 100)));
  assert.equal(Math.round(areaOf(decks)), 102 * 20);
});

test("a way on the ground leading back beside a bridge's way takes none of the deck beside that way", () => {
  const road: DeckLine = { bridge: true, line: [[0, -5], [100, -5]], deck: [100, 100] };
  const back: DeckLine = { bridge: false, line: [[100, -5], [100, 4], [20, 4]] };
  const { decks } = setOutlineDecks([outline], [road, back]);
  assert.ok(middlesOf(decks).some(([e, n]) => e > 40 && e < 60 && n > 0));
});

test("an outline's deck has no triangles standing on edge where a further way is far lower", () => {
  const road: DeckLine = { bridge: true, line: [[0, 0], [90, 0]], deck: [100, 100] };
  const approach: DeckLine = { bridge: false, line: [[90, 0], [91, 0]], deck: [100, 100] };
  const further: DeckLine = { bridge: false, line: [[91, 0], [101, 0]], deck: [90, 90] };
  const { decks } = setOutlineDecks([outline], [road, approach, further]);
  assert.ok(decks.some((d) => d.heights.includes(90)));
  for (const deck of decks) {
    for (let i = 0; i < deck.triangles.length; i += 3) {
      const heights = deck.triangles.slice(i, i + 3).map((k) => itemAt(deck.heights, k));
      assert.ok(Math.max(...heights) - Math.min(...heights) < 5, `${heights}`);
    }
  }
});

test("a bridge at a slant to the compass is covered and climbs along itself as one running east does", () => {
  const angle = Math.PI / 6;
  const turned = ([x, y]: Point): Point => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
  const back = ([x, y]: Point): Point => [x * Math.cos(angle) + y * Math.sin(angle), -x * Math.sin(angle) + y * Math.cos(angle)];
  const slanted: BridgeOutline = { osm: "w5", polygon: { outer: outline.polygon.outer.map(turned), holes: [] } };
  const rising = (n: number): DeckLine => ({ bridge: true, line: [turned([0, n]), turned([100, n])], deck: [100, 110] });
  const { decks } = setOutlineDecks([slanted], [rising(0), rising(5)]);
  assert.equal(Math.round(areaOf(decks)), 102 * 20);
  for (const deck of decks) {
    const along = deck.vertices.map((p) => back(p)[0]);
    assert.ok(Math.max(...along) - Math.min(...along) <= 4 + 1e-9);
    deck.vertices.forEach((p, k) => {
      const [x, y] = back(p);
      assert.ok(x > -1.001 && x < 101.001 && Math.abs(y) < 10.001, `a vertex at ${x}, ${y}`);
      assert.ok(Math.abs(itemAt(deck.heights, k) - (100 + x / 10)) < 0.4, `${deck.heights[k]} at ${x}`);
    });
  }
});

test("a small hole is left open, also in one of two decks side by side", () => {
  const hole: Point[] = [[45, 4], [45, 6], [46, 6], [46, 4]];
  const notched: BridgeOutline = {
    osm: "r4",
    polygon: { outer: [[0, -10], [100, -10], [100, -0.5], [10, -0.5], [10, 0.5], [100, 0.5], [100, 10], [0, 10]], holes: [hole] },
  };
  const { decks } = setOutlineDecks([notched], [span(0, 100, 100)]);
  assert.ok(Math.abs(areaOf(decks) - (100 * 20 - 90 - 2)) < 1e-6, `${areaOf(decks)}`);
  assert.ok(!middlesOf(decks).some(([e, n]) => e > 45 && e < 46 && n > 4 && n < 6));
});

test("a line is on an outline by how much of its length is inside the outline itself", () => {
  const corner: Point[] = [[1000, 1000], [1100, 1000], [1100, 1010], [1010, 1010], [1010, 1100], [1000, 1100]];
  const polygon = { outer: corner, holes: [] };
  assert.equal(onOutline([[1010, 1005], [1090, 1005], [1090, 1015], [1090, 1025]], polygon), true);
  assert.equal(onOutline([[1090, 1005], [1095, 1005], [1099, 1005], [1099, 1090]], polygon), false);
  assert.equal(onOutline([[1030, 1030], [1080, 1080]], polygon), false);
});

test("a landmark beside any edge of a deck, or an area on it, stands on it; one standing already is left", () => {
  const { decks } = setOutlineDecks([outline], [span(0, 100, 100)]);
  const square: Point[] = [[49, -1], [51, -1], [51, 1], [49, 1]];
  const landmarks: { point: Point; base?: number; outline?: Point[] }[] = [
    { point: [50, 10.5] },
    { point: [50, -10.5] },
    { point: [-1.5, 0] },
    { point: [101.5, 0] },
    { point: [50, 0], outline: square },
    { point: [60, 10.5], base: 103 },
  ];
  assert.equal(standOnDecks(decks, [], [], [], landmarks).landmarks, 5);
  assert.deepEqual(landmarks.map((l) => l.base && round(l.base)), [100, 100, 100, 100, 100, 103]);
  assert.deepEqual([landmarks[4]?.point, landmarks[5]?.point], [[50, 0], [60, 10.5]]);
});

test("a landmark keeps its place over a way far under the deck", () => {
  const { decks } = setOutlineDecks([outline], [span(0, 100, 100)]);
  const landmarks: { point: Point; base?: number }[] = [{ point: [50, 0] }];
  standOnDecks(decks, [], [], [], landmarks, [{ kind: "secondary", width: 7, line: [[50, -30], [50, 30]], deck: [94, 94] }]);
  assert.deepEqual(landmarks.map((l) => [l.point, l.base && round(l.base)]), [[[50, 0], 100]]);
});

test("a landmark by a deck too narrow to give it room all round stands at its edge", () => {
  const thin: BridgeOutline = { osm: "w6", polygon: { outer: [[0, -0.6], [100, -0.6], [100, 0.6], [0, 0.6]], holes: [] } };
  const { decks } = setOutlineDecks([thin], [{ bridge: true, line: [[0, 0], [100, 0]], deck: [100, 100] }]);
  const landmarks: { point: Point; base?: number }[] = [{ point: [50, 1.2] }];
  assert.equal(standOnDecks(decks, [], [], [], landmarks).landmarks, 1);
  assert.deepEqual(landmarks.map((l) => [l.point, l.base && round(l.base)]), [[[50, 0.6], 100]]);
});

test("a bicycle parking on the ground's own layer is under the deck", () => {
  const { decks } = setOutlineDecks([outline], [span(0, 100, 100)]);
  assert.equal(standOnDecks(decks, [], [], [], [], [], [], [{ point: [50, 8], layer: 0 }]).parkings, 0);
});
