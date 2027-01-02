import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.ts";
import type { Area } from "./osm.ts";
import { setCourseHeights, withoutCourseWater, type Ride } from "./rides.ts";
import { defined } from "./testing.ts";

const course = (line: Point[], extra: Partial<Ride> = {}): Ride => ({ osm: "w1", kind: "roller_coaster", point: [0, 0], line, ...extra });
const heightAt = (ride: Ride, [e, n]: Point) => {
  const i = defined(ride.line).findIndex(([x, y]) => Math.abs(x - e) < 1e-6 && Math.abs(y - n) < 1e-6);
  return defined(ride.heights)[i];
};

test("a course runs as high as its layer halfway, low without one and on the ground in a tunnel", () => {
  const heights = (extra: Partial<Ride>) => {
    const ride = course([[0, 0], [40, 0]], extra);
    assert.equal(setCourseHeights([ride]), 1);
    assert.deepEqual(ride.line, [[0, 0], [20, 0], [40, 0]]);
    return ride.heights;
  };
  assert.deepEqual(heights({ layer: 2 }), [12, 12, 12]);
  assert.deepEqual(heights({}), [1, 1, 1]);
  assert.deepEqual(heights({ layer: -1 }), [1, 1, 1]);
  assert.deepEqual(heights({ layer: 2, tunnel: true }), [0, 0, 0]);
  assert.equal(setCourseHeights([course([[0, 0]]), { osm: "w2", kind: "carousel", point: [0, 0] }]), 0);
});

test("courses joined at their ends meet halfway between their heights", () => {
  const low = course([[0, 0], [10, 0], [40, 0]]);
  const high = course([[40, 0], [80, 0]], { osm: "w2", layer: 2 });
  setCourseHeights([low, high]);
  assert.deepEqual(low.line, [[0, 0], [10, 0], [20, 0], [40, 0]]);
  assert.deepEqual(low.heights, [1, 1, 1, 6.5]);
  assert.deepEqual(high.heights, [6.5, 12, 12]);
});

test("where courses cross, the one of the higher layer clears the other, both being moved apart", () => {
  const along = (y: number): Point[] => [[0, y], [40, y]];
  const across: Point[] = [[10, -20], [10, 20]];
  const clearance = (lower: Partial<Ride>, upper: Partial<Ride>, reversed = false) => {
    const a = course(along(0), lower);
    const b = course(across, { osm: "w2", ...upper });
    setCourseHeights(reversed ? [b, a] : [a, b]);
    return [defined(heightAt(a, [10, 0])), defined(heightAt(b, [10, 0]))];
  };
  assert.deepEqual(clearance({}, { layer: 1 }), [1, 6]);
  assert.deepEqual(clearance({ layer: 1 }, { layer: 1 }).sort((x, y) => x - y), [4, 8]);
  for (const reversed of [false, true]) {
    const [under, over] = clearance({ layer: 1 }, { layer: 2 }, reversed);
    assert.ok(defined(over) - defined(under) >= 4 - 0.01, `${under} ${over}`);
  }
  assert.deepEqual(clearance({}, {}).sort((x, y) => x - y), [1, 5]);
  const [open, bored] = [course(along(0)), course(across, { osm: "w2", tunnel: true })];
  setCourseHeights([open, bored]);
  assert.deepEqual([open.line?.length, open.heights, bored.heights], [3, [1, 1, 1], [0, 0, 0]]);
});

test("a course crossing itself passes over itself", () => {
  const loop = course([[0, 0], [40, 0], [40, 20], [20, 20], [20, -20]]);
  setCourseHeights([loop]);
  const at = defined(loop.line).map(([e, n], i) => ({ e, n, h: defined(loop.heights)[i] ?? 0 })).filter((p) => p.e === 20 && p.n === 0);
  assert.equal(at.length, 2);
  assert.ok(Math.abs(defined(at[1]).h - defined(at[0]).h) >= 4 - 0.01);
});

test("water mapped under a water ride's channel is left out, other water and a tunnel's kept", () => {
  const square = (x: number, y: number, side: number, kind: Area["kind"] = "water"): Area => ({ osm: "w9", kind, polygon: { outer: [[x, y], [x + side, y], [x + side, y + side], [x, y + side]], holes: [] } });
  const [channel, pond, lawn] = [square(10, -1, 2), square(10, -1, 30), square(10, -1, 2, "grass")];
  const kept = (extra: Partial<Ride>) => withoutCourseWater([channel, pond, lawn], [course([[0, 0], [40, 0]], { kind: "log_flume", ...extra })]);
  assert.deepEqual(kept({}), [pond, lawn]);
  assert.deepEqual(kept({ tunnel: true }), [channel, pond, lawn]);
  assert.deepEqual(kept({ kind: "roller_coaster" }), [channel, pond, lawn]);
});
