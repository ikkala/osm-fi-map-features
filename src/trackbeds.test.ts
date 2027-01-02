import assert from "node:assert/strict";
import { test } from "node:test";
import { distancesAlong, type Point } from "./geometry.ts";
import type { Rail } from "./osm.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
import { defined } from "./testing.ts";
import { setTrackBeds } from "./trackbeds.ts";

function rail(osm: string, line: Point[], extra: Partial<Rail> = {}): Rail {
  return { osm, kind: "rail", layer: 0, bridge: false, tunnel: false, line, ...extra };
}

const bumpy = (e: number) => (e > 100 && e < 200 ? 100 + (Math.floor(e / 4) % 2 === 0 ? 0.5 : -0.5) : 100);

test("a railway's bed smooths the bumps of the ground under it, and ends at the ground around its ends", () => {
  const track = rail("w1", [[0, 0], [300, 0]]);
  assert.equal(setTrackBeds([track], bumpy), 1);
  const bed = defined(track.bed);
  assert.equal(bed.length, track.line.length);
  assert.deepEqual([bed[0], bed[bed.length - 1]], [100, 100]);
  for (const h of bed) {
    assert.ok(Math.abs(h - 100) <= 0.1, `bed at ${h}`);
  }
});

test("lines meeting end to end share their height there, and a bed ends at a bridge's deck", () => {
  const a = rail("w1", [[0, 0], [150, 0]]);
  const b = rail("w2", [[150, 0], [300, 0]]);
  const bridge = rail("w3", [[300, 0], [340, 0]], { bridge: true, deck: [104, 104] });
  setTrackBeds([a, b, bridge], bumpy);
  assert.equal(defined(a.bed).at(-1), defined(b.bed)[0]);
  assert.equal(defined(b.bed).at(-1), 104);
  assert.deepEqual(bridge.bed, undefined);
});

test("tunnels and bridges get no bed, trams do, and straight level stretches keep only their ends", () => {
  const tram = rail("w1", [[0, 0], [100, 0]], { kind: "light_rail" });
  const tunnel = rail("w2", [[0, 10], [100, 10]], { tunnel: true, layer: -1 });
  const level = rail("w3", [[0, 20], [100, 20]]);
  assert.equal(setTrackBeds([tram, tunnel, level], () => 100), 2);
  assert.deepEqual([tram.bed, tunnel.bed, level.bed, level.line.length], [[100, 100], undefined, [100, 100], 2]);
});

function maxBendM(rail: Rail, span = 10): number {
  const bed = defined(rail.bed);
  const along = distancesAlong(rail.line);
  const segments = pairsOf(along.map((d, i) => ({ d, h: itemAt(bed, i) })));
  const at = (d: number) => {
    const [a, b] = segments.find(([, end]) => d <= end.d) ?? lastOf(segments);
    const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
    return a.h + (b.h - a.h) * t;
  };
  let most = 0;
  for (let d = span; d <= lastOf(along) - span; d += 1) {
    most = Math.max(most, Math.abs(at(d) - (at(d - span) + at(d + span)) / 2));
  }
  return most;
}

test("tramways meeting end to end are smoothed as one line, not to the ground averaged around where they meet", () => {
  // a cut beside where they meet, as under a bridge's end
  const ground = (e: number, n: number) => (e > 40 && e < 60 && n < -2 ? 90 : 100);
  const a = rail("w1", [[0, 0], [50, 0]], { kind: "light_rail" });
  const b = rail("w2", [[100, 0], [50, 0]], { kind: "light_rail" });
  assert.equal(setTrackBeds([a, b], ground), 2);
  assert.equal(defined(a.bed).at(-1), defined(b.bed).at(-1));
  const meet = defined(defined(a.bed).at(-1));
  assert.ok(Math.abs(meet - 100) < 0.05, `meets at ${meet}`);
  const railway = rail("w3", [[0, 0], [50, 0]]);
  const railwayOn = rail("w4", [[50, 0], [100, 0]]);
  setTrackBeds([railway, railwayOn], ground);
  assert.ok(defined(defined(railway.bed).at(-1)) < 98);
});

test("a tramway's bed rounds a change of grade to a vertical curve, under the ground over a crest", () => {
  const ground = (e: number) => 100 + Math.min(6, Math.max(0, (e - 100) * 0.2));
  const tram = rail("w1", [[0, 0], [300, 0]], { kind: "light_rail" });
  setTrackBeds([tram], ground);
  // a 300 m curve bends 0.17 m over 10 m each way; the bed's points are kept within 0.02 m of it
  assert.ok(maxBendM(tram) <= 0.2, `bends ${maxBendM(tram)}`);
  const railway = rail("w2", [[0, 0], [300, 0]]);
  setTrackBeds([railway], ground);
  assert.ok(maxBendM(railway) > 0.3);
});

test("a tramway's bed under a deck leaves a tram its room there, rounded down to it and up again", () => {
  const tram = rail("w1", [[0, 0], [200, 0]], { kind: "light_rail" });
  const ceiling = ([e]: Point) => (Math.abs(e - 100) <= 2.5 ? 99 : undefined);
  setTrackBeds([tram], () => 100, ceiling);
  const bed = defined(tram.bed);
  for (const [a, b] of pairsOf(tram.line.map(([e], i) => ({ e, h: itemAt(bed, i) })))) {
    for (const e of [97.5, 100, 102.5]) {
      if (a.e <= e && b.e >= e) {
        const h = a.h + ((b.h - a.h) * (e - a.e)) / (b.e - a.e);
        assert.ok(h <= 99 + 1e-6, `${h} at ${e}`);
      }
    }
  }
  assert.ok(maxBendM(tram) <= 0.2, `bends ${maxBendM(tram)}`);
  assert.deepEqual([bed[0], bed[bed.length - 1]], [100, 100]);
});

