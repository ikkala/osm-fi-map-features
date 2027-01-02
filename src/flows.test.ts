import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateMotorTraffic, pullFlows, type FlowCount, type FlowRoad } from "./flows.ts";
import { firstOf, itemAt } from "./sequences.ts";
import { defined } from "./testing.ts";

const roads: FlowRoad[] = [
  { osm: "w1", kind: "secondary", name: "Teiskontie", line: [[0, 0], [100, 0], [200, 0]] },
  { osm: "w2", kind: "secondary", name: "Sivukatu", line: [[150, 0], [150, 150], [150, 300]] },
  { osm: "w3", kind: "residential", line: [[0, 1000], [100, 1000]] },
  { osm: "w4", kind: "residential", motorVehicle: "no", line: [[0, 2000], [100, 2000]] },
  { osm: "w5", kind: "footway", line: [[0, 10], [50, 10], [100, 10]], footfall: [400, 400, 400] },
  { osm: "w6", kind: "footway", line: [[100, 10], [200, 10]], footfall: [400, 400] },
  { osm: "w7", kind: "residential", line: [[0, 3000], [50, 3000]], footfall: [300, 300] },
  { osm: "w8", kind: "service", service: "parking_aisle", line: [[0, 4000], [50, 4000]] },
  { osm: "w9", kind: "secondary", tunnel: true, line: [[0, 5000], [50, 5000]] },
];
const goingOnBeyond: FlowRoad = { osm: "w1", kind: "secondary", name: "Teiskontie", line: [[200, 0], [450, 0]] };

test("roads get the map's walking and cycling and their kind's cars, none where cars may not drive", () => {
  assert.equal(estimateMotorTraffic(firstOf(roads)), 7000);
  assert.equal(estimateMotorTraffic({ kind: "residential", motorVehicle: "destination", line: [] }), 50);
  const { flows, counted } = pullFlows(roads, roads, []);
  assert.equal(counted, false);
  const byIndex = new Map(flows.map((f) => [f.index, f]));
  assert.deepEqual(byIndex.get(0), { index: 0, motor: [7000, 7000, 7000] });
  assert.deepEqual(byIndex.get(2)?.motor, [250, 250]);
  assert.equal(byIndex.get(3), undefined);
  assert.deepEqual(byIndex.get(4), { index: 4, footfall: [400, 400, 400] });
  assert.deepEqual(byIndex.get(6), { index: 6, footfall: [300, 300], motor: [250, 250] });
  assert.deepEqual(byIndex.get(7)?.motor, [30, 30]);
  // a tunnel drawn neither on a floor nor under a lid
  assert.equal(byIndex.get(8), undefined);
});

test("counts pull their road far along it, the side streets and other ways little", () => {
  const counts: FlowCount[] = [
    { mode: "driving", point: [210, 3], daily: 21000, whole: false },
    { mode: "walking", point: [50, 11], daily: 2000, whole: false },
    { mode: "walking", point: [25, 3002], daily: 900, whole: false },
  ];
  const { flows, counted } = pullFlows(roads, [...roads, goingOnBeyond], counts);
  assert.equal(counted, true);
  const at = (index: number) => defined(flows.find((f) => f.index === index));
  const teiskontie = defined(at(0).motor);
  assert.ok(itemAt(teiskontie, 2) > 18000 && firstOf(teiskontie) > 12000, `Teiskontie ${teiskontie.join(", ")}`);
  const sideStreet = defined(at(1).motor);
  assert.equal(sideStreet[2], 7000);
  const footway = defined(at(4).footfall);
  assert.ok(Math.abs(itemAt(footway, 1) - 2000) / 2000 < 0.15, `footway ${footway.join(", ")}`);
  assert.ok(defined(at(5).footfall?.[0]) > 1000);
  // a street counted on one sidewalk has about twice the count
  const street = defined(at(6).footfall);
  assert.ok(Math.abs(firstOf(street) - 1800) / 1800 < 0.2, `street ${street.join(", ")}`);
});

