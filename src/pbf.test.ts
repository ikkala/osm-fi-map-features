import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { indexOf, readOsmPbf } from "./pbf.ts";
import { pairsOf } from "./sequences.ts";

const varint = (n: number): number[] => {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
const key = (field: number, wire: number) => varint(field * 8 + wire);
const varintField = (field: number, n: number) => [...key(field, 0), ...varint(n)];
const bytes = (field: number, data: number[] | Uint8Array) => [...key(field, 2), ...varint(data.length), ...data];
const text = (field: number, s: string) => bytes(field, [...new TextEncoder().encode(s)]);
const packed = (field: number, ns: number[]) => bytes(field, ns.flatMap(varint));
const deltas = (ns: number[]) => pairsOf([0, ...ns]).map(([previous, n]) => zigzag(n - previous));

function block(type: string, data: number[], compress: boolean): number[] {
  const blob = compress ? [...varintField(2, data.length), ...bytes(3, deflateSync(Uint8Array.from(data)))] : bytes(1, data);
  const header = [...text(1, type), ...varintField(3, blob.length)];
  return [(header.length >>> 24) & 255, (header.length >>> 16) & 255, (header.length >>> 8) & 255, header.length & 255, ...header, ...blob];
}

interface Strings {
  table: string[];
  at: (s: string) => number;
}

function strings(): Strings {
  const table = [""];
  return { table, at: (s) => (table.includes(s) ? table.indexOf(s) : table.push(s) - 1) };
}

function primitiveBlock(s: Strings, groups: number[][]): number[] {
  return [...bytes(1, s.table.flatMap((t) => text(1, t))), ...groups.flatMap((g) => bytes(2, g)), ...varintField(17, 100)];
}

const header = (features: string[], timestamp?: number) => [...features.flatMap((f) => text(4, f)), ...(timestamp === undefined ? [] : varintField(32, timestamp))];

function file(): Uint8Array {
  const s = strings();
  const dense = [
    ...packed(1, deltas([10, 11, 12])),
    // in steps of the block's granularity, 100 nanodegrees
    ...packed(8, deltas([615000000, 615000100, 615001000])),
    ...packed(9, deltas([237500000, 237500100, 237501000])),
    ...packed(10, [s.at("natural"), s.at("tree"), 0, 0, s.at("highway"), s.at("street_lamp"), s.at("name"), s.at("Ä"), 0]),
  ];
  const way = [...varintField(1, 20), ...packed(2, [s.at("highway")]), ...packed(3, [s.at("residential")]), ...packed(8, deltas([10, 11, 99]))];
  const relation = [
    ...varintField(1, 30),
    ...packed(2, [s.at("type")]),
    ...packed(3, [s.at("multipolygon")]),
    ...packed(8, [s.at("outer"), s.at("")]),
    ...packed(9, deltas([20, 12])),
    ...packed(10, [1, 0]),
  ];
  const plainNodeOutOfOrder = [...bytes(1, [...varintField(1, zigzag(5)), ...varintField(8, zigzag(614000000)), ...varintField(9, zigzag(-10))])];
  return Uint8Array.from([
    ...block("OSMHeader", header(["OsmSchema-V0.6", "DenseNodes"], 1765246328), false),
    ...block("OSMData", primitiveBlock(s, [bytes(2, dense), bytes(3, way), bytes(4, relation)]), true),
    ...block("OSMData", primitiveBlock(strings(), [plainNodeOutOfOrder]), false),
  ]);
}

test("reads dense and plain nodes, ways and relations, sorted by id", () => {
  const data = readOsmPbf(file());
  assert.equal(data.timestamp, "2025-12-09T02:12:08Z");
  assert.deepEqual([...data.nodes.ids], [5, 10, 11, 12]);
  assert.deepEqual([...data.nodes.lat], [614000000, 615000000, 615000100, 615001000]);
  assert.deepEqual([...data.nodes.lon], [-10, 237500000, 237500100, 237501000]);
  assert.deepEqual([...data.nodes.tags], [
    [1, { natural: "tree" }],
    [3, { highway: "street_lamp", name: "Ä" }],
  ]);
  assert.deepEqual([...data.ways.ids], [20]);
  assert.deepEqual(data.ways.tags, [{ highway: "residential" }]);
  assert.deepEqual([...data.ways.nodeIndex.subarray(data.ways.start[0], data.ways.start[1])], [1, 2, -1]);
  assert.deepEqual(data.relations.members, [
    [
      { type: "way", ref: 20, role: "outer" },
      { type: "node", ref: 12, role: "" },
    ],
  ]);
  assert.deepEqual(data.relations.tags, [{ type: "multipolygon" }]);
});

test("refuses files that need what it cannot read", () => {
  const history = Uint8Array.from(block("OSMHeader", header(["OsmSchema-V0.6", "HistoricalInformation"]), false));
  assert.throws(() => readOsmPbf(history), /HistoricalInformation/);
});

test("a block's offsets, either side of zero, move its nodes", () => {
  const int64 = (field: number, n: bigint) => {
    const groups = BigInt.asUintN(64, n).toString(2).padStart(70, "0").match(/.{7}/g) ?? [];
    return [...key(field, 0), ...groups.reverse().map((bits, i) => parseInt(bits, 2) | (i < 9 ? 128 : 0))];
  };
  const node = bytes(1, [...varintField(1, zigzag(5)), ...varintField(8, zigzag(3)), ...varintField(9, zigzag(-3))]);
  const data = [...primitiveBlock(strings(), [node]), ...int64(19, 61500000000n), ...int64(20, -23750000000n)];
  const { nodes } = readOsmPbf(Uint8Array.from(block("OSMData", data, false)));
  assert.deepEqual([nodes.lat[0], nodes.lon[0]], [615000003, -237500003]);
});

test("refuses a file cut short anywhere but between blocks", () => {
  const first = block("OSMHeader", header(["OsmSchema-V0.6"]), false);
  const whole = Uint8Array.from([...first, ...block("OSMData", primitiveBlock(strings(), [bytes(1, varintField(1, zigzag(5)))]), false)]);
  assert.equal(readOsmPbf(whole).nodes.ids.length, 1);
  for (let length = 1; length < whole.length; length++) {
    if (length !== first.length) {
      assert.throws(() => readOsmPbf(whole.slice(0, length)), `cut to ${length} bytes`);
    }
  }
});

test("indexOf finds ids by halving", () => {
  const ids = Float64Array.from([2, 5, 9, 2 ** 40]);
  assert.equal(indexOf(ids, 9), 2);
  assert.equal(indexOf(ids, 2 ** 40), 3);
  assert.equal(indexOf(ids, 6), -1);
});
