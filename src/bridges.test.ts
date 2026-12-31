import assert from "node:assert/strict";
import { test } from "node:test";
import { deckAt, setBridgeDecks, type BridgeLine } from "./bridges.ts";
import type { Point } from "./geometry.ts";
import type { Rail, Road } from "./osm.ts";
import { defined } from "./testing.ts";
import { leastDecks } from "./underbridges.ts";
import { DECK_THICKNESS_M, GRADE, userOf, type Way } from "./ways.ts";

// a river 10 m below the banks between e = 10 and e = 30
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
  // an embankment at 102 with a road cut to 97 under e = 0 .. 7, smoothed out to e = -6 .. 13
  const cut = (e: number) => (e <= -6 || e >= 13 ? 102 : e < 0 ? 97 + (5 * -e) / 6 : e > 7 ? 97 + (5 * (e - 7)) / 6 : 97);
  const west: BridgeLine = { bridge: false, line: [[-40, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [7, 0]] };
  // drawn towards the bridge
  const east: BridgeLine = { bridge: false, line: [[40, 0], [7, 0]] };
  const lines = [west, bridge, east];
  setBridgeDecks(lines, cut);
  assert.deepEqual(bridge.deck, [102, 102]);
  // the approaches are split off, up to where the ground stops rising (6 m on)
  assert.equal(lines.length, 5);
  assert.deepEqual(west.line, [[-40, 0], [-6, 0]]);
  assert.deepEqual(east.line, [[40, 0], [13, 0]]);
  const [westRamp, eastRamp] = lines.slice(3);
  assert.deepEqual([westRamp.line, westRamp.deck, westRamp.bridge], [[[-6, 0], [0, 0]], [102, 102], false]);
  assert.deepEqual([eastRamp.line, eastRamp.deck], [[[13, 0], [7, 0]], [102, 102]]);
});

test("a bridge's end at the bottom of a hollow reaching past it takes its height from where the ground stops rising", () => {
  // the hollow's level bottom at 100 goes on 4 m past the bridge's west end; the bank rises to 110 by e = -18
  const hollow = (e: number) => (e >= -4 ? 100 : e <= -18 ? 110 : 100 + ((-4 - e) * 10) / 14);
  const west: BridgeLine = { bridge: false, line: [[-60, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [10, 0]] };
  const lines = [west, bridge];
  setBridgeDecks(lines, hollow);
  // the east end, with no way on, stays on the ground
  assert.deepEqual(bridge.deck, [110, 100]);
  assert.deepEqual(west.line, [[-60, 0], [-18, 0]]);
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
  // ground 100 at both ends, 80 under the middle, where a ramp leaves the bridge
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
  // a footbridge from a hillside at 120 to a tower on the ground at 100 below, which the ways indoors go into
  const ground = (e: number) => (e <= 0 ? 120 : 100);
  const hillside: BridgeLine = { bridge: false, line: [[-20, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [70, 0]] };
  setBridgeDecks([hillside, bridge], ground, (p) => p[0] === 70);
  assert.deepEqual(bridge.deck, [120, 120]);
  // without them it runs down to the ground at the tower
  const again: BridgeLine = { bridge: true, line: [[0, 0], [70, 0]] };
  setBridgeDecks([{ bridge: false, line: [[-20, 0], [0, 0]] }, again], ground);
  assert.deepEqual(again.deck, [120, 100]);
});

test("steps from a bridge down to the ground give the deck its height there, the deck rising to it and down again", () => {
  const ground = () => 100;
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [30, 0], [60, 0], [100, 0]] };
  // 32 steps down from the bridge at e 60 to the ground 20 m off: 32 * 0.16 = 5.12 m
  const steps: BridgeLine = { bridge: false, line: [[60, 0], [60, 20]], stepCount: 32, incline: "down" };
  setBridgeDecks([bridge, steps], ground);
  const at = (e: number) => Math.round(deckAt(bridge.line, bridge.deck ?? [], [e, 0]) * 100) / 100;
  // straight up to the crest's curve (e 40 .. 80 here), which rounds it a little under the steps' height
  assert.deepEqual([at(0), at(30), at(100)], [100, 102.56, 100]);
  assert.ok(at(60) > 105.12 - 1.1 && at(60) < 105.12);
});

