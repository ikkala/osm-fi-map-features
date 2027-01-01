import type { SourceCache } from "./cache.ts";
import { elevationAt, ELEVATION_ATTRIBUTION, fetchElevation, toTm35fin, type ElevationGrid } from "./elevation.ts";
import { grownRect, pushTo, type Point, type Rect } from "./geometry.ts";
import { ORTHO_ATTRIBUTION } from "./ortho.ts";
import { bounds, elementsWithin, fetchOverpass, mergeOverpass, overpassQuery, type GeoBox, type OsmElement } from "./osm.ts";
import type { OsmData } from "./pbf.ts";
import { inGeoBox, LocalProjection, type GeoPoint } from "./projection.ts";
import { cutGroundSteps, Ground, latticed, stepLines } from "./ground.ts";
import { loadLp } from "./lp.ts";
import { ROOF_TOP_SOURCES, type RoofTopSource } from "./roofTops.ts";
import { firstOf, itemAt } from "./sequences.ts";
import { cutIntoTiles, tileHeights, tileName, tilePieces, tilesCoveringAny, tilesRect, type Tile, type TileKey } from "./tiles.ts";
import { overlaps, TREE_REGISTERS, type TreeRegisterSource } from "./treeRegister.ts";
import { applyOsmEdits, type OsmEdit } from "./edits.ts";
import { cutWaterways } from "./waterways.ts";
import type { WaterRoutes } from "./waterRoutes.ts";
import {
  bareStage,
  bedStage,
  coverStage,
  buildingGroundStage,
  buildingHeightStage,
  buildingLookStage,
  deckStage,
  detailStage,
  footfallStage,
  gambrelStage,
  osmWorld,
  pierStage,
  pitchStage,
  registerStage,
  openGroundStage,
  roofColourStage,
  spanStage,
  groundStepStage,
  streetStage,
  treeStage,
  tunnelStage,
  waterRouteStage,
  waterStage,
  type BuildingGround,
  type Decked,
  type Sources,
  type SteppedGround,
  type Tunnelled,
} from "./world.ts";

export const OSM_ATTRIBUTION = "© OpenStreetMap contributors";
export const DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter";

/** So that a long road segment crossing a tile's corner is not missed */
const FETCH_MARGIN_M = 50;
/** The public Overpass servers give an address two slots */
const PIECES_AT_ONCE = 2;
/** The elevation model's cell size */
const HEIGHT_STEP_M = 2;
/** The projection to the elevation model's coordinates is nearly linear over a tile: exact on a lattice, interpolated between */
const TM_LATTICE_M = 10;

export interface Logger {
  log(message: string): void;
  warn(message: string): void;
}

export interface MapOptions {
  /** Map coordinates are meters east and north of this point */
  origin: GeoPoint;
  /** Every tile that touches this box, or one of these boxes, is part of the map */
  area: GeoBox | GeoBox[];
  tileSizeM: number;
  /**
   * Fetches the sources in squares of this many tiles a side, so that no request grows with the map and the responses
   * stay cached where it does not change; by default in one piece
   */
  fetchPieceTiles?: number;
  cache: SourceCache;
  /** Fetches the sources again instead of using the cache */
  refresh?: boolean;
  overpassUrl?: string;
  /** OSM data read from a file (readOsmPbf), which answers the Overpass queries in place of overpassUrl */
  osmData?: OsmData;
  /** Maanmittauslaitos open interfaces: ground heights, bridge decks, roof colours and laser-scanned roofs when set */
  mmlApiKey?: string;
  /** The tree registers to take street and park trees from, of those that cover the area; TREE_REGISTERS by default */
  treeRegisters?: TreeRegisterSource[];
  /** The 3D building parts to take measured roof tops from, of those that cover the area; ROOF_TOP_SOURCES by default */
  roofTops?: RoofTopSource[];
  edits?: OsmEdit[];
  /**
   * Tunnels' floors known at points, from plans or surveys (the height of the way's surface, m, in the elevation
   * model's system, N2000): the tunnel's point nearest each, within a few meters, has that floor, in place of one hung
   * under the ground over it; with a `name`, the nearest point of the tunnels of that name=*
   */
  tunnelFloors?: { at: GeoPoint; floor: number; name?: string }[];
  /** Corrects the elevation model's height (m) at a point (m), where the ground has changed since it was scanned */
  groundCorrection?: (point: Point, height: number) => number;
  /** Builds only these tiles, from the tunnels and the features within marginM: as in the whole map unless more reaches them */
  part?: { tiles: TileKey[]; marginM: number };
  /** The console by default */
  logger?: Logger;
}

