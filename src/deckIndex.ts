// A bridge way's deck runs along its line; an outline's is its pieces once they are built (setOutlineDecks), before that
// the nearest bridge way's.
import { deckAt } from "./bridges.ts";
import { distanceToSegment, indexBoxes, nearestOnLine, pointInPolygon, type Point, type Rect } from "./geometry.ts";
import { bounds, type BridgeDeck, type BridgeOutline } from "./osm.ts";
import { DECK_EDGE_M, LID_EDGE_M, widthOf, type Way } from "./ways.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { itemAt, pairsOf } from "./sequences.ts";

const OUTLINE_REACH_M = 30;
const LEAST_BRIDGE_LAYER = 1;
/** The bottom of a cut under a deck reaches this far past the deck's edge */
export const UNDER_SIDE_M = 1;

interface Span {
  osm: string;
  line: Point[];
  deck: number[];
  box: Rect;
  half: number;
  layer: number;
  taggedRoom?: number;
}

interface Piece {
  osm: string;
  corners: [Point, Point, Point];
  heights: [number, number, number];
}

export interface CoverNear {
  kind: "deck" | "lid";
  line: Point[];
  heights: number[];
  half: number;
  /** How far the deck or lid reaches past the way's side */
  edge: number;
  /** The way's nearest to the point, and how far that is */
  segment: number;
  distance: number;
}

export interface DeckOver {
  deck: number;
  osm: string;
  taggedRoom?: number;
}

export class DeckIndex {
  readonly #spans: Span[];
  readonly #nearSpans: (rect: Rect) => number[];
  readonly #outlines: { polygon: BridgeOutline["polygon"]; box: Rect; bridged: boolean }[];
  readonly #pieces: Piece[];
  readonly #nearPieces: (rect: Rect) => number[];
  readonly #built: boolean;
  /** Bridges and their approaches */
  readonly #decked: { way: Way; deck: number[]; half: number }[];
  readonly #nearDecked: (rect: Rect) => number[];
  readonly #covers: Omit<CoverNear, "segment" | "distance">[];
  readonly #nearCovers: (rect: Rect) => number[];

