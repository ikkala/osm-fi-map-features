// The ways on a bridge's outline (man_made=bridge) share one deck, which also covers the area between them.
import { crests, deckAt, pointAlong, rounded, upperHull } from "./bridges.ts";
import { dedupe, distancesAlong, distanceToSegment, lineCrossings, nearestOnLine, nearestOnSegment, nearestPlace, orientedBox, pointInPolygon, pointInRing, rectsMeet, ringArea, triangulate, type Point, type Polygon, type Rect, type Ring } from "./geometry.ts";
import { DeckIndex } from "./deckIndex.ts";
import { bounds, type BridgeDeck, type BridgeOutline } from "./osm.ts";
import { isBridge } from "./profile.ts";
import { GRADE, RAIL_WIDTH_M, WALKWAYS } from "./ways.ts";

export interface DeckLine {
  bridge: boolean;
  line: Point[];
  deck?: number[];
  lid?: number[];
  floor?: number[];
}

const ON_OUTLINE_SHARE = 0.5;
const SAMPLE_M = 1;
const TOUCH_M = 0.5;
/** Only at a node they share: a way passing under a bridge may have a node of its own just beside the bridge's line */
const SHARED_M = 0.01;
const MAX_REACH_PAST_OUTLINE_M = 5;
const MEET_TOLERANCE_M = 0.05;
const RAMP_STEP_M = 2;
const END_M = 2;
const END_SLOPE_M = 10;
const MIN_ALIGNED_SHARE = 0.7;
const LINE_STEP_M = 5;
const PIECE_M = 4;
const STRAIGHT_M = 0.001;
/** Steeper triangles are slivers that would stand on edge */
const MAX_DECK_SLOPE = 1;
/** A work on a bridge's side is mapped on its outline */
const LANDMARK_NEAR_M = 1;
const LANDMARK_MOVE_M = 2;
const LANDMARK_ROOM_M = 1;
const LANDMARK_STEP_M = 0.1;
const LANDMARK_LEVEL_M = 1.5;

