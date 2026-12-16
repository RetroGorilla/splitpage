import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { convertJoinHead } from "../adapters/collab/native/convert-joins.ts";
import { seed } from "../../tests/adapters/collab/native/restore-harness.ts";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { archiveAt } from "../core/document/archive.ts";
import { beatPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
const listenerInventory = trackGlobalListeners();
await bootApp();
after(closeApp);

const WARNING = ["This is not available in a shared session yet.", "warn"];
const KEPT_BOTH = ["Joined the beats and kept both visuals.", "ok"];
const app = () => currentDocument();
const ref = letter => ({ sha256: letter.repeat(64), width: 10, height: 10, mime: "image/png" });
const anchor = (id, text) => '<span class="cmt-anchor" data-cmt="' + id + '">' + text + "</span>";
const broll = id => '<span class="broll-key" data-broll-id="' + id + '" contenteditable="false">B-roll:</span>';
const tag = name => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '" contenteditable="false">' + name + "</span>";
const MUG = "t_1okou1ndmeusp";

const SOURCE = {
  schema: 2, title: "Writer joins", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "Alpha <strong>one</strong>.", visualText: "Wide shot", status: "ready", lengthSeconds: 4,
      imageRef: ref("a"), imageName: "Desk" },
    { id: "r2", audioText: "Beta " + anchor("C1", "two") + ".", visualText: "Close on " + tag("Mug") + "<br>" + broll("b1") + " City",
      status: "shot", imageRef: ref("b"), imageName: "Mug", moreImages: [{ imageRef: ref("c"), name: "Street" }] },
    { id: "r3", audioText: "Gamma <em>three</em>.", visualText: "", status: "todo", paragraphStart: true }
  ],
  comments: [{ id: "C1", author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", rowId: "r2", field: "audioText", anchorId: "C1",
    body: "note", quotedText: "two", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] }],
  people: [{ id: "p1", name: "Ann" }],
  productionTags: [{ id: MUG, cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" }],
  brollShots: [{ id: "b1", name: "City", desc: "", status: "unshot", reshoot: false, notes: "", owner: "p1", audioRef: "", location: "",
    props: [], origin: "script" }]
};

function shape(doc) {
  return structuredClone({
    rows: doc.rows.map(row => {
      const fields = { ...row };
      delete fields.updatedAt;
      delete fields.updatedBy;
      return fields;
    }),
    sections: doc.sections ?? [],
    comments: doc.comments,
    productionTags: doc.productionTags,
    brollShots: doc.brollShots
  });
}

function assertJoined(shared, standalone) {
  assert.deepEqual(standalone.comments.map(comment => comment.rowId), ["r1"]);
  assert.deepEqual(shared, standalone);
}

function send(from, to) {
  assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
}

function written(result) {
  assert.equal(result.kind, "written");
  return result;
}

function keydown(target, key, modifiers = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

const root = () => document.getElementById("writer-doc");
const beat = id => {
  const element = document.querySelector(`#writer-doc .wr-beat[data-id="${id}"]`);
  assert.ok(element, "Writer shows " + id);
  return element;
};

function place(id, offset) {
  root().focus();
  writerControls().writerFlowControl().place({ anchor: beatPos(id, offset), head: beatPos(id, offset) });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function caret() {
  const range = writerControls().writerFlowControl().selection();
  return range && [range.anchor.kind, range.anchor.rowId ?? range.anchor.sceneId, range.anchor.offset, range.head.offset];
}

function menuJoin(id, action) {
  const element = beat(id);
  element.getClientRects = () => [{ top: 0, bottom: 20, left: 0, right: 200 }];
  const measure = window.Range.prototype.getBoundingClientRect;
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 20, left: 10, right: 10 });
  try {
    element.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 10 }));
    element.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 10 }));
  } finally {
    window.Range.prototype.getBoundingClientRect = measure;
  }
  const menu = document.querySelector(".wr-flow-beat-menu");
  assert.equal(menu.hidden, false);
  const item = menu.querySelector(`[data-action="${action}"]`);
  assert.equal(item.disabled, false);
  item.click();
}

function undoKey(redo = false) {
  assert.equal(keydown(root(), redo ? "y" : "z", { ctrlKey: true }), true);
}

const ACTIONS = [
  { name: "Join Back on the second beat", run: () => menuJoin("r2", "back") },
  { name: "Join Next on the first beat", run: () => menuJoin("r1", "next") },
  { name: "Alt+Backspace at the start of the second beat", run: () => { place("r2", 0); keydown(root(), "Backspace", { altKey: true }); } },
  { name: "Alt+Backspace inside the first beat", run: () => { place("r1", 3); keydown(root(), "Backspace", { altKey: true }); } }
];

