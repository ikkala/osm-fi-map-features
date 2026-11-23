// Bridges' spans: the bridge lines joined end to end, where their ends land and the heights steps up to them tell,
// for their decks' heights to be solved with the ways around them (heights.ts). A boardwalk lies on the ground
// instead: its deck follows it.
import type { Point } from "./geometry.ts";
import { inTunnel, isBridge } from "./profile.ts";

export interface BridgeLine {
  bridge: boolean;
  /** A boardwalk: planks laid on the ground, no span */
  boardwalk?: boolean;
  line: Point[];
  /** Deck height (meters above sea level) at every point of line; set by setBridgeDecks */
  deck?: number[];
  /** Steps: how many, and whether they climb along line or go down it */
  stepCount?: number;
  incline?: "up" | "down";
  /** OSM's layer: over 0, above the ground (a bridge, or a way on a structure that is not tagged one) */
  layer?: number;
  tunnel?: boolean;
  /** A tunnel's or a ramp's floor at every point of line, set before the decks */
  floor?: number[];
}

/** The approach is walked this often, and at most this far from the bridge's end (m) */
const APPROACH_STEP_M = 2;
export const APPROACH_REACH_M = 24;
/** The ground has stopped rising steeply where it rises less than this in a step (m) */
const APPROACH_RISE_M = 0.2;
/** The hollow's bottom may reach on this far from the bridge's end before the ground starts rising (m) */
const APPROACH_LEVEL_M = 6;
/** A step's rise (m) */
const RISER_M = 0.16;
/** A deck's crest is rounded over a curve of this radius (m), with a point this often (m) */
const CREST_RADIUS_M = 400;
const CREST_STEP_M = 2;
/** Steps lift a way above the ground that is no bridge only where they tell it more than this over the ground (m) */
const LIFT_M = 0.5;
/** A boardwalk's deck is this far (m) over the ground, level over a dip narrower than BOARDWALK_SPAN_M */
const BOARDWALK_OVER_M = 0.3;
const BOARDWALK_SPAN_M = 6;
/** The ground under a boardwalk is looked at this often (m), and its deck gets a point where it bends more than BOARDWALK_STRAIGHT_M */
const BOARDWALK_STEP_M = 2;
const BOARDWALK_STRAIGHT_M = 0.05;

/** A bridge's span: its lines in order, its points along them, the ground its ends land on, and the heights steps tell */
export interface Span<T> {
  lines: T[];
  points: Point[];
  /** The ground at each end, none where it lands on no ground (heights.ts solves it) */
  landings: readonly [number | undefined, number | undefined];
  /** Heights steps up to its points tell, by distance along it */
  told: { d: number; h: number }[];
  /** The lines leading on from its ends up out of the hollow the model smooths under a bridge, to their top */
  approaches: Approach<T>[];
}

export interface Approach<T> {
  line: T;
  /** Whether it leads on from the line's start (else its end) */
  atStart: boolean;
  /** Meters from the span's end to where the ground stops rising steeply, and the ground there */
  length: number;
  top: number;
}

/**
 * The spans (bridge lines joined end to end), for the heights to be solved over (heights.ts), and the boardwalks'
 * decks. Steps with a count and a way they climb, from the ground to a point of a span, tell its height there
 * (RISER_M a step). An end that no line leads on from but ways indoors do (indoors) goes into a building, at whatever
 * floor, and lands on no ground; so does an end on another deck (a boardwalk's, another bridge line's inner point). Two
 * bridge lines meeting where a way on the ground leads on (not steps up to them) are two spans landing there. A
 * junction of three or more bridge lines hangs between the spans' other ends, weighted by nearness. A line through a building (through) from one bridge's end to
 * another's carries the span on through it. So does a line above the ground that is no bridge (layer over 0: stairs
 * on a structure, a landing) where steps up to an end of it tell a height more than LIFT_M over the ground there, no
 * line on the ground meets them, and its other end is a dead end or meets a line on the ground no lower than that: a
 * dead end lands on no ground. A boardwalk is no span: its deck follows the ground BOARDWALK_OVER_M over it, level
 * over dips narrower than BOARDWALK_SPAN_M, its line getting points where the deck bends.
 */
