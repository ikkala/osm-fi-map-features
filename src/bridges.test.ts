import assert from "node:assert/strict";
import { test } from "node:test";
import { deckAt, setBridgeDecks, type BridgeLine } from "./bridges.ts";
import type { Point } from "./geometry.ts";
import type { Rail, Road } from "./osm.ts";
import { defined } from "./testing.ts";
import { leastDecks } from "./underbridges.ts";
import { DECK_THICKNESS_M, GRADE, userOf, type Way } from "./ways.ts";

const RISER_M = 0.16;
const heightAt = (e: number) => (e > 10 && e < 30 ? 90 : e <= 10 ? 100 : 104);

test("a bridge deck runs straight from the ground at one end to the other", () => {
  const bridge: BridgeLine = { bridge: true, line: [[10, 0], [20, 0], [30, 0]] };
  const road: BridgeLine = { bridge: false, line: [[0, 0], [10, 0]] };
  setBridgeDecks([road, bridge], heightAt);
  assert.deepEqual(bridge.deck, [100, 102, 104]);
  assert.equal(road.deck, undefined);
});

test("bridge ways that meet end to end form one span, whichever way they are drawn", () => {
  const a: BridgeLine = { bridge: true, line: [[20, 0], [10, 0]] };
  const b: BridgeLine = { bridge: true, line: [[20, 0], [25, 0]] };
  const c: BridgeLine = { bridge: true, line: [[30, 0], [25, 0]] };
  setBridgeDecks([b, c, a], heightAt);
  assert.deepEqual(a.deck, [102, 100]);
  assert.deepEqual(b.deck, [102, 103]);
  assert.deepEqual(c.deck, [104, 103]);
});

