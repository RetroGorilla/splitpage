import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { select } from "./_shared-writer.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { rowSlots } from "../core/document/gallery.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const shared = window.__sharedTest;
const TIDES = "https://example.com/tides";
const link = (text, href = TIDES) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const point = (rowId, offset) => ({ kind: "beat", rowId, offset });
const root = () => document.getElementById("writer-doc");
const flow = () => writerControls().writerFlowControl();

const docsSpan = (text, style = "") => `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;` +
  `font-weight:${style || "400"};font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">${text}</span>`;
const docsParagraph = body => `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${body}</p>`;
const docs = body => `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-5f1c1d2e-7fff-1a2b">${body}</b>`;
const docsLink = text => `<a href="${TIDES}" style="text-decoration:none;">` +
  `${docsSpan(text).replace("color:#000000", "color:#1155cc").replace("text-decoration:none", "text-decoration:underline")}</a>`;
const docsItem = body => `<li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;white-space:pre;" aria-level="1">` +
  `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">${body}</p></li>`;
const word = body => `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15">` +
  `<style><!-- p.MsoNormal {margin:0cm; font-size:11.0pt;} --></style></head><body lang=EN-GB style='tab-interval:36.0pt'><!--StartFragment-->${body}<!--EndFragment--></body></html>`;
const wordItem = (text, place) => `<p class=MsoListParagraphCxSp${place} style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-fareast-font-family:Symbol'>` +
  `<span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`;

const emoji = alt => `<img class="emoji" draggable="false" alt="${alt}" src="https://example.com/emoji.svg">`;

