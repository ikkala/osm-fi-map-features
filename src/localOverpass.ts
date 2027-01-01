import { parseOverpassResponse, type OverpassResponse } from "./osm.ts";
import { indexOf, type OsmData } from "./pbf.ts";
import { itemAt, present } from "./sequences.ts";

type ElementType = "node" | "way" | "relation";

interface Filter {
  key: string;
  /** Unset: any value */
  value?: string | RegExp;
}

interface Selector {
  types: ElementType[];
  filters: Filter[];
}

export interface LocalQuery {
  /** south, west, north, east, in units of 1e-7 degrees */
  box: [number, number, number, number];
  selectors: Selector[];
  out: "geom" | "body" | "center";
}

const UNITS = 1e7;
const STRING = String.raw`"((?:[^"\\]|\\.)*)"|([\w:-]+)`;
const FILTER = new RegExp(String.raw`\[(?:${STRING})(?:(=|~)(?:${STRING}))?\]`, "y");
const OUTS: Record<string, LocalQuery["out"]> = { geom: "geom", "": "body", center: "center", "tags center": "center" };

export function parseLocalQuery(query: string): LocalQuery {
  const fail = (why: string): never => {
    throw new Error(`the OSM data read from a file cannot answer this query (${why}): ${query.slice(0, 200)}`);
  };
  const header = /^\[out:json\](?:\[timeout:\d+\])?\[bbox:([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\];\s*/.exec(query) ?? fail("no [bbox]");
  const side = (group: number) => Math.round(Number(header[group]) * UNITS);
  const outMatch = /\bout\s*([a-z ]*?)\s*;\s*$/.exec(query) ?? fail("no out");
  const [, outStatement = ""] = outMatch;
  const out = OUTS[outStatement] ?? fail(`out ${outStatement}`);
  const body = query.slice(header[0].length, outMatch.index).trim();
  const statements = (body.startsWith("(") && body.endsWith(");") ? body.slice(1, -2) : body)
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const selectors = statements.map((statement) => {
    const typeMatch = /^(node|way|relation|nwr)/.exec(statement) ?? fail(`statement ${statement}`);
    const filters: Filter[] = [];
    FILTER.lastIndex = typeMatch[0].length;
    while (FILTER.lastIndex < statement.length) {
      const [, quotedKey, plainKey = "", operator, quotedText, plainText = ""] = FILTER.exec(statement) ?? fail(`statement ${statement}`);
      const key = unescape(quotedKey ?? plainKey);
      const text = unescape(quotedText ?? plainText);
      filters.push(operator === undefined ? { key } : { key, value: operator === "=" ? text : new RegExp(text) });
    }
    if (filters.length === 0) {
      fail(`statement ${statement} without tags`);
    }
    const type = typeMatch[1];
    const types: ElementType[] = type === "nwr" ? ["node", "way", "relation"] : type === "node" ? ["node"] : type === "way" ? ["way"] : ["relation"];
    return { types, filters };
  });
  return { box: [side(1), side(2), side(3), side(4)], selectors, out };
}

function unescape(text: string): string {
  return text.replace(/\\(.)/g, "$1");
}

function matches(tags: Record<string, string> | undefined, selectors: Selector[], type: ElementType): boolean {
  return (
    tags !== undefined &&
    selectors.some(
      (s) =>
        s.types.includes(type) &&
        s.filters.every((f) => {
          const value = tags[f.key];
          return value !== undefined && (f.value === undefined || (typeof f.value === "string" ? value === f.value : f.value.test(value)));
        }),
    )
  );
}

type Box = LocalQuery["box"];

function inBox(box: Box, lat: number, lon: number): boolean {
  return lat >= box[0] && lat <= box[2] && lon >= box[1] && lon <= box[3];
}

function segmentMeets(box: Box, aLat: number, aLon: number, bLat: number, bLon: number): boolean {
  let low = 0;
  let high = 1;
  const edges: [number, number][] = [
    [aLat - bLat, aLat - box[0]],
    [bLat - aLat, box[2] - aLat],
    [aLon - bLon, aLon - box[1]],
    [bLon - aLon, box[3] - aLon],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) {
        return false;
      }
    } else {
      const t = q / p;
      if (p < 0) {
        low = Math.max(low, t);
      } else {
        high = Math.min(high, t);
      }
    }
  }
  return low <= high;
}