/** Also changes the lines, and splits ramps off those leading on, which go onto `lines`; none without `heightAt` */
export function setOutlineDecks<T extends DeckLine>(
  outlines: BridgeOutline[],
  lines: T[],
  heightAt?: (e: number, n: number) => number | undefined,
  gradeOf: (line: T) => number = () => GRADE.vehicles,
): { decks: BridgeDeck[]; ways: number } {
  const decks: BridgeDeck[] = [];
  const onOutlines = new Set<T>();
  const outlined: { outline: BridgeOutline; members: T[] }[] = [];
  const boxOf = lineBoxes();
  for (const outline of outlines) {
    const box = bounds(outline.polygon.outer);
    const members = lines.filter((l) => {
      const deck = l.deck;
      if (!isBridge(l) || !deck || deck.length !== l.line.length || l.line.length < 2) {
        return false;
      }
      return onOutline(l.line, outline.polygon, boxOf(l.line), box);
    });
    if (members.length > 0) {
      outlined.push({ outline, members });
      for (const m of members) {
        onOutlines.add(m);
      }
    }
  }
  const heightsToMeet = new Map<T, { start?: number; end?: number }>();
  const shaped: { outline: BridgeOutline; members: T[]; angle: number }[] = [];
  for (const { outline, members } of outlined) {
    const angle = waysAngleRad(members, outline.polygon) ?? orientedBox(outline.polygon.outer).angle;
    const u: Point = [Math.cos(angle), Math.sin(angle)];
    const along = (p: Point) => p[0] * u[0] + p[1] * u[1];
    const profile = deckProfile(members, outline.polygon, along);
    for (const m of members) {
      const deck = m.deck;
      if (!deck) {
        continue;
      }
      // a tunnel's lid or floor goes point by point with the line, so such a way keeps its points
      const line = m.lid || m.floor ? m.line : densify(m.line, LINE_STEP_M);
      const own = line.map((p) => deckAt(m.line, deck, p));
      m.line = line;
      m.deck = straightened(
        line,
        own,
        line.map((p) => pointInPolygon(p, outline.polygon)),
        (p) => profile(along(p)),
      );
    }
    const box = bounds(outline.polygon.outer);
    for (const l of lines) {
      if (onOutlines.has(l) || l.lid || l.floor || l.line.length < 2) {
        continue;
      }
      if (!rectsMeet(boxOf(l.line), box, TOUCH_M)) {
        continue;
      }
      const ends: ["start" | "end", Point][] = [
        ["start", l.line[0]],
        ["end", l.line[l.line.length - 1]],
      ];
      for (const [which, p] of ends) {
        const m = members.find((m) => m.deck && nearestOnLine(m.line, p).distance <= SHARED_M);
        if (m?.deck) {
          heightsToMeet.set(l, { ...heightsToMeet.get(l), [which]: deckAt(m.line, m.deck, p) });
        }
      }
    }
    shaped.push({ outline, members, angle });
  }
  const done = new Set<T>(onOutlines);
  const ground = (o: T) => !isBridge(o) && !o.deck && !o.floor && !o.lid && o.line.length >= 2;
  for (const [l, { start, end }] of heightsToMeet) {
    done.add(l);
    // before its ramps are split off it with points of their own
    const mapped = l.line;
    const crosses = (ramp: Point[]) => lines.some((o) => o !== l && ground(o) && crossesAwayFromEnds(ramp, o.line));
    for (const ramp of meetDecks(lines, l, start, end, heightAt, gradeOf(l), crosses)) {
      const box = bounds(ramp.line);
      for (const o of lines) {
        if (done.has(o) || !ground(o)) {
          continue;
        }
        if (!rectsMeet(boxOf(o.line), box, TOUCH_M)) {
          continue;
        }
        const [p, q] = [o.line[0], o.line[o.line.length - 1]];
        const at = (x: Point) => (nearestOnLine(mapped, x).distance <= SHARED_M && nearestOnLine(ramp.line, x).distance <= TOUCH_M ? deckAt(ramp.line, ramp.heights, x) : undefined);
        const [s, e] = [at(p), at(q)];
        if (s !== undefined || e !== undefined) {
          heightsToMeet.set(o, { ...(s !== undefined && { start: s }), ...(e !== undefined && { end: e }), ...heightsToMeet.get(o) });
        }
      }
    }
  }

  // an outline may also be over the embankment between two bridges, where the way between them is on the ground
  for (const { outline, members, angle } of shaped) {
    const onward = leadingOn(lines, members, onOutlines, bounds(outline.polygon.outer), boxOf);
    const decked = [...members, ...onward.filter((o) => o.deck)];
    const bare = onward.filter((o) => !o.deck);
    const deckOf = (p: Point) => {
      const member = nearestOf(members, p);
      const way = member?.past ? nearestOf(decked, p) : member;
      return way?.way.deck ? deckAt(way.way.line, way.way.deck, p) : 0;
    };
    const overGround = (p: Point) => {
      const way = nearestOf(members, p)?.past ? nearestOf([...decked, ...bare], p)?.way : undefined;
      return way !== undefined && bare.includes(way);
    };
    for (const piece of acrossPieces(outline.polygon, angle, PIECE_M)) {
      const heights = piece.vertices.map(deckOf);
      const triangles: number[] = [];
      for (let i = 0; i + 2 < piece.triangles.length; i += 3) {
        const corners = [piece.triangles[i], piece.triangles[i + 1], piece.triangles[i + 2]];
        const [a, b, c] = corners.map((k) => piece.vertices[k]);
        const middle: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
        if (slope(corners.map((k) => [...piece.vertices[k], heights[k]])) <= MAX_DECK_SLOPE && !overGround(middle)) {
          triangles.push(...corners);
        }
      }
      if (triangles.length > 0) {
        decks.push({
          osm: outline.osm,
          ...(outline.name !== undefined && { name: outline.name }),
          ...(outline.structure !== undefined && { structure: outline.structure }),
          ...(outline.colour !== undefined && { colour: outline.colour }),
          vertices: piece.vertices,
          triangles,
          heights,
        });
      }
    }
  }
  return { decks, ways: onOutlines.size };
}