test("a short bridge over a hollow wider than it takes its ends' height up the ways leading on", () => {
  const cut = (e: number) => (e <= -6 || e >= 13 ? 102 : e < 0 ? 97 + (5 * -e) / 6 : e > 7 ? 97 + (5 * (e - 7)) / 6 : 97);
  const west: BridgeLine = { bridge: false, line: [[-40, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [7, 0]] };
  const drawnToBridge: BridgeLine = { bridge: false, line: [[40, 0], [7, 0]] };
  const lines = [west, bridge, drawnToBridge];
  setBridgeDecks(lines, cut);
  assert.deepEqual(bridge.deck, [102, 102]);
  assert.equal(lines.length, 5);
  assert.deepEqual(west.line, [[-40, 0], [-6, 0]]);
  assert.deepEqual(drawnToBridge.line, [[40, 0], [13, 0]]);
  const [westRamp, eastRamp] = lines.slice(3);
  assert.deepEqual([westRamp.line, westRamp.deck, westRamp.bridge], [[[-6, 0], [0, 0]], [102, 102], false]);
  assert.deepEqual([eastRamp.line, eastRamp.deck], [[[13, 0], [7, 0]], [102, 102]]);
});

test("a bridge's end at the bottom of a hollow reaching past it takes its height from where the ground stops rising", () => {
  const hollow = (e: number) => (e >= -4 ? 100 : e <= -18 ? 110 : 100 + ((-4 - e) * 10) / 14);
  const west: BridgeLine = { bridge: false, line: [[-60, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [10, 0]] };
  const lines = [west, bridge];
  setBridgeDecks(lines, hollow);
  assert.deepEqual(bridge.deck, [110, 100]);
  assert.deepEqual(west.line, [[-60, 0], [-18, 0]]);
});

test("a bridge ending short of its outline's edge takes its end's height from the ground past the edge", () => {
  const ground = (e: number) => (e > -10 ? 98.4 + Math.min(0.3, Math.max(0, -e) * 0.1) : 100);
  const deckEndHeight = (outlineEdge: number | undefined) => {
    const west: BridgeLine = { bridge: false, line: [[-60, 0], [0, 0]] };
    const bridge: BridgeLine = { bridge: true, line: [[0, 0], [10, 0]] };
    setBridgeDecks([west, bridge], ground, undefined, undefined, { least: () => [], grade: () => 0, inOutline: ([e]) => outlineEdge !== undefined && e > outlineEdge });
    return { height: defined(bridge.deck)[0], roadFrom: west.line[1][0] };
  };
  assert.deepEqual(deckEndHeight(-9), { height: 100, roadFrom: -10 });
  assert.deepEqual(deckEndHeight(-60), deckEndHeight(undefined));
});

test("the ground falling away from a bridge's end leaves the ways leading on as they are", () => {
  const road: BridgeLine = { bridge: false, line: [[0, 0], [10, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[10, 0], [20, 0], [30, 0]] };
  const lines = [road, bridge];
  setBridgeDecks(lines, heightAt);
  assert.equal(lines.length, 2);
  assert.equal(road.deck, undefined);
});

test("a deck runs straight over the model's hump under it (the terrain is cut under the deck)", () => {
  const hill = (e: number) => (e === 5 ? 120 : 100);
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [5, 0], [10, 0]] };
  setBridgeDecks([bridge], hill);
  assert.deepEqual(bridge.deck, [100, 100, 100]);
});

test("deckAt interpolates along the nearest segment", () => {
  const line: Point[] = [[0, 0], [10, 0], [10, 10]];
  const deck = [100, 110, 90];
  assert.equal(deckAt(line, deck, [5, 0]), 105);
  assert.equal(deckAt(line, deck, [10, 5]), 100);
  assert.equal(deckAt(line, deck, [0, 0]), 100);
});

test("a junction on a bridge (a ramp leaving it) hangs between the bridge's ends, not on the ground under it", () => {
  const ground = (e: number) => (e <= 0 || e >= 100 ? 100 : 80);
  const west: BridgeLine = { bridge: true, line: [[0, 0], [50, 0]] };
  const east: BridgeLine = { bridge: true, line: [[50, 0], [100, 0]] };
  const ramp: BridgeLine = { bridge: true, line: [[50, 0], [100, 20]] };
  const lines = [{ bridge: false, line: [[-20, 0], [0, 0]] satisfies Point[] }, west, east, ramp, { bridge: false, line: [[100, 0], [120, 0]] satisfies Point[] }];
  setBridgeDecks(lines, ground);
  const round = (deck: number[] | undefined) => deck?.map((h) => Math.round(h * 100) / 100);
  assert.deepEqual([round(west.deck), round(east.deck), round(ramp.deck)], [[100, 100], [100, 100], [100, 100]]);
});

test("a bridge's end meeting only ways indoors (going into a building) takes no height from the ground: the deck runs level from its other end", () => {
  const ground = (e: number) => (e <= 0 ? 120 : 100);
  const hillside: BridgeLine = { bridge: false, line: [[-20, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [70, 0]] };
  setBridgeDecks([hillside, bridge], ground, (p) => p[0] === 70);
  assert.deepEqual(bridge.deck, [120, 120]);
  const withoutIndoors: BridgeLine = { bridge: true, line: [[0, 0], [70, 0]] };
  setBridgeDecks([{ bridge: false, line: [[-20, 0], [0, 0]] }, withoutIndoors], ground);
  assert.deepEqual(withoutIndoors.deck, [120, 100]);
});

test("steps from a bridge down to the ground give the deck its height there, the deck rising to it and down again", () => {
  const ground = () => 100;
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [30, 0], [60, 0], [100, 0]] };
  const steps: BridgeLine = { bridge: false, line: [[60, 0], [60, 20]], stepCount: 32, incline: "down" };
  const stepsTop = 100 + 32 * RISER_M;
  setBridgeDecks([bridge, steps], ground);
  const at = (e: number) => Math.round(deckAt(bridge.line, bridge.deck ?? [], [e, 0]) * 100) / 100;
  // the crest's curve rounds the deck a little under the steps' height
  assert.deepEqual([at(0), at(30), at(100)], [100, 102.56, 100]);
  assert.ok(at(60) > stepsTop - 1.1 && at(60) < stepsTop);
});

