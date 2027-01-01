// The elevation model is bare ground, so a deck runs from the ground at one end of a span (bridge ways joined end to
// end) to the other, through the heights that steps up to it tell. The model smooths the cut under a bridge into a wider
// hollow, so an end's height is taken where the approach to it stops rising steeply.
import { distancesAlong, lineLength, type Point } from "./geometry.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { firstOf, itemAt, lastOf, pairsOf, present } from "./sequences.ts";

export interface BridgeLine {
  bridge: boolean;
  boardwalk?: boolean;
  /** `deck` and `floor` are heights at its points */
  line: Point[];
  deck?: number[];
  stepCount?: number;
  /** Along the line */
  incline?: "up" | "down";
  /** Over 0 also for a way on a structure that is not tagged a bridge */
  layer?: number;
  tunnel?: boolean;
  floor?: number[];
}

export interface DeckRoom<T> {
  /** The heights its deck's top must at least have */
  least: (line: T) => { p: Point; h: number }[];
  grade: (line: T) => number;
  /** Whether the line meets a way of other users at p: an embankment must not bury a level crossing */
  crosses?: (line: T, p: Point) => boolean;
  raised?: (line: T) => void;
  /** The bridge outline a line is on: the spans on one rise together */
  outline?: (line: T) => string | undefined;
  inOutline?: (p: Point) => boolean;
}
const EMBANKMENT_STEP_M = 1;
const SAME_LENGTH_M = 1e-6;
const APPROACH_STEP_M = 2;
const APPROACH_REACH_M = 24;
/** In a step: where the ground rises less, it has stopped rising steeply */
const APPROACH_RISE_M = 0.2;
/** The hollow's bottom may reach on this far from the bridge's end */
const APPROACH_LEVEL_M = 6;
const RISER_M = 0.16;
const CREST_RADIUS_M = 400;
const CREST_STEP_M = 2;
const MAX_LANDING_LENGTH_M = 20;
const MIN_LIFT_M = 0.5;
const MAX_JUNCTION_ROUNDS = 1000;
const BOARDWALK_OVER_M = 0.3;
const BOARDWALK_SPAN_M = 6;
const BOARDWALK_STEP_M = 2;
const BOARDWALK_STRAIGHT_M = 0.05;

const lineEnds = (line: Point[]): [Point, Point] => [firstOf(line), lastOf(line)];

