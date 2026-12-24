import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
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
const KEPT = "A co-writer changed this note while you were typing, so both notes were kept.";
const replaced = theirs => "This changed while you were typing. “" + theirs + "” was replaced by yours.";
const SCRIPT = {
  schema: 2, title: "Held item words", paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "Hello", visualText: '<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="Logo">Logo</span>' },
    { id: "r2", audioText: "There", visualText: "Plain" }],
  productionTags: [{ id: "t_logo", cat: "vfx", name: "Logo", notes: "Blue", path: "Blue" },
    { id: "t_rope", cat: "prop", name: "Rope", notes: "Blue", path: "Blue" }]
};

function type(selector, text) {
  const box = find(selector);
  assert.ok(box, selector);
  box.focus();
  box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true }));
  box.value = text;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
}

const item = async () => { openWorkspace("post", "assets"); await settle(); openWorkspaceInspector("vfx logo"); };
const listed = async () => {
  openProductionPanel();
  await settle();
  click('#production-modes [data-group="cat"]');
  await settle();
  const logo = '#production-panel .tag-entity[data-key="vfx logo"] [data-action="tag-expand"][aria-expanded="false"]';
  if (find(logo)) click(logo);
  await settle();
};
const closeSide = () => { click('#workspace [aria-label="Close inspector"]'); closeWorkspace(); };
const closeListed = () => { click("#production-close"); };

const NOTES = { field: "notes", where: [
  ["item Notes in the side panel", item, '#workspace .tag-insp [data-field="notes"]', closeSide],
  ["item Notes in Production", listed, '#production-panel .tag-notes-input', closeListed]
] };
const PATH = { field: "path", where: [["item file path in the side panel", item, '#workspace .tag-insp [data-field="path"]', closeSide]] };

const tag = (doc, id = "t_logo") => doc.productionTags.find(entry => entry.id === id);
const theirs = (field, value, id = "t_logo") => {
  const made = hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { [field]: value } });
  assert.equal(made.kind, "written", field + " " + JSON.stringify(made));
};
const ctrlS = () => (document.activeElement ?? document.body)
  .dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
const stored = (field, expected, id) => {
  const { app, peer } = hook.read();
  assert.equal(tag(app, id)[field], expected);
  assert.equal(tag(peer, id)[field], expected);
};

async function enter(t, show, script = SCRIPT) {
  adoptReplacement(migrateRows(structuredClone(script)));
  const shown = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(async () => { closeWorkspace(); find("#production-close")?.click(); if (sharedSession()) hook.leave(); await settle(); });
  await show();
  await settle();
  return () => shown.mock.calls.map(call => String(call.arguments[0])).filter(text => /co-writer|while you were typing/.test(text));
}

async function held(t, selector, text, meanwhile, id) {
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  type(selector, text);
  await settle();
  find(selector).blur();
  await settle();
  release();
  for (const [field, value] of meanwhile) {
    theirs(field, value, id);
    await settle();
  }
}

const SAVES = [
  ["Ctrl+S in the box", async selector => { find(selector).focus(); ctrlS(); }],
  ["clicking in and out", async selector => { find(selector).focus(); find(selector).blur(); }],
  ["Ctrl+S with the box off screen", async (selector, hide) => { hide(); await settle(); ctrlS(); }]
];

for (const [{ field, where }, both, said] of [[NOTES, "Mine\n\nTheirs", KEPT], [PATH, "Mine", replaced("Theirs")]]) {
  for (const [what, show, selector, hide] of where) {
    for (const [how, save] of SAVES) {
      test(`a co-writer's save is not replaced without a word when held ${what} are written by ${how}`, async t => {
        const notes = await enter(t, show);
        await held(t, selector, "Mine", [[field, "Theirs"]]);
        stored(field, "Theirs");
        await save(selector, hide);
        await settle();
        stored(field, both);
        assert.deepEqual(notes(), [said]);
        find(selector)?.focus();
        find(selector)?.blur();
        await settle();
        stored(field, both);
        hook.nativePeer.step("undo");
        await settle();
        stored(field, "Theirs");
      });
    }
  }
}

const OTHERS = [
  ["saves the same words", ["Mine"], "Mine", [], "Mine", []],
  ["clears the field", [""], "Mine", [], "Mine", []],
  ["only adds a line", ["Blue\nTheirs"], "Mine\nTheirs", [], "Mine", [replaced("Blue Theirs")]],
  ["saves twice", ["One", "Two"], "Mine\n\nTwo", [KEPT], "Mine", [replaced("Two")]]
];

