// A light's character (Fl, Q, Iso, Oc, ...), group and period are as the IALA abbreviations describe them.
import type { Point } from "./geometry.ts";
import { firstNumber, truthy } from "./osm.ts";
import { lastOf } from "./sequences.ts";

export type SeamarkKind = "lighthouse" | "light" | "beacon" | "buoy";

/** A colour of a sectored light: seen from bearings `from` .. `to` (degrees clockwise from north, from the water toward the light) */
export interface LightSector {
  colour: string;
  from: number;
  to: number;
}

export interface Light {
  /** In lower case (white, red, green, yellow, ...), the first of a list */
  colour: string;
  /** Seconds lit and dark in turn over its period, lit first; empty: a fixed light */
  phases: number[];
  /** Meters above the water */
  height?: number;
  /** Unset: the same colour all round */
  sectors?: LightSector[];
}

export interface Seamark {
  osm: string;
  kind: SeamarkKind;
  /**
   * The rest of seamark:type in lower case: a light's major | minor | ..., a beacon's or buoy's cardinal | lateral |
   * special_purpose | isolated_danger | safe_water | ...; unset for a lighthouse without one
   */
  type?: string;
  /** seamark:<type>:category in lower case: a cardinal's north | east | south | west, a lateral's port | starboard, ... */
  category?: string;
  /** Meters east and north of the origin: the node, or the middle of the way */
  point: Point;
  name?: string;
  /** The structure's, in meters */
  height?: number;
  /** A beacon's or buoy's, in lower case, top first */
  colours?: string[];
  /** seamark:<type>:colour_pattern in lower case: horizontal | vertical | ... */
  pattern?: string;
  /** seamark:<type>:shape in lower case: pillar | spar | conical | can | stake | tower | ... */
  shape?: string;
  /** seamark:topmark:shape in lower case: "2 cones up", cylinder, ... */
  topmark?: string;
  light?: Light;
  /** Drawn as a building too (building=*): only its light is its own */
  building?: boolean;
}

const FLASH_SECONDS = 0.5;
const LONG_FLASH_SECONDS = 2;
const GROUP_GAP_SECONDS = 1;
/** Also the light between the eclipses of a group */
const ECLIPSE_SECONDS = 1;
const QUICK_FLASHES_PER_MINUTE: Record<string, number> = { Q: 60, VQ: 120, UQ: 240 };
const INTERRUPTION_SECONDS = 4;
const DEFAULT_PERIOD_SECONDS: Record<string, number> = { Fl: 5, LFl: 8, Iso: 4, Oc: 5, Mo: 8 };

export function parseSeamark(tags: Record<string, string>, osm: string, point: Point): Seamark | undefined {
  const seamarkType = tags["seamark:type"]?.trim().toLowerCase();
  let kind: SeamarkKind | undefined;
  let type: string | undefined;
  if (tags.man_made === "lighthouse") {
    kind = "lighthouse";
    type = seamarkType?.startsWith("light_") ? seamarkType.slice("light_".length) : undefined;
  } else if (seamarkType?.startsWith("light_") || seamarkType === "light") {
    kind = "light";
    type = seamarkType === "light" ? undefined : seamarkType.slice("light_".length);
  } else if (seamarkType?.startsWith("beacon_") || seamarkType?.startsWith("buoy_")) {
    kind = seamarkType.startsWith("beacon_") ? "beacon" : "buoy";
    type = seamarkType.slice(kind.length + 1);
  }
  if (!kind) {
    return undefined;
  }
  const own = (key: string) => (seamarkType ? lower(tags[`seamark:${seamarkType}:${key}`]) : undefined);
  const colours = own("colour")?.split(";").map((c) => c.trim()).filter((c) => c !== "");
  const height = positive(tags.height);
  const name = tags.name?.trim() || tags["seamark:name"]?.trim();
  const light = parseLight(tags);
  return {
    osm,
    kind,
    ...truthy({ type, category: own("category") }),
    point,
    ...(name && { name }),
    ...(height !== undefined && { height }),
    ...(colours && colours.length > 0 && { colours }),
    ...truthy({ pattern: own("colour_pattern"), shape: own("shape"), topmark: lower(tags["seamark:topmark:shape"]), light }),
    ...(tags.building && tags.building !== "no" && { building: true }),
  };
}

/** From seamark:light:*, or from the numbered lights seamark:light:<n>:* */
export function parseLight(tags: Record<string, string>): Light | undefined {
  const numbered = new Set<number>();
  for (const key of Object.keys(tags)) {
    const match = /^seamark:light:(\d+):/.exec(key);
    if (match) {
      numbered.add(Number(match[1]));
    }
  }
  const prefixes = numbered.size > 0 ? [...numbered].sort((a, b) => a - b).map((n) => `seamark:light:${n}:`) : ["seamark:light:"];
  const lights = prefixes.flatMap((prefix) => {
    const colour = lower(tags[`${prefix}colour`])?.split(";")[0]?.trim();
    return colour ? [{ prefix, colour }] : [];
  });
  const [light] = lights;
  if (!light) {
    return undefined;
  }
  const first = light.prefix;
  const sectors = lights.flatMap(({ prefix, colour }) => {
    const from = firstNumber(tags[`${prefix}sector_start`]);
    const to = firstNumber(tags[`${prefix}sector_end`]);
    return from !== undefined && to !== undefined && from % 360 !== to % 360 ? [{ colour, from: from % 360, to: to % 360 }] : [];
  });
  const height = positive(tags[`${first}height`]);
  return {
    colour: light.colour,
    phases: lightPhases(tags[`${first}character`], firstNumber(tags[`${first}group`]), firstNumber(tags[`${first}period`]), tags[`${first}sequence`]),
    ...(height !== undefined && { height }),
    // where one of the lights is lit all round, there are no sectors
    ...(sectors.length === lights.length && { sectors }),
  };
}

