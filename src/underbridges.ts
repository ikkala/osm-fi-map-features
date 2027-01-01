// A bridge's deck runs straight from the ground at its ends, which often leaves a way under it too little room. Where
// OSM tells the room there, the deck rises to give it (leastDecks); elsewhere the way goes down into a cut.
import { DeckIndex } from "./deckIndex.ts";
import { indexBoxes, lineCrossings, lineStretch, MinHeap, nearestOnLine, pointKey, type Point, type Rect } from "./geometry.ts";
import { bounds, type BridgeDeck, type BridgeOutline } from "./osm.ts";
import { DECK_EDGE_M, DECK_THICKNESS_M, GRADE, STAIRS_GRADE, isRoad, FIXED_COVER_CLEARANCE_M, TRAM_CUT_CLEARANCE_M, TRAMWAYS, userOf, widthOf, type Way } from "./ways.ts";
import { inTunnel, isBridge, offStructures } from "./profile.ts";

/** A ramp rises this times d² meters d meters from a cut's bottom, until it has its grade */
const EASE_PER_M = 0.0012;
const FLOOR_TOLERANCE_M = 0.02;
/** Where the room would need more, this deep still leaves more of it than the ground would */
const MAX_DEPTH_M = 3;
const SAMPLE_M = 1;
const MIN_DEPTH_M = 0.05;

export function leastDecks(ways: readonly Way[], heightAt: (e: number, n: number) => number | undefined): Map<Way, { p: Point; h: number }[]> {
  const bridges = ways.filter((w) => isBridge(w) && !(isRoad(w) && w.boardwalk) && w.line.length >= 2);
  const under = ways.filter((w) => !isBridge(w) && !inTunnel(w) && w.line.length >= 2);
  const boxOf = (w: Way): Rect => {
    const box = bounds(w.line);
    const half = widthOf(w) / 2;
    return { minX: box.minX - half, minY: box.minY - half, maxX: box.maxX + half, maxY: box.maxY + half };
  };
  const boxes = under.map(boxOf);
  const nearBox = boxes.length > 0 ? indexBoxes(boxes, bounds(boxes.flatMap((r): Point[] => [[r.minX, r.minY], [r.maxX, r.maxY]]))) : () => [];
  const least = new Map<Way, { p: Point; h: number }[]>();
  for (const bridge of bridges) {
    const half = widthOf(bridge) / 2 + DECK_EDGE_M;
    const box = boxOf(bridge);
    const candidates = nearBox({ minX: box.minX - half, minY: box.minY - half, maxX: box.maxX + half, maxY: box.maxY + half })
      .map((i) => under[i])
      .filter((w) => w.layer < Math.max(bridge.layer, 1) && (w.clearance ?? bridge.roomUnder) !== undefined && !meets(w, bridge))
      .map((way) => ({ way, at: lineCrossings(bridge.line, way.line), reach: widthOf(way) / 2 + half }))
      .filter(({ at }) => at.length > 0);
    if (candidates.length === 0) {
      continue;
    }
    const found: { p: Point; h: number }[] = [];
    for (const p of samples(bridge.line)) {
      let h = -Infinity;
      for (const { way, at, reach } of candidates) {
        const room = way.clearance ?? bridge.roomUnder ?? 0;
        const { distance, point } = nearestOnLine(way.line, p);
        const isUnder = distance <= reach && at.some((x) => Math.hypot(x[0] - point[0], x[1] - point[1]) <= reach);
        const ground = isUnder ? heightAt(...point) : undefined;
        if (ground !== undefined) {
          h = Math.max(h, ground + room + DECK_THICKNESS_M);
        }
      }
      if (h > -Infinity) {
        found.push({ p, h });
      }
    }
    if (found.length > 0) {
      least.set(bridge, found);
    }
  }
  return least;
}

function meets(a: Way, b: Way): boolean {
  const points = new Set(a.line.map(pointKey));
  return b.line.some((p) => points.has(pointKey(p)));
}

