import "./_dom.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

await bootApp();
after(closeApp);

const { LONG_DEMO } = await import("../starters/index.ts");
const { setHome } = await import("../bootstrap/wiring/location-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { standaloneHtmlFor } = await import("../adapters/page/standalone-html.ts");
const { confirmSavedNow } = await import("../bootstrap/wiring/save-owners.ts");
const { settleBeforeCapture: flushEdits } = await import("../bootstrap/wiring/settle-document-input.ts");
const { exportMetaLine, toMarkdownDoc, toMarkdownTableDoc } = await import("../adapters/formats/export-text.ts");
const { captureExportDocument } = await import("../bootstrap/wiring/export-capture.ts");
const { exportFacts } = await import("../adapters/formats/export-kit.ts");
const { buildMarkdownProject, buildSplitpageCopy, buildSplitpageFile, parseProjectFileState } = await import("../adapters/formats/project-file.ts");
const { exportAssetsNow } = await import("../adapters/formats/export-assets.ts");
const { exportFormats } = await import("../bootstrap/wiring/export-registry.ts");
const { blobStore, intern } = await import("../adapters/storage/02c-blobs.ts");

const FILE_NAME = "e15-private-plan.md";

function useDemo() {
  openSoloDocument(migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state))));
  flushEdits();
  confirmSavedNow();
}

testOnBothEditors("E15: a capture taken with a file home holds no file name or handle", () => {
  useDemo();
  setHome("file", { handle: { name: FILE_NAME, kind: "file" }, format: "md", name: FILE_NAME });
  try {
    const doc = captureExportDocument();
    const outputs = [
      JSON.stringify(doc),
      buildSplitpageFile(doc),
      buildSplitpageCopy(doc),
      buildMarkdownProject(doc),
      standaloneHtmlFor(doc, { title: doc.title, description: exportMetaLine(exportFacts(doc)) }),
      toMarkdownDoc(doc),
      toMarkdownTableDoc(doc, { export: true }),
      JSON.stringify(exportFacts(doc))
    ];
    outputs.forEach((text, i) => {
      assert.equal(text.includes(FILE_NAME), false, "output " + i + " holds the file name");
    });
    assert.deepEqual(Object.keys(doc).sort(),
      ["beats", "broll", "capturedAt", "clockMode", "commentNumbers", "comments", "document", "numbering", "people", "production", "shots", "tags", "title"]);
  } finally {
    setHome("none");
  }
});

testOnBothEditors("an exported Splitpage copy is the saved file without the document's id, so opening it starts a new history", () => {
  useDemo();
  const doc = captureExportDocument();
  const saved = JSON.parse(buildSplitpageFile(doc));
  const copy = JSON.parse(buildSplitpageCopy(doc));
  assert.match(saved.docId, /^d[0-9a-f]{32}$/);
  assert.equal("docId" in copy, false);
  delete saved.docId;
  assert.deepEqual(copy, saved);
});

testOnBothEditors("a capture is taken from the live document at once and is frozen; the live document stays writable", () => {
  useDemo();
  const doc = captureExportDocument();
  assert.equal(doc.document.title, currentDocument().title);
  assert.notEqual(doc.document, currentDocument());
  assert.ok(Object.isFrozen(doc.document.rows[0]));
  assert.throws(() => { doc.document.rows[0].audioText = "x"; }, TypeError);
  const captured = doc.document.rows[0].audioText;
  replaceNarration("Still writable");
  assert.equal(doc.document.rows[0].audioText, captured);
  assert.equal(currentDocument().rows[0].audioText, "Still writable");
});

testOnBothEditors("Splitpage exports and bundled copies reopen with captured gallery pictures and workspace records", async () => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const [cover, flat, original, thumbnail] = [1, 2, 3, 4].map(n => intern(Buffer.concat([gif, Buffer.from([n])])));
  const marks = [{ kind: "text", x: 0.5, y: 0.5, size: 0.1, color: "#ffffff", text: "Here" }];
  openSoloDocument(migrateRows({
    rows: [{ id: "r1", imageRef: cover, moreImages: [{ imageRef: flat, annotation: { imageRef: original, marks } }] }],
    productionTags: [{ cat: "sound", name: "Theme", path: "mix/theme.wav" }, { cat: "prop", name: "Lamp" }],
    brollShots: [{ id: "s1", name: "Close-up", origin: "list", notes: "First angle\nReverse", props: [{ name: "Lamp" }] }],
    packaging: { thumbnails: [{ id: "k1", imageRef: thumbnail, name: "A", note: "", layers: {} }] }
  }));
  const doc = captureExportDocument();
  const exporter = exportFormats.byAction("export-splitpage");
  const assets = exportAssetsNow(doc);
  assert.deepEqual(assets.shas, [cover.sha256, flat.sha256, original.sha256, thumbnail.sha256]);
  blobStore.forgetMemory();
  const missing = exportAssetsNow(doc);
  for (const files of [false, true]) {
    blobStore.forgetMemory();
    const built = exporter.build({ doc, assets, options: { files } }, "Gallery");
    assert.deepEqual(built.diagnostics, { imagesLeftOut: 0 });
    assert.equal(built.withFiles?.scriptName, files ? "Gallery.splitpage" : undefined);
    assert.equal(built.data.includes('"imageRef"'), false);
    const { state } = await parseProjectFileState(new File([built.data], "Gallery.splitpage"));
    assert.deepEqual(state.rows, doc.beats);
    assert.deepEqual(state.productionTags, doc.tags);
    assert.deepEqual(state.brollShots, doc.shots);
    assert.deepEqual(state.packaging, doc.document.packaging);
  }
  const late = exporter.build({ doc, assets: missing, options: {} }, "Gallery");
  assert.deepEqual(late.diagnostics, { imagesLeftOut: 4 });
  assert.equal(late.data.includes("data:image/"), false);
});
