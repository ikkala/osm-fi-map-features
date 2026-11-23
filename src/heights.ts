// The heights along the ways around the bridges, solved at once. Every point of a bridge's span, of the ways under
// it and of those leading on from it is an unknown height (a point the ways share is one), held by constraints
// from the ways' dimensions (ways.ts) and the data:
// - a way's grade, by its users (or the ground's under it, where steeper), between its points;
// - a span runs no lower than the straight line between the ground its ends land on, and through the heights steps
//   tell; its ends land on the ground or above it, on embankments;
// - where a way passes under a span's line, the span's underside keeps its users' room over the way's surface across
//   both ways' widths, or the room OSM tells (the way's clearance, the bridge's roomUnder), and then the way keeps
//   to the ground;
// - a junction of ways of different users, on no deck and under none, keeps to the ground or over it: a cut reaches
//   none, and where one short of it cannot give a crossing its room, the room shrinks as when the ways cannot rise it;
// - the points of ways the solver does not move (tunnels, boardwalks, ways with heights already) keep theirs.
// All are differences of two heights or bounds on one, so the bounds they leave each point are found by propagating
// them along the graph (as shortest paths). Within the bounds the ways prefer the ground and the decks their lowest:
// the highest heights under those (cuts as shallow as they can be) or the lowest over them (decks raised, the ways
// leading on raised as embankments), whichever moves less of the ways off the ground, by their widths and lengths,
// chosen for each group of points the two change. Where the constraints cannot all hold, the softest gives way (a
// way keeping to the ground under the room OSM tells, then a crossing's room down to its users' least, then the
// crossing), and the conflict is told with its place. A way's stretch over the ground becomes an approach with a
// deck, one under it a cut with a floor; the decks' and floors' heights keep only the points their shape needs.
import { crests, layDeck, raiseApproach, rounded, upperHull, type Approach, type Crest, type Span } from "./bridges.ts";
import { crossing, distanceToSegment, indexBoxes, MinHeap, nearestOnLine, pointKey, type Point, type Rect } from "./geometry.ts";
import { bounds, type Rail, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { DECK_EDGE_M, DECK_THICKNESS_M, GRADE, isRoad, LEAST_CLEARANCE_M, MIN_CLEARANCE_M, STAIRS_GRADE, userOf, widthOf, type Way } from "./ways.ts";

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
  // the ways the solver may move: the spans, and the ways on the ground but steps telling their own heights, with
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
  // the points shared with ways left out: those the solver does not move keep their heights there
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
 * The heights a way the solver leaves as it is holds at one of its points: its deck's or floor's; a tunnel's at its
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
  const up = solution(propagate(prefer.map((p, i) => Math.max(lo[i], Math.min(hi[i], p))), all, false), lo);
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
      cost.set(root(i), [d + moves(down[i]), u + moves(up[i])]);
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
  for (const { approach, end, nodes } of g.approaches) {
    if (!done.has(approach.line) && asGiven(nodes) && !g.crossings.some((c) => c.lower === approach.line)) {
      raiseApproach(added, approach, x[end], heightAt);
      done.add(approach.line);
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