test("steps drawn up to a bridge count the same, and a height under the line through the others does not bend the deck down", () => {
  const ground = (e: number) => (e >= 100 ? 110 : 100);
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  const steps: BridgeLine = { bridge: false, line: [[50, 20], [50, 0]], stepCount: 12, incline: "up" };
  assert.ok(100 + 12 * RISER_M < 105);
  setBridgeDecks([bridge, steps], ground);
  assert.deepEqual(bridge.deck, [100, 105, 110]);
});

test("steps up to a bridge's end lead on from the deck's height they tell, not the ground's there", () => {
  const ground = (e: number) => 100 + Math.max(0, -e) * 0.15;
  const steps: BridgeLine = { bridge: false, line: [[-8, 0], [0, 0]], stepCount: 6, incline: "up" };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const lines = [steps, bridge];
  setBridgeDecks(lines, ground);
  const told = bridge.deck?.[0];
  assert.ok(told !== undefined && told > ground(-8));
  const top = lines.filter((l) => l.stepCount !== undefined && l.deck !== undefined).map((l) => l.deck?.[l.line.findIndex((p) => p[0] === 0)]);
  assert.deepEqual(top, [told]);
});

test("steps without a count or a way they climb give no height", () => {
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  const counted: BridgeLine = { bridge: false, line: [[50, 0], [50, 20]], incline: "down" };
  const unsure: BridgeLine = { bridge: false, line: [[50, 0], [50, -20]], stepCount: 30 };
  setBridgeDecks([bridge, counted, unsure], () => 100);
  assert.deepEqual(bridge.deck, [100, 100, 100]);
});

test("a deck's crest is rounded, so it bends no more than 0.2 m over 10 m either way, and stays near the steps' height", () => {
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  const steps: BridgeLine = { bridge: false, line: [[50, 0], [50, 20]], stepCount: 10, incline: "down" };
  const stepsTop = 100 + 10 * RISER_M;
  setBridgeDecks([bridge, steps], () => 100);
  const deck = bridge.deck ?? [];
  const at = (e: number) => deckAt(bridge.line, deck, [e, 0]);
  for (let e = 10; e <= 90; e += 1) {
    assert.ok(Math.abs(at(e) - (at(e - 10) + at(e + 10)) / 2) <= 0.2 + 1e-6, `bends at ${e}`);
  }
  assert.ok(at(50) > stepsTop - 0.3 && at(50) <= stepsTop);
  assert.deepEqual([deck[0], deck[deck.length - 1]], [100, 100]);
});

test("a way through a building between two bridges' ends carries the span on through it, level with them, not down to the ground", () => {
  const ground = (e: number) => (e <= -45 ? 89 : e >= 30 ? 90 : 84);
  const east: BridgeLine = { bridge: true, line: [[-45, 0], [0, 0]] };
  const through: BridgeLine = { bridge: false, line: [[0, 0], [12, 0]] };
  const west: BridgeLine = { bridge: true, line: [[12, 0], [30, 0]] };
  setBridgeDecks([east, through, west], ground, () => false, (l) => l === through);
  const at = (l: BridgeLine, e: number) => Math.round(deckAt(l.line, l.deck ?? [], [e, 0]) * 100) / 100;
  assert.deepEqual([at(east, -45), at(east, 0), at(through, 6), at(west, 30)], [89, 89.6, 89.68, 90]);
  const notBetweenBridges: BridgeLine = { bridge: false, line: [[100, 0], [110, 0]] };
  setBridgeDecks([notBetweenBridges], ground, () => false, () => true);
  assert.equal(notBetweenBridges.deck, undefined);
});

