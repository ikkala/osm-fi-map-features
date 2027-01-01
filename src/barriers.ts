// In OSM a fence often runs on over a path with no opening of its own. A parapet, and a railing on a layer over the
// ground, stand on a bridge's deck, over the ways passing under it: they open at their gates alone.
import { crossing, distancesAlong, distanceToSegment, pointKey, rectsMeet, type Point } from "./geometry.ts";
import { deckAt } from "./bridges.ts";
import { DeckIndex } from "./deckIndex.ts";
import { bounds, type Barrier, type Gate, type MapFeatures } from "./osm.ts";
import { inTunnel, isBridge, profileOf } from "./profile.ts";
import { itemAt, lastOf, pairsOf } from "./sequences.ts";
import { ROOM_SIDE_M, widthOf } from "./ways.ts";

const OPENING_MARGIN_M = 0.4;
const GATE_IN_BARRIER_M = 1;
const GATE_ALONG_COS = Math.cos(Math.PI / 4);
const ON_DECK_M = 1.5;
const MIN_OVER_GROUND_M = 1;
/** Farther out of the deck's edge than other barriers, as a bridge is often wider than its width in OSM */
const RAILING_ON_DECK_M = 2.5;
const CROSSING_SINE = 0.5;
const MIN_UNDER_DECK_M = 0.5;
const SAMPLE_M = 1;
/** A barrier crossing a tunnel's line this near its end is the wall its portal is in */
const PORTAL_M = 3;
const MIN_PIECE_M = 0.3;

/** Run after streets.ts, which finds the features' gates */
export function openBarriers(features: MapFeatures): number {
  const ways = [
    ...[...features.roads.map((r) => ({ line: r.line, width: r.width, offGround: isBridge(r) || inTunnel(r) })), ...features.rails.map((r) => ({ line: r.line, width: widthOf(r), offGround: isBridge(r) || inTunnel(r) }))]
      .filter((w) => !w.offGround && w.line.length >= 2),
    ...portals(features),
  ].map((w) => ({ ...w, box: bounds(w.line) }));
  let openings = 0;
  const pieces: Barrier[] = [];
  for (const barrier of features.barriers) {
    const box = bounds(barrier.line);
    const lengths = distancesAlong(barrier.line);
    const cuts: [number, number][] = [];
    for (const way of barrier.parapet || bridgeRailing(barrier) ? [] : ways) {
      if (!rectsMeet(way.box, box)) {
        continue;
      }
      const waySegments = pairsOf(way.line);
      for (const [i, [a, c]] of pairsOf(barrier.line).entries()) {
        for (const [p, q] of waySegments) {
          const hit = crossing(a, c, p, q, way.width + OPENING_MARGIN_M);
          if (hit) {
            const start = itemAt(lengths, i);
            const at = start + hit.at * (itemAt(lengths, i + 1) - start);
            cuts.push([at - hit.half, at + hit.half]);
          }
        }
      }
    }
    for (const gate of features.gates) {
      cuts.push(...gateCuts(barrier.line, lengths, gate));
    }
    openings += cuts.length;
    for (const line of cutOut(barrier.line, lengths, cuts)) {
      pieces.push({ ...barrier, line });
    }
  }
  features.barriers = pieces;
  return openings;
}

function portals(features: MapFeatures): { line: Point[]; width: number }[] {
  const tunnels = [...features.roads, ...features.rails].filter((w) => profileOf(w).kind === "bored" && w.line.length >= 2);
  const points = new Map<string, number>();
  for (const way of tunnels) {
    for (const p of new Set(way.line.map(pointKey))) {
      points.set(p, (points.get(p) ?? 0) + 1);
    }
  }
  const result: { line: Point[]; width: number }[] = [];
  for (const way of tunnels) {
    const width = widthOf(way) + ROOM_SIDE_M * 2;
    for (const line of [way.line, [...way.line].reverse()]) {
      const lengths = distancesAlong(line);
      const [end, next] = [itemAt(line, 0), itemAt(line, 1)];
      const length = Math.hypot(next[0] - end[0], next[1] - end[1]);
      if ((points.get(pointKey(end)) ?? 0) < 2 && length > 0) {
        const out: Point = [end[0] - ((next[0] - end[0]) / length) * PORTAL_M, end[1] - ((next[1] - end[1]) / length) * PORTAL_M];
        result.push({ line: [out, ...between(line, lengths, 0, Math.min(PORTAL_M, lastOf(lengths)))], width });
      }
    }
  }
  return result;
}

function bridgeRailing(barrier: Barrier): boolean {
  return barrier.kind === "fence" && barrier.material === "railing" && (barrier.layer ?? 0) > 0;
}

/**
 * A barrier stands on the ground, which is under the deck where it runs along a bridge: those stretches are left out,
 * a railing's kept as onDeck. A railing on a layer has none on the ground, across what passes under the bridge.
 */
