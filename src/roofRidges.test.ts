import assert from "node:assert/strict";
import test from "node:test";
import type { Point } from "./geometry.ts";
import type { Building } from "./osm.ts";
import { ridgeRoofs } from "./roofRidges.ts";
import { without } from "./testing.ts";

const building = (outer: Point[], fields: Partial<Building> = {}): Building => ({
  osm: "w1",
  kind: "yes",
  part: true,
  hasParts: false,
  height: 10,
  minHeight: 0,
  roofHeight: 4,
  polygon: { outer, holes: [] },
  ...fields,
});

const BENDING_WING: Point[] = [[0, 0], [10, 0], [12, 10], [10, 20], [0, 20], [2, 10]];

function shareAt(faces: { points: number[]; triangles: number[] }, p: Point): number | undefined {
  const at = (i: number) => [faces.points[3 * i], faces.points[3 * i + 1], faces.points[3 * i + 2]];
  for (let t = 0; t < faces.triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(faces.triangles[t + k]));
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    const l1 = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / d;
    const l2 = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
      return l1 * a[2] + l2 * b[2] + l3 * c[2];
    }
  }
  return undefined;
}

test("a ridge from side to side bends with the wing: its slopes rise from the eaves to it", () => {
  const wing = building(BENDING_WING);
  assert.equal(ridgeRoofs([wing], [[[5, 0], [7, 10], [5, 20]]]), 1);
  const faces = wing.roofFaces;
  assert.ok(faces);
  const [sidePoints, ridgePoints] = [5, 3];
  assert.equal(faces.points.length / 3, 2 * (sidePoints + ridgePoints));
  assert.equal(shareAt(faces, [7, 10]), 1);
  assert.equal(shareAt(faces, [5, 0.001])?.toFixed(2), "1.00");
  assert.equal(shareAt(faces, [4.5, 10])?.toFixed(2), "0.50");
  assert.equal(shareAt(faces, [9.5, 10])?.toFixed(2), "0.50");
  const [eavesE, ridgeE] = [1, 6];
  assert.equal(shareAt(faces, [2.5, 5])?.toFixed(2), ((2.5 - eavesE) / (ridgeE - eavesE)).toFixed(2));
  assert.equal(faces.triangles.length / 3, 8);
  assert.equal(wing.roofShape, undefined);
});

test("a ridge ending inside the outline is hipped down to the corners beyond it", () => {
  const block = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  assert.equal(ridgeRoofs([block], [[[0, 5], [15, 5]]]), 1);
  const faces = block.roofFaces;
  assert.ok(faces);
  assert.equal(shareAt(faces, [15, 5]), 1);
  assert.equal(shareAt(faces, [0, 5]), 1);
  assert.equal(shareAt(faces, [17.5, 5])?.toFixed(2), "0.50");
  assert.equal(shareAt(faces, [10, 2.5])?.toFixed(2), "0.50");
  assert.equal(shareAt(faces, [19.9, 5])?.toFixed(2), "0.02");
  const hippedAtBothEnds = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  assert.equal(ridgeRoofs([hippedAtBothEnds], [[[5, 5], [15, 5]]]), 1);
  assert.equal(shareAt(hippedAtBothEnds.roofFaces ?? { points: [], triangles: [] }, [2.5, 5])?.toFixed(2), "0.50");
});

test("no roof from a ridge that does not reach a side, on an outline with parts, or a building with a shape of its own", () => {
  const outside = building(BENDING_WING);
  assert.equal(ridgeRoofs([outside], [[[5, 0], [7, 10], [25, 10]]]), 0);
  assert.equal(outside.roofFaces, undefined);
  const outline = building(BENDING_WING, { hasParts: true, part: false });
  const shaped = building(BENDING_WING, { roofShape: "gabled", roofAngle: 90 });
  const flat = without(building(BENDING_WING), "roofHeight");
  assert.equal(ridgeRoofs([outline, shaped, flat], [[[5, 0], [7, 10], [5, 20]]]), 0);
  const guessed = building(BENDING_WING, { roofShape: "gabled", roofShapeEstimated: true, roofAngle: 0 });
  assert.equal(ridgeRoofs([guessed], [[[5, 0], [7, 10], [5, 20]]]), 1);
  assert.equal(guessed.roofAngle, undefined);
});

test("a cross gable's ridge goes to it alone, not to the longer roof under it", () => {
  const long = building([[0, 0], [30, 0], [30, 10], [0, 10]], { osm: "w1" });
  const cross = building([[10, 0], [20, 0], [20, 10], [10, 10]], { osm: "w2", height: 11 });
  assert.equal(ridgeRoofs([long, cross], [[[15, 0], [15, 10]], [[0, 5], [30, 5]]]), 2);
  assert.ok(long.roofFaces && cross.roofFaces);
  assert.ok(Math.abs((shareAt(long.roofFaces, [15, 1]) ?? 0) - 0.2) < 1e-9);
  assert.ok(Math.abs((shareAt(cross.roofFaces, [12.5, 5]) ?? 0) - 0.5) < 1e-9);
  assert.equal(shareAt(cross.roofFaces, [15, 1]), 1);
});

