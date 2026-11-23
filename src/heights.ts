// The heights along the ways around the bridges, solved at once. Every point of a bridge's span, of the ways under
// it and of those leading on from it is an unknown height (a point the ways share is one), held by constraints
// from the ways' dimensions (ways.ts) and the data:
// - a way's grade, by its users (or the ground's under it, where steeper; a span's, its line's), between its points;
// - a span runs no lower than the straight line between the ground its ends land on, and through the heights steps
//   tell; its ends land on the ground or above it, on embankments, which rise over the ground only within
//   APPROACH_REACH_M along the ways of a deck: past that, the deck gives way, not the ways around it;
// - where a way passes under a span's line, the span's underside keeps its users' room over the way's surface across
//   both ways' widths, or the room OSM tells (the way's clearance, the bridge's roomUnder), and then the way keeps
//   to the ground;
// - a junction of ways of different users, on no deck and under none, keeps to the ground or over it: a cut reaches
//   none, and where one short of it cannot give a crossing its room, the room shrinks as when the ways cannot rise it;
// - the points of ways not moved here (tunnels, boardwalks, ways with heights already) keep theirs.
// All are differences of two heights or bounds on one, so the bounds they leave each point are found by propagating
// them along the graph (as shortest paths). Within the bounds the ways prefer the ground and the decks their lowest:
// the highest heights under those (cuts as shallow as they can be) or the lowest over them (decks raised, the ways
// leading on raised as embankments, where they reach), whichever moves less of the ways off the ground, by their widths and lengths,
// chosen for each group of points the two change. Where the constraints cannot all hold, the softest gives way (a
// way keeping to the ground under the room OSM tells, then a crossing's room down to its users' least, then the
// crossing), and the conflict is told with its place. A way's stretch over the ground becomes an approach with a
// deck (one at each end of a way between two spans), one under it a cut with a floor; the decks' and floors' heights keep only the points their shape needs.
// The floors of the bored tunnels (solveFloors), over the network of their points (tunnels.ts), are a linear program
// for each group of tunnels that touch (lp.ts), their bounds missed only by priority, at the least cost (HARD_COST and
// on), and each conflict told with its way and place:
// - the floors known from plans hold;
// - straight between known floors of a tunnel and on to its portals, a tunnel's grade between its points, its floor
//   bending no more than MAX_BEND_M over BEND_SPAN_M, tunnels of one layer whose rooms overlap one hall (a point of
//   one and its point on the other share a floor), and a car park's floor no lower than its level;
// - room and roof under the ways, decks, tunnels in cuts and buildings' footings over them, and under the floors of
//   the tunnels of a higher layer whose rooms overlap theirs;
// - the portals at the ground there, lower only for those;
// - cover under the ground for their users' room and roof, eased in from the portals, and under water a bed; where
//   it is missed, the roof is a lid.
// Within the bounds a floor keeps as high as it can, no higher than it hangs between its portals.
// The lids over the cuts keep their users' least room over the way's surface under the decks over them (fitLids).
import { APPROACH_REACH_M, crests, deckAt, layDeck, raiseApproach, rounded, upperHull, type Approach, type Crest, type Span } from "./bridges.ts";
import { direction, rims } from "./cuts.ts";
import { crossing, distanceToRing, distanceToSegment, indexBoxes, MinHeap, nearestOnLine, nearestOnSegment, pointInPolygon, pointKey, RESOLUTION_M, type Point, type Rect } from "./geometry.ts";
import type { LinearProgram, SolveLp } from "./lp.ts";
import { bounds, type Building, type MapFeatures, type Rail, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { acrossRoom, BED_M, COVER_M, densify, lowestGround, pointsAround, spread, WALL_FOOTING_M, WATER_DEPTH_M, type TunnelNetwork, type TunnelNode } from "./tunnels.ts";
import { DECK_EDGE_M, DECK_THICKNESS_M, GRADE, isRoad, LEAST_CLEARANCE_M, LID_THICKNESS_M, MIN_CLEARANCE_M, ROOM_SIDE_M, STAIRS_GRADE, TUNNEL_GRADE, userOf, widthOf, type Way } from "./ways.ts";

/** The ways are looked at this often (m) where their heights are solved */
const STEP_M = 2;
/** A height this close (m) to the ground is the ground's */
const ON_GROUND_M = 0.05;
/** A deck's or cut's heights keep the points they need to stay within this (m) of them */
const TOLERANCE_M = 0.02;
/**
 * Raising a way or a deck over the heights the data gives it costs this many times more than lowering a way into a cut
 * under a deck: the decks rise where OSM tells the room under them, or where no cut can give it
 */
const RAISE_COST = 10;
/** A track leaving the ground costs this many times more than a road: its grade is gentle, its cut or bank long */
const TRACK_COST = 10;
/** A cut's ramp rises EASE_M · d² (m) d meters from its bottom until it has its grade, so that the floor bends gently there */
const EASE_M = 0.0012;
/** Propagating the constraints, a point changing more often than this is going round a loop that cannot hold */
const LOOP_CHANGES = 1000;
/** A known floor is the floor of the tunnel's point nearest it within this far (m) */
const KNOWN_REACH_M = 6;
/** A way crossing a tunnel this near its free end (m), or beyond it, passes its portal, not over it */
const OVER_PORTAL_M = 1;
/** A tunnel at least this share under an open roof over its portal is a covered ramp */
const COVERED_SHARE = 0.5;
/** A tunnel's junctions are averaged this many rounds as it hangs between its portals (they settle in far fewer) */
const HANG_ROUNDS = 1000;
/** A floor bends over the line between its heights BEND_SPAN_M before and after it at most MAX_BEND_M (m), so that it does not kink */
const BEND_SPAN_M = 10;
const MAX_BEND_M = 0.1;
/**
 * The floors' bounds by priority, as the cost (per meter) of missing one at a point: the known floors hold; then the
 * straight floors between them, grades, bends and halls' shared floors (missed only where those leave no room for
 * them); then the room under what is over a tunnel and over what is under it; then a portal at its height (no higher,
 * and lower only for those); then the cover, a shortfall making the roof a lid. Each meter a floor is deeper than it
 * needs costs SHALLOW_COST, so that the floors keep as high as their bounds let them.
 */
const HARD_COST = 1e5;
const ROOM_COST = 1e3;
const PORTAL_COST = 1e2;
const COVER_COST = 1;
const SHALLOW_COST = 1e-3;
/** A point this far (m) past the end of another tunnel's line is on a way going on from it, not beside it */
const PAST_END_M = 0.5;

type HeightAt = (e: number, n: number) => number | undefined;

/** h[a] - h[b] <= c */
interface Constraint {
  a: number;
  b: number;
  c: number;
}

interface Crossing {
  upper: Way;
  lower: Way;
  at: Point;
  room: number;
  /** The room OSM tells: the way under keeps to the ground */
  told: boolean;
  /** [upper's point, lower's point] under one another */
  pairs: [number, number][];
}

/** Where the constraints could not all hold, and what gave way */
export interface Conflict {
  at: Point;
  what: string;
}

export interface Solved {
  conflicts: Conflict[];
  /** The bridges raised over the ways under them, and those the ways under went down into cuts for */
  raised: Set<string>;
  cut: Set<string>;
  /** The highest a railway's surface may be under a deck over it (its bed's ceiling, leaving it its users' least room), where one is */
  ceiling: (p: Point, layer: number) => number | undefined;
}

interface Graph {
  points: Point[];
  ground: number[];
  lo: number[];
  hi: number[];
  weight: number[];
  deck: boolean[];
  constraints: Constraint[];
  crossings: Crossing[];
  /** Each way's points' nodes and their distances along it */
  along: Map<Way, { nodes: number[]; ds: number[] }>;
  /** The nodes the ways left out share with the ways in */
  boundary: Map<number, Way[]>;
  /** The junctions of ways of different users away from the decks, held at the ground or over it: a cut reaches none */
  junctions: number[];
  /** The spans' lines as the data gives them, and their approaches from their landings */
  shapes: { span: Span<Way>; nodes: number[]; profile: { d: number; h: number }[]; curves: Crest[] }[];
  approaches: { approach: Approach<Way>; end: number; nodes: number[] }[];
}

/**
 * Solves the heights of the spans' decks and of the ways under and around them, setting their decks (approaches)
 * and floors (cuts), the stretches split off their ways and pushed onto them
 */
export function solveHeights(roads: Road[], rails: Rail[], spans: Span<Way>[], heightAt: HeightAt): Solved {
  const ways: Way[] = [...roads, ...rails];
  const spanned = new Set(spans.flatMap((s) => s.lines));
  // the ways it may move: the spans, and the ways on the ground but steps telling their own heights, with
  // ground under all their points; the ways out of tunnels' portals are left to the tunnels' ramps (tunnels.ts)
  const telling = (w: Way) => isRoad(w) && w.stepCount !== undefined && w.incline !== undefined;
  const portals = new Set(ways.filter((w) => inTunnel(w) || w.lid !== undefined).flatMap((w) => [w.line[0], w.line[w.line.length - 1]].map(pointKey)));
  const movable = (w: Way) =>
    w.line.length >= 2 &&
    (spanned.has(w) || (!inTunnel(w) && w.lid === undefined && w.floor === undefined && w.deck === undefined && !isBridge(w) && !telling(w) && !w.line.some((p) => portals.has(pointKey(p))))) &&
    w.line.every((p) => heightAt(...p) !== undefined);
  const boxes = ways.map((w) => grown(bounds(w.line), widthOf(w)));
  const near = boxes.length > 0 ? indexBoxes(boxes, bounds(boxes.flatMap((r): Point[] => [[r.minX, r.minY], [r.maxX, r.maxY]]))) : () => [];
  const byPoint = new Map<string, Way[]>();
  for (const w of ways) {
    for (const k of new Set(w.line.map(pointKey))) {
      push(byPoint, k, w);
    }
  }
  // the spans, the ways passing under them and those leading on from their ends; more as the solution reaches them
  const included = new Set<Way>([...spanned].filter(movable));
  for (const span of spanned) {
    for (const i of near(grown(bounds(span.line), widthOf(span) / 2 + DECK_EDGE_M))) {
      if (ways[i] !== span && movable(ways[i]) && crossingsOf(span.line, ways[i].line).length > 0) {
        included.add(ways[i]);
      }
    }
    for (const p of [span.line[0], span.line[span.line.length - 1]]) {
      (byPoint.get(pointKey(p)) ?? []).filter(movable).forEach((w) => included.add(w));
    }
  }
  const conflicts: Conflict[] = [];
  let graph = build(ways, included, spans, heightAt, byPoint, near);
  let x = solve(graph, conflicts);
  for (;;) {
    const reached = [...graph.boundary].filter(([node]) => Math.abs(x[node] - preferred(graph, node)) > ON_GROUND_M).flatMap(([, list]) => list.filter(movable));
    if (reached.length === 0) {
      break;
    }
    reached.forEach((w) => included.add(w));
    conflicts.length = 0;
    graph = build(ways, included, spans, heightAt, byPoint, near);
    x = solve(graph, conflicts);
  }
  const raised = new Set<string>();
  const cut = new Set<string>();
  for (const c of graph.crossings) {
    const moved = c.pairs.some(([up, low]) => x[up] > graph.lo[up] + ON_GROUND_M || x[low] < graph.ground[low] - ON_GROUND_M);
    if (moved) {
      (c.pairs.some(([, low]) => x[low] < graph.ground[low] - ON_GROUND_M) ? cut : raised).add(c.upper.osm);
    }
  }
  ease(graph, x);
  const added = apply(graph, x, spanned, heightAt);
  for (const piece of added) {
    if (isRoad(piece)) {
      roads.push(piece);
    } else {
      rails.push(piece);
    }
  }
  return { conflicts, raised, cut, ceiling: ceilings(graph, x) };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

function grown(box: Rect, by: number): Rect {
  return { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by };
}

/** Where two lines cross */
function crossingsOf(a: Point[], b: Point[]): Point[] {
  const found: Point[] = [];
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const hit = crossing(a[i], a[i + 1], b[j], b[j + 1], 0);
      if (hit) {
        found.push([a[i][0] + (a[i + 1][0] - a[i][0]) * hit.at, a[i][1] + (a[i + 1][1] - a[i][1]) * hit.at]);
      }
    }
  }
  return found;
}

