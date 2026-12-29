import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle, splitCell, textOf } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { rowSlots, rowVideoLinks } from "../core/document/gallery.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const PAGE = "https://example.com/tides", VIDEO = "https://www.youtube.com/watch?v=abc123";
const link = (text, href = PAGE) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const word = body => `<html xmlns:w="urn:schemas-microsoft-com:office:word"><body><p class=MsoNormal>${body}</p></body></html>`;

function transfer(type, target, data) {
  const store = new Map(Object.entries(data));
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], items: [], types: [...store.keys()], getData: key => store.get(key) ?? "", setData: (key, value) => { store.set(key, value); }
  } });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  return Object.fromEntries(store);
}

for (const mode of ["legacy", "native", "shared"]) {
  const open = (t, over = {}) => openEditor(t, mode, { schema: 5, title: "Paste", rows: [
    { id: "r1", audioText: "Now: ", visualText: "Now: ", ...over }, { id: "r2", audioText: "Next", visualText: "" }
  ] });

  async function paste(plain, html, field = "audioText", id = "r1", from = 5, to = from) {
    const cell = splitCell(id, field);
    cell.focus();
    setCellSelection(cell, from, to);
    transfer("paste", cell, { "text/plain": plain, "text/html": html });
    await settle();
  }

  for (const [label, plain, html, expected] of [
    ["a negation", "Do not notify the owner", "Do <b>notify</b> the owner", "Do not notify the owner"],
    ["a first word", "I will go", "<b>will</b> go", "I will go"],
    ["a repeated word", "Very very cold", "<b>Very</b> cold", "Very very cold"],
    ["a word the page holds only in a script", "Do not go", "Do <script>not</script> <b>go</b>", "Do not go"],
    ["the word order", "Ready set go", "<b>Ready</b> go set", "Ready set go"],
    ["a line", "One two\n\nThree four", "<p>One <b>two</b></p><p>Three</p>", "One two<br><br>Three four"],
    ["a one-word sentence", "No. Let him go.", "<b>Let him go.</b>", "No. Let him go."],
    ["a one-word sentence beside a list", "One\nStop. Let him go.", "<ul><li>One</li></ul><p><b>Let him go.</b></p>", "One<br>Stop. Let him go."],
    ["a one-word sentence in a list", "Stop. Let him go.", "<ul><li><b>Let him go.</b></li></ul>", "Stop. Let him go."],
    ["a number outside a list", "5. Let him go.", "<b>Let him go.</b>", "5. Let him go."],
    ["an address the HTML does not link", `Read <${PAGE}>.`, "<b>Read</b>.", `Read &lt;${link(PAGE)}&gt;.`],
    ["an address whose link does not survive", `Read ${PAGE}`, `<b>Read</b> <a href="${PAGE}"></a>`, `Read ${link(PAGE)}`],
    ["words beside a web link", `Do not read ${PAGE}`, `Do <b>read</b> <a href="${PAGE}">the tides</a>`, `Do not read ${link(PAGE)}`]
  ]) for (const field of ["audioText", "visualText"]) {
    test(`${mode}: a Split paste into ${field} keeps ${label} that only the plain text holds`, async t => {
      await open(t);
      await paste(plain, html, field);
      assert.equal(textOf("r1", field), "Now: " + expected);
    });
  }

  test(`${mode}: the plain words replace the selection, and one Undo brings it back`, async t => {
    await open(t, { audioText: "Now: wait here" });
    await paste("do not go", "do <b>go</b>", "audioText", "r1", 5, 9);
    assert.equal(textOf(), "Now: do not go here");
    if (mode === "legacy") {
      undoOwner().flush();
      undoOwner().undo();
    } else assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await settle();
    assert.equal(textOf(), "Now: wait here");
  });

  for (const [label, plain, html, expected] of [
    ["the full formatted version when each source has unique words", "Do not notify the owner",
      "Do <b>notify</b> the owner before noon today", "Do <strong>notify</strong> the owner before noon today"],
    ["formatting", "Do not go", "Do <b>not</b> go", "Do <strong>not</strong> go"],
    ["a link's title when the plain text is its address", PAGE, `<a href="${PAGE}">Tide tables</a>`, link("Tide tables")],
    ["a link's title when the plain text is Markdown", `Read **the** [tide tables](${PAGE}).`, `Read <b>the</b> <a href="${PAGE}">tide tables</a>.`,
      `Read <strong>the</strong> ${link("tide tables")}.`],
    ["a link whose address the plain text writes after it", `Read the tides <${PAGE}>.`, `Read <a href="${PAGE}"><b>the tides</b></a>.`,
      `Read ${link("<strong>the tides</strong>")}.`],
    ["a list whose plain text numbers it differently", "3. One\n4. Two", "<ol><li><b>One</b></li><li>Two</li></ol>", "<br>1. <strong>One</strong><br>2. Two"],
    ["a list whose plain text writes its bullets as letters", "o One\no Two", "<ul><li><b>One</b></li><li>Two</li></ul>", "<br>• <strong>One</strong><br>• Two"],
    ["its words when the plain text is a placeholder", "x", "before <b>and</b> after", "before <strong>and</strong> after"],
    ["its words when a longer placeholder shares one of them", "the copied item", "Before <b>the</b> storm we wait", "Before <strong>the</strong> storm we wait"],
    ["the script free of Word review notes", "Do go[AS1]\nAsk Ann first", word(`Do <b>go</b><a style='mso-comment-reference:AS_1' href="#_msocom_1">[AS1]</a>`) +
      `<div style='mso-element:comment-list'><p class=MsoCommentText>Ask Ann</p></div>`, "Do <strong>go</strong>"]
  ]) {
    test(`${mode}: a Split paste keeps ${label}`, async t => {
      await open(t);
      await paste(plain, html);
      assert.equal(textOf(), "Now: " + expected);
    });
  }

  test(`${mode}: a picture's description in the plain text does not cost the words their formatting`, async t => {
    captureNotices(t);
    await open(t);
    await paste("One two\n\nHarbour at dusk", '<p>One <b>two</b> <img alt="Harbour at dusk" src="https://example.com/a.jpg"></p>');
    assert.equal(textOf().trim(), "Now: One <strong>two</strong>");
  });

  test(`${mode}: words around a web picture stay when the plain text is a placeholder`, async t => {
    captureNotices(t);
    await open(t);
    await paste("x", 'before <img src="https://example.com/a.jpg"> after');
    assert.match(textOf(), /^Now: before\s+after$/);
  });

  test(`${mode}: missing words beside a web picture still arrive, and the picture is reported`, async t => {
    await open(t);
    // why: an open toast is reused for the same message, so one left by an earlier test would hide this one
    document.querySelectorAll("#toast-host .toast").forEach(toast => { toast.dismiss(); });
    await paste("Do not go", 'Do <b>go</b><img src="https://example.com/a.jpg">');
    assert.equal(textOf(), "Now: Do not go");
    const told = Array.from(document.querySelectorAll("#toast-host .toast:not(.is-leaving)"));
    assert.deepEqual(told.map(toast => /only a link (?:to it )?was copied/.test(toast.textContent)), [true]);
    assert.equal(rowSlots(currentDocument().rows[0]).length, 0);
  });

  for (const [label, plain, html, expected] of [
    ["linked only from the HTML", "Do not see clip", `Do <b>see</b> <a href="${VIDEO}">clip</a>`, "Do not see clip"],
    ["that is the whole plain text", VIDEO, `<a href="${VIDEO}">Tide film</a>`, link("Tide film", VIDEO)],
    ["the HTML does not hold", VIDEO, "<b>Tide film</b>", "<strong>Tide film</strong>"]
  ]) {
    test(`${mode}: a video ${label} reaches the gallery and the words stay`, async t => {
      captureNotices(t);
      await open(t);
      await paste(plain, html);
      assert.equal(textOf(), "Now: " + expected);
      assert.deepEqual(rowVideoLinks(currentDocument().rows[0]).map(item => item.href), [VIDEO]);
    });
  }

  test(`${mode}: a direction and its formatting survive a cut and paste between cells`, async t => {
    await open(t, { audioText: 'Hold <span class="dir">very still</span> <b>now</b>' });
    const source = textOf(), cell = splitCell();
    cell.focus();
    setCellSelection(cell, 0, cell.textContent.length);
    const board = transfer("cut", cell, {});
    await settle();
    assert.equal(textOf(), "");
    await paste(board["text/plain"], board["text/html"], "audioText", "r2", 0, 4);
    assert.equal(textOf("r2"), source);
  });

  test(`${mode}: a cut from Splitpage is read from its own HTML even if the plain text differs`, async t => {
    await open(t);
    await paste("Do not go", '<span data-splitpage-cut="0123abcd">Do <b>go</b></span>');
    assert.equal(textOf(), "Now: Do <strong>go</strong>");
  });
}
