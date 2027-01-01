import { distancesAlong, distanceToRing, distanceToSegment, halfwayAlong, nearestOnSegment, pointInRing, pushTo, ringArea, ringEdges, type Point } from "./geometry.ts";
import type { Building } from "./osm.ts";
import { firstOf, itemAt, lastOf } from "./sequences.ts";

const SNAP_M = 0.5;
const UPRIGHT_M = 0.1;

/**
 * A roof as triangles over the outline: each point east, north and its share of the roof's height (0 at the eaves,
 * 1 at the ridge), and three point indices per triangle. A point with a share over 0 on the outline is where a
 * ridge meets the wall: the gable under it rises to it.
 */
export interface RoofFaces {
  points: number[];
  triangles: number[];
}

export type RoofCorner = [east: number, north: number, share: number];

export function roofTriangles({ points, triangles }: RoofFaces): [RoofCorner, RoofCorner, RoofCorner][] {
  const cornerAt = (t: number): RoofCorner => {
    const k = 3 * itemAt(triangles, t);
    return [itemAt(points, k), itemAt(points, k + 1), itemAt(points, k + 2)];
  };
  const corners: [RoofCorner, RoofCorner, RoofCorner][] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    corners.push([cornerAt(t), cornerAt(t + 1), cornerAt(t + 2)]);
  }
  return corners;
}

type Ring = { point: Point; share: number }[];
/** The side and the ridge both run from the ridge's start to its end */
interface Slope {
  ring: Ring;
  side: Ring;
  ridge: Ring;
}

function onRing(ring: Ring, p: Point): { edge: number; point: Point } | undefined {
  let best: { edge: number; point: Point; distance: number } | undefined;
  for (const [edge, [{ point: a }, { point: b }]] of ringEdges(ring).entries()) {
    const distance = distanceToSegment(p, a, b);
    if (distance <= SNAP_M && (!best || distance < best.distance)) {
      best = { edge, point: nearestOnSegment(p, a, b), distance };
    }
  }
  return best;
}

function placeRidgeEnd(ring: Ring, p: Point): Ring[number] | undefined {
  const at = onRing(ring, p);
  if (!at) {
    return undefined;
  }
  for (const k of [at.edge, (at.edge + 1) % ring.length]) {
    const { point } = itemAt(ring, k);
    if (Math.hypot(point[0] - at.point[0], point[1] - at.point[1]) < 1e-3) {
      const raised = { point, share: 1 };
      ring[k] = raised;
      return raised;
    }
  }
  const vertex = { point: at.point, share: 1 };
  ring.splice(at.edge + 1, 0, vertex);
  return vertex;
}

/** One corner of the side the ridge points at beyond its end: the hip to the other comes with the slope */
function hipCorner(ring: Ring, end: Point, before: Point): Ring[number] | undefined {
  const de = end[0] - before[0];
  const dn = end[1] - before[1];
  let best: { t: number; vertex: Ring[number] } | undefined;
  for (const [vertex, next] of ringEdges(ring)) {
    const [a, b] = [vertex.point, next.point];
    const ee = b[0] - a[0];
    const en = b[1] - a[1];
    const det = ee * dn - en * de;
    if (Math.abs(det) < 1e-12) {
      continue;
    }
    // end + t (de, dn) = a + u (ee, en)
    const t = (ee * (a[1] - end[1]) - en * (a[0] - end[0])) / det;
    const u = (de * (a[1] - end[1]) - dn * (a[0] - end[0])) / det;
    if (t > 0 && u >= 0 && u <= 1 && (!best || t < best.t)) {
      best = { t, vertex };
    }
  }
  return best?.vertex;
}

function split(ring: Ring, ridge: Point[]): [Slope, Slope] | undefined {
  const copy = [...ring];
  const [first, last] = [firstOf(ridge), lastOf(ridge)];
  const inside = (p: Point) => !onRing(copy, p) && pointInRing(p, copy.map(({ point }) => point));
  const startHip = inside(first) ? hipCorner(copy, first, itemAt(ridge, 1)) : undefined;
  const endHip = inside(last) ? hipCorner(copy, last, itemAt(ridge, ridge.length - 2)) : undefined;
  const start = startHip ?? placeRidgeEnd(copy, first);
  const end = start && (endHip ?? placeRidgeEnd(copy, last));
  if (!start || !end || start === end) {
    return undefined;
  }
  const i = copy.indexOf(start);
  const j = copy.indexOf(end);
  if (i < 0 || j < 0) {
    return undefined;
  }
  const between: Ring = ridge.slice(startHip ? 0 : 1, endHip ? ridge.length : -1).map((point) => ({ point, share: 1 }));
  const along: Ring = [start, ...between, end];
  const walk = (from: number, to: number) => {
    const out: Ring = [];
    for (let k = from; ; k = (k + 1) % copy.length) {
      out.push(itemAt(copy, k));
      if (k === to) {
        return out;
      }
    }
  };
  const one = walk(i, j);
  const other = walk(j, i).reverse();
  return [
    { ring: [...one, ...[...between].reverse()], side: one, ridge: along },
    { ring: [...other.slice().reverse(), ...between], side: other, ridge: along },
  ];
}

function lengthShares(chain: Ring): number[] {
  const along = distancesAlong(chain.map(({ point }) => point));
  const total = lastOf(along) || 1;
  return along.map((d) => d / total);
}