function lineBoxes(): (line: Point[]) => Rect {
  const boxes = new WeakMap<Point[], Rect>();
  return (line) => {
    let box = boxes.get(line);
    if (!box) {
      box = bounds(line);
      boxes.set(line, box);
    }
    return box;
  };
}

function leadingOn<T extends DeckLine>(lines: T[], members: T[], onOutlines: Set<T>, box: Rect, boxOf: (line: Point[]) => Rect): T[] {
  const near = lines.filter((l) => {
    if (onOutlines.has(l) || l.lid || l.line.length < 2) {
      return false;
    }
    const b = boxOf(l.line);
    return b.maxX >= box.minX - TOUCH_M && b.minX <= box.maxX + TOUCH_M && b.maxY >= box.minY - TOUCH_M && b.minY <= box.maxY + TOUCH_M;
  });
  const ends = (l: T): Point[] => [l.line[0], l.line[l.line.length - 1]];
  const onward = near.filter((l) => ends(l).some((p) => members.some((m) => nearestOnLine(m.line, p).distance <= SHARED_M)));
  for (let i = 0; i < onward.length; i++) {
    const from = ends(onward[i]);
    for (const l of near) {
      if (!onward.includes(l) && ends(l).some((p) => from.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= TOUCH_M))) {
        onward.push(l);
      }
    }
  }
  return onward;
}

/** `past`: p is past one of the way's ends */
function nearestOf<T extends DeckLine>(ways: T[], p: Point): { way: T; past: boolean } | undefined {
  let best: { way: T; distance: number; point: Point } | undefined;
  for (const way of ways) {
    const { point, distance } = nearestOnLine(way.line, p);
    if (!best || distance < best.distance) {
      best = { way, distance, point };
    }
  }
  if (!best) {
    return undefined;
  }
  const { way, distance, point } = best;
  const at = (q: Point) => Math.hypot(q[0] - point[0], q[1] - point[1]) < 1e-9;
  return { way, past: distance > 1e-9 && (at(way.line[0]) || at(way.line[way.line.length - 1])) };
}

function crossesAwayFromEnds(a: Point[], b: Point[]): boolean {
  const ab = bounds(a);
  const bb = bounds(b);
  if (bb.maxX < ab.minX || bb.minX > ab.maxX || bb.maxY < ab.minY || bb.minY > ab.maxY) {
    return false;
  }
  const ends = [a[0], a[a.length - 1], b[0], b[b.length - 1]];
  return lineCrossings(a, b).some((x) => !ends.some((p) => Math.hypot(p[0] - x[0], p[1] - x[1]) <= TOUCH_M));
}

function straightened(line: Point[], own: number[], inside: boolean[], profile: (p: Point) => number): number[] {
  const along = distancesAlong(line);
  const deck = line.map(profile);
  const first = inside.indexOf(true);
  const last = inside.lastIndexOf(true);
  if (first < 0) {
    return deck;
  }
  const between = (i: number, a: number, ha: number, b: number, hb: number) => ha + ((hb - ha) * (along[i] - along[a])) / (along[b] - along[a] || 1);
  for (let i = first + 1; i < last; i++) {
    if (!inside[i]) {
      const previous = inside.lastIndexOf(true, i);
      const next = inside.indexOf(true, i);
      deck[i] = between(i, previous, deck[previous], next, deck[next]);
    }
  }
  const end = line.length - 1;
  if (along[first] > MAX_REACH_PAST_OUTLINE_M) {
    for (let i = 0; i < first; i++) {
      deck[i] = between(i, 0, own[0], first, deck[first]);
    }
  }
  if (along[end] - along[last] > MAX_REACH_PAST_OUTLINE_M) {
    for (let i = last + 1; i <= end; i++) {
      deck[i] = between(i, last, deck[last], end, own[end]);
    }
  }
  return deck;
}

