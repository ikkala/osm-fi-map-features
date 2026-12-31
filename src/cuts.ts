// The bare-ground elevation model shows a shallow decked tunnel as an open cut, so it gets a lid at the cut's rim and a
// floor at its bottom, and the ways over it are built as bridges.
import type { MapFeatures } from "./osm.ts";
import { openPassages } from "./passages.ts";
import { deckAt } from "./bridges.ts";
import { crossing, distancesAlong, lineStretch, type Point } from "./geometry.ts";
import { inTunnel, isBridge, profileOf } from "./profile.ts";
import { FITTED_LID_CLEARANCE_M, LID_EDGE_M, LID_THICKNESS_M, FIXED_COVER_CLEARANCE_M, MIN_ROAD_CLEARANCE_M, userOf, widthOf, type Way } from "./ways.ts";

const SIDE_REACH_M = 25;
const SIDE_STEP_M = 2;
const MIN_CUT_DEPTH_M = 3;
const MIN_CUT_SHARE = 0.5;
const SAMPLE_M = 2;
/** In a step: where the ground rises less, it is the cut's rim */
const RIM_RISE_M = 0.2;
const MAX_GAP_BESIDE_M = 2;
const FLOOR_REACH_M = 4;
const AT_PORTAL_M = 1;

export function coverCutTunnels(features: MapFeatures, heightAt: (e: number, n: number) => number | undefined): { tunnels: number; crossings: number } {
  const tunnels: { way: Way; width: number }[] = [];
  const ways: { way: Way; width: number }[] = [
    ...features.roads.map((way) => ({ way, width: widthOf(way) })),
    ...features.rails.map((way) => ({ way, width: widthOf(way) })),
  ];
  // here and below, a tunnel on a lower layer is a deep one, under the buildings
  for (const { way, width } of ways) {
    if (inTunnel(way) && way.layer >= -1 && way.line.length >= 2) {
      const lid = cutLid(way.line, heightAt, FIXED_COVER_CLEARANCE_M[userOf(way)]);
      if (lid) {
        way.lid = lid;
        way.floor = cutFloor(way.line, width, heightAt);
        tunnels.push({ way, width: width + 2 * LID_EDGE_M });
      }
    }
  }
  // a tunnel beside one in a cut shares the cut, but would not find its rims, and is often mapped on the cut's wall
  const cuts = [...tunnels];
  for (const { way, width } of ways) {
    if (profileOf(way).kind === "bored" && way.layer >= -1 && way.line.length >= 2) {
      const beside = besideCut(way.line, width, cuts);
      if (beside) {
        way.lid = beside.lid;
        way.floor = beside.floor;
        tunnels.push({ way, width: width + 2 * LID_EDGE_M });
      }
    }
  }
  const crossings = bridgeOverLids(features.roads, tunnels) + bridgeOverLids(features.rails, tunnels);
  openPassages(
    features.buildings,
    // only up to the building's floor: the tunnel is in the cut under it
    tunnels.map(({ way, width }) => ({ line: way.line, width, height: 0 })),
  );
  return { tunnels: tunnels.length, crossings };
}

function rims(p: Point, along: Point, heightAt: (e: number, n: number) => number | undefined): [lower: number, higher: number] {
  const [dx, dy] = along;
  const [nx, ny] = [-dy, dx];
  const floor = heightAt(...p) ?? -Infinity;
  const side = (sign: number) => {
    let top = floor;
    for (let d = SIDE_STEP_M; d <= SIDE_REACH_M; d += SIDE_STEP_M) {
      const h = heightAt(p[0] + nx * d * sign, p[1] + ny * d * sign);
      if (h === undefined) {
        continue;
      }
      if (top - floor >= MIN_CUT_DEPTH_M && h - top < RIM_RISE_M) {
        break;
      }
      top = Math.max(top, h);
    }
    return top;
  };
  const [a, b] = [side(1), side(-1)];
  return [Math.min(a, b), Math.max(a, b)];
}

function direction(a: Point, c: Point): Point {
  const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
  return length > 0 ? [(c[0] - a[0]) / length, (c[1] - a[1]) / length] : [1, 0];
}

function stepMiddles(line: Point[]): { p: Point; segment: number }[] {
  const middles: { p: Point; segment: number }[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, c] = [line[i], line[i + 1]];
    const steps = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / SAMPLE_M));
    for (let k = 0; k < steps; k++) {
      middles.push({ p: [a[0] + ((c[0] - a[0]) * (k + 0.5)) / steps, a[1] + ((c[1] - a[1]) * (k + 0.5)) / steps], segment: i });
    }
  }
  return middles;
}

