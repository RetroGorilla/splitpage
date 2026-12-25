import "./_legacy-solo.mjs";
import "./_identity-started.mjs";
import { documentIdentityOwner } from "../bootstrap/wiring/document-identity.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const initDocIdentityChannel = (...args) => documentIdentityOwner().initDocIdentityChannel(...args);
const reassignDocId = (...args) => documentIdentityOwner().reassignDocId(...args);
const syncDocIdentity = (...args) => documentIdentityOwner().syncDocIdentity(...args);
const { videoLinkLabel } = await import("../core/document/gallery.ts");
const { render } = await import("../features/rows/render.ts");
const { renderRundown } = await import("../features/rundown/rundown.ts");
const { buildBeatPayload, parseBeatPayload } = await import("../features/clipboard/beat-clip.ts");
const { newScriptFromSelection, selectBeats } = await import("../features/clipboard/beat-select.ts");
const { registryKey } = await import("../core/document/tags.ts");
const { setTagNotes } = await import("../features/tags/panels.ts");
const { openBrollPanel } = await import("../features/broll/panel.ts");
const { sidePanels } = await import("../bootstrap/wiring/ports/panels.ts");
const { closeExportDialog, openExportDialog } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
const { buildMarkdownProject, parseMarkdownProject, applyMarkdownProject } = await import("../adapters/formats/project-file.ts");
const { loadTestDocument } = await import("./_document.mjs");

after(closeApp);

const GRIN = String.fromCodePoint(0x1F600);
const FAMILY = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467);
const FLAG = String.fromCodePoint(0x1F1F3, 0x1F1F4);
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const x = (n) => "x".repeat(n);

function load() {
  loadTestDocument(migrateRows({
    schema: 2, title: "Cuts",
    rows: [
      { id: "r1", status: "todo", audioText: "the mug", visualText: '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> Old shot' },
      { id: "r2", status: "todo", audioText: "two", visualText: "" }
    ],
    comments: [], people: [],
    productionTags: [{ cat: "prop", name: "Kettle" }],
    brollShots: [{ id: "bs1", name: "Old shot", origin: "script" }, { id: "bs2", name: "Listed shot", origin: "list" }]
  }));
  render();
}

function toasts() {
  return [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].map((t) => t.textContent);
}

function panel() { return document.getElementById("broll-panel"); }
function shot(id) { return currentDocument().brollShots.filter((b) => b.id === id)[0]; }

test("02b the identity claim and the copy toast cut the title by code point (#434)", () => {
  load();
  const posted = [];
  let channel = null;
  setHome("file", { format: "html", name: "cuts.html" });
  try {
    currentDocument().title = x(299) + GRIN + "y";
    syncDocIdentity();
    initDocIdentityChannel(function () {
      channel = { postMessage: (m) => posted.push(m), close() {} };
      return channel;
    });
    assert.equal(posted[0] && posted[0].title, x(299) + GRIN);
    document.querySelectorAll("#toast-host .toast").forEach((t) => t.remove());
    channel.onmessage({ data: { type: "claim", docId: currentDocument().docId, home: "file:other.html", at: 0, nonce: "other", title: x(299) + GRIN + "z" } });
    const said = toasts().filter((t) => t.indexOf("is a copy of") !== -1);
    assert.equal(said.length, 1, JSON.stringify(toasts()));
    assert.ok(said[0].indexOf('"' + x(299) + GRIN + '"') !== -1, said[0]);
    document.querySelectorAll("#toast-host .toast").forEach((t) => t.remove());
    assert.ok(reassignDocId("d" + "7".repeat(32), { fromId: currentDocument().docId, otherTitle: " " + x(299) + "\uD83D" + "ab" }));
    const again = toasts().filter((t) => t.indexOf("is a copy of") !== -1);
    assert.ok(again[0].indexOf('"' + x(299) + "a" + '"') !== -1, again[0]);
  } finally {
    setHome("none");
    initDocIdentityChannel(function () { return null; });
  }
});

test("05g a pasted scene's source title is cut by code point (#434)", () => {
  load();
  const payload = JSON.parse(buildBeatPayload(currentDocument(), ["r2"]).json);
  payload.source = { docId: null, title: x(299) + GRIN + "y" };
  assert.equal(parseBeatPayload(JSON.stringify(payload)).source.title, x(299) + GRIN);
  payload.source = { docId: null, title: "a\uD83D b" };
  assert.equal(parseBeatPayload(JSON.stringify(payload)).source.title, "a b");
});

test("05h a new script from selected scenes cuts its title by code point (#434)", () => {
  load();
  currentDocument().title = x(299) + GRIN;
  selectBeats("r2", "r2");
  newScriptFromSelection();
  assert.equal(currentDocument().title, x(299) + GRIN);
  assert.equal(currentDocument().rows.length, 1);
});

test("20d a Markdown project's title is cut by code point (#434)", async () => {
  load();
  const proj = parseMarkdownProject(buildMarkdownProject(exportDocumentOf(currentDocument())));
  proj.title = x(299) + GRIN + "y";
  const back = await applyMarkdownProject(proj, { noAsk: true });
  assert.equal(back.title, x(299) + GRIN);
});

test("08 a tag's notes are cut at 2000 by code point, with no lone half (#434)", () => {
  load();
  setTagNotes(registryKey("prop", "Kettle"), x(1999) + GRIN + "y");
  assert.equal(currentDocument().productionTags[0].notes, x(1999) + GRIN);
  setTagNotes(registryKey("prop", "Kettle"), " a\uD83D\n b ");
  assert.equal(currentDocument().productionTags[0].notes, " a\n b ");
});