/** A way's layer, a bridge's at least 1: one passes under another only on a lower one */
function levelOf(way: Way): number {
  return isBridge(way) ? Math.max(way.layer, 1) : way.layer;
}

function gradeOf(way: Way): number {
  return way.kind === "steps" ? STAIRS_GRADE : GRADE[userOf(way)];
}

function preferred(graph: Graph, node: number): number {
  return graph.deck[node] && Number.isFinite(graph.lo[node]) ? graph.lo[node] : Math.max(graph.ground[node], graph.lo[node]);
}

/** The graph of the included ways' points every STEP_M, and the constraints over them */
function build(ways: Way[], included: Set<Way>, spans: Span<Way>[], heightAt: HeightAt, byPoint: Map<string, Way[]>, near: (r: Rect) => number[]): Graph {
  const g: Graph = { points: [], ground: [], lo: [], hi: [], weight: [], deck: [], constraints: [], crossings: [], along: new Map(), boundary: new Map(), junctions: [], shapes: [], approaches: [] };
  const ids = new Map<string, number>();
  const node = (p: Point, key?: string) => {
    const known = key === undefined ? undefined : ids.get(key);
    if (known !== undefined) {
      return known;
    }
    g.points.push(p);
    g.ground.push(heightAt(...p) ?? 0);
    g.lo.push(-Infinity);
    g.hi.push(Infinity);
    g.weight.push(0);
    g.deck.push(false);
    if (key !== undefined) {
      ids.set(key, g.points.length - 1);
    }
    return g.points.length - 1;
  };
  const fix = (n: number, h: number) => {
    g.lo[n] = Math.max(g.lo[n], h);
    g.hi[n] = Math.min(g.hi[n], h);
  };
  // where a way passes under a span's line (not meeting it): those points are on both lines
  const passes: { upper: Way; lower: Way; at: Point }[] = [];
  const extra = new Map<Way, Point[]>();
  for (const upper of spans.flatMap((s) => s.lines).filter((w) => included.has(w))) {
    const own = new Set(upper.line.map(pointKey));
    for (const i of near(grown(bounds(upper.line), widthOf(upper) / 2 + DECK_EDGE_M))) {
      const lower = ways[i];
      if (lower === upper || !included.has(lower) || levelOf(lower) >= levelOf(upper) || lower.line.some((p) => own.has(pointKey(p)))) {
        continue;
      }
      for (const at of crossingsOf(upper.line, lower.line)) {
        passes.push({ upper, lower, at });
        push(extra, upper, at);
        push(extra, lower, at);
      }
    }
  }
  for (const way of included) {
    const nodes: number[] = [];
    const ds: number[] = [];
    let d = 0;
    way.line.forEach((p, i) => {
      if (i > 0) {
        const q = way.line[i - 1];
        const length = Math.hypot(p[0] - q[0], p[1] - q[1]);
        const steps = Math.ceil(length / STEP_M);
        const along = [...Array.from({ length: steps - 1 }, (_, k) => (length * (k + 1)) / steps), ...(extra.get(way) ?? []).filter((x) => distanceToSegment(x, q, p) < 1e-6).map((x) => Math.hypot(x[0] - q[0], x[1] - q[1]))];
        for (const t of along.filter((t) => t > 1e-6 && t < length - 1e-6).sort((x, y) => x - y)) {
          nodes.push(node([q[0] + ((p[0] - q[0]) * t) / length, q[1] + ((p[1] - q[1]) * t) / length]));
          ds.push(d + t);
        }
        d += length;
      }
      nodes.push(node(p, pointKey(p)));
      ds.push(d);
    });
    g.along.set(way, { nodes, ds });
    for (let k = 1; k < nodes.length; k++) {
      const [a, b, length] = [nodes[k - 1], nodes[k], ds[k] - ds[k - 1]];
      const weight = (widthOf(way) * length * (isRoad(way) ? 1 : TRACK_COST)) / 2;
      g.weight[a] += weight;
      g.weight[b] += weight;
    }
  }
  // the points shared with ways left out: those not moved here keep their heights there
  for (const way of included) {
    for (const p of way.line) {
      const n = ids.get(pointKey(p));
      const others = (byPoint.get(pointKey(p)) ?? []).filter((o) => !included.has(o));
      if (n === undefined || others.length === 0) {
        continue;
      }
      const held = others.flatMap((o) => heldAt(o, p, g.ground[n]));
      if (held.length > 0) {
        fix(n, Math.max(...held));
      } else {
        g.boundary.set(n, others);
      }
    }
  }
  // the spans: no lower than the line between their landings, through the heights steps tell, landing on the ground or over it
  // the spans: straight between their landings and the heights steps tell, on the upper hull of them, as steep as
  // that line; an end landing on another deck at that deck's height (those landing on the ground first), one landing
  // nowhere level with the other
  const rises = new Map<string, number>();
  const runs = spans.map((span) => ({ span, run: spanNodes(span, g) })).filter(({ run }) => run.length > 0);
  runs.sort((x, y) => Number(x.span.landings.includes(undefined)) - Number(y.span.landings.includes(undefined)));
  for (const { span, run } of runs) {
    const total = run[run.length - 1].d;
    const known = [...span.told];
    const end = (k: number, n: number) => span.landings[k] ?? (Number.isFinite(g.lo[n]) ? g.lo[n] : undefined);
    const [a0, b0] = [end(0, run[0].n), end(1, run[run.length - 1].n)];
    // an end landing nowhere is level with the nearest height along the span
    const heights = [...(a0 === undefined ? [] : [{ d: 0, h: a0 }]), ...known, ...(b0 === undefined ? [] : [{ d: total, h: b0 }])];
    const nearest = (d: number) => heights.reduce<{ d: number; h: number } | undefined>((best, x) => (!best || Math.abs(x.d - d) < Math.abs(best.d - d) || (x.d === best.d && x.h > best.h) ? x : best), undefined);
    const [a, b] = [a0 ?? nearest(0)?.h, b0 ?? nearest(total)?.h];
    const profile = a === undefined || b === undefined ? undefined : upperHull([{ d: 0, h: a }, ...known, { d: total, h: b }]);
    const curves = profile ? crests(profile) : [];
    const line = (d: number) => (profile ? rounded(profile, curves, d) : -Infinity);
    if (profile) {
      g.shapes.push({ span, nodes: run.map(({ n }) => n), profile, curves });
    }
    run.forEach(({ n, d }, k) => {
      g.deck[n] = true;
      g.lo[n] = Math.max(g.lo[n], line(d));
      if (profile && k > 0) {
        rises.set(`${run[k - 1].n},${n}`, Math.abs(line(d) - line(run[k - 1].d)));
      }
    });
    // the approaches from its landings down to where the ground stops rising steeply
    for (const approach of span.approaches) {
      const { line: way, atStart, length } = approach;
      const along = g.along.get(way);
      const end = along && along.nodes[atStart ? 0 : along.nodes.length - 1];
      if (!along || end === undefined || !Number.isFinite(g.lo[end])) {
        continue;
      }
      g.approaches.push({ approach, end, nodes: along.nodes });
      // straight from the landing down to the ground there
      const total = along.ds[along.ds.length - 1];
      const low = g.ground[closestAt(along, total, atStart, length)];
      const bound = (k: number) => g.lo[end] + ((low - g.lo[end]) * Math.min((atStart ? along.ds[k] : total - along.ds[k]) / length, 1));
      along.nodes.forEach((n, k) => {
        if ((atStart ? along.ds[k] : total - along.ds[k]) < length) {
          g.lo[n] = Math.max(g.lo[n], bound(k));
        }
      });
    }
  }
  // the ways off the decks rise over the ground only within APPROACH_REACH_M along them of a deck: past it, the deck
  // gives way rather than the ways around it
  const reach = new Map<number, number>();
  const links = new Map<number, { n: number; length: number }[]>();
  for (const { nodes, ds } of g.along.values()) {
    nodes.slice(1).forEach((n, k) => {
      push(links, nodes[k], { n, length: ds[k + 1] - ds[k] });
      push(links, n, { n: nodes[k], length: ds[k + 1] - ds[k] });
    });
  }
  const heap = new MinHeap<number>();
  for (const [n, deck] of g.deck.entries()) {
    if (deck) {
      reach.set(n, 0);
      heap.push(n, 0);
    }
  }
  for (let top = heap.pop(); top; top = heap.pop()) {
    for (const { n, length } of top.value > (reach.get(top.item) ?? Infinity) ? [] : (links.get(top.item) ?? [])) {
      const d = top.value + length;
      if (d <= APPROACH_REACH_M && d < (reach.get(n) ?? Infinity)) {
        reach.set(n, d);
        heap.push(n, d);
      }
    }
  }
  g.points.forEach((_, n) => {
    if (!reach.has(n)) {
      g.hi[n] = Math.min(g.hi[n], Math.max(g.ground[n], g.lo[n]));
    }
  });
  // the grades: no steeper than the ways' users', or than the ground they lie on there (a span's, its line)
  for (const [way, { nodes, ds }] of g.along) {
    const grade = gradeOf(way);
    for (let k = 1; k < nodes.length; k++) {
      const [a, b] = [nodes[k - 1], nodes[k]];
      const under = rises.get(`${a},${b}`) ?? rises.get(`${b},${a}`) ?? Math.abs(g.ground[a] - g.ground[b]);
      const rise = Math.max(grade * (ds[k] - ds[k - 1]), under);
      g.constraints.push({ a, b, c: rise }, { a: b, b: a, c: rise });
    }
  }
  // the crossings: a span's underside keeps the room over the ways passing under its line, across both ways' widths
  for (const { upper, lower, at } of passes) {
    const [up, low] = [g.along.get(upper), g.along.get(lower)];
    if (!up || !low) {
      continue;
    }
    const reach = widthOf(upper) / 2 + DECK_EDGE_M + widthOf(lower) / 2;
    const within = (n: number, line: Point[]) => Math.hypot(g.points[n][0] - at[0], g.points[n][1] - at[1]) <= 2 * reach && nearestOnLine(line, g.points[n]).distance <= reach;
    const pairs: [number, number][] = [
      ...low.nodes.filter((n) => within(n, upper.line)).map((n): [number, number] => [closest(g, up.nodes, g.points[n]), n]),
      ...up.nodes.filter((n) => within(n, lower.line)).map((n): [number, number] => [n, closest(g, low.nodes, g.points[n])]),
    ];
    const told = lower.clearance ?? upper.roomUnder;
    g.crossings.push({ upper, lower, at, room: told ?? MIN_CLEARANCE_M[userOf(lower)], told: told !== undefined, pairs });
  }
  // the junctions of ways of different users (three or more of their arms meeting), neither on a deck nor under one
  const underDeck = new Set(g.crossings.flatMap((c) => c.pairs.flat()));
  for (const [key, n] of ids) {
    const meeting = byPoint.get(key) ?? [];
    const arms = meeting.reduce((sum, w) => sum + armsAt(w.line, key), 0);
    if (arms >= 3 && new Set(meeting.map(userOf)).size > 1 && !g.deck[n] && !underDeck.has(n)) {
      g.junctions.push(n);
      g.lo[n] = Math.max(g.lo[n], g.ground[n]);
    }
  }
  return g;
}

