import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { createCollaborationState } from "../../../../src/application/collaboration/state.ts";
import type { OfflineWords } from "../../../../src/application/collaboration/offline-clashes.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { NativeSessionOptions } from "../../../../src/adapters/collab/native/editing-session.ts";
import { decodeNativePendingEdits, encodeNativePendingEdits } from "../../../../src/adapters/collab/native/pending-edits.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { encodeNativeValue, nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import { cells, convertedScript } from "../native/helpers.ts";
import { fixture } from "../native/local-store-fixture.ts";
import { AT, BODY_PORTS } from "../native/record-harness.ts";
import { openRelayFixture } from "../native/relay-harness.ts";
import { anchor, receive, written } from "../native/restore-harness.ts";
import type { RestoreTestSession as Session } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const OPTIONS = { actor: "Ann", sanitize: (html: unknown) => BODY_PORTS.sanitize(String(html)) };
const SCRIPT = migrateRows({
  schema: 5, title: "Script", docId: "offline-words",
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "bravo" }, { id: "C", audioText: "charlie" }, { id: "D", audioText: "delta" }],
  sections: [{ id: "H0", name: "Opening", firstSceneId: "A" }]
});
const START = documentToFormat4(SCRIPT, cells);
const STARTS = { "Format 4": START, "Format 1": Y.encodeStateAsUpdate(convertedScript(SCRIPT, 7).doc) };
type Format = keyof typeof STARTS;
const FORMATS = Object.keys(STARTS) as Format[];

const only = <T>(list: readonly T[] | null | undefined): T => {
  const [item] = list ?? [];
  assert.ok(item);
  return item;
};
const record = (author: string, body: string) => ({ author, body, createdAt: AT });
const rename = (session: Session, name: string) => {
  const heading = session.document().sections as { id: string; name: string }[];
  const old = only(heading.filter(item => item.id === "H1")).name;
  written(session.commands.renameHeading(anchor(session, 0, old.length, "H1", "name"), name));
};
const comment = (session: Session) => only(session.document().comments).id;
const reply = (session: Session) => ({ comment: comment(session), reply: only(only(session.document().comments).replies).id });
const item = (session: Session) => { const id = only(session.document().productionTags)?.id; assert.ok(id); return id; };
const shot = (session: Session) => only(session.document().brollShots).id;
const person = (session: Session) => only(session.document().people).id;
const thumbnail = (session: Session) => only(session.document().packaging?.thumbnails as { id: string }[] | undefined).id;
const title = (session: Session) => only(session.document().packaging?.titles as { id: string }[] | undefined).id;
const set = (session: Session, collection: "tags" | "shots" | "people", id: string, fields: Record<string, unknown>) =>
  written(session.commands.changeRegistry({ kind: "set", collection, ids: [id], fields }));
const drop = (session: Session, collection: "tags" | "shots" | "people", id: string) =>
  written(session.commands.changeRegistry({ kind: "remove", collection, ids: [id] }));