export interface MapInfo {
  origin: GeoPoint;
  /** Meters */
  tileSize: number;
  /** West to east within south to north */
  tiles: TileKey[];
  /** When the OpenStreetMap data was taken, as Overpass tells it */
  osmTimestamp: string | undefined;
  /** The attributions of the data used, which a published map must show */
  attributions: string[];
}

interface Built {
  info: MapInfo;
  tiles: Map<string, Tile>;
  ground: Ground | undefined;
  waterRoutes: WaterRoutes;
}

/** The first tile asked for builds the whole area: bridges, tunnels and multipolygons reach over tile edges */
export class MapBuilder {
  readonly tiles: TileKey[];
  readonly #options: MapOptions;
  readonly #projection: LocalProjection;
  readonly #logger: Logger;
  #built: Promise<Built> | undefined;

  constructor(options: MapOptions) {
    if (!(options.tileSizeM > 0)) {
      throw new Error(`invalid tile size: ${options.tileSizeM}`);
    }
    this.#options = options;
    this.#projection = new LocalProjection(options.origin);
    this.#logger = options.logger ?? console;
    if (options.fetchPieceTiles !== undefined && !(Number.isInteger(options.fetchPieceTiles) && options.fetchPieceTiles > 0)) {
      throw new Error(`invalid fetch piece: ${options.fetchPieceTiles} tiles`);
    }
    const boxes = Array.isArray(options.area) ? options.area : [options.area];
    if (boxes.length === 0) {
      throw new Error("no area");
    }
    const toMeters = (latitude: number, longitude: number) => this.#projection.toMeters({ latitude, longitude });
    this.tiles = tilesCoveringAny(
      boxes.map((box) => bounds([toMeters(box.south, box.west), toMeters(box.south, box.east), toMeters(box.north, box.west), toMeters(box.north, box.east)])),
      options.tileSizeM,
    );
  }

  async info(): Promise<MapInfo> {
    return (await this.#build()).info;
  }

  /** Of the whole map, or of the part built */
  async waterRoutes(): Promise<WaterRoutes> {
    return (await this.#build()).waterRoutes;
  }

  /** Undefined when it is not one of the map's tiles, or not of the part built */
  async tile(key: TileKey): Promise<Tile | undefined> {
    const built = await this.#build();
    const tile = built.tiles.get(tileName(key));
    if (!tile || !built.ground || tile.heights) {
      return tile;
    }
    const { heights, missing } = tileHeights(tile, this.#options.tileSizeM, HEIGHT_STEP_M, built.ground.top);
    if (missing > 0) {
      this.#logger.warn(`warning: tile ${tileName(tile)}: ${missing} height points outside the elevation model got the tile's average`);
    }
    tile.heights = heights;
    return tile;
  }

  async #ground(corners: GeoPoint[][], apiKey: string, tellFetched: (what: string, index: number, count: number, cached: boolean) => void): Promise<Ground> {
    const { cache } = this.#options;
    const refresh = this.#options.refresh ?? false;
    const grids: ElevationGrid[] = [];
    let elevationCached = true;
    for (const [index, piece] of corners.entries()) {
      // the corners' TM35FIN box covers the piece's tiles, turned or not
      const tm = piece.map(toTm35fin);
      const { grid, cached } = await fetchElevation(
        {
          minE: Math.min(...tm.map(([e]) => e)),
          minN: Math.min(...tm.map(([, n]) => n)),
          maxE: Math.max(...tm.map(([e]) => e)),
          maxN: Math.max(...tm.map(([, n]) => n)),
        },
        { apiKey, cache, refresh },
      );
      tellFetched("elevation model", index, corners.length, cached);
      grids.push(grid);
      elevationCached &&= cached;
    }
    const cells = grids.reduce((sum, grid) => sum + grid.cols * grid.rows, 0);
    const first = firstOf(grids);
    this.#logger.log(
      (grids.length === 1 ? `elevation model ${first.cols} x ${first.rows} cells` : `elevation model in ${grids.length} pieces, ${cells} cells`) +
        ` of ${first.cellSize} m (${elevationCached ? "cached" : "fetched"})`,
    );
    const elevation = elevationAt(grids);
    const toTm = latticed((e, n) => toTm35fin(this.#projection.toGeo([e, n])), this.#options.tileSizeM, TM_LATTICE_M);
    const ground = new Ground((e, n) => elevation(...toTm(e, n)));
    const correction = this.#options.groundCorrection;
    if (correction) {
      ground.lay("levelled", (below) => (e, n) => {
        const height = below(e, n);
        return height === undefined ? height : correction([e, n], height);
      });
    }
    return ground;
  }

  #build(): Promise<Built> {
    this.#built ??= this.#buildArea().catch((err: unknown) => {
      this.#built = undefined;
      throw err;
    });
    return this.#built;
  }