/** How many of a line's arms meet at a point: two through it, one at an end, none off it */
function armsAt(line: Point[], key: string): number {
  const closed = line.length > 2 && pointKey(line[0]) === pointKey(line[line.length - 1]);
  return line.reduce((sum, p, i) => (pointKey(p) !== key || (closed && i === line.length - 1) ? sum : sum + (closed || (i > 0 && i < line.length - 1) ? 2 : 1)), 0);
}

/**
 * The heights a way left as it is holds at one of its points: its deck's or floor's; a tunnel's at its
 * portals, its floor's or the ground's there (over a cut tunnel's lid, a way meeting it is held by nothing)
 */
function heldAt(way: Way, p: Point, ground: number): number[] {
  const i = way.line.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
  if (i < 0) {
    return [];
  }
  if (inTunnel(way) || way.lid !== undefined) {
    return i === 0 || i === way.line.length - 1 ? [way.floor?.[i] ?? ground] : [];
  }
  const heights = way.floor ?? way.deck;
  return heights ? [heights[i]] : [];
}

/** A span's nodes in order along it, with their distances */
function spanNodes(span: Span<Way>, g: Graph): { n: number; d: number }[] {
  const run: { n: number; d: number }[] = [];
  let at = span.points[0];
  let offset = 0;
  for (const line of span.lines) {
    const along = g.along.get(line);
    if (!along) {
      return [];
    }
    const forward = line.line[0][0] === at[0] && line.line[0][1] === at[1];
    const total = along.ds[along.ds.length - 1];
    const order = along.nodes.map((n, k) => ({ n, d: forward ? along.ds[k] : total - along.ds[k] }));
    if (!forward) {
      order.reverse();
    }
    run.push(...order.slice(run.length > 0 ? 1 : 0).map(({ n, d }) => ({ n, d: offset + d })));
    offset += total;
    at = forward ? line.line[line.line.length - 1] : line.line[0];
  }
  return run;
}

/** The node of a way's line `d` meters from the end it starts at */
function closestAt(along: { nodes: number[]; ds: number[] }, total: number, atStart: boolean, d: number): number {
  let best = along.nodes[0];
  let off = Infinity;
  along.nodes.forEach((n, k) => {
    const x = Math.abs((atStart ? along.ds[k] : total - along.ds[k]) - d);
    if (x < off) {
      [best, off] = [n, x];
    }
  });
  return best;
}

function closest(g: Graph, nodes: number[], p: Point): number {
  let best = nodes[0];
  let distance = Infinity;
  for (const n of nodes) {
    const d = Math.hypot(g.points[n][0] - p[0], g.points[n][1] - p[1]);
    if (d < distance) {
      [best, distance] = [n, d];
    }
  }
  return best;
}

/** The crossings' constraints as they stand, with the ways keeping to the ground under the room OSM tells */
function crossingConstraints(g: Graph): { constraints: Constraint[]; pinned: number[] } {
  const constraints: Constraint[] = [];
  const pinned: number[] = [];
  for (const c of g.crossings) {
    for (const [up, low] of c.pairs) {
      constraints.push({ a: low, b: up, c: -(c.room + DECK_THICKNESS_M) });
      if (c.told) {
        pinned.push(low);
      }
    }
  }
  return { constraints, pinned };
}

/**
 * Propagates the constraints from heights x: down (each the least its bounds over the others allow) or up; where they
 * go round a loop that cannot hold, the points on it instead
 */
function propagate(x: number[], constraints: Constraint[], down: boolean): number[] | { loop: number[] } {
  const h = [...x];
  const from = new Map<number, Constraint[]>();
  for (const c of constraints) {
    const k = down ? c.b : c.a;
    push(from, k, c);
  }
  const queue = h.map((_, i) => i);
  const queued = h.map(() => true);
  const changes = h.map(() => 0);
  for (let next = 0; next < queue.length; next++) {
    const k = queue[next];
    queued[k] = false;
    for (const c of from.get(k) ?? []) {
      const [target, value] = down ? [c.a, h[c.b] + c.c] : [c.b, h[c.a] - c.c];
      if (down ? value < h[target] - 1e-9 : value > h[target] + 1e-9) {
        h[target] = value;
        if (++changes[target] > LOOP_CHANGES) {
          return { loop: changes.flatMap((n, i) => (n > LOOP_CHANGES / 2 ? [i] : [])) };
        }
        if (!queued[target]) {
          queued[target] = true;
          queue.push(target);
        }
      }
    }
  }
  return h;
}

/** The heights: the bounds, relaxed where they conflict, and within them the preferred side for each group of points */
function solve(g: Graph, conflicts: Conflict[]): number[] {
  reachable(g, conflicts);
  let lo: number[] = [];
  let hi: number[] = [];
  for (let round = 0; ; round++) {
    const { constraints, pinned } = crossingConstraints(g);
    const all = [...g.constraints, ...constraints];
    const start = [...g.lo];
    const top = [...g.hi];
    for (const n of pinned) {
      start[n] = Math.max(start[n], g.ground[n]);
      top[n] = Math.min(top[n], g.ground[n]);
    }
    const low = propagate(start, all, false);
    const high = propagate(top, all, true);
    const bad = Array.isArray(low) && Array.isArray(high) ? g.points.map((_, i) => i).filter((i) => low[i] > high[i] + 1e-6) : [...("loop" in low ? low.loop : []), ...("loop" in high ? high.loop : [])];
    if (Array.isArray(low) && Array.isArray(high) && bad.length === 0) {
      [lo, hi] = [low, high];
      break;
    }
    if (!relax(g, new Set(bad), conflicts) || round > g.crossings.length * 3) {
      // nothing left to give way: the bounds of the points in conflict go
      for (const i of bad) {
        g.lo[i] = -Infinity;
        g.hi[i] = Infinity;
      }
      conflicts.push({ at: g.points[bad[0]], what: "heights that cannot all hold, left to the grades" });
    }
  }
  const prefer = g.points.map((_, i) => (g.deck[i] && Number.isFinite(lo[i]) ? lo[i] : Math.max(g.ground[i], g.lo[i])));
  const { constraints } = crossingConstraints(g);
  const all = [...g.constraints, ...constraints];
  // the bounds hold, so these go round no loop
  const solution = (h: number[] | { loop: number[] }, bound: number[]) => (Array.isArray(h) ? h : bound);
  const down = solution(propagate(prefer.map((p, i) => Math.min(hi[i], Math.max(lo[i], p))), all, true), hi);
  // raising as far as the ways need, which past the bounds is no solution: a raise reaches only so far
  const up = solution(propagate(prefer.map((p, i) => Math.max(lo[i], p)), all, false), lo);
  // the groups of points the two solutions move, each taking the one that moves less
  const moved = (i: number) => Math.abs(down[i] - prefer[i]) > ON_GROUND_M || Math.abs(up[i] - prefer[i]) > ON_GROUND_M;
  const parent = g.points.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (const c of all) {
    if (moved(c.a) && moved(c.b)) {
      parent[root(c.a)] = root(c.b);
    }
  }
  const cost = new Map<number, [number, number]>();
  g.points.forEach((_, i) => {
    if (moved(i)) {
      const [d, u] = cost.get(root(i)) ?? [0, 0];
      const moves = (x: number) => g.weight[i] * Math.abs(x - prefer[i]) * (x > prefer[i] ? RAISE_COST : 1);
      cost.set(root(i), [d + moves(down[i]), u + (up[i] > hi[i] + 1e-6 ? Infinity : moves(up[i]))]);
    }
  });
  return g.points.map((_, i) => {
    const [d, u] = cost.get(root(i)) ?? [0, 0];
    return u < d ? up[i] : down[i];
  });
}

/**
 * The rooms the ways' grades can give at all: where a way under a deck meets it along the ways (a ramp down from the
 * deck to the way under it) sooner than its grades rise the room, the room is what they rise, down to its users' least,
 * and the crossing goes where not even that
 */