function addSlope(faces: RoofFaces, slope: Slope): void {
  // where a wing's ridge runs into the main one, the side's points on it go with the ridge: no triangle lies flat at
  // the top, and the valley runs up from the eaves
  const side = [...slope.side];
  const ridge = [...slope.ridge];
  while (side.length > 2 && itemAt(side, side.length - 2).share === 1) {
    side.pop();
    ridge.push(lastOf(side));
  }
  while (side.length > 2 && itemAt(side, 1).share === 1) {
    side.shift();
    ridge.unshift(firstOf(side));
  }
  const base = faces.points.length / 3;
  const vertices = [...side, ...ridge];
  for (const { point, share } of vertices) {
    faces.points.push(point[0], point[1], share);
  }
  const s = lengthShares(side);
  const r = lengthShares(ridge);
  const ring = slope.ring.map(({ point }) => point);
  // where the side turns in, a triangle turning against the slope would lie folded under it
  const turn = Math.sign(ringArea([...side, ...[...ridge].reverse()].map(({ point }) => point)));
  const upright = (a: Point, b: Point, c: Point) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) === turn;
  const inside = (a: Point, b: Point, c: Point) => upright(a, b, c) && pointInRing([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3], ring);
  const add = (a: number, b: number, c: number) => {
    const [p, q, t] = [itemAt(vertices, a).point, itemAt(vertices, b).point, itemAt(vertices, c).point];
    if (Math.abs((q[0] - p[0]) * (t[1] - p[1]) - (q[1] - p[1]) * (t[0] - p[0])) > 1e-9) {
      faces.triangles.push(base + a, base + b, base + c);
    }
  };
  // a gable's apex may be on the side's own line: a triangle up to it would stand upright in the wall
  const standing = (a: Point, b: Point, c: Point) => {
    const base = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const apart = Math.min(Math.hypot(c[0] - a[0], c[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]));
    return apart > UPRIGHT_M && Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < UPRIGHT_M * base;
  };
  let i = 0;
  let k = 0;
  while (i < side.length - 1 || k < ridge.length - 1) {
    const ridgeAt = side.length + k;
    const [corner, nextOnSide] = [itemAt(side, i), side[i + 1]];
    const [top, nextOnRidge] = [itemAt(ridge, k), ridge[k + 1]];
    let onSide = !nextOnRidge || (nextOnSide !== undefined && itemAt(s, i + 1) <= itemAt(r, k + 1));
    if (nextOnSide && nextOnRidge) {
      const bySide = inside(corner.point, nextOnSide.point, top.point);
      const byRidge = inside(corner.point, nextOnRidge.point, top.point);
      if (onSide && !bySide && byRidge) {
        onSide = false;
      } else if (!onSide && !byRidge && bySide) {
        onSide = true;
      }
      if (onSide && standing(corner.point, nextOnSide.point, top.point)) {
        onSide = false;
      }
    }
    if (onSide) {
      add(i, i + 1, ridgeAt);
      i++;
    } else {
      add(i, ridgeAt + 1, ridgeAt);
      k++;
    }
  }
}

/** Returns how many buildings got a roof from the ridges. A cross gable's ridge is its own, not the longer roof's under it */
export function ridgeRoofs(buildings: Building[], ridges: Point[][]): number {
  const roofed = buildings.filter(
    (building) => !building.hasParts && building.polygon.holes.length === 0 && building.roofHeight && !(building.roofShape && !building.roofShapeEstimated),
  );
  const ridgesOf = new Map<Building, Point[][]>();
  for (const ridge of ridges.filter((line) => line.length >= 2)) {
    let best: { building: Building; area: number } | undefined;
    for (const building of roofed) {
      const outer = building.polygon.outer;
      const at = halfwayAlong(ridge);
      if (pointInRing(at, outer) && distanceToRing(at, outer) > SNAP_M && ridge.every((p) => pointInRing(p, outer) || distanceToRing(p, outer) <= SNAP_M)) {
        const area = Math.abs(ringArea(outer));
        if (!best || area < best.area) {
          best = { building, area };
        }
      }
    }
    if (best) {
      pushTo(ridgesOf, best.building, ridge);
    }
  }
  let count = 0;
  for (const [building, mine] of ridgesOf) {
    const outer = building.polygon.outer;
    let slopes: Slope[] = [];
    let rings: Ring[] = [outer.map((point) => ({ point, share: 0 }))];
    for (const ridge of mine) {
      const at = halfwayAlong(ridge);
      const index = rings.findIndex((ring) => pointInRing(at, ring.map(({ point }) => point)));
      const cut = rings[index];
      const halves = cut && split(cut, ridge);
      if (halves) {
        slopes = [...slopes.filter((slope) => slope.ring !== cut), ...halves];
        rings = [...rings.slice(0, index), ...halves.map((slope) => slope.ring), ...rings.slice(index + 1)];
      }
    }
    if (slopes.length < 2) {
      continue;
    }
    const faces: RoofFaces = { points: [], triangles: [] };
    for (const slope of slopes) {
      addSlope(faces, slope);
    }
    building.roofFaces = faces;
    delete building.roofShape;
    delete building.roofAngle;
    delete building.roofShapeEstimated;
    count++;
  }
  return count;
}
