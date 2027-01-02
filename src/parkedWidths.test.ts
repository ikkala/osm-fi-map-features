import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { widenForParked } from "./parkedWidths.ts";

function road(kind: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind, width: 8, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

const lane = { kind: "lane" } as const;
/** The walkways' near edges are `right` and `left` of the street's line */
function widthOf(extra: Partial<Road>, right = 10, left = 10): number {
  const street = road("secondary", [[0, 0], [100, 0]], extra);
  const beside = [-right - 1, left + 1].map((n) => road("footway", [[-20, n], [120, n]], { width: 2 }));
  widenForParked([street, ...beside, road("footway", [[50, -20], [50, 20]], { width: 2 })]);
  return street.width;
}

test("a street with cars parked on its carriageway is a lane each way wide beside them", () => {
  assert.equal(widthOf({ parking: { left: lane, right: lane } }), 11.1);
  assert.equal(widthOf({ parking: { right: lane }, width: 6 }), 8.8);
  assert.equal(widthOf({ parking: { left: lane, right: lane }, width: 6, oneway: 1 }), 7.85);
  assert.equal(widthOf({ parking: { left: { kind: "lane", orientation: "perpendicular" } }, oneway: 1, lanes: 2 }), 12);
});

test("a street is widened no farther than the walkways along both its sides, and not at all with one on one side alone", () => {
  assert.equal(widthOf({ parking: { left: lane, right: lane } }, 5, 9), 10);
  assert.equal(widthOf({ parking: { left: lane, right: lane } }, 3, 9), 8);
  assert.equal(widthOf({ parking: { left: lane, right: lane } }, 10, 40), 8);
});

test("a street is as wide as up to the nearer walkway where only a strip would be left between them", () => {
  assert.equal(widthOf({ parking: { left: lane } }, 5.8, 6.2), 11.6);
  assert.equal(widthOf({ parking: { left: lane } }, 6.5, 9), 8.8);
});

test("a street with room, one whose width OSM tells, and one with cars parked beside its carriageway keep theirs", () => {
  assert.equal(widthOf({ parking: { right: lane }, oneway: 1 }), 8);
  assert.equal(widthOf({ parking: { left: lane, right: lane }, widthTagged: true }), 8);
  assert.equal(widthOf({ parking: { left: { kind: "street_side" }, right: { kind: "street_side" } } }), 8);
  assert.equal(widenForParked([road("secondary", [[0, 0], [100, 0]])]), 0);
});

test("a street running any way is widened by the walkways along it, counted once and rounded down to centimetres", () => {
  const place = (s: number, out: number): Point => [900 + 0.6 * s - 0.8 * out, -300 + 0.8 * s + 0.6 * out];
  const widened = (walkways: Road[], extra: Partial<Road> = {}, turned = false) => {
    const line = [place(0, 0), place(0, 0), place(100, 0)];
    const street = road("secondary", turned ? line.reverse() : line, { parking: { left: lane, right: lane }, ...extra });
    return [widenForParked([street, ...walkways]), street.width];
  };
  const along = (out: number, extra: Partial<Road> = {}, from = -20, to = 120) => road("footway", [place(from, out), place(to, out)], { width: 2, ...extra });
  assert.deepEqual(widened([along(-6.128), along(9)]), [1, 10.25]);
  assert.deepEqual(widened([along(-9), along(6.128)], {}, true), [1, 10.25]);
  assert.deepEqual(widened([along(-6), along(9)], { bridge: true }), [0, 8]);
  assert.deepEqual(widened([along(-6), along(9)], { tunnel: true }), [0, 8]);
  assert.deepEqual(widened([along(-6), along(9, { bridge: true })]), [0, 8]);
  assert.deepEqual(widened([along(-6), along(9, { tunnel: true })]), [0, 8]);
  assert.deepEqual(widened([along(-6), along(9, {}, 130, 200)]), [0, 8]);
  assert.deepEqual(widened([along(-6), road("footway", [place(40, 9), place(60, 20)], { width: 2 })]), [0, 8]);
  assert.deepEqual(widened([along(-6.006), road("footway", [place(40, 9), place(60, 10)], { width: 2 })]), [1, 10.01]);
});

test("cars parked at an angle take their own width", () => {
  assert.equal(widthOf({ parking: { left: { kind: "lane", orientation: "diagonal" } }, oneway: 1, lanes: 2 }), 11.9);
});