function reachable(g: Graph, conflicts: Conflict[]): void {
  const from = new Map<number, Constraint[]>();
  for (const c of g.constraints) {
    push(from, c.b, c);
  }
  // how much higher than `low` its grades let `up` be, if less than `limit`
  const rise = (low: number, up: number, limit: number) => {
    const best = new Map<number, number>([[low, 0]]);
    const heap = new MinHeap<number>();
    heap.push(low, 0);
    for (let top = heap.pop(); top; top = heap.pop()) {
      if (top.item === up) {
        return top.value;
      }
      if (top.value > (best.get(top.item) ?? Infinity)) {
        continue;
      }
      for (const c of from.get(top.item) ?? []) {
        const d = top.value + c.c;
        if (d < limit && d < (best.get(c.a) ?? Infinity)) {
          best.set(c.a, d);
          heap.push(c.a, d);
        }
      }
    }
    return Infinity;
  };
  // how low the junctions let each point go, at the grades from them; the decks as the data lays them
  const start = g.points.map((): number => -Infinity);
  g.junctions.forEach((n) => (start[n] = g.ground[n]));
  const fromJunctions = propagate(start, g.constraints, false);
  const lowest = Array.isArray(fromJunctions) ? fromJunctions : start;
  for (const c of [...g.crossings]) {
    const rising = Math.min(...c.pairs.map(([up, low]) => rise(low, up, c.room + DECK_THICKNESS_M))) - DECK_THICKNESS_M;
    const cutting = c.told ? Infinity : Math.min(...c.pairs.map(([up, low]) => g.lo[up] - lowest[low])) - DECK_THICKNESS_M;
    const least = Math.min(rising, cutting);
    if (least >= c.room) {
      continue;
    }
    const why = rising <= cutting ? "as far as the ways between them rise" : "as deep as its cut goes short of the junctions";
    if (least >= LEAST_CLEARANCE_M[userOf(c.lower)]) {
      c.room = least;
      conflicts.push({ at: c.at, what: `${c.lower.osm} under ${c.upper.osm} keeps ${least.toFixed(1)} m, ${why}` });
    } else {
      g.crossings.splice(g.crossings.indexOf(c), 1);
      conflicts.push({ at: c.at, what: `${c.lower.osm} under ${c.upper.osm} keeps no room: ${Math.max(least, 0).toFixed(1)} m, ${why}` });
    }
  }
}

/**
 * Eases the cuts' ramps out of their bottoms (EASE_M), deepening them a little and reaching on further, at the points
 * of a way no other way shares (where ways meet, at the junctions and at its ends, its heights stay as solved, reached at its grade)
 */
function ease(g: Graph, x: number[]): void {
  const junctions = new Set(g.junctions);
  const shared = new Map<number, number>();
  for (const { nodes } of g.along.values()) {
    for (const n of new Set(nodes)) {
      shared.set(n, (shared.get(n) ?? 0) + 1);
    }
  }
  for (const [way, { nodes, ds }] of g.along) {
    const grade = gradeOf(way);
    const below = (k: number) => x[nodes[k]] < g.ground[nodes[k]] - ON_GROUND_M;
    const bottoms = nodes.map((_, k) => k).filter((k) => below(k) && (k === 0 || x[nodes[k - 1]] >= x[nodes[k]]) && (k === nodes.length - 1 || x[nodes[k + 1]] >= x[nodes[k]]));
    if (bottoms.length === 0) {
      continue;
    }
    const eased = grade / (2 * EASE_M);
    const rise = (d: number) => (d < eased ? EASE_M * d * d : EASE_M * eased * eased + grade * (d - eased));
    // the points that stay as solved: those other ways share, the junctions and the way's ends; the ramps still reach
    // them at the grade, and ease out of the bottoms between them
    const held = nodes.map((_, k) => k).filter((k) => k === 0 || k === nodes.length - 1 || (shared.get(nodes[k]) ?? 0) > 1 || junctions.has(nodes[k]));
    nodes.forEach((n, k) => {
      if (held.includes(k) || x[n] > g.ground[n] + ON_GROUND_M) {
        return;
      }
      const reach = Math.max(...held.map((h) => x[nodes[h]] - grade * Math.abs(ds[k] - ds[h])));
      // the bottoms on this side of the held points around it
      const between = bottoms.filter((b) => !held.some((h) => (h - b) * (h - k) < 0));
      const floor = Math.max(reach, Math.min(...between.map((b) => x[nodes[b]] + rise(Math.abs(ds[k] - ds[b])))));
      if (floor < g.ground[n] - ON_GROUND_M) {
        x[n] = Math.min(x[n], floor);
      }
    });
  }
}

/** Gives way where the bounds conflict: of the crossings reaching the points in conflict, the softest. Whether one did */
function relax(g: Graph, bad: Set<number>, conflicts: Conflict[]): boolean {
  // the points in conflict and those the constraints join them to
  const region = new Set(bad);
  const { constraints } = crossingConstraints(g);
  const links = new Map<number, number[]>();
  for (const { a, b } of [...g.constraints, ...constraints]) {
    push(links, a, b);
  }
  const todo = [...bad];
  for (let k = todo.pop(); k !== undefined; k = todo.pop()) {
    for (const next of links.get(k) ?? []) {
      if (!region.has(next)) {
        region.add(next);
        todo.push(next);
      }
    }
  }
  const reaching = g.crossings.filter((c) => c.pairs.some(([up, low]) => region.has(up) || region.has(low)));
  const told = reaching.find((c) => c.told);
  if (told) {
    told.told = false;
    conflicts.push({ at: told.at, what: `${told.lower.osm} under ${told.upper.osm} cannot keep to the ground under the room OSM tells` });
    return true;
  }
  const roomy = reaching.find((c) => c.room > LEAST_CLEARANCE_M[userOf(c.lower)]);
  if (roomy) {
    roomy.room = LEAST_CLEARANCE_M[userOf(roomy.lower)];
    conflicts.push({ at: roomy.at, what: `${roomy.lower.osm} under ${roomy.upper.osm} keeps only its users' least room` });
    return true;
  }
  const any = reaching[0];
  if (any) {
    g.crossings.splice(g.crossings.indexOf(any), 1);
    conflicts.push({ at: any.at, what: `${any.lower.osm} under ${any.upper.osm} keeps no room` });
    return true;
  }
  return false;
}

/** Sets the heights on the ways: the spans' decks, and the stretches of the others off the ground split off as approaches and cuts */
function apply(g: Graph, x: number[], spanned: Set<Way>, heightAt: HeightAt): Way[] {
  const added: Way[] = [];
  // the spans and approaches the solution leaves on the data's lines keep those lines' points
  const asGiven = (nodes: number[]) => nodes.every((n) => Math.abs(x[n] - Math.max(g.lo[n], g.deck[n] ? -Infinity : g.ground[n])) < 1e-6);
  const done = new Set<Way>();
  for (const { span, nodes, profile, curves } of g.shapes) {
    if (asGiven(nodes)) {
      layDeck(span.lines, span.points[0], profile, curves);
      span.lines.forEach((l) => done.add(l));
    }
  }
  // every approach of a line, a line between two spans one at each end
  const approaches = new Map<Way, Graph["approaches"]>();
  g.approaches.forEach((a) => push(approaches, a.approach.line, a));
  for (const [line, list] of approaches) {
    if (!done.has(line) && list.every(({ nodes }) => asGiven(nodes)) && !g.crossings.some((c) => c.lower === line)) {
      list.forEach(({ approach, end }) => raiseApproach(added, approach, x[end], heightAt));
      done.add(line);
    }
  }
  const roomAt = new Map<number, number>();
  for (const c of g.crossings) {
    for (const [up, low] of c.pairs) {
      roomAt.set(low, Math.min(roomAt.get(low) ?? Infinity, x[up] - DECK_THICKNESS_M - x[low]));
    }
  }
  for (const [way, { nodes, ds }] of g.along) {
    if (done.has(way)) {
      continue;
    }
    if (spanned.has(way)) {
      const kept = simplified(nodes.map((_, k) => k), (k) => ds[k], (k) => x[nodes[k]], (k) => isPoint(way, g.points[nodes[k]]));
      way.line = kept.map((k) => g.points[nodes[k]]);
      way.deck = kept.map((k) => round(x[nodes[k]]));
      continue;
    }
    const side = nodes.map((n) => (x[n] > g.ground[n] + ON_GROUND_M ? 1 : x[n] < g.ground[n] - ON_GROUND_M ? -1 : 0));
    if (side.every((s) => s === 0)) {
      continue;
    }
    // runs of one side, each sharing a point with the next: the ground's last or first point next to a stretch off it
    const runs: { from: number; to: number; side: number }[] = [];
    side.forEach((s, k) => {
      const last = runs[runs.length - 1];
      if (last && last.side === s) {
        last.to = k;
      } else if (last) {
        const shared = last.side === 0 ? k - 1 : k;
        last.to = shared;
        runs.push({ from: shared, to: k, side: s });
      } else {
        runs.push({ from: k, to: k, side: s });
      }
    });
    const pieces = runs
      .filter((r) => r.to > r.from)
      .map(({ from, to, side: s }) => {
        const range = nodes.map((_, k) => k).filter((k) => k >= from && k <= to);
        const kept = s === 0 ? range.filter((k) => k === from || k === to || isPoint(way, g.points[nodes[k]])) : simplified(range, (k) => ds[k], (k) => x[nodes[k]], (k) => isPoint(way, g.points[nodes[k]]));
        const line = kept.map((k) => g.points[nodes[k]]);
        const heights = kept.map((k) => round(s === 0 ? g.ground[nodes[k]] : x[nodes[k]]));
        const room = Math.min(...range.map((k) => roomAt.get(nodes[k]) ?? Infinity));
        return { line, heights, side: s, room };
      });
    const [head, ...rest] = pieces;
    const fill = (target: Way, piece: (typeof pieces)[number]) => {
      target.line = piece.line;
      if (piece.side > 0) {
        target.deck = piece.heights;
      } else if (piece.side < 0) {
        target.floor = piece.heights;
        if (isRoad(target) && Number.isFinite(piece.room)) {
          target.room = Math.round(piece.room * 10) / 10;
        }
      }
    };
    for (const piece of rest) {
      const copy = { ...way };
      delete copy.deck;
      delete copy.floor;
      fill(copy, piece);
      added.push(copy);
    }
    fill(way, head);
  }
  return added;
}