function addRecords(session: Session): void {
  const { commands } = session;
  written(commands.createHeading(anchor(session, 0, 0, "B"), "H1", "Second scene"));
  written(commands.createHeading(anchor(session, 0, 0, "D"), "H3", "Last scene"));
  written(commands.createComment({ ...record("Ann", "first body"), field: "audioText", rowId: "A", anchorId: "c1", quotedText: "alph",
    range: anchor(session, 0, 4) }));
  written(commands.createReply(comment(session), record("Ann", "first reply")));
  written(commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Crew" } }));
  written(commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" } }));
  written(commands.changeRegistry({ kind: "create", collection: "shots", fields: { name: "Desk" } }));
  written(commands.changePackaging({ kind: "addTitle", text: "A title" }));
  written(commands.changePackaging({ kind: "addThumbnail", name: "A thumb",
    imageRef: { sha256: "1".repeat(64), width: 10, height: 20, mime: "image/png" } }));
}

interface Loss {
  readonly name: string;
  readonly write: (session: Session, text: string) => void;
  readonly remove: (session: Session) => void;
  readonly words: readonly [record: string, field: string];
}

const removeHeading = (session: Session) => { written(session.commands.removeHeading("H1")); };
const removeScene = (session: Session) => { written(session.commands.removeRows(["B", "C"])); };
const removeComment = (session: Session) => { written(session.commands.removeComment({ comment: comment(session) })); };
const removeItem = (session: Session) => { drop(session, "tags", item(session)); };
const removeThumbnail = (session: Session) => { written(session.commands.changePackaging({ kind: "removeThumbnail", id: thumbnail(session) })); };
const writeReply = (session: Session, text: string) => { written(session.commands.createReply(comment(session), record("Ann", text))); };

const HEADING: Loss = { name: "heading name", write: rename, remove: removeHeading, words: ["heading", "name"] };
const COMMENT: Loss = { name: "comment text", write: (session, text) => { written(session.commands.setCommentBody({ comment: comment(session) }, text)); },
  remove: removeComment, words: ["comment", "body"] };
const ITEM_NOTES: Loss = { name: "item notes", write: (session, text) => { set(session, "tags", item(session), { notes: text }); },
  remove: removeItem, words: ["item", "notes"] };

const LOSSES: readonly Loss[] = [
  HEADING, COMMENT, ITEM_NOTES,
  { name: "reply text, comment deleted", write: (session, text) => { written(session.commands.setCommentBody(reply(session), text)); },
    remove: removeComment, words: ["reply", "body"] },
  { name: "reply text, reply deleted", write: (session, text) => { written(session.commands.setCommentBody(reply(session), text)); },
    remove: session => { written(session.commands.removeComment(reply(session))); }, words: ["reply", "body"] },
  { name: "new reply", write: writeReply, remove: removeComment, words: ["reply", "body"] },
  { name: "item name", write: (session, text) => { set(session, "tags", item(session), { name: text }); }, remove: removeItem, words: ["item", "name"] },
  { name: "shot notes", write: (session, text) => { set(session, "shots", shot(session), { notes: text }); },
    remove: session => { drop(session, "shots", shot(session)); }, words: ["shot", "notes"] },
  { name: "thumbnail name", write: (session, text) => { written(session.commands.changePackaging({ kind: "renameThumbnail", id: thumbnail(session), name: text })); },
    remove: removeThumbnail, words: ["thumbnail", "name"] },
  { name: "thumbnail note", write: (session, text) => { written(session.commands.changePackaging({ kind: "thumbnailNote", id: thumbnail(session), note: text })); },
    remove: removeThumbnail, words: ["thumbnail", "notes"] },
  { name: "packaging title", write: (session, text) => { written(session.commands.changePackaging({ kind: "editTitle", id: title(session), text })); },
    remove: session => { written(session.commands.changePackaging({ kind: "removeTitle", id: title(session) })); }, words: ["title", "text"] },
  { name: "person's name", write: (session, text) => { set(session, "people", person(session), { name: text }); },
    remove: session => { drop(session, "people", person(session)); }, words: ["person", "name"] },
  { name: "renamed heading, scene deleted", write: rename, remove: removeScene, words: ["heading", "name"] },
  { name: "new heading, scene deleted", write: (session, text) => { written(session.commands.createHeading(anchor(session, 0, 0, "C"), "H2", text)); },
    remove: removeScene, words: ["heading", "name"] }
];

function open(state: Uint8Array, client: number, noticeJournal: NonNullable<NativeSessionOptions["noticeJournal"]> = true): Session {
  const session = openNativeSession({ kind: "state", state }, { ...OPTIONS, noticeJournal });
  session.ydoc.clientID = client;
  return session;
}

function people(t: TestContext, format: Format = "Format 4") {
  const ben = open(STARTS[format], 11), version = Y.encodeSnapshotV2(Y.snapshot(ben.ydoc));
  addRecords(ben);
  const ann = open(ben.encodeState(), 22);
  t.after(ben.close);
  t.after(ann.close);
  return { ann, ben, version };
}

const journalOf = (session: Session) => {
  const data = session.pendingEdits?.data();
  assert.ok(data);
  return data;
};

function reopen(t: TestContext, session: Session, client: number): Session {
  const next = open(session.encodeState(), client, decodeNativePendingEdits(encodeNativePendingEdits(journalOf(session))));
  t.after(next.close);
  return next;
}

function meet(ann: Session, ben: Session): void {
  const offline = ann.encodeState();
  receive(ann, ben.encodeState());
  receive(ben, offline);
  assert.deepEqual(ann.document(), ben.document());
}

const wordsRow = ({ record: name, field, text }: OfflineWords) => ({ record: name, field, text });
const told = (session: Session) => session.offlineNotice("returning").map(clash => clash.words ? wordsRow(clash.words) : clash.id);
const row = ({ words: [name, field] }: Loss, text: string) => ({ record: name, field, text });

for (const format of FORMATS) for (const loss of LOSSES) test(`${format}, ${loss.name}: words lost to a deletion are in the notice, in the same tab and after a restart`, t => {
  const { ann, ben } = people(t, format);
  loss.write(ann, "Ann's words");
  const restarted = reopen(t, ann, 33);
  loss.remove(ben);
  meet(ann, ben);
  assert.ok(!JSON.stringify(ann.document()).includes("Ann's words"));
  assert.deepEqual(told(ann), [row(loss, "Ann's words")]);
  const bytes = ann.encodeState();
  ann.offlineNotice("returning");
  assert.deepEqual(ann.encodeState(), bytes);
  assert.deepEqual(ann.offlineNotice("online"), []);
  meet(restarted, ben);
  assert.deepEqual(told(restarted), [row(loss, "Ann's words")]);
  assert.deepEqual(told(reopen(t, restarted, 44)), [row(loss, "Ann's words")]);
});

for (const format of FORMATS) for (const loss of LOSSES) test(`${format}, ${loss.name}: a version restored from before the record existed leaves the words in the notice`, t => {
  const { ann, ben, version } = people(t, format);
  loss.write(ann, "Ann's words");
  const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
  assert.ok(update);
  receive(ben, update);
  meet(ann, ben);
  const shown = JSON.stringify(ann.document()).includes("Ann's words");
  assert.equal(shown, loss.name === "new heading, scene deleted");
  assert.deepEqual(told(ann), shown ? [] : [row(loss, "Ann's words")]);
});

for (const format of FORMATS) for (const loss of LOSSES) test(`${format}, ${loss.name}: no row when nothing was removed, Ann removed it, Ben undid it or the server had it`, t => {
  {
    const { ann, ben } = people(t, format);
    loss.write(ann, "Ann's words");
    meet(ann, ben);
    assert.deepEqual(told(ann), []);
  }
  {
    const { ann, ben } = people(t, format);
    loss.write(ann, "Ann's words");
    loss.remove(ann);
    const restarted = reopen(t, ann, 33);
    meet(ann, ben);
    assert.deepEqual(ann.offlineNotice("returning").filter(clash => clash.words), []);
    meet(restarted, ben);
    assert.deepEqual(restarted.offlineNotice("returning").filter(clash => clash.words), []);
  }
  {
    const { ann, ben } = people(t, format);
    loss.write(ann, "Ann's words");
    loss.remove(ben);
    meet(ann, ben);
    const [lost] = ann.offlineNotice("returning");
    assert.ok(lost);
    assert.equal(ann.pendingEdits?.readWords(lost.id, "Ann's words"), null);
    written(ben.commands.undo());
    meet(ann, ben);
    assert.deepEqual(told(ann), []);
    assert.equal(ann.pendingEdits?.readWords(lost.id, "Ann's words"), "Ann's words");
  }
  {
    const { ann, ben } = people(t, format);
    loss.write(ann, "Ann's words");
    const { pendingEdits } = ann;
    assert.ok(pendingEdits);
    pendingEdits.clearThrough(pendingEdits.confirmationPoint());
    assert.equal(pendingEdits.hasPending(), false);
    meet(ann, ben);
    loss.remove(ben);
    meet(ann, ben);
    assert.deepEqual(told(ann), []);
  }
});

for (const format of FORMATS) test(`${format}: a heading Ben renamed is not Ann's edit when she removes another beat`, t => {
  for (const restart of [false, true]) {
    const { ann, ben } = people(t, format);
    rename(ben, "Ben's name");
    meet(ann, ben);
    const current = restart ? reopen(t, ann, 33) : ann;
    written(current.commands.removeRows(["D"]));
    removeHeading(ben);
    meet(current, ben);
    assert.deepEqual(current.offlineNotice("returning").filter(clash => clash.words?.text !== "Last scene" && clash.words), []);
  }
});

for (const format of FORMATS) for (const loss of [HEADING, COMMENT, ITEM_NOTES]) test(`${format}, ${loss.name}: a restore while writers are online and offline gives each one row, with nothing to put back`, t => {
  const { ann, ben, version } = people(t, format), online = reopen(t, ann, 33);
  loss.write(ann, "Offline words");
  loss.write(online, "Online words");
  const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
  assert.ok(update);
  receive(ben, update);
  for (const [writer, text] of [[online, "Online words"], [ann, "Offline words"]] as const) {
    const state = createCollaborationState();
    state.enter();
    meet(writer, ben);
    if (writer === online) state.noteRestore(1, writer.offlineNotice("restored"));
    assert.equal(state.snapshot().offlineClashes.length, Number(writer === online));
    for (let reconnect = 0; reconnect < 2; reconnect++) {
      state.setOfflineClashes(writer.offlineNotice("returning"));
      const entry = only(state.snapshot().offlineClashes);
      assert.equal(state.snapshot().offlineClashes.length, 1);
      assert.ok(entry.words);
      assert.deepEqual(wordsRow(entry.words), row(loss, text));
      assert.equal(entry.restore, writer === online || undefined);
      assert.equal(writer.pendingEdits?.readWords(entry.words.id, text), null);
      assert.equal(state.restoreOfflineClash(entry, () => assert.fail("Words are only copied")), false);
    }
  }
});

const move = (session: Session, ids: readonly string[], to: string | null) =>
  written(session.commands.moveBlocks(ids.map(id => ({ kind: "beat", id })), to === null ? null : { kind: "beat", id: to }));
const cut = (session: Session, id: string) => written(session.commands.removeRows([id]));
const archive = (session: Session, ids: readonly string[], on = true) => {
  for (const id of ids) {
    const target = { kind: "editor-beat", id, field: "beatArchived" } as const;
    written(on ? session.commands.setField(target, true) : session.commands.clearField(target));
  }
};
const newScene = (session: Session, beat: string) => written(session.commands.createHeading(anchor(session, 0, 0, beat), "X", "New scene"));
const EMPTIED: readonly (readonly [string, (ben: Session) => void, ((ann: Session) => void)?])[] = [
  ["moved to the end", ben => { move(ben, ["B", "C"], null); }],
  ["moved before A", ben => { move(ben, ["B", "C"], "A"); }],
  ["moved to the top of the next scene", ben => { move(ben, ["B", "C"], "D"); }],
  ["one moved below the other, under a new heading", ben => {
    newScene(ben, "C");
    written(ben.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "heading", id: "H3" }));
    assert.deepEqual(ben.document().rows.map(beat => beat.id), ["A", "C", "B", "D"]);
  }],
  ["both moved to the end of a new scene", ben => {
    written(ben.commands.removeHeading("H3"));
    newScene(ben, "D");
    move(ben, ["B", "C"], null);
  }],
  ["one moved, then one deleted", ben => { move(ben, ["B"], null); cut(ben, "C"); }],
  ["one deleted, then one moved", ben => { cut(ben, "C"); move(ben, ["B"], null); }],
  ["one moved, the other deleted by Ann", ben => { move(ben, ["B"], null); }, ann => { cut(ann, "C"); }]
];
const names = (session: Session) => JSON.stringify([session.document().sections, session.document().archivedBeats]);

