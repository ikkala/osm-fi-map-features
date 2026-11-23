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
// - the points of ways not moved here (tunnels, boardwalks, ways with heights already) keep theirs.
// All are differences of two heights or bounds on one, so the bounds they leave each point are found by propagating
// them along the graph (as shortest paths). Within the bounds the ways prefer the ground and the decks their lowest:
// the highest heights under those (cuts as shallow as they can be) or the lowest over them (decks raised, the ways
// leading on raised as embankments), whichever moves less of the ways off the ground, by their widths and lengths,
// chosen for each group of points the two change. Where the constraints cannot all hold, the softest gives way (a
// way keeping to the ground under the room OSM tells, then a crossing's room down to its users' least, then the
// crossing), and the conflict is told with its place. A way's stretch over the ground becomes an approach with a
// deck, one under it a cut with a floor; the decks' and floors' heights keep only the points their shape needs.
// The floors of the bored tunnels (solveFloors), over the network of their points (tunnels.ts), are held the same way:
// - cover under the ground for their users' room and roof, eased in from the portals, and under water a bed;
// - room and roof under the ways, decks, tunnels in cuts and buildings' footings over them, and under the floors of
//   the tunnels of a higher layer whose rooms overlap theirs;
// - a tunnel's grade between its points, steeper only in from a portal as the cover eases in;
// - the portals no higher than the ground there, and the floors known from plans, which hold;
// - tunnels of one layer whose rooms overlap are one hall, with one floor (never two points of one way);
// - a floor bends over the line between its heights BEND_SPAN_M before and after at most MAX_BEND_M, a portal coming
//   down where the floor beside it would bend more, and is level through a sharp turn, between turns nearer than its
//   room reaches to the side.
// Within the bounds a floor hangs between its portals, or as high as they let it, and comes down where it bends more.
// The lids over the cuts keep their users' least room over the way's surface under the decks over them (fitLids).
import { crests, deckAt, layDeck, raiseApproach, rounded, upperHull, type Approach, type Crest, type Span } from "./bridges.ts";
import { direction, rims } from "./cuts.ts";
import { crossing, distanceToRing, distanceToSegment, indexBoxes, MinHeap, nearestOnLine, nearestOnSegment, pointInPolygon, pointKey, type Point, type Rect } from "./geometry.ts";
import { bounds, type Building, type MapFeatures, type Rail, type Road } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { acrossRoom, BED_M, COVER_M, densify, pointsAround, spread, WALL_FOOTING_M, WATER_DEPTH_M, type TunnelNetwork, type TunnelNode } from "./tunnels.ts";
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
/** A tunnel's floor is as deep under the ground as its way needs from this far in from a portal (m) */
const PORTAL_EASE_M = 30;
/** A way crossing a tunnel this near its free end (m), or beyond it, passes its portal, not over it */
const OVER_PORTAL_M = 1;
/** A tunnel at least this share under an open roof over its portal is a covered ramp */
const COVERED_SHARE = 0.5;
/** A tunnel's junctions are averaged this many rounds as it hangs between its portals (they settle in far fewer) */
const HANG_ROUNDS = 1000;
/** A floor bends over the line between its heights BEND_SPAN_M before and after it at most MAX_BEND_M (m), so that it does not kink */
const BEND_SPAN_M = 10;
const MAX_BEND_M = 0.1;
/** The floors' humps are lowered this many rounds at most, the floors settled under the tunnels over them this many */
const SMOOTH_ROUNDS = 500;
const FLOOR_ROUNDS = 50;
/** A point this far (m) past the end of another tunnel's line is on a way going on from it, not beside it */
const PAST_END_M = 0.5;
/** A tunnel's line turning more than this (radians) at both ends of a short stretch turns sharply there */
const SHARP_TURN_RAD = Math.PI / 9;
/** A point of a tunnel beside another's this near (m) is that one */
const SAME_POINT_M = 0.5;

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

/** The floors in a graph of their own: a point the tunnels share, or one beside another's in one hall, is one */
interface Floors {
  hi: number[];
  known: (number | undefined)[];
  /** How deep under the ground each has to be, eased in from the portals: in from one the grades are steeper by that */
  easing: number[];
  /** A portal, which the floors in from it do not lower */
  portal: boolean[];
  /** In from a portal as far as the cover eases in, where the floor's bends are as the cover's */
  eased: boolean[];
  lines: Map<Way, { nodes: number[]; ds: number[] }>;
  constraints: Constraint[];
  /** The grades alone, which the bounds from over a tunnel spread at */
  grades: Constraint[];
  /** The points under a tunnel of a higher layer, the point of that tunnel beside each, and the room and roof under it */
  under: { n: number; over: number; depth: number }[];
}