function isPoint(way: Way, p: Point): boolean {
  return way.line.some((q) => q[0] === p[0] && q[1] === p[1]);
}

function round(h: number): number {
  return Math.round(h * 100) / 100;
}

/** The highest each railway's surface may be under the decks over it */
function ceilings(g: Graph, x: number[]): (p: Point, layer: number) => number | undefined {
  const found: { p: Point; ceiling: number }[] = [];
  for (const c of g.crossings) {
    if (!isRoad(c.lower)) {
      for (const [up, low] of c.pairs) {
        found.push({ p: g.points[low], ceiling: x[up] - DECK_THICKNESS_M - Math.min(c.room, LEAST_CLEARANCE_M[userOf(c.lower)]) });
      }
    }
  }
  if (found.length === 0) {
    return () => undefined;
  }
  const boxes = found.map(({ p }) => grown(bounds([p]), STEP_M));
  const near = indexBoxes(boxes, bounds(boxes.flatMap((r): Point[] => [[r.minX, r.minY], [r.maxX, r.maxY]])));
  return ([e, n]) => {
    const hits = near({ minX: e, minY: n, maxX: e, maxY: n })
      .filter((i) => Math.hypot(found[i].p[0] - e, found[i].p[1] - n) <= STEP_M)
      .map((i) => found[i].ceiling);
    return hits.length > 0 ? Math.min(...hits) : undefined;
  };
}

/**
 * Of indices in order along a line (at x), the first, the last, those that must stay, and between them those that
 * keep y within TOLERANCE_M of the straight lines between the ones kept (Douglas-Peucker)
 */
function simplified(indices: number[], x: (i: number) => number, y: (i: number) => number, must: (i: number) => boolean): number[] {
  const keep = new Set<number>([0, indices.length - 1]);
  const spans: [number, number][] = [];
  let start = 0;
  for (let k = 1; k < indices.length; k++) {
    if (k === indices.length - 1 || must(indices[k])) {
      keep.add(k);
      spans.push([start, k]);
      start = k;
    }
  }
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [s, e] = span;
    const [xs, xe, ys, ye] = [x(indices[s]), x(indices[e]), y(indices[s]), y(indices[e])];
    let worst = -1;
    let most = TOLERANCE_M;
    for (let k = s + 1; k < e; k++) {
      const off = Math.abs(y(indices[k]) - (ys + ((ye - ys) * (x(indices[k]) - xs)) / (xe - xs || 1)));
      if (off > most) {
        [most, worst] = [off, k];
      }
    }
    if (worst >= 0) {
      keep.add(worst);
      spans.push([s, worst], [worst, e]);
    }
  }
  return indices.filter((_, k) => keep.has(k));
}

/**
 * A tunnel's floor known at a point (m), from a plan or a survey rather than from the ground over it: the height of
 * its way's surface there
 */
export interface KnownFloor {
  p: Point;
  floor: number;
  /**
   * The tunnel's name=*, or for a tunnel without one its way's OSM element (w123): only its ways' points are looked at,
   * so that another tunnel passing nearer does not take it, and between two known floors of one name the floor runs
   * straight along its ways
   */
  name?: string;
}

/** A floor's bound missed (the bounds' costs by priority, heights.ts): on which way, where most and by how much (m) */
export interface FloorConflict {
  way: string;
  bound: "known" | "grade" | "bend" | "hall" | "room" | "portal" | "cover";
  at: Point;
  by: number;
}

/** A bound on a sum of floors (their points' keys and factors), missed at its cost a meter, told at k */
interface FloorBound {
  cost: number;
  bound: FloorConflict["bound"];
  k: string;
  terms: [string, number][];
  lower: number;
  upper: number;
}

/**
 * Solves the floors of the bored tunnels (tunnels.ts' network) with lp, as high as their bounds let them and no higher
 * than they hang between their portals, and under the decks over them (deckOver: the deck over a point, over a way on
 * a layer, as the decks will be set). Under a bridge (`underBridge`) the floor is not kept under the elevation model,
 * which has no ground there. Returns how many tunnels got floors, how many of the known floors were on a tunnel, the
 * ways of the tunnels going down from a portal in a building under it (a ramp into a basement and the ways on from
 * it; see `openPortals`), and the bounds missed.
 */
export function solveFloors(
  features: MapFeatures,
  network: TunnelNetwork,
  lp: SolveLp,
  underBridge: (p: Point) => boolean = () => false,
  known: readonly KnownFloor[] = [],
  deckOver?: (p: Point, layer: number) => { deck: number } | undefined,
): { floors: number; known: number; basements: Road[]; conflicts: FloorConflict[] } {
  const { tunnels, nodes, through, heightAt } = network;
  const { beside, under } = besides(tunnels, nodes, through);
  // the tunnels that touch a portal in a building go down into a basement under it
  const groups = touching(network, [...beside, ...under]);
  const basements = groups.filter(({ keys }) => keys.some((k) => nodes.get(k)?.inBuilding)).flatMap(({ ways }) => ways.filter(isRoad));
  const at = (cost: number, bound: FloorConflict["bound"], lower: boolean) => ([k, v]: [string, number]): FloorBound =>
    ({ cost, bound, k, terms: [[k, 1]], lower: lower ? v : -Infinity, upper: lower ? Infinity : v });
  const bounds = [
    ...[
      ...underWays(features, tunnels, nodes, heightAt, underBridge),
      ...underDecks([...features.roads, ...features.rails], network, deckOver),
      ...underFootings(features.buildings, network, new Set(basements)),
    ].map(at(ROOM_COST, "room", false)),
    ...under.map(([low, high]): FloorBound => ({ cost: ROOM_COST, bound: "room", k: low, terms: [[low, 1], [high, -1]], lower: -Infinity, upper: -(nodes.get(low)?.depth ?? 0) })),
    ...[...covers(features, network, underBridge), ...hang(nodes)].map(at(COVER_COST, "cover", false)),
  ];
  nodes.forEach((node) => (node.floor = node.portal ?? Infinity));
  const { count: knownAt, straight } = holdKnown(nodes, through, known);
  bounds.push(...[...straight].map(([k, { from, to, at }]): FloorBound => ({ cost: ROOM_COST, bound: "known", k, terms: [[k, 1], [from, at - 1], [to, -at]], lower: 0, upper: 0 })));
  bounds.push(...[...nodes].filter(([, node]) => node.portal !== undefined && !node.known).map(([k, node]): [string, number] => [k, node.floor]).map(at(PORTAL_COST, "portal", true)));
  // a known floor keeps its own, in a hall too, where the other has its own
  bounds.push(...beside.filter(([p, q]) => p !== q && !(nodes.get(p)?.known && nodes.get(q)?.known)).map(([p, q]): FloorBound => ({ cost: HARD_COST, bound: "hall", k: p, terms: [[p, 1], [q, -1]], lower: 0, upper: 0 })));
  const { floors, conflicts } = optimize(network, groups, bounds, lp);
  for (const [k, node] of nodes) {
    node.floor = floors.get(k) ?? Infinity;
  }
  const floored = tunnels.filter((way) => way.line.every((p) => Number.isFinite(nodes.get(pointKey(p))?.floor)));
  floored.forEach((way) => (way.floor = way.line.map((p) => nodes.get(pointKey(p))?.floor ?? Infinity)));
  return { floors: floored.length, known: knownAt, basements, conflicts };
}

/**
 * The floors at the least cost of the bounds they miss (FloorBounds, by the priorities' costs), one linear program for
 * each group of tunnels that meet, share a hall or cross: a floor no steeper than TUNNEL_GRADE between a way's points,
 * bending no more than MAX_BEND_M from the line between its heights BEND_SPAN_M before and after along a way (on a
 * curve as gentle near its ends), and a car park's no lower than its level. A group with no bound gets no floors.
 */
function optimize(network: TunnelNetwork, groups: { keys: string[]; ways: Way[] }[], bounds: FloorBound[], lp: SolveLp): { floors: Map<string, number>; conflicts: FloorConflict[] } {
  const { nodes, through } = network;
  const floors = new Map<string, number>();
  const missed = new Map<string, FloorConflict>();
  for (const { keys, ways } of groups) {
    const index = new Map(keys.map((k, i) => [k, i]));
    const of = (k: string) => index.get(k) ?? -1;
    const program: LinearProgram = { cost: [], lower: [], upper: [], rows: [] };
    const column = (cost: number, lower: number, upper: number) => {
      program.lower.push(lower);
      program.upper.push(upper);
      return program.cost.push(cost) - 1;
    };
    keys.forEach((k) => {
      const node = nodes.get(k);
      const f = node?.known ? node.floor : undefined;
      column(f === undefined ? -SHALLOW_COST : 0, f ?? node?.level ?? -Infinity, node?.known || node?.portal !== undefined ? (node?.floor ?? Infinity) : Infinity);
    });
    const slacks: { column: number; k: string; bound: FloorConflict["bound"] }[] = [];
    // lower <= the terms' sum <= upper, missed by the slack's value at its cost
    const soft = ({ cost, bound, k, terms, lower, upper }: FloorBound) => {
      if (lower === -Infinity && upper === Infinity) {
        return;
      }
      const slack = column(cost, 0, Infinity);
      slacks.push({ column: slack, k, bound });
      const sum = new Map<number, number>();
      terms.forEach(([q, v]) => sum.set(of(q), (sum.get(of(q)) ?? 0) + v));
      if (upper < Infinity) {
        program.rows.push({ terms: new Map([...sum, [slack, -1]]), lower: -Infinity, upper });
      }
      if (lower > -Infinity) {
        program.rows.push({ terms: new Map([...sum, [slack, 1]]), lower, upper: Infinity });
      }
    };
    const grades = keys.flatMap((k) =>
      (nodes.get(k)?.next ?? []).filter(({ key }) => k < key).map(({ key, length }): FloorBound => ({ cost: HARD_COST, bound: "grade", k, terms: [[k, 1], [key, -1]], lower: -TUNNEL_GRADE * length, upper: TUNNEL_GRADE * length })),
    );
    const bent = ways.flatMap((way) => bends(way.line).map(({ k, terms, allowed }): FloorBound => ({ cost: HARD_COST, bound: "bend", k, terms, lower: -allowed, upper: allowed })));
    [...grades, ...bent, ...bounds.filter(({ k }) => index.has(k))].forEach(soft);
    // a group of tunnels with no bound gets no floors
    const x = lp(program);
    if (!x) {
      continue;
    }
    keys.forEach((k, i) => floors.set(k, x[i]));
    // the most each way misses each bound by
    for (const { column: c, k, bound } of slacks.filter(({ column: c }) => x[c] >= RESOLUTION_M / 2)) {
      const way = through.get(k)?.[0]?.osm ?? k;
      if (x[c] > (missed.get(`${way} ${bound}`)?.by ?? 0)) {
        missed.set(`${way} ${bound}`, { way, bound, at: nodes.get(k)?.p ?? [0, 0], by: x[c] });
      }
    }
  }
  return { floors, conflicts: [...missed.values()] };
}