/** An index is -1 for a node not in the data; with none there the box is empty, its south over its north */
function nodesBox(nodes: OsmData["nodes"], indices: Iterable<number>): Box {
  let [south, west, north, east] = [2 ** 31 - 1, 2 ** 31 - 1, -(2 ** 31), -(2 ** 31)];
  for (const i of indices) {
    if (i >= 0) {
      const lat = present(nodes.lat[i]);
      const lon = present(nodes.lon[i]);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
  }
  return [south, west, north, east];
}

const boxesOf = new WeakMap<OsmData, Int32Array>();

/** Four numbers for each way: south, west, north, east */
function wayBoxes(data: OsmData): Int32Array {
  const known = boxesOf.get(data);
  if (known) {
    return known;
  }
  const { nodes, ways } = data;
  const boxes = new Int32Array(4 * ways.ids.length);
  for (let w = 0; w < ways.ids.length; w++) {
    boxes.set(nodesBox(nodes, ways.nodeIndex.subarray(ways.start[w], ways.start[w + 1])), 4 * w);
  }
  boxesOf.set(data, boxes);
  return boxes;
}

/**
 * Answers as Overpass would, but only queries of unionQuery's form: a way with a stretch in the box is there, and a
 * relation with a member node or way in it, each whole
 */
export function answerLocally(data: OsmData, query: string): OverpassResponse {
  const { box, selectors, out } = parseLocalQuery(query);
  const { nodes, ways, relations } = data;
  const point = (i: number) => ({ lat: present(nodes.lat[i]) / UNITS, lon: present(nodes.lon[i]) / UNITS });
  const nodeInBox = (i: number) => inBox(box, present(nodes.lat[i]), present(nodes.lon[i]));

  const boxes = wayBoxes(data);
  const wayNodes = (w: number) => ways.nodeIndex.subarray(ways.start[w], ways.start[w + 1]);
  const wayMeets = (w: number): boolean => {
    if (present(boxes[4 * w]) > box[2] || present(boxes[4 * w + 2]) < box[0] || present(boxes[4 * w + 1]) > box[3] || present(boxes[4 * w + 3]) < box[1]) {
      return false;
    }
    let last = -1;
    for (const i of wayNodes(w)) {
      if (i < 0) {
        continue;
      }
      if (nodeInBox(i) || (last >= 0 && segmentMeets(box, present(nodes.lat[last]), present(nodes.lon[last]), present(nodes.lat[i]), present(nodes.lon[i])))) {
        return true;
      }
      last = i;
    }
    return false;
  };
  const wayIndices = (w: number) => [...wayNodes(w)].filter((i) => i >= 0);
  const geometry = (w: number) => wayIndices(w).map(point);
  const center = (indices: number[]) => {
    if (indices.length === 0) {
      return undefined;
    }
    const [south, west, north, east] = nodesBox(nodes, indices);
    // as Overpass works it out and prints it: from its latitudes stored above the south pole, to 7 decimals
    const fixed = (degrees: number) => Number(degrees.toFixed(7));
    const latitude = (units: number) => (units + 90 * UNITS) / UNITS - 90;
    return { lat: fixed((latitude(south) + latitude(north)) / 2), lon: fixed((west / UNITS + east / UNITS) / 2) };
  };

  const elements: unknown[] = [];
  const nodeHits = [...nodes.tags].filter(([i, tags]) => nodeInBox(i) && matches(tags, selectors, "node")).map(([i]) => i);
  for (const i of nodeHits.sort((a, b) => a - b)) {
    elements.push({ type: "node", id: nodes.ids[i], ...point(i), tags: nodes.tags.get(i) });
  }
  for (let w = 0; w < ways.ids.length; w++) {
    if (!wayMeets(w) || !matches(ways.tags[w], selectors, "way")) {
      continue;
    }
    const shape = out === "geom" ? { geometry: geometry(w) } : out === "center" ? { center: center(wayIndices(w)) } : {};
    elements.push({ type: "way", id: ways.ids[w], tags: ways.tags[w], ...shape });
  }
  for (let r = 0; r < relations.ids.length; r++) {
    if (!matches(relations.tags[r], selectors, "relation")) {
      continue;
    }
    const members = itemAt(relations.members, r).map((member) => ({
      ...member,
      index: member.type === "node" ? indexOf(nodes.ids, member.ref) : member.type === "way" ? indexOf(ways.ids, member.ref) : -1,
    }));
    const meets = members.some((m) => m.index >= 0 && (m.type === "node" ? nodeInBox(m.index) :m.type === "way" && wayMeets(m.index)));
    if (!meets) {
      continue;
    }
    if (out === "center") {
      const indices = members.flatMap((m) => (m.index < 0 ? [] : m.type === "node" ? [m.index] : m.type === "way" ? wayIndices(m.index) : []));
      elements.push({ type: "relation", id: relations.ids[r], tags: relations.tags[r], center: center(indices) });
      continue;
    }
    elements.push({
      type: "relation",
      id: relations.ids[r],
      tags: relations.tags[r],
      members: members.map(({ type, ref, role, index }) => {
        if (out !== "geom" || index < 0) {
          return { type, ref, role };
        }
        return type === "node" ? { type, ref, role, ...point(index) } : type === "way" ? { type, ref, role, geometry: geometry(index) } : { type, ref, role };
      }),
    });
  }
  return parseOverpassResponse({ osm3s: { timestamp_osm_base: data.timestamp }, elements });
}
