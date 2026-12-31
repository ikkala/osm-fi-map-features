// Bridge deck heights. The elevation model is bare ground, so a deck instead runs from the ground at
// one end of a span (bridge ways joined end to end) to the other, through the heights steps up to it
// tell, bending one way only. The model smooths the cut under a bridge into a wider hollow, so ends
// are taken where the approach stops rising steeply. Over a way under it with the room OSM tells, a deck rises to
// give it, raising its landings and approaches where its grade does not reach down to them. A boardwalk lies on the
// ground instead: its deck follows it.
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

/**
 * What a deck clears: the least heights of its top over the ways under it (underbridges.ts' leastDecks), and the
 * grade its ways ramp at, whether a line meets a way of other users at a point (a level crossing, which an
 * embankment stops short of); told of each bridge line it raises
 */
export interface DeckRoom<T> {
  least: (line: T) => { p: Point; h: number }[];
  grade: (line: T) => number;
  crosses?: (line: T, p: Point) => boolean;
  raised?: (line: T) => void;
  /** The bridge outline a line is on: the spans on one share the lowest of their landings' caps, so they rise together */
  outline?: (line: T) => string | undefined;
}
/** An embankment raised to a landing is walked this often (m) to where it meets the ground */
const EMBANKMENT_STEP_M = 1;
/** The approach is walked this often, and at most this far from the bridge's end (m) */
const APPROACH_STEP_M = 2;
const APPROACH_REACH_M = 24;
/** The ground has stopped rising steeply where it rises less than this in a step (m) */
const APPROACH_RISE_M = 0.2;
/** The hollow's bottom may reach on this far from the bridge's end before the ground starts rising (m) */
const APPROACH_LEVEL_M = 6;
/** A step's rise (m) */
const RISER_M = 0.16;
/** A deck's crest is rounded over a curve of this radius (m), with a point this often (m) */
const CREST_RADIUS_M = 400;
const CREST_STEP_M = 2;
/** Steps up to a bridge line no longer than this (m) that ends on another's deck tell that deck's height as well */
const LANDING_M = 20;
/** Steps lift a way above the ground that is no bridge only where they tell it more than this over the ground (m) */
const LIFT_M = 0.5;
/** Maximum rounds of junction height averaging */
const JUNCTION_ROUNDS = 1000;
/** A boardwalk's deck is this far (m) over the ground, level over a dip narrower than BOARDWALK_SPAN_M */
const BOARDWALK_OVER_M = 0.3;
const BOARDWALK_SPAN_M = 6;
/** The ground under a boardwalk is looked at this often (m), and its deck gets a point where it bends more than BOARDWALK_STRAIGHT_M */
const BOARDWALK_STEP_M = 2;
const BOARDWALK_STRAIGHT_M = 0.05;

/**
 * Sets `deck` on every bridge line: straight along each span between its ends, also over the model's hump under
 * it (the ground under a bridge is the gap spanned from the ground around). Steps with a count and a way they
 * climb, from the ground to a point of the span, tell its height there (RISER_M a step): the deck then runs
 * straight between the heights on the upper hull of them and its ends, rising and falling but never dipping, its
 * crests rounded (CREST_RADIUS_M, the lines getting points over them).
 * Steps up to a short span from a deck (a landing beside a bridge, LANDING_M) tell that deck's height where it leaves it,
 * and the landing lies level with the deck there.
 * Returns how many points of spans steps told the height of.
 * Approaches are split off the lines leading on and get decks too. heightAt takes meters east / north. An end that
 * no line leads on from but ways indoors do (indoors) goes into a building, at whatever floor: it takes no height
 * from the ground, so the deck runs level from the span's other end. A line through a building (through) from one
 * bridge's end to another's carries the span on through it, getting a deck as the bridges do. So does a line above the
 * ground that is no bridge (layer over 0: stairs on a structure, a landing) where steps up to an end of it tell a height
 * more than LIFT_M over the ground there, no line on the ground meets them, and its other end is a dead end or meets a
 * line on the ground no lower than that (stairs down from a street to where a spiral goes on down, a landing at a
 * door): a dead end takes no height from the ground, and the lines meeting such a line are not raised as approaches.
 * A boardwalk is no span: its deck follows the ground BOARDWALK_OVER_M over it, level over dips narrower than
 * BOARDWALK_SPAN_M, its line getting points where the deck bends. A span's end on a boardwalk, or on another bridge
 * line's inner point (a way leaving a bridge mid-span), takes that deck's height there, not the ground's.
 * Where a deck is lower than its least heights over the ways under it (room), it rises to them, running straight
 * from them to its landings as through the heights steps tell; where its ways' grade does not reach down to a
 * landing from them, the landing rises to where it does, and the lines leading on from it are raised as embankments
 * down at that grade to the ground, over the ends of ways where only one other goes on. The spans on one bridge outline (room.outline: tracks side by side) rise together, a
 * landing no higher than the other spans' nearest it may rise.
 */