test("steps drawn up to a bridge count the same, and a height under the line through the others does not bend the deck down", () => {
  const ground = (e: number) => (e >= 100 ? 110 : 100);
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  // up 12 steps from the ground at 100 m to the bridge's middle: 101.92, under the straight line's 105
  const steps: BridgeLine = { bridge: false, line: [[50, 20], [50, 0]], stepCount: 12, incline: "up" };
  setBridgeDecks([bridge, steps], ground);
  assert.deepEqual(bridge.deck, [100, 105, 110]);
});

test("steps up to a bridge's end lead on from the deck's height they tell, not the ground's there", () => {
  // the street rising away from the bridge's west end, up which the steps' lower part is raised as an approach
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
  // 10 steps down from the bridge's middle: 101.6 m, a change of grade of 6.4 % there
  const steps: BridgeLine = { bridge: false, line: [[50, 0], [50, 20]], stepCount: 10, incline: "down" };
  setBridgeDecks([bridge, steps], () => 100);
  const deck = bridge.deck ?? [];
  const at = (e: number) => deckAt(bridge.line, deck, [e, 0]);
  for (let e = 10; e <= 90; e += 1) {
    assert.ok(Math.abs(at(e) - (at(e - 10) + at(e + 10)) / 2) <= 0.2 + 1e-6, `bends at ${e}`);
  }
  assert.ok(at(50) > 101.6 - 0.3 && at(50) <= 101.6);
  assert.deepEqual([deck[0], deck[deck.length - 1]], [100, 100]);
});

test("a way through a building between two bridges' ends carries the span on through it, level with them, not down to the ground", () => {
  // a bridge from the ground at 89 m to a building's wall at e 0, through it at e 0 .. 12, and on from 12 to 90 m
  const ground = (e: number) => (e <= -45 ? 89 : e >= 30 ? 90 : 84);
  const east: BridgeLine = { bridge: true, line: [[-45, 0], [0, 0]] };
  const through: BridgeLine = { bridge: false, line: [[0, 0], [12, 0]] };
  const west: BridgeLine = { bridge: true, line: [[12, 0], [30, 0]] };
  setBridgeDecks([east, through, west], ground, () => false, (l) => l === through);
  const at = (l: BridgeLine, e: number) => Math.round(deckAt(l.line, l.deck ?? [], [e, 0]) * 100) / 100;
  assert.deepEqual([at(east, -45), at(east, 0), at(through, 6), at(west, 30)], [89, 89.6, 89.68, 90]);
  // a way through a building not between bridges stays on the ground
  const alone: BridgeLine = { bridge: false, line: [[100, 0], [110, 0]] };
  setBridgeDecks([alone], ground, () => false, () => true);
  assert.equal(alone.deck, undefined);
});

test("a way above the ground that is no bridge, where steps come up to its end, is carried at the height they tell", () => {
  // straight steps above the ground from the street at 103.2 m down to where a spiral of 24 steps goes on down to a
  // footway at 98.15 m; the ground under them is 98.9 m
  const ground = (e: number, n: number) => (e <= 0 ? 103.2 : n < -5 ? 98.15 : 98.9);
  const street: BridgeLine = { bridge: false, line: [[-10, 0], [0, 0]] };
  const straight: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [13, 0]] };
  const spiral: BridgeLine = { bridge: false, line: [[13, 0], [16, -3], [13, -6], [10, -3], [13, -10]], stepCount: 24, incline: "down" };
  const footway: BridgeLine = { bridge: false, line: [[13, -10], [20, -10]] };
  setBridgeDecks([street, straight, spiral, footway], ground);
  const at = (l: BridgeLine, p: Point) => Math.round(deckAt(l.line, l.deck ?? [], p) * 100) / 100;
  assert.deepEqual([at(straight, [0, 0]), at(straight, [13, 0])], [103.2, 101.99]);
  // the spiral and the ways on the ground keep to the ground, the spiral drawn between the deck and the footway
  assert.deepEqual([spiral.deck, street.deck, footway.deck], [undefined, undefined, undefined]);
});

test("a way above the ground that steps come up to, ending where no way goes on, runs level from where they come up", () => {
  // 16 steps up to a landing at a door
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
  // 3 steps up a slope that climbs 0.4 m
  const near: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [10, 0]] };
  const few: BridgeLine = { bridge: false, line: [[0, -5], [0, 0]], stepCount: 3, incline: "up" };
  setBridgeDecks([near, few], (_e, n) => (n < -1 ? 100 : 100.4));
  assert.equal(near.deck, undefined);
});

