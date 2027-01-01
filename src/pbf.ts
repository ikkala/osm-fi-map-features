// The field numbers are those of OpenStreetMap's PBF format: https://wiki.openstreetmap.org/wiki/PBF_Format
import { inflateSync, zstdDecompressSync } from "node:zlib";
import { itemAt } from "./sequences.ts";

type Tags = Record<string, string>;

export type MemberType = "node" | "way" | "relation";

export interface OsmData {
  /** When the data was taken (ISO 8601): the header's replication timestamp, where it tells */
  timestamp?: string;
  nodes: {
    /** Ascending */
    ids: Float64Array;
    /** In units of 1e-7 degrees, as OSM keeps them */
    lat: Int32Array;
    lon: Int32Array;
    /** By the node's index */
    tags: Map<number, Tags>;
  };
  ways: {
    /** Ascending */
    ids: Float64Array;
    /** Way i's nodes are nodeIndex[start[i]] up to nodeIndex[start[i + 1]], -1 where the node is not in the data */
    start: Uint32Array;
    nodeIndex: Int32Array;
    tags: (Tags | undefined)[];
  };
  relations: {
    /** Ascending */
    ids: Float64Array;
    members: { type: MemberType; ref: number; role: string }[][];
    tags: (Tags | undefined)[];
  };
}

const SUPPORTED_FEATURES = new Set(["OsmSchema-V0.6", "DenseNodes"]);
const MEMBER_TYPES: readonly MemberType[] = ["node", "way", "relation"];
const NANODEGREES_PER_OSM_UNIT = 100;
const CUT_SHORT = "PBF: the file is cut short";

class ProtobufMessage {
  readonly #bytes: Uint8Array;
  #at: number;
  readonly #end: number;
  field = 0;
  wireType = 0;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.#bytes = bytes;
    this.#at = start;
    this.#end = end;
  }

  next(): boolean {
    if (this.#at >= this.#end) {
      return false;
    }
    const key = this.varint();
    this.field = Math.floor(key / 8);
    this.wireType = key % 8;
    return true;
  }

  /** Multiplies rather than shifts, which would cut it to 32 bits: exact up to 2^53 */
  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.#byte();
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        return value;
      }
      scale *= 128;
    }
  }

  int64(): number {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = this.#byte();
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) {
        return Number(BigInt.asIntN(64, value));
      }
    }
  }

  zigzag(): number {
    const n = this.varint();
    return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
  }

  bytes(): Uint8Array {
    const start = this.#advance(this.varint());
    return this.#bytes.subarray(start, this.#at);
  }

  message(): ProtobufMessage {
    const start = this.#advance(this.varint());
    return new ProtobufMessage(this.#bytes, start, this.#at);
  }

  #byte(): number {
    const byte = this.#bytes[this.#at];
    if (byte === undefined) {
      throw new Error(CUT_SHORT);
    }
    this.#at++;
    return byte;
  }

  #advance(byteCount: number): number {
    const start = this.#at;
    if (start + byteCount > this.#bytes.length) {
      throw new Error(CUT_SHORT);
    }
    this.#at += byteCount;
    return start;
  }

  /** A repeated field's numbers may come packed or one at a time */
  numbers(into: number[], read: (m: ProtobufMessage) => number): void {
    if (this.wireType !== 2) {
      into.push(read(this));
      return;
    }
    const packed = this.message();
    while (packed.#at < packed.#end) {
      into.push(read(packed));
    }
  }

  skip(): void {
    if (this.wireType === 0) {
      this.varint();
    } else if (this.wireType === 1) {
      this.#advance(8);
    } else if (this.wireType === 2) {
      this.#advance(this.varint());
    } else if (this.wireType === 5) {
      this.#advance(4);
    } else {
      throw new Error(`PBF: unknown wire type ${this.wireType}`);
    }
  }
}

const unsigned = (m: ProtobufMessage) => m.varint();
const signed = (m: ProtobufMessage) => m.zigzag();