export function bridgeSpans<T extends BridgeLine>(
  lines: T[],
  heightAt: (e: number, n: number) => number | undefined,
  indoors: (p: Point) => boolean = () => false,
  through: (line: T) => boolean = () => false,
): Span<T>[] {
  const key = (p: Point) => `${p[0]},${p[1]}`;
  // a boardwalk in a tunnel or ramping down to one goes as a bridge: its line keeps its points
  const boardwalk = (l: T) => isBridge(l) && l.boardwalk === true && !inTunnel(l) && l.floor === undefined;
  const boardwalks = lines.filter((l) => boardwalk(l) && l.line.length >= 2);
  for (const b of boardwalks) {
    setBoardwalkDeck(b, heightAt);
  }
  for (const l of lines) {
    if (l.boardwalk === true && !boardwalk(l)) {
      delete l.boardwalk;
    }
  }
  const spanning = (l: T) => isBridge(l) && l.boardwalk !== true;
  const bridgeEnds = new Set(lines.filter((l) => spanning(l) && l.line.length >= 2).flatMap((l) => [key(l.line[0]), key(l.line[l.line.length - 1])]));
  const carried = new Set(
    lines.filter((l) => !isBridge(l) && l.line.length >= 2 && through(l) && bridgeEnds.has(key(l.line[0])) && bridgeEnds.has(key(l.line[l.line.length - 1]))),
  );
  // the heights steps up to a point tell: from the ground at their other end, a riser a step
  const stepped = new Map<string, { h: number; by: T }[]>();
  const telling = (l: T) => !isBridge(l) && l.stepCount !== undefined && l.stepCount > 0 && l.incline !== undefined && l.line.length >= 2;
  for (const l of lines.filter(telling)) {
    const [start, end] = [l.line[0], l.line[l.line.length - 1]];
    const rise = (l.incline === "up" ? 1 : -1) * (l.stepCount ?? 0) * RISER_M;
    for (const [at, from, up] of [[end, start, rise], [start, end, -rise]] as const) {
      const ground = heightAt(...from);
      if (ground !== undefined) {
        stepped.set(key(at), [...(stepped.get(key(at)) ?? []), { h: ground + up, by: l }]);
      }
    }
  }
  const toldAt = (p: Point, except?: T) => {
    const heights = (stepped.get(key(p)) ?? []).filter((t) => t.by !== except).map((t) => t.h);
    return heights.length > 0 ? Math.max(...heights) : undefined;
  };
  // the lines above the ground that steps lift: only steps telling its height and lines above the ground at its end
  const atPoint = new Map<string, T[]>();
  for (const l of lines) {
    for (const p of l.line) {
      atPoint.set(key(p), [...(atPoint.get(key(p)) ?? []), l]);
    }
  }
  const others = (l: T, p: Point) => (atPoint.get(key(p)) ?? []).filter((o) => o !== l);
  const onGround = (o: T) => !isBridge(o) && !inTunnel(o) && (o.layer ?? 0) <= 0;
  // whether steps up to p lift l there, its other end at r
  const lifted = (l: T, p: Point, r: Point) => {
    const told = toldAt(p, l);
    const ground = heightAt(...p);
    if (told === undefined || ground === undefined || told <= ground + LIFT_M || !others(l, p).every((o) => !isBridge(o) && ((o.layer ?? 0) > 0 || telling(o)))) {
      return false;
    }
    const beyond = others(l, r);
    const below = heightAt(...r);
    return beyond.length === 0 || (beyond.some(onGround) && below !== undefined && told <= below + LIFT_M);
  };
  const elevated = new Set(
    lines.filter((l) => {
      const [a, b] = [l.line[0], l.line[l.line.length - 1]];
      return !isBridge(l) && !carried.has(l) && !inTunnel(l) && (l.layer ?? 0) > 0 && l.line.length >= 2 && (lifted(l, a, b) || lifted(l, b, a));
    }),
  );
  const spanned = (l: T) => spanning(l) || carried.has(l) || elevated.has(l);
  const bridges = lines.filter((l) => spanned(l) && l.line.length >= 2);
  // the lines leading on from bridges, by their ends
  const onward = new Map<string, T[]>();
  for (const l of lines) {
    if (!spanned(l) && l.line.length >= 2) {
      for (const p of [l.line[0], l.line[l.line.length - 1]]) {
        onward.set(key(p), [...(onward.get(key(p)) ?? []), l]);
      }
    }
  }
  const byEnd = new Map<string, T[]>();
  for (const b of bridges) {
    for (const p of [b.line[0], b.line[b.line.length - 1]]) {
      const list = byEnd.get(key(p)) ?? [];
      list.push(b);
      byEnd.set(key(p), list);
    }
  }
  // where two bridge lines meet a way on the ground (not steps up to them), they land on the ground there
  const landsOn = (p: Point) => (atPoint.get(key(p)) ?? []).some((o) => !spanned(o) && onGround(o) && !telling(o));
  // the spans: walk both ways from each bridge line through ends shared by exactly two bridge lines
  const spans: { span: { bridge: T; reversed: boolean }[]; points: { p: Point; owner: T; index: number }[]; distances: number[] }[] = [];
  const done = new Set<BridgeLine>();
  for (const start of bridges) {
    if (done.has(start)) {
      continue;
    }
    const span: { bridge: T; reversed: boolean }[] = [{ bridge: start, reversed: false }];
    done.add(start);
    const extend = (atEnd: boolean) => {
      for (;;) {
        const edge = atEnd ? span[span.length - 1] : span[0];
        const line = edge.bridge.line;
        // the free end of the edge line in the direction we walk
        const free = (edge.reversed !== atEnd ? line[line.length - 1] : line[0]);
        const next = (byEnd.get(key(free)) ?? []).filter((b) => b !== edge.bridge);
        if (next.length !== 1 || done.has(next[0]) || (byEnd.get(key(free)) ?? []).length !== 2 || landsOn(free)) {
          return;
        }
        const nextLine = next[0].line;
        const startsHere = key(nextLine[0]) === key(free);
        // walking forward, the next line should start at `free`; walking backward, end there
        const item = { bridge: next[0], reversed: atEnd ? !startsHere : startsHere };
        done.add(next[0]);
        if (atEnd) {
          span.push(item);
        } else {
          span.unshift(item);
        }
      }
    };
    extend(true);
    extend(false);

    // the span's points in order, and each one's distance along it
    const points: { p: Point; owner: T; index: number }[] = [];
    for (const { bridge, reversed } of span) {
      const indices = bridge.line.map((_, i) => i);
      if (reversed) {
        indices.reverse();
      }
      for (const i of indices) {
        points.push({ p: bridge.line[i], owner: bridge, index: i });
      }
    }
    const distances = [0];
    for (let i = 1; i < points.length; i++) {
      distances.push(distances[i - 1] + Math.hypot(points[i].p[0] - points[i - 1].p[0], points[i].p[1] - points[i - 1].p[1]));
    }
    spans.push({ span, points, distances });
  }

  // each span's landings: the ground at its ends, none at a junction (three or more bridge lines meet), on another
  // deck (a boardwalk, another bridge line's inner point), into a building or at a lifted line's dead end
  const junction = (k: string) => (byEnd.get(k) ?? []).length > 2;
  const hosted = new Set([...boardwalks.flatMap((b) => b.line), ...bridges.flatMap((b) => b.line.slice(1, -1))].map(key));
  // an end lands at the top of the approaches leading on from it, where the ground stops rising steeply
  const approachesOf = (end: Point) => {
    const lifting = (byEnd.get(key(end)) ?? []).some((b) => elevated.has(b));
    const leading = (onward.get(key(end)) ?? []).filter((l) => l.deck === undefined);
    return lifting ? [] : leading.flatMap((l) => approach(l, key(l.line[0]) === key(end), heightAt) ?? []);
  };
  const ground = (end: Point) => {
    const leading = onward.get(key(end)) ?? [];
    const lifting = (byEnd.get(key(end)) ?? []).some((b) => elevated.has(b));
    const through = (atPoint.get(key(end)) ?? []).filter((o) => !spanned(o));
    const free = junction(key(end)) || hosted.has(key(end)) || (indoors(end) && leading.length === 0) || (lifting && through.length === 0);
    const h = heightAt(...end);
    return free || h === undefined ? undefined : Math.max(h, ...approachesOf(end).map((a) => a.top));
  };
  // a junction hangs between the spans' other ends, weighted by nearness, like a stretched net
  const lengths = spans.map(({ distances }) => distances[distances.length - 1]);
  const junctions = new Map<string, number>();
  const heightOf = (p: Point) => (junction(key(p)) ? junctions.get(key(p)) : ground(p));
  for (let round = 0, moved = Infinity; round < spans.length && moved > 1e-3; round++) {
    moved = 0;
    const sums = new Map<string, { sum: number; weight: number }>();
    spans.forEach(({ points }, i) => {
      const [a, b] = [points[0].p, points[points.length - 1].p];
      for (const [k, other] of [[a, b], [b, a]] as const) {
        const h = heightOf(other);
        if (junction(key(k)) && key(k) !== key(other) && lengths[i] > 0 && h !== undefined) {
          const s = sums.get(key(k)) ?? { sum: 0, weight: 0 };
          sums.set(key(k), { sum: s.sum + h / lengths[i], weight: s.weight + 1 / lengths[i] });
        }
      }
    });
    for (const [k, { sum, weight }] of sums) {
      moved = Math.max(moved, Math.abs(sum / weight - (junctions.get(k) ?? Infinity)));
      junctions.set(k, sum / weight);
    }
  }
  const landing = (end: Point) => heightOf(end);
  return spans.map(({ span, points, distances }) => ({
    lines: span.map(({ bridge }) => bridge),
    points: points.map(({ p }) => p),
    landings: [landing(points[0].p), landing(points[points.length - 1].p)] as const,
    approaches: [points[0].p, points[points.length - 1].p].flatMap((end) => (ground(end) === undefined ? [] : approachesOf(end).filter((a) => a.length > 0))),
    told: points.flatMap(({ p, owner }, i) => {
      const h = toldAt(p, owner);
      return h === undefined ? [] : [{ d: distances[i], h }];
    }),
  }));
}