/** The lid's top at each point of the line; undefined where the line is not in a cut */
export function cutLid(line: Point[], heightAt: (e: number, n: number) => number | undefined, room: number): number[] | undefined {
  const samples = stepMiddles(line);
  const deep = samples.filter(({ p, segment }) => {
    const floor = heightAt(...p);
    return floor !== undefined && rims(p, direction(line[segment], line[segment + 1]), heightAt)[0] - floor >= MIN_CUT_DEPTH_M;
  }).length;
  if (deep < samples.length * MIN_CUT_SHARE) {
    return undefined;
  }
  return line.map((p, i) => {
    const floor = heightAt(...p) ?? 0;
    const along = direction(line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]);
    return Math.max(rims(p, along, heightAt)[0], floor + room + LID_THICKNESS_M);
  });
}

/**
 * The cut's bottom near the line, rather than the ground under it: the elevation model rounds the cut's sides off, and
 * a way is often mapped on them
 */
export function cutFloor(line: Point[], width: number, heightAt: (e: number, n: number) => number | undefined): number[] {
  const reach = width / 2 + FLOOR_REACH_M;
  return line.map((p, i) => {
    const ground = heightAt(...p) ?? 0;
    if (i === 0 || i === line.length - 1) {
      // where the tunnel leads on
      return ground;
    }
    const [a, c] = [line[i - 1], line[i + 1]];
    const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const [nx, ny] = length > 0 ? [-(c[1] - a[1]) / length, (c[0] - a[0]) / length] : [0, 1];
    let bottom = ground;
    for (let d = -reach; d <= reach; d += SIDE_STEP_M / 2) {
      bottom = Math.min(bottom, heightAt(p[0] + nx * d, p[1] + ny * d) ?? bottom);
    }
    return bottom;
  });
}

function besideCut(line: Point[], width: number, cuts: { way: Way; width: number }[]): { lid: number[]; floor: number[] } | undefined {
  const nearest = (p: Point) => {
    let best: { gap: number; way: Way; at: Point } | undefined;
    for (const cut of cuts) {
      const { distance, at } = nearestOnLine(p, cut.way.line);
      const gap = distance - cut.width / 2 - width / 2;
      if (!best || gap < best.gap) {
        best = { gap, way: cut.way, at };
      }
    }
    return best;
  };
  const samples = stepMiddles(line);
  const beside = samples.filter(({ p }) => (nearest(p)?.gap ?? Infinity) <= MAX_GAP_BESIDE_M).length;
  if (samples.length === 0 || beside < samples.length * MIN_CUT_SHARE) {
    return undefined;
  }
  const lid: number[] = [];
  const floor: number[] = [];
  for (const p of line) {
    const near = nearest(p);
    if (!near?.way.lid || !near.way.floor) {
      return undefined;
    }
    lid.push(deckAt(near.way.line, near.way.lid, p));
    floor.push(deckAt(near.way.line, near.way.floor, p));
  }
  return { lid, floor };
}