test("a way above the ground that is no bridge, where steps come up to its end, is carried at the height they tell", () => {
  const ground = (e: number, n: number) => (e <= 0 ? 103.2 : n < -5 ? 98.15 : 98.9);
  const street: BridgeLine = { bridge: false, line: [[-10, 0], [0, 0]] };
  const straight: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [13, 0]] };
  const spiral: BridgeLine = { bridge: false, line: [[13, 0], [16, -3], [13, -6], [10, -3], [13, -10]], stepCount: 24, incline: "down" };
  const footway: BridgeLine = { bridge: false, line: [[13, -10], [20, -10]] };
  setBridgeDecks([street, straight, spiral, footway], ground);
  const at = (l: BridgeLine, p: Point) => Math.round(deckAt(l.line, l.deck ?? [], p) * 100) / 100;
  assert.deepEqual([at(straight, [0, 0]), at(straight, [13, 0])], [103.2, 101.99]);
  assert.deepEqual([spiral.deck, street.deck, footway.deck], [undefined, undefined, undefined]);
});

test("a way above the ground that steps come up to, ending where no way goes on, runs level from where they come up", () => {
  const landing: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [2, 0]] };
  const steps: BridgeLine = { bridge: false, layer: 1, line: [[0, -5], [0, 0]], stepCount: 16, incline: "up" };
  setBridgeDecks([landing, steps], () => 100);
  assert.deepEqual(landing.deck?.map((h) => Math.round(h * 100) / 100), [102.56, 102.56]);
  assert.equal(steps.deck, undefined);
});

test("steps up to a way above the ground do not lift it where a way on the ground meets them, nor by less than half a metre", () => {
  const onGround = (): BridgeLine[] => [
    { bridge: false, layer: 1, line: [[0, 0], [10, 0]] },
    { bridge: false, line: [[0, -5], [0, 0]], stepCount: 16, incline: "up" },
  ];
  const [met, upMet] = onGround();
  const path: BridgeLine = { bridge: false, line: [[0, 0], [-10, 0]] };
  setBridgeDecks([met, upMet, path], () => 100);
  assert.equal(met.deck, undefined);
  const near: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [10, 0]] };
  const few: BridgeLine = { bridge: false, line: [[0, -5], [0, 0]], stepCount: 3, incline: "up" };
  setBridgeDecks([near, few], (_e, n) => (n < -1 ? 100 : 100.4));
  assert.equal(near.deck, undefined);
});

test("steps lift a way above the ground only from a way on the ground or a dead end: not a landing two flights tell apart", () => {
  const ground = (e: number) => (e < 0 ? 137 : e > 20 ? 152.6 : 140);
  const lower: BridgeLine = { bridge: false, layer: 1, line: [[-5, 0], [0, 0]], stepCount: 27, incline: "up" };
  const landing: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [7, 0]] };
  const upper: BridgeLine = { bridge: false, layer: 1, line: [[7, 0], [25, 0]], stepCount: 40, incline: "up" };
  const [toldByLower, toldByUpper] = [137 + 27 * RISER_M, 152.6 - 40 * RISER_M];
  assert.ok(toldByUpper - toldByLower > 4);
  setBridgeDecks([lower, landing, upper], ground);
  assert.deepEqual([lower.deck, landing.deck, upper.deck], [undefined, undefined, undefined]);
});

test("the end of a way above the ground that a way on the ground passes through takes the ground's height there", () => {
  const ground = (e: number, n: number) => (e <= 0 ? 103.2 : n < -5 ? 98.15 : 98.9);
  const street: BridgeLine = { bridge: false, line: [[0, -10], [0, 0], [0, 10]] };
  const straight: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [13, 0]] };
  const spiral: BridgeLine = { bridge: false, line: [[13, 0], [16, -3], [13, -6], [10, -3], [13, -10]], stepCount: 24, incline: "down" };
  setBridgeDecks([street, straight, spiral], ground);
  assert.deepEqual(straight.deck?.map((h) => Math.round(h * 100) / 100), [103.2, 101.99]);
  assert.equal(street.deck, undefined);
});

