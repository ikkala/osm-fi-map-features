import { boxCentre, orientedBox, pointInRing, ringEdges, simplifyRing, type Point, type Ring } from "./geometry.ts";
import type { Building } from "./osm.ts";
import { ridgeRoofs, roofTriangles } from "./roofRidges.ts";
import { itemAt, pairsOf } from "./sequences.ts";

const SQUARE_TOLERANCE_RAD = (12 * Math.PI) / 180;
const MERGE_M = 0.3;
const MAX_CORNERS = 12;
/** The main wing's ridge runs along it only where it is clearly longer than wide */
const MIN_LENGTH_TO_WIDTH = 1.1;

export interface WingRidges {
  gabled: Point[][];
  /** Empty where a wing is too short for a hipped ridge */
  hipped: Point[][];
  /** From the main wing's ridge to its eaves */
  run: number;
}

type Axis = "u" | "v";

interface Wing {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  axis?: Axis;
}

/** Each corner between an edge along u and one along v; undefined when an edge runs at a slant */
function squaredCorners(ring: Ring, toLocal: (p: Point) => Point): Point[] | undefined {
  const local = simplifyRing(ring, MERGE_M / 2).map(toLocal);
  const edges: { axis: Axis; at: number }[] = [];
  for (const [a, b] of ringEdges(local)) {
    const [du, dv] = [b[0] - a[0], b[1] - a[1]];
    if (Math.hypot(du, dv) < MERGE_M) {
      continue;
    }
    const angle = Math.atan2(Math.abs(dv), Math.abs(du));
    const axis: Axis | undefined = angle <= SQUARE_TOLERANCE_RAD ? "u" : angle >= Math.PI / 2 - SQUARE_TOLERANCE_RAD ? "v" : undefined;
    if (axis === undefined) {
      return undefined;
    }
    const at = axis === "u" ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2;
    const last = edges[edges.length - 1];
    if (last && last.axis === axis) {
      last.at = (last.at + at) / 2;
    } else {
      edges.push({ axis, at });
    }
  }
  const [first, last] = [edges[0], edges.at(-1)];
  if (first && last && first !== last && first.axis === last.axis) {
    edges.pop();
    first.at = (first.at + last.at) / 2;
  }
  if (edges.length < 6 || edges.length > MAX_CORNERS || edges.length % 2 !== 0) {
    return undefined;
  }
  return ringEdges(edges).map(([edge, next]) => (edge.axis === "u" ? [next.at, edge.at] : [edge.at, next.at]));
}

function sortedAndMerged(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    const last = out.at(-1);
    if (last === undefined || v - last > MERGE_M) {
      out.push(v);
    }
  }
  return out;
}

const nearest = (values: number[], v: number) => values.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(itemAt(values, best) - v) ? i : best), 0);

/**
 * Each way an outline of square corners (an L, a T, a U) is cut at its inner corners into rectangles, its wings; none
 * for a rectangle, which has shapes of its own
 */
