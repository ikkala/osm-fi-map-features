import assert from "node:assert/strict";
import { test } from "node:test";
import type { Building, Opening, PassageRoom } from "./osm.ts";
import type { Point } from "./geometry.ts";
import { openPassages } from "./passages.ts";
import { matchOpeningsToRooms, raisePassagesUpSlopes, raisePassages } from "./raisedPassages.ts";

function block(): Building {
  return {
    osm: "w1",
    kind: "office",
    part: false,
    hasParts: false,
    height: 20,
    minHeight: 0,
    base: 84,
    polygon: { outer: [[0, -5], [12, -5], [12, 5], [0, 5]], holes: [] },
  };
}

test("a way on a deck through a building opens its walls and its room from the deck up, not from the ground", () => {
  const building = block();
  const line: [number, number][] = [[-3, 0], [15, 0]];
  openPassages([building], [{ line, width: 2.5, height: 2.7 }]);
  raisePassages([building], [{ osm: "w2", kind: "footway", layer: 1, bridge: false, tunnel: false, line, width: 2.5, deck: [89.5, 89.8] }]);
  const grounds = (building.passages ?? []).map((o) => Math.round((o.ground ?? 0) * 100) / 100).sort();
  assert.deepEqual(grounds, [89.55, 89.75]);
  assert.ok((building.passageRooms ?? []).length > 0);
  for (const room of building.passageRooms ?? []) {
    assert.ok(room.ground !== undefined && Math.abs(room.ground - 89.75) < 0.01, `room at ${room.ground}`);
  }
});

test("a way on the ground through a building leaves its openings at the base", () => {
  const building = block();
  const line: [number, number][] = [[-3, 0], [15, 0]];
  openPassages([building], [{ line, width: 2.5, height: 2.7 }]);
  raisePassages([building], [{ osm: "w2", kind: "footway", layer: 1, bridge: false, tunnel: false, line: [[-3, 20], [15, 20]], width: 2.5, deck: [89.5, 89.8] }]);
  assert.ok((building.passages ?? []).every((o) => o.ground === undefined));
});

test("a passage up a slope over the building's base opens its walls and has its room from the ground there up", () => {
  const building = block();
  const heightAt = (e: number) => 84 + e / 6;
  openPassages([building], [{ line: [[-3, 0], [15, 0]], width: 2.5, height: 2.7 }]);
  openPassages([building], [{ line: [[0.2, -8], [0.2, 8]], width: 1, height: 0 }]);
  const [eastOpenings, rooms] = [1, 1];
  assert.equal(raisePassagesUpSlopes([building], heightAt), eastOpenings + rooms);
  const grounds = (building.passages ?? []).map((o) => (o.ground === undefined ? undefined : Math.round(o.ground * 100) / 100));
  assert.deepEqual(grounds.filter((g) => g !== undefined), [86]);
  assert.equal(grounds.filter((g) => g === undefined).length, 3);
  assert.deepEqual((building.passageRooms ?? []).map((room) => room.ground), [86]);
  const higherGround = () => 90;
  raisePassagesUpSlopes([building], higherGround);
  assert.equal(Math.round(Math.min(...(building.passages ?? []).map((o) => o.ground ?? 0))), 86);
  assert.deepEqual((building.passageRooms ?? []).map((room) => room.ground), [86]);
});