test("a boardwalk's deck follows the ground a little over it, not straight from one end to the other", () => {
  const wideHollow = (e: number) => (e <= 10 || e >= 40 ? 100 : e < 15 ? 100 - (2 * (e - 10)) / 5 : e > 35 ? 100 - (2 * (40 - e)) / 5 : 98);
  const boardwalk: BridgeLine = { bridge: true, boardwalk: true, line: [[0, 0], [50, 0]] };
  const path: BridgeLine = { bridge: false, line: [[50, 0], [60, 0]] };
  setBridgeDecks([boardwalk, path], wideHollow);
  const deck = defined(boardwalk.deck);
  const at = (e: number) => Math.round(deckAt(boardwalk.line, deck, [e, 0]) * 100) / 100;
  assert.deepEqual([at(0), at(5), at(12.5), at(25), at(37.5), at(50)], [100.3, 100.3, 99.3, 98.3, 99.3, 100.3]);
  assert.ok(boardwalk.line.length > 2 && boardwalk.line.length < 12);
  assert.equal(path.deck, undefined);
});

test("a boardwalk keeps level over a ditch narrower than it spans", () => {
  const ditch = (e: number) => (e > 18 && e < 22 ? 99 : 100);
  const boardwalk: BridgeLine = { bridge: true, boardwalk: true, line: [[0, 0], [20, 0], [40, 0]] };
  setBridgeDecks([boardwalk], ditch);
  assert.deepEqual(boardwalk.deck, [100.3, 100.3, 100.3]);
  assert.equal(boardwalk.line.length, 3);
});

test("a bridge way ending on another bridge's inner point takes the deck's height there, not the ground's under it", () => {
  const ground = (e: number) => (e <= 0 || e >= 100 ? 100 : 80);
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  const leaving: BridgeLine = { bridge: true, line: [[50, 0], [50, 30]] };
  // the way leaving is listed first, so that its deck has to wait for the bridge's
  setBridgeDecks([leaving, bridge], ground);
  assert.deepEqual(bridge.deck, [100, 100, 100]);
  assert.deepEqual(leaving.deck, [100, 80]);
});

test("steps up to a landing beside a bridge give the bridge's deck its height there and lie level with it, but not over a long way to it", () => {
  const stepsTop = 100 + 30 * RISER_M;
  const decks = (length: number) => {
    const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
    const landing: BridgeLine = { bridge: true, line: [[50, length], [50, 0]] };
    const steps: BridgeLine = { bridge: false, line: [[50, length + 10], [50, length]], stepCount: 30, incline: "up" };
    setBridgeDecks([landing, bridge, steps], () => 100);
    return { middle: bridge.deck?.[bridge.line.findIndex(([e]) => e === 50)], landing: landing.deck?.[0] };
  };
  // the crest's curve rounds the deck a little under what the steps tell
  const near = decks(8);
  assert.ok(near.middle !== undefined && near.middle > 103 && near.middle <= stepsTop, String(near.middle));
  assert.ok(near.landing !== undefined && Math.abs(near.landing - near.middle) < 1e-9, String(near.landing));
  assert.equal(decks(40).middle, 100);
});

test("a bridge ending on a boardwalk starts at the boardwalk's deck", () => {
  const ground = (e: number) => (e > 22 && e < 28 ? 97 : 100);
  const boardwalk: BridgeLine = { bridge: true, boardwalk: true, line: [[0, 0], [20, 0]] };
  const footbridge: BridgeLine = { bridge: true, line: [[20, 0], [30, 0]] };
  setBridgeDecks([footbridge, boardwalk], ground);
  assert.deepEqual(footbridge.deck, [100.3, 100]);
  assert.deepEqual(boardwalk.deck, [100.3, 100.3]);
});

