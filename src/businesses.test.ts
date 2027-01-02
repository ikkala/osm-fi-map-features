import assert from "node:assert/strict";
import { test } from "node:test";
import { businessQuery, lowestLevel, parseBusinesses, placeBusinesses } from "./businesses.ts";
import type { Point } from "./geometry.ts";
import type { Building, Business, Road } from "./osm.ts";
import { defined } from "./testing.ts";

function rectangle(osm: string, x: number, y: number, width: number, depth: number, extra: Partial<Building> = {}): Building {
  const outer: Point[] = [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]];
  return { osm, kind: "yes", part: false, hasParts: false, height: 9, minHeight: 0, polygon: { outer, holes: [] }, ...extra };
}

const shop = (osm: string, point: Point, extra: Partial<Business> = {}): Business => ({ osm, category: "shop", kind: "clothes", point, ...extra });
const street = (line: Point[], kind = "residential"): Road => ({ osm: "w1", kind, width: 6, layer: 0, bridge: false, tunnel: false, line });
const near = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;

test("businessQuery asks for businesses with their centres", () => {
  const query = businessQuery({ south: 61.4, west: 23.7, north: 61.5, east: 23.8 });
  assert.match(query, /nwr\["shop"\];/);
  assert.match(query, /nwr\["amenity"~"\^\(restaurant\|cafe\|/);
  assert.match(query, /out tags center;$/);
});

test("parseBusinesses keeps businesses in meters, not other amenities", () => {
  const origin = { latitude: 61.5, longitude: 23.7 };
  const businesses = parseBusinesses(
    [
      { type: "node", id: 1, lat: 61.5, lon: 23.7, tags: { shop: "bakery", name: "Leipomo", level: "0;1" } },
      { type: "node", id: 2, lat: 61.5, lon: 23.7, tags: { amenity: "bench" } },
      { type: "way", id: 3, center: { lat: 61.5, lon: 23.7 }, tags: { building: "retail", amenity: "pharmacy", healthcare: "pharmacy", brand: "Yliopiston Apteekki", "brand:wikidata": "Q123" } },
      { type: "way", id: 4, tags: { shop: "kiosk" } },
      { type: "node", id: 5, lat: 61.5, lon: 23.7, tags: { shop: "no", office: "it" } },
    ],
    origin,
  );
  assert.deepEqual(
    businesses.map((b) => [b.osm, b.category, b.kind, b.name, b.brand, b.brandWikidata, b.level]),
    [
      ["n1", "shop", "bakery", "Leipomo", undefined, undefined, 0],
      ["w3", "amenity", "pharmacy", undefined, "Yliopiston Apteekki", "Q123", undefined],
      ["n5", "office", "it", undefined, undefined, undefined, undefined],
    ],
  );
  assert.ok(near(defined(businesses[0]).point, [0, 0]));
});

test("lowestLevel reads lists and ranges", () => {
  assert.deepEqual(["0", "-1", "0;1", "1-2", "-1-0", "2;1", "x", undefined].map(lowestLevel), [0, -1, 0, 1, -1, 1, undefined, undefined]);
});

test("placeBusinesses: a front on the street side of the building, not against its neighbour", () => {
  const a = rectangle("w10", 0, 0, 20, 15);
  const b = rectangle("w11", 20, 0, 20, 15);
  const roads = [street([[-50, -10], [100, -10]])];
  // nearest to the wall against b, then to the yard's
  const clothes = shop("n1", [19, 9]);
  const counts = placeBusinesses([a, b], [clothes], roads);
  assert.deepEqual(counts, { placed: 1, fronts: 1, atDoors: 0 });
  assert.deepEqual(a.businesses, [clothes]);
  const front = defined(clothes.front);
  assert.ok(near(front.at, [19, 0]));
  assert.equal(front.toward, 270);
  assert.equal(front.entrance, undefined);
});

test("placeBusinesses: at a shop door near it, and the part on the ground", () => {
  const outline = rectangle("w20", 0, 0, 30, 20, { hasParts: true });
  const ground = rectangle("w21", 0, 0, 30, 20, { part: true, entrances: [{ at: [30, 12], kind: "shop" }, { at: [15, 0], kind: "main", guessed: true }] });
  const upper = rectangle("w22", 0, 0, 30, 20, { part: true, minHeight: 6 });
  const cafe = shop("n2", [25, 5], { category: "amenity", kind: "cafe" });
  placeBusinesses([outline, ground, upper], [cafe], [street([[-10, -10], [50, -10]])]);
  assert.deepEqual([outline.businesses, ground.businesses?.length, upper.businesses], [undefined, 1, undefined]);
  assert.deepEqual(cafe.front, { at: [30, 12], toward: 0, entrance: true });
});

test("placeBusinesses: on the building it is tagged on or at the wall of, none deep inside or in no building", () => {
  const mall = rectangle("w30", 0, 0, 100, 100);
  const tagged = rectangle("w31", 200, 0, 20, 20);
  const roads = [street([[-10, -10], [300, -10]])];
  const inMall = shop("n3", [50, 50]);
  const onWall = shop("n4", [201, -1]);
  const onBuilding = shop("w31", [210, 10], { category: "shop", kind: "supermarket" });
  const outside = shop("n5", [150, 50]);
  const counts = placeBusinesses([mall, tagged], [inMall, onWall, onBuilding, outside], roads);
  assert.deepEqual(counts, { placed: 3, fronts: 2, atDoors: 0 });
  assert.deepEqual(mall.businesses, [inMall]);
  assert.equal(inMall.front, undefined);
  assert.deepEqual(tagged.businesses, [onWall, onBuilding]);
  assert.ok(near(defined(onBuilding.front).at, [210, 0]));
  assert.equal(outside.front, undefined);
});

test("placeBusinesses: fronts at one door or spot move apart along the wall, or drop when it is full", () => {
  const block = rectangle("w50", 0, 0, 20, 12, { entrances: [{ at: [10, 0], kind: "shop" }] });
  const roads = [street([[-10, -10], [100, -10]])];
  const first = shop("n8", [9, 3]);
  const second = shop("n9", [11, 3]);
  const third = shop("n10", [10, 4]);
  const fourth = shop("n11", [10, 5]);
  const counts = placeBusinesses([block], [first, second, third, fourth], roads);
  assert.deepEqual(first.front, { at: [10, 0], toward: 270, entrance: true });
  assert.deepEqual(second.front, { at: [16, 0], toward: 270 });
  assert.deepEqual(third.front, { at: [4, 0], toward: 270 });
  assert.equal(fourth.front, undefined);
  assert.deepEqual(counts, { placed: 4, fronts: 3, atDoors: 1 });
});

test("placeBusinesses: shops in a shopping centre show only at their own doors", () => {
  const centre = rectangle("w40", 0, 0, 60, 20, { entrances: [{ at: [50, 0], kind: "shop" }] });
  const roads = [street([[-10, -10], [100, -10]])];
  const mall = shop("w40", [30, 10], { kind: "mall", name: "Keskus" });
  const inside = shop("n6", [10, 5]);
  const withDoor = shop("n7", [48, 5]);
  placeBusinesses([centre], [mall, inside, withDoor], roads);
  assert.ok(near(defined(mall.front).at, [30, 0]));
  assert.equal(inside.front, undefined);
  assert.deepEqual(withDoor.front, { at: [50, 0], toward: 270, entrance: true });
});

function fronted(point: Point, buildings: Building[], roads: Road[] = []) {
  const business = shop("n1", point);
  placeBusinesses(buildings, [business], roads);
  return business.front && { at: business.front.at.map((v) => Math.round(v * 100) / 100), toward: Math.round(business.front.toward) };
}

const homeOf = (point: Point, buildings: Building[], osm = "n1") => {
  const business = shop(osm, point);
  const copies = buildings.map((b) => ({ ...b }));
  placeBusinesses(copies, [business], []);
  return copies.find((b) => b.businesses)?.osm;
};

test("parseBusinesses reads every kind of business, with its cuisine, and needs a place for a node", () => {
  const node = (id: number, tags: Record<string, string>) => ({ type: "node" as const, id, lat: 61.5, lon: 23.7, tags });
  const parsed = parseBusinesses(
    [
      node(1, { tourism: "hotel" }),
      node(2, { leisure: "sauna" }),
      node(3, { craft: "tailor" }),
      node(4, { healthcare: "physiotherapist" }),
      node(5, { amenity: "cafe", cuisine: "coffee_shop", "brand:wikidata": " Q7 " }),
      { type: "node", id: 6, lat: 61.5, tags: { shop: "kiosk" } },
      { type: "node", id: 7, lon: 23.7, tags: { shop: "kiosk" } },
      { type: "node", id: 8, lat: 61.5, lon: 23.7 },
    ],
    { latitude: 61.5, longitude: 23.7 },
  );
  assert.deepEqual(parsed.map((b) => b.category), ["tourism", "leisure", "craft", "healthcare", "amenity"]);
  assert.deepEqual([defined(parsed[4]).cuisine, defined(parsed[4]).brandWikidata], ["coffee_shop", "Q7"]);
  assert.ok(parsed.slice(0, 4).every((b) => !("cuisine" in b) && !("level" in b)));
});

test("lowestLevel reads half and two-digit levels, and nothing of other text", () => {
  assert.deepEqual(["0.5", "-1.5", " 1 - 2 ", "12;10", "10-12.5", "1a", "a1", "1 2"].map(lowestLevel), [0.5, -1.5, 1, 10, 10, undefined, undefined, undefined]);
});

test("a business goes in the lowest and then smallest building around it, before any it is tagged on but beside", () => {
  const big = rectangle("big", 0, 0, 40, 40);
  const small = rectangle("small", 0, 0, 20, 20);
  const raised = rectangle("raised", 0, 0, 10, 10, { minHeight: 3 });
  for (const buildings of [[big, small, raised], [raised, small, big]]) {
    assert.equal(homeOf([5, 5], buildings), "small");
    assert.equal(homeOf([5, 5], buildings, "big"), "big");
  }
  assert.equal(homeOf([50, 5], [big, small], "small"), "small");
  assert.equal(homeOf([5, 5], [rectangle("roof", 0, 0, 10, 10, { shelter: "roof" })]), undefined);
});

test("a business by a wall goes in the building with the nearest, a yard's walls too", () => {
  const left = rectangle("left", 0, 0, 10, 10);
  const right = rectangle("right", 13, 0, 10, 10);
  for (const buildings of [[left, right], [right, left]]) {
    assert.equal(homeOf([11, 5], buildings), "left");
    assert.equal(homeOf([12, 5], buildings), "right");
  }
  assert.equal(homeOf([-2.1, 5], [left]), undefined);
  const ring = rectangle("ring", 0, 0, 30, 30);
  ring.polygon.holes = [[[10, 10], [10, 20], [20, 20], [20, 10]]];
  assert.equal(homeOf([11, 15], [ring]), "ring");
});

test("a front is on the wall facing a street, whichever side it is, else on the nearest", () => {
  const house = () => rectangle("h", 0, 0, 30, 20);
  const point: Point = [6, 8];
  assert.deepEqual(fronted(point, [house()], [street([[-20, 30], [50, 30]])]), { at: [6, 20], toward: 90 });
  assert.deepEqual(fronted([22, 8], [house()], [street([[40, -20], [40, 40]])]), { at: [30, 8], toward: 0 });
  assert.deepEqual(fronted(point, [house()], [street([[-10, -20], [-10, 40]])]), { at: [0, 8], toward: 180 });
  assert.deepEqual(fronted(point, [house()]), { at: [0, 8], toward: 180 });
  assert.deepEqual(fronted(point, [house()], [street([[-20, 47], [50, 47]])]), { at: [0, 8], toward: 180 });
  assert.deepEqual(fronted(point, [house()], [street([[-20, 44], [50, 44]])]), { at: [6, 20], toward: 90 });
});

test("only a street in the open faces a front: a pedestrian street, not a footway or a tunnel", () => {
  const house = () => rectangle("h", 0, 0, 30, 20);
  const north: Point[] = [[-20, 30], [50, 30]];
  const onStreet = (road: Road) => fronted([6, 8], [house()], [road])?.toward;
  assert.equal(onStreet(street(north, "pedestrian")), 90);
  assert.equal(onStreet(street(north, "footway")), 180);
  assert.equal(onStreet({ ...street(north), tunnel: true }), 180);
});

test("a front is not on a wall against another building, nor far inside one, but may be on a yard's wall", () => {
  const house = rectangle("h", 0, 0, 30, 20);
  const neighbour = rectangle("n", -10, 0, 10, 20);
  assert.deepEqual(fronted([6, 8], [house, neighbour]), { at: [6, 0], toward: 270 });
  assert.equal(fronted([21, 30], [rectangle("deep", 0, 0, 42, 60)]), undefined);
  assert.ok(fronted([19, 30], [rectangle("deep", 0, 0, 42, 60)]));
  const yard = rectangle("y", 0, 0, 60, 60);
  yard.polygon.holes = [[[25, 25], [25, 35], [35, 35], [35, 25]]];
  assert.deepEqual(fronted([23, 30], [yard]), { at: [25, 30], toward: 0 });
});

test("a front is at a shop's door near it before a main door close by, never at a guessed one", () => {
  const doors = (...entrances: [Point, string, boolean?][]) => rectangle("h", 0, 0, 40, 20, { entrances: entrances.map(([at, kind, guessed]) => ({ at, kind, ...(guessed && { guessed }) })) });
  const at = (b: Building) => fronted([10, 2], [b])?.at;
  assert.deepEqual(at(doors([[12, 0], "main"], [[29, 0], "restaurant"])), [29, 0]);
  assert.deepEqual(at(doors([[12, 0], "main"], [[31, 0], "shop"])), [12, 0]);
  assert.deepEqual(at(doors([[17, 0], "yes"])), [17, 0]);
  assert.deepEqual(at(doors([[19, 0], "main"])), [10, 0]);
  assert.deepEqual(at(doors([[12, 0], "shop", true])), [10, 0]);
  assert.deepEqual(at(doors([[12, 0], "staircase"])), [10, 0]);
  assert.deepEqual(at(doors([[20, 0], "shop"], [[5, 0], "shop"])), [5, 0]);
});

test("fronts sharing a slanting wall keep apart and off its corners, the one at a door staying", () => {
  const turn = (x: number, y: number): Point => [100 + 0.8 * x - 0.6 * y, 200 + 0.6 * x + 0.8 * y];
  const along = (b: Business) => b.front && Math.round((0.8 * (b.front.at[0] - 100) + 0.6 * (b.front.at[1] - 200)) * 100) / 100;
  const block = (length: number, door: number) => {
    const b = rectangle("b", 0, 0, 1, 1, { entrances: [{ at: turn(door, 0), kind: "main" }] });
    b.polygon.outer = [turn(0, 0), turn(length, 0), turn(length, 20), turn(0, 20)];
    return b;
  };
  const [behind, atDoor] = [shop("n1", turn(8, 7)), shop("n2", turn(12, 1))];
  placeBusinesses([block(24, 12)], [behind, atDoor], []);
  assert.deepEqual([along(behind), along(atDoor), atDoor.front?.entrance], [2, 12, true]);
  assert.equal(Math.round(atDoor.front?.toward ?? 0), 307);
  const crowd = [shop("n3", turn(9, 1)), shop("n4", turn(9, 2)), shop("n5", turn(9, 3))];
  placeBusinesses([block(14, 9)], crowd, []);
  assert.deepEqual(crowd.map(along), [9, 3, undefined]);
});
