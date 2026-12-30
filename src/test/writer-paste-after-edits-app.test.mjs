import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, splitCell, typeAt } from "./_solo-format4.mjs";
import { keydown, root, select } from "./_shared-writer.mjs";
import { removeSceneCommand } from "../application/commands/scenes.ts";
import { currentDocument, liveSession, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const point = (rowId, offset) => ({ kind: "beat", rowId, offset });
const key = (id, words) => `<span class="broll-key" data-broll-id="${id}">B-roll:</span> ${words}`;
const rope = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Rope">Rope</span>';
const note = '<span class="cmt-anchor" data-cmt="c1">Third</span>';

const source = (over = {}) => ({
  schema: 5, title: "Paste after an edit", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "First words", visualText: key("bs1", "harbour<br>At dawn") },
    { id: "r2", audioText: "Second words", visualText: "Wide" },
    { id: "r3", audioText: note + " words", visualText: key("bs2", "gulls") + "<br>" + rope },
    { id: "r4", audioText: "Fourth words", visualText: "" },
    { id: "r5", audioText: "Last words", visualText: "" }
  ],
  people: [{ id: "p1", name: "Ann" }],
  productionTags: [{ id: "t1", cat: "prop", name: "Rope", owner: "p1", notes: "Ten metres", status: "have" }],
  brollShots: [
    { id: "bs1", name: "harbour", desc: "At dawn", notes: "Bring the long lens", status: "shot", owner: "p1", origin: "script" },
    { id: "bs2", name: "gulls", desc: "Rope", notes: "From the pier", status: "shot", owner: "p1", origin: "script" }
  ],
  comments: [{ id: "c1", anchorId: "c1", rowId: "r3", field: "audioText", body: "Check this", author: "Ann", createdAt: "2026-01-01T00:00:00.000Z", replies: [] }],
  ...over
});

async function settled() {
  for (let round = 0; round < 3; round++) {
    if (projectedSession()) settleBeforeCapture();
    else undoOwner().flush();
    await new Promise(resolve => setImmediate(resolve));
  }
}

function clipboard(type, board) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], items: [], get types() { return [...board.keys()]; },
    getData: name => board.get(name) ?? "", setData: (name, value) => { board.set(name, value); }
  } });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

const plain = html => html.replace(/<br>/g, "\n").replace(/<[^>]*>/g, "");
const beats = () => currentDocument().rows.map(row => [plain(row.audioText), plain(row.visualText)]);
const rowSaying = words => currentDocument().rows.find(row => plain(row.audioText) === words);

function agreed() {
  if (!sharedSession()) return;
  const { app, peer } = window.__sharedTest.read();
  assert.deepEqual(app, peer);
}

async function open(t, mode, doc = source()) {
  await openEditor(t, mode, doc, { beforeLeave: () => writerControls().closeWriter() });
  writerControls().openWriter();
  await settled();
}

async function undo() {
  keydown("z", { ctrlKey: true });
  await settled();
}

async function cutThenPaste(from, to, at) {
  const board = new Map();
  select(from, to);
  clipboard("cut", board);
  await settled();
  const cut = beats();
  select(at);
  clipboard("paste", board);
  await settled();
  return cut;
}

async function inSplit(run) {
  writerControls().closeWriter();
  await run();
  await settled();
  writerControls().openWriter();
  await settled();
}

const EDITS = {
  "no edit": () => {},
  "joining a beat under a B-roll line": () => { select(point("r2", 0)); keydown("Backspace", { altKey: true }); },
  "splitting a beat with a B-roll line": () => { select(point("r1", 5)); keydown("Enter"); },
  "typing under a B-roll line": () => inSplit(() => typeAt(splitCell("r1", "visualText"), "B-roll: harbour\nAt dawn".length, " or dusk")),
  "typing in a B-roll line's name": () => inSplit(() => typeAt(splitCell("r1", "visualText"), "B-roll: harbour".length, " wall")),
  "moving a beat": () => { select(point("r1", 0)); keydown("ArrowDown", { altKey: true }); }
};