function stringAt(strings: string[], index: number | undefined): string {
  const s = index === undefined ? undefined : strings[index];
  if (s === undefined) {
    throw new Error(`PBF: no string ${index} in the block's table`);
  }
  return s;
}

function memberType(index: number | undefined): MemberType {
  const type = index === undefined ? undefined : MEMBER_TYPES[index];
  if (type === undefined) {
    throw new Error(`PBF: unknown type of a relation's member ${index}`);
  }
  return type;
}

class GrowingColumn {
  #values = new Float64Array(1024);
  length = 0;

  push(value: number): void {
    if (this.length === this.#values.length) {
      const grown = new Float64Array(this.#values.length * 2);
      grown.set(this.#values);
      this.#values = grown;
    }
    this.#values[this.length++] = value;
  }

  done(): Float64Array {
    return this.#values.slice(0, this.length);
  }
}

function* blocks(file: Uint8Array): Generator<{ type: string; data: Uint8Array }> {
  let at = 0;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  while (at < file.length) {
    const headerLength = view.getUint32(at);
    const header = new ProtobufMessage(file, at + 4, at + 4 + headerLength);
    let type = "";
    let size = 0;
    while (header.next()) {
      if (header.field === 1) {
        type = new TextDecoder().decode(header.bytes());
      } else if (header.field === 3) {
        size = header.varint();
      } else {
        header.skip();
      }
    }
    at += 4 + headerLength;
    yield { type, data: blobData(new ProtobufMessage(file, at, at + size)) };
    at += size;
  }
}

function blobData(blob: ProtobufMessage): Uint8Array {
  while (blob.next()) {
    if (blob.field === 1) {
      return blob.bytes();
    } else if (blob.field === 3) {
      return inflateSync(blob.bytes());
    } else if (blob.field === 7) {
      return zstdDecompressSync(blob.bytes());
    }
    blob.skip();
  }
  throw new Error("PBF: a block compressed in a way not read here (lzma, bzip2 or lz4)");
}

function readHeader(data: Uint8Array): string | undefined {
  const header = new ProtobufMessage(data);
  let timestamp: string | undefined;
  while (header.next()) {
    if (header.field === 4) {
      const feature = new TextDecoder().decode(header.bytes());
      if (!SUPPORTED_FEATURES.has(feature)) {
        throw new Error(`PBF: the file needs ${feature}, which is not read here`);
      }
    } else if (header.field === 32) {
      timestamp = new Date(header.varint() * 1000).toISOString().replace(".000Z", "Z");
    } else {
      header.skip();
    }
  }
  return timestamp;
}

export function readOsmPbf(file: Uint8Array): OsmData {
  const nodeIds = new GrowingColumn();
  const lat = new GrowingColumn();
  const lon = new GrowingColumn();
  const nodeTags = new Map<number, Tags>();
  const wayIds = new GrowingColumn();
  const wayStart = new GrowingColumn();
  const wayRefs = new GrowingColumn();
  const wayTags: (Tags | undefined)[] = [];
  const relationIds: number[] = [];
  const relationMembers: { type: MemberType; ref: number; role: string }[][] = [];
  const relationTags: (Tags | undefined)[] = [];
  // the same keys and values recur in every block: one string each
  const interned = new Map<string, string>();
  const decoder = new TextDecoder();
  let timestamp: string | undefined;

  const tagsOf = (strings: string[], keys: number[], values: number[]): Tags | undefined => {
    if (keys.length === 0) {
      return undefined;
    }
    const tags: Tags = {};
    keys.forEach((key, i) => (tags[stringAt(strings, key)] = stringAt(strings, values[i])));
    return tags;
  };

  for (const { type, data } of blocks(file)) {
    if (type === "OSMHeader") {
      timestamp = readHeader(data);
      continue;
    }
    if (type !== "OSMData") {
      continue;
    }
    const block = new ProtobufMessage(data);
    const strings: string[] = [];
    const groups: ProtobufMessage[] = [];
    let granularity = 100;
    let latOffset = 0;
    let lonOffset = 0;
    while (block.next()) {
      if (block.field === 1) {
        const table = block.message();
        while (table.next()) {
          if (table.field === 1) {
            const s = decoder.decode(table.bytes());
            strings.push(interned.get(s) ?? (interned.set(s, s), s));
          } else {
            table.skip();
          }
        }
      } else if (block.field === 2) {
        groups.push(block.message());
      } else if (block.field === 17) {
        granularity = block.varint();
      } else if (block.field === 19) {
        latOffset = block.int64();
      } else if (block.field === 20) {
        lonOffset = block.int64();
      } else {
        block.skip();
      }
    }
    const toLat = (raw: number) => Math.round((latOffset + granularity * raw) / NANODEGREES_PER_OSM_UNIT);
    const toLon = (raw: number) => Math.round((lonOffset + granularity * raw) / NANODEGREES_PER_OSM_UNIT);
    const addNode = (id: number, la: number, lo: number, tags: Tags | undefined) => {
      if (tags) {
        nodeTags.set(nodeIds.length, tags);
      }
      nodeIds.push(id);
      lat.push(toLat(la));
      lon.push(toLon(lo));
    };

    for (const group of groups) {
      while (group.next()) {
        if (group.field === 1) {
          const node = group.message();
          let id = 0;
          let la = 0;
          let lo = 0;
          const keys: number[] = [];
          const values: number[] = [];
          while (node.next()) {
            if (node.field === 1) id = node.zigzag();
            else if (node.field === 2) node.numbers(keys, unsigned);
            else if (node.field === 3) node.numbers(values, unsigned);
            else if (node.field === 8) la = node.zigzag();
            else if (node.field === 9) lo = node.zigzag();
            else node.skip();
          }
          addNode(id, la, lo, tagsOf(strings, keys, values));
        } else if (group.field === 2) {
          const dense = group.message();
          const ids: number[] = [];
          const las: number[] = [];
          const los: number[] = [];
          const keysValues: number[] = [];
          while (dense.next()) {
            if (dense.field === 1) dense.numbers(ids, signed);
            else if (dense.field === 8) dense.numbers(las, signed);
            else if (dense.field === 9) dense.numbers(los, signed);
            else if (dense.field === 10) dense.numbers(keysValues, unsigned);
            else dense.skip();
          }
          let [id, la, lo, kv] = [0, 0, 0, 0];
          for (let i = 0; i < ids.length; i++) {
            const idDelta = ids[i];
            const latDelta = las[i];
            const lonDelta = los[i];
            if (idDelta === undefined || latDelta === undefined || lonDelta === undefined) {
              throw new Error("PBF: a node without its coordinates");
            }
            id += idDelta;
            la += latDelta;
            lo += lonDelta;
            let tags: Tags | undefined;
            // each node's keys and values in turn, ended by a 0; none at all when no node has tags
            for (let key = keysValues[kv]; key !== undefined && key !== 0; key = keysValues[kv]) {
              tags ??= {};
              tags[stringAt(strings, key)] = stringAt(strings, keysValues[kv + 1]);
              kv += 2;
            }
            kv++;
            addNode(id, la, lo, tags);
          }
        } else if (group.field === 3) {
          const way = group.message();
          const keys: number[] = [];
          const values: number[] = [];
          const refs: number[] = [];
          let id = 0;
          while (way.next()) {
            if (way.field === 1) id = way.varint();
            else if (way.field === 2) way.numbers(keys, unsigned);
            else if (way.field === 3) way.numbers(values, unsigned);
            else if (way.field === 8) way.numbers(refs, signed);
            else way.skip();
          }
          wayIds.push(id);
          wayStart.push(wayRefs.length);
          let ref = 0;
          for (const delta of refs) {
            ref += delta;
            wayRefs.push(ref);
          }
          wayTags.push(tagsOf(strings, keys, values));
        } else if (group.field === 4) {
          const relation = group.message();
          const keys: number[] = [];
          const values: number[] = [];
          const roles: number[] = [];
          const memberIds: number[] = [];
          const types: number[] = [];
          let id = 0;
          while (relation.next()) {
            if (relation.field === 1) id = relation.varint();
            else if (relation.field === 2) relation.numbers(keys, unsigned);
            else if (relation.field === 3) relation.numbers(values, unsigned);
            else if (relation.field === 8) relation.numbers(roles, unsigned);
            else if (relation.field === 9) relation.numbers(memberIds, signed);
            else if (relation.field === 10) relation.numbers(types, unsigned);
            else relation.skip();
          }
          let ref = 0;
          relationIds.push(id);
          relationMembers.push(
            memberIds.map((delta, i) => {
              ref += delta;
              return { type: memberType(types[i]), ref, role: stringAt(strings, roles[i]) };
            }),
          );
          relationTags.push(tagsOf(strings, keys, values));
        } else {
          group.skip();
        }
      }
    }
  }
  wayStart.push(wayRefs.length);

  const nodes = sortedById({ ids: nodeIds.done(), lat: Int32Array.from(lat.done()), lon: Int32Array.from(lon.done()), tags: nodeTags });
  const refs = wayRefs.done();
  const nodeIndex = new Int32Array(refs.length);
  refs.forEach((ref, i) => {
    nodeIndex[i] = indexOf(nodes.ids, ref);
  });
  return {
    ...(timestamp !== undefined && { timestamp }),
    nodes,
    ways: sortedWays({ ids: wayIds.done(), start: Uint32Array.from(wayStart.done()), nodeIndex, tags: wayTags }),
    relations: sortedRelations({ ids: Float64Array.from(relationIds), members: relationMembers, tags: relationTags }),
  };
}

export function indexOf(ascendingIds: Float64Array, id: number): number {
  let low = 0;
  let high = ascendingIds.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = ascendingIds[middle];
    if (at === id) {
      return middle;
    }
    if (at !== undefined && at < id) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return -1;
}

function ascending(ids: Float64Array): boolean {
  let previous = -Infinity;
  for (const id of ids) {
    if (id <= previous) {
      return false;
    }
    previous = id;
  }
  return true;
}

/** Undefined where they are ascending already, as in most files */
function ascendingOrder(ids: Float64Array): Uint32Array | undefined {
  if (ascending(ids)) {
    return undefined;
  }
  return Uint32Array.from(ids.keys()).sort((a, b) => itemAt(ids, a) - itemAt(ids, b));
}

function sortedById(nodes: OsmData["nodes"]): OsmData["nodes"] {
  const by = ascendingOrder(nodes.ids);
  if (!by) {
    return nodes;
  }
  const newIndex = new Uint32Array(by.length);
  by.forEach((old, i) => (newIndex[old] = i));
  return {
    ids: Float64Array.from(by, (old) => itemAt(nodes.ids, old)),
    lat: Int32Array.from(by, (old) => itemAt(nodes.lat, old)),
    lon: Int32Array.from(by, (old) => itemAt(nodes.lon, old)),
    tags: new Map([...nodes.tags].map(([old, tags]) => [itemAt(newIndex, old), tags])),
  };
}

function sortedWays(ways: OsmData["ways"]): OsmData["ways"] {
  const by = ascendingOrder(ways.ids);
  if (!by) {
    return ways;
  }
  const start = new Uint32Array(by.length + 1);
  const nodeIndex = new Int32Array(ways.nodeIndex.length);
  let end = 0;
  by.forEach((old, i) => {
    const wayNodes = ways.nodeIndex.subarray(itemAt(ways.start, old), itemAt(ways.start, old + 1));
    nodeIndex.set(wayNodes, end);
    end += wayNodes.length;
    start[i + 1] = end;
  });
  return { ids: Float64Array.from(by, (old) => itemAt(ways.ids, old)), start, nodeIndex, tags: Array.from(by, (old) => ways.tags[old]) };
}

function sortedRelations(relations: OsmData["relations"]): OsmData["relations"] {
  const by = ascendingOrder(relations.ids);
  if (!by) {
    return relations;
  }
  return {
    ids: Float64Array.from(by, (old) => itemAt(relations.ids, old)),
    members: Array.from(by, (old) => itemAt(relations.members, old)),
    tags: Array.from(by, (old) => relations.tags[old]),
  };
}
