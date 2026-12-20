import "./_dom.mjs";
import "./_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import markdownit from "markdown-it";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import "./_preferences-started.mjs";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { blobStore, intern } from "../adapters/storage/02c-blobs.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import "./_broll-mounted.mjs";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { htmlToPlainScript, toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { LONG_DEMO } from "../starters/index.ts";
import { loadTestDocument } from "./_document.mjs";
import { parseImportRows } from "../adapters/formats/import-text.ts";

initTags();

const jpegBytes = (w, h, salt) => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt || 0, 0xFF, 0xD9]);
const copy = (o) => JSON.parse(JSON.stringify(o));
const MARKS_PM = /\b[AP]M\b/i;

test("both Markdown exports and the plain script carry Post asset references in their breakdown, without private folders", () => {
  const path = "music\\end`title.wav";
  const url = "https://example.org/fx?a=1|2&b=3";
  const doc = exportDocumentOf(migrateRows({
    rows: [{ id: "r0" }, { id: "r1", audioText: "Credits" }],
    brollShots: [{ id: "b1", name: "Titles", origin: "list", notes: "Pan left\nHold a beat" }],
    productionTags: [
      { cat: "vfx", name: "Title", path: url },
      { cat: "sound", name: "Theme", path },
      { cat: "sound", name: "Wind", path: "Z:\\private-client\\wind.wav", unmergedEdits: [{ field: "path", value: "/Users/private-client/old wind.wav" }] },
      { cat: "prop", name: "Pen", path: "prop-only.png" }
    ]
  }));
  for (const md of [toMarkdownDoc(doc), toMarkdownTableDoc(doc, { export: true })]) {
    const page = document.createElement("div");
    page.innerHTML = markdownit().render(md);
    assert.deepEqual([...page.querySelectorAll("td code")].map(cell => cell.textContent).sort(), [path, url, "wind.wav"].sort());
    assert.ok(!md.includes("prop-only.png"));
    assert.ok(!md.includes("private-client"));
    assert.ok(md.includes("old wind.wav"));
    assert.match(md, /Note: Pan left {2}\n {2}Hold a beat/);
    assert.deepEqual(parseImportRows(md, "twocolumn").map(row => row.audioText), ["", "Credits"]);
  }
  const plain = htmlToPlainScript(doc);
  assert.ok(plain.includes("File path / link: " + path));
  assert.ok(plain.includes("File path / link: " + url));
  assert.ok(plain.includes("File path / link: wind.wav"));
  assert.ok(!plain.includes("private-client"));
  assert.ok(!plain.includes("prop-only.png"));
});

function withPicture(salt, visualText) {
  const rec = intern(jpegBytes(30, 20, salt));
  loadTestDocument(migrateRows({
    schema: 5, title: "Pictures", docId: "d" + "8".repeat(32),
    rows: [{ id: "r1", visualText: visualText || "", audioText: "", status: "todo", imageRef: rec.ref || rec }]
  }));
  return currentDocument();
}

test("a Markdown export of a scene that holds only a picture writes the picture, or a blank scene when the bytes are missing", () => {
  withPicture(51);
  const doc = exportDocumentOf(currentDocument());
  const assets = exportAssetsNow(doc);
  assert.ok(assets.picture(doc.beats[0].imageRef.sha256), "setup: the bytes are held");
  const withBytes = toMarkdownDoc(doc, { assets });
  assert.ok(withBytes.includes("![visual for beat A.1](images/beat-A-1.jpg)"), withBytes);
  assert.ok(!withBytes.includes("_(blank beat)_"));
  blobStore.forgetMemory();
  const gone = exportAssetsNow(doc);
  const without = toMarkdownDoc(doc, { assets: gone });
  assert.ok(without.includes("_(blank beat)_"), without);
  assert.ok(!without.includes("![visual"));
});

test("plain-text and project-Markdown comment times use the clock captured with the document, not the setting at serialization", () => {
  loadTestDocument(migrateRows(copy(LONG_DEMO.state)));
  preferences().setClock("12");
  try {
    const doc = exportDocumentOf(currentDocument());
    const text = htmlToPlainScript(doc);
    const project = toMarkdownTableDoc(doc);
    assert.ok(MARKS_PM.test(text), "setup: the captured clock is 12-hour");
    assert.ok(MARKS_PM.test(project), "setup: the captured clock is 12-hour");
    preferences().setClock("24");
    assert.equal(htmlToPlainScript(doc), text, "plain text keeps the captured clock");
    assert.equal(toMarkdownTableDoc(doc), project, "project Markdown keeps the captured clock");
  } finally {
    preferences().setClock("system");
  }
});

test("the two-column Markdown table takes its picture from the operation's asset map, not the shared cache", () => {
  withPicture(52, "Wide");
  const doc = exportDocumentOf(currentDocument());
  const held = exportAssetsNow(doc);
  blobStore.forgetMemory();
  const fromMap = toMarkdownTableDoc(doc, { export: true, assets: held });
  assert.ok(fromMap.includes("![visual for beat A.1](data:image/jpeg;base64,"), "the held bytes still give the picture");
  const missing = exportAssetsNow(doc);
  intern(jpegBytes(30, 20, 52));
  const fromMissing = toMarkdownTableDoc(doc, { export: true, assets: missing });
  assert.ok(!fromMissing.includes("data:image"), "bytes that arrived after the operation resolved do not add a picture");
});