for (const [how, saves, notesAfter, notesSaid, pathAfter, pathSaid] of OTHERS) {
  for (const [{ field, where }, expected, said] of [[NOTES, notesAfter, notesSaid], [PATH, pathAfter, pathSaid]]) {
    const [what, show, selector] = where[0];
    test(`held ${what} are written after a co-writer ${how}`, async t => {
      const notes = await enter(t, show);
      const values = field === "path" ? saves.map(value => value.replace("\n", " ")) : saves;
      await held(t, selector, "Mine", values.map(value => [field, value]));
      find(selector).focus();
      ctrlS();
      await settle();
      stored(field, expected);
      assert.equal(find(selector).value, expected);
      assert.deepEqual(notes(), said);
    });
  }
}

for (const [{ field, where }, expected, said] of [[NOTES, "Mine more\n\nTheirs", KEPT], [PATH, "Mine more", replaced("Theirs")]]) {
  const [what, show, selector] = where[0];
  test(`${what} typed on after a co-writer's save still do not replace it without a word`, async t => {
    const notes = await enter(t, show);
    await held(t, selector, "Mine", [[field, "Theirs"]]);
    type(selector, "Mine more");
    await settle();
    find(selector).blur();
    await settle();
    stored(field, expected);
    assert.deepEqual(notes(), [said]);
  });

  test(`${what} held while the co-writer renames the item go to it without replacing theirs silently`, async t => {
    const notes = await enter(t, show);
    await rope();
    await settle();
    await held(t, selector, "Mine", [[field, "Theirs"], ["name", "Cable"]], "t_rope");
    openWorkspaceInspector("prop cable");
    await settle();
    find(selector).focus();
    ctrlS();
    await settle();
    stored(field, expected.replace(" more", ""), "t_rope");
    assert.deepEqual(notes(), [said]);
  });

  test(`${what} held while the co-writer deletes the item stay in sight`, async t => {
    await enter(t, listed);
    const box = field === "notes" ? "#production-panel .tag-notes-input" : null;
    if (box) await held(t, box, "Mine", []);
    else {
      closeListed();
      await show();
      await settle();
      await held(t, selector, "Mine", []);
      closeSide();
      openProductionPanel();
    }
    assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: ["t_logo"] }).kind, "written");
    await settle();
    assert.ok([...document.querySelectorAll(".typed-unsaved-text")].some(el => el.value === "Mine"));
  });
}

for (const [{ field, where }] of [[NOTES], [PATH]]) {
  const [what, show, selector] = where[0];
  test(`a solo script saves the ${what} as typed and says nothing`, async t => {
    adoptReplacement(migrateRows(structuredClone(SCRIPT)));
    const shown = t.mock.method(notices, "show", () => {});
    t.after(() => { closeWorkspace(); });
    await show();
    await settle();
    type(selector, "Mine");
    await settle();
    find(selector).blur();
    await settle();
    assert.equal(tag(documentReader.current())[field], "Mine");
    assert.deepEqual(shown.mock.calls.filter(call => /co-writer|while you were typing/.test(String(call.arguments[0]))), []);
  });
}

const renamed = doc => tag(doc, "t_rope").name;
const rope = async () => { openWorkspace("production", "prep"); await settle(); openWorkspaceInspector("prop rope"); };
const rope0 = async key => { openWorkspace("production", "prep"); await settle(); openWorkspaceInspector(key); await settle(); };
const rename = async () => { await rope(); await settle(); click('#workspace .tag-insp [data-act="rename"]'); };
const renameListed = async () => { await listed(); const card = '#production-panel .tag-entity[data-key="prop rope"] ';
  if (find(card + '[data-action="tag-expand"][aria-expanded="false"]')) click(card + '[data-action="tag-expand"]');
  await settle();
  click(card + '[data-action="tag-rename"]'); };
const RENAMES = [
  ["item name in the side panel", rename, '#workspace .tag-insp [data-field="rename"]', closeSide],
  ["item name in Production", renameListed, '#production-panel .tag-rename-input', closeListed]
];