for (const mode of ["legacy", "solo", "shared"]) {
  test(`${mode}: a cut paragraph pastes after a joined beat's Visual lands under a B-roll line`, async t => {
    const told = captureNotices(t);
    await open(t, mode, { schema: 5, title: "Joined", paragraphsDecided: true, rows: [
      { id: "r1", audioText: "One", visualText: "B-roll: harbour" }, { id: "r2", audioText: "Two", visualText: "Wide" },
      { id: "r3", audioText: "Three" }, { id: "r4", audioText: "Four" }, { id: "r5", audioText: "Five" }
    ] });
    select(point("r2", 0));
    keydown("Backspace", { altKey: true });
    await settled();
    assert.deepEqual(beats()[0], ["One Two", "B-roll: harbour\nWide"]);
    await cutThenPaste(point("r3", 0), point("r4", 2), point("r5", 4));
    assert.deepEqual(told.filter(([, tone]) => tone === "warn"), []);
    assert.deepEqual(beats().map(([audio]) => audio), ["One Two", "ur", "Five", "Three", "Fo"]);
    agreed();
  });

  test(`${mode}: a scene cut in Write keeps its name where it is pasted, and the next header's beats join the scene above when it goes`, async t => {
    await open(t, mode, { schema: 5, title: "Scenes", paragraphsDecided: true, rows: [
      { id: "r1", audioText: "One" }, { id: "r2", audioText: "Two" }, { id: "r3", audioText: "Three" }, { id: "r4", audioText: "Four" }
    ], sections: [{ id: "s1", name: "Intro", firstSceneId: "r1" }, { id: "s2", name: "Kitchen", firstSceneId: "r2" }, { id: "s3", name: "Garden", firstSceneId: "r3" }] });
    const scenes = () => (currentDocument().sections ?? []).map(scene => [scene.name, plain(currentDocument().rows.find(row => row.id === scene.firstSceneId).audioText)]);
    const before = [beats(), scenes()];
    await cutThenPaste({ kind: "heading", sceneId: "s2", offset: 0 }, point("r2", 3), point("r4", 4));
    assert.deepEqual(beats().map(([audio]) => audio), ["One", "Three", "Four", "Two"]);
    assert.deepEqual(scenes(), [["Intro", "One"], ["Garden", "Three"], ["Kitchen", "Two"]]);
    assert.equal(liveSession().run(removeSceneCommand("s3")).kind, "applied");
    await settled();
    assert.deepEqual(scenes(), [["Intro", "One"], ["Kitchen", "Two"]]);
    agreed();
    for (let step = 0; step < 3; step++) await undo();
    assert.deepEqual([beats(), scenes()], before);
    agreed();
  });

  for (const [name, edit] of Object.entries(EDITS)) {
    test(`${mode}: whole beats cut in Write paste after ${name}`, async t => {
      const told = captureNotices(t);
      await open(t, mode);
      await edit();
      await settled();
      const before = beats();
      const cut = await cutThenPaste(point("r3", 0), point("r4", 6), point("r5", 4));
      assert.deepEqual(told.filter(([, tone]) => tone === "warn"), []);
      assert.notDeepEqual(beats(), cut, "the paste reached the script");
      const pasted = rowSaying("Third words");
      assert.equal(plain(pasted.visualText), "B-roll: gulls\nRope");
      const doc = currentDocument();
      const shot = doc.brollShots.find(item => pasted.visualText.includes(`"${item.id}"`));
      assert.deepEqual([shot.name, shot.notes, shot.status, shot.owner], ["gulls", "From the pier", "shot", "p1"]);
      assert.deepEqual(doc.productionTags.map(item => [item.name, item.notes, item.status]), [["Rope", "Ten metres", "have"]]);
      assert.deepEqual(doc.comments.map(item => [item.body, item.rowId]), [["Check this", pasted.id]]);
      assert.match(pasted.audioText, new RegExp(`data-cmt="${doc.comments[0].anchorId}"`));
      agreed();
      await undo();
      assert.deepEqual(beats(), cut);
      await undo();
      assert.deepEqual(beats(), before);
      agreed();
    });
  }
}

test("shared: a whole-beat paste keeps what a co-writer changed on a shot, an item and a person meanwhile", async t => {
  const told = captureNotices(t), { nativePeer: peer } = window.__sharedTest;
  await open(t, "shared", wordSource());
  await EDITS["typing under a B-roll line"]();
  const id = (list, name) => currentDocument()[list].find(item => item.name === name).id;
  const changes = [["shots", id("brollShots", "harbour"), { notes: "Use the drone" }], ["tags", id("productionTags", "Boat"), { notes: "Red one" }],
    ["people", id("people", "Cam"), { name: "Camille" }]];
  peer.hold();
  for (const [collection, record, fields] of changes) {
    assert.equal(peer.registry({ kind: "set", collection, ids: [record], fields }).kind, "written");
  }
  await cutThenPaste(point("r3", 0), point("r4", 6), point("r5", 4));
  peer.deliver();
  await settled();
  assert.deepEqual(told.filter(([, tone]) => tone === "warn"), []);
  assert.ok(rowSaying("Third words"));
  const doc = currentDocument();
  for (const [list, record, fields] of changes.map(([collection, ...rest]) => [{ shots: "brollShots", tags: "productionTags", people: "people" }[collection], ...rest])) {
    const found = doc[list].find(item => item.id === record);
    for (const [field, value] of Object.entries(fields)) assert.equal(found[field], value);
  }
  agreed();
});

