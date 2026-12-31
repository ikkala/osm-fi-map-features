// A way's `bridge` and `tunnel` stay as OSM tags them; its profile says where the map has built it, from them and AsBuilt.
import type { Way } from "./ways.ts";

/** Where the map builds a way otherwise than OSM's bridge and tunnel say */
export interface AsBuilt {
  /** A stretch crossing a cut tunnel's lid, built as a bridge on it */
  overLid?: true;
  /** A tunnel run at the ground under buildings */
  atGrade?: true;
  /** A tunnel or a covered way run through buildings in a passage */
  passage?: true;
}

/**
 * - ground: on the ground
 * - bed: a railway on its track bed, the ground smoothed along it (heights: bed)
 * - lid: a tunnel in a cut at the ground, under a lid (heights: the lid's top)
 * - bored: a tunnel under the ground (heights: floor, where known)
 * - cut: down into the ground out of a tunnel's portal or under a bridge (heights: floor)
 * - approach: raised to a bridge's deck, not a bridge (heights: deck)
 * - deck: a bridge's span (heights: deck, where known)
 * - boardwalk: planks on the ground (heights: deck, where known)
 */
export type ProfileKind = "ground" | "bed" | "lid" | "bored" | "cut" | "approach" | "deck" | "boardwalk";

export interface Profile {
  kind: ProfileKind;
  /** At every point of the way's line (m above sea level), as the kind says; none on the ground */
  heights?: number[];
}

export function isBridge(way: { bridge: boolean } & AsBuilt): boolean {
  return way.bridge || way.overLid === true;
}

export function inTunnel(way: { tunnel?: boolean } & AsBuilt): boolean {
  return way.tunnel === true && way.atGrade === undefined && way.passage === undefined;
}

export function profileOf(way: Way): Profile {
  if (inTunnel(way)) {
    return way.lid ? { kind: "lid", heights: way.lid } : { kind: "bored", ...(way.floor && { heights: way.floor }) };
  }
  if (way.floor) {
    return { kind: "cut", heights: way.floor };
  }
  if (isBridge(way)) {
    return { kind: "width" in way && way.boardwalk ? "boardwalk" : "deck", ...(way.deck && { heights: way.deck }) };
  }
  if (way.deck) {
    return { kind: "approach", heights: way.deck };
  }
  return "bed" in way && way.bed ? { kind: "bed", heights: way.bed } : { kind: "ground" };
}

export function offStructures(way: Way): boolean {
  const { kind } = profileOf(way);
  return kind === "ground" || kind === "bed";
}

export function outOfTunnelsAndSpans(way: Way): boolean {
  const { kind } = profileOf(way);
  return kind !== "bored" && kind !== "lid" && kind !== "deck" && kind !== "boardwalk";
}

export function onGround(kind: ProfileKind): boolean {
  return kind === "ground" || kind === "bed" || kind === "lid";
}