test("each of the tramways meeting end to end passes under the decks over its own layer", () => {
  const bedUnderDeck = (firstLayer: number) => {
    const first = rail("w1", [[0, 0], [100, 0]], { kind: "light_rail", layer: firstLayer });
    const second = rail("w2", [[100, 0], [300, 0]], { kind: "light_rail" });
    setTrackBeds([first, second], () => 100, ([e], layer) => (layer < 1 && Math.abs(e - 200) <= 3 ? 99 : undefined));
    return Math.min(...defined(second.bed));
  };
  assert.ok(bedUnderDeck(0) <= 99 + 1e-6);
  assert.equal(bedUnderDeck(1), bedUnderDeck(0));
});

test("a tramway branching off another's middle ends at that one's bed there", () => {
  const main = rail("w1", [[0, 0], [100, 0], [200, 0]], { kind: "light_rail" });
  const branch = rail("w2", [[100, 0], [150, 30]], { kind: "light_rail" });
  // a deck takes the main line's bed down at the switch, off the ground around it
  const ceiling = ([e, n]: Point) => (Math.abs(e - 100) <= 3 && Math.abs(n) <= 2 ? 99 : undefined);
  setTrackBeds([main, branch], () => 100, ceiling);
  const i = main.line.findIndex(([e]) => e === 100);
  assert.ok(i >= 0);
  const at = itemAt(defined(main.bed), i);
  assert.ok(at <= 99 + 1e-6, `main at ${at}`);
  const branchStart = firstOf(defined(branch.bed));
  assert.ok(Math.abs(branchStart - at) < 0.05, `branch at ${branchStart}, main at ${at}`);
});

test("a deck too near a tramway's ends for its curves to pass under is left over it", () => {
  const tram = rail("w1", [[0, 0], [20, 0]], { kind: "light_rail" });
  setTrackBeds([tram], () => 100, ([e]) => (Math.abs(e - 10) <= 3 ? 97 : undefined));
  assert.ok(maxBendM(tram, 5) <= 0.1, `bends ${maxBendM(tram, 5)}`);
});

test("a point another way has stays in the line, a level crossing on a straight level stretch too", () => {
  const tram = rail("w1", [[0, 0], [37, 0], [100, 0]], { kind: "light_rail" });
  const plain = rail("w2", [[0, 10], [37, 10], [100, 10]], { kind: "light_rail" });
  setTrackBeds([tram, plain], () => 100, undefined, [[[37, 20], [37, 0]]]);
  assert.ok(tram.line.some(([e]) => e === 37));
  assert.equal(plain.line.length, 2);
});

test("only railways and tramways get beds, and a bed is never far under the ground, nor made without any", () => {
  const disused = rail("w1", [[0, 0], [100, 0]], { kind: "disused" });
  assert.equal(setTrackBeds([disused], () => 100), 0);
  assert.equal(setTrackBeds([rail("w1", [[0, 0], [100, 0]])], () => undefined), 0);
  assert.equal(setTrackBeds([rail("w1", [[0, 0]])], () => 100), 0);
  const ridge = (e: number) => (Math.abs(e - 100) <= 4 ? 103 : 100);
  const track = rail("w1", [[0, 0], [100, 0], [200, 0]]);
  setTrackBeds([track], ridge);
  const i = track.line.findIndex(([e]) => e === 100);
  assert.equal(itemAt(defined(track.bed), i), 102.5);
});

test("a bed starts and ends at the height of a tunnel's floor or a bridge's deck there, and eases to it", () => {
  const tunnel = rail("w0", [[-40, 0], [0, 0]], { tunnel: true, floor: [90, 96] });
  const track = rail("w1", [[0, 0], [200, 0]]);
  setTrackBeds([tunnel, track], () => 100);
  const bed = defined(track.bed);
  assert.deepEqual([bed[0], lastOf(bed)], [96, 100]);
  assert.ok(bed.every((h, i) => h >= 99.5 - 1e-9 || i === 0));
});

test("tramways meeting end to end are one line whichever way each is drawn and in whatever order they come", () => {
  const ground = (e: number) => 100 + 2 * Math.sin(e / 40);
  const whole = rail("w0", [[0, 0], [60, 0], [120, 0], [180, 0]], { kind: "tram" });
  setTrackBeds([whole], ground);
  const heightsOf = (rails: Rail[]) => new Map(rails.flatMap((r) => r.line.map(([e], i) => [e, Math.round(itemAt(defined(r.bed), i) * 100) / 100] as const)));
  const expected = heightsOf([whole]);
  for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
    for (const flipped of [0, 1, 2, 3, 5]) {
      const pieces = [0, 60, 120].map((e, i) => rail(`w${i + 1}`, flipped & (1 << i) ? [[e + 60, 0], [e, 0]] : [[e, 0], [e + 60, 0]], { kind: "tram" }));
      assert.equal(setTrackBeds(order.map((i) => itemAt(pieces, i)), ground), 3);
      for (const [e, h] of heightsOf(pieces)) {
        const same = expected.get(e);
        assert.ok(same === undefined || Math.abs(same - h) <= 0.03, `${order} ${flipped} at ${e}: ${h}, ${same}`);
      }
    }
  }
});