/**
 * A boardwalk's deck: BOARDWALK_OVER_M over the ground, which it follows but over dips narrower than
 * BOARDWALK_SPAN_M (the lowest of the highest grounds of the stretches that long around each point), its line
 * getting points where the deck bends. A boardwalk with no ground under it gets none.
 */
function setBoardwalkDeck(boardwalk: BridgeLine, heightAt: (e: number, n: number) => number | undefined): void {
  // the ground every step along the line, its points among them
  const samples: { p: Point; d: number; point: boolean }[] = [];
  let d = 0;
  boardwalk.line.forEach((p, i) => {
    if (i > 0) {
      const q = boardwalk.line[i - 1];
      const length = Math.hypot(p[0] - q[0], p[1] - q[1]);
      const steps = Math.ceil(length / BOARDWALK_STEP_M);
      for (let k = 1; k < steps; k++) {
        samples.push({ p: [q[0] + ((p[0] - q[0]) * k) / steps, q[1] + ((p[1] - q[1]) * k) / steps], d: d + (length * k) / steps, point: false });
      }
      d += length;
    }
    samples.push({ p, d, point: true });
  });
  const measured = samples.map((s) => heightAt(...s.p));
  if (measured.every((h) => h === undefined)) {
    return;
  }
  // where the model has no ground, the nearest sample's
  const ground = measured.map((h, i) => {
    if (h !== undefined) {
      return h;
    }
    const nearest = measured.flatMap((m, j) => (m === undefined ? [] : [{ m, far: Math.abs(samples[j].d - samples[i].d) }])).sort((a, b) => a.far - b.far)[0];
    return nearest.m;
  });
  // the highest ground of the stretch from a sample on (or back) BOARDWALK_SPAN_M, within the boardwalk
  const highest = (from: number, to: number) => Math.max(...ground.filter((_, j) => samples[j].d >= from - 1e-9 && samples[j].d <= to + 1e-9));
  const deck = samples.map(({ d: at }) => {
    const starts = samples.filter((s) => s.d >= at - BOARDWALK_SPAN_M - 1e-9 && s.d <= at + 1e-9).map((s) => s.d);
    const ends = samples.filter((s) => s.d >= at - 1e-9 && s.d <= at + BOARDWALK_SPAN_M + 1e-9).map((s) => s.d);
    return Math.min(...starts.map((s) => highest(s, s + BOARDWALK_SPAN_M)), ...ends.map((e) => highest(e - BOARDWALK_SPAN_M, e))) + BOARDWALK_OVER_M;
  });
  // the line's points, and between them the samples where the deck bends away from a straight line
  const kept = new Set(samples.flatMap((s, i) => (s.point ? [i] : [])));
  const keep = (a: number, b: number) => {
    let worst = -1;
    let most = BOARDWALK_STRAIGHT_M;
    for (let i = a + 1; i < b; i++) {
      const t = (samples[i].d - samples[a].d) / (samples[b].d - samples[a].d);
      const off = Math.abs(deck[i] - (deck[a] + (deck[b] - deck[a]) * t));
      if (off > most) {
        [worst, most] = [i, off];
      }
    }
    if (worst >= 0) {
      kept.add(worst);
      keep(a, worst);
      keep(worst, b);
    }
  };
  const points = [...kept].sort((a, b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    keep(points[i], points[i + 1]);
  }
  const indices = [...kept].sort((a, b) => a - b);
  boardwalk.line = indices.map((i) => samples[i].p);
  boardwalk.deck = indices.map((i) => Math.round(deck[i] * 100) / 100);
}

/** The upper hull of heights by distance: the lowest line above them all that bends one way only */
export function upperHull(points: { d: number; h: number }[]): { d: number; h: number }[] {
  const sorted = [...points].sort((p, q) => p.d - q.d || q.h - p.h);
  const hull: { d: number; h: number }[] = [];
  for (const p of sorted) {
    if (hull.length > 0 && hull[hull.length - 1].d === p.d) {
      continue;
    }
    // drop the last point while it lies on or under the line from the one before it to p
    while (hull.length >= 2) {
      const [o, q] = [hull[hull.length - 2], hull[hull.length - 1]];
      if ((q.d - o.d) * (p.h - o.h) - (q.h - o.h) * (p.d - o.d) < 0) {
        break;
      }
      hull.pop();
    }
    hull.push(p);
  }
  return hull;
}

export interface Crest {
  /** Where the curve starts and its length along the span (m), the height and grade there, and the change of grade */
  from: number;
  length: number;
  height: number;
  grade: number;
  change: number;
}

/** The curves rounding a profile's crests: CREST_RADIUS_M, no longer than the stretches on either side */
export function crests(profile: { d: number; h: number }[]): Crest[] {
  const curves: Crest[] = [];
  for (let i = 1; i + 1 < profile.length; i++) {
    const [p, q, r] = [profile[i - 1], profile[i], profile[i + 1]];
    const [before, after] = [(q.h - p.h) / (q.d - p.d), (r.h - q.h) / (r.d - q.d)];
    const change = before - after;
    const length = Math.min(CREST_RADIUS_M * change, q.d - p.d, r.d - q.d);
    if (change > 0 && length > 0) {
      curves.push({ from: q.d - length / 2, length, height: q.h - (before * length) / 2, grade: before, change });
    }
  }
  return curves;
}

/** The height d along a profile, on its crests' curves where they are */
export function rounded(profile: { d: number; h: number }[], curves: Crest[], d: number): number {
  const curve = curves.find((c) => d >= c.from && d <= c.from + c.length);
  if (!curve) {
    return along(profile, d);
  }
  const x = d - curve.from;
  return curve.height + curve.grade * x - (curve.change * x * x) / (2 * curve.length);
}

/** The height d along a profile of points by distance, straight between them and level past its ends */
function along(profile: { d: number; h: number }[], d: number): number {
  if (d <= profile[0].d) {
    return profile[0].h;
  }
  for (let i = 1; i < profile.length; i++) {
    if (d <= profile[i].d) {
      const [p, q] = [profile[i - 1], profile[i]];
      return p.h + ((q.h - p.h) * (d - p.d)) / (q.d - p.d || 1);
    }
  }
  return profile[profile.length - 1].h;
}

/**
 * Lays a span's lines on its deck's line (heights by distance along the span, its crests' curves): each line its
 * points, and every CREST_STEP_M over the curves, as the span's data gives it
 */
export function layDeck<T extends BridgeLine>(lines: T[], start: Point, profile: { d: number; h: number }[], curves: Crest[]): void {
  let at = start;
  let offset = 0;
  for (const bridge of lines) {
    const forward = bridge.line[0][0] === at[0] && bridge.line[0][1] === at[1];
    const points = forward ? bridge.line : [...bridge.line].reverse();
    const line: Point[] = [];
    const deck: number[] = [];
    let d = offset;
    points.forEach((p, j) => {
      if (j > 0) {
        const q = points[j - 1];
        const d0 = d;
        d += Math.hypot(p[0] - q[0], p[1] - q[1]);
        for (const x of over(curves, d0, d)) {
          const t = (x - d0) / (d - d0);
          line.push([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t]);
          deck.push(rounded(profile, curves, x));
        }
      }
      line.push(p);
      deck.push(rounded(profile, curves, d));
    });
    bridge.line = forward ? line : line.reverse();
    bridge.deck = forward ? deck : deck.reverse();
    offset = d;
    at = points[points.length - 1];
  }
}

/** The distances strictly between d0 and d1, from d0 on, every CREST_STEP_M over the curves */
function over(curves: Crest[], d0: number, d1: number): number[] {
  const found: number[] = [];
  for (const c of curves) {
    for (let x = c.from; x <= c.from + c.length; x += CREST_STEP_M) {
      if (x > d0 + 1e-6 && x < d1 - 1e-6) {
        found.push(x);
      }
    }
  }
  return found.sort((x, y) => x - y);
}

/**
 * Raises an approach from a span's landing at `height` straight down to the ground at its length, no lower than the
 * ground, splitting it off its line unless it is all of it (the piece split off goes onto `lines`)
 */
export function raiseApproach<T extends BridgeLine>(lines: T[], a: Approach<T>, height: number, heightAt: (e: number, n: number) => number | undefined): void {
  const points = a.atStart ? a.line.line : [...a.line.line].reverse();
  const ramp: Point[] = [points[0]];
  let travelled = 0;
  let i = 1;
  for (; i < points.length; i++) {
    const step = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (travelled + step >= a.length) {
      break;
    }
    travelled += step;
    ramp.push(points[i]);
  }
  const end = pointAlong(points, a.length);
  const whole = i >= points.length || !end;
  if (!whole) {
    ramp.push(end);
  }
  const low = heightAt(...ramp[ramp.length - 1]) ?? height;
  let along = 0;
  const deck = ramp.map((p, k) => {
    along += k > 0 ? Math.hypot(p[0] - ramp[k - 1][0], p[1] - ramp[k - 1][1]) : 0;
    const t = a.length > 0 ? Math.min(along / a.length, 1) : 1;
    return Math.max(height + (low - height) * t, heightAt(...p) ?? -Infinity);
  });
  if (whole) {
    a.line.deck = a.atStart ? deck : deck.reverse();
    return;
  }
  const rest = [end, ...points.slice(i)];
  a.line.line = a.atStart ? rest : rest.reverse();
  lines.push({ ...a.line, line: a.atStart ? ramp : [...ramp].reverse(), deck: a.atStart ? deck : [...deck].reverse() });
}

/** Walks a line leading on from a bridge's end up to where the ground stops rising steeply */
function approach<T extends BridgeLine>(line: T, atStart: boolean, heightAt: (e: number, n: number) => number | undefined): Approach<T> | undefined {
  const points = atStart ? line.line : [...line.line].reverse();
  let length = 0;
  let top = heightAt(...points[0]);
  for (let d = APPROACH_STEP_M; d <= APPROACH_REACH_M && top !== undefined; d += APPROACH_STEP_M) {
    const p = pointAlong(points, d);
    const h = p && heightAt(...p);
    if (h === undefined) {
      break;
    }
    if (h - top < APPROACH_RISE_M) {
      if (length > 0 || d >= APPROACH_LEVEL_M) {
        break;
      }
      continue;
    }
    length = d;
    top = h;
  }
  return top === undefined ? undefined : { line, atStart, length, top };
}

/** The point d meters along a line from its start, or undefined past its end */
export function pointAlong(points: Point[], d: number): Point | undefined {
  let left = d;
  for (let i = 1; i < points.length; i++) {
    const [a, c] = [points[i - 1], points[i]];
    const step = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (left <= step) {
      const k = step > 0 ? left / step : 0;
      return [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k];
    }
    left -= step;
  }
  return undefined;
}

/** The deck height at a point on (or next to) a line with deck heights: from the nearest segment. */
export function deckAt(line: Point[], deck: number[], p: Point): number {
  let best = Infinity;
  let height = deck[0];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i];
    const dx = line[i + 1][0] - ax;
    const dy = line[i + 1][1] - ay;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq > 0 ? Math.min(Math.max(((p[0] - ax) * dx + (p[1] - ay) * dy) / lengthSq, 0), 1) : 0;
    const distance = Math.hypot(ax + dx * t - p[0], ay + dy * t - p[1]);
    if (distance < best) {
      best = distance;
      height = deck[i] + (deck[i + 1] - deck[i]) * t;
    }
  }
  return height;
}