export function setBridgeDecks<T extends BridgeLine>(
  lines: T[],
  heightAt: (e: number, n: number) => number | undefined,
  indoors: (p: Point) => boolean = () => false,
  through: (line: T) => boolean = () => false,
  room: DeckRoom<T> = { least: () => [], grade: () => 0 },
): number {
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

  // A junction (three or more bridge lines meet) has no ground of its own: its height is the average of
  // the spans' other ends, weighted by nearness, like a stretched net
  const junction = (k: string) => (byEnd.get(k) ?? []).length > 2;
  const ends = new Map<string, { height: number | undefined; approaches: Approach<T>[] }>();
  for (const { points } of spans) {
    for (const end of [points[0].p, points[points.length - 1].p]) {
      if (ends.has(key(end)) || junction(key(end))) {
        continue;
      }
      const leading = onward.get(key(end)) ?? [];
      const lifting = (byEnd.get(key(end)) ?? []).some((b) => elevated.has(b));
      const approaches = lifting ? [] : leading.filter((l) => l.deck === undefined).map((l) => approach(l, key(l.line[0]) === key(end), heightAt));
      // no line on: into a building, or a lifted line's dead end
      const through = (atPoint.get(key(end)) ?? []).filter((o) => !spanned(o));
      const free = (indoors(end) && leading.length === 0) || (lifting && through.length === 0);
      const heights = [free ? undefined : heightAt(...end), ...approaches.map((a) => a.top)].filter((h) => h !== undefined);
      ends.set(key(end), { height: heights.length > 0 ? Math.max(...heights) : undefined, approaches });
    }
  }
  const junctions = new Map<string, number>();
  const heightOf = (k: string) => (junction(k) ? junctions.get(k) : ends.get(k)?.height);
  for (let round = 0; round < JUNCTION_ROUNDS; round++) {
    let moved = 0;
    const sums = new Map<string, { sum: number; weight: number }>();
    for (const { points, distances } of spans) {
      const total = distances[distances.length - 1];
      const [k0, k1] = [key(points[0].p), key(points[points.length - 1].p)];
      for (const [k, other] of [[k0, k1], [k1, k0]]) {
        const h = heightOf(other);
        if (junction(k) && k !== other && total > 0 && h !== undefined) {
          const s = sums.get(k) ?? { sum: 0, weight: 0 };
          sums.set(k, { sum: s.sum + h / total, weight: s.weight + 1 / total });
        }
      }
    }
    for (const [k, { sum, weight }] of sums) {
      const h = sum / weight;
      moved = Math.max(moved, Math.abs(h - (junctions.get(k) ?? Infinity)));
      junctions.set(k, h);
    }
    if (moved < 0.001) {
      break;
    }
  }

  // the decks a span may end on: the boardwalks' points and the other bridge lines' inner points
  const hostsAt = new Map<string, T[]>();
  const host = (p: Point, l: T) => hostsAt.set(key(p), [...(hostsAt.get(key(p)) ?? []), l]);
  for (const b of boardwalks) {
    b.line.forEach((p) => host(p, b));
  }
  for (const b of bridges) {
    b.line.slice(1, -1).forEach((p) => host(p, b));
  }
  const hostsOf = (p: Point, own: Set<T>) => (hostsAt.get(key(p)) ?? []).filter((h) => !own.has(h));
  const hostedAt = (p: Point, own: Set<T>) => {
    const heights = hostsOf(p, own).flatMap((h) => (h.deck ? [deckAt(h.line, h.deck, p)] : []));
    return heights.length > 0 ? Math.max(...heights) : undefined;
  };
  type Span = (typeof spans)[number];
  const landings = new Map<Span, Point>();
  for (const s of spans) {
    const { span, points, distances } = s;
    const own = new Set(span.map(({ bridge }) => bridge));
    const [a, b] = [points[0].p, points[points.length - 1].p];
    for (const [on, off] of [[a, b], [b, a]] as const) {
      const h = toldAt(off);
      const decks = hostsOf(on, own).filter((l) => l.boardwalk !== true);
      if (h !== undefined && distances[distances.length - 1] <= LANDING_M && decks.length > 0 && hostsOf(off, own).length === 0) {
        stepped.set(key(on), [...(stepped.get(key(on)) ?? []), { h, by: span[0].bridge }]);
        landings.set(s, on);
      }
    }
  }
  let told = 0;
  // an approach's line and the ones it goes on as, each where only the two meet, up to another bridge or a junction
  const goingOn = (a: Approach<T>): Heading<T>[] => {
    const path: Heading<T>[] = [{ line: a.line, atStart: a.atStart }];
    for (;;) {
      const { line: l, atStart } = path[path.length - 1];
      const end = atStart ? l.line[l.line.length - 1] : l.line[0];
      const meeting = atPoint.get(key(end)) ?? [];
      const next = meeting.find((o) => o !== l);
      if (meeting.length !== 2 || !next || path.some((h) => h.line === next) || spanned(next) || !onGround(next) || telling(next) || next.deck !== undefined || next.floor !== undefined || next.line.length < 2) {
        return path;
      }
      const [first, last] = [next.line[0], next.line[next.line.length - 1]];
      const starts = key(first) === key(end);
      if ((!starts && key(last) !== key(end)) || byEnd.has(key(starts ? last : first))) {
        return path;
      }
      path.push({ line: next, atStart: starts });
    }
  };
  // the landings the decks over the ways under them raise, and how high one may: as its embankments may, down at
  // the grade to the ground by where they first cross a way of other users, or by their ends; a junction's, one on
  // another deck and one with no line leading on to embank stay as they are
  const raised = new Map<string, number>();
  const landingCap = (p: Point, h: number | undefined, grade: number, own: Set<T>) => {
    const end = ends.get(key(p));
    if (h === undefined || !end || junction(key(p)) || hostedAt(p, own) !== undefined) {
      return h ?? -Infinity;
    }
    const caps = end.approaches.map((a) => {
      let d = 0;
      let cap = -Infinity;
      for (const { line, atStart } of goingOn(a)) {
        const along = atStart ? line.line : [...line.line].reverse();
        for (let i = 1; i < along.length; i++) {
          d += Math.hypot(along[i][0] - along[i - 1][0], along[i][1] - along[i - 1][1]);
          const crossed = room.crosses?.(line, along[i]) === true;
          if (crossed || i === along.length - 1) {
            cap = Math.max(cap, (heightAt(...along[i]) ?? -Infinity) + grade * d);
          }
          if (crossed) {
            return cap;
          }
        }
      }
      return cap;
    });
    return caps.length > 0 ? Math.max(h, Math.min(...caps)) : h;
  };
  // the spans on one outline with each other, and how high a landing of one may rise: no higher than the other spans'
  // landings nearest it may (those not at its own other end)
  const byOutline = new Map<string, Span[]>();
  const outlinesOf = (s: Span) => new Set(s.span.flatMap(({ bridge }) => room.outline?.(bridge) ?? []));
  for (const s of spans) {
    outlinesOf(s).forEach((o) => byOutline.set(o, [...(byOutline.get(o) ?? []), s]));
  }
  const ownOf = (s: Span) => new Set(s.span.map(({ bridge }) => bridge));
  const sharedCap = (s: Span, p: Point, h: number | undefined, grade: number) => {
    const [s0, s1] = [s.points[0].p, s.points[s.points.length - 1].p];
    const other = key(p) === key(s0) ? s1 : s0;
    const fellows = new Set([...outlinesOf(s)].flatMap((o) => byOutline.get(o) ?? []));
    fellows.delete(s);
    const caps = [...fellows].flatMap((t) => {
      const [q0, q1] = [t.points[0].p, t.points[t.points.length - 1].p];
      const q = Math.hypot(q0[0] - p[0], q0[1] - p[1]) <= Math.hypot(q1[0] - p[0], q1[1] - p[1]) ? q0 : q1;
      const hq = hostedAt(q, ownOf(t)) ?? heightOf(key(q));
      return key(q) === key(other) || hq === undefined ? [] : [landingCap(q, hq, grade, ownOf(t))];
    });
    const cap = landingCap(p, h, grade, ownOf(s));
    return h === undefined ? cap : Math.max(h, Math.min(cap, ...caps));
  };
  const deckSpan = (s: Span) => {
    const { span, points, distances } = s;
    const own = ownOf(s);
    const total = distances[distances.length - 1];
    const on = landings.get(s);
    const level = on && hostedAt(on, own);
    const first = level ?? hostedAt(points[0].p, own) ?? heightOf(key(points[0].p));
    const last = level ?? hostedAt(points[points.length - 1].p, own) ?? heightOf(key(points[points.length - 1].p));
    // the known heights along the span: its ends, and where steps come up to it; an end without one is level
    const known: { d: number; h: number }[] = points.flatMap(({ p, owner }, i) => {
      const h = level === undefined ? toldAt(p, owner) : undefined;
      return h === undefined ? [] : [{ d: distances[i], h }];
    });
    told += known.length;
    // each line's points by their distance along the span
    const byOwner = new Map<T, Map<number, number>>();
    points.forEach(({ owner, index }, i) => byOwner.set(owner, (byOwner.get(owner) ?? new Map<number, number>()).set(index, distances[i])));
    // the deck's least heights over the ways under it, by distance along the span, and how high its grade leaves
    // the deck from them on (lift): its free ends rise to that, and the deck runs on the hull of them all
    const grade = room.grade(span[0].bridge);
    const [a0, b0] = [first ?? known[0]?.h ?? last, last ?? known[known.length - 1]?.h ?? first];
    // as high as each landing may rise (landingCap), with the other spans on its outline
    const [capA, capB] = [sharedCap(s, points[0].p, a0, grade), sharedCap(s, points[points.length - 1].p, b0, grade)];
    const least = span.flatMap(({ bridge }) =>
      room.least(bridge).map(({ p, h }) => {
        const d = alongLine(bridge.line, byOwner.get(bridge) ?? new Map<number, number>(), p);
        return { d, h: Math.min(h, capA + grade * d, capB + grade * (total - d)) };
      }),
    );
    const lift = (d: number) => Math.max(-Infinity, ...least.map((k) => k.h - grade * Math.abs(d - k.d)));
    const landing = (h: number | undefined, d: number, p: Point) => {
      const up = lift(d);
      if (h === undefined || up <= h + 1e-9) {
        return h;
      }
      raised.set(key(p), Math.max(up, raised.get(key(p)) ?? -Infinity));
      return up;
    };
    const plain = a0 === undefined || b0 === undefined ? undefined : upperHull([{ d: 0, h: a0 }, ...known, { d: total, h: b0 }]);
    if (plain && least.some((k) => k.h > along(plain, k.d) + 1e-9)) {
      span.forEach(({ bridge }) => room.raised?.(bridge));
    }
    const a = landing(a0, 0, points[0].p);
    const b = landing(b0, total, points[points.length - 1].p);
    const profile = a === undefined || b === undefined ? undefined : upperHull([{ d: 0, h: a }, ...known, ...least, { d: total, h: b }]);
    const curves = profile ? crests(profile) : [];
    const base = (d: number) => (profile ? rounded(profile, curves, d) : undefined);
    // where the crests' curves would round the deck under its least heights, it keeps them, with points there
    const lifted: number[] = [];
    if (profile && least.length > 0) {
      for (let x = 0; x <= total; x += CREST_STEP_M) {
        if (lift(x) > (base(x) ?? Infinity)) {
          lifted.push(x);
        }
      }
    }
    for (const { bridge } of span) {
      const at = byOwner.get(bridge) ?? new Map<number, number>();
      const height = (d: number, p: Point) => Math.max(base(d) ?? heightAt(...p) ?? 0, lift(d));
      const line: Point[] = [];
      const deck: number[] = [];
      bridge.line.forEach((p, j) => {
        const d = at.get(j) ?? 0;
        if (j > 0) {
          const [q, d0] = [bridge.line[j - 1], at.get(j - 1) ?? 0];
          for (const x of over(curves, d0, d, lifted)) {
            const t = (x - d0) / (d - d0);
            const r: Point = [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t];
            line.push(r);
            deck.push(height(x, r));
          }
        }
        line.push(p);
        deck.push(height(d, p));
      });
      bridge.line = line;
      bridge.deck = deck;
    }
  };
  // a span ending on a deck waits for it; spans ending on each other take the heights they have
  const waits = ({ span, points }: (typeof spans)[number]) => {
    const own = new Set(span.map((s) => s.bridge));
    return [points[0].p, points[points.length - 1].p].some((p) => hostsOf(p, own).some((h) => h.deck === undefined && h.boardwalk !== true));
  };
  let pending = spans;
  while (pending.length > 0) {
    const ready = pending.filter((s) => !waits(s));
    const now = new Set(ready.length > 0 ? ready : pending);
    now.forEach(deckSpan);
    pending = pending.filter((s) => !now.has(s));
  }
  // the deck at an end, which steps up to it may have told higher than the ground there
  const deckEnd = (k: string) => {
    const heights = (byEnd.get(k) ?? []).flatMap((b) => (b.deck ? [key(b.line[0]) === k ? b.deck[0] : b.deck[b.deck.length - 1]] : []));
    return heights.length > 0 ? Math.max(...heights) : undefined;
  };
  for (const [k, end] of ends) {
    const landing = raised.get(k);
    for (const a of end.approaches) {
      const height = landing ?? deckEnd(k) ?? end.height;
      if (landing === undefined) {
        if (height !== undefined && a.length > 0) {
          raiseApproach(lines, a, height, heightAt);
        }
        continue;
      }
      const grade = room.grade(a.line);
      const path = goingOn(a);
      let from = landing;
      for (const [i, { line, atStart }] of path.entries()) {
        const { length, met } = embankment(line, atStart, from, grade, heightAt);
        const on = !met && i + 1 < path.length;
        const low = on ? from - grade * length : undefined;
        const reach = i === 0 && met ? Math.max(a.length, length) : length;
        if (reach > 0) {
          raiseApproach(lines, { line, atStart, length: reach }, from, heightAt, low);
        }
        if (low === undefined) {
          break;
        }
        from = low;
      }
    }
  }
  return told;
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

/** The distances strictly between d0 and d1, from d0 on, every CREST_STEP_M over the curves, and those of `more`, each once */
function over(curves: Crest[], d0: number, d1: number, more: number[] = []): number[] {
  const [low, high] = [Math.min(d0, d1), Math.max(d0, d1)];
  const found: number[] = more.filter((x) => x > low + 1e-6 && x < high - 1e-6);
  for (const c of curves) {
    for (let x = c.from; x <= c.from + c.length; x += CREST_STEP_M) {
      if (x > low + 1e-6 && x < high - 1e-6) {
        found.push(x);
      }
    }
  }
  found.sort((x, y) => (d1 >= d0 ? x - y : y - x));
  return found.filter((x, i) => i === 0 || Math.abs(x - found[i - 1]) > 1e-6);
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

/** A line leading away from a bridge */
interface Heading<T> {
  line: T;
  /** Whether the bridge is at the line's start (else its end) */
  atStart: boolean;
}

interface Approach<T> extends Heading<T> {
  /** Meters from the bridge's end to where the ground stops rising steeply (0: it does not rise) */
  length: number;
  /** The ground there */
  top: number | undefined;
}

/** The distance along a line (its points' distances `at`, by index) of the nearest point on it to p */
function alongLine(line: Point[], at: Map<number, number>, p: Point): number {
  let best = { distance: Infinity, d: 0 };
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, c] = [line[i], line[i + 1]];
    const lengthSq = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2;
    const t = lengthSq > 0 ? Math.min(Math.max(((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / lengthSq, 0), 1) : 0;
    const distance = Math.hypot(a[0] + (c[0] - a[0]) * t - p[0], a[1] + (c[1] - a[1]) * t - p[1]);
    if (distance < best.distance) {
      const [d0, d1] = [at.get(i) ?? 0, at.get(i + 1) ?? 0];
      best = { distance, d: d0 + (d1 - d0) * t };
    }
  }
  return best.d;
}

/** How far along a line a ramp down at `grade` from `height` runs to meet the ground: all of it where it does not (met) */
function embankment(line: BridgeLine, atStart: boolean, height: number, grade: number, heightAt: (e: number, n: number) => number | undefined): { length: number; met: boolean } {
  const points = atStart ? line.line : [...line.line].reverse();
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  const above = (d: number) => {
    const p = pointAlong(points, d);
    const ground = p && heightAt(...p);
    return ground === undefined ? 0 : height - grade * d - ground;
  };
  let before = above(0);
  for (let d = EMBANKMENT_STEP_M; d < total; d += EMBANKMENT_STEP_M) {
    const now = above(d);
    if (now <= 0) {
      return { length: d - (EMBANKMENT_STEP_M * now) / (now - before || 1), met: true };
    }
    before = now;
  }
  return { length: total, met: false };
}

/** Walks a line leading on from a bridge's end up to where the ground stops rising steeply. */
function approach<T extends BridgeLine>(line: T, atStart: boolean, heightAt: (e: number, n: number) => number | undefined): Approach<T> {
  const points = atStart ? line.line : [...line.line].reverse();
  let length = 0;
  let top = heightAt(...points[0]);
  for (let d = APPROACH_STEP_M; d <= APPROACH_REACH_M; d += APPROACH_STEP_M) {
    const p = pointAlong(points, d);
    const h = p && heightAt(...p);
    if (h === undefined || top === undefined) {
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
  return { line, atStart, length, top };
}

/** Gives an approach deck heights down from the bridge's end to `foot` (else the ground), splitting it off its line unless it is all of it. */
function raiseApproach<T extends BridgeLine>(
  lines: T[],
  a: Heading<T> & { length: number },
  height: number,
  heightAt: (e: number, n: number) => number | undefined,
  foot?: number,
): void {
  const points = a.atStart ? a.line.line : [...a.line.line].reverse();
  // the approach's points: the line's up to its length, and the point at its length
  const ramp: Point[] = [points[0]];
  let travelled = 0;
  let i = 1;
  for (; i < points.length; i++) {
    const step = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    // an approach as long as its line leaves no rest of it
    const past = travelled + step - a.length;
    if (i < points.length - 1 ? past >= 0 : past > 1e-6) {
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
  const low = foot ?? heightAt(...ramp[ramp.length - 1]) ?? height;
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
