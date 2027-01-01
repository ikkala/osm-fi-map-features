import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { applyOsmEdits, isEditOfFile, parseOsmEdits, readOsmEdits } from "./edits.ts";
import type { OsmElement } from "./osm.ts";
import { firstOf, itemAt } from "./sequences.ts";

const FILE = `<?xml version='1.0' encoding='UTF-8'?>
<osm version='0.6' generator='JOSM'>
  <node id='1' version='3' lat='61.5' lon='23.7' />
  <node id='2' version='1' lat='61.5' lon='23.701' />
  <node id='3' version='1' lat='61.501' lon='23.701' />
  <node id='4' action='modify' version='2' lat='61.502' lon='23.702'>
    <tag k='entrance' v='main' />
  </node>
  <node id='-1' lat='61.5005' lon='23.7005' />
  <node id='-2' lat='61.5005' lon='23.7006' />
  <node id='-3' lat='61.5006' lon='23.7006' />
  <way id='10' action='modify' version='5'>
    <nd ref='1' />
    <nd ref='2' />
    <nd ref='3' />
    <nd ref='1' />
    <tag k='building' v='office' />
    <tag k='building:levels' v='2' />
    <tag k='name' v='A &amp; B' />
  </way>
  <way id='11' version='1'>
    <nd ref='2' />
    <nd ref='3' />
    <tag k='highway' v='footway' />
  </way>
  <way id='12' action='delete' version='1'>
    <tag k='building' v='shed' />
  </way>
  <way id='13' version='1'>
    <nd ref='3' />
    <nd ref='4' />
    <tag k='highway' v='service' />
  </way>
  <way id='-5'>
    <nd ref='-1' />
    <nd ref='-2' />
    <nd ref='-3' />
    <nd ref='-1' />
    <tag k='building:part' v='yes' />
  </way>
  <way id='14' action='modify' version='1'>
    <nd ref='99' />
    <nd ref='98' />
    <tag k="building" v="yes" />
  </way>
</osm>`;

test("parseOsmEdits takes the changed and new elements, and the ways whose nodes moved", () => {
  const edits = parseOsmEdits(FILE);
  const summary = edits.map((edit) => `${edit.action} ${edit.element.type}/${edit.element.id}`);
  assert.deepEqual(summary, ["modify node/4", "modify way/10", "delete way/12", "modify way/13", "create way/-5", "modify way/14"]);
  const office = itemAt(edits, 1).element;
  assert.equal(office.type, "way");
  assert.deepEqual(office.tags, { building: "office", "building:levels": "2", name: "A & B" });
  assert.equal(office.type === "way" ? office.geometry?.length : undefined, 4);
  const withoutItsNodes = itemAt(edits, 5).element;
  assert.equal(withoutItsNodes.type === "way" ? withoutItsNodes.geometry : "not a way", undefined);
});

test("parseOsmEdits rejects new relations and new ways without their nodes", () => {
  assert.throws(() => parseOsmEdits(`<osm><relation id='-1'><tag k='type' v='multipolygon'/></relation></osm>`), /relations/);
  assert.throws(() => parseOsmEdits(`<osm><way id='-1'><nd ref='-7'/><nd ref='-8'/></way></osm>`), /lacks/);
  assert.deepEqual(parseOsmEdits(`<osm><relation id='5' version='1'><tag k='type' v='route'/></relation></osm>`), []);
});

test("parseOsmEdits reads the tags of modified relations and deleted ones", () => {
  const edits = parseOsmEdits(`<osm>
    <relation id='7' action='modify'><member type='way' ref='3' role='outer'/><tag k='type' v='multipolygon'/><tag k='building' v='office'/></relation>
    <relation id='8' action='delete'><tag k='type' v='multipolygon'/></relation>
  </osm>`);
  assert.deepEqual(edits, [
    { action: "modify", element: { type: "relation", id: 7, tags: { type: "multipolygon", building: "office" } } },
    { action: "delete", element: { type: "relation", id: 8, tags: { type: "multipolygon" } } },
  ]);
});