  constructor(ways: readonly Way[], outlines: readonly BridgeOutline[] = [], built?: readonly BridgeDeck[]) {
    this.#spans = ways
      .filter((b) => isBridge(b) && b.line.length >= 2)
      .map((b) => ({ osm: b.osm, line: b.line, deck: b.deck ?? [], box: bounds(b.line), half: widthOf(b) / 2 + DECK_EDGE_M, layer: Math.max(b.layer, LEAST_BRIDGE_LAYER), ...(b.roomUnder !== undefined && { taggedRoom: b.roomUnder }) }));
    const reaches = this.#spans.map(({ box }) => grow(box, OUTLINE_REACH_M));
    this.#nearSpans = reaches.length > 0 ? indexBoxes(reaches, around(reaches)) : () => [];
    this.#outlines = outlines.map((o) => ({
      polygon: o.polygon,
      box: bounds(o.polygon.outer),
      bridged: this.#spans.some(({ line }) => line.some((p) => pointInPolygon(p, o.polygon))),
    }));
    this.#built = built !== undefined;
    this.#pieces = (built ?? []).flatMap((d) => {
      const found: Piece[] = [];
      for (let i = 0; i + 2 < d.triangles.length; i += 3) {
        const [a, b, c] = [itemAt(d.triangles, i), itemAt(d.triangles, i + 1), itemAt(d.triangles, i + 2)];
        found.push({
          osm: d.osm,
          corners: [itemAt(d.vertices, a), itemAt(d.vertices, b), itemAt(d.vertices, c)],
          heights: [itemAt(d.heights, a), itemAt(d.heights, b), itemAt(d.heights, c)],
        });
      }
      return found;
    });
    const boxes = this.#pieces.map((piece) => bounds(piece.corners));
    this.#nearPieces = boxes.length > 0 ? indexBoxes(boxes, around(boxes)) : () => [];
    this.#decked = ways.flatMap((way) => (way.deck && way.line.length >= 2 && !inTunnel(way) ? [{ way, deck: way.deck, half: widthOf(way) / 2 }] : []));
    const deckedBoxes = this.#decked.map(({ way, half }) => grow(bounds(way.line), half));
    this.#nearDecked = deckedBoxes.length > 0 ? indexBoxes(deckedBoxes, around(deckedBoxes)) : () => [];
    this.#covers = ways.flatMap((w): Omit<CoverNear, "segment" | "distance">[] => {
      const half = widthOf(w) / 2;
      if (w.line.length < 2) {
        return [];
      }
      if (isBridge(w) && w.deck) {
        return [{ kind: "deck", line: w.line, heights: w.deck, half, edge: DECK_EDGE_M }];
      }
      return w.lid ? [{ kind: "lid", line: w.line, heights: w.lid, half, edge: LID_EDGE_M }] : [];
    });
    const coverBoxes = this.#covers.map(({ line, half, edge }) => grow(bounds(line), half + edge));
    this.#nearCovers = coverBoxes.length > 0 ? indexBoxes(coverBoxes, around(coverBoxes)) : () => [];
  }

  coversNear(p: Point, reach: number): CoverNear[] {
    const found: CoverNear[] = [];
    for (const index of this.#nearCovers(grow({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, reach))) {
      const cover = itemAt(this.#covers, index);
      let distance = Infinity;
      let segment = 0;
      for (let i = 0; i + 1 < cover.line.length; i++) {
        const away = distanceToSegment(p, itemAt(cover.line, i), itemAt(cover.line, i + 1));
        if (away < distance) {
          distance = away;
          segment = i;
        }
      }
      if (distance <= cover.half + cover.edge + reach) {
        found.push({ ...cover, segment, distance });
      }
    }
    return found;
  }

  on(p: Point, margin: number): { way: Way; deck: number } | undefined {
    let found: { way: Way; deck: number; distance: number } | undefined;
    for (const index of this.#nearDecked(grow({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, margin))) {
      const { way, deck, half } = itemAt(this.#decked, index);
      const near = nearestOnLine(way.line, p);
      if (near.distance <= half + margin && (!found || near.distance < found.distance)) {
        found = { way, deck: deckAt(way.line, deck, near.point), distance: near.distance };
      }
    }
    return found && { way: found.way, deck: found.deck };
  }

  /** The deck over a point of a way on the layer, the lower of a bridge way's and an outline's */
  over(p: Point, layer: number, margin = UNDER_SIDE_M): DeckOver | undefined {
    const [e, n] = p;
    let nearest: { d: number; deck: number; osm: string } | undefined;
    let within: DeckOver | undefined;
    let nearestWithinD = 0;
    for (const index of this.#nearSpans({ minX: e, minY: n, maxX: e, maxY: n })) {
      const span = itemAt(this.#spans, index);
      if (span.layer <= layer || span.deck.length === 0 || !inside(grow(span.box, OUTLINE_REACH_M), p)) {
        continue;
      }
      const last = span.line.length - 2;
      for (let i = 0; i <= last; i++) {
        const a = itemAt(span.line, i);
        const b = itemAt(span.line, i + 1);
        const d = distanceToSegment(p, a, b) - span.half - margin;
        const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / Math.max(1e-12, (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
        const pastEnds = (i === 0 && t < 0) || (i === last && t > 1);
        if (!nearest || d < nearest.d) {
          nearest = { d, deck: deckAt(span.line, span.deck, p), osm: span.osm };
        }
        if (!pastEnds && (within ? d < nearestWithinD : d <= 0)) {
          within = { deck: deckAt(span.line, span.deck, p), osm: span.osm, ...(span.taggedRoom !== undefined && { taggedRoom: span.taggedRoom }) };
          nearestWithinD = d;
        }
      }
    }
    if (this.#built) {
      const piece = layer < LEAST_BRIDGE_LAYER ? this.built(p) : undefined;
      return piece && (!within || piece.deck < within.deck) ? { ...within, ...piece } : within;
    }
    if (!nearest || nearest.d > OUTLINE_REACH_M) {
      return undefined;
    }
    return within ?? (this.#outlines.some(({ polygon, box }) => inside(box, p) && pointInPolygon(p, polygon)) ? { deck: nearest.deck, osm: nearest.osm } : undefined);
  }

  under(p: Point): boolean {
    const [e, n] = p;
    return (
      this.#nearSpans({ minX: e, minY: n, maxX: e, maxY: n }).some((index) => {
        const { line, box, half } = itemAt(this.#spans, index);
        return inside(grow(box, half), p) && pairsOf(line).some(([a, b]) => distanceToSegment(p, a, b) <= half);
      }) || this.#outlines.some(({ polygon, box, bridged }) => bridged && inside(box, p) && pointInPolygon(p, polygon))
    );
  }

  built(p: Point): DeckOver | undefined {
    const [e, n] = p;
    let lowest: DeckOver | undefined;
    for (const index of this.#nearPieces({ minX: e, minY: n, maxX: e, maxY: n })) {
      const { corners, heights, osm } = itemAt(this.#pieces, index);
      const [[ax, ay], [bx, by], [cx, cy]] = corners;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-9) {
        continue;
      }
      const wb = ((e - ax) * (cy - ay) - (cx - ax) * (n - ay)) / area;
      const wc = ((bx - ax) * (n - ay) - (e - ax) * (by - ay)) / area;
      const wa = 1 - wb - wc;
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) {
        continue;
      }
      const deck = wa * heights[0] + wb * heights[1] + wc * heights[2];
      if (!lowest || deck < lowest.deck) {
        lowest = { deck, osm };
      }
    }
    return lowest;
  }
}

function grow(box: Rect, by: number): Rect {
  return { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by };
}

function inside(box: Rect, [e, n]: Point): boolean {
  return e >= box.minX && e <= box.maxX && n >= box.minY && n <= box.maxY;
}

function around(boxes: Rect[]): Rect {
  return bounds(boxes.flatMap((r): Point[] => [[r.minX, r.minY], [r.maxX, r.maxY]]));
}
