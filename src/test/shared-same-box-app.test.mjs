import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { BROLL_TEXT_MAX } from "../core/document/broll.ts";
import { THUMBNAIL_NOTE_MAX } from "../core/document/packaging.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { openProductionPanel } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settle = async () => { for (let n = 0; n < 12; n++) await new Promise(resolve => setImmediate(resolve)); };
const find = selector => document.querySelector(selector);
const click = selector => { assert.ok(find(selector), selector); find(selector).click(); };
const submit = form => form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
const MINE = "My careful words", THEIRS = "Their careful words";
const SCRIPT = {
  schema: 2, title: "Shared boxes", paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "Hello", visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Rope">Rope</span>' },
    { id: "r2", audioText: "There", visualText: '<span class="broll-key" data-broll-id="bs2" contenteditable="false">B-roll:</span> Dock' }],
  productionTags: [{ id: "t_rope", cat: "prop", name: "Rope", notes: "" }],
  brollShots: [{ id: "bs1", name: "Pier", origin: "list", notes: "" }],
  packaging: {
    thumbnails: [{ id: "th1", imageRef: { mime: "image/png", sha256: "a".repeat(64), width: 1, height: 1 }, name: "Harbour", note: "", favourite: false, layers: {} }],
    titles: [{ id: "ti1", text: "How harbours wake" }], pairs: []
  }
};

function type(selector, text) {
  const box = find(selector);
  assert.ok(box, selector);
  box.focus();
  box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true }));
  box.value = text;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
}

const packaging = () => { showFlowStep("packaging"); };
const sheet = () => { openWorkspace("production", "broll"); };
const inspector = async () => { sheet(); await settle(); openWorkspaceInspector("bs1"); };
const list = open => () => {
  openBrollPanel();
  productionFootage.open("bs1");
  if (open) click('#broll-panel [data-action="' + open + '"][data-id="bs1"]');
};
const scriptedName = () => {
  openBrollPanel();
  productionFootage.open("bs2");
  click('#broll-panel [data-action="broll-menu"][data-id="bs2"]');
  click('#broll-panel [data-action="broll-rename"][data-id="bs2"]');
};
const item = async () => { openWorkspace("production", "prep"); await settle(); openWorkspaceInspector("prop rope"); };
const itemName = async () => { await item(); await settle(); click('#workspace .tag-insp [data-act="rename"]'); };
const listedName = async () => {
  openProductionPanel();
  await settle();
  click('#production-modes [data-group="cat"]');
  await settle();
  if (find('#production-panel [data-action="tag-expand"][aria-expanded="false"]')) click('#production-panel [data-action="tag-expand"]');
  await settle();
  click('#production-panel [data-action="tag-rename"]');
};
const inspectorName = async () => { await inspector(); await settle(); click('#workspace .broll-insp [data-act="rename"]'); };

const shot = (field, value) => () => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { [field]: value } });
const scripted = value => () => {
  hook.nativePeer.delete("r2", 2, 6, "visualText");
  return hook.nativePeer.type("r2", 2, value, "visualText");
};
const shotOf = doc => doc.brollShots.find(item => item.id === "bs1");
const rope = value => () => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_rope"], fields: { name: value } });
const pack = (kind, id, key) => value => () => hook.nativePeer.packaging({ kind, id, [key]: value });

const leave = box => { box.blur(); };
const enterForm = box => { submit(box.closest("form")); };
const enterKey = box => { box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };

const ONE_LINE = [
  ["Packaging title", packaging, '#workspace .pk-title-text', pack("editTitle", "ti1", "text"), doc => doc.packaging.titles[0].text, leave],
  ["thumbnail name", packaging, '#workspace .pk-tile-name', pack("renameThumbnail", "th1", "name"), doc => doc.packaging.thumbnails[0].name, leave],
  ["shot name in the side panel", inspectorName, '#workspace .broll-insp-rename-input', value => shot("name", value), doc => shotOf(doc).name, enterForm],
  ["shot location", list("broll-loc-edit"), '#broll-panel .broll-loc-input[data-id="bs1"]', value => shot("location", value), doc => shotOf(doc).location, leave],
  ["item name in the side panel", itemName, '#workspace .tag-insp [data-field="rename"]', rope, doc => doc.productionTags[0].name, enterForm],
  ["item name in the Production panel", listedName, '#production-panel .tag-rename-input', rope, doc => doc.productionTags[0].name, enterKey]
];