for (const format of FORMATS) for (const [how, byBen, byAnn] of EMPTIED) test(`${format}: a renamed heading whose scene was emptied is listed, ${how}`, t => {
  for (const restart of [false, true]) {
    const { ann, ben } = people(t, format);
    rename(ann, "Ann's words");
    byAnn?.(ann);
    const current = restart ? reopen(t, ann, 33) : ann;
    byBen(ben);
    meet(current, ben);
    for (const copy of [current, reopen(t, current, 44)]) {
      assert.ok(!names(copy).includes("Ann's words"));
      assert.deepEqual(copy.offlineNotice("returning").flatMap(clash => clash.words ? wordsRow(clash.words) : []), [row(HEADING, "Ann's words")]);
    }
  }
});

for (const format of FORMATS) test(`${format}: a renamed heading whose beats only changed place, or were archived, has no row`, t => {
  const kept: readonly ((ben: Session) => void)[] = [
    ben => { written(ben.commands.insertAdjacentBeat("B", "above")); },
    ben => { move(ben, ["D"], "B"); },
    ben => { move(ben, ["B"], "D"); },
    ben => { move(ben, ["C"], "B"); },
    ben => { archive(ben, ["B"]); },
    ben => { archive(ben, ["B", "C"]); }
  ];
  for (const [at, change] of kept.entries()) {
    const { ann, ben } = people(t, format);
    rename(ann, "Ann's words");
    change(ben);
    meet(ann, ben);
    assert.ok(names(ann).includes("Ann's words"), String(at));
    assert.deepEqual(ann.offlineNotice("returning").flatMap(clash => clash.words ? wordsRow(clash.words) : []), [], String(at));
  }
  const { ann, ben } = people(t, format);
  rename(ann, "Ann's words");
  archive(ann, ["B", "C"]);
  removeScene(ben);
  meet(ann, ben);
  assert.deepEqual(ann.offlineNotice("returning").flatMap(clash => clash.words ? wordsRow(clash.words) : []), [row(HEADING, "Ann's words")]);
});