test("a boardwalk with a floor (a ramp down to a tunnel) is decked as a bridge, its points kept, and no longer told a boardwalk", () => {
  const ground = () => 100;
  const ramp: BridgeLine = { bridge: true, boardwalk: true, floor: [100, 99], line: [[0, 0], [20, 0]] };
  setBridgeDecks([ramp], ground);
  assert.deepEqual([ramp.line, ramp.deck, ramp.boardwalk], [[[0, 0], [20, 0]], [100, 100], undefined]);
});

test("a deck rises over a way under it to the room OSM tells, easing back at its grade, its landings and approaches rising where that grade cannot reach them", () => {
  const flat = () => 100;
  const west: BridgeLine = { bridge: false, line: [[-100, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const east: BridgeLine = { bridge: false, line: [[60, 0], [160, 0]] };
  const lines = [west, bridge, east];
  const least = (l: BridgeLine) => (l === bridge ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, 0] satisfies Point, h: 106 })) : []);
  setBridgeDecks(lines, flat, undefined, undefined, { least, grade: () => 0.1 });
  const deck = defined(bridge.deck);
  const at = (e: number) => deckAt(bridge.line, deck, [e, 0]);
  assert.ok(Math.abs(at(50) - 106) < 1e-9 && Math.abs(at(48) - 106) < 1e-9);
  assert.ok(Math.abs(at(30) - 104.2) < 1e-9);
  assert.ok(Math.abs(at(60) - 105.2) < 1e-9 && Math.abs(at(0) - 101.2) < 1e-9);
  const ramps = lines.filter((l) => !l.bridge && l.deck);
  assert.equal(ramps.length, 2);
  const eastRamp = defined(ramps.find((l) => l.line.some(([e]) => e > 60)));
  assert.deepEqual(eastRamp.line, [[60, 0], [112, 0]]);
  assert.ok(Math.abs(defined(eastRamp.deck)[0] - 105.2) < 1e-9 && Math.abs(defined(eastRamp.deck)[1] - 100) < 1e-9);
  const westRamp = defined(ramps.find((l) => l.line.some(([e]) => e < 0)));
  assert.ok(Math.abs(Math.min(...westRamp.line.map(([e]) => e)) + 12) < 1e-9);
});

test("a railway's deck rises over a road with the room OSM tells, its approaches climbing at the railway's grade; with none told it stays", () => {
  const flat = () => 100;
  const build = (clearance?: number) => {
    const rail = (line: Point[], bridge = false): Rail => ({ osm: "w1", kind: "tram", layer: bridge ? 1 : 0, bridge, tunnel: false, line });
    const west = rail([[-300, 0], [0, 0]]);
    const bridge = rail([[0, 0], [40, 0]], true);
    const east = rail([[40, 0], [340, 0]]);
    const road: Road = { osm: "w2", kind: "primary", width: 9, layer: 0, bridge: false, tunnel: false, line: [[20, -60], [20, 60]], ...(clearance !== undefined && { clearance }) };
    const rails = [west, bridge, east];
    const least = leastDecks([...rails, road], flat);
    setBridgeDecks(rails, flat, undefined, undefined, { least: (l: Way) => least.get(l) ?? [], grade: (l: Way) => GRADE[userOf(l)] });
    return { rails, bridge, road };
  };
  const { rails, bridge, road } = build(5);
  const at = (e: number) => deckAt(bridge.line, defined(bridge.deck), [e, 0]);
  const top = 100 + 5 + DECK_THICKNESS_M;
  assert.ok(Math.abs(at(20) - top) < 1e-9);
  const landing = at(0);
  assert.ok(landing > 100 && Math.abs(at(40) - landing) < 1e-9 && Math.abs(top - landing - GRADE.trams * 14) < 1e-9);
  const ramps = rails.filter((l) => !l.bridge && l.deck);
  assert.equal(ramps.length, 2);
  const reach = (landing - 100) / GRADE.trams;
  for (const ramp of ramps) {
    const far = ramp.line.reduce((a, p) => (Math.abs(p[0] - 20) > Math.abs(a[0] - 20) ? p : a));
    assert.ok(Math.abs(Math.abs(far[0] - 20) - 20 - reach) < 1e-6);
    assert.ok(Math.abs(Math.max(...defined(ramp.deck)) - landing) < 1e-9 && Math.abs(Math.min(...defined(ramp.deck)) - 100) < 1e-9);
  }
  assert.equal(road.deck, undefined);
  const withoutRoomTold = build();
  assert.deepEqual(withoutRoomTold.bridge.deck, [100, 100]);
  assert.equal(withoutRoomTold.rails.filter((l) => !l.bridge && l.deck).length, 0);
});

