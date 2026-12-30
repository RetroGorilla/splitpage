import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle, splitCell, textOf } from "./_solo-format4.mjs";
import { select } from "./_shared-writer.mjs";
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

const PICTURE = "https://files.example.com/a/image.png";
const formatted = {
  "a ticked task list": ["- [x] Buy **milk** now\n- [ ] Film the *intro*", "<ul><li><input type=checkbox checked> Buy <b>milk</b> now</li><li><input type=checkbox> Film the <i>intro</i></li></ul>"],
  "a page with a picture": [`Get **milk** now\n\n![image.png](${PICTURE})\n\nThen stop`, `<p>Get <b>milk</b> now</p><img src='${PICTURE}'><p>Then stop</p>`],
  "a list with plus bullets": ["+ Buy **milk** now\n+ Two", "<ul><li>Buy <b>milk</b> now</li><li>Two</li></ul>"],
  "code with a file name": ["```js title=app.js\nrun()\n```\nBuy **milk**", "<pre><code>run()</code></pre><p>Buy <b>milk</b></p>"],
  "an underlined heading": ["Shop\n====\n\nBuy **milk**", "<h1>Shop</h1><p>Buy <b>milk</b></p>"]
};

const lost = {
  "x": ["Mark x here", "<p><b>Mark</b> here</p>"],
  "no": ["There is no time", "<p>There is <b>time</b></p>"],
  "plus": ["Two plus two", "<p><b>Two</b> two</p>"],
  "a cue in brackets": ["Go on\n[laughs]", "<p><b>Go on</b></p>"],
  "a cue in parentheses": ["Go on (beat) now", "<p><b>Go on</b> now</p>"],
  "a file name": ["Open app.js now", "<p><b>Open</b> now</p>"],
  "a leading plus": ["+ two more", "<p><b>two more</b></p>"],
  "a leading dash sentence": ["- never stop\nGo", "<p><b>Go</b></p>"],
  "a leading number": ["5. Let him go.", "<b>Let him go.</b>"],
  "a leading letter": ["A. Let him go.", "<b>Let him go.</b>"]
};

const rows = () => [
  { id: "r1", audioText: "", visualText: "" }, { id: "r2", audioText: "Next", visualText: "" }
];

for (const mode of ["legacy", "native", "shared"]) {
  const pasteIntoSplit = async (t, field, plain, html) => {
    captureNotices(t);
    await openEditor(t, mode, { schema: 5, title: "Paste", rows: rows() });
    const cell = splitCell("r1", field);
    cell.focus();
    setCellSelection(cell, 0, 0);
    paste(cell, plain, html);
    await settle();
    return textOf("r1", field);
  };

  for (const field of ["audioText", "visualText"]) {
    for (const [name, [plain, html]] of Object.entries(formatted)) {
      test(`${mode} ${field}: ${name} pastes with its formatting`, async t => {
        const text = await pasteIntoSplit(t, field, plain, html);
        assert.match(text, /<strong>milk<\/strong>/);
        assert.doesNotMatch(text, /\*\*|```|!\[|\[x\]|====/);
      });
    }

    for (const [name, [plain, html]] of Object.entries(lost)) {
      test(`${mode} ${field}: ${name} that the HTML lacks is kept`, async t => {
        const text = await pasteIntoSplit(t, field, plain, html);
        assert.equal(text.replaceAll("<br>", "\n"), plain);
      });
    }
  }
}

for (const mode of ["native", "shared"]) {
  for (const [name, plain, html, expected] of [
    ["a one-word sentence", "No. Go.", "<b>Go.</b>", "Start: No. Go."],
    ["a leading number", "5. Go.", "<b>Go.</b>", "Start: 5. Go."],
    ["a leading letter", "I. Go.", "<b>Go.</b>", "Start: I. Go."],
    ["no list's numbers", "1. One\n2. Two", "<ol><li><b>One</b></li><li>Two</li></ol>", null]
  ]) {
    test(`${mode} Writer: a paste keeps ${name}`, async t => {
      captureNotices(t);
      await openEditor(t, mode, { schema: 5, title: "Paste", rows: [
        { id: "r1", audioText: "Start: ", visualText: "" }, { id: "r2", audioText: "Next", visualText: "" }
      ] });
      writerControls().openWriter();
      t.after(() => writerControls().closeWriter());
      await settle();
      select({ kind: "beat", rowId: "r1", offset: 7 });
      paste(document.getElementById("writer-doc"), plain, html);
      await settle();
      if (expected) assert.equal(textOf("r1", "audioText"), expected);
      else assert.match(textOf("r1", "audioText"), /<strong>One<\/strong>/);
    });
  }
}
