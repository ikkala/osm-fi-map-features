import assert from "node:assert/strict";
import test from "node:test";
import { Ground, latticed } from "./ground.ts";

test("a ground's layers lie over those under them, in their order, and each stays as it was laid", () => {
  const ground = new Ground((e) => e);
  ground.lay("levelled", (below) => (e, n) => (below(e, n) ?? 0) + 1);
  const levelled = ground.at("levelled");
  ground.lay("walls", (below) => (e, n) => (below(e, n) ?? 0) * 2);
  assert.equal(ground.at("model")(3, 0), 3);
  assert.equal(levelled(3, 0), 4);
  assert.equal(ground.at("walls")(3, 0), 8);
  // the bare layer, passed over, is the levelled ground
  assert.equal(ground.at("bare")(3, 0), 4);
  assert.equal(ground.top(3, 0), 8);
});

test("a ground's layer cannot be laid out of order, nor asked for before it is laid", () => {
  const ground = new Ground(() => 0);
  ground.lay("portals", (below) => below);
  assert.throws(() => ground.lay("walls", (below) => below), /walls layer laid after its portals layer/);
  assert.throws(() => ground.at("buildings"), /buildings layer is not laid yet/);
});

test("latticed is the projection at the lattice's points and continuous across squares", () => {
  const toTm = (e: number, n: number): [number, number] => [e + 1e-4 * n * n, n + 1e-4 * e * e];
  const at = latticed(toTm, 100, 10);
  assert.deepEqual(at(30, 40), toTm(30, 40));
  for (const [e, n] of [
    [100, 55],
    [37, 200],
  ]) {
    const [a, b] = [at(e - 1e-9, n - 1e-9), at(e, n)];
    assert.ok(Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6);
  }
});
