import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, openWithClock, need, type, settle, find, press, redrawn, chosenVersion, eraseTo, shotOf, tagOf, twins, HELD_PLACES, leaveRefused, SHOTS, ITEMS } from "./_open-boxes.mjs";
import { historyPanelControls } from "../bootstrap/wiring/history-panel.ts";
import { openBoxNames, writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { clipboard, notices } from "../bootstrap/wiring/ports/effects.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

let restores = 0xb0;

const withId = made => ({ ...made, docId: "d" + (++restores).toString(16).padStart(32, "0") });

async function restoreFromHistory() {
  document.querySelectorAll("#toast-host .toast").forEach(toast => toast.remove());
  historyPanelControls().openHistoryPanel();
  assert.equal(need("#history-panel").hidden, false, "Version history opens in any case");
  await historyPanelControls().renderHistory();
  return historyPanelControls().restoreSnapshotFromCard(need('#history-panel [data-action="restore-snapshot"]'));
}

const heldNames = () => {
  const made = withId(twins());
  made.rows.push({ id: "r3", audioText: "Seven", visualText: '<span class="broll-key" data-broll-id="b3" contenteditable="false">B-roll:</span> Harbour', status: "todo" });
  return made;
};

const replacing = async engine => engine.shared ? writeOpenBoxes() ? "restored" : "open-box" : restoreFromHistory();

function goBackTo(place, thing) {
  place.show(thing);
  if (!find(place.box(thing))) place.rename(thing);
  assert.equal(need(place.box(thing)).value, thing.typed, "the words are in their box again");
  need(place.box(thing)).focus();
  need(place.box(thing)).select();
}

const HELD_ENDS = [
  ["emptied", place => { goBackTo(place, place.things[0]); eraseTo(""); }],
  ["typed back to the stored name", place => {
    goBackTo(place, place.things[0]);
    const box = document.activeElement, stored = box.defaultValue;
    eraseTo("");
    type(stored);
  }],
  ["left behind by an item deleted here", place => place.remove(place.things[0]), true],
  ["left behind by an item a co-writer deleted", place => { place.peerRemove(place.things[0]); }, true]
];

for (const engine of ENGINES) for (const place of HELD_PLACES) {
  for (const [how, end, removed] of HELD_ENDS) if (engine.shared || !how.includes("co-writer")) {
    test(`a name refused in ${place.name} and ${how} stops no restore, in ${engine.name}`, async t => {
      const opened = await openWithClock(t, engine, heldNames()), [thing] = place.things;
      const offered = t.mock.method(notices, "showAction", () => {});
      if (!engine.shared) await chosenVersion();
      await leaveRefused(place, thing);
      historyPanelControls().openHistoryPanel();
      await settle();
      assert.equal(await replacing(engine), "open-box");
      assert.equal(openBoxNames().length, 1);
      await end(place);
      await redrawn();
      if (removed) assert.equal((place.things === SHOTS ? shotOf : tagOf)(currentDocument(), thing.id), undefined, "the record is gone");
      if (removed && place.list) {
        place.showList();
        assert.equal(need(place.list + " .typed-unsaved-text").value, thing.typed, "the words are at the top of the list");
      }
      assert.equal(await replacing(engine), "restored");
      assert.deepEqual(openBoxNames(), []);
      if (!removed) return;
      const told = [...opened.show.mock.calls.map(call => call.arguments[0]), ...offered.mock.calls.map(call => call.arguments[0])];
      assert.equal(told.filter(text => /removed, so|item is gone/i.test(text)).length, 1, "one notice says so: " + told.join(" | "));
    });
  }
  test(`two names refused in ${place.name} both wait and can both be reached, in ${engine.name}`, async t => {
    await openWithClock(t, engine, heldNames());
    if (!engine.shared) await chosenVersion();
    for (const thing of place.things) await leaveRefused(place, thing);
    historyPanelControls().openHistoryPanel();
    await settle();
    assert.equal(await replacing(engine), "open-box");
    assert.equal(openBoxNames().length, 2, openBoxNames().join("; "));
    for (const thing of place.things) {
      assert.equal(await replacing(engine), "open-box");
      goBackTo(place, thing);
      press("Escape");
      await settle();
    }
    assert.deepEqual(openBoxNames(), []);
    assert.equal(await replacing(engine), "restored");
  });
}

for (const engine of ENGINES) test(`an item with a refused name that is deleted, put back, refused again and deleted again gives its name both times, in ${engine.name}`, async t => {
  await openWithClock(t, engine, heldNames());
  const offered = t.mock.method(notices, "showAction", () => {}), copied = t.mock.method(clipboard, "copyText", async () => true);
  const [place] = HELD_PLACES, [thing, other] = ITEMS;
  for (const typed of ["Lens", "LENS"]) {
    await leaveRefused(place, { ...thing, typed });
    place.show(other);
    offered.mock.resetCalls();
    copied.mock.resetCalls();
    place.remove(thing);
    await redrawn();
    assert.equal(tagOf(currentDocument(), thing.id), undefined, "the item is gone");
    assert.equal(writeOpenBoxes(), true);
    const told = offered.mock.calls.filter(call => /item is gone/.test(call.arguments[0]));
    assert.equal(told.length, 1, typed);
    told[0].arguments[3]();
    assert.deepEqual(copied.mock.calls.map(call => call.arguments[0]), [typed]);
    notifiedUndo.undo();
    await redrawn();
    assert.equal(tagOf(currentDocument(), thing.id)?.name, thing.name, "Undo puts it back");
  }
});
