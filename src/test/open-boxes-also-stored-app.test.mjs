import { test } from "node:test";
import assert from "node:assert/strict";
import { open, openWithClock, need, put, type, headerSays, ctrlS, hook, pressEnter, elsewhere, click, find, redrawn, box, SHARED, FIELDS, nextTurn, saveNow, byX, panelX, shotOf, tagOf, production, peerSet, scriptShotName, PEER_NAMES } from "./_open-boxes.mjs";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, sharedRecoverySession } from "../bootstrap/wiring/session-owner.ts";
import { openBrollPanel } from "../features/broll/panel.ts";

const shotCard = action => () => { openBrollPanel(); productionFootage.open("b1"); if (action) click(`#broll-panel [data-action="${action}"][data-id="b1"]`); };

const leaveBox = () => { elsewhere.focus(); };

const ALSO_STORED = [
  { ...box("the B-roll list Note"), store: text => { peerSet("shots", "b1", { notes: text }); }, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll list location"), store: text => { peerSet("shots", "b1", { location: text }); }, leave: () => { pressEnter(box("the B-roll list location").box); }, close: panelX("broll") },
  { name: "the B-roll list line", box: '#broll-panel .broll-ref-input[data-id="b1"]', show: shotCard("broll-ref-edit"), read: doc => shotOf(doc).audioRef ?? "",
    store: text => { peerSet("shots", "b1", { audioRef: text }); }, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll list name of a shot in the script"), store: scriptShotName, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll side panel shot name"), store: text => { peerSet("shots", "b1", { name: text }); }, leave: leaveBox, close: byX },
  { ...box("the B-roll side panel Notes"), store: text => { peerSet("shots", "b1", { notes: text }); }, leave: leaveBox, close: byX },
  { ...box("the Production item name"), store: text => { peerSet("tags", "t_lens", { name: text }); }, leave: leaveBox, close: panelX("production") },
  { name: "the Production item note", box: '#production-panel .tag-notes-input[data-registry-id="t_mug"]', show: () => { production("prop mug"); },
    read: doc => tagOf(doc, "t_mug").notes, store: text => { peerSet("tags", "t_mug", { notes: text }); }, leave: leaveBox, close: panelX("production") },
  ...FIELDS.filter(field => field.name.includes("File path")).map(field => ({ ...field, store: field.peer, leave: leaveBox, close: byX }))
];

for (const c of ALSO_STORED) for (const refused of [false, true]) for (const [where, go] of [["still in the box", () => {}], ["out of the box", c.leave],
  ["in a closed panel", () => { elsewhere.focus(); c.close(); }]]) if (refused || where !== "in a closed panel") {
  test(`words ${refused ? "a shared script refused from" : "typed in"} ${c.name} that a co-writer stored too are not written over a later change, with the writer ${where}`, async t => {
    const opened = await openWithClock(t, SHARED);
    c.show();
    put(need(c.box));
    const release = refused ? sharedRecoverySession().hold("test-hold") : () => {};
    t.after(release);
    type("Zed");
    const words = need(c.box).value;
    if (refused) {
      ctrlS();
      go();
      await nextTurn();
      assert.equal(unsavedChanges(), true);
      release();
    }
    c.store(words);
    await nextTurn();
    await redrawn();
    if (!refused) { go(); await nextTurn(); }
    assert.equal(unsavedChanges(), false, "the script has the words");
    assert.notEqual(headerSays(), "Unsaved changes");
    assert.equal(find(".typed-unsaved"), null);
    c.store("Red");
    await nextTurn();
    await redrawn();
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), "Red");
    assert.equal(c.read(hook.read().peer), "Red");
  });
}

for (const c of [...PEER_NAMES, ...FIELDS.filter(field => !field.live)]) for (const typed of c.named ? ["", "Zed"] : ["Zed"]) {
  test(`${c.name} ${typed ? "holding words a co-writer stored too" : "that nobody typed in"} never writes over a co-writer's next words`, async t => {
    const opened = await openWithClock(t, SHARED);
    const store = async text => { c.peer(text); await nextTurn(); await redrawn(); };
    await c.show();
    put(need(c.box));
    type(typed);
    if (typed) await store(need(c.box).value);
    await store("Red");
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), "Red");
    assert.equal(c.read(hook.read().peer), "Red");
    if (!c.name.endsWith("Notes")) return;
    for (const shown of document.querySelectorAll('#workspace .broll-sheet-notes-input[data-id="b1"], #workspace .broll-insp-notes')) assert.equal(shown.value, "Red");
  });
}

for (const name of ["the B-roll side panel shot name", "the B-roll side panel new prop"]) {
  test(`words half typed in ${name} are there again when the panel is opened again`, async t => {
    await open(t, SHARED);
    const c = box(name);
    c.show();
    put(need(c.box));
    type("Zed");
    const words = need(c.box).value;
    byX();
    await nextTurn();
    c.show();
    assert.equal(need(c.box).value, words);
  });
}
