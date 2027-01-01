import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Area } from "./osm.ts";
import { firstOf, lastOf } from "./sequences.ts";
import { byNorthing, defined } from "./testing.ts";
import type { Tile } from "./tiles.ts";
import { cutWaterways, nonIncreasing, parseWaterways, setWaterLevels, type WaterwayLine } from "./waterways.ts";

const origin = { latitude: 61.5, longitude: 23.76 };

function water(osm: string, outer: Point[], flowing = false): Area {
  return { osm, kind: "water", ...(flowing && { flowing }), polygon: { outer, holes: [] } };
}

function line(osm: string, points: Point[], extra: Partial<WaterwayLine> = {}): WaterwayLine {
  return { osm, kind: "river", tunnel: false, line: points, ...extra };
}

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test("waterway lines are read the way they are drawn; areas tagged as waterways, and culverts, are told apart", () => {
  const way = (id: number, tags: Record<string, string>, coords: [number, number][]) => ({
    type: "way" as const,
    id,
    tags,
    geometry: coords.map(([lat, lon]) => ({ lat, lon })),
  });
  const lines = parseWaterways(
    [
      way(1, { waterway: "river", name: "Koski" }, [[61.5, 23.76], [61.499, 23.76]]),
      way(2, { waterway: "stream", tunnel: "culvert" }, [[61.5, 23.761], [61.5, 23.762]]),
      way(3, { waterway: "river", natural: "water" }, [[61.5, 23.76], [61.501, 23.76], [61.501, 23.761]]),
      way(4, { waterway: "canal" }, [[61.5, 23.76], [61.501, 23.76], [61.5, 23.76]]),
      way(5, { waterway: "ditch" }, [[61.5, 23.76], [61.501, 23.76]]),
      way(6, { waterway: "river", intermittent: "yes" }, [[61.5, 23.762], [61.499, 23.762]]),
    ],
    origin,
  );
  assert.deepEqual(
    lines.map((l) => [l.osm, l.kind, l.name, l.tunnel, l.dry]),
    [
      ["w1", "river", "Koski", false, undefined],
      ["w2", "stream", undefined, true, undefined],
      ["w6", "river", undefined, false, true],
    ],
  );
  const drawn = defined(lines[0]).line;
  assert.ok(firstOf(drawn)[1] > lastOf(drawn)[1]);
});

test("a run that would rise downstream is pooled at its median, so a few high points do not lift the water", () => {
  assert.deepEqual(nonIncreasing([3, 2, 2.5, 1]), [3, 2, 2, 1]);
  assert.deepEqual(nonIncreasing([1, 2, 3]), [2, 2, 2]);
  assert.deepEqual(nonIncreasing([5, 5, 9, 5, 4]), [5, 5, 5, 5, 4]);
});

test("a still water is set level at its median surface, its banks inside it as well", () => {
  const pond = water("w1", rect(0, 0, 50, 50));
  const levels = setWaterLevels([pond], [], byNorthing((n) => (n > 45 ? 102 : 100)));
  assert.equal(levels.still, 1);
  assert.equal(levels.levelAt([25, 48]), 100);
  assert.equal(levels.levelAt([25, 10]), 100);
  assert.equal(levels.levelAt([25, 60]), undefined);
});

test("a still water on a slope, the middle half of its surface spreading over 0.5 m, is left as the elevation model has it", () => {
  const sloping = water("w1", rect(0, 0, 50, 50));
  const levels = setWaterLevels([sloping], [], (e) => 100 - e / 10);
  assert.equal(levels.uneven, 1);
  assert.equal(levels.levelAt([25, 25]), undefined);
});

test("a flowing water falls along its waterway, level across it, and the waterway knows how wide it is", () => {
  const river = water("w1", rect(0, -10, 100, 10), true);
  const withSouthBank = (e: number, n: number) => (n < -8 ? 103 : 100 - e / 100);
  const levels = setWaterLevels([river], [line("w2", [[-20, 0], [120, 0]])], withSouthBank);
  assert.equal(levels.flowing, 1);
  for (const e of [10, 50, 90]) {
    const level = levels.levelAt([e, -9]);
    assert.ok(level !== undefined && Math.abs(level - (100 - e / 100)) < 0.03, `at ${e}: ${level}`);
  }
  assert.equal(levels.waterways.length, 1);
  const stretch = firstOf(levels.waterways);
  assert.ok(firstOf(stretch.line)[0] >= 0 && lastOf(stretch.line)[0] <= 100);
  assert.ok(firstOf(stretch.levels) > lastOf(stretch.levels));
  assert.ok(stretch.widths.every((w) => w === 20), stretch.widths.join(" "));
  assert.equal(stretch.line.length, 2);
});

