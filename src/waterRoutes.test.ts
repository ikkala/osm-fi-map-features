import assert from "node:assert/strict";
import { test } from "node:test";
import { distanceToSegment, pointInPolygon, type Point, type Polygon, type Rect } from "./geometry.ts";
import type { Pier } from "./landmarks.ts";
import { LocalProjection } from "./projection.ts";
import { parseFairways, speedOf, waterRoutes, type WaterRoutes } from "./waterRoutes.ts";

const square = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const over: Rect = { minX: -250, minY: -250, maxX: 6000, maxY: 2250 };
const inMap = ([x, y]: Point) => x >= over.minX && x <= over.maxX && y >= over.minY && y <= over.maxY;

// a lake of 2 x 2 km with an island in its middle, a pond too small to cruise, and a lake with no harbour
const island = square(800, 800, 1200, 1200).reverse();
const lake: Polygon = { outer: square(0, 0, 2000, 2000), holes: [island] };
const pond: Polygon = { outer: square(5000, 0, 5300, 300), holes: [] };
const lonely: Polygon = { outer: square(3000, 0, 4000, 1000), holes: [] };
// a pier from the south shore in a harbour, one to moor at from the west shore, one for neither, one on the pond
const piers: Pier[] = [
  { osm: "w1", line: [[1000, 0], [1000, 40]], width: 2, harbour: { osm: "n1", name: "Harbour" } },
  { osm: "w2", name: "Jetty", line: [[0, 1600], [40, 1600]], width: 2, mooring: "yes" },
  { osm: "w3", line: [[2000, 500], [1960, 500]], width: 2 },
  { osm: "w4", line: [[5150, 0], [5150, 30]], width: 2, harbour: { osm: "n4" } },
];
// a fairway north of the island
const fairway = { osm: "w9", line: [[100, 1400], [1900, 1400]] as Point[], maxSpeed: 10 };

function connected(routes: WaterRoutes, a: number, b: number): boolean {
  const seen = new Set([a]);
  const next = [a];
  for (let node = next.pop(); node !== undefined; node = next.pop()) {
    for (const edge of routes.edges) {
      const other = edge.a === node ? edge.b : edge.b === node ? edge.a : undefined;
      if (other !== undefined && !seen.has(other)) {
        seen.add(other);
        next.push(other);
      }
    }
  }
  return seen.has(b);
}

test("water routes cruise the lake clear of its shores, its island and its piers, to the harbours", () => {
  const routes = waterRoutes([lake, pond, lonely], [fairway], { piers }, inMap, over);
  // the harbour of the piers and the pier to moor at; not the pond's, too small to cruise
  assert.deepEqual(Object.keys(routes.harbours), ["n1", "w2"]);
  assert.equal(routes.harbours.w2.name, "Jetty");
  assert.equal(routes.harbours.n1.name, "Harbour");
  // each entry beside its pier, and the two joined
  const entry = routes.nodes[routes.harbours.n1.node];
  assert.ok(distanceToSegment(entry, [1000, 0], [1000, 40]) < 30, `entry ${entry}`);
  assert.ok(connected(routes, routes.harbours.n1.node, routes.harbours.w2.node));
  // none on the lake no harbour reaches
  assert.ok(routes.nodes.every(([x]) => x < 3000));
  for (const edge of routes.edges) {
    const [a, b] = [routes.nodes[edge.a], routes.nodes[edge.b]];
    assert.ok(edge.a < edge.b && edge.b < routes.nodes.length);
    assert.ok(Math.abs(edge.length - Math.hypot(b[0] - a[0], b[1] - a[1])) < 0.2);
    for (let k = 0; k <= 100; k++) {
      const p: Point = [a[0] + ((b[0] - a[0]) * k) / 100, a[1] + ((b[1] - a[1]) * k) / 100];
      assert.ok(pointInPolygon(p, lake), `edge ${a} - ${b} leaves the water at ${p}`);
      const shores = [...lake.outer.map((q, i) => [q, lake.outer[(i + 1) % 4]]), ...island.map((q, i) => [q, island[(i + 1) % 4]])];
      const near = Math.min(...shores.map(([q, r]) => distanceToSegment(p, q, r)), ...piers.slice(0, 3).map(({ line = [] }) => distanceToSegment(p, line[0], line[1])));
      assert.ok(near > 3, `edge ${a} - ${b} passes ${near} m from a shore or a pier at ${p}`);
    }
  }
  // the fairway's edges along it, with its speed limit
  const along = routes.edges.filter((edge) => edge.maxSpeed === 10);
  assert.ok(along.length >= 7);
  assert.ok(along.every((edge) => routes.nodes[edge.a][1] === 1400 && routes.nodes[edge.b][1] === 1400));
  // the grid's edges over open water
  assert.ok(routes.edges.some((edge) => edge.length === 250 && edge.maxSpeed === undefined));
});