/** `start` and `end` are the heights the way is to meet at its ends. Returns the ramps split off it. */
function meetDecks<T extends DeckLine>(
  lines: T[],
  l: T,
  start: number | undefined,
  end: number | undefined,
  heightAt: ((e: number, n: number) => number | undefined) | undefined,
  grade: number,
  crosses: (ramp: Point[]) => boolean,
): { line: Point[]; heights: number[] }[] {
  const along = distancesAlong(l.line);
  const length = along[along.length - 1];
  const deck = l.deck;
  if (deck) {
    const a = start === undefined ? 0 : start - deck[0];
    const b = end === undefined ? 0 : end - deck[deck.length - 1];
    if (Math.abs(a) > MEET_TOLERANCE_M || Math.abs(b) > MEET_TOLERANCE_M) {
      l.deck = deck.map((h, i) => h + a + ((b - a) * along[i]) / (length || 1));
    }
    return [];
  }
  if (!heightAt || length <= 0) {
    return [];
  }
  const reach = (target: number | undefined, p: Point) => {
    const ground = heightAt(...p);
    return target === undefined || ground === undefined || Math.abs(target - ground) <= MEET_TOLERANCE_M ? 0 : Math.abs(target - ground) / grade;
  };
  let a = reach(start, l.line[0]);
  let b = reach(end, l.line[l.line.length - 1]);
  const isOverGround = (target: number, p: Point) => target > (heightAt(...p) ?? Infinity);
  const tooShortForBothRamps = a > 0 && b > 0 && a + b > length;
  if (tooShortForBothRamps && start !== undefined && end !== undefined && isOverGround(start, l.line[0]) && isOverGround(end, l.line[l.line.length - 1]) && !crosses(l.line)) {
    const line = part(l.line, along, 0, length, RAMP_STEP_M);
    const heights = distancesAlong(line).map((d, i) => Math.max(start + ((end - start) * d) / length, heightAt(...line[i]) ?? -Infinity));
    l.line = line;
    l.deck = heights;
    return [{ line, heights }];
  }
  if (a + b > length) {
    // too short for both ramps at the grade: they are steeper
    [a, b] = [(length * a) / (a + b), (length * b) / (a + b)];
  }
  if (a > 0 && crosses(part(l.line, along, 0, a, 0))) {
    a = 0;
  }
  if (b > 0 && crosses(part(l.line, along, length - b, length, 0))) {
    b = 0;
  }
  if (a === 0 && b === 0) {
    return [];
  }
  const pieces: { from: number; to: number; target?: number; atStart?: boolean }[] = [];
  if (a > 0) {
    pieces.push({ from: 0, to: a, target: start, atStart: true });
  }
  if (length - a - b > 1e-6) {
    pieces.push({ from: a, to: length - b });
  }
  if (b > 0) {
    pieces.push({ from: length - b, to: length, target: end, atStart: false });
  }
  const made = pieces.map(({ from, to, target, atStart }): { line: Point[]; deck?: number[]; floor?: number[] } => {
    if (target === undefined) {
      return { line: part(l.line, along, from, to, 0) };
    }
    const line = part(l.line, along, from, to, RAMP_STEP_M);
    const ground = line.map((p) => heightAt(...p) ?? target);
    const [h0, h1] = atStart ? [target, ground[ground.length - 1]] : [ground[0], target];
    const pieceAlong = distancesAlong(line);
    const total = pieceAlong[pieceAlong.length - 1] || 1;
    const straight = pieceAlong.map((d) => h0 + ((h1 - h0) * d) / total);
    const raised = target > (atStart ? ground[0] : ground[ground.length - 1]);
    return raised ? { line, deck: straight.map((h, i) => Math.max(h, ground[i])) } : { line, floor: straight.map((h, i) => Math.min(h, ground[i])) };
  });
  const ramps = made.flatMap((piece) => {
    const heights = piece.deck ?? piece.floor;
    return heights ? [{ line: piece.line, heights }] : [];
  });
  const [head, ...rest] = made;
  for (const piece of rest) {
    const copy = { ...l, line: piece.line, deck: piece.deck, floor: piece.floor };
    if (!piece.deck) {
      delete copy.deck;
    }
    if (!piece.floor) {
      delete copy.floor;
    }
    lines.push(copy);
  }
  l.line = head.line;
  if (head.deck) {
    l.deck = head.deck;
  }
  if (head.floor) {
    l.floor = head.floor;
  }
  return ramps;
}

