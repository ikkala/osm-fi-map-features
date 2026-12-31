// OSM tags many ways lit without mapping their lamps: these are put along them.
import { deckAt } from "./bridges.ts";
import { distancesAlong, distanceToSegment, grownRect, pointAt, polygonTest, RectGrid, ringEdges, type Point, type Polygon } from "./geometry.ts";
import { bounds, DEFAULT_LAMP_HEIGHTS_M, type BridgeOutline, type Rail, type Road, type StreetLamp } from "./osm.ts";
import { inTunnel, isBridge } from "./profile.ts";
import { ROOM_SIDE_M, widthOf } from "./ways.ts";

const LIT_SPACING_M = 30;
const LAMP_NEAR_M = 20;
const KERB_M = 0.5;
const DECK_INSET_M = 0.3;
/** A lamp at a deck's edge farther from the way than this would not light it */
const DECK_REACH_M = 8;
const GRID_M = 50;
const UNLIT_KINDS = new Set(["steps", "corridor", "elevator", "platform", "proposed", "via_ferrata", "bus_stop"]);

function distanceToEdge(from: Point, [dx, dy]: Point, polygon: Polygon): number {
  let nearest = Infinity;
  for (const [a, b] of ringEdges(polygon.outer)) {
    const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
    const [ax, ay] = [a[0] - from[0], a[1] - from[1]];
    const across = dx * ey - dy * ex;
    const distance = (ax * ey - ay * ex) / across;
    const along = (ax * dy - ay * dx) / across;
    if (distance >= 0 && along >= 0 && along <= 1) {
      nearest = Math.min(nearest, distance);
    }
  }
  return nearest;
}

export function fillLitWays(lamps: StreetLamp[], roads: Road[], rails: Rail[] = [], water: Polygon[] = [], outlines: BridgeOutline[] = []): number {
  const lit = roads.filter((road) => road.lit && !inTunnel(road) && !UNLIT_KINDS.has(road.kind) && road.line.length >= 2);
  if (lit.length === 0) {
    return 0;
  }
  const over = bounds(lit.flatMap((road) => road.line));
  const ways = new RectGrid<{ a: Point; b: Point; room: number; layer: number; way: Road | Rail }>(GRID_M, grownRect(over, GRID_M));
  for (const way of [...roads.filter((road) => !inTunnel(road)), ...rails.filter((rail) => !rail.tunnel)]) {
    const room = widthOf(way) / 2 + ROOM_SIDE_M;
    for (let i = 0; i + 1 < way.line.length; i++) {
      const [a, b] = [way.line[i], way.line[i + 1]];
      ways.add(grownRect(bounds([a, b]), room), { a, b, room, layer: way.layer, way });
    }
  }
  // on the same layer beside the lit way, or on a bridge over it, which the pole would stand through
  const inRoomOfAnother = (p: Point, own: Road) =>
    ways.at(p).some(({ a, b, room, layer, way }) => way !== own && layer >= own.layer && distanceToSegment(p, a, b) < room);
  const waters = new RectGrid<(point: Point) => boolean>(GRID_M, grownRect(over, GRID_M));
  for (const polygon of water) {
    waters.add(bounds(polygon.outer), polygonTest(polygon));
  }
  const inWater = (p: Point) => waters.at(p).some((test) => test(p));
  const decks = new RectGrid<{ polygon: Polygon; has: (point: Point) => boolean }>(GRID_M, grownRect(over, GRID_M));
  for (const { polygon } of outlines) {
    decks.add(bounds(polygon.outer), { polygon, has: polygonTest(polygon) });
  }
  const cells = new Map<string, Point[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  const add = (p: Point) => {
    const k = key(Math.floor(p[0] / LAMP_NEAR_M), Math.floor(p[1] / LAMP_NEAR_M));
    const list = cells.get(k);
    if (list) {
      list.push(p);
    } else {
      cells.set(k, [p]);
    }
  };
  const near = (p: Point) => {
    const [cx, cy] = [Math.floor(p[0] / LAMP_NEAR_M), Math.floor(p[1] / LAMP_NEAR_M)];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((cells.get(key(cx + dx, cy + dy)) ?? []).some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < LAMP_NEAR_M)) {
          return true;
        }
      }
    }
    return false;
  };
  for (const lamp of lamps) {
    add(lamp.point);
  }
  let count = 0;
  for (const road of lit) {
    const along = distancesAlong(road.line);
    const length = along[along.length - 1];
    for (let d = LIT_SPACING_M / 2; d < length; d += LIT_SPACING_M) {
      const middle = pointAt(road.line, along, d);
      if (near(middle)) {
        continue;
      }
      const ahead = pointAt(road.line, along, Math.min(length, d + 1));
      const behind = pointAt(road.line, along, Math.max(0, d - 1));
      const [ex, ey] = [ahead[0] - behind[0], ahead[1] - behind[1]];
      const step = Math.hypot(ex, ey);
      if (step < 1e-6) {
        continue;
      }
      const deck = isBridge(road) ? decks.at(middle).find(({ has }) => has(middle)) : undefined;
      const edge = deck ? distanceToEdge(middle, [ey / step, -ex / step], deck.polygon) - DECK_INSET_M : 0;
      const beyond = road.width / 2 + KERB_M;
      const wider = edge > beyond && edge <= DECK_REACH_M;
      const out = wider ? edge : beyond;
      const beside = (side: number): Point => [middle[0] + (ey / step) * out * side, middle[1] - (ex / step) * out * side];
      // on a bridge or a pier the lamps stand over the water too
      const onLand = !wider && !inWater(middle);
      const point = onLand && inWater(beside(1)) ? beside(-1) : beside(1);
      if (inRoomOfAnother(point, road) || (onLand && inWater(point))) {
        continue;
      }
      lamps.push({ point, height: DEFAULT_LAMP_HEIGHTS_M.unknown, heightEstimated: true, implied: true, ...(wider && road.deck && { base: deckAt(road.line, road.deck, middle) }) });
      add(middle);
      count++;
    }
  }
  return count;
}
