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
  "a list with nothing left in it": ["Do not go", "<ol><li></li></ol>"]
};

const kept = {
  "a list that holds every word": ["Do go\nStay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list the plain text numbers differently": ["a) Do go\nb) Stay", ITEMS, "1. Do <strong>go</strong><br>2. Stay"],
  "a list when the plain text is a placeholder": ["x", ITEMS, "1. Do <strong>go</strong><br>2. Stay"]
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
  for (const [name, [plain, html]] of Object.entries(lost)) {
    test(`${mode} Writer: ${name} does not hide a lost word`, async t => {
      captureNotices(t);
      await openEditor(t, mode, { schema: 5, title: "Paste", rows: rows() });
      writerControls().openWriter();
      t.after(() => writerControls().closeWriter());
      await settle();
      select({ kind: "beat", rowId: "r1", offset: 0 });
      paste(document.getElementById("writer-doc"), plain, html);
      await settle();
      const beats = currentDocument().rows.map(row => row.audioText).filter(text => text !== "Next");
      assert.equal(beats.join("\n").replaceAll("<br>", "\n"), plain);
    });
  }
}