  #sources(): {
    sources: Sources;
    pieces: { corners: GeoPoint[]; box: GeoBox }[];
    built: TileKey[];
    builtRect: Rect;
    roofTopSources: RoofTopSource[];
    treeSources: TreeRegisterSource[];
    tellFetched: (what: string, index: number, count: number, cached: boolean) => void;
  } {
    const { origin, tileSizeM: size, cache, mmlApiKey } = this.#options;
    const refresh = this.#options.refresh ?? false;
    const overpassUrl = this.#options.overpassUrl ?? DEFAULT_OVERPASS_URL;
    const logger = this.#logger;
    const projection = this.#projection;
    const toMeters = (latitude: number, longitude: number): Point => projection.toMeters({ latitude, longitude });
    const toGeo = (point: Point) => projection.toGeo(point);

    const keys = this.tiles;
    const xs = keys.map((key) => key.x);
    const ys = keys.map((key) => key.y);
    const pieceTiles = this.#options.fetchPieceTiles;
    const geoCorners = ({ minX, minY, maxX, maxY }: Rect) => [toGeo([minX, minY]), toGeo([minX, maxY]), toGeo([maxX, minY]), toGeo([maxX, maxY])];
    const pieces = (pieceTiles === undefined ? [keys] : tilePieces(keys, pieceTiles)).map((piece) => {
      const corners = geoCorners(grownRect(tilesRect(piece, size), FETCH_MARGIN_M));
      return { corners, box: geoBoxOf(corners) };
    });
    const covering = (covers?: GeoBox) => pieces.filter(({ box }) => !covers || overlaps(covers, box));
    const roofTopSources = (this.#options.roofTops ?? ROOF_TOP_SOURCES).filter((s) => covering(s.covers).length > 0);
    const treeSources = (this.#options.treeRegisters ?? TREE_REGISTERS).filter((s) => covering(s.covers).length > 0);
    // must follow the queries the stages of world.ts make: for each piece seven of Overpass and the building register,
    // and with the key the elevation model and the waterways' query
    const requests =
      pieces.length * (mmlApiKey ? 10 : 8) +
      (mmlApiKey ? roofTopSources.reduce((sum, s) => sum + covering(s.covers).length, 0) : 0) +
      treeSources.reduce((sum, s) => sum + covering(s.covers).length, 0);

    logger.log(
      `${keys.length} tiles of ${size} m: x ${Math.min(...xs)} .. ${Math.max(...xs)}, y ${Math.min(...ys)} .. ${Math.max(...ys)}` +
        (pieces.length > 1 ? `, their sources fetched in ${pieces.length} pieces of up to ${pieceTiles} x ${pieceTiles} tiles, ${requests} requests` : ""),
    );
    const part = this.#options.part;
    const built = part ? keys.filter((key) => part.tiles.some((tile) => tile.x === key.x && tile.y === key.y)) : keys;
    if (built.length === 0) {
      throw new Error("none of the tiles to build is in the map");
    }
    const builtRect = tilesRect(built, size);
    let within: GeoBox | undefined;
    if (part) {
      within = geoBoxOf(geoCorners(grownRect(builtRect, part.marginM)));
      logger.log(`building ${built.length} of the tiles, with the features within ${part.marginM} m of them`);
    }
    const near = <T extends GeoPoint>(points: T[]) => (within ? inGeoBox(points, within) : points);
    const edits = this.#options.edits ?? [];
    let answered = 0;
    const tellFetched = (what: string, index: number, count: number, cached: boolean) => {
      answered++;
      if (!cached && count > 1) {
        logger.log(`[${String(Math.floor((answered * 100) / requests)).padStart(3)} %] ${what}: piece ${index + 1} of ${count} fetched`);
      }
    };
    const inPieces = async <T>(what: string, fetchPiece: (box: GeoBox) => Promise<{ cached: boolean } & T>, covers?: GeoBox): Promise<{ cached: boolean; pieces: T[] }> => {
      const asked = covering(covers);
      const fetched: ({ cached: boolean } & T)[] = [];
      let next = 0;
      let told = 0;
      let failed = false;
      const askInTurn = async () => {
        while (!failed && next < asked.length) {
          const index = next++;
          let piece: { cached: boolean } & T;
          try {
            piece = await fetchPiece(itemAt(asked, index).box);
            fetched[index] = piece;
          } catch (err) {
            // the other asker stops too, rather than fetching on while the caller goes on
            failed = true;
            throw err;
          }
          if (!failed) {
            tellFetched(what, index, asked.length, piece.cached);
            told++;
          }
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(PIECES_AT_ONCE, asked.length) }, askInTurn));
      } catch (err) {
        // the source's pieces left are not asked
        answered += asked.length - told;
        throw err;
      }
      return { cached: fetched.every((f) => f.cached), pieces: fetched };
    };
    const { osmData } = this.#options;
    const overpass: Sources["overpass"] = async ({ what, query, addNew = false, report = addNew }) => {
      const asked = await inPieces(what, (box) => fetchOverpass(query(box), { url: overpassUrl, cache, refresh, ...(osmData && { local: osmData }) }));
      const fetched = { cached: asked.cached, response: mergeOverpass(asked.pieces.map((p) => p.response)) };
      const kept = (elements: OsmElement[]) => ({ ...fetched, response: { ...fetched.response, elements: within ? elementsWithin(elements, within) : elements } });
      if (edits.length === 0) {
        return within ? kept(fetched.response.elements) : fetched;
      }
      const applied = applyOsmEdits(fetched.response.elements, edits, addNew);
      if (report) {
        const created = edits.filter((edit) => edit.action === "create").length;
        const deleted = edits.filter((edit) => edit.action === "delete").length;
        logger.log(
          `${edits.length} local edits of the OSM data: ${edits.length - created - deleted} modified, ${created} new, ${deleted} deleted` +
            (applied.missing > 0 ? `; ${applied.missing} of the modified or deleted not in the fetched data` : ""),
        );
      }
      return kept(applied.elements);
    };
    return {
      sources: { cache, refresh, mmlApiKey, origin, overpass, inPieces, near, toMeters, toGeo, uniques },
      pieces,
      built,
      builtRect,
      roofTopSources,
      treeSources,
      tellFetched,
    };
  }

  async #buildArea(): Promise<Built> {
    const { origin, tileSizeM: size, mmlApiKey } = this.#options;
    const logger = this.#logger;
    const keys = this.tiles;
    const { sources, pieces, built, builtRect, roofTopSources, treeSources, tellFetched } = this.#sources();
    const { response, cached } = await sources.overpass({ what: "OSM elements", query: overpassQuery, addNew: true });
    const osmTimestamp = response.osm3s?.timestamp_osm_base;
    logger.log(`${response.elements.length} OSM elements (${this.#options.osmData ? "from the OSM data given" : cached ? "cached, refresh to fetch again" : "fetched"}), data from ${osmTimestamp ?? "?"}`);

    const world = osmWorld(response.elements, origin, logger);
    const attributions = [OSM_ATTRIBUTION];
    const ground = mmlApiKey ? await this.#ground(pieces.map((p) => p.corners), mmlApiKey, tellFetched) : undefined;
    let shaped: { stepped: SteppedGround; tunnelled: Tunnelled; decked: Decked } | undefined;
    if (ground) {
      attributions.push(ELEVATION_ATTRIBUTION);
      bareStage(world, ground, logger);
      const stepped = groundStepStage(world, ground, logger);
      const knownFloors = (this.#options.tunnelFloors ?? []).map(({ at, floor, name }) => ({ p: this.#projection.toMeters(at), floor, ...(name !== undefined && { name }) }));
      const spanned = spanStage(world, coverStage(world, stepped, logger), logger);
      const tunnelled = tunnelStage(world, spanned, knownFloors, await loadLp(), logger);
      const decked = deckStage(world, tunnelled, logger);
      bedStage(world, tunnelled, decked, logger);
      shaped = { stepped, tunnelled, decked };
    } else {
      logger.log("no MML API key: the tiles get no ground heights");
    }
    pitchStage(world, logger);
    const registered = await registerStage(world, sources, logger);
    attributions.push(...registered.attributions);
    attributions.push(...(await roofColourStage({ world, sources, after: registered, logger })));
    const windowed = buildingLookStage({ world, after: registered, logger });
    const fairways = await detailStage({ world, sources, after: windowed, logger });
    let buildingGround: BuildingGround | undefined;
    if (shaped) {
      pierStage(world, shaped.tunnelled, logger);
      buildingGround = buildingGroundStage(world, shaped.tunnelled, logger);
      attributions.push(...(await buildingHeightStage(world, sources, shaped.tunnelled, buildingGround, roofTopSources, logger)));
    }
    gambrelStage(world, logger);
    // TODO: buildings with entrances on several levels, or steps at the door, stand at the wrong one.
    footfallStage(world, logger);
    attributions.push(...(await treeStage(world, sources, treeSources, logger)));
    streetStage({ world, heightAt: buildingGround?.ground.at("buildings"), after: shaped?.decked, within: builtRect, logger });
    const waterRoutes = waterRouteStage(world, fairways, keys, size, logger);
    const water = buildingGround ? await waterStage(world, sources, buildingGround, logger) : undefined;

    const toTm = latticed((e, n) => toTm35fin(this.#projection.toGeo([e, n])), size, TM_LATTICE_M);
    const openGround = await openGroundStage(world, sources, built, size, toTm, logger);
    if (openGround && !attributions.includes(ORTHO_ATTRIBUTION)) {
      attributions.push(ORTHO_ATTRIBUTION);
    }

    const { features } = world;
    const tiles = new Map(cutIntoTiles(features, built, size).map((tile) => [tileName(tile), tile]));
    if (openGround) {
      for (const tile of tiles.values()) {
        tile.openGround = openGround(tile);
      }
    }
    if (water) {
      cutWaterways(tiles, water.waterways, size);
    }
    if (shaped && buildingGround) {
      // the retaining walls' steps where the walls stand once opened for the ways through them, as the tiles have them
      const walls = features.barriers.filter((b) => b.kind === "retaining_wall").map((b) => b.line);
      cutGroundSteps(tiles, [...stepLines(shaped.stepped.steps, "high", walls), ...stepLines(buildingGround.steps, "low")], size);
    }
    return { info: { origin, tileSize: size, tiles: keys, osmTimestamp, attributions }, tiles, ground: buildingGround && ground, waterRoutes };
  }
}

/**
 * Neighbouring pieces' responses both have the entries between them, and a register may itself list one twice: each is
 * taken as many times as in the piece that has it most often. In the order of their JSON, not to hang on the pieces'
 */
function uniques<T>(pieces: T[][]): T[] {
  const [only, ...others] = pieces;
  if (only && others.length === 0) {
    return only;
  }
  const most = new Map<string, T[]>();
  for (const piece of pieces) {
    const alike = new Map<string, T[]>();
    for (const item of piece) {
      pushTo(alike, JSON.stringify(item), item);
    }
    for (const [key, items] of alike) {
      if (items.length > (most.get(key)?.length ?? 0)) {
        most.set(key, items);
      }
    }
  }
  return [...most].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).flatMap(([, items]) => items);
}

function geoBoxOf(points: GeoPoint[]): GeoBox {
  return {
    south: Math.min(...points.map((p) => p.latitude)),
    west: Math.min(...points.map((p) => p.longitude)),
    north: Math.max(...points.map((p) => p.latitude)),
    east: Math.max(...points.map((p) => p.longitude)),
  };
}
