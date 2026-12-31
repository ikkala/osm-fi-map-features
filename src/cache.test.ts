import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileCache } from "./cache.ts";

test("a file cache never gives a text half written, and leaves only the texts put in it", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "file-cache-"));
  t.after(() => rm(dir, { recursive: true }));
  const cache = fileCache(dir);
  const [old, renewed] = ["a".repeat(20_000_000), "b".repeat(20_000_000)];
  await cache.put("source.json", old);
  let writing = true;
  const written = cache.put("source.json", renewed).finally(() => (writing = false));
  while (writing) {
    const text = await cache.get("source.json");
    assert.ok(text === old || text === renewed, `${text?.length} characters`);
    await setTimeout(10);
  }
  await written;
  assert.equal(await cache.get("source.json"), renewed);
  assert.deepEqual(await readdir(dir), ["source.json"]);
});
