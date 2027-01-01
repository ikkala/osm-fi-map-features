import assert from "node:assert/strict";
import { parseOsm, type OsmElement, type ParseResult } from "./osm.ts";
import { openBuildings, type ThroughBuildings } from "./passages.ts";
import type { GeoPoint } from "./projection.ts";

export function defined<T>(value: T | null | undefined, what = "value"): T {
  assert.ok(value !== undefined && value !== null, `${what} is missing`);
  return value;
}

export function without<T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...from };
  for (const key of keys) {
    Reflect.deleteProperty(copy, key);
  }
  return copy;
}

export function byNorthing(heightAt: (n: number) => number): (e: number, n: number) => number {
  return (_, n) => heightAt(n);
}

export function parseWorld(elements: OsmElement[], origin: GeoPoint): ParseResult & ThroughBuildings {
  const parsed = parseOsm(elements, origin);
  return { ...parsed, ...openBuildings(parsed) };
}

/** A little-endian uncompressed RGB TIFF */
export function tiff(width: number, height: number, rgb: ArrayLike<number>, stripRows: number): Uint8Array {
  const strips = Math.ceil(height / stripRows);
  const stripOffsets: number[] = [];
  const entries: [tag: number, type: number, values: number[]][] = [
    [256, 3, [width]],
    [257, 3, [height]],
    [258, 3, [8, 8, 8]],
    [259, 3, [1]],
    [262, 3, [2]],
    [273, 4, stripOffsets],
    [277, 3, [3]],
    [278, 3, [stripRows]],
    [279, 4, Array.from({ length: strips }, (_, i) => Math.min(stripRows, height - i * stripRows) * width * 3)],
  ];
  const ifdSize = 2 + entries.length * 12 + 4;
  // after the header and the IFD: the values that do not fit in an entry, then the pixels
  let extra = 8 + ifdSize;
  const pixels = extra + 6 + strips * 8;
  stripOffsets.push(...Array.from({ length: strips }, (_, i) => pixels + i * stripRows * width * 3));
  const bytes = new Uint8Array(pixels + rgb.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries.length, true);
  entries.forEach(([tag, type, values], i) => {
    const entry = 10 + i * 12;
    const size = type === 3 ? 2 : 4;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, values.length, true);
    let at = entry + 8;
    if (values.length * size > 4) {
      view.setUint32(entry + 8, extra, true);
      at = extra;
      extra += values.length * size;
    }
    values.forEach((value, k) => (size === 2 ? view.setUint16(at + k * 2, value, true) : view.setUint32(at + k * 4, value, true)));
  });
  bytes.set(rgb, pixels);
  return bytes;
}
