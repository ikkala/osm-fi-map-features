import assert from "node:assert/strict";
import { test } from "node:test";
import { byNorthing, parseWorld } from "./testing.ts";
import { areaKind, type Area, type OverpassResponse, type Rail } from "./osm.ts";
import { platformTopAt, setPlatformTops } from "./platforms.ts";
import { LocalProjection } from "./projection.ts";

const origin = { latitude: 61.5, longitude: 23.75 };
const projection = new LocalProjection(origin);

function at(east: number, north: number): { lat: number; lon: number } {
  const geo = projection.toGeo([east, north]);
  return { lat: geo.latitude, lon: geo.longitude };
}

function rectangle(e0: number, n0: number, e1: number, n1: number) {
  return [at(e0, n0), at(e1, n0), at(e1, n1), at(e0, n1), at(e0, n0)];
}

test("railway platforms are areas of their own, a multipolygon's holes kept", () => {
  assert.equal(areaKind({ railway: "platform" }), "platform");
  const response: OverpassResponse = {
    elements: [
      { type: "way", id: 1, tags: { railway: "platform", area: "yes" }, geometry: rectangle(0, 0, 40, 4) },
      {
        type: "relation",
        id: 2,
        tags: { type: "multipolygon", railway: "platform", public_transport: "platform" },
        members: [
          { type: "way", role: "outer", geometry: rectangle(0, 10, 100, 18) },
          { type: "way", role: "inner", geometry: rectangle(40, 12, 44, 16) },
        ],
      },
    ],
  };
  const { features } = parseWorld(response.elements, origin);
  const platforms = features.areas.filter((a) => a.kind === "platform");
  assert.deepEqual(platforms.map((a) => [a.osm, a.polygon.holes.length]), [["w1", 0], ["r2", 1]]);
  assert.deepEqual(features.rails, []);
});

test("a platform's top is the ground's median inside it: the ridge the elevation model has, not its smoothed edges", () => {
  const platform: Area = { osm: "w1", kind: "platform", polygon: { outer: [[0, 0], [50, 0], [50, 6], [0, 6]], holes: [] } };
  const grass: Area = { osm: "w2", kind: "grass", polygon: { outer: [[0, 0], [10, 0], [10, 10]], holes: [] } };
  const ground = byNorthing((n) => (n < 1 || n > 5 ? 95.4 : 96.3));
  assert.equal(setPlatformTops([platform, grass], ground), 1);
  assert.equal(platform.top, 96.3);
  assert.equal(grass.top, undefined);
  const withoutGround: Area = { osm: "w3", kind: "platform", polygon: platform.polygon };
  assert.equal(setPlatformTops([withoutGround], () => undefined), 0);
  assert.equal(withoutGround.top, undefined);
});

test("a tram stop's platform stands over the lowest bed of the tramway beside it, not over one passing under it", () => {
  const stop: Area = { osm: "w1", kind: "platform", polygon: { outer: [[0, 1.5], [30, 1.5], [30, 4], [0, 4]], holes: [] } };
  const station: Area = { osm: "w2", kind: "platform", polygon: { outer: [[0, 101.5], [30, 101.5], [30, 104], [0, 104]], holes: [] } };
  const tram: Rail = { osm: "w3", kind: "light_rail", layer: 0, bridge: false, tunnel: false, line: [[-20, 0], [30, 0], [100, 0]], bed: [100, 100, 102] };
  const under: Rail = { osm: "w4", kind: "light_rail", layer: 0, bridge: false, tunnel: false, line: [[0, 102], [30, 102]], bed: [94, 94] };
  const ground = byNorthing((n) => (n < 50 ? 100.2 : 100));
  assert.equal(setPlatformTops([stop, station], ground, [tram, under]), 2);
  assert.equal(stop.top, 100.4);
  assert.equal(stop.slope, undefined);
  assert.equal(station.top, 100);
  assert.equal(station.slope, undefined);
});

