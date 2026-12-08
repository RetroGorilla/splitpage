import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { loadTestDocument } from "./_document.mjs";
import { zipRead } from "../adapters/formats/zip.ts";

const { intern } = await import("../adapters/storage/02c-blobs.ts");

const jpegBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 200, 1, 44, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 7, 0xFF, 0xD9]);

function scriptJson(imageRef) {
  return JSON.stringify({
    schema: 5, title: "Pictures", docId: "d" + "7".repeat(32),
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo", imageRef }],
    comments: []
  });
}

before(() => bootApp(scriptJson(intern(jpegBytes))), { timeout: 5000 });
after(closeApp);

function galleryDocument(gallery) {
  const seed = JSON.parse(scriptJson(null));
  Object.assign(seed.rows[0], gallery);
  return loadTestDocument(migrateRows(seed));
}

function picture(width) {
  const bytes = jpegBytes.slice();
  bytes[10] = width;
  const ref = intern(bytes);
  assert.ok(ref);
  return ref;
}

test("a Markdown export with pictures that the caller allows to bundle is named '(with images).zip'", async () => {
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  const made = await localFileMenuControls().buildFileData("md", "Pictures", { allowImageBundle: true });
  assert.equal(made.filename, "Pictures (with images).zip");
  assert.equal((await localFileMenuControls().buildFileData("md", "Pictures", {})).filename, "Pictures.md", "bundling is off unless the caller allows it");
});

test("the export dialog counts all the pictures each format includes", { timeout: 5000 }, async () => {
  const { exportSummary } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
  galleryDocument({ imageRef: picture(44), moreImages: [{ imageRef: picture(45) }, { imageRef: picture(46) }] });
  for (const action of ["export-pdf", "export-docx"]) {
    assert.match(exportSummary(action), /\b3 pictures included\b/);
  }
  assert.match(exportSummary("export-md"), /\b3 pictures in a zip\b/);
  assert.match(exportSummary("export-md-table"), /\b1 picture included\b/);
});

test("the export dialog names the Markdown ZIP when a video precedes the beat's only picture", { timeout: 5000 }, async () => {
  const { exportFileNameFor, exportSummary } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  galleryDocument({
    imageLinks: [{ href: "https://www.youtube.com/watch?v=abcdefghijk" }],
    moreImages: [{ imageRef: picture(45) }]
  });
  const files = localFileMenuControls();
  const base = files.exportBaseName();
  const made = await files.buildFileData("md", base, { allowImageBundle: true });
  assert.equal(made.filename, base + " (with images).zip");
  const archive = await zipRead(made.data.buffer);
  assert.equal(archive.names.filter((name) => name.startsWith("images/")).length, 1);
  assert.equal(exportFileNameFor("export-md"), made.filename);
  assert.match(exportSummary("export-md"), /\b1 picture in a zip\b/);
  assert.doesNotMatch(exportSummary("export-md-table"), /\bpictures? included\b/);
});
