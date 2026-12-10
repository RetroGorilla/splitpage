import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { loadTestDocument } from "./_document.mjs";
import { zipRead } from "../adapters/formats/zip.ts";

const { intern, blobsTestControls, setBackend, createMemoryBackend } = await import("../adapters/storage/02c-blobs.ts");

const jpegBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 200, 1, 44, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 7, 0xFF, 0xD9]);

function scriptJson(imageRef) {
  return JSON.stringify({
    schema: 5, title: "Pictures", docId: "d" + "8".repeat(32),
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo", imageRef }],
    comments: []
  });
}

before(() => bootApp(scriptJson(null)), { timeout: 5000 });
after(closeApp);

function pictureBytes(width) {
  const bytes = jpegBytes.slice();
  bytes[10] = width;
  return bytes;
}

function galleryWithLostPictures(gallery, keep) {
  const seed = JSON.parse(scriptJson(null));
  Object.assign(seed.rows[0], gallery);
  loadTestDocument(migrateRows(seed));
  setBackend(createMemoryBackend());
  blobsTestControls().forgetMemory();
  keep.forEach((bytes) => { assert.ok(intern(bytes)); });
}

test("the export dialog counts only the pictures whose bytes each format can include", { timeout: 5000 }, async () => {
  const { exportFileNameFor, exportSummary } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  const kept = pictureBytes(44);
  galleryWithLostPictures({ imageRef: intern(kept), moreImages: [{ imageRef: intern(pictureBytes(45)) }] }, [kept]);
  for (const action of ["export-pdf", "export-docx", "export-html", "export-splitpage"]) {
    assert.match(exportSummary(action), /\b1 picture included\b/, action);
    assert.match(exportSummary(action), /\b1 picture left out — not available on this computer\b/, action);
  }
  assert.match(exportSummary("export-md"), /\b1 picture in a zip beside it\b/);
  assert.match(exportSummary("export-md"), /\b1 picture left out — not available on this computer\b/);
  const files = localFileMenuControls();
  const base = files.exportBaseName();
  const made = await files.buildFileData("md", base, { allowImageBundle: true });
  assert.equal(exportFileNameFor("export-md"), made.filename);
  const archive = await zipRead(made.data.buffer);
  assert.equal(archive.names.filter((name) => name.startsWith("images/")).length, 1);
});

test("the export dialog names the plain Markdown file when none of the pictures can be read", { timeout: 5000 }, async () => {
  const { exportFileNameFor, exportSummary } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  galleryWithLostPictures({ imageRef: intern(pictureBytes(46)) }, []);
  const files = localFileMenuControls();
  const base = files.exportBaseName();
  const made = await files.buildFileData("md", base, { allowImageBundle: true });
  assert.equal(made.filename, base + ".md");
  assert.equal(exportFileNameFor("export-md"), made.filename);
  assert.doesNotMatch(exportSummary("export-md"), /\bin a zip\b/);
  assert.match(exportSummary("export-md"), /\b1 picture left out — not available on this computer\b/);
  assert.doesNotMatch(exportSummary("export-pdf"), /\bincluded\b/);
});

test("SplitShare counts no left-out image for a packaging thumbnail it does not carry; the .splitpage copy does", { timeout: 5000 }, async () => {
  const { exportFormats } = await import("../bootstrap/wiring/export-registry.ts");
  const { captureExportDocument } = await import("../bootstrap/wiring/export-capture.ts");
  const { exportAssetsNow } = await import("../adapters/formats/export-assets.ts");
  async function leftOut(id, rowPicture) {
    const seed = JSON.parse(scriptJson(rowPicture ? intern(pictureBytes(49)) : null));
    seed.packaging = { thumbnails: [{ id: "k1", imageRef: intern(pictureBytes(48)), name: "", note: "", layers: {} }] };
    loadTestDocument(migrateRows(seed));
    setBackend(createMemoryBackend());
    blobsTestControls().forgetMemory();
    const doc = captureExportDocument();
    const made = await exportFormats.byId(id).build({
      doc, options: {}, assets: exportAssetsNow(doc), ports: { standaloneHtml: () => "" }
    }, "Pictures");
    return made.diagnostics.imagesLeftOut;
  }
  assert.equal(await leftOut("html", false), 0);
  assert.equal(await leftOut("html", true), 1, "a lost beat picture is still counted");
  assert.equal(await leftOut("splitpage", false), 1, "the .splitpage copy carries packaging, so its thumbnail counts");
});

test("a picture that arrives after the dialog opened counts at once, and the name matches the file again", { timeout: 5000 }, async () => {
  const { exportFileNameFor, openExportDialog, closeExportDialog } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  const late = pictureBytes(47);
  galleryWithLostPictures({ imageRef: intern(late) }, []);
  const files = localFileMenuControls();
  const base = files.exportBaseName();
  openExportDialog({ action: "export-md" });
  try {
    assert.equal(document.getElementById("export-filename").textContent, base + ".md");
    assert.ok(intern(late));
    assert.equal(exportFileNameFor("export-md"), base + " (with images).zip");
    const made = await files.buildFileData("md", base, { allowImageBundle: true });
    assert.equal(made.filename, exportFileNameFor("export-md"));
  } finally {
    closeExportDialog();
  }
});