/**
 * Solves the floors of the bored tunnels (tunnels.ts' network), as high as their constraints let them and no higher
 * than they hang between their portals, and under the decks over them (deckOver: the deck over a point, over a way on
 * a layer, as the decks will be set). Under a bridge (`underBridge`) the floor is not kept under the elevation model,
 * which has no ground there. Returns how many tunnels got floors, how many of the known floors were on a tunnel, and
 * the ways of the tunnels going down from a portal in a building under it (a ramp into a basement and the ways on from
 * it; see `openPortals`).
 */
export function solveFloors(
  features: MapFeatures,
  network: TunnelNetwork,
  underBridge: (p: Point) => boolean = () => false,
  known: readonly KnownFloor[] = [],
  deckOver?: (p: Point, layer: number) => { deck: number } | undefined,
): { floors: number; known: number; basements: Road[] } {
  const { tunnels, nodes, through, heightAt } = network;
  const { beside, under } = besides(tunnels, nodes, through);
  // the tunnels that touch a portal in a building go down into a basement under it
  const basements = touching(tunnels, [...beside, ...under], through)
    .filter((group) => group.some((w) => w.line.some((p) => nodes.get(pointKey(p))?.inBuilding)))
    .flatMap((group) => group.filter(isRoad));
  hang(nodes);
  const { cover, ...covered } = covers(features, network, underBridge);
  // under what is over the tunnel, and from there no steeper than TUNNEL_GRADE, also to the portals, whose ways
  // leading on then ramp down to them
  const over = spread(
    nodes,
    [
      ...underWays(features, tunnels, nodes, heightAt, underBridge),
      ...underDecks([...features.roads, ...features.rails], network, deckOver),
      ...underFootings(features.buildings, network, new Set(basements)),
    ],
    (length) => TUNNEL_GRADE * length,
  );
  for (const [k, h] of [...cover, ...over]) {
    const node = nodes.get(k);
    if (node) {
      node.floor = Math.min(node.floor, h);
    }
  }
  const knownAt = holdKnown(nodes, through, known);
  const same = halls(nodes, through, beside);
  const g = floorGraph(network, same, under, covered);
  const x = settle(g);
  for (const [k, node] of nodes) {
    node.floor = x[g.keys.get(same.get(k) ?? k) ?? -1] ?? Infinity;
  }
  const floored = tunnels.filter((way) => way.line.every((p) => Number.isFinite(nodes.get(pointKey(p))?.floor)));
  floored.forEach((way) => (way.floor = way.line.map((p) => nodes.get(pointKey(p))?.floor ?? Infinity)));
  return { floors: floored.length, known: knownAt, basements };
}

/**
 * Tunnels whose rooms overlap: each point of one has a point of the other beside it, added to its line where it has
 * none (not past its end: a way going on from another's end is not beside it). Returned by their keys: those of tunnels
 * of one layer (and storey, where OSM tells), in one hall, and those under a tunnel of a higher layer with the point of
 * it beside them, which keep their room and roof under its floor.
 */
