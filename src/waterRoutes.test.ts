import assert from "node:assert/strict";
import { test } from "node:test";
import { distanceToSegment, pointInPolygon, ringEdges, type Point, type Polygon, type Rect } from "./geometry.ts";
import type { Pier } from "./landmarks.ts";
import { LocalProjection } from "./projection.ts";
import { itemAt, pairsOf } from "./sequences.ts";
import { defined } from "./testing.ts";
import { parseFairways, speedKmh, waterRoutes, type WaterRoutes } from "./waterRoutes.ts";

const square = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const over: Rect = { minX: -250, minY: -250, maxX: 6000, maxY: 2250 };
const inMap = ([x, y]: Point) => x >= over.minX && x <= over.maxX && y >= over.minY && y <= over.maxY;

const island = square(800, 800, 1200, 1200).reverse();
const lake: Polygon = { outer: square(0, 0, 2000, 2000), holes: [island] };
const pondTooSmall: Polygon = { outer: square(5000, 0, 5300, 300), holes: [] };
const lakeWithoutHarbour: Polygon = { outer: square(3000, 0, 4000, 1000), holes: [] };
const piers: Pier[] = [
  { osm: "w1", line: [[1000, 0], [1000, 40]], width: 2, harbour: { osm: "n1", name: "Harbour" } },
  { osm: "w2", name: "Jetty", line: [[0, 1600], [40, 1600]], width: 2, mooring: "yes" },
  { osm: "w3", line: [[2000, 500], [1960, 500]], width: 2 },
  { osm: "w4", line: [[5150, 0], [5150, 30]], width: 2, harbour: { osm: "n4" } },
];
const fairway = { osm: "w9", line: [[100, 1400], [1900, 1400]] as Point[], maxSpeed: 10 };

const entryOf = (routes: WaterRoutes, harbour: string) => defined(routes.harbours[harbour]).node;
const nodeAt = (routes: WaterRoutes, node: number) => itemAt(routes.nodes, node);

function connected(routes: WaterRoutes, harbourA: string, harbourB: string): boolean {
  const [a, b] = [entryOf(routes, harbourA), entryOf(routes, harbourB)];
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
  const routes = waterRoutes([lake, pondTooSmall, lakeWithoutHarbour], [fairway], { piers }, inMap, over);
  assert.deepEqual(Object.keys(routes.harbours), ["n1", "w2"]);
  assert.equal(routes.harbours.w2?.name, "Jetty");
  assert.equal(routes.harbours.n1?.name, "Harbour");
  const entry = nodeAt(routes, entryOf(routes, "n1"));
  assert.ok(distanceToSegment(entry, [1000, 0], [1000, 40]) < 30, `entry ${entry}`);
  assert.ok(connected(routes, "n1", "w2"));
  assert.ok(routes.nodes.every(([x]) => x < 3000));
  const shores = [...ringEdges(lake.outer), ...ringEdges(island), ...piers.slice(0, 3).flatMap(({ line = [] }) => pairsOf(line))];
  for (const edge of routes.edges) {
    const [a, b] = [nodeAt(routes, edge.a), nodeAt(routes, edge.b)];
    assert.ok(edge.a < edge.b && edge.b < routes.nodes.length);
    assert.ok(Math.abs(edge.length - Math.hypot(b[0] - a[0], b[1] - a[1])) < 0.2);
    for (let k = 0; k <= 100; k++) {
      const p: Point = [a[0] + ((b[0] - a[0]) * k) / 100, a[1] + ((b[1] - a[1]) * k) / 100];
      assert.ok(pointInPolygon(p, lake), `edge ${a} - ${b} leaves the water at ${p}`);
      const near = Math.min(...shores.map(([q, r]) => distanceToSegment(p, q, r)));
      assert.ok(near > 3, `edge ${a} - ${b} passes ${near} m from a shore or a pier at ${p}`);
    }
  }
  const alongFairway = routes.edges.filter((edge) => edge.maxSpeed === 10);
  assert.ok(alongFairway.length >= 7);
  assert.ok(alongFairway.every((edge) => nodeAt(routes, edge.a)[1] === 1400 && nodeAt(routes, edge.b)[1] === 1400));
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
  assert.ok(connected(joined, "w1", "w2"));
  const dam = { osm: "w3", kind: "dam", line: [[-10, 1000], [1010, 1000]] as Point[], width: 3 };
  const parted = waterRoutes([south, north], [], { piers: harbours, dams: [dam] }, inMap, over);
  assert.deepEqual(Object.keys(parted.harbours), ["w1", "w2"]);
  assert.ok(!connected(parted, "w1", "w2"));
});