test("a tram stop's platform rises with the tramway beside it, as a street on a hill does, level across", () => {
  const stop: Area = { osm: "w1", kind: "platform", polygon: { outer: [[0, 1.5], [30, 1.5], [30, 4], [0, 4]], holes: [] } };
  const tram: Rail = { osm: "w3", kind: "light_rail", layer: 0, bridge: false, tunnel: false, line: [[-20, 0], [0, 0], [30, 0], [100, 0]], bed: [100, 100, 101, 101] };
  assert.equal(setPlatformTops([stop], () => 100.5, [tram]), 1);
  const slope = stop.slope;
  assert.ok(slope);
  assert.deepEqual(slope.ends.map((p) => p.map((v) => Math.round(v * 100) / 100)), [[0, 2.75], [30, 2.75]]);
  assert.ok(Math.abs(slope.tops[0] - 100.4) < 0.1 && Math.abs(slope.tops[1] - 101.4) < 0.1, String(slope.tops));
  assert.equal(stop.top, slope.tops[0]);
});

test("a rising tram stop's platform is nowhere more than 0.4 m over the bed beside it, where that sags", () => {
  const stop: Area = { osm: "w1", kind: "platform", polygon: { outer: [[0, 1.5], [40, 1.5], [40, 4], [0, 4]], holes: [] } };
  const tram: Rail = { osm: "w3", kind: "light_rail", layer: 0, bridge: false, tunnel: false, line: [[0, 0], [20, 0], [40, 0]], bed: [100, 100.2, 101] };
  assert.equal(setPlatformTops([stop], () => 100.5, [tram]), 1);
  const slope = stop.slope;
  assert.ok(slope);
  const [[e0], [e1]] = slope.ends;
  const topAt = (e: number) => slope.tops[0] + ((slope.tops[1] - slope.tops[0]) * (e - e0)) / (e1 - e0);
  for (let e = 0; e <= 40; e += 2) {
    const bed = e <= 20 ? 100 + 0.01 * e : 100.2 + 0.04 * (e - 20);
    assert.ok(topAt(e) <= bed + 0.4 + 1e-9, `${e}: ${topAt(e)} over ${bed}`);
  }
});

test("a rising platform rises the same wherever it lies and whichever way it points, and its top is asked for at a place", () => {
  const [e0, n0] = [3000, -2000];
  const place = (s: number, across: number): [number, number] => [e0 + 0.6 * s - 0.8 * across, n0 + 0.8 * s + 0.6 * across];
  const stop: Area = { osm: "w1", kind: "platform", polygon: { outer: [place(0, 1.5), place(30, 1.5), place(30, 4), place(0, 4)], holes: [] } };
  const tram: Rail = { osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [place(-20, 0), place(70, 0)], bed: [99, 102] };
  assert.equal(setPlatformTops([stop], () => 100.5, [tram]), 1);
  for (const s of [0, 7, 30]) {
    const top = platformTopAt(stop, place(s, 3)) ?? NaN;
    assert.ok(Math.abs(top - (99 + (s + 20) / 30 + 0.4)) < 0.11, `${s}: ${top}`);
  }
  assert.equal(stop.top, Math.min(...(stop.slope?.tops ?? [])));
  assert.equal(platformTopAt({ osm: "w2", kind: "platform", top: 12, polygon: stop.polygon }, [0, 0]), 12);
});

test("only a tramway's bed beside the platform lowers it from the ground's median", () => {
  const polygon = { outer: [[0, 0], [20, 0], [20, 6], [0, 6]] as [number, number][], holes: [] };
  const uneven = byNorthing((n) => (n < 2 ? 103 : n < 4 ? 101 : 102));
  const topWith = (rail: Partial<Rail>) => {
    const area: Area = { osm: "w1", kind: "platform", polygon };
    setPlatformTops([area], uneven, [{ osm: "w3", kind: "tram", layer: 0, bridge: false, tunnel: false, line: [[0, -2], [20, -2]], bed: [101, 101], ...rail }]);
    return area.top;
  };
  assert.equal(topWith({}), 101.4);
  assert.equal(topWith({ kind: "rail" }), 102);
  assert.equal(topWith({ line: [[0, -5], [20, -5]] }), 102);
  assert.equal(topWith({ line: [[10, -20], [10, -2.5]] }), 101.4);
});