const NOTES = [
  ["thumbnail note", packaging, '#workspace .pk-tile-note', pack("thumbnailNote", "th1", "note"), doc => doc.packaging.thumbnails[0].note],
  ["shot note in the B-roll sheet", sheet, '#workspace .broll-sheet-notes-input[data-id="bs1"]', value => shot("notes", value), doc => shotOf(doc).notes],
  ["shot note in the side panel", inspector, '#workspace .broll-insp-notes', value => shot("notes", value), doc => shotOf(doc).notes],
  ["shot note in the B-roll list", list(), '#broll-panel .broll-notes-input[data-id="bs1"]', value => shot("notes", value), doc => shotOf(doc).notes],
  ["line a shot cuts against", list("broll-ref-edit"), '#broll-panel .broll-ref-input[data-id="bs1"]', value => shot("audioRef", value), doc => shotOf(doc).audioRef]
];

async function enter(t, show) {
  adoptReplacement(migrateRows(structuredClone(SCRIPT)));
  const shown = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(async () => { closeWorkspace(); showFlowStep("split"); if (sharedSession()) hook.leave(); await settle(); });
  await show();
  await settle();
  return () => shown.mock.calls.map(call => String(call.arguments[0])).filter(text => /co-writer|while you were typing/.test(text));
}

async function typedWhileTheySave(selector, theirs, done) {
  type(selector, MINE);
  await settle();
  assert.equal(theirs().kind, "written");
  await settle();
  done(find(selector));
  await settle();
}

const stored = (read, expected) => {
  const { app, peer } = hook.read();
  assert.equal(read(app), expected);
  assert.equal(read(peer), expected);
};

for (const [what, show, selector, theirs, read, done] of ONE_LINE) {
  test(`a co-writer saves the ${what} while mine is typed: mine is saved, theirs is named, and Undo brings it back`, async t => {
    const said = await enter(t, show);
    await typedWhileTheySave(selector, theirs(THEIRS), done);
    stored(read, MINE);
    assert.deepEqual(said(), ["This changed while you were typing. “" + THEIRS + "” was replaced by yours."]);
    hook.nativePeer.step("undo");
    await settle();
    stored(read, THEIRS);
  });

  test(`leaving the ${what} unchanged keeps a co-writer's newer words`, async t => {
    const said = await enter(t, show);
    const box = find(selector);
    assert.ok(box, selector);
    box.focus();
    assert.equal(theirs(THEIRS)().kind, "written");
    await settle();
    done(find(selector));
    await settle();
    stored(read, THEIRS);
    assert.deepEqual(said(), []);
  });
}

for (const [what, show, selector, theirs, read] of NOTES) {
  test(`a co-writer saves the ${what} while mine is typed: both are kept and said`, async t => {
    const said = await enter(t, show);
    await typedWhileTheySave(selector, theirs(THEIRS), leave);
    stored(read, MINE + "\n\n" + THEIRS);
    assert.deepEqual(said(), ["A co-writer changed this note while you were typing, so both notes were kept."]);
  });
}

test("a co-writer rewrites the words of a shot while its new name is typed: theirs stays, and nothing says it was replaced", async t => {
  const said = await enter(t, scriptedName);
  await typedWhileTheySave('#broll-panel .broll-rename-input[data-id="bs2"]', scripted(THEIRS), enterKey);
  stored(doc => doc.rows[1].visualText.replace(/<[^>]*>/g, "").replace("B-roll: ", ""), THEIRS);
  assert.deepEqual(said(), []);
});

async function namedScene() {
  click("#rows .section-header .section-name");
  type("#rows .section-rename input", "Opening");
  submit(find("#rows .section-rename"));
  await settle();
  click("#rows .section-header .section-name");
}