test("an edge's clearance tells how far the water is clear to either side of it, where less than open water's", () => {
  const west = square(0, 0, 1000, 1000);
  const strait = [[1000, 485], [1600, 485], [1600, 515], [1000, 515]] as Point[];
  const east = square(1600, 0, 2600, 1000);
  const water: Polygon[] = [west, strait, east].map((outer) => ({ outer, holes: [] }));
  const jetties: Pier[] = [
    { osm: "w1", line: [[500, 0], [500, 30]], width: 2, mooring: "yes" },
    { osm: "w2", line: [[2100, 0], [2100, 30]], width: 2, mooring: "yes" },
  ];
  const routes = waterRoutes(water, [], { piers: jetties }, inMap, over);
  assert.ok(connected(routes, "w1", "w2"));
  const narrow = routes.edges.filter((edge) => edge.clearance !== undefined && edge.clearance < 15);
  assert.ok(narrow.length > 0);
  const inWater = (p: Point) => water.some((polygon) => pointInPolygon(p, polygon));
  for (const edge of routes.edges) {
    const [a, b] = [nodeAt(routes, edge.a), nodeAt(routes, edge.b)];
    const crosses = Math.min(a[0], b[0]) < 1590 && Math.max(a[0], b[0]) > 1010;
    const straitHalfWidth = 15;
    assert.ok(!crosses || (edge.clearance !== undefined && edge.clearance <= straitHalfWidth), `edge ${a} - ${b}: ${edge.clearance}`);
    assert.ok(edge.clearance === undefined || edge.clearance < 25);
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
  assert.deepEqual(fairways[0]?.line.map(([e]) => Math.round(e * 100) / 100), [0, 100]);
  assert.equal(speedKmh("12 mph"), 19.3);
  assert.equal(speedKmh("7,5"), 7.5);
  assert.equal(speedKmh("slow"), undefined);
  assert.equal(speedKmh(undefined), undefined);
});

const moored = (osm: string, x: number, y: number, towards: number): Pier => ({ osm, line: [[x, y], [x, y + towards]], width: 2, mooring: "yes" });

test("a fairway of one point, one not a way, one dried up or closed to boats is none, and its speed's unit is known", () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const geometry = [{ lat: 61.5, lon: 23.75 }, { lat: 61.501, lon: 23.75 }];
  const way = (tags: Record<string, string>, extra = {}) => ({ type: "way" as const, id: 1, tags: { waterway: "fairway", ...tags }, geometry, ...extra });
  assert.equal(parseFairways([way({})], origin).length, 1);
  const none = [way({ boat: "no" }), way({ intermittent: "yes" }), way({}, { geometry: geometry.slice(0, 1) }), { type: "node" as const, id: 2, lat: 61.5, lon: 23.75, tags: { waterway: "fairway" } }];
  assert.deepEqual(parseFairways(none, origin), []);
  assert.deepEqual(["10 km/h", "10 kmh", "10 kn", " 6 KNOTS ", "10 furlongs", "about 10"].map(speedKmh), [10, 10, 18.5, 11.1, undefined, undefined]);
});

test("a strait too narrow for the grid is crossed by a straight path, and moored boats part it", () => {
  const water: Polygon[] = [square(0, 0, 1000, 1000), square(1000, 494, 1600, 506), square(1600, 0, 2600, 1000)].map((outer) => ({ outer, holes: [] }));
  const piers = [moored("w1", 500, 0, 30), moored("w2", 2100, 0, 30)];
  const routes = waterRoutes(water, [], { piers }, inMap, over);
  assert.ok(connected(routes, "w1", "w2"));
  assert.ok(routes.edges.some((edge) => Math.abs(nodeAt(routes, edge.b)[0] - nodeAt(routes, edge.a)[0]) > 400));
  const raft = { osm: "w3", line: [[1300, 490], [1300, 510]] as Point[] };
  assert.ok(!connected(waterRoutes(water, [], { piers, moorings: [raft] }, inMap, over), "w1", "w2"));
});

test("a harbour's piers have one entry, and one with no open water near it is left out", () => {
  const pond: Polygon = { outer: square(0, 0, 1000, 1000), holes: [] };
  const harbour = { osm: "n1", name: "Satama" };
  const piers: Pier[] = [
    { ...moored("w1", 300, 0, 30), harbour },
    { ...moored("w2", 340, 0, 30), harbour },
    moored("w3", 500, 3000, 30),
    { ...moored("w4", 700, 0, 30), mooring: "no" },
  ];
  const routes = waterRoutes([pond], [], { piers }, inMap, over);
  assert.deepEqual(Object.keys(routes.harbours), ["n1"]);
  assert.equal(routes.harbours.n1?.name, "Satama");
  assert.ok(Math.abs(nodeAt(routes, entryOf(routes, "n1"))[0] - 320) < 20);
});