/**
 * A line's bends: at each point its floor less the line between its neighbours' floors, as its key and the terms, and
 * how far that may be either way: as far as a curve bending MAX_BEND_M over BEND_SPAN_M either way does
 */
function bends(line: Point[]): { k: string; terms: [string, number][]; allowed: number }[] {
  const keys = line.map(pointKey);
  const length = (i: number) => Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
  return keys.slice(1, -1).flatMap((k, i) => {
    const [before, after] = [length(i), length(i + 1)];
    const terms: [string, number][] = [[k, 1], [keys[i], -after / (before + after)], [keys[i + 2], -before / (before + after)]];
    return before > 0 && after > 0 ? [{ k, terms, allowed: (MAX_BEND_M * before * after) / BEND_SPAN_M ** 2 }] : [];
  });
}

/**
 * Tunnels whose rooms overlap: each point of one has a point of the other beside it, added to its line where it has
 * none (not past its end: a way going on from another's end is not beside it), in one hall only the first way's. Returned by their keys: those of tunnels
 * of one layer (and storey, where OSM tells), in one hall, which share a floor, and those under a tunnel of a higher
 * layer with the point of it beside them, which keep their room and roof under its floor.
 */
function besides(tunnels: Way[], nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): { beside: [string, string][]; under: [string, string][] } {
  const beside: [string, string][] = [];
  const under: [string, string][] = [];
  const rooms = tunnels.map((way) => ({ way, half: widthOf(way) / 2 + ROOM_SIDE_M, box: bounds(way.line), points: [...way.line] }));
  const branches = branchesAt(tunnels, nodes, through);
  for (const [i, a] of rooms.entries()) {
    for (const [j, b] of rooms.entries()) {
      const reach = a.half + b.half;
      // in a hall, the points of one way on the other only, a branch's on the way it leaves: both ways, a point's and
      // its partner's would cross
      const branch = branches.get(a.way)?.has(b.way);
      const first = branch || (!branches.get(b.way)?.has(a.way) && i < j);
      if (a === b || (a.way.layer === b.way.layer && !first) || a.box.minX > b.box.maxX + reach || a.box.maxX < b.box.minX - reach || a.box.minY > b.box.maxY + reach || a.box.maxY < b.box.minY - reach) {
        continue;
      }
      const edges = branch ? hallEdges(a.way, b.way, reach, nodes, through) : [];
      for (const p of [...a.points, ...edges]) {
        const q = through.get(pointKey(p))?.includes(b.way) ? undefined : besideOn(b.way, p, reach, nodes, through);
        const [kp, kq] = [pointKey(p), q && pointKey(q)];
        if (kq === undefined) {
          continue;
        }
        // ways on storeys apart (level=*, where OSM tells) are no hall
        const [sp, sq] = [nodes.get(kp)?.storeys, nodes.get(kq)?.storeys];
        if (a.way.layer === b.way.layer && (!sp || !sq || sp.some((x) => sq.includes(x)))) {
          beside.push([kp, kq]);
        } else if (a.way.layer !== b.way.layer) {
          under.push(a.way.layer < b.way.layer ? [kp, kq] : [kq, kp]);
        }
      }
    }
  }
  return { beside, under };
}

/**
 * The ways each tunnel branches off at a junction of one layer: the ways running through it (on from it both ways), or
 * where none does, the two going on from it the straightest, host the others
 */
function branchesAt(tunnels: Way[], nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): Map<Way, Set<Way>> {
  const branches = new Map<Way, Set<Way>>();
  for (const [k, node] of nodes) {
    const ways = (through.get(k) ?? []).filter((w) => tunnels.includes(w));
    if (node.next.length < 3 || ways.length < 2) {
      continue;
    }
    // the way out of the junction along each way, and whether it goes on past it
    const out = ways.map((way) => {
      const i = way.line.findIndex((p) => pointKey(p) === k);
      const q = way.line[i === 0 ? 1 : i - 1];
      const length = Math.hypot(q[0] - node.p[0], q[1] - node.p[1]) || 1;
      return { way, on: i > 0 && i < way.line.length - 1, d: [(q[0] - node.p[0]) / length, (q[1] - node.p[1]) / length] };
    });
    const runs = out.filter((o) => o.on);
    const straightest = out.flatMap((a, i) => out.slice(i + 1).map((b) => ({ pair: [a, b], turn: a.d[0] * b.d[0] + a.d[1] * b.d[1] }))).sort((x, y) => x.turn - y.turn)[0]?.pair ?? [];
    const hosts = runs.length > 0 ? runs : straightest;
    for (const { way } of out.filter((o) => !hosts.includes(o))) {
      const of = branches.get(way) ?? new Set<Way>();
      hosts.filter((h) => h.way.layer === way.layer).forEach((h) => of.add(h.way));
      branches.set(way, of);
    }
  }
  return branches;
}

/** The points of a's line, added to it, where it leaves b's room (within reach of b's line): their hall's edges */
function hallEdges(a: Way, b: Way, reach: number, nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): Point[] {
  const inside = (x: Point) => nearestOnLine(b.line, x).distance < reach;
  const line = [...a.line];
  const edges: Point[] = [];
  for (const [k, p] of line.slice(0, -1).entries()) {
    const q = line[k + 1];
    const at = (t: number): Point => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    // halved until within the resolution
    let [into, out] = inside(p) ? [0, 1] : [1, 0];
    while (inside(p) !== inside(q) && Math.abs(out - into) * Math.hypot(q[0] - p[0], q[1] - p[1]) > RESOLUTION_M) {
      const middle = (into + out) / 2;
      [into, out] = inside(at(middle)) ? [middle, out] : [into, middle];
    }
    // not past b's end: a way going on from it is not beside it
    const beside = inside(p) !== inside(q) && besideOn(b, at(into), reach, nodes, through, false) !== undefined;
    const edge = beside ? besideOn(a, at(into), Infinity, nodes, through) : undefined;
    edges.push(...(edge ? [edge] : []));
  }
  return edges;
}

/** The tunnels' points and ways in groups that touch: meeting, beside each other or one over the other */
function touching(network: TunnelNetwork, pairs: [string, string][]): { keys: string[]; ways: Way[] }[] {
  const links = new Map([...network.nodes].map(([k, node]) => [k, node.next.map((n) => n.key)]));
  for (const [p, q] of pairs) {
    push(links, p, q);
    push(links, q, p);
  }
  const groupOf = new Map<string, { keys: string[]; ways: Way[] }>();
  for (const start of network.nodes.keys()) {
    const group: { keys: string[]; ways: Way[] } = { keys: [], ways: [] };
    const queue = [start];
    for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
      if (!groupOf.has(k)) {
        groupOf.set(k, group);
        group.keys.push(k);
        queue.push(...(links.get(k) ?? []));
      }
    }
  }
  network.tunnels.forEach((way) => groupOf.get(pointKey(way.line[0]))?.ways.push(way));
  return [...new Set(groupOf.values())];
}

/**
 * The point of a tunnel's line beside p within reach, not past its ends: its own within a step of RESOLUTION_M, the
 * tiles' resolution (or the nearer where another tunnel has one there), else one added to it and to the network (unless
 * not `add`)
 */
function besideOn(way: Way, p: Point, reach: number, nodes: Map<string, TunnelNode>, through: Map<string, Way[]>, add = true): Point | undefined {
  const line = way.line;
  const { point, distance, segment } = nearestOnLine(line, p);
  const [a, c] = [line[segment], line[segment + 1]];
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const along = length > 0 ? ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / length : 0;
  const past = (segment === 0 && -along > PAST_END_M) || (segment === line.length - 2 && along - length > PAST_END_M);
  if (distance >= reach || past || !add) {
    return distance >= reach || past ? undefined : point;
  }
  const [na, nc] = [nodes.get(pointKey(a)), nodes.get(pointKey(c))];
  const off = (q: Point) => Math.hypot(q[0] - point[0], q[1] - point[1]);
  // another tunnel's point there (one crossing over or under) is not this one's
  // a step of the resolution apart or less, they are one: as two, the tiles' heights rounded at each would step
  const near = (q: Point) => Math.round(off(q) / RESOLUTION_M) <= 1;
  if (near(a) || near(c) || !na || !nc || nodes.has(pointKey(point))) {
    return off(a) <= off(c) ? a : c;
  }
  line.splice(segment + 1, 0, point);
  na.next = na.next.map((n) => (n.key === pointKey(c) ? { key: pointKey(point), length: off(a) } : n));
  nc.next = nc.next.map((n) => (n.key === pointKey(a) ? { key: pointKey(point), length: off(c) } : n));
  nodes.set(pointKey(point), { p: point, next: [{ key: pointKey(a), length: off(a) }, { key: pointKey(c), length: off(c) }], depth: Math.min(na.depth, nc.depth), half: Math.min(na.half, nc.half), floor: Infinity });
  through.set(pointKey(point), [way]);
  return point;
}

/**
 * The cover: deep enough under the ground for the room and roof here and halfway to the neighbours, eased in from
 * the portals, whose walls the elevation model smooths into slopes, on one curve from level at the portal that bends
 * no more than MAX_BEND_M and is no steeper than TUNNEL_GRADE; where it cannot be met by a portal, the roof is a lid
 * over a cut; from a portal in a building only under a building (the model leaves buildings out, and beyond its walls
 * the ground over the tunnel is the open ground). Under water deeper by its depth and a bed over the roof, across the
 * room's width too, as a water's surface falls across it where it flows
 */