/** With a `step` of 0, only the line's own points */
function part(line: Point[], along: number[], from: number, to: number, step: number): Point[] {
  const at = (d: number): Point => pointAlong(line, Math.min(d, along[along.length - 1])) ?? line[line.length - 1];
  const points: Point[] = [at(from)];
  for (let i = 0; i < line.length; i++) {
    if (along[i] > from + 1e-9 && along[i] < to - 1e-9) {
      points.push(line[i]);
    }
  }
  points.push(at(to));
  const result = dedupe(points);
  return step > 0 ? densify(result, step) : result;
}

/**
 * A bridge may be wider than long (a wide road over a narrow one), so its outline's shape does not tell which way it
 * runs. Undefined where its ways do not run mostly one way, as at a junction on a bridge.
 */
function waysAngleRad(members: DeckLine[], polygon: Polygon): number | undefined {
  // doubled angles, so a way and the same way reversed add up
  let [c, s, total] = [0, 0, 0];
  for (const m of members) {
    for (let i = 1; i < m.line.length; i++) {
      const [a, b] = [m.line[i - 1], m.line[i]];
      if (pointInPolygon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], polygon)) {
        const [de, dn] = [b[0] - a[0], b[1] - a[1]];
        const length = Math.hypot(de, dn);
        const doubled = 2 * Math.atan2(dn, de);
        c += length * Math.cos(doubled);
        s += length * Math.sin(doubled);
        total += length;
      }
    }
  }
  return total > 0 && Math.hypot(c, s) >= MIN_ALIGNED_SHARE * total ? Math.atan2(s, c) / 2 : undefined;
}

function deckProfile(members: DeckLine[], polygon: Polygon, along: (p: Point) => number): (t: number) => number {
  const points: { t: number; h: number }[] = [];
  for (const m of members) {
    const deck = m.deck;
    if (deck) {
      for (const p of samples(m.line)) {
        if (pointInPolygon(p, polygon)) {
          points.push({ t: along(p), h: deckAt(m.line, deck, p) });
        }
      }
    }
  }
  if (points.length === 0) {
    // the ways only cross the outline's corners
    for (const m of members) {
      const deck = m.deck;
      if (deck) {
        points.push(...m.line.map((p, i) => ({ t: along(p), h: deck[i] })));
      }
    }
  }
  // the highest deck near each end, so that a way ending a little short and lower does not bend it
  const t0 = Math.min(...points.map((p) => p.t));
  const t1 = Math.max(...points.map((p) => p.t));
  const first = Math.max(...points.filter((p) => p.t <= t0 + END_M).map((p) => p.h));
  const last = Math.max(...points.filter((p) => p.t >= t1 - END_M).map((p) => p.h));
  const inner = points.filter((p) => p.t > t0 + END_M && p.t < t1 - END_M).map(({ t, h }) => ({ d: t, h }));
  const hull = upperHull([{ d: t0, h: first }, ...inner, { d: t1, h: last }]);
  const curves = crests(hull);
  const on = (t: number) => rounded(hull, curves, t);
  if (t1 - t0 < 1e-9) {
    return () => first;
  }
  const reach = Math.min(END_SLOPE_M, t1 - t0);
  const [before, after] = [(on(t0 + reach) - first) / reach, (last - on(t1 - reach)) / reach];
  return (t) => (t < t0 ? first + before * (t - t0) : t > t1 ? last + after * (t - t1) : on(t));
}

export function onOutline(line: Point[], polygon: Polygon, lineBox: Rect = bounds(line), box: Rect = bounds(polygon.outer)): boolean {
  return lineBox.maxX >= box.minX && lineBox.minX <= box.maxX && lineBox.maxY >= box.minY && lineBox.minY <= box.maxY && insideShare(line, polygon) >= ON_OUTLINE_SHARE;
}