test("a co-writer renames the scene while its new name is typed: theirs is named", async t => {
  const said = await enter(t, namedScene);
  const id = find("#rows .section-header").dataset.sectionId;
  await typedWhileTheySave("#rows .section-rename input", () => hook.nativePeer.renameHeading(id, THEIRS, "Opening".length), enterForm);
  stored(doc => doc.sections[0].name, MINE);
  assert.deepEqual(said(), ["This changed while you were typing. “" + THEIRS + "” was replaced by yours."]);
});

test("a co-writer sets the beat length while another is typed: theirs is named", async t => {
  const said = await enter(t, () => { click('#rows .row-read[data-id="r1"]'); });
  type("#rows .row-read-input", "1:30");
  assert.equal(hook.nativePeer.field({ kind: "editor-beat", id: "r1", field: "lengthSeconds" }, 45).kind, "written");
  await settle();
  enterKey(find("#rows .row-read-input"));
  await new Promise(resolve => setTimeout(resolve, 50));
  await settle();
  stored(doc => doc.rows[0].lengthSeconds, 90);
  assert.deepEqual(said(), ["This changed while you were typing. “0:45” was replaced by yours."]);
});

const ctrlS = () => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
const KEPT = "A co-writer changed this note while you were typing, so both notes were kept.";
const HELD = [
  ["the B-roll sheet", sheet, '#workspace .broll-sheet-notes-input[data-id="bs1"]', () => { closeWorkspace(); }],
  ["the B-roll list", list(), '#broll-panel .broll-notes-input[data-id="bs1"]', () => { click('#broll-panel [data-action="broll-filter"][data-filter="shot"]'); }]
];
const SAVES = [
  ["Ctrl+S in the box", box => { box.focus(); ctrlS(); }],
  ["clicking in and out", box => { box.focus(); box.blur(); }],
  ["Ctrl+S with the box off screen", null]
];

for (const [where, show, selector, hide] of HELD) {
  for (const [how, save] of SAVES) {
    test(`a note held in ${where} keeps what a co-writer saved meanwhile, written by ${how}`, async t => {
      const said = await enter(t, show);
      assert.equal(shot("notes", "Blue")().kind, "written");
      await settle();
      const release = sharedRecoverySession().hold("test-hold");
      t.after(release);
      type(selector, "Mine");
      find(selector).blur();
      await settle();
      release();
      assert.equal(shot("notes", "Theirs")().kind, "written");
      await settle();
      assert.equal(find(selector).value, "Mine");
      if (save) save(find(selector));
      else { hide(); await settle(); assert.equal(find(selector), null); ctrlS(); }
      await settle();
      stored(doc => shotOf(doc).notes, "Mine\n\nTheirs");
      assert.deepEqual(said(), [KEPT]);
    });
  }
}

test("two writers who go on typing in one shot note each keep their current paragraph once", async t => {
  const [, show, selector, theirs, read] = NOTES[1];
  const said = await enter(t, show);
  const rounds = [
    ["Al", "Bo", "Al\n\nBo"],
    ["Alpha\n\nBo", "Al\n\nBob", "Alpha\n\nBob"],
    ["Alpha one\n\nBob", "Alpha\n\nBob two", "Alpha one\n\nBob two"],
    ["Alpha one more\n\nBob two", "Alpha one\n\nBob two three", "Alpha one more\n\nBob two three"],
    ["Alpha one more end\n\nBob two three", "Alpha one more\n\nBob", "Alpha one more end\n\nBob"]
  ];
  for (const [mine, other, both] of rounds) {
    type(selector, mine);
    await settle();
    assert.equal(theirs(other)().kind, "written");
    await settle();
    find(selector).blur();
    await settle();
    stored(read, both);
  }
  assert.deepEqual(said(), [KEPT]);
});