function history(steps) {
  const state = () => ({ doc: shape(app()), caret: caret() });
  const states = [state()];
  for (const step of steps) { step(); states.push(state()); }
  const undone = [], redone = [];
  steps.forEach(() => { undoKey(); undone.push(state()); });
  steps.forEach(() => { undoKey(true); redone.push(state()); });
  return { states, undone, redone };
}

function select(id, anchor, head) {
  root().focus();
  writerControls().writerFlowControl().place({ anchor: beatPos(id, anchor), head: beatPos(id, head) });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function standalone(source, run) {
  const writer = writerControls();
  writer.closeWriter();
  adoptReplacement(migrateRows(structuredClone(source)));
  writer.openWriter();
  const show = [];
  const actual = notices.show;
  notices.show = (...args) => { show.push(args); };
  try {
    const before = shape(app());
    run();
    return { before, after: shape(app()), caret: caret(), notices: show };
  } finally {
    notices.show = actual;
    writer.closeWriter();
  }
}

async function enter(t, source = SOURCE, upgraded = false) {
  const writer = writerControls();
  writer.closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const show = t.mock.method(notices, "show", () => {});
  let editRefused = false;
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => editRefused ? { allowed: false, reason: "Editing is paused." } : fixture.ports.common.edit()
  }, commandRefused: sharedCommandRefusalNotice(notices) };
  let native;
  const baseline = listenerInventory();
  assert.deepEqual(await enterSharedSession(ports, (script, failed) => {
    const opened = openNativeEditor(ports, script, failed, upgraded ? convertJoinHead(seed(script)).state : seed(script));
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  t.after(() => {
    try {
      assert.deepEqual(fixture.errors, []);
    } finally {
      if (sharedSession() && !leaveRunningSharedSession().ok) {
        forceLeaveSharedSession();
        const allowed = () => ({ allowed: true });
        adoptReplacement(migrateRows({ title: "Standby", rows: [] }),
          createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
      }
      writer.closeWriter();
    }
  });
  const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(peer.close);
  writer.openWriter();
  return { native, peer, writer, baseline, notices: () => show.mock.calls.map(call => call.arguments),
    refuseEdit: () => { editRefused = true; return () => { editRefused = false; }; } };
}

async function agree(f) {
  send(f.peer, f.native);
  send(f.native, f.peer);
  await Promise.resolve();
  assert.deepEqual(f.native.document(), app());
  assert.deepEqual(f.peer.document(), app());
}

function land(f) {
  const snapshot = structuredClone(app());
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.equal(sharedSession(), false);
  assert.deepEqual(app(), migrateRows({ ...snapshot, docId: app().docId }));
  if (document.body.hasAttribute("data-native-caret-unplaced")) {
    beat(app().rows[0].id).dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    assert.equal(document.body.hasAttribute("data-native-caret-unplaced"), false);
  }
  f.writer.closeWriter();
  assert.deepEqual(listenerInventory(), f.baseline);
}

test("a shared comment follows the first visible anchor on import, restore and archive", async t => {
  const source = structuredClone(SOURCE);
  source.rows[0].visualText = anchor("C1", "earlier");
  archiveAt(source, 0);
  const { native } = await enter(t, source);
  const check = (id, field) => {
    const bytes = native.encodeState();
    const opened = openNativeSession({ kind: "state", state: bytes }, { actor: "Reader", sanitize: sanitizeHtml });
    try {
      for (const session of [native, opened]) {
        const [comment] = session.document().comments;
        assert.deepEqual([comment.rowId, comment.field], [id, field]);
      }
      assert.deepEqual(native.encodeState(), bytes);
    } finally { opened.close(); }
  };
  check("r2", "audioText");
  const target = { kind: "editor-beat", id: "r1", field: "beatArchived" };
  written(native.commands.clearField(target));
  check("r1", "visualText");
  written(native.commands.setField(target, true));
  check("r2", "audioText");
});

test("deleting the highlighted words in a joined beat leaves the comment on the visible beat", async t => {
  const { native } = await enter(t);
  menuJoin("r2", "back");
  const range = native.commands.anchorText({ beat: "r2", cell: "narration" }, 5, 8);
  assert.equal(range.kind, "anchored");
  written(native.commands.replaceText(range.range, []));
  const doc = native.document();
  assert.doesNotMatch(doc.rows[0].audioText, /cmt-anchor/);
  assert.equal(doc.comments[0].rowId, "r1");
  const opened = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Reader", sanitize: sanitizeHtml });
  t.after(opened.close);
  assert.deepEqual(opened.document(), doc);
  written(native.commands.undo());
  assert.equal(native.document().comments[0].rowId, "r1");
  written(native.commands.undo());
  assert.equal(native.document().comments[0].rowId, "r2");
});

test("joined Visual comments follow the marked words on both copies and through reopening", async t => {
  const source = structuredClone(SOURCE);
  source.rows[1].visualText = "Close on " + anchor("V", "the mug");
  source.comments.push({ ...source.comments[0], id: "C2", anchorId: "V", field: "visualText", quotedText: "the mug" });
  const f = await enter(t, source);
  const locations = session => session.document().comments.map(c => [c.id, c.rowId, c.field]);
  const original = locations(f.native);
  assert.deepEqual(original, [["C1", "r2", "audioText"], ["C2", "r2", "visualText"]]);
  menuJoin("r2", "back");
  await agree(f);
  const bytes = f.native.encodeState();
  const opened = openNativeSession({ kind: "state", state: bytes }, { actor: "Reader", sanitize: sanitizeHtml });
  t.after(opened.close);
  for (const session of [f.native, f.peer, opened]) {
    assert.deepEqual(locations(session), [["C1", "r1", "audioText"], ["C2", "r1", "visualText"]]);
  }
  assert.deepEqual(f.native.encodeState(), bytes);
  undoKey();
  await agree(f);
  assert.deepEqual(locations(f.native), original);
  undoKey(true);
  await agree(f);
  assert.deepEqual(locations(f.native), locations(opened));
  land(f);
});

for (const action of ACTIONS) {
  test(`Writer: ${action.name} joins as in standalone, keeps both visuals and is one undo step`, async t => {
    const solo = standalone(SOURCE, action.run);
    assert.equal(solo.after.rows.length, 2);
    const f = await enter(t);
    assert.deepEqual(shape(app()), solo.before);
    action.run();
    assertJoined(shape(app()), solo.after);
    assert.deepEqual(f.notices(), solo.notices);
    assert.deepEqual(caret(), solo.caret);
    await agree(f);
    undoKey();
    assert.deepEqual(shape(app()), solo.before);
    await agree(f);
    undoKey(true);
    assertJoined(shape(app()), solo.after);
    assert.deepEqual(caret(), solo.caret);
    await agree(f);
    assert.deepEqual(f.notices(), solo.notices);
    land(f);
    assert.deepEqual(shape(app()), solo.after);
  });
}

test("Writer: Join Back across a scene heading refuses with the standalone notice and writes nothing", async t => {
  const scenes = { ...SOURCE, sections: [{ id: "s1", name: "Two", firstSceneId: "r2" }] };
  const solo = standalone(scenes, () => menuJoin("r2", "back"));
  assert.deepEqual(solo.after, solo.before);
  assert.equal(solo.notices.length, 1);
  const f = await enter(t, scenes);
  const bytes = f.native.encodeState();
  menuJoin("r2", "back");
  assert.deepEqual(shape(app()), solo.before);
  assert.deepEqual(f.native.encodeState(), bytes);
  assert.deepEqual(f.notices().map(([message]) => message), solo.notices.map(([message]) => message));
  land(f);
});

for (const typed of ["r1", "r2"]) {
  test(`Writer: Join Back while a co-writer types in ${typed} keeps both letters on both copies, and undo keeps the co-writer's letter`, async t => {
    const f = await enter(t);
    const at = f.peer.commands.anchorText({ beat: typed, cell: "narration" }, 0);
    assert.equal(at.kind, "anchored");
    written(f.peer.commands.typeText(at.range, "X", {}));
    menuJoin("r2", "back");
    await agree(f);
    assert.equal(app().rows.length, 2);
    assert.equal(app().rows[0].id, "r1");
    assert.match(app().rows[0].audioText, typed === "r1" ? /^XAlpha <strong>one<\/strong>\. Beta / : /^Alpha <strong>one<\/strong>\. XBeta /);
    undoKey();
    await agree(f);
    assert.deepEqual(app().rows.map(row => row.id), ["r1", "r2", "r3"]);
    assert.match(app().rows[typed === "r1" ? 0 : 1].audioText, /^X/);
    assert.deepEqual(f.notices(), [KEPT_BOTH]);
    land(f);
  });
}

for (const [name, join] of [["Alt+Backspace", () => keydown(root(), "Backspace", { altKey: true })], ["Join Next", () => menuJoin("r1", "next")]]) {
  test(`Writer: ${name} right after typing keeps the typed letter in the joined beat, and undo keeps the letter`, async t => {
    const f = await enter(t);
    place("r1", 10);
    keydown(root(), "Z");
    const typed = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
    const range = document.getSelection().getRangeAt(0).cloneRange();
    Object.defineProperty(typed, "getTargetRanges", { value: () => [range] });
    beat("r1").dispatchEvent(typed);
    assert.equal(typed.defaultPrevented, true);
    join();
    assert.equal(app().rows[0].audioText, "Alpha <strong>one</strong>.Z Beta " + anchor("C1", "two") + ".");
    assert.deepEqual(caret(), ["beat", "r1", 12, 12]);
    await agree(f);
    undoKey();
    assert.deepEqual(app().rows.map(row => [row.id, row.audioText.slice(0, 26)]),
      [["r1", "Alpha <strong>one</strong>"], ["r2", "Beta " + anchor("C1", "two").slice(0, 21)], ["r3", "Gamma <em>three</em>."]]);
    assert.match(app().rows[0].audioText, /\.Z$/);
    await agree(f);
    land(f);
  });
}

test("Writer: without edit permission Join Back and Alt+Backspace write nothing", async t => {
  const f = await enter(t);
  const bytes = f.native.encodeState(), before = shape(app());
  const allow = f.refuseEdit();
  menuJoin("r2", "back");
  place("r1", 3);
  keydown(root(), "Backspace", { altKey: true });
  assert.deepEqual(f.native.encodeState(), bytes);
  assert.deepEqual(shape(app()), before);
  allow();
  land(f);
});

test("Writer: Join Back refuses an unseen beat inserted between the two beats, then joins once it is shown", async t => {
  const f = await enter(t);
  const created = written(f.peer.commands.insertAdjacentBeat("r1", "below")).created;
  send(f.peer, f.native);
  menuJoin("r2", "back");
  assert.deepEqual(f.notices(), [WARNING]);
  await agree(f);
  assert.deepEqual(app().rows.map(row => row.id), ["r1", created, "r2", "r3"]);
  menuJoin("r2", "back");
  await agree(f);
  assert.deepEqual(app().rows.map(row => row.id), ["r1", created, "r3"]);
  assert.deepEqual(f.notices(), [WARNING]);
  land(f);
});

const GROUPS = [
  ["", "Charlie"], ["Bravo", ""],
  ["", "Charlie", "Delta"], ["Bravo", "", "Delta"], ["Bravo", "Charlie", ""],
  ["", "Charlie", "Delta", "Echo"], ["Bravo", "", "Delta", "Echo"], ["Bravo", "Charlie", "Delta", ""]
];

for (const texts of GROUPS) {
  test(`Writer: a joined group ${JSON.stringify(texts)} joins into the beat above and takes the beat below as in standalone`, async t => {
    const source = { schema: 2, title: "Groups", paragraphsDecided: true, rows: [
      { id: "a", audioText: "Alpha", visualText: "Wide" },
      ...texts.map((text, at) => ({ id: "g" + (at + 1), audioText: text, visualText: "Shot " + (at + 1) })),
      { id: "z", audioText: "Omega", visualText: "End" }
    ] };
    const steps = [...texts.slice(1).map((_, at) => () => menuJoin("g" + (at + 2), "back")), () => menuJoin("g1", "back"), () => menuJoin("z", "back")];
    let solo;
    const shown = standalone(source, () => { solo = history(steps); });
    assert.deepEqual(solo.states.at(-1).doc.rows.map(row => row.audioText), ["Alpha " + texts.filter(Boolean).join(" ") + " Omega"]);
    const f = await enter(t, source);
    const shared = history(steps);
    assert.deepEqual(shared.states, solo.states);
    assert.deepEqual(shared.undone, solo.undone);
    assert.deepEqual(shared.redone, solo.redone);
    assert.deepEqual(f.notices(), shown.notices);
    await agree(f);
    land(f);
  });
}

const SIMPLE = { schema: 2, title: "Selections", paragraphsDecided: true, rows: [
  { id: "r1", audioText: "Alpha" }, { id: "r2", audioText: "Bravo" }, { id: "r3", audioText: "Gamma" }
] };

for (const [name, join] of [["Join Back", () => menuJoin("r2", "back")], ["Join Next", () => menuJoin("r2", "next")],
  ["Alt+Backspace", () => keydown(root(), "Backspace", { altKey: true })]]) {
  for (const [direction, from, to] of [["forward", 2, 4], ["backward", 4, 2]]) {
    for (const upgraded of [false, true]) test(`Writer: ${name} with a ${direction} selection restores that selection on Undo and the seam on Redo, as in standalone, upgraded=${upgraded}`, async t => {
      const steps = [() => { select("r2", from, to); join(); }];
      let solo;
      standalone(SIMPLE, () => { solo = history(steps); });
      assert.deepEqual(solo.undone[0].caret, ["beat", "r2", from, to]);
      const f = await enter(t, SIMPLE, upgraded);
      const shared = history(steps);
      assert.deepEqual(shared, solo);
      await agree(f);
      land(f);
    });
  }
}