test("steps lift a way above the ground only from a way on the ground or a dead end: not a landing two flights tell apart", () => {
  // a landing between a flight of 27 steps up from 137 m and one of 40 steps up to a level at 152.6 m: they tell its
  // ends 141.3 m and 146.2 m
  const ground = (e: number) => (e < 0 ? 137 : e > 20 ? 152.6 : 140);
  const lower: BridgeLine = { bridge: false, layer: 1, line: [[-5, 0], [0, 0]], stepCount: 27, incline: "up" };
  const landing: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [7, 0]] };
  const upper: BridgeLine = { bridge: false, layer: 1, line: [[7, 0], [25, 0]], stepCount: 40, incline: "up" };
  setBridgeDecks([lower, landing, upper], ground);
  assert.deepEqual([lower.deck, landing.deck, upper.deck], [undefined, undefined, undefined]);
});

test("the end of a way above the ground that a way on the ground passes through takes the ground's height there", () => {
  // as the stairs to the spiral, but the street passes through their top
  const ground = (e: number, n: number) => (e <= 0 ? 103.2 : n < -5 ? 98.15 : 98.9);
  const street: BridgeLine = { bridge: false, line: [[0, -10], [0, 0], [0, 10]] };
  const straight: BridgeLine = { bridge: false, layer: 1, line: [[0, 0], [13, 0]] };
  const spiral: BridgeLine = { bridge: false, line: [[13, 0], [16, -3], [13, -6], [10, -3], [13, -10]], stepCount: 24, incline: "down" };
  setBridgeDecks([street, straight, spiral], ground);
  assert.deepEqual(straight.deck?.map((h) => Math.round(h * 100) / 100), [103.2, 101.99]);
  assert.equal(street.deck, undefined);
});

test("a boardwalk's deck follows the ground a little over it, not straight from one end to the other", () => {
  // a hollow 2 m deep and 20 m across at its bottom, much wider than the boardwalk keeps level over
  const ground = (e: number) => (e <= 10 || e >= 40 ? 100 : e < 15 ? 100 - (2 * (e - 10)) / 5 : e > 35 ? 100 - (2 * (40 - e)) / 5 : 98);
  const boardwalk: BridgeLine = { bridge: true, boardwalk: true, line: [[0, 0], [50, 0]] };
  const path: BridgeLine = { bridge: false, line: [[50, 0], [60, 0]] };
  setBridgeDecks([boardwalk, path], ground);
  const deck = defined(boardwalk.deck);
  const at = (e: number) => Math.round(deckAt(boardwalk.line, deck, [e, 0]) * 100) / 100;
  assert.deepEqual([at(0), at(5), at(12.5), at(25), at(37.5), at(50)], [100.3, 100.3, 99.3, 98.3, 99.3, 100.3]);
  // points where it bends, and none along its level stretches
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
  // the ground 100 at the bridge's ends, 80 under it and where the way leaving it mid-span comes down
  const ground = (e: number) => (e <= 0 || e >= 100 ? 100 : 80);
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
  const leaving: BridgeLine = { bridge: true, line: [[50, 0], [50, 30]] };
  // listed first, so its deck waits for the one it ends on
  setBridgeDecks([leaving, bridge], ground);
  assert.deepEqual(bridge.deck, [100, 100, 100]);
  assert.deepEqual(leaving.deck, [100, 80]);
});

test("steps up to a landing beside a bridge give the bridge's deck its height there and lie level with it, but not over a long way to it", () => {
  // 30 steps up from the ground: 4.8 m
  const decks = (length: number) => {
    const bridge: BridgeLine = { bridge: true, line: [[0, 0], [50, 0], [100, 0]] };
    const landing: BridgeLine = { bridge: true, line: [[50, length], [50, 0]] };
    const steps: BridgeLine = { bridge: false, line: [[50, length + 10], [50, length]], stepCount: 30, incline: "up" };
    setBridgeDecks([landing, bridge, steps], () => 100);
    return { middle: bridge.deck?.[bridge.line.findIndex(([e]) => e === 50)], landing: landing.deck?.[0] };
  };
  // the crest's curve rounds the deck a little under what the steps tell
  const near = decks(8);
  assert.ok(near.middle !== undefined && near.middle > 103 && near.middle <= 104.8, String(near.middle));
  assert.ok(near.landing !== undefined && Math.abs(near.landing - near.middle) < 1e-9, String(near.landing));
  assert.equal(decks(40).middle, 100);
});