function covers(features: MapFeatures, network: TunnelNetwork, underBridge: (p: Point) => boolean): [string, number][] {
  const { nodes, heightAt } = network;
  const portalsOf = (inBuilding: boolean): [string, number][] =>
    [...nodes].filter(([, node]) => node.portal !== undefined && !node.stairs && (node.inBuilding === true) === inBuilding).map(([k]) => [k, 0]);
  const [fromOpen, fromHouse] = [false, true].map((inBuilding) => spread(nodes, portalsOf(inBuilding), (length) => length));
  const waters = features.areas.filter((a) => a.kind === "water").map((a) => ({ polygon: a.polygon, box: bounds(a.polygon.outer) }));
  const inWater = ([e, n]: Point) => waters.some(({ polygon, box }) => e >= box.minX && e <= box.maxX && n >= box.minY && n <= box.maxY && pointInPolygon([e, n], polygon));
  const cover: [string, number][] = [];
  for (const [k, node] of nodes) {
    const around = pointsAround(nodes, node);
    const wet = [...around, ...acrossRoom(nodes, node)].filter(inWater);
    // the model has no ground under a bridge: the tunnel there only has to fit under its deck
    const ground = [...around.filter((p) => !underBridge(p)), ...wet].map((p) => heightAt(...p)).filter((h) => h !== undefined);
    if (ground.length > 0) {
      const d = Math.min(fromOpen.get(k) ?? Infinity, node.house === undefined ? Infinity : (fromHouse.get(k) ?? Infinity));
      cover.push([k, Math.min(...ground) - easedDepth(node.depth, d) - (wet.length > 0 ? WATER_DEPTH_M + BED_M : 0)]);
    }
  }
  return cover;
}

/**
 * How deep a floor eased in from a portal is d meters in, on the way to `depth`: level at the portal, bending at most
 * as MAX_BEND_M lets it to TUNNEL_GRADE, on at that grade, and bending level again
 */
export function easedDepth(depth: number, d: number): number {
  const curve = (2 * MAX_BEND_M) / BEND_SPAN_M ** 2;
  // the bend's reach and how deep it takes the floor, half the way where the depth is too shallow for the grade
  const bend = Math.min(TUNNEL_GRADE / curve, Math.sqrt(depth / curve));
  const down = (curve * bend * bend) / 2;
  const straight = (depth - 2 * down) / TUNNEL_GRADE;
  if (d < bend) {
    return (curve * d * d) / 2;
  }
  if (d < bend + straight) {
    return down + TUNNEL_GRADE * (d - bend);
  }
  const left = Math.max(0, 2 * bend + straight - d);
  return depth - (curve * left * left) / 2;
}

/**
 * The floors under the buildings standing on the ground over a tunnel (but for the tunnels going down into a basement
 * from a portal in a building, which open its walls: openPortals, and a building a tunnel ends in or at, or a car
 * park's aisles are under):
 * their room and roof under the bottom of the walls' footings, WALL_FOOTING_M under the building's lowest ground, where
 * the room reaches under its outline
 */
function underFootings(buildings: Building[], network: TunnelNetwork, basements: Set<Way>): [string, number][] {
  const { nodes, through, heightAt } = network;
  const standing = buildings.filter((b) => b.shelter === undefined && b.minHeight === 0 && !b.hasParts && b.polygon.outer.length >= 3);
  if (standing.length === 0) {
    return [];
  }
  const boxes = standing.map((b) => bounds(b.polygon.outer));
  const near = indexBoxes(boxes, bounds(boxes.flatMap((r): Point[] => [[r.minX, r.minY], [r.maxX, r.maxY]])));
  const under = (node: TunnelNode) => near(grown(bounds([node.p]), node.half)).filter((i) => pointInPolygon(node.p, standing[i].polygon) || distanceToRing(node.p, standing[i].polygon.outer) < node.half);
  // a building a tunnel ends in or at (a portal, stairs up, a dead end), or a car park's aisles are under, is the
  // tunnel's: it goes into it
  const aisles = new Set(network.tunnels.filter((w) => isRoad(w) && w.service === "parking_aisle"));
  const entered = new Set(
    [...nodes].filter(([k, node]) => node.next.length === 1 || node.stairs || node.sideStairs || (through.get(k) ?? []).some((w) => aisles.has(w))).flatMap(([, node]) => under(node)),
  );
  const lows = new Map<number, number>();
  const lowest = (i: number) => lows.get(i) ?? lows.set(i, lowestGround(standing[i], heightAt)).get(i) ?? Infinity;
  const found: [string, number][] = [];
  for (const [k, node] of nodes) {
    if (!(through.get(k) ?? []).some((w) => basements.has(w))) {
      for (const i of under(node).filter((i) => !entered.has(i))) {
        found.push([k, lowest(i) - WALL_FOOTING_M - (node.depth - COVER_M)]);
      }
    }
  }
  return found;
}

/**
 * Floors known from plans or surveys: the tunnel's point nearest each has that floor, deeper or shallower than the
 * ground asks, and keeps it; between two of a tunnel's name, and from the last to its portal, the floor runs straight.
 * Returns how many were on a tunnel, and the floors that run straight.
 */
function holdKnown(nodes: Map<string, TunnelNode>, through: Map<string, Way[]>, known: readonly KnownFloor[]): { count: number; straight: Map<string, Straight> } {
  const knownByName = new Map<string, string[]>();
  const named = (k: string, name: string | undefined) =>
    name === undefined || (through.get(k) ?? []).some((way) => ("name" in way && way.name === name) || way.osm === name);
  let count = 0;
  for (const { p, floor, name } of known) {
    const off = (q: Point) => Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [nearest] = [...nodes].filter(([k, node]) => off(node.p) <= KNOWN_REACH_M && named(k, name)).sort(([, a], [, b]) => off(a.p) - off(b.p));
    if (nearest) {
      nearest[1].floor = floor;
      nearest[1].known = true;
      count++;
      if (name !== undefined) {
        push(knownByName, name, nearest[0]);
      }
    }
  }
  // the portals come down to them no steeper than TUNNEL_GRADE, which the floors run straight to from the last known floor
  const toKnown = spread(nodes, [...nodes].filter(([, node]) => node.known).map(([k, node]) => [k, node.floor]), (length) => TUNNEL_GRADE * length);
  for (const [k, node] of nodes) {
    if (node.portal !== undefined && !node.known) {
      node.floor = Math.min(node.floor, toKnown.get(k) ?? Infinity);
    }
  }
  const straight = new Map([...knownByName].flatMap(([name, at]) => [...betweenKnown(nodes, at, (q) => named(q, name))]));
  return { count, straight: new Map([...straight].filter(([k]) => !nodes.get(k)?.known)) };
}




/**
 * Fits the lids of tunnels in cuts to the decks of the bridges over them, which run from the ground at their ends: a
 * lid point under the lowest deck crossing its line beside it, within its width, goes down to it, or up to it but no
 * higher than the cut's higher rim there, and keeps its users' LEAST_CLEARANCE_M over its way's surface (a deck in the
 * cut, a boardwalk's, where it has one, else the floor) under it. Returns how many lids moved.
 */
export function fitLids(ways: Way[], heightAt: HeightAt): number {
  const decks = ways.filter((w) => isBridge(w) && w.deck && w.line.length >= 2);
  let count = 0;
  for (const way of ways) {
    const { lid, floor, line } = way;
    if (!lid || !floor) {
      continue;
    }
    const lowest = lid.map(() => Infinity);
    for (let i = 0; i + 1 < line.length; i++) {
      for (const { line: over, deck } of decks) {
        for (let k = 0; deck && k + 1 < over.length; k++) {
          const [a, c] = [over[k], over[k + 1]];
          const hit = crossing(a, c, line[i], line[i + 1], widthOf(way));
          if (hit) {
            const h = deck[k] + (deck[k + 1] - deck[k]) * hit.at;
            const p: Point = [a[0] + (c[0] - a[0]) * hit.at, a[1] + (c[1] - a[1]) * hit.at];
            const top = deckAt(line, lid, p);
            const fitted = h <= top ? h : Math.min(h, Math.max(top, rims(p, direction(line[i], line[i + 1]), heightAt)[1]));
            lowest[i] = Math.min(lowest[i], fitted);
            lowest[i + 1] = Math.min(lowest[i + 1], fitted);
          }
        }
      }
    }
    const least = LEAST_CLEARANCE_M[userOf(way)] + LID_THICKNESS_M;
    const fitted = lid.map((h, j) => (lowest[j] === Infinity ? h : Math.max(lowest[j], Math.max(floor[j], way.deck?.[j] ?? -Infinity) + least)));
    if (fitted.some((h, i) => h !== lid[i])) {
      way.lid = fitted;
      count++;
    }
  }
  return count;
}

/**
 * The floors the ways over tunnels need at the tunnels' points either side of where a way passes over: the
 * room and roof under the ground there. A way is over a tunnel where its width and the tunnel's room overlap,
 * looked at every meter along the tunnel but not at its free ends, nor beyond them (a way going on past a
 * portal from a short way out of it), nor under an open roof (a shelter's) over a portal of its (not stairs'
 * foot) and over most of it, where the tunnel is a covered ramp with no ground over it. Ways at a tunnel's
 * level or under it,
 * bridges, tunnels and the ways meeting it are not over it, nor a way's points under a bridge (`underBridge`), where
 * the model has no ground: an approach's end over the tunnel at a bridge's end.
 */
