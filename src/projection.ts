import type { Point } from "./geometry.ts";
import type { GeoBox } from "./osm.ts";

const WGS84_SEMI_MAJOR_AXIS_M = 6378137;
const WGS84_ECCENTRICITY_SQUARED = 6.69437999014e-3;

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export function isValidGeoPoint(point: GeoPoint): boolean {
  const { latitude, longitude } = point;
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

export function inGeoBox<T extends GeoPoint>(points: T[], box: GeoBox): T[] {
  return points.filter(
    (p) => p.latitude >= box.south && p.latitude <= box.north && p.longitude >= box.west && p.longitude <= box.east,
  );
}

/** A tangent plane at the origin, accurate to well under a meter within a few kilometres of it */
export class LocalProjection {
  readonly origin: GeoPoint;
  readonly #metersPerDegreeLat: number;
  readonly #metersPerDegreeLon: number;

  constructor(origin: GeoPoint) {
    if (!isValidGeoPoint(origin)) {
      throw new Error(`invalid origin: ${JSON.stringify(origin)}`);
    }
    this.origin = origin;
    const phi = toRadians(origin.latitude);
    const w = 1 - WGS84_ECCENTRICITY_SQUARED * Math.sin(phi) ** 2;
    const meridionalRadiusM = (WGS84_SEMI_MAJOR_AXIS_M * (1 - WGS84_ECCENTRICITY_SQUARED)) / w ** 1.5;
    const primeVerticalRadiusM = WGS84_SEMI_MAJOR_AXIS_M / Math.sqrt(w);
    this.#metersPerDegreeLat = toRadians(meridionalRadiusM);
    this.#metersPerDegreeLon = toRadians(primeVerticalRadiusM * Math.cos(phi));
  }

  toMeters(point: GeoPoint): Point {
    return [
      wrapDegrees(point.longitude - this.origin.longitude) * this.#metersPerDegreeLon,
      (point.latitude - this.origin.latitude) * this.#metersPerDegreeLat,
    ];
  }

  toGeo([east, north]: Point): GeoPoint {
    return {
      latitude: this.origin.latitude + north / this.#metersPerDegreeLat,
      longitude: wrapDegrees(this.origin.longitude + east / this.#metersPerDegreeLon),
    };
  }
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function wrapDegrees(degrees: number): number {
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

export function latLonMeters(origin: GeoPoint): (p: { lat: number; lon: number }) => Point {
  const projection = new LocalProjection(origin);
  return (p) => projection.toMeters({ latitude: p.lat, longitude: p.lon });
}
