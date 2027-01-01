// Street lamps' heights and facing are guessed from the nearest street or path, as OSM rarely has them.
import { DeckIndex } from "./deckIndex.ts";
import { grownRect, indexBoxes, nearestOnLine, type Point } from "./geometry.ts";
import { bounds, type Road, type StreetLamp } from "./osm.ts";
import { itemAt } from "./sequences.ts";
import { WALKWAYS } from "./ways.ts";
import { inTunnel } from "./profile.ts";

/** To the centre line */
const STREET_REACH_M = 15;
const PATH_REACH_M = 8;
const MAIN_STREET_LAMP_HEIGHT_M = 10;
const STREET_LAMP_HEIGHT_M = 8;
const PATH_LAMP_HEIGHT_M = 5;
const MAIN_STREETS = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link"]);
const MOUNTS_BY_STREET = new Set<StreetLamp["mount"]>([undefined, "straight", "angled", "bent"]);
const ON_DECK_M = 1;

interface Nearest {
  road: Road;
  distance: number;
  point: Point;
}

export function placeLamps(lamps: StreetLamp[], roads: Road[]): { facing: number; heights: number; onDecks: number } {
  const reach = Math.max(STREET_REACH_M, PATH_REACH_M);
  const candidates = roads.filter((r) => !inTunnel(r) && r.line.length >= 2).map((road) => ({ road, box: bounds(road.line) }));
  const near = indexBoxes(
    candidates.map(({ box }) => grownRect(box, reach)),
    bounds(lamps.map((lamp) => lamp.point)),
  );
  const counts = { facing: 0, heights: 0, onDecks: 0 };
  const decks = new DeckIndex(candidates.map(({ road }) => road));
  for (const lamp of lamps) {
    const [e, n] = lamp.point;
    let street: Nearest | undefined;
    let path: Nearest | undefined;
    for (const { road, box } of near({ minX: e, minY: n, maxX: e, maxY: n }).map((index) => itemAt(candidates, index))) {
      if (e < box.minX - reach || e > box.maxX + reach || n < box.minY - reach || n > box.maxY + reach) {
        continue;
      }
      const nearest = { road, ...nearestOnLine(road.line, lamp.point) };
      if (WALKWAYS.has(road.kind)) {
        path = closer(path, nearest);
      } else {
        street = closer(street, nearest);
      }
    }
    const facing = street && street.distance <= STREET_REACH_M ? street : path && path.distance <= PATH_REACH_M ? path : undefined;
    if (lamp.toward === undefined && facing && facing.distance > 0) {
      const degrees = (Math.atan2(facing.point[1] - n, facing.point[0] - e) * 180) / Math.PI;
      lamp.toward = ((degrees % 360) + 360) % 360;
      counts.facing++;
    }
    if (lamp.heightEstimated && MOUNTS_BY_STREET.has(lamp.mount)) {
      const byStreet = street && street.distance <= STREET_REACH_M ? street.road : undefined;
      lamp.height = byStreet ? (MAIN_STREETS.has(byStreet.kind) ? MAIN_STREET_LAMP_HEIGHT_M : STREET_LAMP_HEIGHT_M) : PATH_LAMP_HEIGHT_M;
      counts.heights++;
    }
    const deck = decks.on(lamp.point, ON_DECK_M);
    if (deck) {
      lamp.base = deck.deck;
      counts.onDecks++;
    }
  }
  return counts;
}

function closer(a: Nearest | undefined, b: Nearest): Nearest {
  return a && a.distance <= b.distance ? a : b;
}