test("a shot note too long to hold both is refused with nothing lost", async t => {
  const [, show, selector, theirs, read] = NOTES[1];
  await enter(t, show);
  const mine = "m".repeat(BROLL_TEXT_MAX - 2), other = "t".repeat(10);
  type(selector, mine);
  await settle();
  assert.equal(theirs(other)().kind, "written");
  await settle();
  find(selector).blur();
  await settle();
  stored(read, other);
  assert.equal(find(selector).value, mine + "\n\n" + other);
});

const elsewhereAndBack = [
  ["closing and reopening the panel", async () => { click('#workspace [aria-label="Close inspector"]'); await settle(); openWorkspaceInspector("bs1"); }],
  ["looking at another shot", async () => { openWorkspaceInspector("bs2"); await settle(); openWorkspaceInspector("bs1"); }]
];
const WHY_HELD = [
  ["held", "Mine", t => { const release = sharedRecoverySession().hold("test-hold"); t.after(release); return release; }, "Mine\n\nTheirs"],
  ["too long", "m".repeat(BROLL_TEXT_MAX - 2), () => () => {}, "Theirs"]
];

for (const [why, mine, refuse, saved] of WHY_HELD) {
  for (const [how, away] of elsewhereAndBack) {
    test(`a side panel note that is ${why} still shows both notes after ${how}`, async t => {
      const [, show, selector, theirs, read] = NOTES[2];
      await enter(t, show);
      const release = refuse(t);
      type(selector, mine);
      await settle();
      assert.equal(theirs("Theirs")().kind, "written");
      await settle();
      find(selector).blur();
      await settle();
      release();
      await away();
      await settle();
      assert.equal(find(selector).value, mine + "\n\nTheirs");
      find(selector).focus();
      ctrlS();
      await settle();
      stored(read, saved);
      assert.equal(find(selector).value, mine + "\n\nTheirs");
    });
  }
}

const CLOSED = [
  [NOTES[1], () => { closeWorkspace(); }],
  [NOTES[2], () => { click('#workspace [aria-label="Close inspector"]'); closeWorkspace(); }],
  [NOTES[3], () => { click("#broll-close"); }]
];

for (const [[where, show, selector], close] of CLOSED) {
  test(`the whole held ${where} is kept when a co-writer deletes the shot after it is closed`, async t => {
    await enter(t, show);
    assert.equal(shot("notes", "Blue")().kind, "written");
    await settle();
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type(selector, "Blue\nMine");
    find(selector).blur();
    await settle();
    close();
    await settle();
    release();
    assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: ["bs1"] }).kind, "written");
    await settle();
    ctrlS();
    await settle();
    if (show === NOTES[3][1]) openBrollPanel();
    else sheet();
    await settle();
    assert.deepEqual([...new Set([...document.querySelectorAll(".typed-unsaved-text")].map(box => box.value))], ["Blue\nMine"]);
  });
}