test("a waterway flowing from a still water starts at its level, and one joining downstream does not rise above it", () => {
  const lake = water("w1", rect(-100, -50, 0, 50));
  const river = water("w2", rect(0, -10, 200, 10), true);
  const withDamCrest = (e: number) => (e < 0 ? 100 : e > 100 && e < 106 ? 104 : 99.5);
  const upper = line("w10", [[-50, 0], [100, 0]]);
  const lower = line("w11", [[100, 0], [190, 0]]);
  const levels = setWaterLevels([lake, river], [upper, lower], withDamCrest);
  const at = (osm: string) => levels.waterways.find((w) => w.osm === osm);
  assert.equal(at("w10")?.levels[0], 100);
  assert.ok((at("w11")?.levels ?? []).every((l) => l <= 99.5), at("w11")?.levels.join(" "));
  assert.equal(levels.levelAt([-50, 40]), 100);
});

test("a waterway out of a tunnel begins at the level of its water past the tunnel's mouth, not of the walls over it", () => {
  const river = water("w1", rect(0, -10, 300, 10), true);
  const lines = [line("w20", [[100, 0], [150, 0]], { tunnel: true }), line("w40", [[150, 0], [300, 0]]), line("w30", [[0, 5], [100, 5]])];
  // higher at the tunnel's mouth, and at the start of the line that comes out of none
  const heightAt = (e: number) => (e < 154 && (e >= 150 || e < 4) ? 101.5 : 100);
  const levels = setWaterLevels([river], lines, heightAt);
  const at = (osm: string) => levels.waterways.find((w) => w.osm === osm);
  assert.deepEqual(at("w40")?.levels, [100, 100]);
  assert.equal(at("w30")?.levels[0], 101.5);
});

test("waterways joined at a point share a network, the lowest id, through culverts and dry ones without water; streams have their own", () => {
  const river = water("w1", rect(0, -10, 300, 10), true);
  const lines = [
    line("w30", [[0, 0], [100, 0]]),
    line("w20", [[100, 0], [150, 0]], { tunnel: true }),
    line("w40", [[150, 0], [300, 0]]),
    line("w10", [[100, 9], [100, 0]], { kind: "stream" }),
    line("w50", [[300, 0], [300, -9]], { dry: true }),
  ];
  const levels = setWaterLevels([river], lines, () => 100);
  const network = (osm: string) => levels.waterways.find((w) => w.osm === osm)?.network;
  assert.equal(network("w30"), "w20");
  assert.equal(network("w40"), "w20");
  assert.equal(network("w10"), "w10");
  assert.equal(levels.waterways.some((w) => w.osm === "w20"), false);
  assert.equal(levels.waterways.some((w) => w.osm === "w50"), false);
});

test("a waterway is cut at the tiles' edges, its levels and widths along it", () => {
  const tiles = new Map<string, Tile>(
    [0, 1].map((x) => [`${x}_0`, { x, y: 0, roads: [], rails: [], buildings: [], areas: [], trees: [], lamps: [], crossings: [], signals: [], gates: [], barriers: [], playEquipment: [], bridgeDecks: [] }]),
  );
  cutWaterways(tiles, [{ osm: "w1", kind: "river", network: "w1", line: [[50, 50], [150, 50]], levels: [100, 99], widths: [20, 30] }], 100);
  const west = tiles.get("0_0")?.waterways?.[0];
  const east = tiles.get("1_0")?.waterways?.[0];
  assert.deepEqual(west?.line, [[50, 50], [100, 50]]);
  assert.deepEqual(west?.levels, [100, 99.5]);
  assert.deepEqual(east?.widths, [25, 30]);
});