test("a bridge ending on a boardwalk starts at the boardwalk's deck", () => {
  // a footbridge over a brook at e = 25 on from a boardwalk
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
  // level ground at 100; a 60 m bridge from e = 0 to e = 60, the way under it at e = 50 with the room it needs: the
  // deck's top 106 over e = 48 .. 52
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
  // down at the grade on either side
  assert.ok(Math.abs(at(30) - 104.2) < 1e-9);
  assert.ok(Math.abs(at(60) - 105.2) < 1e-9 && Math.abs(at(0) - 101.2) < 1e-9);
  // the approaches split off as embankments down at the grade to the ground: 52 m east, 12 m west
  const ramps = lines.filter((l) => !l.bridge && l.deck);
  assert.equal(ramps.length, 2);
  const eastRamp = defined(ramps.find((l) => l.line.some(([e]) => e > 60)));
  assert.deepEqual(eastRamp.line, [[60, 0], [112, 0]]);
  assert.ok(Math.abs(defined(eastRamp.deck)[0] - 105.2) < 1e-9 && Math.abs(defined(eastRamp.deck)[1] - 100) < 1e-9);
  const westRamp = defined(ramps.find((l) => l.line.some(([e]) => e < 0)));
  assert.ok(Math.abs(Math.min(...westRamp.line.map(([e]) => e)) + 12) < 1e-9);
});

test("a railway's deck rises over a road with the room OSM tells, its approaches climbing at the railway's grade; with none told it stays", () => {
  // level ground at 100; a tramway's 40 m bridge from e = 0 to e = 40 over a 9 m wide road along n at e = 20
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
  // the room and the deck's thickness over the road, and down at the tram's grade from there to the landings
  const top = 100 + 5 + DECK_THICKNESS_M;
  assert.ok(Math.abs(at(20) - top) < 1e-9);
  const landing = at(0);
  assert.ok(landing > 100 && Math.abs(at(40) - landing) < 1e-9 && Math.abs(top - landing - GRADE.trams * 14) < 1e-9);
  // the approaches embanked down at that grade to the ground, as far as that takes
  const ramps = rails.filter((l) => !l.bridge && l.deck);
  assert.equal(ramps.length, 2);
  const reach = (landing - 100) / GRADE.trams;
  for (const ramp of ramps) {
    const far = ramp.line.reduce((a, p) => (Math.abs(p[0] - 20) > Math.abs(a[0] - 20) ? p : a));
    assert.ok(Math.abs(Math.abs(far[0] - 20) - 20 - reach) < 1e-6);
    assert.ok(Math.abs(Math.max(...defined(ramp.deck)) - landing) < 1e-9 && Math.abs(Math.min(...defined(ramp.deck)) - 100) < 1e-9);
  }
  assert.equal(road.deck, undefined);
  // with no room told, the deck stays on the ground at its ends and no approach rises
  const plain = build();
  assert.deepEqual(plain.bridge.deck, [100, 100]);
  assert.equal(plain.rails.filter((l) => !l.bridge && l.deck).length, 0);
});

test("a deck high enough over the way under it stays as it is", () => {
  const bridge: BridgeLine = { bridge: true, line: [[10, 0], [20, 0], [30, 0]] };
  const road: BridgeLine = { bridge: false, line: [[0, 0], [10, 0]] };
  setBridgeDecks([road, bridge], heightAt, undefined, undefined, { least: () => [{ p: [20, 0], h: 101 }], grade: () => 0.2 });
  assert.deepEqual(bridge.deck, [100, 102, 104]);
  assert.equal(road.deck, undefined);
});

test("an embankment goes on over the end of a way where only one other goes on, and stops short of a junction", () => {
  // level ground at 100, the deck's top 106 at e = 30 of a 60 m bridge; east of it a 10 m way and another on from it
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
  // a third way at e = 70: the landing rises 1 m, what the near way has room for
  const met = build({ bridge: false, line: [[70, 0], [70, 40]] });
  assert.deepEqual(rounded(met.near.deck), [101, 100]);
  assert.equal(met.lines.filter((l) => !l.bridge && l.deck && l.line.some(([e]) => e > 70)).length, 0);
});