function underWays(
  features: MapFeatures,
  tunnels: Way[],
  nodes: Map<string, TunnelNode>,
  heightAt: (e: number, n: number) => number | undefined,
  underBridge: (p: Point) => boolean,
): [string, number][] {
  const inTunnels = new Set(tunnels);
  const over = [...features.roads, ...features.rails]
    .filter((w) => !inTunnels.has(w) && !inTunnel(w) && !isBridge(w) && w.line.length >= 2)
    .map((way) => ({ way, box: bounds(way.line), half: widthOf(way) / 2 }));
  const roofs = features.buildings
    .filter((b) => b.shelter !== undefined)
    .map((b) => ({ polygon: b.polygon, box: bounds(b.polygon.outer) }));
  const inBox = ([e, n]: Point, { box }: { box: ReturnType<typeof bounds> }, margin = 0) =>
    e >= box.minX - margin && e <= box.maxX + margin && n >= box.minY - margin && n <= box.maxY + margin;
  // a tunnel's portal on a roof's outline, or under it
  const endUnder = (q: Point, roof: (typeof roofs)[number]) => {
    const ring = roof.polygon.outer;
    return (
      inBox(q, roof, OVER_PORTAL_M) &&
      (pointInPolygon(q, roof.polygon) || ring.some((a, i) => distanceToSegment(q, a, ring[(i + 1) % ring.length]) < OVER_PORTAL_M))
    );
  };
  const floors: [string, number][] = [];
  for (const tunnel of tunnels) {
    const reach = widthOf(tunnel) / 2 + ROOM_SIDE_M;
    const box = bounds(tunnel.line);
    const points = new Set(tunnel.line.map(pointKey));
    // the free ends, each with the way in from it
    const last = tunnel.line.length - 1;
    const freeEnds = [
      [tunnel.line[0], tunnel.line[1]],
      [tunnel.line[last], tunnel.line[last - 1]],
    ]
      .filter(([q]) => nodes.get(pointKey(q))?.next.length === 1)
      .map(([q, r]) => {
        const length = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1;
        return { q, inward: [(r[0] - q[0]) / length, (r[1] - q[1]) / length] satisfies Point };
      });
    // the roofs over its portals
    const portals = freeEnds.filter(({ q }) => {
      const node = nodes.get(pointKey(q));
      return node?.portal !== undefined && !node.stairs;
    });
    const portalRoofs = roofs.filter((roof) => portals.some(({ q }) => endUnder(q, roof)));
    const underPortalRoof = (p: Point) => portalRoofs.some((roof) => inBox(p, roof) && pointInPolygon(p, roof.polygon));
    const along = portalRoofs.length > 0 ? densify(tunnel.line, 1) : [];
    const covered = along.length > 0 && along.filter(underPortalRoof).length >= along.length * COVERED_SHARE;
    const underRoof = (p: Point) => covered && underPortalRoof(p);
    // a way's point beyond a free end, or within OVER_PORTAL_M in from it, passes the portal
    const pastPortal = (p: Point, at: Point, margin: number) =>
      freeEnds.some(
        ({ q, inward }) =>
          Math.hypot(p[0] - q[0], p[1] - q[1]) <= margin + OVER_PORTAL_M && (at[0] - q[0]) * inward[0] + (at[1] - q[1]) * inward[1] < OVER_PORTAL_M,
      );
    for (const { way, box: b, half } of over) {
      const margin = reach + half;
      if (
        way.layer <= tunnel.layer ||
        b.maxX < box.minX - margin || b.minX > box.maxX + margin || b.maxY < box.minY - margin || b.minY > box.maxY + margin ||
        way.line.some((p) => points.has(pointKey(p)))
      ) {
        continue;
      }
      for (let i = 0; i + 1 < tunnel.line.length; i++) {
        const [a, c] = [tunnel.line[i], tunnel.line[i + 1]];
        const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
        let deepest = Infinity;
        for (let d = 0; d <= length; d += 1) {
          const p: Point = length > 0 ? [a[0] + ((c[0] - a[0]) * d) / length, a[1] + ((c[1] - a[1]) * d) / length] : a;
          if (freeEnds.some(({ q }) => Math.hypot(q[0] - p[0], q[1] - p[1]) < OVER_PORTAL_M) || underRoof(p)) {
            continue;
          }
          for (let k = 0; k + 1 < way.line.length; k++) {
            const at = nearestOnSegment(p, way.line[k], way.line[k + 1]);
            const distance = Math.hypot(at[0] - p[0], at[1] - p[1]);
            const ground = distance <= margin && !pastPortal(p, at, margin) && !underBridge(at) ? heightAt(...at) : undefined;
            if (ground !== undefined) {
              deepest = Math.min(deepest, ground);
            }
          }
        }
        if (Number.isFinite(deepest)) {
          for (const q of [a, c]) {
            const node = nodes.get(pointKey(q));
            if (node) {
              floors.push([pointKey(q), deepest - node.depth]);
            }
          }
        }
      }
    }
  }
  return floors;
}

/**
 * The floors the decks over tunnels need at the tunnels' points and halfway to their neighbours: the bridges' (deckOver:
 * the deck over a point, over a way on a layer, as the decks will be set), and the floors of the tunnels in cuts over
 * them (not leading on into them) as decks: the room and roof under the deck, the deck as thick as a tunnel's roof. The
 * elevation model has no ground under a bridge, and at a bridge's end has it up at the deck, so that a tunnel under a
 * bridge's end would otherwise come out at the deck's height.
 */
function underDecks(ways: Way[], network: TunnelNetwork, deckOver?: (p: Point, layer: number) => { deck: number } | undefined): [string, number][] {
  const { nodes, through } = network;
  // a tunnel in a cut leading on into the tunnels is no deck over them
  const cuts = ways.filter((w) => w.lid !== undefined && w.line.length >= 2 && !w.line.some((p) => nodes.has(pointKey(p))));
  const found: [string, number][] = [];
  for (const [k, node] of nodes) {
    const layer = Math.max(...(through.get(k) ?? []).map((w) => w.layer));
    const decks = deckOver ? pointsAround(nodes, node).map((p) => deckOver(p, layer)?.deck) : [];
    const cutFloors = cuts.map((way) => (way.floor && way.layer > layer && nearestOnLine(way.line, node.p).distance < node.half + widthOf(way) / 2 ? deckAt(way.line, way.floor, node.p) : undefined));
    const over = [...decks, ...cutFloors].filter((d) => d !== undefined);
    if (over.length > 0) {
      found.push([k, Math.min(...over) - (node.depth - COVER_M)]);
    }
  }
  return found;
}

/**
 * The floors hanging from the portals, the highest the cover lets them: junctions get the inverse-distance average of
 * their neighbours, stretches between are linear. Nodes reaching no portal get an infinite floor.
 */
function hang(nodes: Map<string, TunnelNode>): [string, number][] {
  const { stretches, keys } = stretchesBetween(nodes, (node) => node.next.length !== 2 || node.portal !== undefined);

  const value = new Map<string, number>();
  for (const k of keys) {
    const portal = nodes.get(k)?.portal;
    if (portal !== undefined) {
      value.set(k, portal);
    }
  }
  const ends = new Map<string, { other: string; length: number }[]>();
  for (const { keys: s, along } of stretches) {
    const [a, b, length] = [s[0], s[s.length - 1], along[along.length - 1]];
    if (a !== b && length > 0) {
      ends.set(a, [...(ends.get(a) ?? []), { other: b, length }]);
      ends.set(b, [...(ends.get(b) ?? []), { other: a, length }]);
    }
  }
  for (let round = 0; round < HANG_ROUNDS; round++) {
    let moved = 0;
    for (const k of keys) {
      if (nodes.get(k)?.portal !== undefined) {
        continue;
      }
      let sum = 0;
      let weight = 0;
      for (const { other, length } of ends.get(k) ?? []) {
        const v = value.get(other);
        if (v !== undefined) {
          sum += v / length;
          weight += 1 / length;
        }
      }
      if (weight > 0) {
        const v = sum / weight;
        moved = Math.max(moved, Math.abs(v - (value.get(k) ?? Infinity)));
        value.set(k, v);
      }
    }
    if (moved < 0.001) {
      break;
    }
  }

  return stretches.flatMap(({ keys: s, along }) => {
    const [a, b] = [value.get(s[0]), value.get(s[s.length - 1])];
    const total = along[along.length - 1];
    return s.map((k, i): [string, number] => [k, a !== undefined && b !== undefined ? a + (b - a) * (total > 0 ? along[i] / total : 0) : (a ?? b ?? Infinity)]);
  });
}

/**
 * The stretches between key nodes: their nodes in order and each one's distance from the first, and the key
 * nodes (with a node of each loop that has none)
 */
function stretchesBetween(nodes: Map<string, TunnelNode>, isKey: (node: TunnelNode) => boolean): { stretches: { keys: string[]; along: number[] }[]; keys: string[] } {
  const stretches: { keys: string[]; along: number[] }[] = [];
  const walked = new Set<string>();
  const edge = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const walkFrom = (start: string) => {
    for (const first of nodes.get(start)?.next ?? []) {
      if (walked.has(edge(start, first.key))) {
        continue;
      }
      const keys = [start];
      const along = [0];
      let step = first;
      for (;;) {
        walked.add(edge(keys[keys.length - 1], step.key));
        keys.push(step.key);
        along.push(along[along.length - 1] + step.length);
        const node = nodes.get(step.key);
        if (!node || isKey(node) || step.key === start) {
          break;
        }
        const previous = keys[keys.length - 2];
        const onward = node.next.find((n) => n.key !== previous);
        if (!onward) {
          break;
        }
        step = onward;
      }
      stretches.push({ keys, along });
    }
  };
  const keys = [...nodes].filter(([, node]) => isKey(node)).map(([k]) => k);
  keys.forEach(walkFrom);
  // loops without key nodes: any node of one will do
  for (const [k, node] of nodes) {
    if (node.next.some((n) => !walked.has(edge(k, n.key)))) {
      keys.push(k);
      walkFrom(k);
    }
  }
  return { stretches, keys };
}

/**
 * The floors straight between known floors along a tunnel (`on`: its points), by the length along it: at each point on
 * the shortest way from one known floor to another, or to the tunnel's portal, with none between, the floor on the
 * line from one to the other (of the shortest such way, where a point is on several), as the line's ends and how far
 * along it the point is (0 to 1)
 */
function betweenKnown(nodes: Map<string, TunnelNode>, known: string[], on: (k: string) => boolean): Map<string, Straight> {
  const portals = [...nodes].filter(([k, node]) => node.portal !== undefined && !node.stairs && on(k)).map(([k]) => k);
  const isKnown = new Set(known);
  const found = new Map<string, Straight & { span: number }>();
  for (const start of known) {
    const best = new Map<string, number>([[start, 0]]);
    const previous = new Map<string, string>();
    const heap = new MinHeap<string>();
    heap.push(start, 0);
    for (let top = heap.pop(); top; top = heap.pop()) {
      // on to the next known floor, not past it
      if (top.value > (best.get(top.item) ?? Infinity) || (top.item !== start && isKnown.has(top.item))) {
        continue;
      }
      for (const { key: k, length } of nodes.get(top.item)?.next ?? []) {
        const value = top.value + length;
        if (on(k) && value < (best.get(k) ?? Infinity)) {
          best.set(k, value);
          previous.set(k, top.item);
          heap.push(k, value);
        }
      }
    }
    for (const end of [...known, ...portals]) {
      const span = best.get(end);
      if (end === start || span === undefined || span === 0) {
        continue;
      }
      for (let k = previous.get(end); k !== undefined && k !== start; k = previous.get(k)) {
        if (span < (found.get(k)?.span ?? Infinity)) {
          found.set(k, { from: start, to: end, at: (best.get(k) ?? 0) / span, span });
        }
      }
    }
  }
  return found;
}

/** A floor on the line between two others, at `at` (0 to 1) along it */
interface Straight {
  from: string;
  to: string;
  at: number;
}
