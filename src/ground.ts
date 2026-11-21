// The ground, one model of it for the whole build: the elevation model with layers laid over it in GROUND_LAYERS'
// order, each correcting what the model has wrong or adding what the map builds into the ground. A stage lays its
// layer once and asks for the ground as of the layer it needs, so that every stage after it sees the same ground,
// and the tiles' heights are the ground with all its layers.
import { latticeProjection } from "./tiles.ts";

export type HeightAt = (e: number, n: number) => number | undefined;

/**
 * The layers, in the order they are laid: the elevation model; the ground levelled and corrected where it has changed
 * since the scanning; the bare ground under bridges, where the model has none (bareGround.ts); the steps at retaining
 * walls and flights of steps, which the model smooths (retainingWalls.ts, flights.ts); the ground raised over the
 * tunnels' ends to their portals (tunnels.ts); the steps at buildings' walls, where the model has a heap against them
 * (buildingSteps.ts); and the water's levelled surface (waterways.ts).
 */
export const GROUND_LAYERS = ["model", "levelled", "bare", "walls", "flights", "portals", "buildings", "water"] as const;
export type GroundLayer = (typeof GROUND_LAYERS)[number];

export class Ground {
  /** The ground as of each layer laid, in order; a layer passed over is the one below it */
  readonly #at: HeightAt[];

  constructor(model: HeightAt) {
    this.#at = [model];
  }

  /** Lays a layer over the ground laid so far; the layers between, left out, are none */
  lay(layer: GroundLayer, over: (below: HeightAt) => HeightAt): void {
    const index = GROUND_LAYERS.indexOf(layer);
    if (index < this.#at.length) {
      throw new Error(`the ground's ${layer} layer laid after its ${GROUND_LAYERS[this.#at.length - 1]} layer`);
    }
    const below = this.top;
    while (this.#at.length < index) {
      this.#at.push(below);
    }
    this.#at.push(over(below));
  }

  /** The ground as of a layer: with it and those under it */
  at(layer: GroundLayer): HeightAt {
    const at = this.#at[GROUND_LAYERS.indexOf(layer)];
    if (!at) {
      throw new Error(`the ground's ${layer} layer is not laid yet`);
    }
    return at;
  }

  /** The ground with all the layers laid */
  get top(): HeightAt {
    return this.#at[this.#at.length - 1];
  }
}

/**
 * toTm over the map: within each square `size` a side on a grid from 0, 0 (a tile's), bilinearly interpolated from a
 * lattice about `spacing` apart (latticeProjection), made when first asked. Squares side by side share their edges'
 * points, so it is continuous across them.
 */
export function latticed(toTm: (e: number, n: number) => [number, number], size: number, spacing: number): (e: number, n: number) => [number, number] {
  const squares = new Map<string, (e: number, n: number) => [number, number]>();
  return (e, n) => {
    const x = Math.floor(e / size);
    const y = Math.floor(n / size);
    const key = `${x},${y}`;
    let at = squares.get(key);
    if (!at) {
      at = latticeProjection({ x, y }, size, spacing, toTm);
      squares.set(key, at);
    }
    return at(e, n);
  };
}
