// Under a pier the elevation model has only the water's surface: the ways on a pier that tells how high it lies
// (Pier.height) are built at its deck.
import { bounds } from "./osm.ts";
import { inRect, lineLength, nearestOnLine, pointInRing, type Point } from "./geometry.ts";
import type { Pier } from "./landmarks.ts";
import type { Road } from "./osm.ts";
import { offStructures } from "./profile.ts";
import { firstOf, lastOf } from "./sequences.ts";

const EDGE_M = 0.5;
const MAX_GANGWAY_M = 20;

export function setPierDecks(roads: Road[], piers: Pier[], heightAt: (e: number, n: number) => number | undefined): number {
  const decks = piers.flatMap(({ outline, height }) => {
    const water = outline?.flatMap((p) => heightAt(...p) ?? []) ?? [];
    if (!outline || height === undefined || water.length === 0) {
      return [];
    }
    const closed = [...outline, firstOf(outline)];
    const box = bounds(outline);
    const reach = { minX: box.minX - EDGE_M, minY: box.minY - EDGE_M, maxX: box.maxX + EDGE_M, maxY: box.maxY + EDGE_M };
    const on = (p: Point) => inRect(p, reach) && (pointInRing(p, outline) || nearestOnLine(closed, p).distance <= EDGE_M);
    // the lowest round it is the water, also where it reaches onto the bank
    return [{ on, top: Math.min(...water) + height }];
  });
  let set = 0;
  for (const road of roads) {
    if (road.bridge || !offStructures(road)) {
      continue;
    }
    const { line } = road;
    const pier = decks.find(({ on }) => on(firstOf(line)) || on(lastOf(line)));
    if (!pier) {
      continue;
    }
    const whole = line.every(pier.on);
    if (!whole && lineLength(line) > MAX_GANGWAY_M) {
      continue;
    }
    const deckAt = (p: Point) => (pier.on(p) ? pier.top : heightAt(...p));
    const [first, last] = [deckAt(firstOf(line)), deckAt(lastOf(line))];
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