export function wingRidges(ring: Ring): WingRidges[] {
  const box = orientedBox(ring);
  const centre = boxCentre(ring, box.angle);
  const [cos, sin] = [Math.cos(box.angle), Math.sin(box.angle)];
  const toLocal = ([e, n]: Point): Point => [(e - centre[0]) * cos + (n - centre[1]) * sin, -(e - centre[0]) * sin + (n - centre[1]) * cos];
  const toWorld = ([u, v]: Point): Point => [centre[0] + u * cos - v * sin, centre[1] + u * sin + v * cos];
  const corners = squaredCorners(ring, toLocal);
  if (!corners) {
    return [];
  }
  const us = sortedAndMerged(corners.map(([u]) => u));
  const vs = sortedAndMerged(corners.map(([, v]) => v));
  const [nu, nv] = [us.length - 1, vs.length - 1];
  const inside = pairsOf(us).map(([u0, u1]) => pairsOf(vs).map(([v0, v1]) => pointInRing([(u0 + u1) / 2, (v0 + v1) / 2], corners)));
  const cell = (i: number, j: number) => inside[i]?.[j] ?? false;
  const area = ringEdges(corners).reduce((sum, [[u, v], [nextU, nextV]]) => sum + u * nextV - nextU * v, 0);
  const innerCorners = corners.filter((c, i) => {
    const [a, b] = [itemAt(corners, (i + corners.length - 1) % corners.length), itemAt(corners, (i + 1) % corners.length)];
    const cross = (c[0] - a[0]) * (b[1] - c[1]) - (c[1] - a[1]) * (b[0] - c[0]);
    return Math.sign(cross) === -Math.sign(area);
  });
  if (innerCorners.length === 0 || innerCorners.length > 4) {
    return [];
  }
  const out: WingRidges[] = [];
  const seen = new Set<string>();
  for (let choice = 0; choice < 1 << innerCorners.length; choice++) {
    // u<i>,<j> is the wall between the cells i - 1,j and i,j, and v<i>,<j> between i,j - 1 and i,j
    const walls = new Set<string>();
    for (const [k, [u, v]] of innerCorners.entries()) {
      const [i0, j0] = [nearest(us, u), nearest(vs, v)];
      if ((choice >> k) & 1) {
        for (const step of [1, -1]) {
          for (let i = step > 0 ? i0 : i0 - 1; cell(i, j0 - 1) && cell(i, j0); i += step) {
            walls.add(`v${i},${j0}`);
          }
        }
      } else {
        for (const step of [1, -1]) {
          for (let j = step > 0 ? j0 : j0 - 1; cell(i0 - 1, j) && cell(i0, j); j += step) {
            walls.add(`u${i0},${j}`);
          }
        }
      }
    }
    const wings = wingsBetween(nu, nv, cell, walls, us, vs);
    const key = wings?.map((w) => [w.u0, w.u1, w.v0, w.v1].map((x) => x.toFixed(1)).join(",")).sort().join(";");
    if (!wings || wings.length < 2 || key === undefined || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const ridges = ridgesOf(wings, corners);
    const length = ([a, b]: [Point, Point]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (ridges && ridges.hipped.some((line) => length(line) < MERGE_M)) {
      ridges.hipped = [];
    }
    if (ridges) {
      out.push({ gabled: ridges.gabled.map((line) => line.map(toWorld)), hipped: ridges.hipped.map((line) => line.map(toWorld)), run: ridges.run });
    }
  }
  return out;
}

/** Undefined when the cells between some walls make no rectangle */
function wingsBetween(nu: number, nv: number, cell: (i: number, j: number) => boolean, walls: Set<string>, us: number[], vs: number[]): Wing[] | undefined {
  const inWing = new Set<string>();
  const wings: Wing[] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      if (!cell(i, j) || inWing.has(`${i},${j}`)) {
        continue;
      }
      const stack: [number, number][] = [[i, j]];
      inWing.add(`${i},${j}`);
      const members: [number, number][] = [];
      while (stack.length > 0) {
        const top = stack.pop();
        if (!top) {
          break;
        }
        const [a, b] = top;
        members.push([a, b]);
        const next: [number, number, string][] = [
          [a + 1, b, `u${a + 1},${b}`],
          [a - 1, b, `u${a},${b}`],
          [a, b + 1, `v${a},${b + 1}`],
          [a, b - 1, `v${a},${b}`],
        ];
        for (const [x, y, wall] of next) {
          if (cell(x, y) && !inWing.has(`${x},${y}`) && !walls.has(wall)) {
            inWing.add(`${x},${y}`);
            stack.push([x, y]);
          }
        }
      }
      const [i0, i1] = [Math.min(...members.map(([a]) => a)), Math.max(...members.map(([a]) => a))];
      const [j0, j1] = [Math.min(...members.map(([, b]) => b)), Math.max(...members.map(([, b]) => b))];
      const isRectangle = members.length === (i1 - i0 + 1) * (j1 - j0 + 1);
      if (!isRectangle) {
        return undefined;
      }
      wings.push({ u0: itemAt(us, i0), u1: itemAt(us, i1 + 1), v0: itemAt(vs, j0), v1: itemAt(vs, j1 + 1) });
    }
  }
  return wings;
}

function onOutline(corners: Point[], axis: Axis, at: number, a: number, b: number): boolean {
  const covered = ringEdges(corners).flatMap(([c, d]): [number, number][] => {
    const edgeAxis: Axis = Math.abs(c[1] - d[1]) < 1e-6 ? "u" : "v";
    if (edgeAxis !== axis || Math.abs((axis === "u" ? c[1] : c[0]) - at) > MERGE_M) {
      return [];
    }
    const [x, y] = axis === "u" ? [c[0], d[0]] : [c[1], d[1]];
    return [[Math.min(x, y), Math.max(x, y)]];
  });
  return [a + (b - a) * 0.05, (a + b) / 2, a + (b - a) * 0.95].every((p) => covered.some(([x, y]) => p >= x - MERGE_M && p <= y + MERGE_M));
}

/**
 * The largest wing's ridge runs along its length, each other's from its outer end into the ridge of the wing it joins;
 * undefined when the wings do not join so
 */