function samples(line: Point[]): Point[] {
  const found: Point[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [a, c] = [line[i - 1], line[i]];
    const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
    for (let d = SAMPLE_M; d < length; d += SAMPLE_M) {
      found.push([a[0] + ((c[0] - a[0]) * d) / length, a[1] + ((c[1] - a[1]) * d) / length]);
    }
    found.push(c);
  }
  return found;
}

/**
 * Undefined where a deck does not limit it. Tramways' own bridges are left out, as their outlines reach over the
 * tramway's ways beside the bridge; so is a deck that would need a deeper cut, the tramway's own or an error in the data.
 */
export function tramBedCeiling(
  bridges: Way[],
  outlines: BridgeOutline[],
  heightAt: (e: number, n: number) => number | undefined,
): (p: Point, layer: number) => number | undefined {
  const decks = new DeckIndex(bridges.filter((b) => !TRAMWAYS.has(b.kind)), outlines);
  return (p, layer) => {
    const deck = decks.over(p, layer);
    const ground = heightAt(...p);
    if (!deck || ground === undefined) {
      return undefined;
    }
    const ceiling = deck.deck - DECK_THICKNESS_M - FIXED_COVER_CLEARANCE_M.trams;
    return ground - ceiling <= MAX_DEPTH_M ? ceiling : undefined;
  };
}

