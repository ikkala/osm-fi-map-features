import assert from "node:assert/strict";
import test from "node:test";
import { bareUnderBridges, GAP_EDGE_M } from "./bareGround.ts";
import { DECK_EDGE_M } from "./ways.ts";
import type { Road } from "./osm.ts";
import { byNorthing, defined } from "./testing.ts";

const road = (osm: string, line: [number, number][], extra: Partial<Road> = {}): Road => ({ osm, kind: "residential", line, width: 6, layer: 1, bridge: true, tunnel: false, ...extra });
const reach = 3 + DECK_EDGE_M + GAP_EDGE_M;
const model = (e: number, n: number) => (Math.abs(n) < reach && Math.abs(e) < 10 ? 14 : 10 + n / 100);

test("under a bridge the ground is spanned across it from either side, the model's elsewhere", () => {
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]])], [], model);
  const at = defined(ground(0, 0));
  assert.ok(Math.abs(at - 10) < 0.01, `${at}`);
  assert.ok(Math.abs(defined(ground(0, 2)) - 10.02) < 0.01);
  assert.equal(ground(0, 20), model(0, 20));
  assert.equal(ground(30, 0), model(30, 0));
});

test("the ground is spanned past a bridge beside it, and where the model is lower it stays", () => {
  const beside = [road("w1", [[-10, 0], [10, 0]]), road("w2", [[-10, -8], [10, -8]])];
  const ground = bareUnderBridges(beside, [], byNorthing((n) => (n < -8 - reach || n > reach ? 10 : n === 0 ? 9 : 14)));
  assert.equal(ground(0, -4), 10);
  assert.equal(ground(0, 0), 9);
});

test("a boardwalk lies on the ground: the model's stays under it", () => {
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]], { boardwalk: true })], [], model);
  assert.equal(ground(0, 0), 14);
});

test("under a bridge's outline the gap goes across its bridge way", () => {
  const outline = { osm: "w9", polygon: { outer: [[-10, -12], [10, -12], [10, 12], [-10, 12]] satisfies [number, number][], holes: [] } };
  const ground = bareUnderBridges([road("w1", [[-9, 0], [9, 0]])], [outline], byNorthing((n) => (Math.abs(n) < 12 ? 14 : 10)));
  assert.equal(ground(0, 11), 10);
});

test("along a way passing under a bridge at a slant the ground is spanned along the way, from where it comes out", () => {
  const cut = (e: number, n: number) => 10 + Math.abs(e - n) / Math.SQRT2;
  const hump = (e: number, n: number) => (Math.abs(n) < reach && Math.abs(e) < 10 ? 14 : cut(e, n));
  const under = { ...road("w2", [[-30, -30], [30, 30]]), layer: 0, bridge: false };
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]]), under], [], hump);
  assert.ok(Math.abs(defined(ground(0, 0)) - 10) < 0.01, `${ground(0, 0)}`);
  assert.ok(Math.abs(defined(ground(1, 1)) - 10) < 0.01);
});

test("over a tunnel passing under a bridge the ground its room, roof and cover need stays: the bridge's abutment", () => {
  const bridge = road("w1", [[-10, 0], [10, 0]]);
  const tunnel = { ...road("w3", [[0, -30], [0, 30]]), layer: -1, bridge: false, tunnel: true };
  const leading = [road("w4", [[0, -40], [0, -30]], { layer: 0, bridge: false }), road("w5", [[0, 30], [0, 40]], { layer: 0, bridge: false })];
  assert.equal(bareUnderBridges([bridge, tunnel, ...leading], [], model)(0, 0), 14);
  const withDeepPortals = bareUnderBridges([bridge, tunnel, ...leading], [], (e, n) => (Math.abs(n) >= 30 ? 2 : model(e, n)));
  assert.ok(Math.abs(defined(withDeepPortals(0, 0)) - 10) < 0.01);
});

test("beside a way running along under a bridge the ground is spanned across the bridge", () => {
  const along = { ...road("w2", [[-30, 1], [30, 1]]), layer: 0, bridge: false };
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]]), along], [], model);
  assert.ok(Math.abs(defined(ground(0, 1)) - 10.01) < 0.01);
});