function insideShare(line: Point[], polygon: Polygon): number {
  let inside = 0;
  let total = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const length = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
    const mid: Point = [(line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2];
    total += length;
    if (pointInPolygon(mid, polygon)) {
      inside += length;
    }
  }
  return total > 0 ? inside / total : 0;
}

function samples(line: Point[]): Point[] {
  const result: Point[] = [];
  for (let d = 0; ; d += SAMPLE_M) {
    const p = pointAlong(line, d);
    if (!p) {
      break;
    }
    result.push(p);
  }
  result.push(line[line.length - 1]);
  return result;
}

function densify(line: Point[], step: number): Point[] {
  const result: Point[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [a, c] = [line[i - 1], line[i]];
    const parts = Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / step);
    for (let k = 1; k < parts; k++) {
      result.push([a[0] + ((c[0] - a[0]) * k) / parts, a[1] + ((c[1] - a[1]) * k) / parts]);
    }
    result.push(c);
  }
  return result;
}

/** Cuts the polygon's triangles and joins them again: cutting the polygon itself would leave slivers over notches */
function acrossPieces(polygon: Polygon, angle: number, length: number): { vertices: Point[]; triangles: number[] }[] {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const turnedAlongX = ([x, y]: Point): Point => [x * c + y * s, -x * s + y * c];
  const turnedBack = ([x, y]: Point): Point => [x * c - y * s, x * s + y * c];
  const corners = [polygon.outer, ...polygon.holes].flat().map(turnedAlongX);
  const all = triangulate(polygon);
  const xs = corners.map(([x]) => x);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const count = Math.max(1, Math.ceil((maxX - minX) / length));
  const step = (maxX - minX) / count;
  const cuts = Array.from({ length: count }, () => new Array<Ring>());
  for (let i = 0; i + 2 < all.length; i += 3) {
    const triangle = [corners[all[i]], corners[all[i + 1]], corners[all[i + 2]]];
    if (ringArea(triangle) < 0) {
      triangle.reverse();
    }
    const low = Math.min(...triangle.map(([x]) => x));
    const high = Math.max(...triangle.map(([x]) => x));
    for (let k = Math.max(0, Math.floor((low - minX) / step)); k < count && minX + k * step < high; k++) {
      const cut = clipBetween(clipBetween(triangle, minX + k * step, true), k === count - 1 ? maxX : minX + (k + 1) * step, false);
      if (cut.length >= 3) {
        cuts[k].push(cut);
      }
    }
  }
  const pieces: { vertices: Point[]; triangles: number[] }[] = [];
  for (const piece of cuts) {
    const vertices: Point[] = [];
    const triangles: number[] = [];
    for (const part of joined(piece)) {
      const first = vertices.length;
      vertices.push(...[part.outer, ...part.holes].flat().map(turnedBack));
      triangles.push(...triangulate(part).map((k) => first + k));
    }
    if (triangles.length > 0) {
      pieces.push({ vertices, triangles });
    }
  }
  return pieces;
}

function clipBetween(ring: Ring, at: number, above: boolean): Ring {
  const keep = ([x]: Point) => (above ? x >= at : x <= at);
  const result: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
    if (keep(p)) {
      result.push(p);
    }
    if (keep(p) !== keep(q)) {
      // the ends in a fixed order, so that neighbouring triangles get the same crossing to the last bit
      const [a, b] = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? [p, q] : [q, p];
      result.push([at, a[1] + ((b[1] - a[1]) * (at - a[0])) / (b[0] - a[0])]);
    }
  }
  return dedupe(result);
}

