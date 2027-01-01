// OSM XML as an editor such as JOSM saves edits not uploaded: changed elements have action="modify" or "delete", new
// ones a negative id.
import type { OsmElement, RelationMember } from "./osm.ts";
import { readText, type TextSource } from "./text.ts";

export type EditAction = "modify" | "delete" | "create";

export interface OsmEdit {
  action: EditAction;
  /** A way's geometry is that of its nodes in the file, unset when some of them are not there */
  element: OsmElement;
}

export interface AppliedEdits {
  elements: OsmElement[];
  /** Edits of elements the data does not have (modified or deleted ones) */
  missing: number;
}

interface XmlElement {
  attributes: Map<string, string>;
  tags: Record<string, string>;
  refs: string[];
}

function unescape(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (entity, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith("#x")) {
      return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    }
    if (lower.startsWith("#")) {
      return String.fromCodePoint(Number(lower.slice(1)));
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[lower] ?? entity;
  });
}

function attributes(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const [, key = "", single, double] of text.matchAll(/([\w:-]+)\s*=\s*(?:'([^']*)'|"([^"]*)")/g)) {
    result.set(key, unescape(single ?? double ?? ""));
  }
  return result;
}

function elementsOf(xml: string, name: string): XmlElement[] {
  const pattern = new RegExp(`<${name}\\s([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${name}>)`, "g");
  return [...xml.matchAll(pattern)].map(([, own = "", body = ""]) => {
    const tags: Record<string, string> = {};
    for (const [, tag = ""] of body.matchAll(/<tag\s([^>]*?)\/?>/g)) {
      const a = attributes(tag);
      const k = a.get("k");
      if (k !== undefined) {
        tags[k] = a.get("v") ?? "";
      }
    }
    const refs = [...body.matchAll(/<nd\s([^>]*?)\/?>/g)].flatMap(([, nd = ""]) => attributes(nd).get("ref") ?? []);
    return { attributes: attributes(own), tags, refs };
  });
}

function actionOf(element: XmlElement, id: number): EditAction | undefined {
  const action = element.attributes.get("action");
  if (action === "delete") {
    return "delete";
  }
  if (id < 0) {
    return "create";
  }
  return action === "modify" ? "modify" : undefined;
}

/**
 * An untagged node is a vertex, whose ways are edited in its place. A relation's edit changes only its tags, or deletes
 * it; a new relation throws, and so does a new way without all its nodes.
 */
export function parseOsmEdits(xml: string): OsmEdit[] {
  const edits: OsmEdit[] = [];
  const positions = new Map<string, { lat: number; lon: number }>();
  const moved = new Set<string>();
  for (const node of elementsOf(xml, "node")) {
    const id = Number(node.attributes.get("id"));
    const lat = Number(node.attributes.get("lat"));
    const lon = Number(node.attributes.get("lon"));
    if (!Number.isInteger(id)) {
      continue;
    }
    const placed = Number.isFinite(lat) && Number.isFinite(lon);
    if (placed) {
      positions.set(String(id), { lat, lon });
    }
    const action = actionOf(node, id);
    if (action !== undefined && action !== "delete") {
      moved.add(String(id));
    }
    if (action !== undefined && (action === "delete" || Object.keys(node.tags).length > 0)) {
      edits.push({ action, element: { type: "node", id, tags: node.tags, ...(placed && { lat, lon }) } });
    }
  }
  for (const way of elementsOf(xml, "way")) {
    const id = Number(way.attributes.get("id"));
    if (!Number.isInteger(id)) {
      continue;
    }
    const action = actionOf(way, id) ?? (way.refs.some((ref) => moved.has(ref)) ? "modify" : undefined);
    if (action === undefined) {
      continue;
    }
    const points = way.refs.map((ref) => positions.get(ref));
    const geometry = points.every((p) => p !== undefined) && points.length >= 2 ? points.flatMap((p) => p ?? []) : undefined;
    if (action === "create" && geometry === undefined) {
      throw new Error(`new way ${id} lacks some of its nodes`);
    }
    edits.push({ action, element: { type: "way", id, tags: way.tags, ...(geometry && { geometry }) } });
  }
  for (const relation of elementsOf(xml, "relation")) {
    const id = Number(relation.attributes.get("id"));
    const action = Number.isInteger(id) ? actionOf(relation, id) : undefined;
    if (action === "create") {
      throw new Error(`relation ${id}: new relations are not supported`);
    }
    if (action !== undefined) {
      edits.push({ action, element: { type: "relation", id, tags: relation.tags } });
    }
  }
  return edits;
}

