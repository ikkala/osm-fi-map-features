import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { widenForParked } from "./parkedWidths.ts";

function road(kind: string, line: Point[], extra: Partial<Road> = {}): Road {
  return { osm: "w1", kind, width: 8, layer: 0, bridge: false, tunnel: false, line, ...extra };
}

const lane = { kind: "lane" } as const;
/** A street east with walkways 2 m wide along it, their near edges `right` and `left` of its line, and one across it */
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

test("a street is widened no farther than the walkways along both its sides", () => {
  assert.equal(widthOf({ parking: { left: lane, right: lane } }, 5, 9), 10);
  assert.equal(widthOf({ parking: { left: lane, right: lane } }, 3, 9), 8);
  // a walkway on one side alone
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