test("at a span's ends, where the bridge lands on the ground, the model's ground stays", () => {
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]])], [], model);
  assert.equal(ground(9.5, 0), 14);
  assert.equal(ground(-9.5, 1), 14);
  const joined = bareUnderBridges([road("w1", [[-10, 0], [0, 0]]), road("w2", [[0, 0], [10, 0]])], [], model);
  assert.ok(Math.abs(defined(joined(0.5, 0)) - 10) < 0.01);
});

test("the model's ground stays at a span's ends under a bridge's outline too, but for a way passing under there", () => {
  const outline = { osm: "w9", polygon: { outer: [[-11, -12], [11, -12], [11, 12], [-11, 12]] satisfies [number, number][], holes: [] } };
  const hump = byNorthing((n) => (Math.abs(n) < 12 ? 14 : 10));
  const bridge = road("w1", [[-10, 0], [10, 0]]);
  const ground = bareUnderBridges([bridge], [outline], hump);
  for (const e of [-10.5, -9.5, 9.5, 10.5]) {
    assert.deepEqual([ground(e, 0), ground(e, 8)], [14, 14], `${e}`);
  }
  assert.deepEqual([ground(-7, 0), ground(7, 8)], [10, 10]);
  const passing = road("w2", [[9, -30], [9, 30]], { layer: 0, bridge: false });
  assert.equal(bareUnderBridges([bridge, passing], [outline], hump)(9, 0), 10);
});

const ground14 = (portal: number) => (e: number, n: number) => (Math.abs(n) >= 30 ? portal : model(e, n));
const passage = (osm: string, line: [number, number][], extra: Partial<Road> = {}) => road(osm, line, { layer: 0, bridge: false, ...extra });
const rounded = (height: number | undefined) => Number(defined(height).toFixed(2));

test("a bridge running any way is spanned across its own sides, as wide as its way", () => {
  const along = (e: number, n: number) => (e * 0.8 + n * 0.6);
  const across = (e: number, n: number) => (n * 0.8 - e * 0.6);
  const hump = (e: number, n: number) => (Math.abs(across(e, n)) < 7 && Math.abs(along(e, n)) < 20 ? 14 : 10 + along(e, n) / 100);
  const ground = bareUnderBridges([road("w1", [[-16, -12], [-16, -12], [16, 12]], { width: 9 })], [], hump);
  assert.equal(rounded(ground(8, 6)), 10.1);
  assert.equal(rounded(ground(8 - 0.6 * 6.9, 6 + 0.8 * 6.9)), 10.1);
  assert.equal(ground(8 - 0.6 * 7.1, 6 + 0.8 * 7.1), hump(8 - 0.6 * 7.1, 6 + 0.8 * 7.1));
});

test("the ground stays unknown where the model has none, and as it is where one side of the gap is unknown", () => {
  const bridge = [road("w1", [[-10, 0], [10, 0]])];
  assert.equal(bareUnderBridges(bridge, [], () => undefined)(0, 0), undefined);
  assert.equal(bareUnderBridges(bridge, [], (e, n) => (n > reach ? undefined : model(e, n)))(0, 0), 14);
  assert.equal(bareUnderBridges(bridge, [], (e, n) => (n < -reach ? undefined : model(e, n)))(0, 0), 14);
});

test("the ground is spanned only as far as can be looked across", () => {
  const outline = (side: number) => ({ osm: "w9", polygon: { outer: [[-10, -side], [10, -side], [10, side], [-10, side]] satisfies [number, number][], holes: [] } });
  const over = (side: number) => bareUnderBridges([road("w1", [[-9, 0], [9, 0]])], [outline(side)], byNorthing((n) => (Math.abs(n) < side ? 14 : 10)))(0, 0);
  assert.equal(over(59), 10);
  assert.equal(over(61), 14);
});

test("an outline no bridge way starts in does not widen a bridge's gap", () => {
  const apart = { osm: "w9", polygon: { outer: [[30, -12], [50, -12], [50, 12], [30, 12]] satisfies [number, number][], holes: [] } };
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]])], [apart], byNorthing((n) => (Math.abs(n) < 12 ? 14 : 10)));
  assert.equal(ground(40, 0), 14);
});