/** Returns how many points of spans steps told the height of */
export function setBridgeDecks<T extends BridgeLine>(
  lines: T[],
  heightAt: (e: number, n: number) => number | undefined,
  indoors: (p: Point) => boolean = () => false,
  through: (line: T) => boolean = () => false,
  room: DeckRoom<T> = { least: () => [], grade: () => 0 },
): number {
  const key = (p: Point) => `${p[0]},${p[1]}`;
  // one in a tunnel or ramping down to one goes as a bridge, as its line must keep its points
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
  const bridgeEnds = new Set(lines.filter((l) => spanning(l) && l.line.length >= 2).flatMap((l) => lineEnds(l.line).map(key)));
  const carried = new Set(
    lines.filter((l) => !isBridge(l) && l.line.length >= 2 && through(l) && lineEnds(l.line).every((p) => bridgeEnds.has(key(p)))),
  );
  const stepped = new Map<string, { h: number; by: T }[]>();
  const telling = (l: T) => !isBridge(l) && l.stepCount !== undefined && l.stepCount > 0 && l.incline !== undefined && l.line.length >= 2;
  for (const l of lines.filter(telling)) {
    const [start, end] = lineEnds(l.line);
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
  const atPoint = new Map<string, T[]>();
  for (const l of lines) {
    for (const p of l.line) {
      atPoint.set(key(p), [...(atPoint.get(key(p)) ?? []), l]);
    }
  }
  const others = (l: T, p: Point) => (atPoint.get(key(p)) ?? []).filter((o) => o !== l);
  const onGround = (o: T) => !isBridge(o) && !inTunnel(o) && (o.layer ?? 0) <= 0;
  const liftedAt = (l: T, p: Point, otherEnd: Point) => {
    const told = toldAt(p, l);
    const ground = heightAt(...p);
    if (told === undefined || ground === undefined || told <= ground + MIN_LIFT_M || !others(l, p).every((o) => !isBridge(o) && ((o.layer ?? 0) > 0 || telling(o)))) {
      return false;
    }
    const beyond = others(l, otherEnd);
    const below = heightAt(...otherEnd);
    return beyond.length === 0 || (beyond.some(onGround) && below !== undefined && told <= below + MIN_LIFT_M);
  };
  const elevated = new Set(
    lines.filter((l) => {
      if (isBridge(l) || carried.has(l) || inTunnel(l) || (l.layer ?? 0) <= 0 || l.line.length < 2) {
        return false;
      }
      const [a, b] = lineEnds(l.line);
      return liftedAt(l, a, b) || liftedAt(l, b, a);
    }),
  );
  const spanned = (l: T) => spanning(l) || carried.has(l) || elevated.has(l);
  const bridges = lines.filter((l) => spanned(l) && l.line.length >= 2);
  const onward = new Map<string, T[]>();
  for (const l of lines) {
    if (!spanned(l) && l.line.length >= 2) {
      for (const p of lineEnds(l.line)) {
        onward.set(key(p), [...(onward.get(key(p)) ?? []), l]);
      }
    }
  }
  const byEnd = new Map<string, T[]>();
  for (const b of bridges) {
    for (const p of lineEnds(b.line)) {
      const list = byEnd.get(key(p)) ?? [];
      list.push(b);
      byEnd.set(key(p), list);
    }
  }
  const landsOn = (p: Point) => (atPoint.get(key(p)) ?? []).some((o) => !spanned(o) && onGround(o) && !telling(o));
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
        const edge = atEnd ? lastOf(span) : firstOf(span);
        const line = edge.bridge.line;
        const free = edge.reversed !== atEnd ? lastOf(line) : firstOf(line);
        const [next, ...others] = (byEnd.get(key(free)) ?? []).filter((b) => b !== edge.bridge);
        if (!next || others.length > 0 || done.has(next) || (byEnd.get(key(free)) ?? []).length !== 2 || landsOn(free)) {
          return;
        }
        const startsHere = key(firstOf(next.line)) === key(free);
        const item = { bridge: next, reversed: atEnd ? !startsHere : startsHere };
        done.add(next);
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
      const own = bridge.line.map((p, index) => ({ p, owner: bridge, index }));
      points.push(...(reversed ? own.reverse() : own));
    }
    spans.push({ span, points, distances: distancesAlong(points.map(({ p }) => p)) });
  }
  const spanEnds = ({ points }: { points: { p: Point }[] }): [Point, Point] => [firstOf(points).p, lastOf(points).p];

  // a junction of bridge lines has no ground of its own: it hangs between the spans' other ends like a stretched net
  const junction = (k: string) => (byEnd.get(k) ?? []).length > 2;
  const ends = new Map<string, { height: number | undefined; approaches: Approach<T>[] }>();
  const farEnd = ({ line: { line }, atStart }: Approach<T>) => (atStart ? lastOf(line) : firstOf(line));
  const waysPast = (a: Approach<T>): Approach<T>[] => {
    const far = farEnd(a);
    const past = (onward.get(key(far)) ?? []).filter((l) => l !== a.line);
    const allOnGround = past.every((l) => onGround(l) && !telling(l) && l.deck === undefined);
    return lineLength(a.line.line) < APPROACH_STEP_M && !byEnd.has(key(far)) && allOnGround ? past.map((l) => approach(l, key(firstOf(l.line)) === key(far), heightAt, room.inOutline)) : [];
  };
  for (const s of spans) {
    for (const end of spanEnds(s)) {
      if (ends.has(key(end)) || junction(key(end))) {
        continue;
      }
      const leading = onward.get(key(end)) ?? [];
      const lifting = (byEnd.get(key(end)) ?? []).some((b) => elevated.has(b));
      const approaches = lifting ? [] : leading.filter((l) => l.deck === undefined).map((l) => approach(l, key(firstOf(l.line)) === key(end), heightAt, room.inOutline));
      const through = (atPoint.get(key(end)) ?? []).filter((o) => !spanned(o));
      // an end going into a building is at whatever floor, not at the ground
      const free = (indoors(end) && leading.length === 0) || (lifting && through.length === 0);
      const heights = [free ? undefined : heightAt(...end), ...approaches.flatMap((a) => [a.top, ...risingTops(waysPast(a))])].filter((h) => h !== undefined);
      ends.set(key(end), { height: heights.length > 0 ? Math.max(...heights) : undefined, approaches });
    }
  }
  const junctions = new Map<string, number>();
  const heightOf = (k: string) => (junction(k) ? junctions.get(k) : ends.get(k)?.height);
  for (let round = 0; round < MAX_JUNCTION_ROUNDS; round++) {
    let moved = 0;
    const sums = new Map<string, { sum: number; weight: number }>();
    for (const s of spans) {
      const total = lastOf(s.distances);
      const [p0, p1] = spanEnds(s);
      const [k0, k1] = [key(p0), key(p1)];
      for (const [k, other] of [[k0, k1], [k1, k0]] as const) {
        const h = heightOf(other);
        if (junction(k) && k !== other && total > 0 && h !== undefined) {
          const { sum, weight } = sums.get(k) ?? { sum: 0, weight: 0 };
          sums.set(k, { sum: sum + h / total, weight: weight + 1 / total });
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

  // the lines whose decks a span may end on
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
    const { span, distances } = s;
    const own = new Set(span.map(({ bridge }) => bridge));
    const [a, b] = spanEnds(s);
    for (const [on, off] of [[a, b], [b, a]] as const) {
      const h = toldAt(off);
      const decks = hostsOf(on, own).filter((l) => l.boardwalk !== true);
      if (h !== undefined && lastOf(distances) <= MAX_LANDING_LENGTH_M && decks.length > 0 && hostsOf(off, own).length === 0) {
        stepped.set(key(on), [...(stepped.get(key(on)) ?? []), { h, by: firstOf(span).bridge }]);
        landings.set(s, on);
      }
    }
  }
  let told = 0;
  // a landing may rise as high as its embankments can still come down from before a level crossing or their ends
  const raised = new Map<string, number>();
  const landingCap = (p: Point, h: number | undefined, grade: number, own: Set<T>) => {
    const end = ends.get(key(p));
    if (h === undefined || !end || junction(key(p)) || hostedAt(p, own) !== undefined) {
      return h ?? -Infinity;
    }
    const caps = end.approaches.map(({ line, atStart }) => {
      const segments = pairsOf(atStart ? line.line : [...line.line].reverse());
      let d = 0;
      for (const [i, [p, q]] of segments.entries()) {
        d += Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (i === segments.length - 1 || room.crosses?.(line, q) === true) {
          return (heightAt(...q) ?? -Infinity) + grade * d;
        }
      }
      return -Infinity;
    });
    return caps.length > 0 ? Math.max(h, Math.min(...caps)) : h;
  };
  // the spans on one outline (tracks side by side) rise together: a landing no higher than the others' nearest it may
  const byOutline = new Map<string, Span[]>();
  const outlinesOf = (s: Span) => new Set(s.span.flatMap(({ bridge }) => room.outline?.(bridge) ?? []));
  for (const s of spans) {
    outlinesOf(s).forEach((o) => byOutline.set(o, [...(byOutline.get(o) ?? []), s]));
  }
  const ownOf = (s: Span) => new Set(s.span.map(({ bridge }) => bridge));
  const sharedCap = (s: Span, p: Point, h: number | undefined, grade: number) => {
    const [s0, s1] = spanEnds(s);
    const other = key(p) === key(s0) ? s1 : s0;
    const fellows = new Set([...outlinesOf(s)].flatMap((o) => byOutline.get(o) ?? []));
    fellows.delete(s);
    const caps = [...fellows].flatMap((t) => {
      const [q0, q1] = spanEnds(t);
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
    const total = lastOf(distances);
    const [start, end] = spanEnds(s);
    const on = landings.get(s);
    const level = on && hostedAt(on, own);
    const first = level ?? hostedAt(start, own) ?? heightOf(key(start));
    const last = level ?? hostedAt(end, own) ?? heightOf(key(end));
    const toldBySteps: { d: number; h: number }[] = points.flatMap(({ p, owner }, i) => {
      const h = level === undefined ? toldAt(p, owner) : undefined;
      return h === undefined ? [] : [{ d: itemAt(distances, i), h }];
    });
    told += toldBySteps.length;
    const distancesByOwner = new Map<T, Map<number, number>>();
    points.forEach(({ owner, index }, i) => distancesByOwner.set(owner, (distancesByOwner.get(owner) ?? new Map<number, number>()).set(index, itemAt(distances, i))));
    const grade = room.grade(firstOf(span).bridge);
    const [a0, b0] = [first ?? toldBySteps[0]?.h ?? last, last ?? toldBySteps[toldBySteps.length - 1]?.h ?? first];
    const [capA, capB] = [sharedCap(s, start, a0, grade), sharedCap(s, end, b0, grade)];
    const least = span.flatMap(({ bridge }) =>
      room.least(bridge).map(({ p, h }) => {
        const d = alongLine(bridge.line, distancesByOwner.get(bridge) ?? new Map<number, number>(), p);
        return { d, h: Math.min(h, capA + grade * d, capB + grade * (total - d)) };
      }),
    );
    // how high the grade leaves the deck from its least heights on
    const lift = (d: number) => Math.max(-Infinity, ...least.map((k) => k.h - grade * Math.abs(d - k.d)));
    const landing = (h: number | undefined, d: number, p: Point) => {
      const up = lift(d);
      if (h === undefined || up <= h + 1e-9) {
        return h;
      }
      raised.set(key(p), Math.max(up, raised.get(key(p)) ?? -Infinity));
      return up;
    };
    const plain = a0 === undefined || b0 === undefined ? undefined : upperHull([{ d: 0, h: a0 }, ...toldBySteps, { d: total, h: b0 }]);
    if (plain && least.some((k) => k.h > along(plain, k.d) + 1e-9)) {
      span.forEach(({ bridge }) => room.raised?.(bridge));
    }
    const a = landing(a0, 0, start);
    const b = landing(b0, total, end);
    const profile = a === undefined || b === undefined ? undefined : upperHull([{ d: 0, h: a }, ...toldBySteps, ...least, { d: total, h: b }]);
    const curves = profile ? crests(profile) : [];
    const base = (d: number) => (profile ? rounded(profile, curves, d) : undefined);
    // the crests' curves may round the deck under its least heights
    const lifted: number[] = [];
    if (profile && least.length > 0) {
      for (let x = 0; x <= total; x += CREST_STEP_M) {
        if (lift(x) > (base(x) ?? Infinity)) {
          lifted.push(x);
        }
      }
    }
    for (const { bridge } of span) {
      const at = distancesByOwner.get(bridge) ?? new Map<number, number>();
      const height = (d: number, p: Point) => Math.max(base(d) ?? heightAt(...p) ?? 0, lift(d));
      const line: Point[] = [];
      const deck: number[] = [];
      bridge.line.forEach((p, j) => {
        const d = at.get(j) ?? 0;
        const q = bridge.line[j - 1];
        if (q) {
          const d0 = at.get(j - 1) ?? 0;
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
  const waits = (s: Span) => {
    const own = ownOf(s);
    return spanEnds(s).some((p) => hostsOf(p, own).some((h) => h.deck === undefined && h.boardwalk !== true));
  };
  let pending = spans;
  while (pending.length > 0) {
    const ready = pending.filter((s) => !waits(s));
    // a span ending on a deck waits for it, but spans ending on each other would wait for ever
    const now = new Set(ready.length > 0 ? ready : pending);
    now.forEach(deckSpan);
    pending = pending.filter((s) => !now.has(s));
  }
  // steps up to an end may have told its deck higher than the ground there
  const deckEnd = (k: string) => {
    const heights = (byEnd.get(k) ?? []).flatMap((b) => (b.deck ? [key(firstOf(b.line)) === k ? firstOf(b.deck) : lastOf(b.deck)] : []));
    return heights.length > 0 ? Math.max(...heights) : undefined;
  };
  const overDip = (a: Approach<T>, height: number) => {
    const ways = waysPast(a);
    const length = lineLength(a.line.line);
    const foot = height - room.grade(a.line) * length;
    const ground = heightAt(...farEnd(a));
    if (ways.length === 0 || ground === undefined || foot - ground < APPROACH_RISE_M) {
      return undefined;
    }
    const legs = ways.map((way) => embankment(way, foot, room.grade(way.line), heightAt));
    return legs.every((leg) => leg.length <= APPROACH_REACH_M && leg.length < lineLength(leg.line.line)) ? { length, foot, legs } : undefined;
  };
  for (const [k, end] of ends) {
    const landing = raised.get(k);
    for (const a of end.approaches) {
      const ramp = landing === undefined ? a : embankment(a, landing, room.grade(a.line), heightAt);
      const height = landing ?? deckEnd(k) ?? end.height;
      if (height === undefined) {
        continue;
      }
      const over = overDip(a, height);
      if (over) {
        raiseApproach(lines, { ...a, length: over.length }, height, heightAt, over.foot);
        over.legs.forEach((leg) => raiseApproach(lines, leg, over.foot, heightAt, over.foot - room.grade(leg.line) * leg.length));
      } else if (ramp.length > 0) {
        raiseApproach(lines, ramp, height, heightAt);
      }
    }
  }
  return told;
}

/** Level over dips narrower than BOARDWALK_SPAN_M */
function setBoardwalkDeck(boardwalk: BridgeLine, heightAt: (e: number, n: number) => number | undefined): void {
  const samples: { p: Point; d: number; point: boolean }[] = [];
  let d = 0;
  boardwalk.line.forEach((p, i) => {
    const q = boardwalk.line[i - 1];
    if (q) {
      const length = Math.hypot(p[0] - q[0], p[1] - q[1]);
      const steps = Math.ceil(length / BOARDWALK_STEP_M);
      for (let k = 1; k < steps; k++) {
        samples.push({ p: [q[0] + ((p[0] - q[0]) * k) / steps, q[1] + ((p[1] - q[1]) * k) / steps], d: d + (length * k) / steps, point: false });
      }
      d += length;
    }
    samples.push({ p, d, point: true });
  });
  const measured = samples.map((s) => ({ d: s.d, h: heightAt(...s.p) }));
  const known = measured.flatMap(({ d, h }) => (h === undefined ? [] : [{ d, h }]));
  if (known.length === 0) {
    return;
  }
  const ground = measured.map(({ d, h }) => ({ d, h: h ?? firstOf(known.map((m) => ({ h: m.h, far: Math.abs(m.d - d) })).sort((a, b) => a.far - b.far)).h }));
  const highest = (from: number, to: number) => Math.max(...ground.filter((g) => g.d >= from - 1e-9 && g.d <= to + 1e-9).map((g) => g.h));
  const deck = samples.map(({ d: at }) => {
    const starts = samples.filter((s) => s.d >= at - BOARDWALK_SPAN_M - 1e-9 && s.d <= at + 1e-9).map((s) => s.d);
    const ends = samples.filter((s) => s.d >= at - 1e-9 && s.d <= at + BOARDWALK_SPAN_M + 1e-9).map((s) => s.d);
    return Math.min(...starts.map((s) => highest(s, s + BOARDWALK_SPAN_M)), ...ends.map((e) => highest(e - BOARDWALK_SPAN_M, e))) + BOARDWALK_OVER_M;
  });
  const kept = new Set(samples.flatMap((s, i) => (s.point ? [i] : [])));
  const keep = (a: number, b: number) => {
    let worst = -1;
    let most = BOARDWALK_STRAIGHT_M;
    const [fromM, toM] = [itemAt(samples, a).d, itemAt(samples, b).d];
    const [fromHeight, toHeight] = [itemAt(deck, a), itemAt(deck, b)];
    for (let i = a + 1; i < b; i++) {
      const t = (itemAt(samples, i).d - fromM) / (toM - fromM);
      const off = Math.abs(itemAt(deck, i) - (fromHeight + (toHeight - fromHeight) * t));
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
  for (const [a, b] of pairsOf([...kept].sort((a, b) => a - b))) {
    keep(a, b);
  }
  const indices = [...kept].sort((a, b) => a - b);
  boardwalk.line = indices.map((i) => itemAt(samples, i).p);
  boardwalk.deck = indices.map((i) => Math.round(itemAt(deck, i) * 100) / 100);
}

/** The lowest line above all the heights that bends one way only */
export function upperHull(points: { d: number; h: number }[]): { d: number; h: number }[] {
  const sorted = [...points].sort((p, q) => p.d - q.d || q.h - p.h);
  const hull: { d: number; h: number }[] = [];
  for (const p of sorted) {
    if (hull[hull.length - 1]?.d === p.d) {
      continue;
    }
    while (hull.length >= 2) {
      const [o, q] = [itemAt(hull, hull.length - 2), lastOf(hull)];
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
  from: number;
  length: number;
  startHeight: number;
  startGrade: number;
  gradeChange: number;
}

export function crests(profile: { d: number; h: number }[]): Crest[] {
  const curves: Crest[] = [];
  for (let i = 1; i + 1 < profile.length; i++) {
    const [p, q, r] = [itemAt(profile, i - 1), itemAt(profile, i), itemAt(profile, i + 1)];
    const [before, after] = [(q.h - p.h) / (q.d - p.d), (r.h - q.h) / (r.d - q.d)];
    const gradeChange = before - after;
    const length = Math.min(CREST_RADIUS_M * gradeChange, q.d - p.d, r.d - q.d);
    if (gradeChange > 0 && length > 0) {
      curves.push({ from: q.d - length / 2, length, startHeight: q.h - (before * length) / 2, startGrade: before, gradeChange });
    }
  }
  return curves;
}

export function rounded(profile: { d: number; h: number }[], curves: Crest[], d: number): number {
  const curve = curves.find((c) => d >= c.from && d <= c.from + c.length);
  if (!curve) {
    return along(profile, d);
  }
  const x = d - curve.from;
  return curve.startHeight + curve.startGrade * x - (curve.gradeChange * x * x) / (2 * curve.length);
}

/** The distances strictly between d0 and d1, in the order from d0 on, where a deck needs a point */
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
  return found.filter((x, i) => i === 0 || Math.abs(x - itemAt(found, i - 1)) > 1e-6);
}

function along(profile: { d: number; h: number }[], d: number): number {
  let p = firstOf(profile);
  if (d <= p.d) {
    return p.h;
  }
  for (const q of profile) {
    if (d <= q.d) {
      return p.h + ((q.h - p.h) * (d - p.d)) / (q.d - p.d || 1);
    }
    p = q;
  }
  return p.h;
}

interface Approach<T> {
  line: T;
  atStart: boolean;
  /** From the bridge's end to where the ground stops rising steeply */
  length: number;
  /** The ground there */
  top: number | undefined;
}

/** How far along a line its nearest point to p is, `at` the distances of the line's points by their index */
function alongLine(line: Point[], at: Map<number, number>, p: Point): number {
  let best = { distance: Infinity, d: 0 };
  for (const [i, [a, c]] of pairsOf(line).entries()) {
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

function risingTops<T>(ways: Approach<T>[]): (number | undefined)[] {
  return ways.every((way) => way.length > 0) ? ways.map((way) => way.top) : [];
}

function embankment<T extends BridgeLine>(a: Approach<T>, height: number, grade: number, heightAt: (e: number, n: number) => number | undefined): Approach<T> {
  const points = a.atStart ? a.line.line : [...a.line.line].reverse();
  const total = lineLength(points);
  const above = (d: number) => {
    const p = pointAlong(points, d);
    const ground = p && heightAt(...p);
    return ground === undefined ? 0 : height - grade * d - ground;
  };
  let before = above(0);
  for (let d = EMBANKMENT_STEP_M; d < total; d += EMBANKMENT_STEP_M) {
    const now = above(d);
    if (now <= 0) {
      const meets = d - (EMBANKMENT_STEP_M * now) / (now - before || 1);
      return { ...a, length: Math.max(a.length, meets) };
    }
    before = now;
  }
  return { ...a, length: total };
}

function approach<T extends BridgeLine>(line: T, atStart: boolean, heightAt: (e: number, n: number) => number | undefined, inOutline: (p: Point) => boolean = () => false): Approach<T> {
  const points = atStart ? line.line : [...line.line].reverse();
  let length = 0;
  let top = heightAt(...firstOf(points));
  const steps = Array.from({ length: APPROACH_REACH_M / APPROACH_STEP_M }, (_, i) => (i + 1) * APPROACH_STEP_M).map((d) => ({ d, p: pointAlong(points, d) }));
  const pastOutlines = steps.filter(({ p }) => !p || !inOutline(p));
  for (const { d, p } of pastOutlines.some(({ p }) => p) ? pastOutlines : steps) {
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

function raiseApproach<T extends BridgeLine>(lines: T[], a: Approach<T>, height: number, heightAt: (e: number, n: number) => number | undefined, foot?: number): void {
  const points = a.atStart ? a.line.line : [...a.line.line].reverse();
  const ramp: Point[] = [firstOf(points)];
  let travelled = 0;
  let i = 1;
  for (; i < points.length; i++) {
    const [q, p] = [itemAt(points, i - 1), itemAt(points, i)];
    const step = Math.hypot(p[0] - q[0], p[1] - q[1]);
    const past = travelled + step - a.length;
    if (i < points.length - 1 ? past >= 0 : past > SAME_LENGTH_M) {
      break;
    }
    travelled += step;
    ramp.push(p);
  }
  const end = pointAlong(points, a.length);
  const whole = i >= points.length || !end;
  if (!whole) {
    ramp.push(end);
  }
  const low = foot ?? heightAt(...lastOf(ramp)) ?? height;
  const distances = distancesAlong(ramp);
  const deck = ramp.map((p, k) => {
    const t = a.length > 0 ? Math.min(itemAt(distances, k) / a.length, 1) : 1;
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

export function pointAlong(points: Point[], d: number): Point | undefined {
  let left = d;
  for (const [a, c] of pairsOf(points)) {
    const step = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (left <= step) {
      const k = step > 0 ? left / step : 0;
      return [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k];
    }
    left -= step;
  }
  return undefined;
}

export function deckAt(line: Point[], deck: number[], p: Point): number {
  let best = Infinity;
  let height = firstOf(deck);
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = present(line[i]);
    const next = present(line[i + 1]);
    const dx = next[0] - ax;
    const dy = next[1] - ay;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq > 0 ? Math.min(Math.max(((p[0] - ax) * dx + (p[1] - ay) * dy) / lengthSq, 0), 1) : 0;
    const distance = Math.hypot(ax + dx * t - p[0], ay + dy * t - p[1]);
    if (distance < best) {
      best = distance;
      const start = present(deck[i]);
      height = start + (present(deck[i + 1]) - start) * t;
    }
  }
  return height;
}