test("08d a shot's note and its reference are cut at 2000 by code point (#434)", () => {
  load();
  openBrollPanel();
  if (!panel().querySelector('.broll-card[data-id="bs2"]')) panel().querySelector('.broll-row-main[data-id="bs2"]').click();
  const note = panel().querySelector('.broll-notes-input[data-id="bs2"]');
  assert.ok(note, "the note box shows");
  note.value = x(1999) + GRIN + "y";
  note.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  assert.equal(shot("bs2").notes, x(1999) + GRIN);
  panel().querySelector('[data-action="broll-ref-edit"][data-id="bs2"]').click();
  const ref = panel().querySelector('.broll-ref-input[data-id="bs2"]');
  assert.ok(ref, "the reference box shows");
  ref.value = x(1999) + GRIN + "y";
  ref.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  assert.equal(shot("bs2").audioRef, x(1999) + GRIN);
  sidePanels().close("broll-panel");
});

test("20h imported onboarding values are cut by code point (#434)", async () => {
  load();
  localStorage.removeItem("splitpage-onboarding");
  const bundle = {
    format: "splitpage-app-data", version: 1, exportedAt: new Date().toISOString(), appVersion: "", history: { docs: [], older: [] },
    prefs: { onboarding: { note: x(199) + GRIN + "y", half: "a\uD83D" } }
  };
  await window.__appDataTest.importText(JSON.stringify(bundle));
  const onboarding = JSON.parse(localStorage.getItem("splitpage-onboarding"));
  assert.equal(onboarding.note, x(199) + GRIN);
  assert.equal(onboarding.half, "a");
});

test("02d a video link's label never ends in half an emoji (#434)", () => {
  assert.equal(videoLinkLabel({ href: "https://" + x(44) + GRIN + "abc" }), x(44) + "…");
  assert.equal(videoLinkLabel({ href: "https://" + x(43) + GRIN + "abcd" }), x(43) + GRIN + "…");
});

test("02e a video link's label never cuts a flag or a family emoji in half (#2116)", () => {
  assert.equal(videoLinkLabel({ href: "https://" + x(43) + FLAG + "abcd" }), x(43) + "…");
  assert.equal(videoLinkLabel({ href: "https://" + x(40) + FAMILY + "abcd" }), x(40) + "…");
  assert.equal(videoLinkLabel({ href: "https://" + x(37) + FAMILY + "abcd" }), x(37) + FAMILY + "…");
});

test("18c the export preview never cuts a name or a scene in half an emoji (#434)", () => {
  load();
  currentDocument().brollShots[1].name = x(32) + GRIN + "abc";
  currentDocument().rows[1].audioText = x(149) + GRIN + "y";
  const seen = {};
  for (const action of ["export-broll-pdf", "export-pdf"]) {
    assert.ok(openExportDialog({ action }), action);
    seen[action] = document.getElementById("export-preview").textContent;
    closeExportDialog();
  }
  assert.ok(seen["export-broll-pdf"].indexOf(x(32) + "…") !== -1, seen["export-broll-pdf"]);
  assert.ok(seen["export-pdf"].indexOf(x(149) + "…") !== -1, seen["export-pdf"]);
  assert.ok(!LONE.test(seen["export-broll-pdf"] + seen["export-pdf"]));
});

test("18d the export preview never cuts a family emoji in a name or a scene in half (#2116)", () => {
  load();
  currentDocument().brollShots[1].name = x(28) + FAMILY + "abc";
  currentDocument().rows[1].audioText = x(144) + FAMILY + "y";
  const seen = {};
  for (const action of ["export-broll-pdf", "export-pdf"]) {
    assert.ok(openExportDialog({ action }), action);
    seen[action] = document.getElementById("export-preview").textContent;
    closeExportDialog();
  }
  assert.ok(seen["export-broll-pdf"].indexOf(x(28) + "…") !== -1, seen["export-broll-pdf"]);
  assert.ok(seen["export-pdf"].indexOf(x(144) + "…") !== -1, seen["export-pdf"]);
});

test("the packing list preview shows markup typed in a note as text (#2763)", () => {
  load();
  const note = "<img src=x onerror=alert(1)>";
  currentDocument().productionTags[0].notes = note;
  assert.ok(openExportDialog({ action: "export-packing-prop" }));
  const preview = document.getElementById("export-preview");
  assert.ok(preview.textContent.includes(note), preview.textContent);
  assert.equal(preview.querySelector("img"), null);
  closeExportDialog();
});

test("05f a scene's rundown snippet never ends in half an emoji (#434)", () => {
  load();
  currentDocument().rows[1].audioText = x(89) + GRIN + "y";
  const track = document.querySelector("#rundown .rundown-track");
  Object.defineProperty(track, "clientWidth", { value: 1200, configurable: true });
  try {
    render();
    document.querySelector("#rundown .rundown-toggle").click();
    renderRundown();
    const snip = document.querySelector('.rd-block[data-row="r2"] .rd-snip');
    assert.ok(snip, "the snippet is drawn");
    assert.equal(snip.textContent, x(89));
    assert.ok(!LONE.test(snip.textContent));
  } finally {
    delete track.clientWidth;
  }
});