test("applyOsmEdits gives a modified relation its tags and keeps its members", () => {
  const members = [{ type: "way", role: "outer", geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }, { lat: 1, lon: 1 }] }];
  const fetched: OsmElement[] = [
    { type: "relation", id: 7, tags: { type: "multipolygon", building: "retail", "building:levels": "6;5" }, members },
    { type: "relation", id: 8, tags: { type: "multipolygon", building: "shed" }, members },
  ];
  const { elements, missing } = applyOsmEdits(fetched, [
    { action: "modify", element: { type: "relation", id: 7, tags: { type: "multipolygon", building: "retail", "building:levels": "5" } } },
    { action: "delete", element: { type: "relation", id: 8, tags: {} } },
  ], true);
  assert.equal(missing, 0);
  assert.deepEqual(elements, [{ type: "relation", id: 7, tags: { type: "multipolygon", building: "retail", "building:levels": "5" }, members }]);
});

test("applyOsmEdits changes, leaves out and adds elements", () => {
  const fetched: OsmElement[] = [
    { type: "way", id: 10, tags: { building: "office", "building:levels": "5", height: "20" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }] },
    { type: "way", id: 12, tags: { building: "shed" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }] },
    { type: "way", id: 14, tags: { building: "house" }, geometry: [{ lat: 2, lon: 2 }, { lat: 3, lon: 3 }] },
    { type: "node", id: 4, tags: {}, lat: 0, lon: 0 },
    { type: "node", id: 5, tags: { amenity: "bench" }, lat: 0, lon: 0 },
  ];
  const edits = parseOsmEdits(FILE);
  const { elements, missing } = applyOsmEdits(fetched, edits, true);
  assert.equal(missing, 0);
  const ids = elements.map((e) => `${e.type}/${e.id}`);
  assert.deepEqual(ids, ["way/10", "way/14", "node/4", "node/5", "way/-5", "way/13"]);
  const office = firstOf(elements);
  assert.deepEqual(office.tags, { building: "office", "building:levels": "2", name: "A & B" });
  assert.equal(office.type === "way" ? office.geometry?.[1]?.lon : undefined, 23.701);
  const withoutItsNodes = itemAt(elements, 1);
  assert.deepEqual(withoutItsNodes.type === "way" ? withoutItsNodes.geometry : undefined, [{ lat: 2, lon: 2 }, { lat: 3, lon: 3 }]);
  assert.deepEqual(elements[2], { type: "node", id: 4, tags: { entrance: "main" }, lat: 61.502, lon: 23.702 });
  const changesOnly = applyOsmEdits(fetched, edits, false);
  assert.deepEqual(changesOnly.elements.map((e) => e.id), [10, 14, 4, 5]);
});

test("applyOsmEdits adds, with the new elements, the nodes the edits tag that the data lacks", () => {
  const fetched: OsmElement[] = [{ type: "way", id: 10, tags: { building: "office" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }] }];
  const edits = parseOsmEdits(`<osm>
    <node id='4' action='modify' lat='61.502' lon='23.702'><tag k='barrier' v='gate' /><tag k='locked' v='yes' /></node>
    <node id='6' action='modify' lat='61.503' lon='23.703' />
    <node id='7' action='delete' lat='61.504' lon='23.704'><tag k='amenity' v='bench' /></node>
  </osm>`);
  const { elements, missing } = applyOsmEdits(fetched, edits, true);
  assert.deepEqual(elements.slice(1), [{ type: "node", id: 4, tags: { barrier: "gate", locked: "yes" }, lat: 61.502, lon: 23.702 }]);
  // the deleted node is still missing
  assert.equal(missing, 1);
  assert.equal(applyOsmEdits(fetched, edits, false).elements.length, 1);
});

