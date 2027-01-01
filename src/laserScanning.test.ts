import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { againOnNetworkError, download, fetchLaserRoofs, fetchLaserSheet, mapSheet, roofOf } from "./laserScanning.ts";
import { memoryCache } from "./cache.ts";
import type { Polygon } from "./geometry.ts";
import { outlineKey } from "./ortho.ts";
import { itemAt } from "./sequences.ts";

test("mapSheet names the 1:5000 sheet a point is in", () => {
  assert.equal(mapSheet(328111, 6822884), "M4212G1");
  assert.equal(mapSheet(326000, 6822000), "M4212G1");
  assert.equal(mapSheet(328999.9, 6824999.9), "M4212G1");
  assert.equal(mapSheet(329000, 6822000), "M4212G3");
  assert.equal(mapSheet(326000, 6825000), "M4212G2");
  assert.equal(mapSheet(325999, 6822000), "M4212E3");
  assert.throws(() => mapSheet(300000, 6500000));
});

test("roofOf is the height under nearly all the points over the ground, none with few points or many on the ground", () => {
  const slopes = Array.from({ length: 200 }, (_, i) => 105 + (8 * i) / 199);
  const lantern = [116.4, 115.2, 114.7];
  assert.equal(roofOf([...slopes, ...lantern], 3), slopes[Math.floor(0.98 * 202)]);
  assert.equal(roofOf([110, 111, 112], 0), undefined);
  assert.equal(roofOf(slopes.slice(0, 20), 10), undefined);
});

test("the cached roofs come with the shape chosen from their fits, and need no sheet fetched", async () => {
  const square = (e: number, n: number): Polygon => ({ outer: [[e, n], [e + 20, n], [e + 20, n + 10], [e, n + 10]], holes: [] });
  const outlines = [square(327000, 6822000), square(327100, 6822000), square(327200, 6822000), square(327300, 6822000)];
  const cache = memoryCache();
  const sheet = mapSheet(327010, 6822005);
  const [gabled, flat, none, gambrel] = outlines.map(outlineKey);
  assert.ok(gabled && flat && none && gambrel);
  const fits = ["flat", 0, 0, 103.6, 0.6, 0, "gabled", 90, 3.2, 104.5, 0.05, 0.4, "hipped-wings", 1, 3, 104.4, 0.2, 0.5];
  const gambrelFit = ["gambrel", 0, -0.5, 0.6, 4.4, 108, 0.4, 2.3, 0.1, 0.2, 1.2, 9];
  await cache.put(
    `mml-laser-roofs-${sheet}.json`,
    JSON.stringify({ version: 5, roofs: { [gabled]: [104, ...fits], [flat]: 99.5, [none]: null, [gambrel]: [108, ...fits, ...gambrelFit] } }),
  );
  const result = await fetchLaserRoofs(outlines, { cache, refresh: false, apiKey: "-" });
  assert.deepEqual([result.cachedOutlines, result.fetchedSheets], [4, 0]);
  assert.deepEqual([...result.roofs], [[0, 104], [1, 99.5], [3, 108]]);
  assert.deepEqual(result.shapes.get(0), { shape: "gabled", angle: 90, rise: 3.2, top: 104.5 });
  assert.deepEqual(result.shapes.get(3), { shape: "gabled", angle: 0, rise: 4.4, top: 108, gambrel: { knee: 0.6, height: 0.793 } });
});