const STORED = LOSSES.filter(loss => !loss.name.startsWith("new "));
for (const format of FORMATS) for (const loss of STORED) test(`${format}, ${loss.name}: words added while a restore removes the record are listed, erased ones are not`, t => {
  const { ann, ben, version } = people(t, format);
  loss.write(ann, "Sent words");
  meet(ann, ben);
  ann.pendingEdits?.clearThrough(ann.pendingEdits.confirmationPoint());
  const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
  assert.ok(update);
  const erased = reopen(t, ann, 33);
  loss.write(erased, "Sent");
  receive(erased, update);
  assert.deepEqual(told(erased), [row(loss, "Sent")]);
  assert.deepEqual(erased.offlineNotice("restored"), []);
  loss.write(ann, "Late words");
  receive(ann, update);
  const listed = ann.offlineNotice("restored");
  assert.deepEqual(listed.map(clash => clash.words && wordsRow(clash.words)), [row(loss, "Late words")]);
  assert.ok(listed.every(clash => clash.restore && clash.mine === null));
});

for (const format of FORMATS) for (const loss of STORED) test(`${format}, ${loss.name}: a restore that keeps the record keeps words still on their way`, t => {
  for (const client of [1024, 2 ** 32 - 1]) for (const restoreFirst of [true, false]) {
    const { ann, ben } = people(t, format), version = Y.encodeSnapshotV2(Y.snapshot(ben.ydoc));
    ann.ydoc.clientID = client;
    loss.write(ben, "Newer text");
    receive(ann, ben.encodeState());
    const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
    assert.ok(update);
    loss.write(ann, "Late words");
    const late = ann.encodeState();
    receive(ann, update);
    for (const next of restoreFirst ? [update, late] : [late, update]) receive(ben, next);
    assert.deepEqual(ann.document(), ben.document());
    assert.ok(JSON.stringify(ben.document()).includes("Late words"));
    assert.ok(!JSON.stringify(ben.document()).includes("Newer text"));
    assert.deepEqual(ann.offlineNotice("restored"), []);
  }
});