test("rooms meeting at an opening between two parts take the higher ceiling there, and the openings reach up to their rooms'", () => {
  const part = (osm: string, west: number): Building => ({ ...block(), osm, part: true, polygon: { outer: [[west, -5], [west + 12, -5], [west + 12, 5], [west, 5]], holes: [] } });
  const [west, east] = [part("w1", 0), part("w2", 12)];
  const heightAt = (e: number) => 86 - e / 12;
  openPassages([west, east], [{ line: [[-3, 0], [27, 0]], width: 2.5, height: 3 }]);
  raisePassagesUpSlopes([west, east], heightAt);
  const rooms = [west, east].flatMap((b) => b.passageRooms ?? []);
  assert.equal(rooms.length, 2);
  for (const room of rooms) {
    assert.equal(room.grounds?.length, room.sections.length);
    assert.ok(room.sections.length >= 5);
    for (const [k, [l, r]] of room.sections.entries()) {
      assert.ok(Math.abs((room.grounds?.[k] ?? 0) - heightAt((l[0] + r[0]) / 2)) < 1e-9);
    }
  }
  const at = (room: (typeof rooms)[number], x: number) => {
    const k = room.sections.findIndex(([l]) => Math.abs(l[0] - x) < 1e-6);
    return (room.grounds?.[k] ?? 0) + room.height;
  };
  assert.ok(rooms.every((room) => Math.abs(at(room, 12) - 88) < 1e-9));
  const ceilings = new Map([[0, 89], [12, 88], [24, 87]]);
  for (const b of [west, east]) {
    for (const o of b.passages ?? []) {
      const ceiling = ceilings.get(Math.round(o.from[0]));
      assert.ok(ceiling !== undefined && Math.abs((o.ground ?? 84) + o.height - ceiling) < 1e-9, `${b.osm} opening at ${o.from} up to ${(o.ground ?? 84) + o.height}`);
    }
  }
  const wall = west.passages?.find((o) => Math.abs(o.from[0] - 12) < 1e-6);
  assert.ok(wall && wall.ground !== undefined && Math.abs(wall.ground - 85) < 0.01);
});

test("a room up a slope meets a level one beside its low end at its ceiling there, not at its highest", () => {
  const building = block();
  const heightAt = (e: number, n: number) => (n < -1 ? 84 : 86 - e / 6);
  openPassages([building], [
    { line: [[-3, 0], [15, 0]], width: 2, height: 3 },
    { line: [[8, -2], [15, -2]], width: 1.5, height: 3 },
  ]);
  raisePassagesUpSlopes([building], heightAt);
  const [way, walk] = building.passageRooms ?? [];
  assert.ok(way?.grounds && walk && walk.grounds === undefined);
  const ceiling = (walk.ground ?? 84) + walk.height;
  assert.ok(ceiling > 87.5 && ceiling < 88, `the walk's ceiling at ${ceiling}`);
  assert.ok(Math.abs((way.grounds[0] ?? 0) + way.height - 89) < 1e-9);
});

test("rooms side by side, one space, take the higher ceiling; rooms apart keep their own", () => {
  const building = block();
  // the first two are 0.4 m apart
  openPassages([building], [
    { line: [[-3, -2], [15, -2]], width: 2, height: 3 },
    { line: [[-3, 0.4], [6, 0.4]], width: 2, height: 2.5 },
    { line: [[-3, 4], [15, 4]], width: 1, height: 2 },
  ]);
  matchOpeningsToRooms([building]);
  const ceilings = (building.passageRooms ?? []).map((room) => (room.ground ?? 84) + room.height);
  assert.deepEqual(ceilings, [87, 87, 86]);
});

test("steps down out of a building leave its wall whole over the door at their foot", () => {
  const building = block();
  const heightAt = (e: number) => (e > 11 ? 80 : 84);
  openPassages([building], [{ line: [[-3, 0], [15, 0]], width: 2, height: 3 }]);
  raisePassagesUpSlopes([building], heightAt);
  const top = (e: number) => {
    const o = building.passages?.find((p) => Math.abs(p.from[0] - e) < 1e-6);
    return o && (o.ground ?? 84) + o.height;
  };
  assert.equal(top(0), 87);
  assert.equal(top(12), 83);
  const overTunnel = block();
  openPassages([overTunnel], [{ line: [[-3, 0], [15, 0]], width: 2, height: 0 }]);
  raisePassagesUpSlopes([overTunnel], heightAt);
  assert.ok(overTunnel.passages?.length === 2 && overTunnel.passages.every((o) => o.ground === undefined && o.height === 0));
});