test("a wing's ridge running into the main ridge: its slopes go on into the main roof, a valley between", () => {
  const block = building([[0, 0], [20, 0], [20, 10], [0, 10]]);
  const [main, wing]: Point[][] = [[[0, 5], [15, 5]], [[10, 0], [10, 5]]];
  assert.equal(ridgeRoofs([block], [main, wing]), 1);
  const faces = block.roofFaces;
  assert.ok(faces);
  assert.ok(Math.abs((shareAt(faces, [11.5, 3.5]) ?? 0) - 0.85) < 1e-9);
  assert.ok(Math.abs((shareAt(faces, [17, 2.5]) ?? 0) - 0.5) < 1e-9);
});

test("a ridge over where two roofs meet goes to the part over both, not to either", () => {
  // west and east are both smaller than cross: the smallest that holds a ridge is given it
  const west = building([[5, 0], [15.2, 0], [15.2, 10], [5, 10]], { osm: "w1" });
  const east = building([[15.2, 0], [25, 0], [25, 10], [15.2, 10]], { osm: "w2" });
  const cross = building([[8, 0], [22, 0], [22, 10], [8, 10]], { osm: "w3", height: 11 });
  const ridges: Point[][] = [[[15, 0], [15, 10]], [[5, 5], [15.2, 5]], [[15.2, 5], [25, 5]]];
  assert.equal(ridgeRoofs([west, east, cross], ridges), 3);
  assert.ok(west.roofFaces && east.roofFaces && cross.roofFaces);
  assert.equal(shareAt(cross.roofFaces, [15, 1]), 1);
  assert.ok(Math.abs((shareAt(west.roofFaces, [10, 1]) ?? 0) - 0.2) < 1e-9);
  assert.ok(Math.abs((shareAt(east.roofFaces, [20, 1]) ?? 0) - 0.2) < 1e-9);
});

test("a ridge ending at a corner, and a second ridge across a slope", () => {
  const square = building([[0, 0], [10, 0], [10, 10], [0, 10]]);
  assert.equal(ridgeRoofs([square], [[[0, 0], [10, 10]], [[5, 5], [10, 2]]]), 1);
  const faces = square.roofFaces;
  assert.ok(faces);
  assert.equal(shareAt(faces, [10, 10]), 1);
  assert.equal(shareAt(faces, [10, 2]), 1);
  assert.equal(shareAt(faces, [0, 10]), 0);
});

test("a slope's side turning in near the ridge's end folds no triangle under it", () => {
  const block = building([[-63.6, -511.6], [-67.1, -508.7], [-70.6, -505.9], [-66.3, -499.7], [-66.8, -498.2], [-63.7, -490], [-50.6, -495.3], [-46.8, -498.7], [-42.3, -504.3], [-52.9, -508]]);
  assert.equal(ridgeRoofs([block], [[[-67.1, -508.7], [-52.5, -499.5]]]), 1);
  const faces = block.roofFaces;
  assert.ok(faces);
  const at = (i: number) => [faces.points[3 * i], faces.points[3 * i + 1]];
  let covered = 0;
  for (let t = 0; t < faces.triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(faces.triangles[t + k]));
    covered += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  const outer = block.polygon.outer;
  const area = Math.abs(outer.reduce((sum, [x, y], i) => sum + x * outer[(i + 1) % outer.length][1] - outer[(i + 1) % outer.length][0] * y, 0)) / 2;
  assert.ok(Math.abs(covered - area) < 0.01, `${covered} over ${area}`);
});

test("cross gables over a hipped roof: no triangle upright in the wall beside a gable, a valley from its foot instead", () => {
  // the gables' apexes are a centimetre off the wall's line, as rounded coordinates put them
  const south: Point[] = [[0, 0], [5.5, 0], [8, 0.01], [10.5, 0], [21.5, 0], [24, 0.01], [26.5, 0], [32, 0]];
  const block = building([...south, [32, 19], [0, 19]]);
  const ridges: Point[][] = [[[8, 9.5], [24, 9.5]], [[8, 0.01], [8, 9.5]], [[24, 0.01], [24, 9.5]]];
  assert.equal(ridgeRoofs([block], ridges), 1);
  const faces = block.roofFaces;
  assert.ok(faces);
  const besideGables: Point[] = [[27.5, 1], [4.5, 1]];
  for (const p of besideGables) {
    const share = shareAt(faces, p);
    assert.ok(share !== undefined && share < 0.3, `${share} at ${p}`);
  }
  const at = (i: number) => [faces.points[3 * i], faces.points[3 * i + 1]];
  for (let t = 0; t < faces.triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(faces.triangles[t + k]));
    const twice = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    assert.ok(twice > 0.1 * Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])), `upright ${a} ${b} ${c}`);
  }
});
