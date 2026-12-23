import { bootApp, closeApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { forceLeaveSharedSession, nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos, caretAt as flowCaret } from "../core/flow/flow.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { render } from "../features/rows/render.ts";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [{ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 }];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const span = (cat, name, words = name) =>
  `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
const short = html => html
  .replace(/<span class="tag-anchor" data-tag-cat="([^"]*)" data-tag-name="([^"]*)"[^>]*>(.*?)<\/span>/g, "{$1:$2|$3}")
  .replace(/<span class="broll-key"[^>]*>(.*?)<\/span>/g, "[$1]");

async function open(t, mode, initialHtml, productionTags = []) {
  setSoloFormat4Enabled(true);
  documentTransitions().open({ reason: "tag-rename-after-broll-undo", from: { raw: {
    schema: 5, title: "Tag rename after B-roll undo", productionTags,
    sections: [{ id: "H1", name: "Kitchen", firstSceneId: "r0" }],
    rows: [
      { id: "r0", audioText: "First words", visualText: "Wide" },
      { id: "r1", audioText: "Narration", visualText: initialHtml }
    ]
  } } });
  render();
  if (mode === "shared") assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), mode === "shared");
  assert.equal(projectedSession(), true);
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) { window.__sharedTest.leave(); forceLeaveSharedSession(); }
    setSoloFormat4Enabled(null);
  });
}

function cellOf(surface) {
  const cell = document.querySelector({
    "Split Visual": '#rows .cell-editable[data-id="r1"][data-field="visualText"]',
    "Split Audio": '#rows .cell-editable[data-id="r1"][data-field="audioText"]',
    "Writer Visual box": '.wr-flow-visual-text[data-id="r1"]'
  }[surface]);
  assert.ok(cell, surface + " shows the beat");
  return cell;
}

const stored = () => short(currentDocument().rows[1].visualText);
const shownText = surface => cellOf(surface).textContent.replaceAll("\u200b", "");

function peersAgree() {
  const { app, peer } = window.__sharedTest.read();
  assert.deepEqual(app, peer);
}

function place(surface, from, to = from) {
  cellOf(surface).focus();
  setCellSelection(cellOf(surface), from, to);
  document.dispatchEvent(new window.Event("selectionchange"));
}

function caretAt(surface, offset, what) {
  assert.equal(document.activeElement, cellOf(surface), what + ": focus stays in " + surface);
  assert.deepEqual(cellSelection(cellOf(surface)), { from: offset, to: offset }, what + ": caret");
}

function press(key, init = {}) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

async function settled() {
  soloUndo.flush();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function type(text) {
  for (const data of text) {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    assert.equal(node.dispatchEvent(event), false, "the editor takes the letter");
  }
  await settled();
}

function editTag(surface, index, words) {
  const tag = cellOf(surface).querySelectorAll(".tag-anchor")[index];
  tag.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  document.getElementById("tag-edit-action").click();
  assert.equal(tag.getAttribute("contenteditable"), "true", "Edit tag is open");
  if (!words.length) {
    const open = cellOf(surface).querySelector("[data-tag-editing]") ?? tag;
    open.textContent = "";
    open.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    return;
  }
  for (let end = 1; end <= words.length; end++) {
    const open = cellOf(surface).querySelector("[data-tag-editing]") ?? tag;
    open.textContent = words.slice(0, end);
    setCellSelection(open, end);
    open.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words[end - 1] }));
  }
}

async function setupUndoneBroll(surface, cat) {
  place("Split Visual", 0);
  await type("B-roll: drone");
  cellOf("Split Audio").focus();
  await settled();
  assert.equal(currentDocument().brollShots.length, 1);
  press("z", { ctrlKey: true });
  await settled();
  assert.equal(currentDocument().brollShots.length, 0);
  assert.equal(stored(), `B-roll: drone<br>One {${cat}:glow|glow} two and three`);
  if (surface === "Writer Visual box") {
    writerControls().openWriter();
    window.__writerFlowTest.openVisual("r1");
  }
}

for (const mode of ["solo", "shared"]) {
  for (const surface of ["Split Visual", "Writer Visual box"]) {
    for (const cat of ["vfx", "prop"]) {
      test(`${mode}, ${surface}: Edit tag renames ${cat} glow to cup after undoing a B-roll shot`, async t => {
        await open(t, mode, `<br>One ${span(cat, "glow")} two and three`);
        await setupUndoneBroll(surface, cat);
        const keyed = !(mode === "solo" && cat === "prop");
        const prefix = keyed ? "[B-roll:] drone<br>" : "B-roll: drone<br>";
        const tag = words => `{${cat}:${cat === "prop" ? words : "glow"}|${words}}`;
        const lineEnd = prefix === "[B-roll:] drone<br>" ? 15 : 21;
        const glowEnd = lineEnd + 1;

        editTag(surface, 0, "cup");
        document.getElementById("tag-edit-action").click();
        await settled();

        assert.equal(stored(), `${prefix}One ${tag("cup")} two and three`);
        assert.equal(shownText(surface), "B-roll: droneOne cup two and three");
        assert.equal(currentDocument().brollShots.length, keyed ? 1 : 0);
        if (keyed) assert.equal(currentDocument().brollShots[0].name, "drone");
        if (cat === "prop") {
          assert.deepEqual(currentDocument().productionTags.map(item => [item.cat, item.name]), [["prop", "cup"]]);
        }
        caretAt(surface, lineEnd, "after Done");
        if (mode === "shared") peersAgree();

        await type("x");
        assert.equal(stored(), `${prefix}One ${tag("cup")}x two and three`);
        if (mode === "shared") peersAgree();

        press("z", { ctrlKey: true });
        await settled();
        assert.equal(stored(), `${prefix}One ${tag("cup")} two and three`);
        caretAt(surface, lineEnd, "after undoing typed letter");

        press("z", { ctrlKey: true });
        await settled();
        // why: a solo script stores a VFX edit letter by letter, and each letter is an undo step
        if (mode === "solo" && cat === "vfx") {
          assert.equal(stored(), `${prefix}One ${tag("cu")} two and three`);
          press("z", { ctrlKey: true });
          await settled();
          assert.equal(stored(), `${prefix}One ${tag("c")} two and three`);
          press("z", { ctrlKey: true });
          await settled();
        }
        assert.equal(stored(), `${prefix}One ${tag("glow")} two and three`);
        caretAt(surface, glowEnd, "after undoing rename");
        if (mode === "shared") peersAgree();

        if (keyed) {
          press("z", { ctrlKey: true });
          await settled();
          assert.equal(stored(), `B-roll: drone<br>One ${tag("glow")} two and three`);
          assert.equal(currentDocument().brollShots.length, 0);
          if (mode === "shared") peersAgree();

          press("y", { ctrlKey: true });
          await settled();
          assert.equal(stored(), `${prefix}One ${tag("glow")} two and three`);
          assert.equal(currentDocument().brollShots.length, 1);
          assert.equal(currentDocument().brollShots[0].name, "drone");
          if (mode === "shared") peersAgree();
        }

        const redoCount = mode === "solo" && cat === "vfx" ? 3 : 1;
        for (let i = 0; i < redoCount; i++) {
          press("y", { ctrlKey: true });
          await settled();
        }
        assert.equal(stored(), `${prefix}One ${tag("cup")} two and three`);
        if (cat === "prop") {
          assert.deepEqual(currentDocument().productionTags.map(item => [item.cat, item.name]), [["prop", "cup"]]);
        }
        caretAt(surface, lineEnd, "after redoing rename");
        if (mode === "shared") peersAgree();
      });
    }
  }
}

for (const surface of ["Split Visual", "Writer Visual box"]) {
  for (const cat of ["vfx", "prop"]) {
    test(`shared, ${surface}: Edit tag empties a ${cat} tag after undoing a B-roll shot`, async t => {
      await open(t, "shared", `<br>One ${span(cat, "glow")} two and three`);
      await setupUndoneBroll(surface, cat);

      editTag(surface, 0, "");
      document.getElementById("tag-edit-action").click();
      await settled();

      assert.equal(stored(), "[B-roll:] drone<br>One  two and three");
      assert.equal(currentDocument().brollShots.length, 1);
      assert.equal(currentDocument().brollShots[0].name, "drone");
      caretAt(surface, 12, "after emptying");
      peersAgree();

      press("z", { ctrlKey: true });
      await settled();
      assert.equal(stored(), `[B-roll:] drone<br>One {${cat}:glow|glow} two and three`);
      caretAt(surface, 16, "after undoing empty");
      peersAgree();

      press("y", { ctrlKey: true });
      await settled();
      assert.equal(stored(), "[B-roll:] drone<br>One  two and three");
      caretAt(surface, 12, "after redoing empty");
      peersAgree();
    });
  }
}

for (const surface of ["Split Visual", "Writer Visual box"]) {
  test(`shared, ${surface}: typing B-roll in the Writer Visual box, undoing, and renaming a Prop keeps both peers in step`, async t => {
    await open(t, "shared", `<br>One ${span("prop", "glow")} two and three`);
    writerControls().openWriter();
    writerControls().writerFlowControl().place(flowCaret(beatPos("r1", 0)), true);
    window.__writerFlowTest.openVisual("r1");
    place("Writer Visual box", 0);
    await type("B-roll: drone");
    press("Escape");
    await settled();
    assert.equal(currentDocument().brollShots.length, 1);
    press("z", { ctrlKey: true });
    await settled();
    assert.equal(currentDocument().brollShots.length, 0);
    if (surface === "Split Visual") writerControls().closeWriter();
    else window.__writerFlowTest.openVisual("r1");

    editTag(surface, 0, "cup");
    document.getElementById("tag-edit-action").click();
    await settled();

    assert.equal(stored(), "[B-roll:] drone<br>One {prop:cup|cup} two and three");
    assert.equal(currentDocument().brollShots.length, 1);
    assert.equal(currentDocument().brollShots[0].name, "drone");
    assert.deepEqual(currentDocument().productionTags.map(item => [item.cat, item.name]), [["prop", "cup"]]);
    peersAgree();
  });
}

test("shared, Split Visual: Edit tag follows a co-writer's B-roll edit and still settles the shot", async t => {
  await open(t, "shared", `<br>One ${span("prop", "glow")} two and three`);
  await setupUndoneBroll("Split Visual", "prop");
  editTag("Split Visual", 0, "cup");
  window.__sharedTest.nativePeer.type("r1", 13, "s", "visualText");
  await settled();
  document.getElementById("tag-edit-action").click();
  await settled();
  assert.equal(stored(), "[B-roll:] drones<br>One {prop:cup|cup} two and three");
  assert.equal(currentDocument().brollShots.length, 1);
  assert.equal(currentDocument().brollShots[0].name, "drones");
  peersAgree();
});

test("shared, Split Visual: Edit tag works when a line break separates B-roll: and the tag", async t => {
  await open(t, "shared", `<br>${span("vfx", "glow")} two`);
  place("Split Visual", 0);
  await type("B-roll:");
  cellOf("Split Audio").focus();
  await settled();
  assert.equal(currentDocument().brollShots.length, 1);
  press("z", { ctrlKey: true });
  await settled();
  assert.equal(currentDocument().brollShots.length, 0);
  assert.equal(stored(), "B-roll:<br>{vfx:glow|glow} two");

  editTag("Split Visual", 0, "cup");
  document.getElementById("tag-edit-action").click();
  await settled();
  assert.equal(stored(), "[B-roll:] {vfx:glow|cup} two");
  assert.equal(currentDocument().brollShots.length, 1);
  peersAgree();
});

for (const surface of ["Split Visual", "Writer Visual box"]) {
  test(`solo, ${surface}: Edit tag types a letter then empties a live VFX tag after undoing a B-roll shot`, async t => {
    await open(t, "solo", `<br>One ${span("vfx", "glow")} two and three`);
    await setupUndoneBroll(surface, "vfx");

    editTag(surface, 0, "c");
    const openTag = cellOf(surface).querySelector("[data-tag-editing]");
    assert.ok(openTag, "Edit tag stays open after typing the first letter");
    openTag.textContent = "";
    setCellSelection(openTag, 0);
    openTag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    document.getElementById("tag-edit-action").click();
    await settled();

    assert.equal(stored(), "[B-roll:] drone<br>One  two and three");
    assert.equal(currentDocument().brollShots.length, 1);
    assert.equal(currentDocument().brollShots[0].name, "drone");
    caretAt(surface, 12, "after emptying");

    press("z", { ctrlKey: true });
    await settled();
    assert.equal(stored(), "[B-roll:] drone<br>One {vfx:glow|c} two and three");
    caretAt(surface, 13, "after undoing empty");

    press("z", { ctrlKey: true });
    await settled();
    assert.equal(stored(), "[B-roll:] drone<br>One {vfx:glow|glow} two and three");
    caretAt(surface, 16, "after undoing typed letter");

    press("y", { ctrlKey: true });
    await settled();
    assert.equal(stored(), "[B-roll:] drone<br>One {vfx:glow|c} two and three");
    caretAt(surface, 13, "after redoing typed letter");

    press("y", { ctrlKey: true });
    await settled();
    assert.equal(stored(), "[B-roll:] drone<br>One  two and three");
    caretAt(surface, 12, "after redoing empty");
  });
}

test("shared: renameTag rejects a stale occurrence.original even when a pending B-roll line settles", async t => {
  await open(t, "shared", `<br>One ${span("prop", "glow")} two and three`);
  await setupUndoneBroll("Split Visual", "prop");
  const propId = currentDocument().productionTags.find(item => item.cat === "prop" && item.name === "glow").id;
  const staleOriginal = currentDocument().rows[1].visualText.replace("One ", "Zero ");
  const run = nativeEditorRecords().registry.renameTag(propId, "cup", {
    rowId: "r1", field: "visualText", ordinal: 0, offset: 18, original: staleOriginal,
    before: scriptCellOf("glow"), edited: scriptCellOf("cup")
  });
  await settled();
  assert.equal(run.changed, false);
  assert.equal(stored(), "[B-roll:] drone<br>One {prop:glow|glow} two and three");
  assert.equal(currentDocument().brollShots.length, 1);
  assert.deepEqual(currentDocument().productionTags.map(item => [item.cat, item.name]), [["prop", "glow"]]);
  peersAgree();
});

test("shared: keepTagOccurrence rejects a stale occurrence.original even when a pending B-roll line settles", async t => {
  await open(t, "shared", `<br>One ${span("vfx", "glow")} two and three`);
  await setupUndoneBroll("Split Visual", "vfx");
  const staleOriginal = currentDocument().rows[1].visualText.replace("One ", "Zero ");
  const run = nativeEditorRecords().registry.keepTagOccurrence({ cat: "vfx", name: "glow" }, {
    rowId: "r1", field: "visualText", ordinal: 0, offset: 18, original: staleOriginal,
    before: scriptCellOf("glow"), edited: scriptCellOf("cup")
  });
  await settled();
  assert.equal(run.changed, false);
  assert.equal(stored(), "[B-roll:] drone<br>One {vfx:glow|glow} two and three");
  assert.equal(currentDocument().brollShots.length, 1);
  peersAgree();
});

test("solo, Split Visual: editing the second identical VFX tag before a pending B-roll line leaves the first untouched", async t => {
  await open(t, "solo", `${span("vfx", "glow")}, ${span("vfx", "glow")}<br>`);
  place("Split Visual", 11);
  await type("B-roll: drone");
  cellOf("Split Audio").focus();
  await settled();
  assert.equal(currentDocument().brollShots.length, 1);
  press("z", { ctrlKey: true });
  await settled();
  assert.equal(currentDocument().brollShots.length, 0);
  assert.equal(stored(), "{vfx:glow|glow}, {vfx:glow|glow}<br>B-roll: drone");

  editTag("Split Visual", 1, "cup");
  document.getElementById("tag-edit-action").click();
  await settled();

  assert.equal(stored(), "{vfx:glow|glow}, {vfx:glow|cup}<br>[B-roll:] drone");
  assert.equal(currentDocument().brollShots.length, 1);
  assert.equal(currentDocument().brollShots[0].name, "drone");
  caretAt("Split Visual", 9, "after Done");

  for (const words of ["cu", "c", "glow"]) {
    press("z", { ctrlKey: true });
    await settled();
    assert.equal(stored(), `{vfx:glow|glow}, {vfx:glow|${words}}<br>[B-roll:] drone`);
  }
  for (const words of ["c", "cu", "cup"]) {
    press("y", { ctrlKey: true });
    await settled();
    assert.equal(stored(), `{vfx:glow|glow}, {vfx:glow|${words}}<br>[B-roll:] drone`);
  }
  caretAt("Split Visual", 9, "after Redo");
});
