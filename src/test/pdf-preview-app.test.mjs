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

const harbor = () => migrateRows({
  title: "Harbor",
  rows: [
    { id: "r1", audioText: "One", status: "todo" }, { id: "r2", audioText: "Two", status: "shot" },
    { id: "r3", audioText: "Three", status: "ready" }, { id: "r4", audioText: "Four", status: "shot" }
  ],
  sections: [{ id: "s1", name: "Quay", firstSceneId: "r2" }, { id: "s2", name: "Cafe", firstSceneId: "r4" }]
});

async function printedAndPreviewed(t, script) {
  loadTestDocument(script);
  const pages = [];
  t.mock.method(printDialog, "reserve", () => ({ ended: new Promise(() => {}), close() {},
    print: async html => { pages.push(html); return { opened: true, unavailablePictures: 0 }; } }));
  await localFileMenuControls().runExport("export-pdf");
  await delay(20);
  assert.equal(pages.length, 1);
  const printed = new DOMParser().parseFromString(pages[0], "text/html").getElementById("script");
  assert.ok(openExportDialog({ action: "export-pdf" }));
  t.after(closeExportDialog);
  return { script: printed, preview: document.getElementById("export-preview") };
}

test("the PDF preview of a script with no beats shows the summary line and the words the printed PDF has", async t => {
  const { script, preview } = await printedAndPreviewed(t, migrateRows({ title: "Blank", rows: [] }));
  assert.equal(texts(script, ":scope > p").length, 2, "setup: a summary line and one sentence are printed");
  assert.deepEqual(texts(preview, ".pv-title"), texts(script, "h1"));
  assert.deepEqual(texts(preview, ".pv-meta"), texts(script, ":scope > .print-meta"));
  assert.deepEqual(texts(preview, ".pv-para"), texts(script, ":scope > p:not(.print-meta)"));
  assert.equal(preview.querySelector(".pv-script"), null);
});

test("the PDF preview shows the title block, scene headings, columns and filmed rows the printed PDF has", async t => {
  const { script, preview } = await printedAndPreviewed(t, harbor());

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

test("the Splitpage preview draws the rundown strip, its counts and each beat's status lamp", t => {
  loadTestDocument(harbor());
  assert.ok(openExportDialog({ action: "export-splitpage" }));
  t.after(closeExportDialog);
  const preview = document.getElementById("export-preview");
  const statuses = ["todo", "shot", "ready", "shot"];
  const classes = selector => Array.from(preview.querySelectorAll(selector), el => el.className);

  assert.deepEqual(classes(".pv-rundown > .pv-rd"), statuses.map(id => "pv-rd pv-rd-" + id));
  assert.deepEqual(classes(".pv-sc .pv-st > .pv-lamp"), statuses.map(id => "pv-lamp pv-lamp-" + id));
  assert.deepEqual(texts(preview, ".pv-legend > span"), ["Filmed 2", "Ready 1", "To do 1"]);
  assert.deepEqual(classes(".pv-legend .pv-lamp"), ["shot", "ready", "todo"].map(id => "pv-lamp pv-lamp-" + id));
});