test("a deck high enough over the way under it stays as it is", () => {
  const bridge: BridgeLine = { bridge: true, line: [[10, 0], [20, 0], [30, 0]] };
  const road: BridgeLine = { bridge: false, line: [[0, 0], [10, 0]] };
  setBridgeDecks([road, bridge], heightAt, undefined, undefined, { least: () => [{ p: [20, 0], h: 101 }], grade: () => 0.2 });
  assert.deepEqual(bridge.deck, [100, 102, 104]);
  assert.equal(road.deck, undefined);
});

test("an embankment goes on over the end of a way where only one other goes on, and stops short of a junction", () => {
  const build = (...more: BridgeLine[]) => {
    const west: BridgeLine = { bridge: false, line: [[-100, 0], [0, 0]] };
    const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
    const near: BridgeLine = { bridge: false, line: [[60, 0], [70, 0]] };
    const far: BridgeLine = { bridge: false, line: [[170, 0], [70, 0]] };
    const lines = [west, bridge, near, far, ...more];
    const least = (l: BridgeLine) => (l === bridge ? [{ p: [30, 0] satisfies Point, h: 106 }] : []);
    setBridgeDecks(lines, () => 100, undefined, undefined, { least, grade: () => 0.1 });
    return { lines, bridge, near, far };
  };
  const { lines, bridge, near, far } = build();
  const rounded = (heights: number[] | undefined) => heights?.map((h) => Math.round(h * 1000) / 1000);
  assert.ok(Math.abs(deckAt(bridge.line, defined(bridge.deck), [30, 0]) - 106) < 1e-9);
  assert.deepEqual(rounded(near.deck), [103, 102]);
  const foot = defined(lines.find((l) => l !== near && l.deck && l.line.some(([e]) => e === 70)));
  assert.deepEqual([foot.line.map(([e]) => Math.round(e)), rounded(foot.deck)], [[90, 70], [100, 102]]);
  assert.equal(far.deck, undefined);
  const met = build({ bridge: false, line: [[70, 0], [70, 40]] });
  assert.deepEqual(rounded(met.near.deck), [101, 100]);
  assert.equal(met.lines.filter((l) => !l.bridge && l.deck && l.line.some(([e]) => e > 70)).length, 0);
});

test("a landing rises no more than its embankment can come down at the grade by a way of other users it crosses", () => {
  const [crossedM, grade] = [5, 0.1];
  const flat = () => 100;
  const west: BridgeLine = { bridge: false, line: [[-100, 0], [-crossedM, 0], [0, 0]] };
  const street: BridgeLine = { bridge: false, line: [[-crossedM, -20], [-crossedM, 0], [-crossedM, 20]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const east: BridgeLine = { bridge: false, line: [[60, 0], [160, 0]] };
  const least = (l: BridgeLine) => (l === bridge ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, 0] satisfies Point, h: 106 })) : []);
  const crosses = (l: BridgeLine, [e, n]: Point) => l === west && e === -crossedM && n === 0;
  setBridgeDecks([west, street, bridge, east], flat, undefined, undefined, { least, grade: () => grade, crosses });
  const deck = defined(bridge.deck);
  const at = (e: number) => deckAt(bridge.line, deck, [e, 0]);
  assert.ok(Math.abs(at(0) - (100 + crossedM * grade)) < 1e-9);
  // short of the room, as the deck is no steeper than the grade from there
  assert.ok(Math.abs(at(48) - 105.3) < 1e-9 && at(50) < 106);
  assert.deepEqual(street.deck, undefined);
});

