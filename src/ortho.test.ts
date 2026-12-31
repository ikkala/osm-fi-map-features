import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryCache } from "./cache.ts";
import type { Polygon } from "./geometry.ts";
import { darkPoint, fetchRoofColours, outlineKey, parseTiff, roofColour, type Raster } from "./ortho.ts";
import { tiff } from "./testing.ts";

test("parseTiff reads the pixels from every strip", () => {
  const rgb = Array.from({ length: 3 * 5 * 3 }, (_, i) => i);
  assert.deepEqual(parseTiff(tiff(3, 5, rgb, 2)), { width: 3, height: 5, rgb: new Uint8Array(rgb) });
  assert.throws(() => parseTiff(new TextEncoder().encode("<ExceptionReport/>")), /not a TIFF/);
});

function raster(colour: (e: number, n: number) => [number, number, number]): Raster {
  const width = 40;
  const rgb = new Uint8Array(width * width * 3);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      rgb.set(colour(1000 + (x + 0.5) / 2, 5020 - (y + 0.5) / 2), (y * width + x) * 3);
    }
  }
  return { west: 1000, north: 5020, pixelSize: 0.5, width, height: width, rgb };
}

test("darkPoint is each channel's darkest 0.1 %", () => {
  // one darker pixel is under 0.1 %, too few to count
  const r = raster((e, n) => (e < 1002 && n < 5002 ? [20, 30, 40] : [200, 200, 200]));
  r.rgb[0] = 5;
  assert.deepEqual(darkPoint(r), [20, 30, 40]);
});

test("roofColour is the median of the lit pixels inside, away from the edges, without the haze", () => {
  const square = (e: number, n: number, size: number) => ({
    outer: [[e, n], [e + size, n], [e + size, n + size], [e, n + size]] satisfies [number, number][],
    holes: [],
  });
  const [wall, shadow, roof]: [number, number, number][] = [[255, 255, 255], [30, 30, 40], [180, 60, 50]];
  const r = raster((e, n) => {
    const onRoof = e >= 1005.5 && e <= 1014.5 && n >= 5005.5 && n <= 5014.5;
    return !onRoof ? wall : n < 5008 ? shadow : roof;
  });
  assert.equal(roofColour(r, square(1005, 5005, 10), [0, 0, 0]), "#b43c32");
  // (180 - 20) * 255 / 235 = 174, (60 - 30) * 255 / 225 = 34, (50 - 40) * 255 / 215 = 12
  assert.equal(roofColour(r, square(1005, 5005, 10), [20, 30, 40]), "#ae220c");
  // too small for pixels away from its edges: all of them count
  const kiosk = raster(() => [10, 20, 30]);
  assert.equal(roofColour(kiosk, square(1010, 5010, 1.5), [0, 0, 0]), "#0a141e");
  const offRaster = square(2000, 5000, 10);
  assert.equal(roofColour(r, offRaster, [0, 0, 0]), undefined);
});

test("roof colours come from the square's cache file, else from the one file of the earlier version, without fetching", async () => {
  const roof = (e: number, n: number): Polygon => ({ outer: [[e, n], [e + 10, n], [e + 10, n + 10], [e, n + 10]], holes: [] });
  const near = roof(1005, 5005);
  const far = roof(9005, 5005);
  const cache = memoryCache();
  await cache.put("mml-roof-colours-0_2.json", JSON.stringify({ version: 1, colours: { [outlineKey(near)]: "#112233" } }));
  const noColourInPhoto = "";
  await cache.put("mml-roof-colours.json", JSON.stringify({ version: 1, colours: { [outlineKey(far)]: noColourInPhoto } }));
  // a fetch would fail without an API key
  const result = await fetchRoofColours([near, far], { cache, refresh: false, apiKey: "none" });
  assert.deepEqual(result, { colours: new Map([[0, "#112233"]]), cachedOutlines: 2, fetchedSquares: 0 });
  assert.equal(await cache.get("mml-roof-colours-5_2.json"), JSON.stringify({ version: 1, colours: { [outlineKey(far)]: noColourInPhoto } }));
});
