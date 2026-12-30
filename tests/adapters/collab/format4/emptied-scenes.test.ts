import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { scenesInOrder } from "../../../../src/core/document/scenes.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "../native/helpers.ts";
import { anchor, open, receive, written } from "../native/restore-harness.ts";
import type { RestoreTestSession as Session } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const START = documentToFormat4(migrateRows({
  schema: 5, title: "Script", docId: "emptied-scenes",
  rows: [{ id: "A", audioText: "alpha" }, { id: "K", audioText: "kitchen" }, { id: "G", audioText: "garden" }, { id: "Z", audioText: "zulu" }],
  sections: [{ id: "HA", name: "Intro", firstSceneId: "A" }, { id: "HK", name: "Kitchen", firstSceneId: "K" }, { id: "HG", name: "Garden", firstSceneId: "G" }]
}), cells);

function people(t: TestContext, annId: number, benId: number) {
  const ann = open(START, annId), ben = open(START, benId);
  t.after(() => { ann.close(); ben.close(); });
  return { ann, ben };
}
const scenes = (session: Session) => scenesInOrder(session.document())?.map(scene => scene.name + ":" + scene.firstSceneId);
const removeKitchen = (session: Session) => { written(session.commands.removeRows(["K"])); };
const removeGarden = (session: Session) => { written(session.commands.removeHeading("HG")); };

function quiet(session: Session, update: Uint8Array) {
  let sent = 0;
  const stop = session.subscribeLocalUpdates(() => { sent++; });
  receive(session, update);
  session.document();
  stop();
  assert.equal(sent, 0, "taking in a co-writer's change writes nothing back");
}
function meet(ann: Session, ben: Session, annFirst: boolean) {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  quiet(second, first.encodeState());
  quiet(first, second.encodeState());
  quiet(second, first.encodeState());
  assert.deepEqual(ann.document(), ben.document());
  const fresh = open(ann.encodeState(), 9001);
  try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
}

const MEANWHILE: readonly (readonly [string, (ben: Session) => void])[] = [
  ["types in that beat", ben => { written(ben.commands.typeText(anchor(ben, 7, 7, "K"), " table", {})); }],
  ["adds a beat below it", ben => { written(ben.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")); }],
  ["moves a beat into that scene", ben => { written(ben.commands.moveBlocks([{ kind: "beat", id: "Z" }], { kind: "beat", id: "K" })); }],
  ["removes the header below", removeGarden],
  ["deletes the same beat", removeKitchen],
  ["adds a beat to the next scene", ben => { written(ben.commands.insertAdjacentBeat("G", "above", undefined, undefined, "gate")); }]
];
for (const [what, change] of MEANWHILE) test(`one person deletes a scene's only beat while another ${what}: copies agree in every order and Undo brings the scene back`, t => {
  for (const [annId, benId] of [[2001, 3001], [3001, 2001]] as const) for (const annFirst of [true, false]) {
    const { ann, ben } = people(t, annId, benId);
    change(ben);
    const kept = ben.document().rows.flatMap(row => row.id === "K" || row.audioText === undefined ? [] : [row.audioText]);
    removeKitchen(ann);
    meet(ann, ben, annFirst);
    const words = ann.document().rows.map(row => row.audioText);
    for (const text of kept) assert.ok(words.includes(text), what + ": " + text);
    if (ann.document().rows.some(row => row.id === "K")) assert.equal(ann.readRow("K")?.audioText, " table");
    written(ann.commands.undo());
    meet(ann, ben, annFirst);
    if (what !== "deletes the same beat") assert.ok(scenes(ann)?.some(scene => scene.startsWith("Kitchen:")), what);
  }
});

test("two people delete a scene's last two beats at once, and removing the header below joins its beats to the scene above", t => {
  for (const annFirst of [true, false]) {
    const { ann, ben } = people(t, 2001, 3001);
    written(ann.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink"));
    meet(ann, ben, true);
    const sink = ann.document().rows[2]?.id;
    assert.ok(sink);
    removeKitchen(ann);
    written(ben.commands.removeRows([sink]));
    meet(ann, ben, annFirst);
    assert.deepEqual(scenes(ann), ["Intro:A", "Garden:G"]);
    removeGarden(ann);
    meet(ann, ben, annFirst);
    assert.deepEqual(scenes(ann), ["Intro:A"]);
    written(ann.commands.undo());
    meet(ann, ben, annFirst);
    assert.deepEqual(scenes(ann), ["Intro:A", "Garden:G"]);
  }
});

test("a scene that keeps an archived beat keeps its heading when its last shown beat is deleted", t => {
  const { ann } = people(t, 2001, 3001);
  const created = written(ann.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")).created;
  const target = { kind: "editor-beat", id: created, field: "beatArchived" } as const;
  written(ann.commands.setField(target, true));
  removeKitchen(ann);
  assert.deepEqual(scenes(ann), ["Intro:A", "Garden:G"]);
  written(ann.commands.clearField(target));
  assert.deepEqual(scenes(ann), ["Intro:A", "Kitchen:" + created, "Garden:G"]);
});

test("beats put in place of a scene's only beat keep its heading", t => {
  const { ann } = people(t, 2001, 3001);
  assert.equal(ann.commands.writerEdit({
    order: [{ kind: "heading", id: "HA" }, { kind: "beat", id: "A" }, { kind: "heading", id: "HK" }, { kind: "beat", id: "N" },
      { kind: "heading", id: "HG" }, { kind: "beat", id: "G" }, { kind: "beat", id: "Z" }],
    create: [{ id: "N", narration: [{ text: "new", marks: {} }], visual: [], fields: {} }],
    splices: [], marks: [], removeBeats: ["K"], removeHeadings: [], removeComments: [], paragraphs: [], stamped: []
  }, { by: "Ann", at: "2026-12-29T00:00:00.000Z" }).kind, "written");
  assert.deepEqual(scenes(ann), ["Intro:A", "Kitchen:N", "Garden:G"]);
});
