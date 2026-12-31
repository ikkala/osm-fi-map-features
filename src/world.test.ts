import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryCache } from "./cache.ts";
import { applyOsmEdits, type OsmEdit } from "./edits.ts";
import { Ground } from "./ground.ts";
import { LocalProjection } from "./projection.ts";
import { defined } from "./testing.ts";
import { osmWorld, waterStage, type Sources } from "./world.ts";

test("a waterway new in the local edits is in the water it runs through", async () => {
  const origin = { latitude: 61.5, longitude: 23.75 };
  const projection = new LocalProjection(origin);
  const at = (east: number, north: number) => {
    const { latitude, longitude } = projection.toGeo([east, north]);
    return { lat: latitude, lon: longitude };
  };
  const edits: OsmEdit[] = [{ action: "create", element: { type: "way", id: -1, tags: { waterway: "river" }, geometry: [at(0, 10), at(100, 10)] } }];
  const sources: Sources = {
    cache: memoryCache(),
    refresh: false,
    mmlApiKey: undefined,
    origin,
    overpass: async (_what, _query, addNew = false) => ({ cached: false, response: { elements: applyOsmEdits([], edits, addNew).elements } }),
    inPieces: async () => ({ cached: false, pieces: [] }),
    near: (points) => points,
    toMeters: (latitude, longitude) => projection.toMeters({ latitude, longitude }),
    toGeo: (point) => projection.toGeo(point),
    uniques: (pieces) => pieces.flat(),
  };
  const logger = { log: () => {}, warn: () => {} };
  const river = [at(0, 0), at(100, 0), at(100, 20), at(0, 20), at(0, 0)];
  const world = osmWorld([{ type: "way", id: 1, tags: { natural: "water", water: "river" }, geometry: river }], origin, logger);
  const ground = new Ground(() => 80);
  ground.lay("buildings", (below) => below);
  const water = defined(await waterStage(world, sources, { steps: [], ground }, logger));
  assert.deepEqual(water.waterways.map(({ osm }) => osm), ["w-1"]);
});