/** The bridges' decks run from the ground at their ends, so a lid at the cut's lower rim may be over or under them */
export function fitLidsToDecks(ways: Way[], heightAt: (e: number, n: number) => number | undefined): number {
  const decks = ways.filter((w) => isBridge(w) && w.deck && w.line.length >= 2);
  let count = 0;
  for (const way of ways) {
    const { lid, floor } = way;
    if (!lid || !floor) {
      continue;
    }
    const user = userOf(way);
    const room = FITTED_LID_CLEARANCE_M[user];
    const leastRoom = user === "vehicles" ? MIN_ROAD_CLEARANCE_M : room;
    const width = widthOf(way);
    const lowestDeck = lid.map(() => Infinity);
    for (let i = 0; i + 1 < way.line.length; i++) {
      for (const bridge of decks) {
        for (let k = 0; k + 1 < bridge.line.length; k++) {
          const [a, c] = [bridge.line[k], bridge.line[k + 1]];
          const hit = crossing(a, c, way.line[i], way.line[i + 1], width + 2 * LID_EDGE_M);
          if (hit && bridge.deck) {
            const [from, to] = [bridge.deck[k], bridge.deck[k + 1]];
            const half = hit.half / Math.hypot(c[0] - a[0], c[1] - a[1]);
            const deck = Math.min(...[hit.at - half, hit.at + half].map((t) => from + (to - from) * Math.min(Math.max(t, 0), 1)));
            const p: Point = [a[0] + (c[0] - a[0]) * hit.at, a[1] + (c[1] - a[1]) * hit.at];
            const top = deckAt(way.line, lid, p);
            const h = deck <= top ? deck : Math.min(deck, Math.max(top, rims(p, direction(way.line[i], way.line[i + 1]), heightAt)[1]));
            lowestDeck[i] = Math.min(lowestDeck[i], h);
            lowestDeck[i + 1] = Math.min(lowestDeck[i + 1], h);
          }
        }
      }
    }
    // a boardwalk in the cut has a deck over the floor
    const surface = (j: number) => Math.max(floor[j], way.deck?.[j] ?? -Infinity);
    const fitted = lid.map((h, j) => {
      if (lowestDeck[j] === Infinity) {
        return h;
      }
      const roomUnderDeck = lowestDeck[j] - LID_THICKNESS_M - surface(j);
      return roomUnderDeck >= leastRoom ? lowestDeck[j] : surface(j) + room + LID_THICKNESS_M;
    });
    if (fitted.some((h, i) => h !== lid[i])) {
      way.lid = fitted;
      count++;
    }
  }
  return count;
}

function nearestOnLine(p: Point, line: Point[]): { distance: number; at: Point } {
  let best = { distance: Infinity, at: line[0] };
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, c] = [line[i], line[i + 1]];
    const [dx, dy] = [c[0] - a[0], c[1] - a[1]];
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq > 0 ? Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq, 0), 1) : 0;
    const at: Point = [a[0] + dx * t, a[1] + dy * t];
    const distance = Math.hypot(at[0] - p[0], at[1] - p[1]);
    if (distance < best.distance) {
      best = { distance, at };
    }
  }
  return best;
}

function bridgeOverLids<T extends Way>(ways: T[], tunnels: { way: Way; width: number }[]): number {
  const portals = tunnels.flatMap(({ way }) => [way.line[0], way.line[way.line.length - 1]]);
  const added: T[] = [];
  let count = 0;
  for (const way of ways) {
    if (inTunnel(way) || isBridge(way) || way.lid) {
      continue;
    }
    const along = distancesAlong(way.line);
    const over: [number, number][] = [];
    for (const { way: tunnel, width } of tunnels) {
      for (let i = 0; i + 1 < way.line.length; i++) {
        for (let k = 0; k + 1 < tunnel.line.length; k++) {
          const hit = crossing(way.line[i], way.line[i + 1], tunnel.line[k], tunnel.line[k + 1], width);
          const [a, c] = [way.line[i], way.line[i + 1]];
          const p: Point | undefined = hit && [a[0] + (c[0] - a[0]) * hit.at, a[1] + (c[1] - a[1]) * hit.at];
          // a way meeting the tunnel at its end leads on from it, and does not cross it
          if (hit && p && !portals.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < AT_PORTAL_M)) {
            const at = along[i] + hit.at * (along[i + 1] - along[i]);
            over.push([Math.max(0, at - hit.half), Math.min(along[along.length - 1], at + hit.half)]);
          }
        }
      }
    }
    if (over.length === 0) {
      continue;
    }
    over.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [from, to] of over) {
      const last = merged[merged.length - 1];
      if (last && from <= last[1] + SAMPLE_M) {
        last[1] = Math.max(last[1], to);
      } else {
        merged.push([from, to]);
      }
    }
    const cuts = [0, ...merged.flat(), along[along.length - 1]];
    const pieces: { line: Point[]; bridge: boolean }[] = [];
    for (let j = 0; j + 1 < cuts.length; j++) {
      const piece = lineStretch(way.line, along, cuts[j], cuts[j + 1]);
      if (piece.length >= 2) {
        pieces.push({ line: piece, bridge: j % 2 === 1 });
      }
    }
    const [first, ...rest] = pieces;
    if (!first) {
      continue;
    }
    way.line = first.line;
    if (first.bridge) {
      way.onLid = true;
    }
    for (const piece of rest) {
      added.push({ ...way, line: piece.line, ...(piece.bridge && { onLid: true, overLid: true }) });
    }
    // only once the others are copied from it
    if (first.bridge) {
      way.overLid = true;
    }
    count += merged.length;
  }
  ways.push(...added);
  return count;
}