test("a way passing under at a small angle to a bridge does not turn the gap along itself, one at a wider angle does", () => {
  const curved = (e: number, n: number) => (Math.abs(n) < reach && Math.abs(e) < 40 ? 14 : 10 + (e * e) / 1000);
  const under = (degrees: number) => {
    const [x, y] = [Math.cos((degrees * Math.PI) / 180) * 30, Math.sin((degrees * Math.PI) / 180) * 30];
    return rounded(bareUnderBridges([road("w1", [[-40, 0], [40, 0]]), passage("w2", [[-x, -y], [x, y]])], [], curved)(2, 0.5));
  };
  assert.equal(under(20), 10);
  assert.ok(under(40) > 10.01, `${under(40)}`);
});

test("the abutment over a tunnel is as high as the highest portal of its network and what its room needs", () => {
  const bridge = road("w1", [[-10, 0], [10, 0]]);
  const tunnel = (osm: string, line: [number, number][], extra: Partial<Road> = {}) => passage(osm, line, { layer: -1, tunnel: true, ...extra });
  const leading = [passage("w4", [[0, -40], [0, -30]]), passage("w5", [[0, 30], [0, 40]])];
  const over = (ways: Road[], heightAt = ground14(5), e = 0) => rounded(bareUnderBridges([bridge, ...ways], [], heightAt)(e, 0));
  const whole = over([tunnel("w3", [[0, -30], [0, 30]]), ...leading]);
  assert.ok(whole > 8 && whole < 14, `${whole}`);
  assert.equal(over([tunnel("w3", [[0, -30], [0, 30]]), ...leading], ground14(6)), whole + 1);
  assert.equal(over([tunnel("w3", [[0, -30], [0, 2]]), tunnel("w6", [[0, 2], [0, 30]]), ...leading]), whole);
  assert.equal(over([tunnel("w3", [[0, -30], [0, 30]]), ...leading], (e, n) => (n >= 30 ? 5 : n <= -30 ? 1 : model(e, n))), whole);
  assert.equal(over([tunnel("w3", [[0, -30], [0, 30]])]), 10);
  assert.ok(over([tunnel("w3", [[0, -30], [0, 30]], { width: 2 }), ...leading], ground14(5), 5.9) > 10);
  assert.equal(over([tunnel("w3", [[0, -30], [0, 30]], { width: 2 }), ...leading], ground14(5), 6.1), 10);
});

test("a way's gap is its own width and no more", () => {
  const ridges = byNorthing((n) => (Math.abs(n) < 7 || (Math.abs(n) >= 8 && Math.abs(n) < 14) ? 14 : 10));
  const ground = bareUnderBridges([road("w1", [[-10, 0], [10, 0]], { width: 9 })], [], ridges);
  assert.deepEqual([ground(0, 6.9), ground(0, 10)], [10, 14]);
});

test("a bridge's outline reaches only as far as its shape", () => {
  const corner: [number, number][] = [[-10, -12], [40, -12], [40, -8], [10, -8], [10, 12], [-10, 12]];
  const ground = bareUnderBridges([road("w1", [[-9, 0], [9, 0]])], [{ osm: "w9", polygon: { outer: corner, holes: [] } }], byNorthing((n) => (Math.abs(n) < 12 ? 14 : 10)));
  assert.equal(ground(5, 10), 10);
  assert.equal(ground(30, 6), 14);
});

test("a tunnel's piece under a bridge has its abutment from a portal far along the network", () => {
  const piece = (osm: string, from: number, to: number) => passage(osm, [[0, from], [0, to]], { layer: -1, tunnel: true });
  const ways = [road("w1", [[-10, 0], [10, 0]]), piece("w3", -30, -10), piece("w6", 10, 30), piece("w7", -10, 10), passage("w5", [[0, 30], [0, 40]])];
  const over = bareUnderBridges(ways, [], (e, n) => (n >= 30 ? 7 : model(e, n)))(0, 0);
  assert.ok(defined(over) > 10.5, `${over}`);
});
