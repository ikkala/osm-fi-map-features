import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { field, items } from "./json.ts";
import type { GeoBox } from "./osm.ts";

export interface SourceCache {
  get(key: string): Promise<string | undefined>;
  put(key: string, text: string): Promise<void>;
}

export function fileCache(dir: string): SourceCache {
  return {
    async get(key) {
      try {
        return await readFile(path.join(dir, key), "utf8");
      } catch {
        return undefined;
      }
    },
    async put(key, text) {
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, key);
      const unfinished = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(unfinished, text);
        await replaceFile(unfinished, file);
      } catch (err) {
        await rm(unfinished, { force: true });
        throw err;
      }
    },
  };
}

const REPLACE_ATTEMPTS = 20;
const REPLACE_RETRY_MS = 25;

async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      const maybeOpenOnWindows = process.platform === "win32" && field(err, "code") === "EPERM";
      if (!maybeOpenOnWindows || attempt === REPLACE_ATTEMPTS) {
        throw err;
      }
      await setTimeout(REPLACE_RETRY_MS);
    }
  }
}

export function memoryCache(): SourceCache {
  const entries = new Map<string, string>();
  return {
    async get(key) {
      return entries.get(key);
    },
    async put(key, text) {
      entries.set(key, text);
    },
  };
}

export interface CacheOptions {
  cache: SourceCache;
  /** Fetch again even when the cache has the data */
  refresh: boolean;
}

export function requestKey(name: string, url: string, extension: string): string {
  return `${name}-${createHash("sha256").update(url).digest("hex").slice(0, 16)}.${extension}`;
}

/** `name` starts the cache keys, `title` names the source in errors */
export async function fetchWfs(
  source: { name: string; title: string; url: string; layer: string; count?: number },
  box: GeoBox,
  options: CacheOptions,
  propertyName?: string,
): Promise<{ json: unknown; cached: boolean }> {
  const query = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: source.layer,
    outputFormat: "application/json",
    srsName: "EPSG:4326",
    ...(propertyName !== undefined && { propertyName }),
    // EPSG:4326 in WFS 2.0 is latitude first
    bbox: `${box.south},${box.west},${box.north},${box.east},urn:ogc:def:crs:EPSG::4326`,
    ...(source.count !== undefined && { count: String(source.count) }),
  });
  const url = `${source.url}?${query}`;
  const cacheKey = requestKey(source.name, url, "json");
  const cachedText = options.refresh ? undefined : await options.cache.get(cacheKey);
  if (cachedText !== undefined) {
    return { json: JSON.parse(cachedText), cached: true };
  }
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok || !text.startsWith("{")) {
    throw new Error(`${source.title} request failed (${res.status}): ${text.slice(0, 500)}`);
  }
  const json: unknown = JSON.parse(text);
  // count the features returned, not numberMatched, which includes ones without a geometry
  if (source.count !== undefined && items(field(json, "features")).length >= source.count) {
    throw new Error(`${source.title}: the server returned the ${source.count} features asked for, there may be more`);
  }
  await options.cache.put(cacheKey, text);
  return { json, cached: false };
}