function besides(tunnels: Way[], nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): { beside: [string, string][]; under: [string, string][] } {
  const beside: [string, string][] = [];
  const under: [string, string][] = [];
  const rooms = tunnels.map((way) => ({ way, half: widthOf(way) / 2 + ROOM_SIDE_M, box: bounds(way.line), points: [...way.line] }));
  for (const a of rooms) {
    for (const b of rooms) {
      const reach = a.half + b.half;
      if (a === b || a.box.minX > b.box.maxX + reach || a.box.maxX < b.box.minX - reach || a.box.minY > b.box.maxY + reach || a.box.maxY < b.box.minY - reach) {
        continue;
      }
      for (const p of a.points) {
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
 * The halls: a point and the one beside it share one floor, but never two points of one way further apart than
 * SAME_POINT_M, so that a hall is no shortcut along a way. Returns each point's key and the key it is one with.
 */
function halls(nodes: Map<string, TunnelNode>, through: Map<string, Way[]>, beside: [string, string][]): Map<string, string> {
  const { root, join } = unions<string>();
  // each hall's points by their ways
  const points = new Map<string, Map<Way, Point>>();
  const of = (k: string) => points.get(root(k)) ?? new Map((through.get(k) ?? []).map((w) => [w, nodes.get(k)?.p ?? [0, 0]]));
  const near = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= SAME_POINT_M;
  for (const [kp, kq] of beside) {
    const [a, b] = [of(kp), of(kq)];
    if (root(kp) !== root(kq) && [...a].every(([w, p]) => near(p, b.get(w) ?? p))) {
      join(kp, kq);
      points.set(root(kq), new Map([...a, ...b]));
    }
  }
  return new Map([...nodes.keys()].map((k) => [k, root(k)]));
}

/** How far a line turns at b (radians) */
function turnAt(a: Point, b: Point, c: Point): number {
  const turn = Math.abs(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]));
  return Math.min(turn, 2 * Math.PI - turn);
}

/** The tunnels in groups that touch: meeting, beside each other or one over the other */
function touching(tunnels: Way[], pairs: [string, string][], through: Map<string, Way[]>): Way[][] {
  const { root, join } = unions<Way>();
  const byKey = new Map<string, Way>();
  for (const way of tunnels) {
    for (const k of way.line.map(pointKey)) {
      join(way, byKey.get(k));
      byKey.set(k, way);
    }
  }
  pairs.forEach(([a, b]) => join(through.get(a)?.[0], through.get(b)?.[0]));
  const groups = new Map<Way, Way[]>();
  tunnels.forEach((way) => push(groups, root(way), way));
  return [...groups.values()];
}

/** Sets joined into one: each item's root, and joining two items' sets (an item missing joins none) */
function unions<T>(): { root: (item: T) => T; join: (a: T | undefined, b: T | undefined) => void } {
  const parent = new Map<T, T>();
  const root = (item: T): T => {
    const p = parent.get(item);
    return p === undefined || p === item ? item : root(p);
  };
  const join = (a: T | undefined, b: T | undefined) => {
    if (a !== undefined && b !== undefined && root(a) !== root(b)) {
      parent.set(root(a), root(b));
    }
  };
  return { root, join };
}

/**
 * The point of a tunnel's line beside p within reach, not past its ends: its own within SAME_POINT_M (or where another
 * tunnel has one), else one added to it and to the network
 */
function besideOn(way: Way, p: Point, reach: number, nodes: Map<string, TunnelNode>, through: Map<string, Way[]>): Point | undefined {
  const line = way.line;
  const { point, distance, segment } = nearestOnLine(line, p);
  const [a, c] = [line[segment], line[segment + 1]];
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const along = length > 0 ? ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / length : 0;
  const past = (segment === 0 && -along > PAST_END_M) || (segment === line.length - 2 && along - length > PAST_END_M);
  if (distance >= reach || past) {
    return undefined;
  }
  const [na, nc] = [nodes.get(pointKey(a)), nodes.get(pointKey(c))];
  const off = (q: Point) => Math.hypot(q[0] - point[0], q[1] - point[1]);
  // another tunnel's point there (one crossing over or under) is not this one's
  if (off(a) <= SAME_POINT_M || off(c) <= SAME_POINT_M || !na || !nc || nodes.has(pointKey(point))) {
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
 * the portals, whose walls the elevation model smooths into slopes; from a portal in a building only under that
 * building (the model leaves buildings out, and beyond its walls the ground over the tunnel is the open ground);
 * under water deeper by its depth and a bed over the roof, across the room's width too, as a water's surface falls
 * across it where it flows
 */
function covers(features: MapFeatures, network: TunnelNetwork, underBridge: (p: Point) => boolean): { cover: [string, number][]; easing: Map<string, number>; eased: Set<string> } {
  const { nodes, heightAt } = network;
  const portalsOf = (inBuilding: boolean): [string, number][] =>
    [...nodes].filter(([, node]) => node.portal !== undefined && !node.stairs && (node.inBuilding === true) === inBuilding).map(([k]) => [k, 0]);
  const fromOpen = spread(nodes, portalsOf(false), (length) => length);
  const fromHouse = spread(nodes, portalsOf(true), (length) => length);
  const inHouse = (k: string, node: TunnelNode) => ((fromHouse.get(k) ?? Infinity) < PORTAL_EASE_M && node.underHouse ? (fromHouse.get(k) ?? Infinity) : Infinity);
  const waters = features.areas.filter((a) => a.kind === "water").map((a) => ({ polygon: a.polygon, box: bounds(a.polygon.outer) }));
  const inWater = ([e, n]: Point) => waters.some(({ polygon, box }) => e >= box.minX && e <= box.maxX && n >= box.minY && n <= box.maxY && pointInPolygon([e, n], polygon));
  const cover: [string, number][] = [];
  const easing = new Map<string, number>();
  const eased = new Set<string>();
  for (const [k, node] of nodes) {
    const around = pointsAround(nodes, node);
    const wet = [...around, ...acrossRoom(nodes, node)].filter(inWater);
    // the model has no ground under a bridge: the tunnel there only has to fit under its deck
    const ground = [...around.filter((p) => !underBridge(p)), ...wet].map((p) => heightAt(...p)).filter((h) => h !== undefined);
    if (ground.length > 0) {
      const [open, house] = [fromOpen.get(k) ?? Infinity, inHouse(k, node)];
      const depth = node.depth * Math.min(1, Math.min(open, house) / PORTAL_EASE_M);
      easing.set(k, depth);
      if (Math.min(open, house) < PORTAL_EASE_M) {
        eased.add(k);
      }
      cover.push([k, Math.min(...ground) - depth - (wet.length > 0 ? WATER_DEPTH_M + BED_M : 0)]);
    }
  }
  return { cover, easing, eased };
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
  const lowest = (i: number) => {
    const outer = standing[i].polygon.outer;
    const low = lows.get(i) ?? Math.min(...densify([...outer, outer[0]], STEP_M).map((p) => heightAt(...p) ?? Infinity));
    lows.set(i, low);
    return low;
  };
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
 * ground asks, and keeps it; between two of a tunnel's name, and from the last to its portal, the floor runs straight,
 * and keeps that too. Returns how many were on a tunnel.
 */
function holdKnown(nodes: Map<string, TunnelNode>, through: Map<string, Way[]>, known: readonly KnownFloor[]): number {
  const knownByName = new Map<string, [string, number][]>();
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
        push(knownByName, name, [nearest[0], floor]);
      }
    }
  }
  // the floors around come down to them no steeper than TUNNEL_GRADE, the portals first, which the floors run
  // straight to from the last known floor
  const toKnown = spread(nodes, [...nodes].filter(([, node]) => node.known).map(([k, node]) => [k, node.floor]), (length) => TUNNEL_GRADE * length);
  for (const [k, node] of nodes) {
    if (node.portal !== undefined && !node.known) {
      node.floor = Math.min(node.floor, toKnown.get(k) ?? Infinity);
    }
  }
  const between = new Map([...knownByName].flatMap(([name, at]) => [...betweenKnown(nodes, at, (q) => named(q, name))]));
  for (const [k, node] of nodes) {
    const straight = between.get(k);
    if (!node.known) {
      node.floor = straight ?? Math.min(node.floor, toKnown.get(k) ?? Infinity);
      node.known = straight !== undefined;
    }
  }
  return count;
}

/** The floors' graph: a node for each hall's point, the bounds the network's floors set, its lines and the grades along them */
function floorGraph(network: TunnelNetwork, same: Map<string, string>, under: [string, string][], covered: Omit<ReturnType<typeof covers>, "cover">): Floors & { keys: Map<string, number> } {
  const { easing, eased } = covered;
  const { tunnels, nodes } = network;
  const keys = new Map<string, number>();
  const g: Floors & { keys: Map<string, number> } = { hi: [], known: [], easing: [], portal: [], eased: [], lines: new Map(), constraints: [], grades: [], under: [], keys };
  for (const [k, node] of nodes) {
    const root = same.get(k) ?? k;
    let n = keys.get(root);
    if (n === undefined) {
      n = g.hi.length;
      keys.set(root, n);
      g.hi.push(Infinity);
      g.known.push(undefined);
      g.easing.push(0);
      g.portal.push(false);
      g.eased.push(false);
    }
    g.hi[n] = Math.min(g.hi[n], node.floor);
    g.easing[n] = Math.max(g.easing[n], easing.get(k) ?? 0);
    g.portal[n] ||= node.portal !== undefined;
    g.eased[n] ||= eased.has(k);
    if (node.known) {
      g.known[n] = Math.min(g.known[n] ?? Infinity, node.floor);
    }
  }
  const of = (k: string) => keys.get(same.get(k) ?? k) ?? -1;
  for (const way of tunnels) {
    const ds = [0];
    for (let i = 1; i < way.line.length; i++) {
      ds.push(ds[i - 1] + Math.hypot(way.line[i][0] - way.line[i - 1][0], way.line[i][1] - way.line[i - 1][1]));
    }
    const line = way.line.map((p) => of(pointKey(p)));
    g.lines.set(way, { nodes: line, ds });
    const turns = way.line.map((p, i) => i > 0 && i + 1 < line.length && turnAt(way.line[i - 1], p, way.line[i + 1]) > SHARP_TURN_RAD);
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      // no steeper than a tunnel's grade, but in from a portal by as much more as the cover's depth eases in; nor do the
      // floors in from a portal lower it: the floor comes down from it as the cover eases in.
      // Between two turns nearer than the room reaches to the side the floor is level: the walls meet level there
      const level = turns[i - 1] && turns[i] && ds[i] - ds[i - 1] < widthOf(way) / 2 + ROOM_SIDE_M;
      const grade = level ? 0 : TUNNEL_GRADE * (ds[i] - ds[i - 1]);
      const rise = grade + (g.eased[a] && g.eased[b] ? Math.abs(g.easing[a] - g.easing[b]) : 0);
      if (a !== b) {
        g.constraints.push(...[{ a, b, c: rise }, { a: b, b: a, c: rise }].filter((c) => !g.portal[c.a]));
        g.grades.push({ a, b, c: grade }, { a: b, b: a, c: grade });
      }
    }
  }
  // a known floor stays: nothing lowers it
  g.constraints = g.constraints.filter((c) => g.known[c.a] === undefined);
  g.grades = g.grades.filter((c) => g.known[c.a] === undefined);
  g.under = under.map(([low, high]) => ({ n: of(low), over: of(high), depth: nodes.get(low)?.depth ?? 0 }));
  return g;
}

/**
 * The floors: as high as the bounds let them, at the grades along the lines, and lowered where they bend more than
 * MAX_BEND_M; and under the tunnels crossing over, as their floors come down, round after round until they settle
 */
function settle(g: Floors): number[] {
  let hi = g.hi.map((h, n) => g.known[n] ?? h);
  const held = new Set(g.known.flatMap((k, n) => (k === undefined ? [] : [n])));
  for (let round = 0; round < FLOOR_ROUNDS; round++) {
    const down = propagate(hi, g.constraints, true);
    const x = Array.isArray(down) ? down : hi;
    unbend(g, x, held);
    const under = x.map(() => Infinity);
    for (const { n, over, depth } of g.under) {
      under[n] = Math.min(under[n], x[over] - depth);
    }
    const lowered = propagate(under, g.grades, true);
    const next = x.map((h, n) => (held.has(n) ? h : Math.min(h, hi[n], Array.isArray(lowered) ? lowered[n] : under[n])));
    const moved = Math.max(0, ...next.map((h, n) => (Number.isFinite(h) ? hi[n] - h : 0)));
    hi = next;
    if (moved < 1e-3) {
      break;
    }
  }
  const down = propagate(hi, g.constraints, true);
  return Array.isArray(down) ? down : hi;
}

/**
 * Lowers the floors where they bend more than a curve bending MAX_BEND_M over BEND_SPAN_M either way does (lowering
 * only: deeper is deep enough): a point over the line between its neighbours by more comes down to it, and around a
 * point under it by more the floor comes down to that curve through it, level there at a bottom or else at the gentler
 * side's grade, as far as the curve is under the floor; beside a portal, the portal comes down. The ends of the lines,
 * their shared points, the known floors and the floors in from a portal as far as the cover eases in stay.
 */
function unbend(g: Floors, x: number[], held: Set<number>): void {
  const curve = (2 * MAX_BEND_M) / BEND_SPAN_M ** 2;
  const shared = new Map<number, number>();
  for (const { nodes } of g.lines.values()) {
    for (const n of new Set(nodes)) {
      shared.set(n, (shared.get(n) ?? 0) + 1);
    }
  }
  const stays = (n: number) => held.has(n) || g.eased[n] || (shared.get(n) ?? 0) > 1;
  for (let round = 0; round < SMOOTH_ROUNDS; round++) {
    let moved = 0;
    for (const { nodes, ds } of g.lines.values()) {
      for (let k = 1; k + 1 < nodes.length; k++) {
        const [a, n, b] = [nodes[k - 1], nodes[k], nodes[k + 1]];
        const [la, lb] = [ds[k] - ds[k - 1], ds[k + 1] - ds[k]];
        if (la <= 0 || lb <= 0 || a === n || b === n || ![x[a], x[n], x[b]].every(Number.isFinite)) {
          continue;
        }
        const over = x[n] - (x[a] * lb + x[b] * la) / (la + lb);
        const allowed = (curve * la * lb) / 2 + 1e-6;
        // a portal beside the point, at the line's end
        const portal = [a, b].find((e, i) => (i === 0 ? k === 1 : k === nodes.length - 2) && g.portal[e] && !held.has(e));
        if (over > allowed && !held.has(n)) {
          x[n] -= over - allowed;
          moved = Math.max(moved, over - allowed);
        } else if (-over > allowed && portal !== undefined) {
          // the portal comes down with the floor beside it, as far as its bend there needs
          const drop = ((-over - allowed) * (la + lb)) / (portal === a ? lb : la);
          x[portal] -= drop;
          moved = Math.max(moved, drop);
        } else if (-over > allowed && !g.eased[n]) {
          // the curve's grade at the point: level at a bottom, else the gentler side's, so that it stays the lowest
          const [into, out] = [(x[n] - x[a]) / la, (x[b] - x[n]) / lb];
          const grade = Math.min(Math.max(0, into), out);
          const reach = (2 * Math.max(Math.abs(into - grade), Math.abs(out - grade))) / curve;
          for (const step of [-1, 1]) {
            for (let j = k + step; j > 0 && j < nodes.length - 1 && Math.abs(ds[j] - ds[k]) <= reach && !stays(nodes[j]); j += step) {
              const d = ds[j] - ds[k];
              const h = x[n] + grade * d + (curve * d * d) / 2;
              if (h < x[nodes[j]]) {
                moved = Math.max(moved, x[nodes[j]] - h);
                x[nodes[j]] = h;
              }
            }
          }
        }
      }
    }
    if (moved < 1e-4) {
      break;
    }
  }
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
 * Sets floors from the portals: junctions get the inverse-distance average of their neighbours, stretches
 * between are linear. Nodes reaching no portal keep an infinite floor.
 */
function hang(nodes: Map<string, TunnelNode>): void {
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

  for (const { keys: s, along } of stretches) {
    const a = value.get(s[0]);
    const b = value.get(s[s.length - 1]);
    const total = along[along.length - 1];
    s.forEach((k, i) => {
      const node = nodes.get(k);
      if (node && a !== undefined && b !== undefined) {
        node.floor = a + (b - a) * (total > 0 ? along[i] / total : 0);
      } else if (node) {
        node.floor = a ?? b ?? Infinity;
      }
    });
  }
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
 * line from one to the other (of the shortest such way, where a point is on several)
 */
function betweenKnown(nodes: Map<string, TunnelNode>, known: [string, number][], on: (k: string) => boolean): Map<string, number> {
  const portals: [string, number][] = [...nodes]
    .filter(([k, node]) => node.portal !== undefined && !node.stairs && Number.isFinite(node.floor) && on(k))
    .map(([k, node]) => [k, node.floor]);
  const isKnown = new Set(known.map(([k]) => k));
  const found = new Map<string, { floor: number; span: number }>();
  for (const [start, from] of known) {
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
    for (const [end, to] of [...known, ...portals]) {
      const span = best.get(end);
      if (end === start || span === undefined || span === 0) {
        continue;
      }
      for (let k = previous.get(end); k !== undefined && k !== start; k = previous.get(k)) {
        if (span < (found.get(k)?.span ?? Infinity)) {
          found.set(k, { floor: from + ((to - from) * (best.get(k) ?? 0)) / span, span });
        }
      }
    }
  }
  return new Map([...found].map(([k, { floor }]) => [k, floor]));
}