const boat ='<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Boat">Boat</span>';
const wordSource = () => {
  const doc = source();
  doc.rows[0].audioText = "First " + boat + " words";
  doc.rows[1].visualText = "Wide<br>" + key("bs3", "pier " + boat);
  doc.people.push({ id: "p2", name: "Cam" });
  doc.productionTags.push({ id: "t2", cat: "prop", name: "Boat", owner: "p2", notes: "", status: "needed" });
  doc.brollShots.push({ id: "bs3", name: "pier Boat", desc: "", owner: "p2", origin: "script", props: [{ id: "t2", name: "Boat" }] });
  return doc;
};

function eraseIn(cell, from, to) {
  cell.focus();
  setCellSelection(cell, from, to);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  cell.dispatchEvent(event);
}

const registry = () => nativeEditorRecords().registry;
const visualOf = id => currentDocument().rows.find(row => row.id === id)?.visualText ?? "";
const WALK = {
  join: () => { const at = currentDocument().rows.findIndex(row => row.id === "r2"); if (at > 0 && currentDocument().rows[at - 1].id !== "r3") { select(point("r2", 0)); keydown("Backspace", { altKey: true }); } },
  split: () => { select(point("r1", 3)); keydown("Enter"); },
  move: pick => { select(point("r1", 0)); keydown(pick(2) ? "ArrowDown" : "ArrowUp", { altKey: true }); },
  type: pick => inSplit(() => typeAt(splitCell("r1", "visualText"), 8 + pick(Math.max(1, plain(visualOf("r1")).length - 7)), "x")),
  line: () => inSplit(() => typeAt(splitCell("r1", "visualText"), plain(visualOf("r1")).length, "\nB-roll: waves")),
  erase: pick => inSplit(() => {
    const length = plain(visualOf("r1")).length, from = pick(length);
    eraseIn(splitCell("r1", "visualText"), from, Math.min(length, from + 1 + pick(12)));
  }),
  renameTag: () => { const tag = currentDocument().productionTags.find(item => item.name === "Boat"); if (tag) registry().renameTag(tag.id, "Dinghy"); },
  removeTag: () => { const tag = currentDocument().productionTags.find(item => item.name === "Boat"); if (tag) registry().removeTags([tag.id]); },
  removeShot: () => { registry().removeShot("bs1"); },
  undo
};

for (const mode of ["solo", "shared"]) {
  test(`${mode}: whole beats paste in Write after any run of edits, and leave the other records alone`, async t => {
    for (let seed = 1; seed <= 40; seed++) await t.test("seed " + seed, async t => {
      let state = seed * 7919;
      const pick = limit => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 >>> 0; return (state >>> 8) % limit; };
      const told = captureNotices(t), names = Object.keys(WALK), steps = [];
      await open(t, mode, wordSource());
      for (let count = 1 + pick(4); count > 0; count--) {
        const name = names[pick(names.length)];
        steps.push(name);
        await WALK[name](pick);
        await settled();
      }
      const label = steps.join(", "), rows = currentDocument().rows, at = rows.findIndex(row => row.id === "r3");
      // why: Undo with nothing left to undo closes Write
      if (!writerControls().writerFlowControl()) writerControls().openWriter();
      told.length = 0;
      const board = new Map();
      select(point("r3", 0), point(rows[at + 1].id, 0));
      clipboard("cut", board);
      await settled();
      const cut = beats(), records = structuredClone([currentDocument().people, currentDocument().productionTags, currentDocument().brollShots]);
      select(point("r5", 4));
      clipboard("paste", board);
      await settled();
      assert.deepEqual(told.filter(([, tone]) => tone === "warn"), [], label);
      const pasted = rowSaying("Third words");
      assert.ok(pasted, label);
      const doc = currentDocument(), kept = [doc.people, doc.productionTags, doc.brollShots];
      records.forEach((list, index) => {
        for (const record of list) assert.deepEqual(kept[index].find(item => item.id === record.id), record, label);
      });
      const shot = doc.brollShots.find(item => pasted.visualText.includes(`"${item.id}"`));
      assert.deepEqual([shot?.name, shot?.notes, shot?.status], ["gulls", "From the pier", "shot"], label);
      assert.equal(doc.comments[0].rowId, pasted.id, label);
      agreed();
      await undo();
      assert.deepEqual(beats(), cut, label);
      agreed();
    });
  });
}