/** Pieces and outer rings are counter-clockwise, holes clockwise */
function joined(pieces: Ring[]): Polygon[] {
  const key = ([x, y]: Point) => `${x.toFixed(6)},${y.toFixed(6)}`;
  const sides = new Map<string, [Point, Point]>();
  for (const piece of pieces) {
    for (let i = 0; i < piece.length; i++) {
      const [p, q] = [piece[i], piece[(i + 1) % piece.length]];
      const reverse = `${key(q)}>${key(p)}`;
      if (sides.has(reverse)) {
        sides.delete(reverse);
      } else {
        sides.set(`${key(p)}>${key(q)}`, [p, q]);
      }
    }
  }
  // several sides may start at one point, where two rings touch
  const from = new Map<string, [Point, Point][]>();
  for (const side of sides.values()) {
    from.set(key(side[0]), [...(from.get(key(side[0])) ?? []), side]);
  }
  const rings: Ring[] = [];
  for (const start of sides.values()) {
    const list = from.get(key(start[0]));
    if (!list?.includes(start)) {
      continue;
    }
    const ring: Ring = [];
    let side: [Point, Point] | undefined = start;
    while (side) {
      const here: [Point, Point][] = from.get(key(side[0])) ?? [];
      here.splice(here.indexOf(side), 1);
      ring.push(side[0]);
      side = key(side[1]) === key(start[0]) ? undefined : from.get(key(side[1]))?.[0];
    }
    const straightened = withoutStraights(ring);
    if (straightened.length >= 3) {
      rings.push(straightened);
    }
  }
  const outers = rings.filter((r) => ringArea(r) > 0);
  const holes = rings.filter((r) => ringArea(r) < 0);
  return outers.map((outer) => ({ outer, holes: holes.filter((hole) => pointInRing(hole[0], outer)) }));
}

function withoutStraights(ring: Ring): Ring {
  let result = ring;
  for (let changed = true; changed && result.length > 3; ) {
    changed = false;
    for (let i = 0; i < result.length && result.length > 3; i++) {
      const [p, q, r] = [result[(i + result.length - 1) % result.length], result[i], result[(i + 1) % result.length]];
      if (distanceToSegment(q, p, r) < STRAIGHT_M) {
        result = [...result.slice(0, i), ...result.slice(i + 1)];
        changed = true;
      }
    }
  }
  return result;
}

/** Rise over run of the plane through three points [east, north, height] */
function slope([a, b, c]: number[][]): number {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  return nz === 0 ? Infinity : Math.hypot(nx, ny) / Math.abs(nz);
}

interface IndexedDeck {
  deck: BridgeDeck;
  box: ReturnType<typeof bounds>;
}

function indexDecks(decks: BridgeDeck[]): IndexedDeck[] {
  return decks.map((deck) => ({ deck, box: bounds(deck.vertices) }));
}

function barycentric(p: Point, a: Point, b: Point, c: Point): [number, number, number] | undefined {
  const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (Math.abs(det) < 1e-9) {
    return undefined;
  }
  const wa = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / det;
  const wb = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / det;
  return [wa, wb, 1 - wa - wb];
}

function nearestOnDecks(decks: IndexedDeck[], p: Point, within: number): { point: Point; distance: number } | undefined {
  let best: { point: Point; distance: number } | undefined;
  for (const { deck, box } of decks) {
    if (p[0] < box.minX - within || p[0] > box.maxX + within || p[1] < box.minY - within || p[1] > box.maxY + within) {
      continue;
    }
    const { triangles, vertices } = deck;
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      const corners = [vertices[triangles[i]], vertices[triangles[i + 1]], vertices[triangles[i + 2]]];
      const weights = barycentric(p, corners[0], corners[1], corners[2]);
      if (weights && weights.every((w) => w >= -1e-6)) {
        return { point: p, distance: 0 };
      }
      for (let k = 0; k < 3; k++) {
        const q = nearestOnSegment(p, corners[k], corners[(k + 1) % 3]);
        const distance = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (distance <= within && (!best || distance < best.distance)) {
          best = { point: q, distance };
        }
      }
    }
  }
  return best;
}

const ROUND: Point[] = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)]);

interface VehicleWay {
  line: Point[];
  deck: number[];
  half: number;
  box: ReturnType<typeof bounds>;
}

