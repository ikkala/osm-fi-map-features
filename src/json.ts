export type JsonObject = { [key: string]: unknown };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function field(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObject(current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

export function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function pointFeatures(geoJson: unknown): { properties: unknown; longitude: number; latitude: number }[] {
  return items(field(geoJson, "features")).flatMap((feature) => {
    const [longitude, latitude] = items(field(feature, "geometry", "coordinates")).map(optionalNumber);
    const point = field(feature, "geometry", "type") === "Point" && longitude !== undefined && latitude !== undefined;
    return point ? [{ properties: field(feature, "properties"), longitude, latitude }] : [];
  });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
