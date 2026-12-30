import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

await bootApp();
after(closeApp);

const { printDialog } = await import("../bootstrap/wiring/ports/printing.ts");
const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
const { closeExportDialog, openExportDialog } = await import("../bootstrap/wiring/file-menu-export-controls.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");

const texts = (root, selector) => Array.from(root.querySelectorAll(selector), el => el.textContent.replace(/\s+/g, " ").trim());

test("the PDF preview shows the title block, scene headings, columns and filmed rows the printed PDF has", async t => {
  loadTestDocument(migrateRows({
    title: "Harbor",
    rows: [
      { id: "r1", audioText: "One", status: "todo" }, { id: "r2", audioText: "Two", status: "shot" },
      { id: "r3", audioText: "Three", status: "ready" }, { id: "r4", audioText: "Four", status: "shot" }
    ],
    sections: [{ id: "s1", name: "Quay", firstSceneId: "r2" }, { id: "s2", name: "Cafe", firstSceneId: "r4" }]
  }));
  const pages = [];
  t.mock.method(printDialog, "reserve", () => ({ ended: new Promise(() => {}), close() {},
    print: async html => { pages.push(html); return { opened: true, unavailablePictures: 0 }; } }));
  await localFileMenuControls().runExport("export-pdf");
  await delay(20);
  assert.equal(pages.length, 1);
  const script = new DOMParser().parseFromString(pages[0], "text/html").getElementById("script");

  assert.ok(openExportDialog({ action: "export-pdf" }));
  t.after(closeExportDialog);
  const preview = document.getElementById("export-preview");

  assert.equal(preview.querySelector(".pv-rundown, .pv-legend"), null, "the PDF has no rundown strip");
  assert.deepEqual(texts(preview, ".pv-title"), texts(script, "h1"));
  assert.deepEqual(texts(preview, ".pv-meta"), texts(script, ":scope > .print-meta"));
  assert.deepEqual(texts(preview, ".pv-sh > span"), texts(script, "thead tr:first-child th").slice(0, 4));
  assert.deepEqual(texts(preview, ".pv-section > *"), texts(script, ".script-section th > span"));
  const rows = Array.from(script.querySelectorAll("tbody tr"));
  assert.deepEqual(Array.from(preview.querySelectorAll(".pv-sc"), el => el.classList.contains("pv-shot")),
    rows.map(row => row.classList.contains("shot-done")));
  assert.equal(preview.querySelector(".pv-lamp"), null, "the PDF names a status without a lamp");
  assert.ok(preview.querySelector(".pv-script-pdf"));
});