test("water areas side by side are one water, and a dam between them parts it", () => {
  const south: Polygon = { outer: square(0, 0, 1000, 1000), holes: [] };
  const north: Polygon = { outer: square(0, 1000, 1000, 2000), holes: [] };
  const harbours: Pier[] = [
    { osm: "w1", line: [[500, 0], [500, 30]], width: 2, mooring: "yes" },
    { osm: "w2", line: [[500, 2000], [500, 1970]], width: 2, mooring: "yes" },
  ];
  const joined = waterRoutes([south, north], [], { piers: harbours }, inMap, over);
  assert.ok(connected(joined, joined.harbours.w1.node, joined.harbours.w2.node));
  const dam = { osm: "w3", kind: "dam", line: [[-10, 1000], [1010, 1000]] as Point[], width: 3 };
  const parted = waterRoutes([south, north], [], { piers: harbours, dams: [dam] }, inMap, over);
  assert.deepEqual(Object.keys(parted.harbours), ["w1", "w2"]);
  assert.ok(!connected(parted, parted.harbours.w1.node, parted.harbours.w2.node));
});

test("an edge's clearance tells how far the water is clear to either side of it, where less than open water's", () => {
  // two lakes joined by a strait 30 m wide and 600 m long
  const west = square(0, 0, 1000, 1000);
  const strait = [[1000, 485], [1600, 485], [1600, 515], [1000, 515]] as Point[];
  const east = square(1600, 0, 2600, 1000);
  const water: Polygon[] = [west, strait, east].map((outer) => ({ outer, holes: [] }));
  const jetties: Pier[] = [
    { osm: "w1", line: [[500, 0], [500, 30]], width: 2, mooring: "yes" },
    { osm: "w2", line: [[2100, 0], [2100, 30]], width: 2, mooring: "yes" },
  ];
  const routes = waterRoutes(water, [], { piers: jetties }, inMap, over);
  assert.ok(connected(routes, routes.harbours.w1.node, routes.harbours.w2.node));
  const narrow = routes.edges.filter((edge) => edge.clearance !== undefined && edge.clearance < 15);
  assert.ok(narrow.length > 0);
  const inWater = (p: Point) => water.some((polygon) => pointInPolygon(p, polygon));
  for (const edge of routes.edges) {
    const [a, b] = [routes.nodes[edge.a], routes.nodes[edge.b]];
    const crosses = Math.min(a[0], b[0]) < 1590 && Math.max(a[0], b[0]) > 1010;
    // through the strait none clearer than its half width, and open water's edges none given
    assert.ok(!crosses || (edge.clearance !== undefined && edge.clearance <= 15), `edge ${a} - ${b}: ${edge.clearance}`);
    assert.ok(edge.clearance === undefined || edge.clearance < 25);
    // all within its clearance to either side of it is water
    const reach = edge.clearance ?? 25;
    const [ux, uy] = [(b[0] - a[0]) / edge.length, (b[1] - a[1]) / edge.length];
    for (let k = 0; k <= 50; k++) {
      const p: Point = [a[0] + ((b[0] - a[0]) * k) / 50, a[1] + ((b[1] - a[1]) * k) / 50];
      for (const side of [1, -1]) {
        const q: Point = [p[0] - uy * reach * side, p[1] + ux * reach * side];
        assert.ok(inWater(q), `edge ${a} - ${b}: ${q} is ashore`);
      }
    }
  }
});

test("the routes keep inside the map", () => {
  const routes = waterRoutes([lake], [], { piers }, ([x, y]) => inMap([x, y]) && x < 1500, over);
  assert.ok(routes.nodes.length > 0);
  assert.ok(routes.nodes.every(([x]) => x < 1500));
});

test("fairways are the open ways of fairways and recommended tracks, with their speed limits", () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const geometry = (points: Point[]) =>
    points.map((p) => {
      const g = projection.toGeo(p);
      return { lat: g.latitude, lon: g.longitude };
    });
  const way = (id: number, tags: Record<string, string>, points: Point[] = [[0, 0], [100, 0]]) => ({ type: "way" as const, id, tags, geometry: geometry(points) });
  const fairways = parseFairways(
    [
      way(1, { waterway: "fairway", maxspeed: "5 knots" }),
      way(2, { "seamark:type": "recommended_track", "maxspeed:navigation": "10", maxspeed: "20" }),
      way(3, { "seamark:type": "fairway" }, [[0, 0], [100, 0], [100, 100], [0, 0]]),
      way(4, { waterway: "fairway", motorboat: "no" }),
      way(5, { waterway: "river" }),
    ],
    origin,
  );
  assert.deepEqual(
    fairways.map(({ osm, maxSpeed }) => ({ osm, maxSpeed })),
    [
      { osm: "w1", maxSpeed: 9.3 },
      { osm: "w2", maxSpeed: 10 },
    ],
  );
  assert.ok(Math.abs(fairways[0].line[1][0] - 100) < 0.01);
  assert.equal(speedOf("12 mph"), 19.3);
  assert.equal(speedOf("7,5"), 7.5);
  assert.equal(speedOf("slow"), undefined);
  assert.equal(speedOf(undefined), undefined);
});
