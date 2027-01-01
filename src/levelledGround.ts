// Ground that the elevation model has as it was while it was built on (a heap, a berm or a pit of a building site), no
// longer there. The file is OSM XML, as an editor such as JOSM saves it, never uploaded: this is no OSM data. It has
// areas tagged ground=levelled, whose outlines' nodes have the ground's height there (ele, in the elevation model's
// system) and which may have an ease of their own (m; 0 where the ground steps at the outline, as at a wall).
import { LocalProjection, type GeoPoint } from "./projection.ts";
import { distanceToRing, type Point } from "./geometry.ts";
import { pairsOf } from "./sequences.ts";
import { readText, type TextSource } from "./text.ts";

const POINT_SPACING_M = 2;
const DEFAULT_EASE_M = 4;

export interface LevelledArea {
  outline: Point[];
  /** e, n and height along the outline, in meters */
  points: [number, number, number][];
  box: { minE: number; minN: number; maxE: number; maxN: number };
  /** The meters inside the outline over which the ground turns from the model's into the levelled one */
  ease: number;
}

function attributes(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const [, key = "", single, double] of text.matchAll(/([\w:-]+)=(?:'([^']*)'|"([^"]*)")/g)) {
    result.set(key, single ?? double ?? "");
  }
  return result;
}

function tagsOf(body: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const [, tag = ""] of body.matchAll(/<tag\s([^>]*?)\/?>/g)) {
    const a = attributes(tag);
    const k = a.get("k");
    if (k !== undefined) {
      tags.set(k, a.get("v") ?? "");
    }
  }
  return tags;
}

export function parseLevelledGround(xml: string, origin: GeoPoint): LevelledArea[] {
  const projection = new LocalProjection(origin);
  const nodes = new Map<string, { point: Point; ele: number | undefined }>();
  for (const [, own = "", body = ""] of xml.matchAll(/<node\s([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g)) {
    const a = attributes(own);
    const id = a.get("id");
    const latitude = Number(a.get("lat"));
    const longitude = Number(a.get("lon"));
    if (id !== undefined && Number.isFinite(latitude) && Number.isFinite(longitude)) {
      const ele = tagsOf(body).get("ele");
      nodes.set(id, { point: projection.toMeters({ latitude, longitude }), ele: ele === undefined ? undefined : Number(ele) });
    }
  }
  const areas: LevelledArea[] = [];
  for (const [, own = "", body = ""] of xml.matchAll(/<way\s([^>]*?)>([\s\S]*?)<\/way>/g)) {
    const tags = tagsOf(body);
    if (tags.get("ground") !== "levelled") {
      continue;
    }
    const way = attributes(own).get("id");
    const ease = Number(tags.get("ease") ?? DEFAULT_EASE_M);
    if (!Number.isFinite(ease) || ease < 0) {
      throw new Error(`levelled area ${way}: its ease is not a length`);
    }
    const refs = [...body.matchAll(/<nd\s([^>]*?)\/?>/g)].map(([, nd = ""]) => attributes(nd).get("ref"));
    if (refs.length < 4 || refs[0] !== refs[refs.length - 1]) {
      throw new Error(`levelled area ${way}: its outline is not closed`);
    }
    const ring = refs.map((ref) => {
      const node = ref === undefined ? undefined : nodes.get(ref);
      if (!node || node.ele === undefined || !Number.isFinite(node.ele)) {
        throw new Error(`levelled area ${way}: node ${ref} has no ele`);
      }
      return { point: node.point, ele: node.ele };
    });
    const points: [number, number, number][] = [];
    for (const [a, b] of pairsOf(ring)) {
      const [ae, an] = a.point;
      const [be, bn] = b.point;
      const steps = Math.max(1, Math.ceil(Math.hypot(be - ae, bn - an) / POINT_SPACING_M));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        points.push([ae + (be - ae) * t, an + (bn - an) * t, a.ele + (b.ele - a.ele) * t]);
      }
    }
    const outline = ring.map((r) => r.point);
    const es = outline.map(([e]) => e);
    const ns = outline.map(([, n]) => n);
    areas.push({ outline, points, box: { minE: Math.min(...es), minN: Math.min(...ns), maxE: Math.max(...es), maxN: Math.max(...ns) }, ease });
  }
  return areas;
}

function inside(outline: readonly Point[], [e, n]: Point): boolean {
  let result = false;
  let previous: Point | undefined;
  for (const current of outline) {
    if (previous) {
      const [ae, an] = previous;
      const [be, bn] = current;
      if (an > n !== bn > n && e < ae + ((be - ae) * (n - an)) / (bn - an)) {
        result = !result;
      }
    }
    previous = current;
  }
  return result;
}

/** From the model's height at a point to the levelled one: inside an area, a surface between the heights along its outline */
export function levelGround(areas: readonly LevelledArea[]): (point: Point, height: number) => number {
  return (point, height) => {
    const [e, n] = point;
    for (const { outline, points, box, ease } of areas) {
      if (e < box.minE || e > box.maxE || n < box.minN || n > box.maxN || !inside(outline, point)) {
        continue;
      }
      let sum = 0;
      let weights = 0;
      for (const [pe, pn, h] of points) {
        const w = 1 / Math.max((pe - e) ** 2 + (pn - n) ** 2, 1e-6);
        sum += w * h;
        weights += w;
      }
      const share = ease > 0 ? Math.min(1, distanceToRing(point, outline) / ease) : 1;
      return height + (sum / weights - height) * share;
    }
    return height;
  };
}

/** A MapBuilder's groundCorrection from a file of levelled ground, for a map laid out around `origin` */
export async function readLevelledGround(source: TextSource, origin: GeoPoint): Promise<(point: Point, height: number) => number> {
  return levelGround(parseLevelledGround(await readText(source), origin));
}