async function typedThenSaved(selector, mine, theirs, other) {
  type(selector, mine);
  await settle();
  if (other !== null) {
    assert.equal(theirs(other)().kind, "written");
    await settle();
  }
  find(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
  find(selector).blur();
  await settle();
}

for (const [row, max] of [[NOTES[2], BROLL_TEXT_MAX], [NOTES[0], THUMBNAIL_NOTE_MAX]]) {
  const [what, show, selector, theirs, read] = row;
  test(`a line extended in the ${what} beside a paragraph a co-writer added is there once`, async t => {
    const said = await enter(t, show);
    assert.equal(theirs("My words")().kind, "written");
    await settle();
    await typedThenSaved(selector, "My words now", theirs, "My words\n\nBo");
    stored(read, "My words now\n\nBo");
    assert.deepEqual(said(), []);
  });

  test(`a ${what} too long to hold both follows the co-writer once it is shortened`, async t => {
    await enter(t, show);
    await typedThenSaved(selector, "m".repeat(max - 2), theirs, "Call Sam");
    stored(read, "Call Sam");
    assert.equal(theirs("Call Sam at nine")().kind, "written");
    await settle();
    await typedThenSaved(selector, "Short\n\nCall Sam", theirs, null);
    stored(read, "Short\n\nCall Sam at nine");
  });

  test(`after my part of a too long ${what} is given up, later edits to other lines are merged`, async t => {
    const said = await enter(t, show);
    await typedThenSaved(selector, "m".repeat(max - 2), theirs, "One\nTwo\nThree");
    await typedThenSaved(selector, "One\nTwo\nThree", theirs, null);
    await typedThenSaved(selector, "One\nTwo\nThree!", theirs, "One?\nTwo\nThree");
    stored(read, "One?\nTwo\nThree!");
    assert.ok(!said().includes(KEPT));
  });
}

const unkeyedShot = () => [...document.querySelectorAll('#broll-panel [data-action="broll-expand"]')].map(el => el.dataset.id).find(id => id !== "bs1");
const renamingInList = id => {
  productionFootage.open(id);
  click('#broll-panel [data-action="broll-menu"][data-id="' + id + '"]');
  click('#broll-panel [data-action="broll-rename"][data-id="' + id + '"]');
  return '#broll-panel .broll-rename-input[data-id="' + id + '"]';
};
const renamingInSidePanel = async id => {
  sheet();
  await settle();
  openWorkspaceInspector(id);
  await settle();
  click('#workspace .broll-insp [data-act="rename"]');
  return "#workspace .broll-insp-rename-input";
};
const scriptedShots = () => hook.read().app.rows[1].visualText.replace(/<[^>]*>/g, "");

async function refusedRename(t, where, keyed, rewrite) {
  const script = structuredClone(SCRIPT);
  if (!keyed) script.rows[1].visualText = "B-roll: Dock";
  adoptReplacement(migrateRows(script));
  const shown = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(async () => { closeWorkspace(); if (sharedSession()) hook.leave(); await settle(); });
  openBrollPanel();
  const id = keyed ? "bs2" : unkeyedShot();
  const selector = where === "list" ? renamingInList(id) : await renamingInSidePanel(id);
  await settle();
  type(selector, MINE);
  rewrite(keyed ? 2 : 8);
  await settle();
  await new Promise(resolve => setTimeout(resolve, 250));
  return { selector, said: () => shown.mock.calls.map(call => String(call.arguments[0])), shown };
}

const enterRename = box => { if (box.closest("form")) enterForm(box); else enterKey(box); };
const saveRename = box => { if (box.closest("form")) enterForm(box); else click('#broll-panel [data-action="broll-rename-save"][data-id="' + box.dataset.id + '"]'); };
const REWRITES = [
  ["replaced", at => { hook.nativePeer.delete("r2", at, at + 4, "visualText"); hook.nativePeer.type("r2", at, THEIRS, "visualText"); }, THEIRS],
  ["added to", at => { hook.nativePeer.type("r2", at + 4, " at night", "visualText"); }, "Dock at night"]
];
const AGAIN = [["Enter", enterRename, ""], ["Save", saveRename, ""], ["typing on and Enter", enterRename, " too"]];

const UNLINED = "This shot is no longer in the script, so its name was not changed.";
// why: a typed "B-roll:" line has its shot told apart by its words, so new words leave the old shot without a line
const GONE = [
  ["a keyed shot whose line is taken out", true, () => { hook.nativePeer.delete("r2", 0, 6, "visualText"); }],
  ...REWRITES.map(([how, rewrite]) => ["a typed shot whose words are " + how, false, rewrite])
];

for (const where of ["list", "side panel"]) {
  for (const [how, rewrite, theirs] of REWRITES) {
    for (const [by, save, more] of AGAIN) {
      test(`a keyed shot renamed in the ${where} while its words are ${how}: ${by} after the refusal renames it`, async t => {
        const { selector, said, shown } = await refusedRename(t, where, true, rewrite);
        enterRename(find(selector));
        await settle();
        assert.deepEqual(said(), ["This line changed. Try replacing again."]);
        assert.ok(scriptedShots().includes(theirs), scriptedShots());
        shown.mock.resetCalls();
        if (more) type(selector, MINE + more);
        save(find(selector));
        await settle();
        assert.ok(scriptedShots().endsWith(MINE + more), scriptedShots());
        assert.deepEqual(said(), ["This changed while you were typing. “" + theirs + "” was replaced by yours."]);
      });
    }
  }

  for (const [what, keyed, take] of GONE) {
    test(`${what}, renamed in the ${where}, keeps the name and says why`, async t => {
      const { selector, said, shown } = await refusedRename(t, where, keyed, take);
      const before = scriptedShots();
      for (const save of [enterRename, saveRename]) {
        shown.mock.resetCalls();
        save(find(selector));
        await settle();
        assert.deepEqual(said(), [UNLINED]);
        assert.equal(find(selector).value, MINE);
        assert.equal(scriptedShots(), before);
      }
    });
  }
}

const cellWords = row => hook.read().app.rows.find(item => item.id === row).visualText.replace(/<[^>]*>/g, "");
const joined = () => { assert.equal(hook.nativePeer.join("r2", "r1").kind, "written"); };
const lineAbove = () => { assert.equal(hook.nativePeer.type("r2", 0, "B-roll: Gull\n", "visualText").kind, "written"); };
const MOVED = [
  ["a keyed shot whose beat is joined into the one before", true, joined, "r1"],
  ["a typed shot with another B-roll line added above it", false, lineAbove, "r2"]
];

for (const where of ["list", "side panel"]) {
  for (const [what, keyed, move, row] of MOVED) {
    test(`${what}, renamed in the ${where}, takes the name on the first Enter`, async t => {
      const { selector, said } = await refusedRename(t, where, keyed, move);
      enterRename(find(selector));
      await settle();
      assert.ok(cellWords(row).endsWith(MINE), cellWords(row));
      assert.deepEqual(said(), []);
    });
  }

  test(`a keyed shot joined into the beat before and given new words, renamed in the ${where}: the second Enter names them`, async t => {
    const { selector, said, shown } = await refusedRename(t, where, true, () => {
      joined();
      assert.equal(hook.nativePeer.type("r1", hook.read().peer.rows[0].visualText.replace(/<[^>]*>/g, "").length - "B-roll:".length + 2, " at night", "visualText").kind, "written");
    });
    enterRename(find(selector));
    await settle();
    assert.deepEqual(said(), ["This line changed. Try replacing again."]);
    assert.ok(cellWords("r1").endsWith("Dock at night"), cellWords("r1"));
    shown.mock.resetCalls();
    enterRename(find(selector));
    await settle();
    assert.ok(cellWords("r1").endsWith(MINE), cellWords("r1"));
    assert.deepEqual(said(), ["This changed while you were typing. “Dock at night” was replaced by yours."]);
  });
}

const CELL = '#workspace .broll-sheet-notes-input[data-id="bs1"]', CARD = "#workspace .broll-insp-notes";
const noteOf = doc => shotOf(doc).notes;
const finish = box => { box.dispatchEvent(new window.Event("change", { bubbles: true })); box.blur(); };
const TWO_BOXES = [["the side card", CARD, "the sheet", CELL], ["the sheet", CELL, "the side card", CARD]];
const ENDINGS = [
  ["leaving it", box => { box.focus(); finish(box); }],
  ["Ctrl+S before leaving it", async box => { box.focus(); ctrlS(); await settle(); finish(document.activeElement); }],
  ["Ctrl+S from the first box", async (box, first) => { find(first).focus(); ctrlS(); await settle(); finish(document.activeElement); box.focus(); finish(box); }]
];

function bothBoxesShow(text, unsaved = false) {
  for (const selector of [CELL, CARD]) {
    assert.equal(find(selector).value, text, selector);
    if (unsaved !== null) assert.equal(find(selector).hasAttribute("data-unsaved"), unsaved, selector);
  }
}

for (const [first, from, second, to] of TWO_BOXES) {
  for (const [how, end] of ENDINGS) {
    test(`a shot note too long in ${first} and shortened in ${second} keeps a co-writer's newest words, finished by ${how}`, async t => {
      const said = await enter(t, inspector);
      assert.equal(shot("notes", "Old")().kind, "written");
      await settle();
      type(from, "Old\n" + "m".repeat(1500));
      await settle();
      assert.equal(shot("notes", "Old\n" + "t".repeat(1500))().kind, "written");
      await settle();
      finish(find(from));
      await settle();
      stored(noteOf, "Old\n" + "t".repeat(1500));
      assert.equal(find(to).value, find(from).value);
      assert.equal(shot("notes", "Old\nTheirs newest words")().kind, "written");
      await settle();
      type(to, "Mine short\nTheirs kept");
      await settle();
      assert.equal(find(from).value, "Mine short\nTheirs kept");
      await end(find(to), from);
      await settle();
      const { app, peer } = hook.read(), note = noteOf(app);
      assert.equal(noteOf(peer), note);
      assert.equal(note.split("Theirs newest words").length, 2, note);
      assert.equal(note.split("Mine short").length, 2, note);
      assert.ok(said().includes(KEPT));
      bothBoxesShow(note);
      assert.equal(shot("notes", "Later")().kind, "written");
      await settle();
      ctrlS();
      await settle();
      stored(noteOf, "Later");
      bothBoxesShow("Later");
    });

    for (const [typing, more] of [["without typing", ""], ["after typing on", " more"]]) {
      test(`a shot note refused in ${first} and finished in ${second} ${typing} keeps both writers' words once, by ${how}`, async t => {
        await enter(t, inspector);
        assert.equal(shot("notes", "Old")().kind, "written");
        await settle();
        const release = sharedRecoverySession().hold("test-hold");
        t.after(release);
        type(from, "Old\nMine");
        await settle();
        finish(find(from));
        await settle();
        stored(noteOf, "Old");
        assert.equal(shot("notes", "Old t2")().kind, "written");
        await settle();
        release();
        bothBoxesShow("Old\nMine", null);
        if (more) type(to, "Old\nMine" + more);
        await end(find(to), from);
        await settle();
        stored(noteOf, "Old t2\nMine" + more);
        bothBoxesShow("Old t2\nMine" + more);
        assert.equal(shot("notes", "Later")().kind, "written");
        await settle();
        ctrlS();
        await settle();
        stored(noteOf, "Later");
        bothBoxesShow("Later");
      });
    }
  }
}

for (const [first, from, second, to] of TWO_BOXES) {
  test(`letters typed in ${second} after a refused note in ${first} are the only ones held`, async t => {
    await enter(t, inspector);
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type(from, "Mine");
    finish(find(from));
    await settle();
    type(to, "Mine two");
    finish(find(to));
    await settle();
    bothBoxesShow("Mine two", true);
    release();
    ctrlS();
    await settle();
    stored(noteOf, "Mine two");
    bothBoxesShow("Mine two");
  });
}

const pressEscape = box => { box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); };
const RETURNED = [
  ...TWO_BOXES.map(([first, from, second, to]) => [first, from, "a letter typed in " + second, () => { type(to, "x"); }]),
  ["the side card", CARD, "Escape in the sheet", () => { find(CELL).focus(); pressEscape(find(CELL)); }]
];

for (const [first, from, how, act] of RETURNED) {
  test(`the words of a refused note in ${first} stay in the strip after its shot is deleted, returns and gets ${how}`, async t => {
    await enter(t, inspector);
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type(from, "Mine");
    finish(find(from));
    await settle();
    const strip = () => [...document.querySelectorAll("#workspace .typed-unsaved-text")].map(box => box.value);
    assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: ["bs1"] }).kind, "written");
    await settle();
    assert.deepEqual(strip(), ["Mine"]);
    assert.equal(hook.nativePeer.undoPeer().kind, "written");
    await settle();
    release();
    if (!find(CARD)) { openWorkspaceInspector("bs1"); await settle(); }
    bothBoxesShow("");
    assert.deepEqual(strip(), ["Mine"]);
    act();
    await settle();
    sheet();
    ctrlS();
    await settle();
    assert.deepEqual(strip(), ["Mine"]);
    click('#workspace [data-action="typed-unsaved-dismiss"]');
    await settle();
    assert.deepEqual(strip(), []);
  });
}