test("a sheet whose fetch fails leaves out only the roofs needing it", async (t) => {
  const square = (e: number, n: number): Polygon => ({ outer: [[e, n], [e + 20, n], [e + 20, n + 10], [e, n + 10]], holes: [] });
  const [cached, inOtherSheet] = [square(327000, 6822000), square(333000, 6822000)];
  const outlines = [cached, inOtherSheet];
  const cache = memoryCache();
  await cache.put(`mml-laser-roofs-${mapSheet(327010, 6822005)}.json`, JSON.stringify({ version: 5, roofs: { [outlineKey(cached)]: 104 } }));
  t.mock.method(globalThis, "fetch", () => Promise.reject(new Error("no network")));
  const logged: string[] = [];
  const result = await fetchLaserRoofs(outlines, { cache, refresh: false, apiKey: "-", log: (m) => logged.push(m) });
  assert.deepEqual([result.cachedOutlines, result.fetchedSheets, result.failedSheets], [1, 0, 1]);
  assert.deepEqual([...result.roofs], [[0, 104]]);
  assert.ok(logged.some((m) => /failed, its roofs left out: no network/.test(m)), logged.join("\n"));
  assert.equal(logged[0], "the laser scanning for the roofs: 1 sheets to fetch for 1 roofs");
  assert.match(itemAt(logged, 1), /^fetching the laser scanning of sheet \w+ for up to 1 roofs \(1 of 1\)$/);
  const cachedOfFailed = await cache.get(`mml-laser-roofs-${mapSheet(333010, 6822005)}.json`);
  assert.equal(cachedOfFailed, undefined);
});

const jobAnswer = (init?: RequestInit) =>
  init?.method === "POST" ? Response.json({ links: [{ rel: "self", href: "https://example.com/job" }] }, { status: 201 }) : undefined;

async function afterWaits<T>(t: TestContext, work: Promise<T>): Promise<PromiseSettledResult<T>> {
  let settled = false;
  const result = Promise.allSettled([work]).finally(() => {
    settled = true;
  });
  while (!settled) {
    t.mock.timers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return (await result)[0];
}

test("a sheet's job whose results the service fails to give tells so", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) =>
    jobAnswer(init) ?? (url.endsWith("/results") ? new Response("timeout", { status: 504 }) : Response.json({ status: "successful" })),
  );
  const result = await afterWaits(t, fetchLaserSheet("M4212G1", "-"));
  assert.ok(result.status === "rejected");
  assert.match(String(result.reason), /^Error: laser scanning job for M4212G1 gave no LAZ file/);
});

test("a sheet's job is polled again after a gateway's timeout, not once the service refuses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = [new Response("timeout", { status: 504 }), new Response("timeout"), new Response("no such job", { status: 404 })];
  let polls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => jobAnswer(init) ?? itemAt(answers, Math.min(polls++, 2)).clone());
  const result = await afterWaits(t, fetchLaserSheet("M4212G1", "-"));
  assert.ok(result.status === "rejected");
  assert.match(String(result.reason), /laser scanning job for M4212G1 failed \(404\): no such job/);
  assert.equal(polls, 3);
});

test("a download cut off midway goes on from where it was cut", async (t) => {
  const file = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
  const ranges: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: { headers: Record<string, string> }) => {
    const range = init.headers.range ?? null;
    ranges.push(range);
    const from = range ? Number(range.slice("bytes=".length, -1)) : 0;
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(file.slice(from, Math.min(from + 300, file.length)));
        } else if (from + 300 < file.length) {
          controller.error(new Error("terminated"));
        } else {
          controller.close();
        }
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers: { "content-length": String(file.length - from) } });
  });
  const bytes = await download("https://example.com/a.laz", { authorization: "Basic -" }, "a download");
  assert.deepEqual(bytes, file);
  assert.deepEqual(ranges, [null, "bytes=300-", "bytes=600-", "bytes=900-"]);
});

test("a request the network fails is made again, an error of another kind is not", async () => {
  let calls = 0;
  const res = await againOnNetworkError(async () => {
    calls++;
    if (calls < 3) {
      throw new TypeError("fetch failed");
    }
    return new Response("ok");
  }, 0);
  assert.equal(await res.text(), "ok");
  assert.equal(calls, 3);
  let other = 0;
  await assert.rejects(
    againOnNetworkError(async () => {
      other++;
      throw new Error("no network");
    }, 0),
    /no network/,
  );
  assert.equal(other, 1);
  let always = 0;
  await assert.rejects(
    againOnNetworkError(async () => {
      always++;
      throw new TypeError("fetch failed");
    }, 0),
    /fetch failed/,
  );
  assert.equal(always, 4);
});
