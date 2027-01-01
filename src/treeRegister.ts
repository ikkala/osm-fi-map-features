// City tree registers are WFS point layers in the common Finnish parks register format: Kasviryhma, Kasvilaji,
// Pituusluokka, Rungon_ymparys, Olotila.
import { fetchWfs, type CacheOptions } from "./cache.ts";
import { field, optionalNumber, optionalString, pointFeatures } from "./json.ts";
import type { GeoBox, TreeKind } from "./osm.ts";
import { inGeoBox } from "./projection.ts";
import { firstOf } from "./sequences.ts";

export interface TreeRegisterSource {
  /** Starts the cache keys */
  name: string;
  /** For logs and error messages */
  title: string;
  /** The WFS endpoint */
  url: string;
  layer: string;
  /** What a map with its trees must credit */
  attribution: string;
  /** Around the area the register covers, so that it is not asked for maps elsewhere */
  covers: GeoBox;
  /** Asks for up to this many features; without it the server decides */
  count?: number;
}

/** The City of Tampere's street and park plants (Katu- ja puistopuut); the woods are not in it */
export const TAMPERE_TREE_REGISTER: TreeRegisterSource = {
  name: "tampere-trees",
  title: "Tampere tree register",
  url: "https://geodata.tampere.fi/geoserver/locus/ows",
  layer: "locus:locus_t_RpaVegetation_gsview",
  attribution: "Tree register © City of Tampere (CC BY 4.0)",
  covers: { south: 61.35, west: 23.45, north: 61.9, east: 24.25 },
  count: 200000,
};

/** A map uses those whose area it reaches into */
export const TREE_REGISTERS: TreeRegisterSource[] = [TAMPERE_TREE_REGISTER];

const KIND_BY_GROUP: Record<string, TreeKind> = {
  Lehtipuu: "broadleaved",
  Havupuu: "conifer",
  Lehtipensas: "shrub",
  Havupensas: "shrub",
};

const DEFAULT_HEIGHTS_M: Record<TreeKind, number> = { broadleaved: 8, conifer: 10, shrub: 2 };

export interface RegisterTree {
  latitude: number;
  longitude: number;
  kind: TreeKind;
  height: number;
  /** The height is its kind's default */
  heightGuessed?: true;
  genus?: string;
  /** Meters around the trunk at chest height, when measured */
  trunk?: number;
  manyStemmed?: true;
  /** Meters across the crown, when measured */
  crown?: number;
}

export function registerTreeHeight(heightClass: string | undefined, circumferenceCm: number | undefined, kind: TreeKind): number {
  return toldHeight(heightClass, circumferenceCm, kind) ?? DEFAULT_HEIGHTS_M[kind];
}

/** A height class is such as "11 - 15m" or "30m ->" */
function toldHeight(heightClass: string | undefined, circumferenceCm: number | undefined, kind: TreeKind): number | undefined {
  const range = heightClass?.match(/^(\d+)\s*-\s*(\d+)\s*m/);
  if (range) {
    return (Number(range[1]) + Number(range[2])) / 2;
  }
  const over = heightClass?.match(/^(\d+)\s*m\s*->/);
  if (over) {
    return Number(over[1]) + 2;
  }
  if (kind !== "shrub" && circumferenceCm !== undefined && circumferenceCm > 0) {
    // a rough height-from-diameter rule for city trees
    return Math.min(25, 3 + (circumferenceCm / Math.PI) * 0.35);
  }
  return undefined;
}

export function parseTreeRegister(response: unknown): RegisterTree[] {
  const result: RegisterTree[] = [];
  for (const { properties, longitude, latitude } of pointFeatures(response)) {
    const group = optionalString(field(properties, "Kasviryhma")) ?? "";
    // other groups are trees converted from an older register, of no known kind
    const kind = KIND_BY_GROUP[group] ?? "broadleaved";
    // "BETULA PENDULA (RAUDUSKOIVU)", or only the Finnish name ("LEHTIPUU") when the species is not known
    const species = optionalString(field(properties, "Kasvilaji"));
    const genus = species?.includes("(") ? firstOf(species.split(/\s+/)).toLowerCase() : undefined;
    const heightClass = optionalString(field(properties, "Pituusluokka"));
    const circumferenceCm = optionalNumber(field(properties, "Rungon_ymparys"));
    result.push({
      longitude,
      latitude,
      kind,
      height: registerTreeHeight(heightClass, circumferenceCm, kind),
      ...(toldHeight(heightClass, circumferenceCm, kind) === undefined && { heightGuessed: true as const }),
      ...(genus && { genus }),
      ...(kind !== "shrub" && circumferenceCm !== undefined && circumferenceCm > 0 && { trunk: circumferenceCm / 100 }),
      ...(kind !== "shrub" && optionalString(field(properties, "Olotila")) === "MONIRUNKOINEN" && { manyStemmed: true as const }),
    });
  }
  return result;
}

export function overlaps(a: GeoBox, b: GeoBox): boolean {
  return a.south <= b.north && b.south <= a.north && a.west <= b.east && b.west <= a.east;
}

/** Only trees inside the box are kept: the WFS's bbox filter lets through features with broken coordinates */
export async function fetchTreeRegister(
  source: TreeRegisterSource,
  box: GeoBox,
  options: CacheOptions,
): Promise<{ trees: RegisterTree[]; cached: boolean }> {
  const { json, cached } = await fetchWfs(source, box, options);
  return { trees: inGeoBox(parseTreeRegister(json), box), cached };
}