for (const format of FORMATS) test(`${format}: a short replacement is listed after a restore, one erased span or a format change is not`, t => {
  const cases = [
    ["Ask the store whether it is not broken", "no", true], ["Can we cut this part? It feels slow", "cut it", true],
    ["aaa", "aaaa", true], ["one two three", "one three", false], ["one two three", "two three", false],
    ["one two three", "one", false], ["aaa", "aa", false], ["one two", "<strong>one</strong> two", false], ["one two", "<strong>one</strong>", false]
  ] as const;
  for (const [before, after, listed] of cases) {
    const { ann, ben, version } = people(t, format);
    COMMENT.write(ann, before);
    meet(ann, ben);
    ann.pendingEdits?.clearThrough(ann.pendingEdits.confirmationPoint());
    COMMENT.write(ann, after);
    const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
    assert.ok(update);
    receive(ann, update);
    assert.equal(told(ann).length, 1, after);
    assert.equal(ann.offlineNotice("restored").length, Number(listed), before + " -> " + after);
  }
});

for (const format of FORMATS) test(`${format}: words typed into one item are listed when another item was shortened to the same text`, t => {
  const { ann, ben, version } = people(t, format);
  set(ann, "tags", item(ann), { notes: "broken lamp" });
  const other = written(ann.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Mug", cat: "prop" } }));
  assert.ok("created" in other && typeof other.created === "string");
  meet(ann, ben);
  ann.pendingEdits?.clearThrough(ann.pendingEdits.confirmationPoint());
  set(ann, "tags", item(ann), { notes: "broken" });
  set(ann, "tags", other.created, { notes: "broken" });
  const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
  assert.ok(update);
  receive(ann, update);
  assert.deepEqual(ann.offlineNotice("restored").map(clash => clash.words && wordsRow(clash.words)), [row(ITEM_NOTES, "broken")]);
});

const label = (cat: string) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="Lamp">Lamp</span>`;
function lamp(t: TestContext, format: Format, tagged: boolean, cat = "prop") {
  const script = migrateRows({ schema: 5, title: "Script", docId: "tagged-item",
    rows: [{ id: "A", audioText: tagged ? `Hold the ${label(cat)} up` : "Hold it" }, { id: "B", audioText: "bravo" }],
    productionTags: [{ id: "t_lamp", cat, name: "Lamp" }] });
  const state = format === "Format 4" ? documentToFormat4(script, cells) : Y.encodeStateAsUpdate(convertedScript(script, 7).doc);
  const ann = open(state, 22), ben = open(state, 11);
  t.after(ann.close);
  t.after(ben.close);
  return { ann, ben };
}
const REMOVALS: readonly (readonly [string, (ben: Session, cat: string) => void])[] = [
  ["bulk delete", (ben, cat) => { written(ben.commands.changeRegistry({ kind: "untag", tags: [{ cat, name: "Lamp" }], ids: [item(ben)] })); }],
  ["label removed, then deleted from the list", (ben, cat) => {
    written(ben.commands.changeRegistry({ kind: "untag", tags: [{ cat, name: "Lamp" }], ids: [] }));
    removeItem(ben);
  }]
];
const itemNames = (session: Session) => session.document().productionTags.map(tag => tag?.name);

for (const format of FORMATS) for (const [how, remove] of REMOVALS) test(`${format}: a renamed item whose tag keeps it in the list has no row, ${how}`, t => {
  for (const cat of ["prop", "location", "cast", "gear"]) {
    const { ann, ben } = lamp(t, format, true, cat);
    set(ann, "tags", item(ann), { name: "Lantern", notes: "Ann's words" });
    const restarted = reopen(t, ann, 33);
    remove(ben, cat);
    for (const copy of [ann, restarted]) {
      meet(copy, ben);
      assert.deepEqual(itemNames(copy), ["Lantern"], cat);
      assert.equal(only(copy.document().productionTags)?.notes, "");
      assert.deepEqual(told(copy), [row(ITEM_NOTES, "Ann's words")], cat);
      assert.equal(copy.pendingEdits?.readWords(JSON.stringify(["tags", "t_lamp", "name"]), "Lantern"), "Lantern");
    }
  }
});

for (const format of FORMATS) test(`${format}: a renamed item that left the list has a row, also beside an item of another category with that name`, t => {
  for (const twin of [false, true]) {
    const { ann, ben } = lamp(t, format, false);
    if (twin) {
      written(ben.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lantern", cat: "gear" } }));
      meet(ann, ben);
      ann.pendingEdits?.clearThrough(ann.pendingEdits.confirmationPoint());
    }
    set(ann, "tags", "t_lamp", { name: "Lantern" });
    drop(ben, "tags", "t_lamp");
    meet(ann, ben);
    assert.deepEqual(itemNames(ann), twin ? ["Lantern"] : []);
    assert.deepEqual(told(ann), [{ record: "item", field: "name", text: "Lantern" }]);
  }
});

for (const format of FORMATS) test(`${format}: after a restore a renamed item has a row only if its tag is gone too`, t => {
  for (const tagged of [true, false]) {
    const { ann, ben } = lamp(t, format, tagged);
    drop(ben, "tags", item(ben));
    const version = Y.encodeSnapshotV2(Y.snapshot(ben.ydoc));
    written(ben.commands.undo());
    meet(ann, ben);
    set(ann, "tags", item(ann), { name: "Lantern" });
    const { update } = prepareNativeHistoryRestore(ben.encodeState(), version);
    assert.ok(update);
    receive(ann, update);
    assert.deepEqual(itemNames(ann), tagged ? ["Lantern"] : []);
    assert.equal(ann.offlineNotice("restored").length, Number(!tagged));
  }
});

const DOUBLES = [
  { name: "item", add: (session: Session) => { written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Mug", cat: "prop" } })); },
    find: (session: Session) => session.document().productionTags.find(tag => tag?.name === "Mug"), collection: "tags" },
  { name: "shot", add: (session: Session) => { written(session.commands.closeBroll("A")); },
    find: (session: Session) => session.document().brollShots.find(entry => entry.name === "Mug"), collection: "shots" }
] as const;

for (const format of FORMATS) for (const { name, add, find, collection } of DOUBLES) test(`${format}: one ${name} stored as two records is one row, and none while a record holds the words`, t => {
  const id = (session: Session) => { const found = find(session)?.id; assert.ok(found); return found; };
  function twice() {
    const { ann, ben } = people(t, format);
    if (name === "shot") {
      written(ben.commands.typeText(anchor(ben, 0, 0, "A", "visual"), "B-roll: Mug", {}));
      meet(ann, ben);
    }
    add(ann);
    add(ben);
    const copies = [ann, ben].map((session, at) => {
      const copy = open(session.encodeState(), 50 + at);
      t.after(copy.close);
      return copy;
    });
    meet(ann, ben);
    assert.equal([...ann.ydoc.getMap<Y.Map<unknown>>(collection).values()].filter(entry => entry.get(nativeFieldKey("name")) === encodeNativeValue("Mug")).length, 2);
    ann.pendingEdits?.clearThrough(ann.pendingEdits.confirmationPoint());
    set(ann, collection, id(ann), { notes: "Ann's words" });
    return { ann, ben, copies };
  }
  {
    const { ann, ben } = twice();
    drop(ben, collection, id(ben));
    meet(ann, ben);
    assert.equal(find(ann), undefined);
    assert.deepEqual(told(ann), [{ record: name, field: "notes", text: "Ann's words" }]);
  }
  for (const holder of [0, 1]) {
    const { ann, copies } = twice(), copy = copies[holder];
    assert.ok(copy);
    drop(copy, collection, id(copy));
    meet(ann, copy);
    const lives = JSON.stringify(ann.document()).includes("Ann's words");
    assert.equal(find(ann)?.notes, lives ? "Ann's words" : undefined);
    assert.equal(lives, true);
    assert.deepEqual(told(ann), []);
  }
});

test("a record Ann deleted and brought back still has her words, and one she put back as it was has none", t => {
  for (const loss of [HEADING, COMMENT, ITEM_NOTES]) for (const edited of [true, false]) {
    const { ann, ben } = people(t);
    // why: both copies write the same removal mark, and the higher client number wins, so Ben's deletion must
    ben.ydoc.clientID = 99;
    if (edited) loss.write(ann, "Ann's words");
    loss.remove(ann);
    written(ann.commands.undo());
    loss.remove(ben);
    meet(ann, ben);
    assert.deepEqual(told(ann), edited ? [row(loss, "Ann's words")] : []);
  }
});

test("a heading that shares its beat with another writer's heading was not removed", t => {
  const { ann, ben } = people(t);
  const add = (session: Session, id: string) => { written(session.commands.createHeading(anchor(session, 0, 0, "C"), id, "Scene " + id)); };
  add(ann, "H4");
  add(ben, "H5");
  meet(ann, ben);
  meet(ben, ann);
  assert.equal((ann.document().sections as unknown[]).length, 4);
  assert.deepEqual([...told(ann), ...told(ben)], []);
});

test("words undone offline, and edits that leave the text alone, are not listed", t => {
  const { ann, ben } = people(t);
  COMMENT.write(ann, "Ann's words");
  written(ann.commands.undo());
  written(ann.commands.resolveComment({ comment: comment(ann) }, { by: "Ann", at: AT }));
  written(ann.commands.changeRegistry({ kind: "set", collection: "tags", ids: [item(ann)], fields: { status: "sourcing" } }));
  removeComment(ben);
  removeItem(ben);
  meet(ann, ben);
  assert.deepEqual(told(ann), []);
});

test("only words after the last confirmed edit count as unsent, also across a restart", t => {
  for (const later of ["Sent words", "Later words"]) for (const restart of [false, true]) {
    const { ann, ben } = people(t);
    ITEM_NOTES.write(ann, "Sent words");
    const sent = ann.pendingEdits?.confirmationPoint();
    assert.equal(sent, 1);
    meet(ann, ben);
    ITEM_NOTES.write(ann, "On the way");
    ITEM_NOTES.write(ann, later);
    const current = restart ? reopen(t, ann, 33) : ann;
    current.pendingEdits?.clearThrough(sent);
    assert.equal(current.pendingEdits?.hasPendingThrough(sent), false);
    assert.equal(current.pendingEdits?.hasPending(), true);
    removeItem(ben);
    meet(current, ben);
    assert.deepEqual(told(current), later === "Sent words" ? [] : [row(ITEM_NOTES, later)]);
  }
});

test("typing in a beat adds no words, and the beat rows are the same beside them", t => {
  const { ann, ben } = people(t);
  written(ann.commands.typeText(anchor(ann, 5, 5, "D"), " typed", {}));
  assert.equal(Object.hasOwn(journalOf(ann), "words"), false);
  const { entries, orders } = journalOf(ann);
  ITEM_NOTES.write(ann, "Ann's words");
  const data = journalOf(ann);
  assert.deepEqual(data.entries, entries);
  assert.deepEqual(data.orders, orders);
  assert.equal(data.words?.length, 1);
  written(ben.commands.removeRows(["D"]));
  removeItem(ben);
  meet(ann, ben);
  const notice = ann.offlineNotice("returning");
  assert.deepEqual(notice.map(clash => clash.mine?.narration.map(run => run.text).join("") ?? clash.words?.text), ["delta typed", "Ann's words"]);
});

test("a journal saved without words still opens, and one with an unreadable word entry keeps the rest", t => {
  const { ann, ben } = people(t);
  written(ann.commands.typeText(anchor(ann, 5, 5, "D"), " typed", {}));
  const bytes = encodeNativePendingEdits(journalOf(ann));
  assert.ok(!new TextDecoder().decode(bytes).includes("\"words\""));
  const old = open(ann.encodeState(), 33, decodeNativePendingEdits(bytes));
  t.after(old.close);
  ITEM_NOTES.write(old, "Ann's words");
  written(ben.commands.removeRows(["D"]));
  removeItem(ben);
  meet(old, ben);
  const data = journalOf(old), words = only(data.words);
  assert.deepEqual(told(old), ["D", row(ITEM_NOTES, "Ann's words")]);
  for (const damaged of [{ ...words, id: "tags" }, { ...words, id: JSON.stringify(["unknown", "x", "name"]) }, { ...words, after: 1 as unknown as string }, { ...words, last: -1 }]) {
    const kept = decodeNativePendingEdits(encodeNativePendingEdits({ ...data, words: [damaged, words] }));
    assert.deepEqual(kept, data);
    const beats = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "words"));
    assert.deepEqual(decodeNativePendingEdits(encodeNativePendingEdits({ ...data, words: [damaged] })), beats);
    const reopened = open(old.encodeState(), 34, kept);
    assert.deepEqual(told(reopened), ["D", row(ITEM_NOTES, "Ann's words")]);
    reopened.close();
  }
});

for (const restart of [false, true]) test(`the relay tells Ann about lost words ${restart ? "when she opens the script again" : "in the same tab"}`,
  { timeout: 20_000 }, async t => {
    const seeded = open(START, 11);
    addRecords(seeded);
    const state = seeded.encodeState();
    seeded.close();
    const { signals, url, bridge } = await openRelayFixture(t, { onLoadDocument: () => Promise.resolve(state) });
    const link = bridge(), address = await link.listen(), { store } = fixture(), scope = "deployment/offline-words";
    const options = { ...OPTIONS, noticeJournal: true as const };
    const notices: ReturnType<typeof told>[] = [];
    function join(session: Session, to: string, reopen?: Parameters<typeof openFormat4Relay>[1]["reopen"], onSynced?: () => void) {
      session.subscribe(() => signals.notify());
      const relay = openFormat4Relay(session, { url: to, name: "relay-script", token: "test-token", sessionOptions: options, ...reopen && { reopen },
        onEvent(event) {
          if (event.kind === "synced") {
            onSynced?.();
            relay.releaseOfflineGate();
          }
          signals.notify();
        } });
      t.after(relay.close);
      return relay;
    }
    const settled = (relay: ReturnType<typeof join>) => signals.until(() =>
      relay.status().firstSyncDone && relay.status().connected && relay.status().pendingChangeCount === 0 || undefined);
    const ben = open(state, 12), benRelay = join(ben, url);
    await settled(benRelay);
    async function openAnn() {
      const copy = await store.open(scope, options);
      assert.equal(copy.kind, "opened");
      if (!copy.restored) assert.ok(copy.seed(state));
      const { session } = copy;
      return { copy, session, connect: () => join(session, address, copy.reopen, () => notices.push(told(session))) };
    }
    let ann = await openAnn();
    let relay = ann.connect();
    await settled(relay);
    ITEM_NOTES.write(ann.session, "Confirmed words");
    await signals.until(() => ann.session.pendingEdits?.hasPending() === false || undefined);
    let offline = true;
    link.configure = connection => { if (offline) queueMicrotask(() => connection.cut()); };
    for (const connection of link.links) connection.cut();
    await signals.until(() => !relay.status().connected || undefined);
    HEADING.write(ann.session, "Ann's words");
    if (restart) {
      relay.close();
      assert.equal((await ann.copy.flush()).kind, "stored");
      ann.session.close();
      await ann.copy.closed;
    }
    removeHeading(ben);
    removeItem(ben);
    await settled(benRelay);
    notices.length = 0;
    offline = false;
    if (restart) {
      ann = await openAnn();
      relay = ann.connect();
    } else relay.reconnectWithToken("test-token");
    await signals.until(() => notices.length > 0 && ann.session.pendingEdits?.hasPending() === false || undefined);
    assert.deepEqual(notices[0], [row(HEADING, "Ann's words")]);
    assert.deepEqual(notices.slice(1).flat(), []);
    relay.close();
    await ann.copy.closed;
  });