test("a street where only some may drive keeps its few cars, and its motor count is left out", () => {
  const transit: FlowRoad = { osm: "w1", kind: "residential", name: "Hämeenkatu", motorVehicle: "delivery", line: [[0, 0], [100, 0], [200, 0]] };
  const crossing: FlowRoad = { osm: "w2", kind: "tertiary", name: "Puutarhakatu", line: [[100, -100], [100, 100]] };
  const { flows, counted } = pullFlows([transit, crossing], [transit, crossing], [{ mode: "driving", point: [50, 2], daily: 2400, whole: false }]);
  assert.equal(counted, false);
  assert.deepEqual(flows[0]?.motor, [50, 50, 50]);
  assert.deepEqual(flows[1]?.motor, [3500, 3500]);
  const crossingCounted = pullFlows([transit, crossing], [transit, crossing], [{ mode: "driving", point: [102, 10], daily: 9000, whole: false }]);
  assert.deepEqual(crossingCounted.flows[0]?.motor, [50, 50, 50]);
  assert.ok(defined(crossingCounted.flows[1]?.motor?.[1]) > 7000);
});

const footway = (line: [number, number][], extra: Partial<FlowRoad> = {}, people = 100): FlowRoad => ({ kind: "footway", line, footfall: line.map(() => people), ...extra });
const walking = (point: [number, number], daily = 1000, whole = false): FlowCount => ({ mode: "walking", point, daily, whole });
const pulled = (roads: FlowRoad[], counts: FlowCount[]) => pullFlows(roads, roads, counts).flows.map((f) => f.footfall?.[0]);

test("cars go by a service road's use and by who may drive, in a tunnel only on its floor or lid", () => {
  const cars = (road: Partial<FlowRoad>) => estimateMotorTraffic({ kind: "residential", line: [], ...road });
  assert.equal(cars({ kind: "service", service: "driveway" }), 15);
  assert.equal(cars({ service: "driveway" }), cars({}));
  assert.ok(cars({ kind: "service" }) > 40 && cars({ kind: "service", service: "unheard_of" }) === cars({ kind: "service" }));
  assert.equal(cars({ kind: "footway" }), 0);
  assert.equal(cars({ motorVehicle: "yes" }), cars({}));
  assert.equal(cars({ motorVehicle: "private" }), 0);
  assert.deepEqual([cars({ tunnel: true, floor: [1] }), cars({ tunnel: true, lid: [1] }), cars({ tunnel: true })], [cars({}), cars({}), 0]);
});

test("a count is on the nearest road within reach, whichever way it runs, and compared with its estimate there", () => {
  const rising: FlowRoad = { kind: "footway", osm: "w1", line: [[0, 0], [60, 80]], footfall: [100, 300] };
  const beside = footway([[-20, 15], [40, 95]]);
  const at = (e: number, n: number, daily: number) => pullFlows([rising], [rising, beside], [walking([e, n], daily)]).flows[0]?.footfall;
  assert.deepEqual(at(30, 40, 200), [100, 300]);
  assert.deepEqual(at(15, 20, 150), [100, 300]);
  assert.ok(defined(at(15, 20, 1500)?.[0]) > 500);
  const alone = (e: number, n: number) => pullFlows([rising], [rising], [walking([e, n])]).counted;
  assert.deepEqual([alone(30 - 19, 40 + 15), alone(30 + 19, 40 - 15), alone(30 - 21, 40 + 16), alone(-24, 0), alone(84, 80)], [true, true, false, true, true]);
});

test("a count pulls the same street and walkway fully, another's little", () => {
  const counted = footway([[0, 0], [40, 0]], { osm: "w1", name: "Polku" });
  const others = (other: FlowRoad) => pulled([counted, other], [walking([10, 0])])[1];
  const little = defined(others(footway([[10, 20], [40, 20]])));
  const fully = defined(others(footway([[10, 20], [40, 20]], { name: "Polku" })));
  assert.ok(little > 100 && fully > little + 200, `${little} ${fully}`);
  assert.equal(others(footway([[10, 20], [40, 20]], { osm: "w1" })), fully);
  assert.equal(others(footway([[10, 6], [40, 6]])), others(footway([[10, 6], [40, 6]], { name: "Polku" })));
  assert.ok(defined(others(footway([[10, 7], [40, 7]]))) < defined(others(footway([[10, 7], [40, 7]], { name: "Polku" }))));
  assert.ok(defined(others(footway([[50, 0], [90, 0]], { kind: "path" }))) < defined(others(footway([[50, 0], [90, 0]]))));
  const unnamed = [footway([[0, 0], [40, 0]]), footway([[10, 20], [40, 20]])];
  assert.equal(pulled(unnamed, [walking([10, 0])])[1], little);
});