function centre(geometry: { lat: number; lon: number }[]): { lat: number; lon: number } {
  const lat = geometry.reduce((sum, p) => sum + p.lat, 0) / geometry.length;
  const lon = geometry.reduce((sum, p) => sum + p.lon, 0) / geometry.length;
  return { lat, lon };
}

export function applyOsmEdits(elements: OsmElement[], edits: OsmEdit[], addNew: boolean): AppliedEdits {
  const key = (e: OsmElement) => `${e.type}/${e.id}`;
  const changes = new Map(edits.filter((edit) => edit.action !== "create").map((edit) => [key(edit.element), edit]));
  const found = new Set<string>();
  const result: OsmElement[] = [];
  for (const element of elements) {
    const edit = changes.get(key(element));
    if (!edit) {
      result.push(element.type === "relation" && element.members ? { ...element, members: movedMembers(element.members, changes) } : element);
      continue;
    }
    found.add(key(element));
    const changed = edit.element;
    if (edit.action === "delete") {
      continue;
    }
    if (element.type === "node" && changed.type === "node") {
      result.push({ ...element, tags: changed.tags, lat: changed.lat ?? element.lat, lon: changed.lon ?? element.lon });
    } else if (element.type === "relation" && changed.type === "relation") {
      result.push({ ...element, tags: changed.tags, ...(element.members && { members: movedMembers(element.members, changes) }) });
    } else if (element.type === "way" && changed.type === "way") {
      const geometry = changed.geometry && (element.geometry || !element.center) ? changed.geometry : element.geometry;
      const moved = changed.geometry && element.center ? centre(changed.geometry) : element.center;
      result.push({ ...element, tags: changed.tags, ...(geometry && { geometry }), ...(moved && { center: moved }) });
    } else {
      result.push(element);
    }
  }
  if (addNew) {
    result.push(...edits.filter(({ action }) => action === "create").flatMap(({ element }) => asFetched(element) ?? []));
    for (const [k, { action, element }] of changes) {
      const firstTaggedHere = action === "modify" && !found.has(k) && Object.keys(element.tags ?? {}).length > 0 ? asFetched(element) : undefined;
      if (firstTaggedHere) {
        result.push(firstTaggedHere);
        found.add(k);
      }
    }
  }
  return { elements: result, missing: changes.size - found.size };
}

function asFetched(element: OsmElement): OsmElement | undefined {
  if (element.type === "way") {
    return element.geometry && { ...element, center: centre(element.geometry) };
  }
  return element.type === "node" && element.lat !== undefined ? element : undefined;
}

function movedMembers(members: RelationMember[], changes: Map<string, OsmEdit>): RelationMember[] {
  return members.map((member) => {
    const edit = member.type === "way" && member.ref !== undefined ? changes.get(`way/${member.ref}`) : undefined;
    const way = edit?.action === "modify" ? edit.element : undefined;
    return way?.type === "way" && way.geometry && member.geometry ? { ...member, geometry: way.geometry } : member;
  });
}

/** Each file numbers its new elements from -1: this keeps several files' apart */
export const EDIT_FILE_ID_SPAN = 1_000_000;

export function numberEdits(edits: OsmEdit[], fileIndex: number): OsmEdit[] {
  return edits.map((edit) => (edit.element.id < 0 ? { ...edit, element: { ...edit.element, id: edit.element.id - fileIndex * EDIT_FILE_ID_SPAN } } : edit));
}

export function isEditOfFile(id: number, fileIndex: number): boolean {
  return id < -fileIndex * EDIT_FILE_ID_SPAN && id >= -(fileIndex + 1) * EDIT_FILE_ID_SPAN;
}

export async function readOsmEdits(sources: Iterable<TextSource> | AsyncIterable<TextSource>): Promise<OsmEdit[]> {
  const edits: OsmEdit[] = [];
  let fileIndex = 0;
  for await (const source of sources) {
    edits.push(...numberEdits(parseOsmEdits(await readText(source)), fileIndex++));
  }
  return edits;
}