for (const [what, show, selector, hide] of RENAMES) {
  for (const [how, away] of [["in the box", null], ["after its panel was closed", hide], ["after its view was left without Enter", () => { closeWorkspace(); click("#production-close"); }]]) {
    test(`a co-writer's rename is named when a held ${what} is written by Ctrl+S ${how}`, async t => {
      const notes = await enter(t, show);
      const release = sharedRecoverySession().hold("test-hold");
      t.after(release);
      type(selector, "Mine");
      if (how.includes("without Enter")) ctrlS();
      else {
        find(selector).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        find(selector).closest("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      }
      await settle();
      release();
      theirs("name", "Theirs", "t_rope");
      await settle();
      if (away) {
        away();
        await settle();
        ctrlS();
        await settle();
      } else {
        find(selector)?.focus();
        ctrlS();
      }
      await settle();
      assert.ok(renamed(hook.read().app) === "Theirs" || notes().includes(replaced("Theirs")),
        "theirs replaced without a word: " + renamed(hook.read().app) + " " + JSON.stringify(notes()));
    });
  }
}

test("held item Notes too long to hold both texts are kept in the box until they are shortened", async t => {
  const [, show, selector] = NOTES.where[0];
  const said = await enter(t, show);
  const mine = "m".repeat(1998);
  await held(t, selector, mine, [["notes", "Theirs"]]);
  find(selector).focus();
  ctrlS();
  await settle();
  stored("notes", "Theirs");
  assert.equal(find(selector).value, mine + "\n\nTheirs");
  type(selector, "Mine\n\nTheirs");
  await settle();
  find(selector).blur();
  await settle();
  stored("notes", "Mine\n\nTheirs");
  assert.deepEqual([...new Set(said())], ["A co-writer’s note and yours are too long together. Shorten the note in the box to save it.", KEPT]);
});

const logo = SCRIPT.rows[0].visualText;
const TWICE = { ...SCRIPT, rows: [SCRIPT.rows[0], { id: "r2", audioText: "There", visualText: logo }] };
const PLACE_BOX = '#workspace .tag-insp [data-field="notes"]';
const place = async () => {
  openWorkspace("post", "vfx");
  await settle();
  click('#workspace tr.srow [data-col="element"]');
  await settle();
};
const ownItem = () => hook.read().app.productionTags.find(entry => entry.id !== "t_logo" && entry.id !== "t_rope")?.id;

for (const own of [true, false]) {
  for (const [how, save] of SAVES) {
    const what = own ? "a VFX place with its own details" : "a VFX place with no details of its own";
    test(`held notes on ${what} show both texts in the box and stay, written by ${how}`, async t => {
      const said = await enter(t, place, TWICE);
      if (own) {
        type(PLACE_BOX, "Blue one");
        await settle();
        find(PLACE_BOX).blur();
        await settle();
        assert.ok(ownItem(), "the place has its own item");
      }
      const id = () => ownItem() ?? "t_logo";
      await held(t, PLACE_BOX, "Mine", [["notes", "Theirs"]], id());
      await save(PLACE_BOX, closeSide);
      await settle();
      assert.ok(ownItem(), "the place has its own item");
      stored("notes", "Mine\n\nTheirs", id());
      if (!find(PLACE_BOX)) await place();
      assert.equal(find(PLACE_BOX).value, "Mine\n\nTheirs");
      for (let n = 0; n < 2; n++) {
        find(PLACE_BOX).focus();
        find(PLACE_BOX).blur();
        await settle();
      }
      stored("notes", "Mine\n\nTheirs", id());
      assert.deepEqual(said(), [KEPT]);
    });
  }
}

async function refusedRename(t, selector) {
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  find(selector).focus();
  ctrlS();
  await settle();
  release();
}

for (const [what, show, selector] of RENAMES) {
  test(`a co-writer's rename is named when the open ${what} box is refused once and then written`, async t => {
    const said = await enter(t, show);
    type(selector, "Mine");
    await settle();
    theirs("name", "Theirs", "t_rope");
    await settle();
    await refusedRename(t, selector);
    find(selector)?.focus();
    ctrlS();
    await settle();
    assert.equal(renamed(hook.read().app), "Mine");
    assert.deepEqual(said(), [replaced("Theirs")]);
  });
}

for (const [how, finish] of [
  ["Enter", box => {
    box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    box.closest("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  }],
  ["Save", box => { box.closest("form").querySelector('button[type="submit"]').click(); }]
]) {
  test(`a held item name in the side panel, reopened after a co-writer's rename, names it when finished by ${how}`, async t => {
    const [, show, selector] = RENAMES[0];
    const said = await enter(t, show);
    type(selector, "Mine");
    await settle();
    await refusedRename(t, selector);
    closeWorkspace();
    await settle();
    theirs("name", "Theirs", "t_rope");
    await settle();
    await rope0("prop theirs");
    assert.equal(find(selector).value, "Mine");
    find(selector).focus();
    finish(find(selector));
    await settle();
    assert.equal(renamed(hook.read().app), "Mine");
    assert.deepEqual(said(), [replaced("Theirs")]);
  });
}

const theirPlace = fields => {
  const made = hook.nativePeer.registry({ kind: "updatePlaces", places: [{ cat: "vfx", name: "Logo", rowId: "r1", field: "visualText", ordinal: 0 }],
    tags: [], fields });
  assert.equal(made.kind, "written", JSON.stringify(made));
};
const notesNow = () => hook.read().app.productionTags.map(entry => entry.notes).sort();
const gone = () => [...document.querySelectorAll(".typed-unsaved-text")].map(el => el.value);

async function holdOnPlace(t, script, row) {
  await enter(t, place, script);
  const shown = t.mock.method(notices, "show", () => {});
  return { said: () => shown.mock.calls.map(call => String(call.arguments[0])), hold: async () => {
    click('#workspace tr.srow:nth-of-type(' + row + ') [data-col="element"]');
    await settle();
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type(PLACE_BOX, "Mine");
    await settle();
    find(PLACE_BOX).blur();
    await settle();
    release();
  } };
}

async function keptAtTheTop(said, expected) {
  assert.deepEqual(notesNow(), expected);
  openProductionPanel();
  await settle();
  assert.ok(gone().includes("Mine"), "the held words can still be read");
  assert.ok(said().some(text => /was removed, so its notes was not saved/.test(text)), said().join(" | "));
  assert.deepEqual(notesNow(), expected);
}

const TWO = first => ({ ...first, rows: [{ id: "r1", audioText: "Hello", visualText: logo + " and " + logo }, first.rows[1]] });

for (const [how, save] of [SAVES[0], SAVES[2]]) {
  test(`held words on a place a co-writer gave its own notes are written to no item by ${how}`, async t => {
    const { said, hold } = await holdOnPlace(t, TWICE, 1);
    await hold();
    theirPlace({ notes: "Theirs" });
    await settle();
    await save(PLACE_BOX, closeSide);
    await settle();
    await keptAtTheTop(said, ["Blue", "Blue", "Theirs"]);
  });

  test(`held words on a second label stay off the item another beat shares, saved by ${how}`, async t => {
    const { said, hold } = await holdOnPlace(t, TWO(TWICE), 2);
    await hold();
    theirPlace({ notes: "First effect" });
    await settle();
    await save(PLACE_BOX, closeSide);
    await settle();
    await keptAtTheTop(said, ["Blue", "Blue", "First effect"]);
  });
}

for (const [what, script, their, expected] of [
  ["its place's notes joined with a co-writer's", TWICE, "Theirs", ["Blue", "Blue", "Mine\n\nTheirs"]],
  ["only its own place's notes on a second label", TWO(TWICE), "First effect", ["Blue", "Blue", "First effect", "Mine"]]
]) {
  test(`clicking in and out of a box still holding words writes ${what}`, async t => {
    const { hold } = await holdOnPlace(t, script, script === TWICE ? 1 : 2);
    await hold();
    theirPlace({ notes: their });
    await settle();
    await SAVES[1][1](PLACE_BOX);
    await settle();
    assert.deepEqual(notesNow(), expected);
  });
}

test("held words on a label a co-writer removed leave the other label's notes alone", async t => {
  await enter(t, place, TWO(TWICE));
  const shown = t.mock.method(notices, "show", () => {});
  const said = () => shown.mock.calls.map(call => String(call.arguments[0]));
  theirPlace({ notes: "First effect" });
  await settle();
  click('#workspace tr.srow:nth-of-type(2) [data-col="element"]');
  await settle();
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  type(PLACE_BOX, "Mine");
  await settle();
  closeSide();
  await settle();
  release();
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r1", cell: "visual" }, 4, 13, "").kind, "written");
  await settle();
  ctrlS();
  await settle();
  await keptAtTheTop(said, ["Blue", "Blue", "First effect"]);
});

for (const [what, show, selector] of RENAMES) {
  test(`a held ${what} that gave way to a co-writer's name says nothing when that name is renamed again`, async t => {
    const said = await enter(t, show);
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type(selector, "Mine");
    find(selector).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    find(selector).closest("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    release();
    theirs("name", "Theirs", "t_rope");
    await settle();
    if (selector.startsWith("#workspace")) {
      openWorkspaceInspector("prop theirs");
      await settle();
      click('#workspace .tag-insp [data-act="rename"]');
    } else if (!find(selector)) click('#production-panel .tag-entity[data-key="prop theirs"] [data-action="tag-rename"]');
    await settle();
    find(selector).value = "Theirs";
    type(selector, "Newer");
    find(selector).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    find(selector)?.closest("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(renamed(hook.read().app), "Newer");
    assert.deepEqual(said(), []);
  });
}