const CLIPBOARDS = {
  "one line from Google Docs": {
    html: docs(docsSpan("Check the ") + docsSpan("tide", "700") + docsSpan(" on ") + docsLink("this page")),
    plain: "Check the tide on this page",
    beats: [`Check the <strong>tide</strong> on ${link("<u>this page</u>")}`]
  },
  "paragraphs from Google Docs": {
    html: docs(docsParagraph(docsSpan("The ") + docsSpan("harbour", "700") + docsSpan(" wakes.")) + "<br>" + docsParagraph(docsSpan("Read ") + docsLink("the tides"))),
    plain: "The harbour wakes.\n\nRead the tides",
    beats: ["The <strong>harbour</strong> wakes.", `Read ${link("<u>the tides</u>")}`]
  },
  "a list from Google Docs": {
    html: docs(`<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${docsItem(docsSpan("Bring ") + docsSpan("rope", "700"))}${docsItem(docsLink("Tides"))}</ul>`),
    plain: "Bring rope\nTides",
    beats: ["• Bring <strong>rope</strong>", `• ${link("<u>Tides</u>")}`]
  },
  "a list with a blank item the plain text leaves out": {
    html: "<ul><li>One</li><li></li><li><b>Two</b></li></ul>",
    plain: "One\n\nTwo",
    beats: ["• One", "• <strong>Two</strong>"]
  },
  "a list with a blank item the plain text has": {
    html: "<ul><li>One</li><li><br></li><li><b>Two</b></li></ul>",
    plain: "• One\n• \n• Two",
    beats: ["• One", "• ", "• <strong>Two</strong>"]
  },
  "a blank list item before a paragraph": {
    html: "<ul><li>One</li><li></li></ul><p>Three <b>four</b></p>",
    plain: "One\n\nThree four",
    beats: ["• One", "Three <strong>four</strong>"]
  },
  "emoji a page draws as pictures": {
    html: `<p>Hello ${emoji("👋")} <b>world</b></p><p><picture>${emoji("👩🏽‍🚀")}</picture> Two ${emoji("❤️")}${emoji("🇩🇰")}</p>`,
    plain: "Hello 👋 world\n\n👩🏽‍🚀 Two ❤️🇩🇰",
    beats: ["Hello 👋 <strong>world</strong>", "👩🏽‍🚀 Two ❤️🇩🇰"]
  },
  "one line with an emoji drawn as a picture": {
    html: `Hello ${emoji("👋")} <b>world</b>`,
    plain: "Hello 👋 world",
    beats: ["Hello 👋 <strong>world</strong>"]
  },
  "paragraphs from Word": {
    html: word(`<p class=MsoNormal>The <b>harbour</b>\r\nwakes.<o:p></o:p></p>\r\n\r\n<p class=MsoNormal>Read <a href="${TIDES}">the tides</a><o:p></o:p></p>`),
    plain: "The harbour wakes.\r\nRead the tides\r\n",
    beats: ["The <strong>harbour</strong> wakes.", `Read ${link("the tides")}`, ""]
  },
  "a list from Word": {
    html: word(wordItem("Bring <b>rope</b>", "First") + "\r\n\r\n" + wordItem("Tides", "Last")),
    plain: "·       Bring rope\r\n·       Tides",
    beats: ["• Bring <strong>rope</strong>", "• Tides"]
  },
  "a web page": {
    html: `<html><body>\r\n<!--StartFragment--><h2 style="color: rgb(0, 0, 0);">Harbour</h2><p style="margin: 0.5em 0px;">The <b>tide</b> and <a href="${TIDES}?utm_source=mail">its table</a></p>` +
      `<ol><li>First</li><li><i>Second</i></li></ol><!--EndFragment-->\r\n</body></html>`,
    plain: "Harbour\n\nThe tide and its table\n\nFirst\nSecond",
    beats: ["Harbour", `The <strong>tide</strong> and ${link("its table")}`, "1. First", "2. <em>Second</em>"]
  },
  "lines the plain text wraps differently": {
    html: "<p>One <b>long line</b> here</p><p>Two</p>",
    plain: "One long\nline here\n\nTwo",
    beats: ["One <strong>long</strong>", "<strong>line</strong> here", "Two"]
  },
  "words the plain text does not have": {
    html: "<p>One <b>two</b></p><p>Three</p>",
    plain: "ONE TWO\n\nTHREE",
    beats: ["One <strong>two</strong>", "Three"]
  },
  "HTML with no plain text": {
    html: "<p>One <b>two</b></p><p>Three</p>",
    plain: "",
    beats: ["One <strong>two</strong>", "Three"]
  },
  "a hostile page": {
    html: `<p onclick="alert(1)">Safe <b onmouseover="alert(1)">bold</b><script>alert(1)</script><iframe src="https://example.com"></iframe></p><p><a href="javascript:alert(1)">bad link</a><style>p{}</style></p>`,
    plain: "Safe bold\n\nbad link",
    beats: ["Safe <strong>bold</strong>", "bad link"]
  }
};

const rows = [
  { id: "r1", audioText: "abcdef", visualText: "Wide", paragraphStart: true },
  { id: "r2", audioText: "ghijkl", visualText: "", paragraphStart: true },
  { id: "r3", audioText: "Last", visualText: "", paragraphStart: true }
];
const source = (over = {}) => ({ schema: 5, title: "Paste", paragraphsDecided: true, rows: structuredClone(rows), ...over });

async function settled() {
  for (let round = 0; round < 3; round++) {
    if (projectedSession()) settleBeforeCapture();
    else undoOwner().flush();
    await new Promise(resolve => setImmediate(resolve));
  }
}

const modes = {
  "solo Format 4": {
    open: async (t, doc) => { openSolo(t, doc); },
    doc: () => currentDocument(),
    synced: () => {}
  },
  "shared": {
    open: async (t, doc) => {
      adoptReplacement(migrateRows(doc));
      assert.deepEqual(await shared.enter(), { ok: true });
      t.after(() => { writerControls().closeWriter(); assert.deepEqual(shared.leave(), { ok: true }); });
    },
    doc: () => shared.read().app,
    synced: () => { assert.deepEqual(shared.read().peer, shared.read().app); }
  }
};

