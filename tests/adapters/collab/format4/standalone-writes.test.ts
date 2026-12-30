import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import type * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import type { Format4StandaloneWrites } from "../../../../src/adapters/collab/format4/live-session.ts";
import { decodeNativeValue, nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import { documentIdStamp, editStamp } from "../../../../src/application/commands/save-stamps.ts";
import { fileTitleCommand } from "../../../../src/application/commands/title.ts";
import { changeSet } from "../../../../src/application/session/change-set.ts";
import type { Stamp } from "../../../../src/application/session/document-session.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { fileTitleChange } from "../../../../src/core/document/file-title.ts";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import { registryKey } from "../../../../src/core/document/tags.ts";
import { renameRegistryTag } from "../../../../src/core/production/records.ts";
import { written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (value: unknown) => String(value), noticeJournal: true as const };
const at = "2026-12-17T00:00:00.000Z";
const CAMERA = { id: "t_one", cat: "prop", name: "Camera", notes: "Old", owner: "", path: "/props/old", status: "needed" };
const TRIPOD = { id: "t_two", cat: "gear", name: "Tripod", notes: "", owner: "", status: "needed" };

function solo(t: TestContext, fields: Record<string, unknown> = {}) {
  let writes: Format4StandaloneWrites | undefined;
  const document = migrateRows({ schema: 2, title: "Solo", docId: "d" + "a".repeat(32),
    rows: [{ id: "A", audioText: "alpha", visualText: "Wide" }], productionTags: [{ ...CAMERA }, { ...TRIPOD }], ...fields });
  const session = openFormat4LiveSession({ kind: "document", document,
    conversion: { cells: scriptCellOf, creation: "solo", at, by: "Ann" } }, options, value => { writes = value; });
  t.after(session.close);
  assert.ok(writes);
  return { session, writes };
}

function reopened(t: TestContext, session: ReturnType<typeof solo>["session"]) {
  const copy = openFormat4LiveSession({ kind: "state", state: session.encodeState() }, options, () => {});
  t.after(copy.close);
  return copy;
}

function healing(apply: (tags: DocumentShape["productionTags"]) => void): Stamp {
  return { name: "stamp-tag-registry", plan: () => ({
    changes: changeSet({ docFields: ["productionTags"] }), apply: doc => { apply(doc.productionTags); }
  }) };
}

function type(session: ReturnType<typeof solo>["session"], offset: number, text: string) {
  const anchored = session.commands.anchorText({ beat: "A", cell: "narration" }, offset, offset);
  assert.equal(anchored.kind, "anchored");
  written(session.commands.typeText(anchored.range, text, {}));
}

const plainTags = (session: Pick<ReturnType<typeof solo>["session"], "document">) =>
  session.document().productionTags.map(tag => Object.fromEntries(Object.entries(tag ?? {}).sort()));
const sorted = (tags: readonly Record<string, unknown>[]) => tags.map(tag => Object.fromEntries(Object.entries(tag).sort()));

test("renaming one prop of a shot stores no id for another that stands only in the text", t => {
  const { session, writes } = solo(t, {
    rows: [{ id: "A", audioText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Rope">Rope</span>', visualText: "" }],
    productionTags: [{ ...CAMERA }, { id: "t_rope", cat: "prop", name: "Rope", owner: "", notes: "", status: "needed" }],
    brollShots: [{ id: "bs1", name: "Wide", origin: "list", props: [{ id: "t_rope", name: "Rope" }, { id: "t_one", name: "Camera" }] }]
  });
  written(session.commands.changeRegistry({ kind: "remove", collection: "tags", ids: ["t_rope"] }));
  const before = session.document(), rope = before.productionTags.find(tag => tag?.name === "Rope")?.id;
  assert.ok(rope && !session.ydoc.getMap("tags").has(rope), "Rope is shown with an id that has no record");
  written(writes.renameTag({ changes: changeSet({ docFields: ["productionTags", "brollShots"] }), apply: doc => {
    renameRegistryTag(doc, "prop", "Camera", "Lens");
  } }, scriptCellOf));
  const props = session.ydoc.getMap<Y.Map<Y.Map<unknown>>>("shots").get("bs1")?.get("props");
  assert.deepEqual([...props?.keys() ?? []].sort(), ["n:" + JSON.stringify("rope"), "t_one"]);
  assert.deepEqual(session.document().brollShots[0]?.props, [{ id: rope, name: "Rope" }, { id: "t_one", name: "Lens" }]);
});

test("registry healing writes a new title, category and details of an existing tag and leaves its neighbour alone", t => {
  const { session, writes } = solo(t);
  const neighbour = JSON.stringify(session.ydoc.getMap("tags").toJSON()["t_two"]);
  const outcome = writes.stampStandalone(healing(tags => {
    Object.assign(tags[0] ?? {}, { name: "Big lens", cat: "gear", notes: "New" });
    delete tags[0]?.path;
  }), 7);
  assert.deepEqual([outcome.kind, outcome.kind === "applied" && outcome.generation], ["applied", 7]);
  const expected = sorted([{ id: "t_one", cat: "gear", name: "Big lens", notes: "New", owner: "", status: "needed" }, TRIPOD]);
  assert.deepEqual(plainTags(session), expected);
  assert.equal(session.ydoc.getMap("tagKeys").get("t_one"), registryKey("gear", "Big lens"));
  assert.equal(JSON.stringify(session.ydoc.getMap("tags").toJSON()["t_two"]), neighbour);
  assert.deepEqual(plainTags(reopened(t, session)), expected);
});

test("registry healing adds and retitles in one stamp, in order, and a repeat writes nothing", t => {
  const { session, writes } = solo(t);
  const heal = healing(tags => {
    Object.assign(tags[0] ?? {}, { name: "Lens" });
    if (!tags.some(tag => tag?.id === "t_three")) tags.push({ id: "t_three", cat: "prop", name: "Kettle" });
  });
  assert.equal(writes.stampStandalone(heal, 0).kind, "applied");
  assert.deepEqual(session.document().productionTags.map(tag => tag?.name), ["Lens", "Tripod", "Kettle"]);
  const updates: Uint8Array[] = [];
  session.ydoc.on("update", (update: Uint8Array) => updates.push(update));
  assert.equal(writes.stampStandalone(heal, 0).kind, "applied");
  assert.equal(updates.length, 0);
  assert.deepEqual(reopened(t, session).document().productionTags.map(tag => tag?.name), ["Lens", "Tripod", "Kettle"]);
});

test("healing adds no Undo entry, survives Undo and Redo of typing and keeps the waiting Redo", t => {
  const { session, writes } = solo(t);
  const heal = (name: string) => writes.stampStandalone(healing(tags => { Object.assign(tags[0] ?? {}, { name }); }), 0);
  heal("First");
  assert.equal(session.commands.undo().kind, "unchanged");
  type(session, 5, "!");
  heal("Second");
  written(session.commands.undo());
  assert.equal(session.narrationHtml("A"), "alpha");
  assert.equal(session.document().productionTags[0]?.name, "Second");
  heal("Third");
  written(session.commands.redo());
  assert.equal(session.narrationHtml("A"), "alpha!");
  assert.equal(session.document().productionTags[0]?.name, "Third");
});

test("save stamps persist without Undo, and an undone title keeps the newer stamps", t => {
  const { session, writes } = solo(t, { title: "Untitled Script" });
  const id = "d" + "b".repeat(32);
  const naming = fileTitleChange(session.document(), "Headset v3.splitpage", true);
  assert.ok(naming);
  assert.equal(writes.setFileTitle(fileTitleCommand(naming)), true);
  assert.equal(writes.stampStandalone(documentIdStamp(session.document().docId, id), 0).kind, "applied");
  assert.equal(writes.stampStandalone(editStamp({ rev: 4, lastEditedBy: "Jo", lastEditedAt: at }), 0).kind, "applied");
  const read = (doc: DocumentShape) => [doc.title, doc["titleVersion"], doc.docId, doc.rev, doc["lastEditedBy"], doc["lastEditedAt"]];
  assert.deepEqual(read(session.document()), ["Headset", "v3", id, 4, "Jo", at]);
  assert.deepEqual(read(reopened(t, session).document()), ["Headset", "v3", id, 4, "Jo", at]);
  written(session.commands.undo());
  assert.deepEqual(read(session.document()), ["Untitled Script", undefined, id, 4, "Jo", at]);
  assert.equal(session.commands.undo().kind, "unchanged");
});

test("a shot's stored name follows its line through a rename, a later edit and Undo of both, and its details stay", t => {
  const { session } = solo(t, {
    rows: [{ id: "A", audioText: "alpha", visualText: '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> drone' }],
    brollShots: [{ id: "bs1", name: "drone", status: "shot", notes: "Dawn", origin: "script" }]
  });
  const { commands } = session;
  const seen = () => {
    const [shot] = session.document().brollShots, line = session.document().rows[0]?.visualText ?? "";
    const record = session.ydoc.getMap("shots").get("bs1") as Y.Map<unknown>;
    return [line.replace(/<[^>]+>/g, ""), decodeNativeValue(record.get(nativeFieldKey("name")))?.value, shot?.status, shot?.notes];
  };
  const details = ["shot", "Dawn"];
  written(commands.changeRegistry({ kind: "renameScriptShot", id: "bs1", rowId: "A", previous: "drone", name: "crane" }));
  assert.deepEqual(seen(), ["B-roll: crane", "crane", ...details]);
  const end = commands.anchorText({ beat: "A", cell: "visual" }, 7, 7);
  assert.equal(end.kind, "anchored");
  written(commands.typeText(end.range, "s", {}));
  assert.equal(commands.closeBroll("A").kind, "written");
  assert.deepEqual(seen(), ["B-roll: cranes", "cranes", ...details]);
  written(commands.undo());
  assert.deepEqual(seen(), ["B-roll: crane", "crane", ...details]);
  written(commands.undo());
  assert.deepEqual(seen(), ["B-roll: drone", "drone", ...details]);
  assert.equal(commands.undo().kind, "unchanged");
  written(commands.redo());
  written(commands.redo());
  assert.deepEqual(seen(), ["B-roll: cranes", "cranes", ...details]);
});

test("an unknown stamp is rejected before it is planned and an empty plan is a no-op", t => {
  const { session, writes } = solo(t);
  const revision = session.revision();
  assert.deepEqual(writes.stampStandalone({ name: "stamp-other", plan: () => { throw new Error("planned"); } }, 0),
    { kind: "rejected", reason: "unsupported-stamp" });
  assert.deepEqual(writes.stampStandalone({ name: "stamp-tag-registry", plan: () => null }, 0), { kind: "noop" });
  assert.equal(session.revision(), revision);
});

test("clearUndo drops both directions and later typing can be undone", t => {
  const { session, writes } = solo(t);
  type(session, 5, " one ");
  type(session, 10, "two");
  written(session.commands.undo());
  writes.clearUndo();
  assert.equal(session.commands.undo().kind, "unchanged");
  assert.equal(session.commands.redo().kind, "unchanged");
  assert.equal(session.narrationHtml("A"), "alpha one ");
  type(session, 0, "X");
  written(session.commands.undo());
  assert.equal(session.narrationHtml("A"), "alpha one ");
});

test("relinking videos replaces only bundled links that moved, adds no Undo and persists", t => {
  const link = (name: string) => ({ name, size: 4, location: { kind: "bundled", name } });
  const { session, writes } = solo(t, { schema: 5, rows: [
    { id: "A", audioText: "alpha", imageLinks: [link("take.mp4")] }, { id: "B", audioText: "beta", imageLinks: [link("other.mp4")] }
  ] });
  const links = [{ name: "take.mp4", path: "/media/take.mp4" }];
  assert.equal(writes.relinkVideoPaths([{ name: "missing.mp4", path: "/media/missing.mp4" }]), "unchanged");
  assert.equal(writes.relinkVideoPaths(links), "applied");
  assert.equal(writes.relinkVideoPaths(links), "unchanged");
  const locations = (doc: DocumentShape) => doc.rows.map(row => JSON.parse(JSON.stringify(row["imageLinks"])) as unknown);
  const expected = [[{ ...link("take.mp4"), location: { kind: "path", path: "/media/take.mp4" } }], [link("other.mp4")]];
  assert.deepEqual(locations(session.document()), expected);
  assert.deepEqual(locations(reopened(t, session).document()), expected);
  assert.equal(session.commands.undo().kind, "unchanged");
});