export function leaveOutOnDecks(features: MapFeatures, heightAt: (e: number, n: number) => number | undefined): number {
  const decks = new DeckIndex([...features.roads, ...features.rails]);
  let leftOut = 0;
  const pieces: Barrier[] = [];
  for (const barrier of features.barriers) {
    if (barrier.parapet) {
      pieces.push(barrier);
      continue;
    }
    const raised = bridgeRailing(barrier);
    const out = raised ? RAILING_ON_DECK_M : ON_DECK_M;
    const lengths = distancesAlong(barrier.line);
    const total = lastOf(lengths);
    const cuts: [number, number][] = [];
    const samplesAlongM = Array.from({ length: Math.ceil(total / SAMPLE_M) + 1 }, (_, i) => Math.min(i * SAMPLE_M, total));
    for (const d of samplesAlongM) {
      const p = pointAt(barrier.line, lengths, d);
      const from = pointAt(barrier.line, lengths, Math.max(0, d - SAMPLE_M / 2));
      const to = pointAt(barrier.line, lengths, Math.min(total, d + SAMPLE_M / 2));
      const ground = heightAt(...p);
      const on = decks.coversNear(p, out).some(({ kind, line, heights, half, edge, segment: nearest, distance }) => {
        const across = half + edge;
        const high = ground !== undefined && (deckAt(line, heights, p) - ground >= MIN_OVER_GROUND_M || raised);
        if (kind === "lid") {
          return distance <= across + ON_DECK_M && high;
        }
        // it holds up the ground under the bridge
        if (barrier.kind === "retaining_wall") {
          return false;
        }
        if (sineBetween(from, to, itemAt(line, nearest), itemAt(line, nearest + 1)) >= CROSSING_SINE) {
          // it passes under the deck, unless the deck is too low for it, as where the bridge lands
          return distance <= across && ground !== undefined && deckAt(line, heights, p) - ground < barrier.height + MIN_UNDER_DECK_M;
        }
        return distance <= across + out && high;
      });
      if (on) {
        const last = cuts[cuts.length - 1];
        if (last && d - SAMPLE_M <= last[1]) {
          last[1] = Math.min(total, d + SAMPLE_M / 2);
        } else {
          cuts.push([Math.max(0, d - SAMPLE_M / 2), Math.min(total, d + SAMPLE_M / 2)]);
        }
      }
    }
    const off = cutOut(barrier.line, lengths, cuts);
    if (raised) {
      leftOut += off.length;
    } else if (cuts.length === 0) {
      pieces.push(barrier);
      continue;
    } else {
      pieces.push(...off.map((line) => ({ ...barrier, line })));
    }
    leftOut += cuts.length;
    if (barrier.kind === "fence" && barrier.material === "railing") {
      for (const [from, to] of cuts) {
        const line = between(barrier.line, lengths, from, to);
        if (line.length >= 2) {
          pieces.push({ ...barrier, line, onDeck: true });
        }
      }
    }
  }
  features.barriers = pieces;
  return leftOut;
}

function sineBetween(a: Point, b: Point, c: Point, d: Point): number {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const lengths = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return lengths > 0 ? Math.abs(ux * vy - uy * vx) / lengths : 0;
}

function gateCuts(line: Point[], lengths: number[], gate: Gate): [number, number][] {
  const [ue, un] = [Math.cos((gate.across * Math.PI) / 180), Math.sin((gate.across * Math.PI) / 180)];
  const posts: Point[] = [-1, 1].map((side) => [gate.point[0] + (ue * side * gate.width) / 2, gate.point[1] + (un * side * gate.width) / 2]);
  const cuts: [number, number][] = [];
  for (const [i, [a, b]] of pairsOf(line).entries()) {
    const start = itemAt(lengths, i);
    const length = itemAt(lengths, i + 1) - start;
    if (length <= 0 || distanceToSegment(gate.point, a, b) > GATE_IN_BARRIER_M) {
      continue;
    }
    const [de, dn] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    // a gate across the barrier, as one between it and a wall, is no opening in it
    if (Math.abs(ue * de + un * dn) < GATE_ALONG_COS) {
      continue;
    }
    const along = posts.map((p) => (p[0] - a[0]) * de + (p[1] - a[1]) * dn);
    const [from, to] = [Math.max(0, Math.min(...along)), Math.min(length, Math.max(...along))];
    if (to > from) {
      cuts.push([start + from, start + to]);
    }
  }
  return cuts;
}

export function cutOut(line: Point[], lengths: number[], cutsAlongM: [number, number][]): Point[][] {
  const total = lastOf(lengths);
  const sorted = [...cutsAlongM].sort((a, b) => a[0] - b[0]);
  const kept: [number, number][] = [];
  let from = 0;
  for (const [a, b] of sorted) {
    if (a > from) {
      kept.push([from, Math.min(a, total)]);
    }
    from = Math.max(from, b);
  }
  if (from < total) {
    kept.push([from, total]);
  }
  return kept.filter(([a, b]) => b - a >= MIN_PIECE_M).map(([a, b]) => between(line, lengths, a, b));
}

function between(line: Point[], lengths: number[], fromM: number, toM: number): Point[] {
  const inside = line.filter((_, i) => {
    const d = itemAt(lengths, i);
    return d > fromM && d < toM;
  });
  return [pointAt(line, lengths, fromM), ...inside, pointAt(line, lengths, toM)];
}

function pointAt(line: Point[], lengths: number[], d: number): Point {
  let i = 0;
  while (i + 2 < lengths.length && itemAt(lengths, i + 1) < d) {
    i++;
  }
  const start = itemAt(lengths, i);
  const span = itemAt(lengths, i + 1) - start;
  const t = span > 0 ? (d - start) / span : 0;
  const [a, c] = [itemAt(line, i), itemAt(line, i + 1)];
  return [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
}
