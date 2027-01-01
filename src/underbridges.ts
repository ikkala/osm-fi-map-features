// A bridge's deck runs straight from the ground at its ends, which often leaves a way under it too little room. Where
// OSM tells the room there, the deck rises to give it (leastDecks); elsewhere the way goes down into a cut.
import { DeckIndex } from "./deckIndex.ts";
import { distancesAlong, indexBoxes, lineCrossings, lineStretch, MinHeap, nearestOnLine, pointKey, type Point, type Rect } from "./geometry.ts";
import { bounds, type BridgeDeck, type BridgeOutline } from "./osm.ts";
import { firstOf, itemAt, lastOf, pairsOf } from "./sequences.ts";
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
      .map((i) => itemAt(under, i))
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
  const found: Point[] = [firstOf(line)];
  for (const [a, c] of pairsOf(line)) {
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
  const lines = eligible.map((way, index) => {
    const along = distancesAlong(way.line);
    const length = lastOf(along);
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
      const lastD = ds[last];
      const lastPoint = pointOf[last];
      if (lastD !== undefined && lastPoint !== undefined && d - lastD < 1e-6 && (point < 0 || lastPoint >= 0)) {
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
    return { index, way, along, length, ds, pointOf, sampleOf, room: kind === "trams" ? TRAM_CUT_CLEARANCE_M : FIXED_COVER_CLEARANCE_M[kind], grade: way.kind === "steps" ? STAIRS_GRADE : GRADE[kind], group: `${kind}|${way.layer}` };
  });
  type Line = (typeof lines)[number];
  type Place = [line: Line, sample: number];
  // a point shared by the ways of a group is one node, so that paths meeting under a bridge stay joined
  const nodeId = (line: Line, i: number) => {
    const point = itemAt(line.pointOf, i);
    return point >= 0 ? `${line.group}|${pointKey(itemAt(line.way.line, point))}` : `${line.index}:${i}`;
  };
  const members = new Map<string, Place[]>();
  for (const line of lines) {
    line.sampleOf.forEach((i) => {
      const id = nodeId(line, i);
      const list = members.get(id) ?? [];
      if (!list.some(([line2, i2]) => line2 === line && i2 === i)) {
        list.push([line, i]);
      }
      members.set(id, list);
    });
  }
  const membersOf = (id: string, place: Place) => members.get(id) ?? [place];
  const pointAt = (line: Line, i: number): Point => {
    const d = itemAt(line.ds, i);
    return firstOf(lineStretch(line.way.line, line.along, d, d));
  };
  const grounds = new Map<string, number | undefined>();
  const groundOf = (line: Line, i: number) => {
    const id = nodeId(line, i);
    if (!grounds.has(id)) {
      grounds.set(id, heightAt(...pointAt(line, i)));
    }
    return grounds.get(id);
  };
  const needs = new Map<string, { floor: number; osm: string; room: number }>();
  for (const line of lines) {
    for (let i = 0; i < line.ds.length; i++) {
      const deck = deckOver(pointAt(line, i), line.way.layer);
      const ground = deck && groundOf(line, i);
      if (!deck || ground === undefined) {
        continue;
      }
      const underside = deck.deck - DECK_THICKNESS_M;
      const taggedRoom = line.way.clearance ?? deck.taggedRoom;
      if (taggedRoom !== undefined && underside - ground >= taggedRoom - 1e-6) {
        continue;
      }
      const floor = Math.max(underside - line.room, ground - MAX_DEPTH_M);
      const id = nodeId(line, i);
      if (ground - floor > MIN_DEPTH_M && floor < (needs.get(id)?.floor ?? Infinity)) {
        needs.set(id, { floor, osm: deck.osm, room: underside - floor });
      }
    }
  }
  if (needs.size === 0) {
    return 0;
  }
  const needAt = new Map<string, Place>();
  for (const line of lines) {
    line.ds.forEach((_, i) => {
      const id = nodeId(line, i);
      if (needs.has(id) && !needAt.has(id)) {
        needAt.set(id, [line, i]);
      }
    });
  }
  // a cut's source is the places under one bridge's deck along the ways of one group
  const sourceOf = (id: string) => `${needs.get(id)?.osm}|${needAt.get(id)?.[0].group}`;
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
      const place = at.get(id);
      const ground = place && groundOf(...place);
      return ground !== undefined && (floors.get(id) ?? Infinity) < ground - MIN_DEPTH_M;
    };
    const neighbours = (id: string): { id: string; place: Place; d: number }[] => {
      const place = at.get(id);
      return (place ? membersOf(id, place) : []).flatMap(([line, i]) =>
        [i - 1, i + 1].filter((j) => j >= 0 && j < line.ds.length).map((j) => ({ id: nodeId(line, j), place: [line, j], d: Math.abs(itemAt(line.ds, j) - itemAt(line.ds, i)) })),
      );
    };
    const from = new Map<string, { floor: number; d: number }>();
    for (let top = heap.pop(); top; top = heap.pop()) {
      const place = at.get(top.item);
      if (!place || top.value > (floors.get(top.item) ?? Infinity) || !inCut(top.item)) {
        continue;
      }
      const [{ grade }] = place;
      const source = from.get(top.item) ?? { floor: top.value, d: 0 };
      for (const next of neighbours(top.item)) {
        const d = source.d + next.d;
        const floor = source.floor + (eased ? rise(grade, d) : grade * d);
        if (floor < (floors.get(next.id) ?? Infinity)) {
          floors.set(next.id, floor);
          at.set(next.id, next.place);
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
      for (const id of ids) {
        if (inCut(id)) {
          for (const next of neighbours(id)) {
            if (!done.has(next.id) && floors.has(next.id)) {
              done.add(next.id);
              ids.push(next.id);
            }
          }
        }
      }
      // a junction or a level crossing in the cut would be left over it
      const wrong = ids.some((id) => {
        const place = at.get(id);
        if (!place || chosen.has(id)) {
          return true;
        }
        const [line, i] = place;
        const list = membersOf(id, place);
        const endsHere = list.length === 1 && (i === 0 || i === line.ds.length - 1);
        if (endsHere) {
          return true;
        }
        const point = itemAt(line.pointOf, i);
        const mine = new Set<Way>(list.map(([{ way }]) => way));
        return point >= 0 && [...(usedBy.get(pointKey(itemAt(line.way.line, point))) ?? [])].some((way) => !mine.has(way));
      });
      cuts.push({ ids, wrong, sources: new Set(ids.filter((id) => needs.has(id)).map(sourceOf)) });
    }
    return { cuts, floors, at };
  };
  // each source is tried alone first, so that one whose cut is wrong costs the others nothing; those left out try again
  // with ramps that do not ease out of the bottom, which are shorter
  const samplesInCuts = new Map<Line, Set<number>>();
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
          const place = at.get(id);
          for (const [line, i] of place ? membersOf(id, place) : []) {
            samplesInCuts.set(line, (samplesInCuts.get(line) ?? new Set<number>()).add(i));
          }
        }
      }
      break;
    }
    tried = failed;
  }
  // the needs of the ways meeting a cut may leave its floor a ridge between two lower places
  for (const [line, samples] of samplesInCuts) {
    const run = [...samples].sort((x, y) => x - y).filter((i) => membersOf(nodeId(line, i), [line, i]).length === 1);
    const { ds } = line;
    for (let moved = true; moved; ) {
      moved = false;
      for (const i of run) {
        const [before, after] = [i - 1, i + 1];
        const [hb, h, ha] = [before, i, after].map((k) => (samples.has(k) ? chosen.get(nodeId(line, k)) : undefined));
        const ground = groundOf(line, i);
        if (hb === undefined || h === undefined || ha === undefined || ground === undefined) {
          continue;
        }
        const start = itemAt(ds, before);
        const straight = hb + ((ha - hb) * (itemAt(ds, i) - start)) / (itemAt(ds, after) - start);
        if (h > straight + 1e-6 && h < ground - MIN_DEPTH_M) {
          chosen.set(nodeId(line, i), straight);
          moved = true;
        }
      }
    }
  }
  const added: T[] = [];
  for (const [line, samples] of samplesInCuts) {
    const { way, along, length, ds, pointOf } = line;
    const runs: [first: number, last: number][] = [];
    for (const i of [...samples].sort((x, y) => x - y)) {
      const run = runs.at(-1);
      if (run && run[1] === i - 1) {
        run[1] = i;
      } else {
        runs.push([i, i]);
      }
    }
    const pieces: { line: Point[]; floor?: number[]; room?: number }[] = [];
    let from = 0;
    for (const [a, b] of runs.filter(([a, b]) => b > a)) {
      pieces.push({ line: lineStretch(way.line, along, from, itemAt(ds, a)) });
      // with every sample kept, the tiles' rounded heights and coordinates would make a ramp waver
      const run: number[] = [];
      for (let i = a; i <= b; i++) {
        run.push(i);
      }
      const heightOf = (i: number) => Math.min(chosen.get(nodeId(line, i)) ?? Infinity, groundOf(line, i) ?? Infinity);
      const kept = simplified(run.map((i) => ({ i, x: itemAt(ds, i), y: heightOf(i), must: itemAt(pointOf, i) >= 0 })), FLOOR_TOLERANCE_M);
      pieces.push({
        line: kept.map(({ i }) => pointAt(line, i)),
        floor: kept.map(({ y }) => y),
        room: Math.min(line.room, ...run.map((i) => needs.get(nodeId(line, i))?.room ?? Infinity)),
      });
      from = itemAt(ds, b);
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
function simplified<T extends { x: number; y: number; must: boolean }>(places: T[], tolerance: number): T[] {
  const last = places.length - 1;
  const keep = new Set<number>([0, last]);
  const spans: [number, number][] = [];
  let start = 0;
  for (const [k, { must }] of places.entries()) {
    if (k > 0 && (k === last || must)) {
      keep.add(k);
      spans.push([start, k]);
      start = k;
    }
  }
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [s, e] = span;
    const [{ x: xs, y: ys }, { x: xe, y: ye }] = [itemAt(places, s), itemAt(places, e)];
    let worst = -1;
    let most = tolerance;
    for (let k = s + 1; k < e; k++) {
      const { x, y } = itemAt(places, k);
      const off = Math.abs(y - (ys + ((ye - ys) * (x - xs)) / (xe - xs || 1)));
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
  return places.filter((_, k) => keep.has(k));
}

function rise(grade: number, d: number): number {
  const eased = grade / (2 * EASE_PER_M);
  return d < eased ? EASE_PER_M * d * d : EASE_PER_M * eased * eased + grade * (d - eased);
}
