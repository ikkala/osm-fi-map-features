// The Overpass queries this package asks (unionQuery's: a box, a union of tag selectors, an `out`), answered from OSM
// data read from a file (pbf.ts) as Overpass answers them: a node in the box, a way with a stretch in it, a relation
// with a member node or way in it, each whole and with its whole geometry; sorted by type and id; a way's or a
// relation's centre the middle of its box. Other queries are refused.
import { parseOverpassResponse, type OverpassResponse } from "./osm.ts";
import { indexOf, type OsmData } from "./pbf.ts";

type ElementType = "node" | "way" | "relation";

interface Filter {
  key: string;
  /** Absent: the key is there, with any value */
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

/** Reads a query of unionQuery's form; throws on anything else */
export function parseLocalQuery(query: string): LocalQuery {
  const fail = (why: string): never => {
    throw new Error(`the OSM data read from a file cannot answer this query (${why}): ${query.slice(0, 200)}`);
  };
  const header = /^\[out:json\](?:\[timeout:\d+\])?\[bbox:([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\];\s*/.exec(query) ?? fail("no [bbox]");
  const box = header.slice(1, 5).map((n) => Math.round(Number(n) * UNITS));
  const outMatch = /\bout\s*([a-z ]*?)\s*;\s*$/.exec(query) ?? fail("no out");
  const out = OUTS[outMatch[1]] ?? fail(`out ${outMatch[1]}`);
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
      const m = FILTER.exec(statement) ?? fail(`statement ${statement}`);
      const key = unescape(m[1] ?? m[2]);
      const text = m[4] ?? m[5];
      filters.push(m[3] === undefined ? { key } : { key, value: m[3] === "=" ? unescape(text) : new RegExp(unescape(text)) });
    }
    if (filters.length === 0) {
      fail(`statement ${statement} without tags`);
    }
    const type = typeMatch[1];
    const types: ElementType[] = type === "nwr" ? ["node", "way", "relation"] : type === "node" ? ["node"] : type === "way" ? ["way"] : ["relation"];
    return { types, filters };
  });
  return { box: [box[0], box[1], box[2], box[3]], selectors, out };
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

/** Whether the segment from a to b (lat, lon) crosses the box */
function segmentMeets(box: Box, aLat: number, aLon: number, bLat: number, bLon: number): boolean {
  // clipped to the box along the segment's parameter, from both ends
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

/** The box of the nodes at these indices, those not in the data (-1) left out: an empty one where none is */
function nodesBox(nodes: OsmData["nodes"], indices: Iterable<number>): Box {
  let [south, west, north, east] = [2 ** 31 - 1, 2 ** 31 - 1, -(2 ** 31), -(2 ** 31)];
  for (const i of indices) {
    if (i >= 0) {
      south = Math.min(south, nodes.lat[i]);
      north = Math.max(north, nodes.lat[i]);
      west = Math.min(west, nodes.lon[i]);
      east = Math.max(east, nodes.lon[i]);
    }
  }
  return [south, west, north, east];
}

const boxesOf = new WeakMap<OsmData, Int32Array>();

/** Each way's box: south, west, north, east (an empty one where none of its nodes is in the data) */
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

/** Answers a query of unionQuery's form from the data as Overpass would, parsed as parseOverpassResponse parses its JSON. */
export function answerLocally(data: OsmData, query: string): OverpassResponse {
  const { box, selectors, out } = parseLocalQuery(query);
  const { nodes, ways, relations } = data;
  const point = (i: number) => ({ lat: nodes.lat[i] / UNITS, lon: nodes.lon[i] / UNITS });

  const boxes = wayBoxes(data);
  const wayNodes = (w: number) => ways.nodeIndex.subarray(ways.start[w], ways.start[w + 1]);
  const wayMeets = (w: number): boolean => {
    if (boxes[4 * w] > box[2] || boxes[4 * w + 2] < box[0] || boxes[4 * w + 1] > box[3] || boxes[4 * w + 3] < box[1]) {
      return false;
    }
    let last = -1;
    for (const i of wayNodes(w)) {
      if (i < 0) {
        continue;
      }
      if (inBox(box, nodes.lat[i], nodes.lon[i]) || (last >= 0 && segmentMeets(box, nodes.lat[last], nodes.lon[last], nodes.lat[i], nodes.lon[i]))) {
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
  const nodeHits = [...nodes.tags].filter(([i, tags]) => inBox(box, nodes.lat[i], nodes.lon[i]) && matches(tags, selectors, "node")).map(([i]) => i);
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
    const members = relations.members[r].map((member) => ({
      ...member,
      index: member.type === "node" ? indexOf(nodes.ids, member.ref) : member.type === "way" ? indexOf(ways.ids, member.ref) : -1,
    }));
    const meets = members.some((m) => m.index >= 0 && (m.type === "node" ? inBox(box, nodes.lat[m.index], nodes.lon[m.index]) : m.type === "way" && wayMeets(m.index)));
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