/** `bridgesOverCuts` gets OSM ids: a cut may tell of a bridge's ends too low in the model. Returns how many cuts. */
export function lowerUnderBridges<T extends Way>(
  ways: T[],
  bridges: Way[],
  outlines: BridgeOutline[],
  heightAt: (e: number, n: number) => number | undefined,
  bridgesOverCuts: Set<string> = new Set(),
  others: Way[] = ways,
  decks?: BridgeDeck[],
): number {
  const index = new DeckIndex(bridges, outlines, decks);
  const deckOver = (p: Point, layer: number) => index.over(p, layer);
  const eligible = ways.filter((w) => offStructures(w) && w.line.length >= 2);
  // `point` and `pointOf` are -1 for a sample between the way's points
  const lines = eligible.map((way) => {
    const along = [0];
    for (let i = 1; i < way.line.length; i++) {
      along.push(along[i - 1] + Math.hypot(way.line[i][0] - way.line[i - 1][0], way.line[i][1] - way.line[i - 1][1]));
    }
    const length = along[along.length - 1];
    const marks = along.map((d, point) => ({ d, point }));
    for (let d = 0; d < length; d += SAMPLE_M) {
      marks.push({ d, point: -1 });
    }
    // the way's own point before a sample in the same place: ways join only at their points
    marks.sort((a, b) => a.d - b.d || b.point - a.point);
    const ds: number[] = [];
    const pointOf: number[] = [];
    const sampleOf: number[] = [];
    for (const { d, point } of marks) {
      const last = ds.length - 1;
      if (last >= 0 && d - ds[last] < 1e-6 && (point < 0 || pointOf[last] >= 0)) {
        if (point >= 0) {
          sampleOf[point] = last;
        }
        continue;
      }
      ds.push(d);
      pointOf.push(point);
      if (point >= 0) {
        sampleOf[point] = ds.length - 1;
      }
    }
    const kind = userOf(way);
    return { way, along, length, ds, pointOf, sampleOf, room: kind === "trams" ? TRAM_CUT_CLEARANCE_M : FIXED_COVER_CLEARANCE_M[kind], grade: way.kind === "steps" ? STAIRS_GRADE : GRADE[kind], group: `${kind}|${way.layer}` };
  });
  // a point shared by the ways of a group is one node, so that paths meeting under a bridge stay joined
  const nodeId = (w: number, i: number) => {
    const line = lines[w];
    const point = line.pointOf[i];
    return point >= 0 ? `${line.group}|${pointKey(line.way.line[point])}` : `${w}:${i}`;
  };
  const members = new Map<string, [number, number][]>();
  lines.forEach((line, w) => {
    line.sampleOf.forEach((i) => {
      const id = nodeId(w, i);
      const list = members.get(id) ?? [];
      if (!list.some(([w2, i2]) => w2 === w && i2 === i)) {
        list.push([w, i]);
      }
      members.set(id, list);
    });
  });
  const membersOf = (id: string, w: number, i: number) => members.get(id) ?? [[w, i]];
  const pointAt = (w: number, i: number): Point => lineStretch(lines[w].way.line, lines[w].along, lines[w].ds[i], lines[w].ds[i])[0];
  const grounds = new Map<string, number | undefined>();
  const groundOf = (w: number, i: number) => {
    const id = nodeId(w, i);
    if (!grounds.has(id)) {
      grounds.set(id, heightAt(...pointAt(w, i)));
    }
    return grounds.get(id);
  };
  const needs = new Map<string, { floor: number; osm: string; room: number }>();
  lines.forEach((line, w) => {
    for (let i = 0; i < line.ds.length; i++) {
      const deck = deckOver(pointAt(w, i), line.way.layer);
      const ground = deck && groundOf(w, i);
      if (!deck || ground === undefined) {
        continue;
      }
      const underside = deck.deck - DECK_THICKNESS_M;
      const taggedRoom = line.way.clearance ?? deck.taggedRoom;
      if (taggedRoom !== undefined && underside - ground >= taggedRoom - 1e-6) {
        continue;
      }
      const floor = Math.max(underside - line.room, ground - MAX_DEPTH_M);
      const id = nodeId(w, i);
      if (ground - floor > MIN_DEPTH_M && floor < (needs.get(id)?.floor ?? Infinity)) {
        needs.set(id, { floor, osm: deck.osm, room: underside - floor });
      }
    }
  });
  if (needs.size === 0) {
    return 0;
  }
  const needAt = new Map<string, [number, number]>();
  for (const [w, line] of lines.entries()) {
    line.ds.forEach((_, i) => {
      const id = nodeId(w, i);
      if (needs.has(id) && !needAt.has(id)) {
        needAt.set(id, [w, i]);
      }
    });
  }
  // a cut's source is the places under one bridge's deck along the ways of one group
  const sourceOf = (id: string) => `${needs.get(id)?.osm}|${lines[(needAt.get(id) ?? [0])[0]].group}`;
  const spread = (eased: boolean, sources: ReadonlySet<string>) => {
    const floors = new Map<string, number>();
    const at = new Map(needAt);
    const heap = new MinHeap<string>();
    for (const [id, { floor }] of needs) {
      if (sources.has(sourceOf(id))) {
        floors.set(id, floor);
        heap.push(id, floor);
      }
    }
    const inCut = (id: string) => {
      const [w, i] = at.get(id) ?? [-1, -1];
      const ground = w >= 0 ? groundOf(w, i) : undefined;
      return ground !== undefined && (floors.get(id) ?? Infinity) < ground - MIN_DEPTH_M;
    };
    const neighbours = (id: string): { id: string; w: number; i: number; d: number }[] => {
      const [w0, i0] = at.get(id) ?? [-1, -1];
      return membersOf(id, w0, i0).flatMap(([w, i]) =>
        [i - 1, i + 1].filter((j) => j >= 0 && j < lines[w].ds.length).map((j) => ({ id: nodeId(w, j), w, i: j, d: Math.abs(lines[w].ds[j] - lines[w].ds[i]) })),
      );
    };
    const from = new Map<string, { floor: number; d: number }>();
    for (let top = heap.pop(); top; top = heap.pop()) {
      if (top.value > (floors.get(top.item) ?? Infinity) || !inCut(top.item)) {
        continue;
      }
      const [w0] = at.get(top.item) ?? [0];
      const { grade } = lines[w0];
      const source = from.get(top.item) ?? { floor: top.value, d: 0 };
      for (const next of neighbours(top.item)) {
        const d = source.d + next.d;
        const floor = source.floor + (eased ? rise(grade, d) : grade * d);
        if (floor < (floors.get(next.id) ?? Infinity)) {
          floors.set(next.id, floor);
          at.set(next.id, [next.w, next.i]);
          from.set(next.id, { floor: source.floor, d });
          heap.push(next.id, floor);
        }
      }
    }
    return { floors, at, inCut, neighbours };
  };
  const usedBy = new Map<string, Set<Way>>();
  for (const way of [...ways, ...others]) {
    for (const p of way.line) {
      usedBy.set(pointKey(p), (usedBy.get(pointKey(p)) ?? new Set<Way>()).add(way));
    }
  }
  const cutsOf = (eased: boolean, sources: ReadonlySet<string>) => {
    const { floors, at, inCut, neighbours } = spread(eased, sources);
    const done = new Set<string>();
    const cuts: { ids: string[]; wrong: boolean; sources: Set<string> }[] = [];
    for (const start of floors.keys()) {
      if (done.has(start) || !inCut(start)) {
        continue;
      }
      const ids = [start];
      done.add(start);
      for (let k = 0; k < ids.length; k++) {
        if (inCut(ids[k])) {
          for (const next of neighbours(ids[k])) {
            if (!done.has(next.id) && floors.has(next.id)) {
              done.add(next.id);
              ids.push(next.id);
            }
          }
        }
      }
      // a junction or a level crossing in the cut would be left over it
      const wrong = ids.some((id) => {
        if (chosen.has(id)) {
          return true;
        }
        const [w0, i0] = at.get(id) ?? [0, 0];
        const list = membersOf(id, w0, i0);
        const endsHere = list.length === 1 && (i0 === 0 || i0 === lines[w0].ds.length - 1);
        if (endsHere) {
          return true;
        }
        const point = lines[w0].pointOf[i0];
        const mine = new Set<Way>(list.map(([w]) => lines[w].way));
        return point >= 0 && [...(usedBy.get(pointKey(lines[w0].way.line[point])) ?? [])].some((way) => !mine.has(way));
      });
      cuts.push({ ids, wrong, sources: new Set(ids.filter((id) => needs.has(id)).map(sourceOf)) });
    }
    return { cuts, floors, at };
  };
  // each source is tried alone first, so that one whose cut is wrong costs the others nothing; those left out try again
  // with ramps that do not ease out of the bottom, which are shorter
  const samplesInCuts = new Map<number, Set<number>>();
  const chosen = new Map<string, number>();
  let count = 0;
  let tried = new Set([...needs.keys()].map(sourceOf));
  for (const eased of [true, false]) {
    const failed = new Set<string>();
    const good = new Set([...tried].filter((source) => cutsOf(eased, new Set([source])).cuts.every((cut) => !cut.wrong)));
    tried.forEach((source) => good.has(source) || failed.add(source));
    for (;;) {
      const { cuts, floors, at } = cutsOf(eased, good);
      const bad = cuts.filter((cut) => cut.wrong);
      if (bad.length > 0) {
        for (const source of bad.flatMap((cut) => [...cut.sources])) {
          good.delete(source);
          failed.add(source);
        }
        continue;
      }
      for (const { ids } of cuts) {
        count++;
        for (const id of ids) {
          const need = needs.get(id);
          if (need) {
            bridgesOverCuts.add(need.osm);
          }
          const floor = floors.get(id);
          if (floor !== undefined) {
            chosen.set(id, floor);
          }
          const [w0, i0] = at.get(id) ?? [0, 0];
          for (const [w, i] of membersOf(id, w0, i0)) {
            samplesInCuts.set(w, (samplesInCuts.get(w) ?? new Set<number>()).add(i));
          }
        }
      }
      break;
    }
    tried = failed;
  }
  // the needs of the ways meeting a cut may leave its floor a ridge between two lower places
  for (const [w, samples] of samplesInCuts) {
    const run = [...samples].sort((x, y) => x - y).filter((i) => membersOf(nodeId(w, i), w, i).length === 1);
    const { ds } = lines[w];
    for (let moved = true; moved; ) {
      moved = false;
      for (const i of run) {
        const [before, after] = [i - 1, i + 1];
        const [hb, h, ha] = [chosen.get(nodeId(w, before)), chosen.get(nodeId(w, i)), chosen.get(nodeId(w, after))];
        const ground = groundOf(w, i);
        if (hb === undefined || h === undefined || ha === undefined || ground === undefined || !samples.has(before) || !samples.has(after)) {
          continue;
        }
        const line = hb + ((ha - hb) * (ds[i] - ds[before])) / (ds[after] - ds[before]);
        if (h > line + 1e-6 && h < ground - MIN_DEPTH_M) {
          chosen.set(nodeId(w, i), line);
          moved = true;
        }
      }
    }
  }
  const added: T[] = [];
  for (const [w, samples] of samplesInCuts) {
    const { way, along, length, ds, pointOf } = lines[w];
    const runs: [number, number][] = [];
    for (let i = 0; i < ds.length; i++) {
      if (samples.has(i) && samples.has(i - 1) && runs.length > 0 && runs[runs.length - 1][1] === i - 1) {
        runs[runs.length - 1][1] = i;
      } else if (samples.has(i)) {
        runs.push([i, i]);
      }
    }
    const pieces: { line: Point[]; floor?: number[]; room?: number }[] = [];
    let from = 0;
    for (const [a, b] of runs.filter(([a, b]) => b > a)) {
      pieces.push({ line: lineStretch(way.line, along, from, ds[a]) });
      // with every sample kept, the tiles' rounded heights and coordinates would make a ramp waver
      const run: number[] = [];
      for (let i = a; i <= b; i++) {
        run.push(i);
      }
      const heightOf = (i: number) => Math.min(chosen.get(nodeId(w, i)) ?? Infinity, groundOf(w, i) ?? Infinity);
      const kept = simplified(run, (i) => ds[i], heightOf, FLOOR_TOLERANCE_M, (i) => pointOf[i] >= 0);
      pieces.push({
        line: kept.map((i) => pointAt(w, i)),
        floor: kept.map(heightOf),
        room: Math.min(lines[w].room, ...run.map((i) => needs.get(nodeId(w, i))?.room ?? Infinity)),
      });
      from = ds[b];
    }
    pieces.push({ line: lineStretch(way.line, along, from, length) });
    const [head, ...rest] = pieces.filter((p) => p.line.length >= 2);
    if (!head) {
      continue;
    }
    for (const piece of rest) {
      const copy = { ...way, line: piece.line };
      if (piece.floor) {
        copy.floor = piece.floor;
        if (isRoad(copy) && piece.room !== undefined) {
          copy.room = piece.room;
        }
      }
      added.push(copy);
    }
    way.line = head.line;
    if (head.floor) {
      way.floor = head.floor;
      if (isRoad(way) && head.room !== undefined) {
        way.room = head.room;
      }
    }
  }
  ways.push(...added);
  return count;
}

/** Douglas-Peucker */
function simplified(indices: number[], x: (i: number) => number, y: (i: number) => number, tolerance: number, must: (i: number) => boolean): number[] {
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
    let most = tolerance;
    for (let k = s + 1; k < e; k++) {
      const off = Math.abs(y(indices[k]) - (ys + ((ye - ys) * (x(indices[k]) - xs)) / (xe - xs || 1)));
      if (off > most) {
        most = off;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep.add(worst);
      spans.push([s, worst], [worst, e]);
    }
  }
  return indices.filter((_, k) => keep.has(k));
}

function rise(grade: number, d: number): number {
  const eased = grade / (2 * EASE_PER_M);
  return d < eased ? EASE_PER_M * d * d : EASE_PER_M * eased * eased + grade * (d - eased);
}