/**
 * Light.phases. A sequence such as "0.2+(0.8)+0.2+(2.8)" (lit seconds, dark ones in brackets) wins; else the character
 * (F, Fl, LFl, Q, VQ, UQ, IQ, IVQ, IUQ, Iso, Oc, Mo, with "Al." and a group in brackets allowed) with its group and its
 * period in seconds.
 */
export function lightPhases(character: string | undefined, group?: number, period?: number, sequence?: string): number[] {
  const fromSequence = sequence ? sequencePhases(sequence, period) : undefined;
  if (fromSequence) {
    return fromSequence;
  }
  const match = /^(?:Al\.)?\s*([A-Za-z]+)\s*(?:\((\d+)(?:\+\d+)*\))?/.exec(character?.trim() ?? "");
  const code = match?.[1] ?? "F";
  const flashes = Math.max(1, Math.round(match?.[2] ? Number(match[2]) : (group ?? 1)));
  const quickFlashesPerMinute = QUICK_FLASHES_PER_MINUTE[code.replace(/^I/, "")];
  if (quickFlashesPerMinute !== undefined) {
    const half = 30 / quickFlashesPerMinute;
    const interrupted = code.startsWith("I") || flashes > 1 || period !== undefined;
    if (!interrupted) {
      return [half, half];
    }
    const lit = Array.from({ length: flashes }, () => [half, half]).flat();
    const total = period ?? flashes * 2 * half + INTERRUPTION_SECONDS;
    lit[lit.length - 1] = Math.max(half, total - (flashes * 2 - 1) * half);
    return lit;
  }
  const length = period ?? DEFAULT_PERIOD_SECONDS[code];
  if (code === "Iso" && length) {
    return [length / 2, length / 2];
  }
  if (code === "Oc" && length) {
    const phases = [Math.max(ECLIPSE_SECONDS, length - (2 * flashes - 1) * ECLIPSE_SECONDS), ECLIPSE_SECONDS];
    for (let i = 1; i < flashes; i++) {
      phases.push(ECLIPSE_SECONDS, ECLIPSE_SECONDS);
    }
    return phases;
  }
  if ((code === "Fl" || code === "LFl" || code === "Mo") && length) {
    const flash = code === "LFl" ? LONG_FLASH_SECONDS : FLASH_SECONDS;
    const phases = Array.from({ length: flashes }, () => [flash, GROUP_GAP_SECONDS]).flat();
    phases[phases.length - 1] = Math.max(GROUP_GAP_SECONDS, length - flashes * flash - (flashes - 1) * GROUP_GAP_SECONDS);
    return phases;
  }
  return [];
}

function sequencePhases(sequence: string, period: number | undefined): number[] | undefined {
  const phases: number[] = [];
  let lit = true;
  let startsLit: boolean | undefined;
  for (const token of sequence.split("+")) {
    const [, bracket, digits] = /^\s*(\()?\s*(\d+(?:[.,]\d+)?)\s*\)?\s*$/.exec(token) ?? [];
    if (digits === undefined) {
      return undefined;
    }
    const isLit = bracket === undefined;
    const seconds = Number(digits.replace(",", "."));
    startsLit ??= isLit;
    if (phases.length > 0 && isLit === lit) {
      lengthenLast(phases, seconds);
    } else {
      phases.push(seconds);
      lit = isLit;
    }
  }
  if (phases.length === 0) {
    return undefined;
  }
  // a sequence starting dark goes round to start lit
  if (startsLit === false) {
    const leadingDark = phases.shift() ?? 0;
    if (phases.length === 0) {
      return [];
    }
    const endsDark = phases.length % 2 === 0;
    if (endsDark) {
      lengthenLast(phases, leadingDark);
    } else {
      phases.push(leadingDark);
    }
  }
  if (phases.length % 2 === 1) {
    phases.push(0);
  }
  const total = phases.reduce((sum, s) => sum + s, 0);
  if (period !== undefined && period > total) {
    lengthenLast(phases, period - total);
  }
  return phases.length === 2 && phases[1] === 0 ? [] : phases;
}

function lengthenLast(phases: number[], seconds: number): void {
  phases[phases.length - 1] = lastOf(phases) + seconds;
}

export function lower(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed || undefined;
}

function positive(value: string | undefined): number | undefined {
  const n = firstNumber(value?.replace(/\s*m$/, ""));
  return n !== undefined && n > 0 ? n : undefined;
}