function paste(target, plain, html, extra = {}, files = []) {
  const data = { ...(plain ? { "text/plain": plain } : {}), ...(html ? { "text/html": html } : {}), ...extra };
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  const types = [...Object.keys(data), ...files.length ? ["Files"] : []];
  Object.defineProperty(event, "clipboardData", { value: { files, items: [], types, getData: type => data[type] ?? "" } });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function history(redo = false) {
  root().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "z", ctrlKey: true, shiftKey: redo }));
}

testOnBothEditors("replacing a selection keeps both copies of a line even if the HTML only has one", async t => {
  adoptReplacement(migrateRows(source()));
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
  await settled();
  select(point("r1", 1), point("r1", 5));
  paste(root(), "Wait!\nWait!", "<b>Wait!</b>");
  await settled();
  assert.deepEqual(currentDocument().rows.map(row => row.audioText), ["aWait!", "Wait!f", "ghijkl", "Last"]);
  history();
  await settled();
  assert.deepEqual(currentDocument().rows.map(row => row.audioText), ["abcdef", "ghijkl", "Last"]);
});

for (const [name, mode] of Object.entries(modes)) {
  const beats = () => mode.doc().rows.map(row => row.audioText);
  async function openWriter(t, doc = source()) {
    await mode.open(t, doc);
    writerControls().openWriter();
    await settled();
  }

  for (const [label, { html, plain, beats: expected }] of Object.entries(CLIPBOARDS)) {
    test(`${name}: ${label} keeps its formatting in the Writer, in one undo step`, async t => {
      const doc = source();
      doc.rows[0].audioText = "";
      await openWriter(t, doc);
      select(point("r1", 0));
      paste(root(), plain, html);
      await settled();
      assert.deepEqual(beats(), [...expected, "ghijkl", "Last"]);
      mode.synced();
      history();
      await settled();
      assert.deepEqual(beats(), ["", "ghijkl", "Last"]);
      assert.deepEqual(flow().selection(), { anchor: point("r1", 0), head: point("r1", 0) });
      mode.synced();
      history(true);
      await settled();
      assert.deepEqual(beats(), [...expected, "ghijkl", "Last"]);
      mode.synced();
    });

    test(`${name}: ${label} pasted in Split holds the same words and formatting`, async t => {
      const doc = source();
      doc.rows[0].audioText = "";
      await mode.open(t, doc);
      const cell = splitCell("r1");
      cell.focus();
      setCellSelection(cell, 0);
      paste(cell, plain.replace(/\r\n/g, "\n"), html);
      await settled();
      const lines = beats()[0].split(/(?:<br>)+/);
      if (label.startsWith("lines")) assert.deepEqual(lines, ["One <strong>long line</strong> here", "Two"]);
      else if (label.endsWith("leaves out")) assert.deepEqual(lines, ["• One", "• ", "• <strong>Two</strong>"]);
      else if (label.endsWith("before a paragraph")) assert.deepEqual(lines, ["• One", "• ", "Three <strong>four</strong>"]);
      else assert.deepEqual(lines, expected.filter(Boolean));
    });
  }

  test(`${name}: a formatted paste splits beats where the plain paste does`, async t => {
    for (const { html, plain } of Object.values(CLIPBOARDS).filter(({ plain, beats }) => plain && !beats.includes("Three"))) {
      const counts = [];
      for (const rich of [false, true]) await t.test(rich ? "formatted" : "plain", async t => {
        await openWriter(t);
        select(point("r1", 3));
        paste(root(), plain, rich ? html : "");
        await settled();
        counts.push(beats().length);
      });
      assert.equal(counts[0], counts[1], plain);
    }
  });

  test(`${name}: one formatted line replaces a selection inside a beat, and Undo brings back the selection`, async t => {
    await openWriter(t);
    const anchor = point("r1", 4), head = point("r1", 1);
    select(anchor, head);
    paste(root(), "X bold", "X <b>bold</b>");
    await settled();
    assert.deepEqual(beats(), ["aX <strong>bold</strong>ef", "ghijkl", "Last"]);
    assert.deepEqual(flow().selection(), { anchor: point("r1", 7), head: point("r1", 7) });
    mode.synced();
    history();
    await settled();
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    assert.deepEqual(flow().selection(), { anchor, head });
  });

  test(`${name}: formatted paragraphs replace a selection inside a beat`, async t => {
    await openWriter(t);
    select(point("r1", 1), point("r1", 4));
    paste(root(), "One\n\nTwo", "<p><b>One</b></p><p><i>Two</i></p>");
    await settled();
    assert.deepEqual(beats(), ["a<strong>One</strong>", "<em>Two</em>ef", "ghijkl", "Last"]);
    assert.deepEqual(flow().selection().head.offset, 3);
    mode.synced();
    history();
    await settled();
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    assert.deepEqual(flow().selection(), { anchor: point("r1", 1), head: point("r1", 4) });
  });

  for (const [label, from, to, plain, html, expected] of [
    ["one line", 3, 2, "X", "<b>X</b>", ["abc<strong>X</strong>", "ijkl", "Last"]],
    ["two paragraphs", 3, 2, "One\n\nTwo", "<p><b>One</b></p><p>Two</p>", ["abc<strong>One</strong>", "Two", "ijkl", "Last"]],
    ["a list", 3, 2, "One\nTwo", "<ul><li><b>One</b></li><li>Two</li></ul>", ["abc<br>• <strong>One</strong>", "• Two", "ijkl", "Last"]],
    ["whole beats", 0, 6, "One\n\nTwo", "<p><b>One</b></p><p>Two</p>", ["<strong>One</strong>", "Two", "Last"]]
  ]) {
    test(`${name}: ${label} replaces a selection across beats and keeps the formatting`, async t => {
      await openWriter(t);
      const anchor = point("r1", from), head = point("r2", to);
      select(anchor, head);
      paste(root(), plain, html);
      await settled();
      assert.deepEqual(beats(), expected);
      mode.synced();
      history();
      await settled();
      assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
      assert.deepEqual(flow().selection(), { anchor, head });
      paste(root(), plain, "");
      await settled();
      assert.equal(beats().length, expected.length, "the plain paste leaves as many beats");
    });
  }

  test(`${name}: a list pasted inside words starts and ends on its own line, as in Split`, async t => {
    const html = "<ul><li>One</li><li><b>Two</b></li></ul>";
    await openWriter(t);
    select(point("r1", 3));
    paste(root(), "One\nTwo", html);
    await settled();
    assert.deepEqual(beats().slice(0, 2), ["abc<br>• One", "• <strong>Two</strong><br>def"]);
    assert.equal(flow().selection().head.offset, 5);
    mode.synced();
    select(point("r2", 0));
    await settled();
    writerControls().closeWriter();
    const cell = splitCell("r2");
    cell.focus();
    setCellSelection(cell, 3);
    paste(cell, "One\nTwo", html);
    await settled();
    assert.equal(mode.doc().rows.find(row => row.id === "r2").audioText, "ghi<br>• One<br>• <strong>Two</strong><br>jkl");
  });

  test(`${name}: a scene heading takes a formatted line as plain words`, async t => {
    await openWriter(t, source({ sections: [{ id: "s1", name: "Dock", firstSceneId: "r1" }] }));
    const at = { kind: "heading", sceneId: "s1", offset: 4 };
    select(at);
    paste(root(), " night", " <b>night</b>");
    await settled();
    assert.equal(mode.doc().sections[0].name, "Dock night");
    mode.synced();
    history();
    await settled();
    assert.equal(mode.doc().sections[0].name, "Dock");
  });

  test(`${name}: a list pasted at the end of a heading keeps the heading plain and formats the beats after it`, async t => {
    await openWriter(t, source({ sections: [{ id: "s1", name: "Dock", firstSceneId: "r1" }] }));
    select({ kind: "heading", sceneId: "s1", offset: 4 });
    paste(root(), " night\nRope", "<ul><li><b>night</b></li><li><b>Rope</b></li></ul>");
    await settled();
    assert.equal(mode.doc().sections[0].name, "Dock night");
    assert.deepEqual(beats(), ["• <strong>Rope</strong>", "abcdef", "ghijkl", "Last"]);
    mode.synced();
    history();
    await settled();
    assert.equal(mode.doc().sections[0].name, "Dock");
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
  });

  test(`${name}: paste as plain text stays plain`, async t => {
    await openWriter(t);
    select(point("r1", 3));
    paste(root(), "One\nTwo", "");
    await settled();
    assert.deepEqual(beats(), ["abcOne", "Twodef", "ghijkl", "Last"]);
    mode.synced();
  });

  test(`${name}: pasted tags never nest`, async t => {
    const tag = (label, body) => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${label}">${body}</span>`;
    await openWriter(t);
    select(point("r1", 3));
    paste(root(), "big rope\nTwo", `<p>${tag("Rope", `big ${tag("Mug", "rope")}`)}</p><p>Two</p>`);
    await settled();
    const holder = document.createElement("div");
    holder.innerHTML = beats().join("");
    assert.equal(holder.querySelector(".tag-anchor .tag-anchor"), null, beats().join(" | "));
    mode.synced();
  });

  test(`${name}: a tagged phrase copied from a Split cell keeps one tag and its Production entry across beats`, async t => {
    const tag = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Rope">Rope</span>';
    await openWriter(t);
    select(point("r1", 3));
    paste(root(), "One\nRope", "One<br>" + tag);
    await settled();
    assert.match(beats()[1], /^<span class="tag-anchor[^>]*>Rope<\/span>def$/);
    if (name.startsWith("solo")) assert.deepEqual(mode.doc().productionTags.map(item => item.name), ["Rope"]);
    mode.synced();
  });

  test(`${name}: a comment cut from Split moves with its lines into the Writer`, async t => {
    const doc = source({ comments: [{ id: "c1", anchorId: "c1", rowId: "r2", field: "audioText", body: "Note", author: "Ann", createdAt: "2026-01-01T00:00:00.000Z", replies: [] }] });
    doc.rows[1].audioText = 'gh<br><span class="cmt-anchor" data-cmt="c1">ij</span>kl';
    await mode.open(t, doc);
    const board = new Map(), cell = splitCell("r2");
    cell.focus();
    setCellSelection(cell, 0, 5);
    const cut = new window.Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(cut, "clipboardData", { value: { files: [], types: [], getData: () => "", setData: (type, value) => board.set(type, value) } });
    cell.dispatchEvent(cut);
    await settled();
    assert.match(board.get("text/html"), /data-cmt/);
    writerControls().openWriter();
    await settled();
    select(point("r1", 3));
    paste(root(), board.get("text/plain"), board.get("text/html"));
    await settled();
    assert.equal(beats()[0], "abcgh");
    assert.match(beats()[1], /data-cmt="c1"[^>]*>ij<\/span>def$/);
    assert.equal(mode.doc().comments[0].rowId, mode.doc().rows[1].id);
    mode.synced();
  });

  const withPicture = `<img src="${PNG}">`, linked = '<img src="https://example.com/a.png">';
  for (const [label, anchor, head, plain, html, expected] of [
    ["one line", point("r1", 6), undefined, "Desk", `<b>Desk</b>${withPicture}${linked}`, ["abcdef<strong>Desk</strong>", "ghijkl", "Last"]],
    ["paragraphs", point("r1", 6), undefined, "One\n\nTwo", `<p><b>One</b>${withPicture}</p>${linked}<p>Two</p>`, ["abcdef<strong>One</strong>", "Two", "ghijkl", "Last"]],
    ["paragraphs over whole beats", point("r1", 0), point("r2", 6), "One\n\nTwo", `<p><b>One</b>${withPicture}</p>${linked}<p>Two</p>`, ["<strong>One</strong>", "Two", "Last"]],
    ["nothing else", point("r1", 1), point("r1", 3), "", withPicture + linked, ["abcdef", "ghijkl", "Last"]]
  ]) {
    test(`${name}: a picture pasted with ${label} goes to the first beat's Visual, in one undo step`, async t => {
      const show = t.mock.method(notices, "show", () => {});
      t.mock.method(pictures, "persist", async () => []);
      t.mock.method(pictures, "isDurable", () => true);
      await openWriter(t);
      select(anchor, head);
      paste(root(), plain, html);
      await settled();
      await settled();
      assert.deepEqual(beats(), expected);
      assert.deepEqual(mode.doc().rows.map(row => rowSlots(row).length), expected.map((_, index) => index ? 0 : 1));
      assert.equal(show.mock.calls.filter(call => /only a link was copied/.test(call.arguments[0])).length, 1);
      mode.synced();
      if (label === "nothing else") assert.deepEqual(flow().selection(), { anchor, head });
      history();
      await settled();
      assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
      assert.deepEqual(mode.doc().rows.map(row => rowSlots(row).length), [0, 0, 0]);
      assert.deepEqual(flow().selection(), { anchor, head: head ?? anchor });
      mode.synced();
    });
  }

  test(`${name}: a picture-only HTML paste keeps the pictures that fit in storage and warns`, async t => {
    const show = t.mock.method(notices, "show", () => {});
    const action = t.mock.method(notices, "showAction", () => {});
    await openWriter(t);
    const bytes = Buffer.from(PNG.split(",")[1], "base64");
    const refs = [0, 1, 2].map(byte => pictures.internDataUrl("data:image/png;base64," +
      Buffer.concat([bytes, Buffer.of(byte)]).toString("base64")));
    t.mock.method(pictures, "persist", async shas => shas.filter(sha => sha === refs[1].sha256));
    t.mock.method(pictures, "isDurable", () => true);
    const anchor = point("r1", 1), head = point("r1", 3);
    select(anchor, head);
    paste(root(), "", refs.map(ref => '<img data-blob="' + ref.sha256 + '">').join(""));
    await settled();
    await settled();
    assert.deepEqual(rowSlots(mode.doc().rows[0]).map(slot => slot.ref.sha256), [refs[0].sha256, refs[2].sha256]);
    assert.deepEqual([...show.mock.calls, ...action.mock.calls].map(call => call.arguments[0]), [
      "2 pictures added to beat A.1. Could not store the picture, so it was not added."
    ]);
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    assert.deepEqual(flow().selection(), { anchor, head });
    mode.synced();
  });

  test(`${name}: words pasted with a web picture arrive and the picture is reported, as in Split`, async t => {
    const show = t.mock.method(notices, "show", () => {});
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), "One\n\nTwo", `<p>One</p>${linked}<p><b>Two</b></p>`);
    await settled();
    assert.deepEqual(beats(), ["abcdefOne", "<strong>Two</strong>", "ghijkl", "Last"]);
    assert.equal(show.mock.callCount(), 1);
    mode.synced();
  });

  test(`${name}: emoji drawn as pictures replace a selection across beats, with no picture notice`, async t => {
    const show = t.mock.method(notices, "show", () => {});
    await openWriter(t);
    select(point("r1", 3), point("r2", 3));
    paste(root(), "Hello 👋 world", `Hello ${emoji("👋")} <b>world</b>`);
    await settled();
    assert.deepEqual(beats(), ["abcHello 👋 <strong>world</strong>", "jkl", "Last"]);
    assert.equal(show.mock.callCount(), 0);
    mode.synced();
    history();
    await settled();
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    mode.synced();
  });

  test(`${name}: an emoji drawn as a picture reaches a Split cell with no picture notice`, async t => {
    const show = t.mock.method(notices, "show", () => {});
    await mode.open(t, source());
    const cell = splitCell("r1");
    cell.focus();
    setCellSelection(cell, 6);
    paste(cell, " 👋 world", ` ${emoji("👋")} <b>world</b>`);
    await settled();
    assert.equal(beats()[0], "abcdef 👋 <strong>world</strong>");
    assert.equal(show.mock.callCount(), 0);
    mode.synced();
  });

  for (const [label, plain, html, expected] of [
    ["in one line", " Hi :wave: all", " Hi  <b>all</b>", ["abcdef Hi :wave: all"]],
    ["before a longer word", "Do not notify the owner", "Do <b>notify</b> the owner", ["abcdefDo not notify the owner"]],
    ["at the start", "I will go", "<b>will</b> go", ["abcdefI will go"]],
    ["when repeated", "Very very cold", "<b>Very</b> cold", ["abcdefVery very cold"]],
    ["when a script contains the missing word", "Do not go", "Do <script>not</script> <b>go</b>", ["abcdefDo not go"]],
    ["when a line repeats", "Wait!\nWait!\nGo!", "<p><b>Wait!</b></p><p>Go!</p>", ["abcdefWait!", "Wait!", "Go!"]],
    ["when rearranged", "Ready set go", "<b>Ready</b> go set", ["abcdefReady set go"]],
    ["beside a picture", "Wait Wait here", '<b>Wait</b> <img alt="Boat" src="https://example.com/a.jpg">here', ["abcdefWait Wait here"]],
    ["in paragraphs", "One two\n\nThree four", "<p>One <b>two</b></p><p>Three</p>", ["abcdefOne two", "Three four"]]
  ]) test(`${name}: words only the plain text holds are kept ${label}`, async t => {
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), plain, html);
    await settled();
    assert.deepEqual(beats(), [...expected, "ghijkl", "Last"]);
    mode.synced();
  });

  test(`${name}: plain text fallback leaves Word review comments out of the script`, async t => {
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), "Reviewer note", word('<div style="mso-element:comment-list"><p class=MsoCommentText>Reviewer note</p></div>'));
    await settled();
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    mode.synced();
  });

  test(`${name}: a picture's description in the plain text does not cost the words their formatting`, async t => {
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), "One two\n\nHarbour at dusk\n\nThree", '<p>One <b>two</b></p><p><img alt="Harbour at dusk" src="https://example.com/a.jpg"></p><p>Three</p>');
    await settled();
    assert.deepEqual(beats(), ["abcdefOne <strong>two</strong>", "Three", "ghijkl", "Last"]);
    mode.synced();
  });

  test(`${name}: a video link stays in the words`, async t => {
    const video = "https://www.youtube.com/watch?v=abc123";
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), " See clip", ` See <a href="${video}">clip</a>`);
    await settled();
    assert.equal(beats()[0], `abcdef See ${link("clip", video)}`);
    assert.equal(rowSlots(mode.doc().rows[0]).length, 0);
    mode.synced();
  });

  const cellsPicture = [{ name: "image.png", type: "image/png" }];
  const sheet = body => `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=ProgId content=Excel.Sheet>` +
    `<style><!--table {mso-displayed-decimal-separator:".";}--></style></head><body><table><!--StartFragment-->${body}<!--EndFragment--></table></body></html>`;

  for (const [label, plain, html, expected] of [
    ["one line with formatting", "Tide table", "<p><b>Tide</b> table</p>", ["abcdef<strong>Tide</strong> table"]],
    ["paragraphs with formatting", "Tide\nTable", "<p><b>Tide</b></p><p>Table</p>", ["abcdef<strong>Tide</strong>", "Table"]],
    ["spreadsheet cells", "Tide\r\nTable\r\n", sheet("<tr><td><b>Tide</b></td></tr><tr><td>Table</td></tr>"), null],
    ["plain text alone", "Tide table", "", ["abcdefTide table"]]
  ]) test(`${name}: words copied with a picture of them are pasted, ${label}`, async t => {
    const show = t.mock.method(notices, "show", () => {});
    await openWriter(t);
    select(point("r1", 6));
    paste(root(), plain, html);
    await settled();
    const fileless = beats();
    if (expected) assert.deepEqual(fileless, [...expected, "ghijkl", "Last"]);
    assert.match(fileless.join("|"), /Tide/);
    history();
    await settled();
    assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
    select(point("r1", 6));
    paste(root(), plain, html, {}, cellsPicture);
    await settled();
    assert.deepEqual(beats(), fileless);
    assert.deepEqual(mode.doc().rows.map(row => rowSlots(row).length), fileless.map(() => 0));
    assert.equal(show.mock.callCount(), 0);
    mode.synced();
  });

  test(`${name}: words copied with a picture of them replace a selection across beats`, async t => {
    await openWriter(t);
    select(point("r1", 3), point("r2", 3));
    paste(root(), "Tide", "<b>Tide</b>", {}, cellsPicture);
    await settled();
    assert.deepEqual(beats(), ["abc<strong>Tide</strong>", "jkl", "Last"]);
    mode.synced();
  });

  test(`${name}: words copied with a picture of them are pasted in the Writer's Visual box`, async t => {
    await openWriter(t);
    flow().openVisual("r1");
    const cell = document.querySelector(".wr-flow-visual-text");
    cell.focus();
    setCellSelection(cell, 4);
    paste(cell, " tide", " <b>tide</b>", {}, cellsPicture);
    await settled();
    assert.equal(mode.doc().rows[0].visualText, "Wide <strong>tide</strong>");
    mode.synced();
  });

  for (const [label, plain, html, files] of [
    ["a picture copied from a web page", "", '<html><body><!--StartFragment--><img src="https://example.com/a.png" alt="Harbour"/><!--EndFragment--></body></html>', cellsPicture],
    ["words beside a file that is not a picture", "Tide", "<b>Tide</b>", [...cellsPicture, { name: "a.pdf", type: "application/pdf" }]]
  ]) test(`${name}: ${label} puts no words in the Writer`, async t => {
    await openWriter(t);
    for (const [anchor, head] of [[point("r1", 6)], [point("r1", 3), point("r2", 3)]]) {
      select(anchor, head);
      paste(root(), plain, html, {}, files);
      await settled();
      assert.deepEqual(beats(), ["abcdef", "ghijkl", "Last"]);
      mode.synced();
    }
  });
}

for (const [label, plain, html, expected] of [
  ["one line", "X", "<b>X</b>", ["abc<strong>X</strong>de!f"]],
  ["paragraphs", "One\nTwo", "<p><b>One</b></p><p>Two</p>", ["abc<strong>One</strong>", "Twode!f"]]
]) {
  test(`shared: a co-writer typing in the same beat keeps their letters beside a formatted paste of ${label}`, async t => {
    await modes.shared.open(t, source());
    writerControls().openWriter();
    await settled();
    select(point("r1", 3));
    shared.nativePeer.hold();
    assert.equal(shared.nativePeer.type("r1", 5, "!").kind, "written");
    paste(root(), plain, html);
    shared.nativePeer.deliver();
    await settled();
    assert.deepEqual(shared.read().app, shared.read().peer);
    assert.deepEqual(shared.read().app.rows.slice(0, expected.length).map(row => row.audioText), expected);
    history();
    await settled();
    assert.deepEqual(shared.read().app, shared.read().peer);
    assert.equal(shared.read().app.rows[0].audioText, "abcde!f");
  });
}
