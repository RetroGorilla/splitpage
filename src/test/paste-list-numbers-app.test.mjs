import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle, splitCell, textOf } from "./_solo-format4.mjs";
import { select } from "./_shared-writer.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

function paste(target, plain, html) {
  const store = new Map([["text/plain", plain], ["text/html", html]]);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], items: [], types: [...store.keys()], getData: key => store.get(key) ?? "", setData() {}
  } });
  target.dispatchEvent(event);
}

const rows = () => [
  { id: "r1", audioText: "", visualText: "" }, { id: "r2", audioText: "Next", visualText: "" }
];

const ITEMS = "<ol><li>Do <b>go</b></li><li>Stay</li></ol>";
const lost = {
  "a numbered list": ["Do not go\nStay", ITEMS],
  "a lettered list": ["Do not go\nStay", ITEMS.replace("<ol>", "<ol type=a>")],
  "a Roman list": ["Do not go\nStay", ITEMS.replace("<ol>", "<ol type=i>")],
  "a list that starts later": ["Do not go\nStay", ITEMS.replace("<ol>", "<ol start=5>")],
  "a paragraph above the same words in a list": ["J. Smith left\n1. Smith left", "<p><b>Smith</b> left</p><ol><li>Smith left</li></ol>"],
  "a list with nothing left in it": ["Do not go", "<ol><li></li></ol>"],
  "an initial in front of a numbered item": ["J. Smith enters\nHe sits", "<ol><li><b>Smith</b> enters</li><li>He sits</li></ol>"],
  "an initial in front of the only item": ["A. Smith enters", "<ol><li><b>Smith</b> enters</li></ol>"],
  "initials in front of every item": ["J. Smith enters\nB. Jones sits", "<ol><li><b>Smith</b> enters</li><li>Jones sits</li></ol>"],
  "a scene number in front of one numbered item": ["12. The road\nHe sits","<ol><li>The <b>road</b></li><li>He sits</li></ol>"],
  "scene numbers in front of bullets": ["12. INT. HOUSE\n13. EXT. ROAD", "<ul><li>INT. <b>HOUSE</b></li><li>EXT. ROAD</li></ul>"],
  "outline scene numbers in front of bullets": ["12.1. INT. HOUSE\n12.2. EXT. ROAD", "<ul><li>INT. <b>HOUSE</b></li><li>EXT. ROAD</li></ul>"]
};

const kept = {
  "a list that holds every word": ["Do go\nStay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list the plain text numbers differently": ["a) Do go\nb) Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list when the plain text is a placeholder": ["x", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "bullets the plain text numbers from 1": ["1. Do go\n2. Stay", ITEMS.replaceAll("ol>", "ul>"), "• Do <strong>go</strong><br>• Stay"],
  "part of a numbered list": ["3. Do go\n4. Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "part of a lettered list": ["B. Do go\nC. Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a lettered list copied from the middle of its first item": ["Smith enters\nB. Jones sits\nC. Brown leaves", "<ol><li><b>Smith</b> enters</li><li>Jones sits</li><li>Brown leaves</li></ol>",
    "1. <strong>Smith</strong> enters<br>2. Jones sits<br>3. Brown leaves"],
  "a Roman list copied from the middle of its first item": ["Do go\nii. Stay\niii. Sit", ITEMS.replace("</ol>", "<li>Sit</li></ol>"), "1. Do <strong>go</strong><br>2. Stay<br>3. Sit"],
  "bullets the plain text letters from B": ["B. Do go\nC. Stay", ITEMS.replaceAll("ol>", "ul>"), "• Do <strong>go</strong><br>• Stay"],
  "a lettered list with a paragraph in it": ["A. Do go\nWait\nB. Stay", "<ol><li>Do <b>go</b></li></ol><p>Wait</p><ol start=2><li>Stay</li></ol>", "1. Do <strong>go</strong><br>Wait<br>2. Stay"],
  "a lettered list with a list inside it": ["A. Do go\n  i. Now\n  ii. Then\nB. Stay", "<ol><li>Do <b>go</b><ol><li>Now</li><li>Then</li></ol></li><li>Stay</li></ol>",
    "1. Do <strong>go</strong><br>1. Now<br>2. Then<br>2. Stay"],
  "two lettered lists in one": ["A. Do go\nB. Stay\nA. Sit\nB. Run", ITEMS.replace("</ol>", "<li>Sit</li><li>Run</li></ol>"), "1. Do <strong>go</strong><br>2. Stay<br>3. Sit<br>4. Run"],
  "a list Markdown numbers 1. throughout": ["1. Do go\n1. Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list copied from the middle of its first item": ["Do go\n2. Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list that counts down": ["2. Do go\n1. Stay", ITEMS.replace("<ol>", "<ol reversed>"), "2. Do <strong>go</strong><br>1. Stay"],
  "an initial beside a word that only the HTML holds": ["J. Do go\nThe road", "<ul><li>Do <b>go</b></li></ul><p>The road ahead</p>", "• Do <strong>go</strong><br>The road ahead"],
  "a list inside a list": ["1. Do go\n  a. Now\n  b. Then\n2. Stay", "<ol><li>Do <b>go</b><ol><li>Now</li><li>Then</li></ol></li><li>Stay</li></ol>",
    "1. Do <strong>go</strong><br>1. Now<br>2. Then<br>2. Stay"]
};

for (const mode of ["legacy", "native", "shared"]) {
  for (const field of ["audioText", "visualText"]) {
    const pasteIntoSplit = async (t, plain, html) => {
      captureNotices(t);
      await openEditor(t, mode, { schema: 5, title: "Paste", rows: rows() });
      const cell = splitCell("r1", field);
      cell.focus();
      setCellSelection(cell, 0, 0);
      paste(cell, plain, html);
      await settle();
      return textOf("r1", field).replace(/^<br>/, "");
    };

    for (const [name, [plain, html]] of Object.entries(lost)) {
      test(`${mode} ${field}: ${name} does not hide a lost word`, async t => {
        assert.equal((await pasteIntoSplit(t, plain, html)).replaceAll("<br>", "\n"), plain);
      });
    }

    for (const [name, [plain, html, expected]] of Object.entries(kept)) {
      test(`${mode} ${field}: ${name} keeps its formatting`, async t => {
        assert.equal(await pasteIntoSplit(t, plain, html), expected);
      });
    }
  }
}

for (const mode of ["native", "shared"]) {
  const pasteIntoWriter = async (t, plain, html) => {
    captureNotices(t);
    await openEditor(t, mode, { schema: 5, title: "Paste", rows: rows() });
    writerControls().openWriter();
    t.after(() => writerControls().closeWriter());
    await settle();
    select({ kind: "beat", rowId: "r1", offset: 0 });
    paste(document.getElementById("writer-doc"), plain, html);
    await settle();
    return currentDocument().rows.map(row => row.audioText).filter(text => text !== "Next").join("\n").replaceAll("<br>", "\n");
  };

  for (const [name, [plain, html]] of Object.entries(lost)) {
    test(`${mode} Writer: ${name} does not hide a lost word`, async t => {
      assert.equal(await pasteIntoWriter(t, plain, html), plain);
    });
  }

  for (const [name, [plain, html, expected]] of Object.entries(kept)) {
    // why: a letter alone can be the writer's own word, and Write never drops one
    if (plain === "x") continue;
    test(`${mode} Writer: ${name} keeps its formatting`, async t => {
      assert.equal(await pasteIntoWriter(t, plain, html), expected.replaceAll("<br>", "\n"));
    });
  }
}