test("walkers counted on one side of a street are doubled, but not where they were all counted", () => {
  const onStreet = (extra: Partial<FlowRoad>, whole = false) => defined(pulled([footway([[0, 0], [40, 0]], { kind: "residential", osm: "w1", ...extra })], [walking([0, 0], 1000, whole)])[0]);
  const both = onStreet({});
  const one = onStreet({}, true);
  assert.ok(both > one * 1.6, `${both} ${one}`);
  for (const extra of [{ sidewalks: "left" }, { sidewalks: "right" }, { kind: "living_street" }, { kind: "footway" }] as Partial<FlowRoad>[]) {
    assert.equal(onStreet(extra), one, JSON.stringify(extra));
  }
});

test("cycling counts pull cycling alone, and no count is less than one person", () => {
  const road = footway([[0, 0], [40, 0]], { cycling: [50, 50] });
  const { flows, counted } = pullFlows([road], [road], [{ mode: "cycling", point: [0, 0], daily: 500, whole: true }]);
  assert.equal(counted, true);
  assert.deepEqual(flows[0]?.footfall, [100, 100]);
  assert.ok(defined(flows[0]?.cycling?.[0]) > 300);
  const none = pulled([road], [walking([0, 0], 0)]);
  assert.deepEqual(none, pulled([road], [walking([0, 0], 1)]));
  assert.ok(defined(none[0]) < 20);
});

test("a count pulls nothing beyond its reach", () => {
  const long = footway([[0, 0], [79, 0], [81, 0], [300, 0]], { osm: "w1" });
  const [near, inside, outside, far] = defined(pullFlows([long], [long], [walking([0, 0])]).flows[0]?.footfall);
  assert.ok(defined(near) > 500 && defined(inside) >= 100);
  assert.deepEqual([outside, far], [100, 100]);
});

test("a motor count is no street's half, and one on a restricted road moves no cars, though walkers counted there do count", () => {
  const street: FlowRoad = { kind: "residential", osm: "w1", line: [[0, 0], [40, 0]], footfall: [100, 100], motorVehicle: "private" };
  const driving = (daily: number): FlowCount => ({ mode: "driving", point: [0, 0], daily, whole: false });
  assert.equal(pullFlows([street], [street], [driving(1000)]).counted, false);
  assert.ok(defined(pulled([street], [walking([0, 0])])[0]) > 500);
  const open: FlowRoad = { ...street, motorVehicle: "yes" };
  const { flows, counted } = pullFlows([open], [open], [driving(1000)]);
  assert.equal(counted, true);
  assert.deepEqual(flows[0]?.footfall, [100, 100]);
  const cars = defined(flows[0]?.motor?.[0]);
  assert.ok(cars > 500 && cars <= 1000, String(cars));
});

test("a walkway in line with a counted one goes on with it, wherever on the map and however it lies", () => {
  const counted = footway([[1000, 2000], [1030, 2040]], { osm: "w1" });
  const beyond = footway([[1036, 2048], [1060, 2080]]);
  const beside = footway([[1020, 2060], [1044, 2092]]);
  const [, on] = pulled([counted, beyond], [walking([1015, 2020])]);
  const [, off] = pulled([counted, beside], [walking([1015, 2020])]);
  assert.ok(defined(on) > defined(off) + 200, `${on} ${off}`);
  const northward = footway([[0, 30], [40, 30]]);
  assert.equal(pullFlows([northward], [northward], [walking([10, 20])]).counted, true);
});