function ridgesOf(wings: Wing[], corners: Point[]): { gabled: [Point, Point][]; hipped: [Point, Point][]; run: number } | undefined {
  const size = (w: Wing) => (w.u1 - w.u0) * (w.v1 - w.v0);
  const main = wings.reduce((best, w) => (size(w) > size(best) ? w : best));
  const [mu, mv] = [main.u1 - main.u0, main.v1 - main.v0];
  if (Math.max(mu, mv) < MIN_LENGTH_TO_WIDTH * Math.min(mu, mv)) {
    return undefined;
  }
  main.axis = mu >= mv ? "u" : "v";
  const ridges = new Map<Wing, { axis: Axis; from: number; to: number; hipFrom: boolean; hipTo: boolean }>();
  const placed: Wing[] = [main];
  {
    const [from, to] = main.axis === "u" ? [main.u0, main.u1] : [main.v0, main.v1];
    const endsOnOutline = [from, to].every((at) => (main.axis === "u" ? onOutline(corners, "v", at, main.v0, main.v1) : onOutline(corners, "u", at, main.u0, main.u1)));
    if (!endsOnOutline) {
      return undefined;
    }
    ridges.set(main, { axis: main.axis, from, to, hipFrom: true, hipTo: true });
  }
  const rest = wings.filter((w) => w !== main);
  while (rest.length > 0) {
    let joined = false;
    for (const w of rest) {
      for (const p of placed) {
        const shared = sharedSide(w, p);
        const pr = ridges.get(p);
        if (!shared || !pr || shared.axis !== pr.axis) {
          continue;
        }
        const axis: Axis = shared.axis === "u" ? "v" : "u";
        const pRidge = pr.axis === "u" ? (p.v0 + p.v1) / 2 : (p.u0 + p.u1) / 2;
        const [lo, hi] = axis === "u" ? [w.u0, w.u1] : [w.v0, w.v1];
        const outer = Math.abs(lo - shared.at) < Math.abs(hi - shared.at) ? hi : lo;
        const outerOnOutline = axis === "u" ? onOutline(corners, "v", outer, w.v0, w.v1) : onOutline(corners, "u", outer, w.u0, w.u1);
        if (!outerOnOutline) {
          continue;
        }
        // a wing flush with an end of the one it joins (an L's corner) ends that one's ridge where the two meet
        const [wLo, wHi] = pr.axis === "u" ? [w.u0, w.u1] : [w.v0, w.v1];
        const [pLo, pHi] = pr.axis === "u" ? [p.u0, p.u1] : [p.v0, p.v1];
        const meet = (wLo + wHi) / 2;
        if (Math.abs(wHi - pHi) < MERGE_M && Math.abs(pr.to - pHi) < MERGE_M) {
          Object.assign(pr, { to: meet, hipTo: false });
        } else if (Math.abs(wLo - pLo) < MERGE_M && Math.abs(pr.from - pLo) < MERGE_M) {
          Object.assign(pr, { from: meet, hipFrom: false });
        }
        ridges.set(w, { axis, from: outer, to: pRidge, hipFrom: true, hipTo: false });
        placed.push(w);
        rest.splice(rest.indexOf(w), 1);
        joined = true;
        break;
      }
      if (joined) {
        break;
      }
    }
    if (!joined) {
      return undefined;
    }
  }
  const gabled: [Point, Point][] = [];
  const hipped: [Point, Point][] = [];
  for (const [w, { axis, from, to, hipFrom, hipTo }] of ridges) {
    const across = axis === "u" ? (w.v0 + w.v1) / 2 : (w.u0 + w.u1) / 2;
    const half = (axis === "u" ? w.v1 - w.v0 : w.u1 - w.u0) / 2;
    const [a, b] = [from + (hipFrom ? Math.sign(to - from) * half : 0), to - (hipTo ? Math.sign(to - from) * half : 0)];
    const line = (s: number, t: number): [Point, Point] => (axis === "u" ? [[s, across], [t, across]] : [[across, s], [across, t]]);
    gabled.push(line(from, to));
    hipped.push(line(a, b));
  }
  return { gabled, hipped, run: Math.min(mu, mv) / 2 };
}

function sharedSide(a: Wing, b: Wing): { axis: Axis; at: number } | undefined {
  const overlap = (x0: number, x1: number, y0: number, y1: number) => Math.min(x1, y1) - Math.max(x0, y0) > MERGE_M;
  if ((Math.abs(a.v1 - b.v0) < MERGE_M || Math.abs(a.v0 - b.v1) < MERGE_M) && overlap(a.u0, a.u1, b.u0, b.u1)) {
    return { axis: "u", at: Math.abs(a.v1 - b.v0) < MERGE_M ? a.v1 : a.v0 };
  }
  if ((Math.abs(a.u1 - b.u0) < MERGE_M || Math.abs(a.u0 - b.u1) < MERGE_M) && overlap(a.v0, a.v1, b.v0, b.v1)) {
    return { axis: "v", at: Math.abs(a.u1 - b.u0) < MERGE_M ? a.u1 : a.u0 };
  }
  return undefined;
}

/** The share of the roof's height at a point: 0 at the eaves, 1 at the ridges */
export function roofShareOf(ring: Ring, ridges: Point[][]): ((p: Point) => number | undefined) | undefined {
  const building: Building = {
    osm: "",
    kind: "yes",
    part: false,
    hasParts: false,
    height: 10,
    minHeight: 0,
    roofHeight: 1,
    roofShapeEstimated: true,
    polygon: { outer: ring, holes: [] },
  };
  if (ridgeRoofs([building], ridges) === 0 || !building.roofFaces) {
    return undefined;
  }
  const triangles = roofTriangles(building.roofFaces);
  return ([e, n]) => {
    for (const [a, b, c] of triangles) {
      const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(det) < 1e-12) {
        continue;
      }
      const l1 = ((b[1] - c[1]) * (e - c[0]) + (c[0] - b[0]) * (n - c[1])) / det;
      const l2 = ((c[1] - a[1]) * (e - c[0]) + (a[0] - c[0]) * (n - c[1])) / det;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
        return l1 * a[2] + l2 * b[2] + l3 * c[2];
      }
    }
    return undefined;
  };
}