const [west, south] = [700, -400];
const across = (x: number): [Point, Point] => [[west + x, south + 1], [west + x, south - 1]];
const opening = (x: number, extra: { height?: number; ground?: number } = {}) => ({ from: across(x)[0], to: across(x)[1], height: 3, ...extra });
const room = (xs: number[], extra: Partial<PassageRoom> = {}): PassageRoom => ({ sections: xs.map(across), height: 3, closed: [false, false], walls: [], ...extra });
const slanting = (rise: number) => (x: number) => 84 + (rise * (x - west)) / 12;
const decked = (rise: number, from = -1, to = 13) => ({ osm: "w2", kind: "footway", layer: 1, bridge: true, tunnel: false, line: [[west + from, south], [west + to, south]] as Point[], width: 2, deck: [slanting(rise)(west + from), slanting(rise)(west + to)] });
const rounded = (values: (number | undefined)[]) => values.map((v) => (v === undefined ? v : Math.round(v * 100) / 100));

test("a deck gives an opening and a room their height only where it is under them, and a sloping room one for each stretch", () => {
  const raised = (rise: number, from?: number, to?: number) => {
    const building = { ...block(), passages: [opening(0), opening(12)], passageRooms: [room([0, 12])] };
    raisePassages([building], [decked(rise, from, to)]);
    return { openings: rounded(building.passages.map((o: Opening) => o.ground)), room: building.passageRooms[0] as PassageRoom };
  };
  const steep = raised(1.2);
  assert.deepEqual(steep.openings, [84, 85.2]);
  assert.equal(rounded([steep.room.ground])[0], 85.2);
  assert.deepEqual(rounded(steep.room.grounds ?? []), [84, 84.3, 84.6, 84.9, 85.2]);
  assert.deepEqual(steep.room.sections.map(([l, r]) => [l[0] - west, l[1] - south, r[1] - south]), [0, 3, 6, 9, 12].map((x) => [x, 1, -1]));
  const gentle = raised(0.2);
  assert.deepEqual([rounded([gentle.room.ground])[0], gentle.room.grounds, gentle.room.sections.length], [84.2, undefined, 2]);
  const short = raised(1.2, -1, 6);
  assert.deepEqual([short.openings[1], short.room.ground], [undefined, undefined]);
});

test("up a slope, what stands enough over the base or a door far under it is moved, and what has a height is left", () => {
  const moved = (ground: number, extra: { height?: number; ground?: number } = {}, base: number | undefined = 84) => {
    const building = { ...block(), base: base as number, passages: [opening(0, extra)] };
    const count = raisePassagesUpSlopes([building], () => ground);
    return [count, building.passages[0]?.ground];
  };
  assert.deepEqual(moved(84.3), [1, 84.3]);
  assert.deepEqual(moved(84.1), [0, undefined]);
  assert.deepEqual(moved(82.4), [1, 82.4]);
  assert.deepEqual(moved(83), [0, undefined]);
  assert.deepEqual(moved(82.4, { height: 0 }), [0, undefined]);
  assert.deepEqual(moved(86, { ground: 85 }), [0, 85]);
  const baseless = { ...block(), passages: [opening(0)], passageRooms: [room([0, 12])] };
  delete (baseless as Building).base;
  assert.equal(raisePassagesUpSlopes([baseless], () => 90), 0);
});

test("a room only partly over known ground stands at the highest of it, with no slope of its own", () => {
  const building = { ...block(), passageRooms: [room([0, 12])] };
  assert.equal(raisePassagesUpSlopes([building], (e) => (e > west + 7 ? undefined : slanting(2.4)(e))), 1);
  assert.deepEqual([rounded([building.passageRooms[0]?.ground])[0], building.passageRooms[0]?.grounds], [85.2, undefined]);
});

test("ceilings are matched on from room to room, and an opening reaches up only a strip's height", () => {
  const building = { ...block(), passages: [opening(0), { from: across(8)[1], to: across(8)[0], height: 3 }], passageRooms: [room([0, 4]), room([4, 8]), room([8, 12], { ground: 85 })] };
  matchOpeningsToRooms([building]);
  assert.deepEqual(building.passageRooms.map((r) => (r.ground ?? 84) + r.height), [88, 88, 88]);
  assert.deepEqual(building.passages.map((o) => o.height), [4, 4]);
  const far = { ...block(), passages: [opening(0, { ground: 80 })], passageRooms: [room([0, 4])] };
  matchOpeningsToRooms([far]);
  assert.equal(far.passages[0]?.height, 3);
});
