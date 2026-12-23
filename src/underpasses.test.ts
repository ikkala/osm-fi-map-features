import assert from "node:assert/strict";
import test from "node:test";
import type { Point } from "./geometry.ts";
import type { Road } from "./osm.ts";
import { defined } from "./testing.ts";
import { fillOverUnderpasses } from "./underpasses.ts";

const road = (kind: string, line: Point[], extra: Partial<Road> = {}): Road => ({ osm: `w-${kind}`, kind, line, width: 6, layer: 0, bridge: false, tunnel: false, ...extra });
const tunnel = (line: Point[], kind = "cycleway") => road(kind, line, { layer: -1, tunnel: true, width: 3 });
const over = road("trunk", [[0, -60], [0, 60]]);
/** An embankment climbing gently north, a gully 3 m deep along the tunnel (east) through it, its sides rising 1 m in 2 */
const slope = (n: number) => 20 + n * 0.03;
const gully = (_e: number, n: number) => slope(n) - Math.max(0, 3 - Math.max(0, Math.abs(n) - 2) / 2);
const near = (a: number | undefined, b: number, by = 0.15) => assert.ok(Math.abs(defined(a) - b) <= by, `${a} is not ${b}`);

test("over an underpass the ground is spanned between the gully's rims, along the way over it", () => {
  const { count, heightAt } = fillOverUnderpasses([tunnel([[-15, 0], [15, 0]]), over], gully);
  assert.equal(count, 1);
  for (const n of [-6, -3, 0, 3, 6]) {
    near(heightAt(0, n), slope(n));
    near(heightAt(10, n), slope(n));
  }
});

test("outside the underpass's mouths and past the gully's rims the ground stays", () => {
  const { heightAt } = fillOverUnderpasses([tunnel([[-15, 0], [15, 0]]), over], gully);
  for (const [e, n] of [[-16, 0], [15, 0], [20, 1], [0, 12], [0, -30]]) {
    assert.equal(heightAt(e, n), gully(e, n));
  }
});

test("a way crossing at a slant is level along itself", () => {
  const slanted = road("trunk", [[-40, -40], [40, 40]]);
  const { heightAt } = fillOverUnderpasses([tunnel([[-20, 0], [20, 0]]), slanted], gully);
  for (const d of [-5, 0, 5]) {
    near(heightAt(d, d), slope(d));
  }
});

test("a tunnel mapped in pieces is one underpass, filled where they meet", () => {
  const pieces = [tunnel([[-15, 0], [6, 0]]), tunnel([[6, 0], [15, 0]]), over, road("trunk", [[10, -60], [10, 60]])];
  near(fillOverUnderpasses(pieces, gully).heightAt(6, 0), slope(0));
});

test("ground without a gully stays, a bank beside the tunnel too", () => {
  const bank = (_e: number, n: number) => 20 + Math.max(0, n - 6);
  const { count, heightAt } = fillOverUnderpasses([tunnel([[-15, 0], [15, 0]]), over], (e, n) => slope(n));
  assert.equal(count, 0);
  assert.equal(heightAt(0, 2), slope(2));
  assert.equal(fillOverUnderpasses([tunnel([[-15, 0], [15, 0]]), road("trunk", [[0, -60], [0, 5]])], bank).heightAt(0, -3), 20);
});

test("long tunnels, vehicles' tunnels, and tunnels only under bridges or paths are left", () => {
  const line: Point[] = [[-15, 0], [15, 0]];
  for (const ways of [
    [tunnel([[-50, 0], [50, 0]]), over],
    [tunnel(line, "service"), over],
    [tunnel(line), { ...over, bridge: true }],
    [tunnel(line), road("footway", over.line)],
  ]) {
    const { count, heightAt } = fillOverUnderpasses(ways, gully);
    assert.equal(count, 0);
    assert.equal(heightAt(0, 0), gully(0, 0));
  }
});

test("points added to a tunnel's line once the ground is laid leave the ground as it was", () => {
  const under = tunnel([[-15, 0], [15, 0]]);
  const { heightAt } = fillOverUnderpasses([under, over], gully);
  const before = heightAt(10, 0);
  under.line.splice(1, 0, [0, 0]);
  under.line = [...under.line, [20, 0]];
  assert.equal(heightAt(10, 0), before);
  assert.equal(heightAt(18, 0), gully(18, 0));
});