test("a landing rises no more than its embankment can come down at the grade by a way of other users it crosses", () => {
  // as above, but a street crossing the west approach at grade 5 m out: the west landing up 0.5 m at most
  const flat = () => 100;
  const west: BridgeLine = { bridge: false, line: [[-100, 0], [-5, 0], [0, 0]] };
  const street: BridgeLine = { bridge: false, line: [[-5, -20], [-5, 0], [-5, 20]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const east: BridgeLine = { bridge: false, line: [[60, 0], [160, 0]] };
  const least = (l: BridgeLine) => (l === bridge ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, 0] satisfies Point, h: 106 })) : []);
  const crosses = (l: BridgeLine, [e, n]: Point) => l === west && e === -5 && n === 0;
  setBridgeDecks([west, street, bridge, east], flat, undefined, undefined, { least, grade: () => 0.1, crosses });
  const deck = defined(bridge.deck);
  const at = (e: number) => deckAt(bridge.line, deck, [e, 0]);
  assert.ok(Math.abs(at(0) - 100.5) < 1e-9);
  // the deck no steeper than the grade from there: 105.3 at e = 48, short of the room
  assert.ok(Math.abs(at(48) - 105.3) < 1e-9 && at(50) < 106);
  assert.deepEqual(street.deck, undefined);
});

test("tracks on one bridge outline rise together: the lowest cap of their landings bounds them all, their approaches embanked at the grade", () => {
  // two tracks 4 m apart on one outline over a way under them, a street crossing the north track's west approach at
  // grade 5 m out, the south track's with none: both west landings up 0.5 m at most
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
  // the approaches with decks no steeper than the grade
  for (const l of lines.filter((l) => !l.bridge && l.deck)) {
    const deck = defined(l.deck);
    for (let i = 1; i < l.line.length; i++) {
      const run = Math.hypot(l.line[i][0] - l.line[i - 1][0], l.line[i][1] - l.line[i - 1][1]);
      assert.ok(Math.abs(deck[i] - deck[i - 1]) <= 0.1 * run + 1e-9);
    }
  }
});

test("a deck rising for the room gets a point once where both its crests and the room put one", () => {
  // level room over a way 4 m wide: the crests' curves at its points, and where the room lifts the deck over them
  const west: BridgeLine = { bridge: false, line: [[-100, 0], [0, 0]] };
  const bridge: BridgeLine = { bridge: true, line: [[0, 0], [60, 0]] };
  const east: BridgeLine = { bridge: false, line: [[60, 0], [160, 0]] };
  const least = (l: BridgeLine) => (l === bridge ? [48, 49, 50, 51, 52].map((e) => ({ p: [e, 0] satisfies Point, h: 105 })) : []);
  setBridgeDecks([west, bridge, east], () => 100, undefined, undefined, { least, grade: () => 0.1 });
  assert.ok(bridge.line.every((p, i) => i === 0 || Math.hypot(p[0] - bridge.line[i - 1][0], p[1] - bridge.line[i - 1][1]) > 1e-6));
});

test("bridge lines meeting end to end where a way on the ground leads on land there: two decks, not one over it", () => {
  // two ramps down from the banks to a path in the hollow between them
  const valley = (e: number) => 100 + Math.abs(e - 20) / 5;
  const a: BridgeLine = { bridge: true, line: [[0, 0], [10, 0], [20, 0]] };
  const b: BridgeLine = { bridge: true, line: [[20, 0], [30, 0], [40, 0]] };
  const path: BridgeLine = { bridge: false, line: [[20, 0], [20, -30]] };
  const lines = [{ bridge: false, line: [[-20, 0], [0, 0]] satisfies Point[] }, a, b, { bridge: false, line: [[40, 0], [60, 0]] satisfies Point[] }, path];
  setBridgeDecks(lines, valley);
  // both land on the ground at the path, not over it
  assert.ok(Math.abs(defined(a.deck)[2] - 100) < 1e-9 && Math.abs(defined(b.deck)[0] - 100) < 1e-9);
  assert.equal(path.deck, undefined);
});