/** `near` is the deck's point nearest p, for a landmark that finds no place with room all round it */
function landmarkPlace(decks: DeckIndex, ways: VehicleWay[], p: Point, near: Point): { point: Point; height: number } | undefined {
  const clear = (q: Point, height: number) =>
    ways.every((w) => {
      const { point, distance } = nearestOnLine(w.line, q);
      return distance >= w.half + LANDMARK_ROOM_M || Math.abs(deckAt(w.line, w.deck, point) - height) > LANDMARK_LEVEL_M;
    });
  const roomy = (q: Point) => {
    const height = decks.built(q)?.deck;
    const ok =
      height !== undefined &&
      clear(q, height) &&
      ROUND.every(([x, y]) => decks.built([q[0] + x * LANDMARK_ROOM_M, q[1] + y * LANDMARK_ROOM_M]) !== undefined);
    return ok ? { point: q, height } : undefined;
  };
  const place = nearestPlace(p, LANDMARK_MOVE_M, LANDMARK_STEP_M, roomy);
  if (place) {
    return place;
  }
  const height = decks.built(near)?.deck;
  return height !== undefined && clear(near, height) ? { point: near, height } : undefined;
}

type Standing = { point: Point; base?: number }[];

/**
 * A landmark with no place on the deck clear of its traffic, a work on the bridge's side by its track, is taken out of
 * `landmarks` and counted in `aside`. A bicycle parking without a layer is as often under the bridge as on it.
 */
export function standOnDecks(
  decks: BridgeDeck[],
  trees: Standing,
  lamps: Standing,
  play: Standing,
  landmarks: { point: Point; base?: number; outline?: Ring }[] = [],
  roads: { kind: string; width: number; line: Point[]; deck?: number[] }[] = [],
  rails: { line: Point[]; deck?: number[] }[] = [],
  parkings: { point: Point; base?: number; layer?: number }[] = [],
): { trees: number; lamps: number; play: number; landmarks: number; aside: number; parkings: number } {
  const index = indexDecks(decks);
  const pieces = new DeckIndex([], [], decks);
  const stand = (list: Standing) => {
    let count = 0;
    for (const item of list) {
      const height = item.base === undefined ? pieces.built(item.point)?.deck : undefined;
      if (height !== undefined) {
        item.base = height;
        count++;
      }
    }
    return count;
  };
  const ways: VehicleWay[] = [];
  for (const { kind, width, line, deck } of roads) {
    if (deck && !WALKWAYS.has(kind)) {
      ways.push({ line, deck, half: width / 2, box: bounds(line) });
    }
  }
  for (const { line, deck } of rails) {
    if (deck) {
      ways.push({ line, deck, half: RAIL_WIDTH_M / 2, box: bounds(line) });
    }
  }
  let [onDecks, aside] = [0, 0];
  const kept = landmarks.filter((landmark) => {
    const near = landmark.base === undefined ? nearestOnDecks(index, landmark.point, LANDMARK_NEAR_M) : undefined;
    if (!near || (landmark.outline && near.distance > 0)) {
      return true;
    }
    const p = landmark.point;
    const reach = LANDMARK_MOVE_M + LANDMARK_ROOM_M;
    if (landmark.outline) {
      const height = pieces.built(p)?.deck;
      if (height !== undefined) {
        landmark.base = height;
        onDecks++;
      }
      return true;
    }
    const nearWays = ways.filter(({ box, half }) => p[0] >= box.minX - reach - half && p[0] <= box.maxX + reach + half && p[1] >= box.minY - reach - half && p[1] <= box.maxY + reach + half);
    const place = landmarkPlace(pieces, nearWays, p, near.point);
    if (!place) {
      aside++;
      return false;
    }
    landmark.point = place.point;
    landmark.base = place.height;
    onDecks++;
    return true;
  });
  landmarks.splice(0, landmarks.length, ...kept);
  return { trees: stand(trees), lamps: stand(lamps), play: stand(play), landmarks: onDecks, aside, parkings: stand(parkings.filter(({ layer }) => layer !== undefined && layer > 0)) };
}