test("tracks on one bridge outline rise together: the lowest cap of their landings bounds them all, their approaches embanked at the grade", () => {
  // the street crosses only the north track's west approach, 5 m out: both west landings may rise 0.5 m
  const flat = () => 100;
  const track = (n: number) => {
    const west: BridgeLine = { bridge: false, line: [[-100, n], [-5, n], [0, n]] };
    const bridge: BridgeLine = { bridge: true, line: [[0, n], [60, n]] };
    const east: BridgeLine = { bridge: false, line: [[60, n], [160, n]] };
    return { west, bridge, east };
  };
  const [north, south] = [track(0), track(4)];
  const street: BridgeLine = { bridge: false, line: [[-5, -20], [-5, 0]] };
  const bridges = [north.bridge, south.bridge];
  const least = (l: BridgeLine) => (bridges.includes(l) ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, l.line[0][1]] satisfies Point, h: 106 })) : []);
  const crosses = (l: BridgeLine, [e, n]: Point) => l === north.west && e === -5 && n === 0;
  const lines = [...Object.values(north), ...Object.values(south), street];
  setBridgeDecks(lines, flat, undefined, undefined, { least, grade: () => 0.1, crosses, outline: (l) => (bridges.includes(l) ? "w9" : undefined) });
  for (const e of [0, 20, 48, 50, 60]) {
    const [a, b] = bridges.map((l) => deckAt(l.line, defined(l.deck), [e, l.line[0][1]]));
    assert.ok(Math.abs(a - b) < 1e-9, `${e}: ${a} and ${b}`);
  }
  assert.ok(Math.abs(deckAt(south.bridge.line, defined(south.bridge.deck), [0, 4]) - 100.5) < 1e-9);
  for (const l of lines.filter((l) => !l.bridge && l.deck)) {
    const deck = defined(l.deck);
    for (let i = 1; i < l.line.length; i++) {
      const run = Math.hypot(l.line[i][0] - l.line[i - 1][0], l.line[i][1] - l.line[i - 1][1]);
      assert.ok(Math.abs(deck[i] - deck[i - 1]) <= 0.1 * run + 1e-9);
    }
  }
});

test("a deck rising for the room gets a point once where both its crests and the room put one", () => {
  const west: BridgeLine = { bridge: false, line: [[-100, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const east: BridgeLine = { bridge: false, line: [[60, 0], [160, 0]] };
  const least = (l: BridgeLine) => (l === bridge ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, 0] satisfies Point, h: 105 })) : []);
  setBridgeDecks([west, bridge, east], () => 100, undefined, undefined, { least, grade: () => 0.1 });
  assert.ok(bridge.line.every((p, i) => i === 0 || Math.hypot(p[0] - bridge.line[i - 1][0], p[1] - bridge.line[i - 1][1]) > 1e-6));
});

test("bridge lines meeting end to end where a way on the ground leads on land there: two decks, not one over it", () => {
  const valley = (e: number) => 100 + Math.abs(e - 20) / 5;
  const a: BridgeLine = { bridge: true, line: [[0, 0], [10, 0], [20, 0]] };
  const b: BridgeLine = { bridge: true, line: [[20, 0], [30, 0], [40, 0]] };
  const path: BridgeLine = { bridge: false, line: [[20, 0], [20, -30]] };
  const lines = [{ bridge: false, line: [[-20, 0], [0, 0]] satisfies Point[] }, a, b, { bridge: false, line: [[40, 0], [60, 0]] satisfies Point[] }, path];
  setBridgeDecks(lines, valley);
  assert.ok(Math.abs(defined(a.deck)[2] - 100) < 1e-9 && Math.abs(defined(b.deck)[0] - 100) < 1e-9);
  assert.equal(path.deck, undefined);
});
