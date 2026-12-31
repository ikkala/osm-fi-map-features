# osm-fi-map-features

Map features for a 3D map of a Finnish city, in meters around an origin point and a square tile at a time:
roads, rails, buildings (with 3D parts, roofs, windows, entrances and the businesses in them), trees, street
lamps, crossings, traffic signals, gates, fences, walls and guard rails, playground equipment, bicycle parking, street
furniture (benches, bins, bollards, bus stops, ...), landmarks (lighthouses and other
seamarks with their lights, masts, flagpoles, boulders, fountains, artworks, memorials, piers with harbours, moorings, boat storages, dams, amusement
rides, power lines and ski tracks), and ground areas from
[OpenStreetMap](https://www.openstreetmap.org/), combined with Finnish open data:

- the ground heights of the [National Land Survey of Finland](https://www.maanmittauslaitos.fi/en)'s
  (Maanmittauslaitos, MML) 2 m elevation model, for tile heights, bridge decks and where buildings stand, roof
  colours from its orthophoto and roofs from its laser scanning (needs a free API key from
  https://omatili.maanmittauslaitos.fi)
- storeys, facades, frames, uses and completion years from the Finnish building register, which the Finnish
  Environment Institute (Syke) publishes for the whole country in
  [Ryhti](https://ryhti.syke.fi/palvelut/palvelut-tiedon-hyodyntajille/)
- street and park trees from the tree registers of the cities that publish theirs (for now Tampere)
- the measured heights of roofs from the 3D building parts of the cities that publish theirs (for now Tampere).

It is published so that how a map is made from OpenStreetMap with it is available to everyone, as the ODbL asks
of a map that is made public (see [Licences](#licences)).

## Use

Node.js 24 or newer. Not in the npm registry: install it from GitHub at a commit,

```sh
npm install github:ikkala/osm-fi-map-features#<commit>
```

which builds `dist/` on install.

```ts
import { fileCache, MapBuilder } from "osm-fi-map-features";

const builder = new MapBuilder({
  origin: { latitude: 61.4981, longitude: 23.7610 },
  // south, west, north, east: every tile touching this box is part of the map; or a list of boxes, overlapping or not,
  // for a map of another shape: every tile touching one of them
  area: { south: 61.488, west: 23.725, north: 61.512, east: 23.795 },
  tileSizeM: 250,
  // optional: fetch the sources in pieces of up to this many tiles a side (see below)
  // fetchPieceTiles: 20,
  // the sources' responses are kept here, one file each
  cache: fileCache(".cache"),
  mmlApiKey: process.env.MML_API_KEY,
  // optional: the tree registers to use, of those whose area the map reaches into (TREE_REGISTERS by default)
  // treeRegisters: [TAMPERE_TREE_REGISTER],
  // and the 3D building parts to take roof heights from (ROOF_TOP_SOURCES by default)
  // roofTops: [TAMPERE_ROOF_TOPS],
  // and a correction of the elevation model's heights where the ground has changed since it was scanned (a building
  // site's heap levelled): everything that takes heights from the model takes the corrected ones
  // groundCorrection: await readLevelledGround(createReadStream("ground.osm"), origin),
  // and tunnels' floors known at points, from plans or surveys (the way's surface, m in N2000)
  // tunnelFloors: await readTunnelFloors(createReadStream("tunnels.json")),
  // and local edits of the OSM data not uploaded yet, OSM XML as an editor such as JOSM saves it (see below)
  // edits: await readOsmEdits([createReadStream("a.osm"), createReadStream("b.osm")]),
  // and only some of the tiles, with the features near them (see below)
  // part: { tiles: [{ x: 1, y: -4 }, { x: 1, y: -3 }], marginM: 1000 },
});
const info = await builder.info(); // tiles, OSM timestamp, attributions
for (const key of info.tiles) {
  const tile = await builder.tile(key); // roads, rails, buildings, areas, trees, lamps, crossings, signals, gates, barriers, playEquipment, bridgeDecks,
  // kerbs, seamarks, landmarks, piers, dams, rides, powerLines, pistes, moorings, boatStorages, bicycleParkings, pitches, streetFurniture, waterways, heights,
  // groundSteps (the ground read from heights and groundSteps by tileGroundAt)

}
```

Coordinates are meters east (first) and north (second) of the origin, kept in a map's files to `RESOLUTION_M`
(exported). Tile `x, y` covers east `x * size ..
(x + 1) * size` and north `y * size .. (y + 1) * size`. Roads, rails and areas are cut at tile edges; a
building belongs whole to the tile its centroid is in, a tree to the tile of its trunk, a lamp to the tile of
its foot and a piece of playground equipment, a bicycle parking, a piece of street furniture, a landmark or a pitch's box to the tile of its middle; landmarks drawn as lines
(piers, moorings, boat storages, dams, rides' courses, power lines, pistes) are cut at tile edges. The types are in
`src/osm.ts` (`MapFeatures`, `Building`, ...), `src/landmarks.ts`, `src/seamarks.ts`, `src/rides.ts`, `src/pitches.ts`, `src/streetFurniture.ts` and
`src/tiles.ts` (`Tile`, `Heights`).

`mapSheet` (of a `toTm35fin` point), `fetchLaserSheet` and `readLaz` give a map sheet's laser points.

### Sources and the cache

Each source's responses are cached apart from the others in a `SourceCache` (`get` and `put` of text by key),
and the map is only combined from them when it is built. `fileCache(dir)` keeps a file per key and
`memoryCache()` keeps them in memory; anything else (e.g. object storage) is a `SourceCache` of your own.
`refresh: true` fetches everything again. The keys name the source and a hash of the request:
`overpass-*.json`, `mml-elevation-*.asc`, `ryhti-buildings-*.json` (a page each), `tampere-trees-*.json` (a tree
register's `name`), `tampere-roof-tops-*.json` (a layer of 3D building parts by its `name`), and
`mml-roof-colours-<e>_<n>.json` (the colours from the orthophoto by outline, a file per square of the photo),
`mml-laser-roofs-<sheet>.json` (the roofs from the laser scanning by outline, a file per map sheet) and
`mml-laser-canopy-<sheet>.json` (for trees); neither the images nor the point clouds are kept. `parseAsciiGrid` reads
a cached elevation response and `sampleElevation` a height from it.

`edits` (`readOsmEdits` or `parseOsmEdits` of OSM XML files) shows edits of the OSM data in the map before they are
uploaded (`src/edits.ts`). Once uploaded, the edits are in the fetched data anyway and the file can go.

The sources are asked for a box around all the map's tiles, unless `fetchPieceTiles` is given: then in pieces of the
map that many tiles a side, so that no request grows with the map; the map comes out as from one request.

The Overpass server is `https://overpass-api.de/api/interpreter` unless `overpassUrl` is given; mind its
[usage policy](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). With `osmData`
(`readOsmPbf` of an `.osm.pbf` extract, its multipolygons complete, as `osmium extract -s smart` cuts them) the
queries are answered from it instead, as Overpass would (`src/pbf.ts`, `src/localOverpass.ts`).

The first tile asked for builds the whole area and the rest come from memory (`src/builder.ts`). The API is a tile
at a time so that this can change without changing its users.

`part` builds only some of the tiles, much faster, to try a change on a few of them, from the same requests as the
whole map (so the cached responses serve) and the features within `marginM` of them. `info().tiles` still lists the
whole map's tiles; `tile()` gives only those built.

## How the map is built

How each feature is made from its tags, the registers and the elevation model is in its module's comments in `src/`,
and what a tile's fields hold in the types (`src/osm.ts` and the modules it names). `src/osm.ts` parses the elements
into features; `src/world.ts` has the stages that build the world from them, in the order `MapBuilder` runs them.
Where to look:

- Buildings (`src/osm.ts`): which are left out under the ground, heights from `height`, storeys or the kind of
  building, guessed roofs, materials, colours and surfaces; `src/buildingParts.ts` (parts and their outlines, the
  filling under parts raised off the ground) and `src/passages.ts` (passages through buildings and their rooms). With them `src/buildingRegister.ts` (storeys, materials, uses and years from Ryhti),
  `src/startDates.ts` and `src/ages.ts` (when a building was built, and its storeys' height then), `src/bases.ts`
  (where a building stands on a slope), `src/roofRidges.ts` (roofs drawn by their ridge lines), `src/roofTops.ts`
  and `src/laserScanning.ts` (measured roof tops, brought down to the laser-scanned roof), `src/laserRoofShapes.ts` and `src/roofWings.ts`
  (roof shapes from the laser scanning's points), `src/gambrelRoofs.ts` (gambrel roofs among them, and where OSM tags one), `src/roundRoofs.ts` (round roofs), `src/measuredParts.ts`
  (an outline split into the measured parts' heights), `src/ortho.ts` (roof
  colours), `src/windows.ts`, `src/entrances.ts` and `src/businesses.ts` (the businesses in a building and where
  each shows), `src/raisedPassages.ts` (passages on a bridge's deck).
- The ground, one model in layers each stage asks for: `src/ground.ts`; under bridges `src/bareGround.ts`,
  over underpasses `src/underpasses.ts`, outside areas `src/openGround.ts`.
  Where the elevation model's 2 m grid smooths a step: `src/retainingWalls.ts`, `src/flights.ts` (steps up an edge)
  and `src/buildingSteps.ts` (a building cut into a slope).
- A way's vertical profile in the tiles (`profile`: what its surface lies on, its heights the field it names), and
  whether the map builds it as a bridge or in a tunnel where the stages differ from OSM (`isBridge`, `inTunnel`):
  `src/profile.ts`.
- Ways' users and dimensions (widths, clearances, the decks', lids' and roofs' thickness and reach, grades), which
  the modules building around them share: `src/ways.ts`, exported as data in `WAY_DIMENSIONS`; beside parked cars `src/parkedWidths.ts`.
- Tunnels: `src/tunnels.ts` (the tunnels' points and portals, rooms, ramps at the portals), `src/floors.ts` (the
  floors, a linear program for each group of tunnels that touch, solved by `src/lp.ts` with [HiGHS](https://highs.dev),
  and floors known at points: `tunnelFloors`) and `src/cuts.ts` (a shallow tunnel the model has as an open cut, under a
  lid).
- Bridges: `src/bridges.ts` (decks of spans and boardwalks, and steps telling a deck's height), `src/decks.ts`
  (bridge outlines as decks), `src/deckIndex.ts` (the decks' heights, and what is under or on one),
  `src/underbridges.ts` (ways under), `src/stairs.ts` (landings), `src/pierDecks.ts` (piers').
- Railways and tramways: `src/trackbeds.ts`; platforms `src/platforms.ts`; pitches and level paved areas
  `src/pitches.ts`.
- Trees `src/forests.ts`, `src/treeRegister.ts`, `src/laserTrees.ts`, street lamps `src/lamps.ts` (and along lit ways `src/litLamps.ts`), crossings, traffic signals and
  gates `src/streets.ts`, fences and walls `src/barriers.ts`, playground equipment `src/playgrounds.ts`, bicycle
  parking `src/bicycleParking.ts`, street furniture and guard rails `src/streetFurniture.ts`, landmarks `src/landmarks.ts`, `src/seamarks.ts` and `src/rides.ts`.
- People walking and cycling along each way (`footfall`, `cycling`): `src/footfall.ts`, with its constants in
  [Measured in Tampere](#measured-in-tampere).
- Water areas still or flowing, their level, and the tiles' `waterways`: `src/waterways.ts`.
- Routes for boats over the whole map's water, along the fairways, between the harbours (`MapBuilder.waterRoutes()`):
  `src/waterRoutes.ts`.

### Flows

`pullFlows(roads, others, counts)` (`src/flows.ts`) gives how many walk, cycle and drive along roads on an average
day of the year: the map's footfall and cycling, and motor vehicles by the kind of road (`estimateMotorTraffic`),
each pulled towards counts at points. It is for a user that has counts, such as a city's traffic counts, and
combines them with the map when it uses it instead of building them into the map, so the counts stay a database of
their own and can be updated without building the map again.

### Seen from afar

`farTile(tile, tileSize)` (`src/far.ts`) sums a tile up for drawing it from afar, where its full features would be far
too many: a coarse picture of what covers the ground (`cover`, by `FAR_CLASSES`), coarse heights, and every building
as a box, a vessel's (`isVessel`) marked.

### Parts of streets and lakes

`streetParts(roads, name, near)` and `lakeParts(areas, near)` (`src/featureParts.ts`) tell where on a long street or a
wide lake a point is (a street's ends, a lake's shores, by compass direction), for a user with places of their own
(a name and a point each) to match to the map when it uses them. Each gives the pieces it matched, so that a user
reading the map a tile at a time can tell whether the feature goes on into tiles not read yet.

### Districts

A city's districts are not in the tiles: they are large, and cities map them differently. `fetchDistricts(box,
origin, options)` (`src/districts.ts`, cached as the map's other sources are) reads its administrative divisions
below the municipality and its places of a district's kinds (`DISTRICT_KINDS`); `districtOf` gives the district a
point is in, and `districtKindOf` the kind a city's districts are mapped as.

## Measured in Tampere

Some constants could only be measured from one city's open data, Tampere's. They are kept together in
`FINNISH_DEFAULTS_MEASURED_IN_TAMPERE` (`src/measuredDefaults.ts`, exported) and used on purpose for every Finnish
city, until there is data of another city's own to measure them from. Each field's meaning and what it was measured
from are in the module:

- `footfallModels` and `vehiclesByRoadKind`, from the city's pedestrian, cycling and motor traffic counts
- `stairSpacingM`, from the staircases mapped in OSM
- `officeLevels`, from the city's own building register
- `pitchedRoofsBefore` and `flatRoofRiseM`, from the city's 3D building parts (`src/roofTops.ts`)
- `chimneyHeight` and `chimneyMaterial`, from the city's chimneys
- `oldStoreys`, from the city's building register and 3D building parts: `npm run measure-storeys -- <cache dir>
  [<year> ...]` (`scripts/measureStoreys.ts`, `src/storeyHeights.ts`) measures it from a map's cached sources

## Licences

The code is under the [MIT licence](LICENSE).

The data it builds is not:

- OpenStreetMap data is © OpenStreetMap contributors, under the
  [Open Database License](https://www.openstreetmap.org/copyright) (ODbL). The features built here are OSM data
  altered and combined with other data, a Derivative Database in ODbL terms: when you make it, or something
  produced from it such as a rendered map, public, you must credit OpenStreetMap and offer the database, or the way it
  was made, under the ODbL. This package is that way for maps built with it; say which commit you used.
- Elevation model, orthophoto and laser scanning © Maanmittauslaitos, the building register © Finnish Environment Institute Syke
  (Ryhti), and a tree register and 3D building parts © their city (Tampere), all under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): credit them.
- Flows pulled towards counts (`pullFlows`) are OSM roads combined with the counts: a Derivative Database under the
  ODbL however briefly they exist, whether they are stored or worked out when they are used, and `flows.ts` is the
  way they are made. Credit the counts' source too. The counts themselves are not changed by it and stay under
  their own terms.
- Places matched to the map's streets and lakes (`streetParts`, `lakeParts`), and the parts found for them, are
  likewise a Derivative Database under the ODbL, stored or not, and `featureParts.ts` is the way they are made. The
  places themselves stay under their own terms.
- Points matched to the districts (`districtOf`, `districtKindOf`) are a Derivative Database under the ODbL too,
  stored or not, and `districts.ts` is the way they are made. The points themselves stay under their own terms.

`MapInfo.attributions` lists the credits for the data a build used.

## Development

```sh
npm install
npm test          # unit tests, Node's test runner on the .ts sources
npm run typecheck
npm run build     # dist/
```

Node runs the `.ts` sources directly by stripping the types, so only erasable TypeScript syntax is used; the
build is only for installing it as a dependency, since Node does not strip types under `node_modules`.
