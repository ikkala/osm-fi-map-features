// Known from plans or surveys, as OSM does not tell them
import { field, items } from "./json.ts";
import type { GeoPoint } from "./projection.ts";
import { readText, type TextSource } from "./text.ts";

export interface TunnelFloor {
  /** The tunnel's name=*, or its way's OSM element (w123) where it has none */
  name: string;
  at: GeoPoint;
  /** The height of the way's surface (m, N2000) */
  floor: number;
  /** The plan or survey */
  source: string;
}

export function parseTunnelFloors(text: string): TunnelFloor[] {
  const json: unknown = JSON.parse(text);
  return items(field(json, "floors")).map((entry, i) => {
    const [tunnel, latitude, longitude, floor, source] = ["tunnel", "latitude", "longitude", "floor", "source"].map((name) => field(entry, name));
    if (
      typeof tunnel !== "string" ||
      tunnel === "" ||
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      typeof floor !== "number" ||
      typeof source !== "string" ||
      source === ""
    ) {
      throw new Error(`tunnel floor ${i + 1}: needs a tunnel, a latitude, a longitude, a floor and a source`);
    }
    return { name: tunnel, at: { latitude, longitude }, floor, source };
  });
}

export async function readTunnelFloors(source: TextSource): Promise<TunnelFloor[]> {
  return parseTunnelFloors(await readText(source));
}
