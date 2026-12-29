// The ways on piers that tell how high they lie (Pier.height): built at the pier's deck, as planks on it, where the
// elevation model has only the water's surface; and the gangways between them and the bank, from the one to the other.
import { bounds } from "./osm.ts";
import { inRect, lineLength, nearestOnLine, pointInRing, type Point } from "./geometry.ts";
import type { Pier } from "./landmarks.ts";
import type { Road } from "./osm.ts";
import { offStructures } from "./profile.ts";

/** A way's point this near (m) a pier's outline is on the pier */
const EDGE_M = 0.5;
/** A way with only an end on a pier is its gangway when no longer than this (m) */
const GANGWAY_M = 20;

/** Sets the decks of the ways on `piers` and of their gangways. Returns how many ways got one. */
export function setPierDecks(roads: Road[], piers: Pier[], heightAt: (e: number, n: number) => number | undefined): number {
  const decks = piers.flatMap(({ outline, height }) => {
    const water = outline?.flatMap((p) => heightAt(...p) ?? []) ?? [];
    if (!outline || height === undefined || water.length === 0) {
      return [];
    }
    const closed = [...outline, outline[0]];
    const box = bounds(outline);
    const reach = { minX: box.minX - EDGE_M, minY: box.minY - EDGE_M, maxX: box.maxX + EDGE_M, maxY: box.maxY + EDGE_M };
    const on = (p: Point) => inRect(p, reach) && (pointInRing(p, outline) || nearestOnLine(closed, p).distance <= EDGE_M);
    // level over the lowest round it: the water, where it reaches onto the bank
    return [{ on, top: Math.min(...water) + height }];
  });
  let set = 0;
  for (const road of roads) {
    if (road.bridge || !offStructures(road)) {
      continue;
    }
    const { line } = road;
    const pier = decks.find(({ on }) => on(line[0]) || on(line[line.length - 1]));
    if (!pier) {
      continue;
    }
    const whole = line.every(pier.on);
    if (!whole && lineLength(line) > GANGWAY_M) {
      continue;
    }
    // a gangway runs straight from the deck to the ground at its other end
    const ends = [line[0], line[line.length - 1]].map((p) => (pier.on(p) ? pier.top : heightAt(...p)));
    const [first, last] = ends;
    if (first === undefined || last === undefined) {
      continue;
    }
    const length = lineLength(line);
    road.bridge = true;
    road.boardwalk = true;
    road.deck = line.map((_, i) => {
      const t = length > 0 ? lineLength(line.slice(0, i + 1)) / length : 0;
      return Math.round((first + (last - first) * t) * 100) / 100;
    });
    set++;
  }
  return set;
}