test("applyOsmEdits adds a building whose first shop tag is an edit's, which the response of shops lacks, but not one without its nodes", () => {
  const edits = parseOsmEdits(`<osm>
    <node id='1' lat='61' lon='23' /><node id='2' lat='61' lon='25' />
    <way id='20' action='modify'><nd ref='1' /><nd ref='2' /><tag k='building' v='yes' /><tag k='shop' v='bakery' /></way>
    <way id='21' action='modify'><nd ref='1' /><nd ref='99' /><tag k='shop' v='bakery' /></way>
  </osm>`);
  const { elements, missing } = applyOsmEdits([], edits, true);
  assert.deepEqual(elements, [{ type: "way", id: 20, tags: { building: "yes", shop: "bakery" }, geometry: [{ lat: 61, lon: 23 }, { lat: 61, lon: 25 }], center: { lat: 61, lon: 24 } }]);
  assert.equal(missing, 1);
  assert.deepEqual(applyOsmEdits([], edits, false).elements, []);
});

test("applyOsmEdits moves the centre of a response of centres", () => {
  const fetched: OsmElement[] = [{ type: "way", id: 10, tags: { shop: "kiosk" }, center: { lat: 0, lon: 0 } }];
  const way = firstOf(applyOsmEdits(fetched, parseOsmEdits(FILE), false).elements);
  assert.equal(way.type, "way");
  if (way.type === "way") {
    assert.equal(way.geometry, undefined);
    assert.ok(way.center && Math.abs(way.center.lat - 61.50025) < 1e-9);
  }
});

const NEW_PART = `<osm>
  <node id='-1' lat='61.5' lon='23.7' />
  <node id='-2' lat='61.5' lon='23.701' />
  <node id='-3' lat='61.501' lon='23.701' />
  <way id='-1'><nd ref='-1' /><nd ref='-2' /><nd ref='-3' /><nd ref='-1' /><tag k='building:part' v='yes' /></way>
</osm>`;

test("several files' edits, each file's new elements apart from the others', texts and streams alike", async () => {
  const modified = NEW_PART.replace("</osm>", "<way id='7' action='modify'><tag k='building' v='yes' /></way></osm>");
  const edits = await readOsmEdits([NEW_PART, Readable.from([Buffer.from(modified.slice(0, 50)), Buffer.from(modified.slice(50))])]);
  assert.deepEqual(
    edits.map((edit) => `${edit.action} ${edit.element.type}/${edit.element.id}`),
    ["create way/-1", "create way/-1000001", "modify way/7"],
  );
  assert.deepEqual([-1000001, -1999999, -1, -2000001, 7].map((id) => isEditOfFile(id, 1)), [true, true, false, false, false]);
  assert.deepEqual(await readOsmEdits([]), []);
});

test("applyOsmEdits moves a relation's member ways with their nodes", () => {
  const ring = [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }, { lat: 1, lon: 1 }, { lat: 0, lon: 0 }];
  const fetched: OsmElement[] = [
    { type: "relation", id: 30, tags: { natural: "water" }, members: [{ type: "way", ref: 20, role: "outer", geometry: ring }, { type: "way", ref: 21, role: "inner", geometry: ring }] },
  ];
  const edits = parseOsmEdits(`<osm>
    <node id='1' version='1' lat='0' lon='0' />
    <node id='2' action='modify' version='1' lat='2' lon='0' />
    <node id='3' version='1' lat='1' lon='1' />
    <way id='20' version='1'><nd ref='1' /><nd ref='2' /><nd ref='3' /><nd ref='1' /></way>
  </osm>`);
  const water = firstOf(applyOsmEdits(fetched, edits, false).elements);
  const members = water.type === "relation" ? water.members : undefined;
  assert.deepEqual(members?.[0]?.geometry?.[1], { lat: 2, lon: 0 });
  assert.deepEqual(members?.[1]?.geometry, ring);
});
