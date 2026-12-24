import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { saveChanges, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { mergeBase, currentDocument } from "../bootstrap/wiring/session-owner.ts";

await bootApp();
after(closeApp);

const { exportFormats } = await import("../bootstrap/wiring/export-registry.ts");
const { commandResults, openCommandMenu, closeCommandMenu } = await import("../features/command-menu/command-menu.ts");
const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
const {
  closeExportDialog, exportAgain, exportAgainItemState, exportActionReason, exportFileNameFor, exportSummary, lastExportAction,
  openExportDialog
} = await import("../bootstrap/wiring/file-menu-export-controls.ts");

const CARD = { id: "demo", group: "part", name: "Demo sheet", ext: ".demo", icon: "i-file", purpose: "A throwaway format for the test" };

function delivered() {
  const files = [];
  const make = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  const click = window.HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { files.push({ blob }); return "blob:registry/" + files.length; };
  URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { files[files.length - 1].name = this.download; };
  return {
    files,
    restore() {
      URL.createObjectURL = make;
      URL.revokeObjectURL = revoke;
      window.HTMLAnchorElement.prototype.click = click;
    }
  };
}

function demoExporter(extra = {}) {
  const built = [];
  return {
    built,
    decl: {
      id: "demo-sheet",
      action: "export-demo-sheet",
      card: "demo",
      name: "Demo sheet",
      menuLabel: "Demo sheet (.demo)",
      words: "zebra stripes",
      fileName: (base) => base + " - demo.demo",
      build: (ctx, base) => {
        built.push({ title: ctx.doc.title, frozen: Object.isFrozen(ctx.doc), base, allowImageBundle: ctx.options.allowImageBundle });
        return { data: "demo of " + ctx.doc.title };
      },
      ...extra
    }
  };
}

function exportItems(query) {
  return commandResults(query).filter((g) => g.group === "Export").flatMap((g) => g.items);
}

test("one provider and one registration put a new exporter in the menu, the palette, the dialog and Export Again", async () => {
  const demo = demoExporter();
  const docBefore = JSON.stringify(currentDocument());
  const dirtyBefore = unsavedChanges();
  const baseBefore = JSON.stringify(mergeBase());
  const seqBefore = saveChanges();
  const idBefore = currentDocument().docId;
  const files = delivered();
  const dropCard = exportFormats.defineCard(CARD);
  const drop = exportFormats.register(demo.decl);
  try {
    const button = document.querySelector('#file-menu .menu-hidden-actions [data-file-action="export-demo-sheet"]');
    assert.ok(button, "a menu entry is drawn from the declaration");
    assert.equal(button.textContent, "Demo sheet (.demo)");
    assert.equal(document.querySelectorAll('#file-menu .menu-hidden-actions [data-file-action]').length, 17);

    assert.equal(document.querySelectorAll('#file-menu [data-file-action="export-narration-docx"]').length, 1);
    const listed = exportItems("zebra");
    assert.deepEqual(listed.map((i) => i.cmd.id), ["export-demo-sheet"], "the palette finds it by its words");
    assert.equal(listed[0].view.label, "Export as Demo sheet");
    assert.equal(listed[0].view.disabled, false);

    assert.equal(openExportDialog({ action: "export-demo-sheet" }), true);
    assert.ok(document.querySelector('.export-card[data-format="demo"]'), "the dialog draws a card");
    assert.equal(document.querySelector('input[name="export-format"]:checked').value, "demo");
    assert.equal(document.getElementById("export-go").textContent, "Export Demo sheet");
    assert.equal(document.getElementById("export-filename").textContent, localFileMenuControls().exportBaseName() + " - demo.demo");
    assert.equal(exportFileNameFor("export-demo-sheet"), localFileMenuControls().exportBaseName() + " - demo.demo");
    assert.equal(typeof exportSummary("export-demo-sheet"), "string");

    document.getElementById("export-go").click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(files.files.map((f) => f.name), [localFileMenuControls().exportBaseName() + " - demo.demo"], "the dialog ran the provider");
    assert.equal(await files.files[0].blob.text(), "demo of " + currentDocument().title);
    assert.deepEqual(demo.built.map((b) => [b.frozen, b.allowImageBundle]), [[true, true]], "the provider got the captured, frozen document");
    assert.equal(lastExportAction(), "export-demo-sheet", "the choice is remembered by its action id");
    assert.ok(document.getElementById("export-modal").hidden);

    assert.equal(exportAgainItemState().label, "Export again as Demo sheet");
    exportAgain();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(files.files.length, 2, "Export Again ran it");

    const [item] = exportItems("zebra");
    item.cmd.run();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(files.files.length, 3, "the palette ran it");

    button.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(files.files.length, 4, "the menu entry ran it");

    assert.equal(JSON.stringify(currentDocument()), docBefore, "exporting left the document as it was");
    assert.equal(unsavedChanges(), dirtyBefore);
    assert.equal(JSON.stringify(mergeBase()), baseBefore, "no baseline was confirmed");
    assert.equal(saveChanges(), seqBefore);
    assert.equal(currentDocument().docId, idBefore);
  } finally {
    closeExportDialog();
    files.restore();
    drop();
    dropCard();
  }
  assert.equal(document.querySelector('[data-file-action="export-demo-sheet"]'), null, "unregistering removes the menu entry");
  assert.deepEqual(exportItems("zebra"), []);
  assert.equal(lastExportAction(), null, "an action nobody registers is not offered again");
  assert.equal(exportAgainItemState().hidden, true);
  assert.equal(document.querySelectorAll('#file-menu .menu-hidden-actions [data-file-action]').length, 16);
});

test("an exporter's own availability reason greys it out everywhere", async () => {
  let reason = "Nothing to demo yet";
  const demo = demoExporter({ reason: () => reason });
  const files = delivered();
  const dropCard = exportFormats.defineCard(CARD);
  const drop = exportFormats.register(demo.decl);
  try {
    assert.equal(exportActionReason("export-demo-sheet"), reason);
    const [item] = exportItems("zebra");
    assert.equal(item.view.disabled, true);
    assert.equal(item.view.why, reason);
    openExportDialog({ action: "export-demo-sheet" });
    assert.equal(document.getElementById("export-go").disabled, true);
    assert.equal(document.getElementById("export-why").textContent, reason);
    assert.equal(document.querySelector('.export-card[data-format="demo"]').classList.contains("is-unavailable"), true);
    closeExportDialog();
    reason = "";
    assert.equal(exportActionReason("export-demo-sheet"), "");
    assert.equal(exportItems("zebra")[0].view.disabled, false);
  } finally {
    closeExportDialog();
    files.restore();
    drop();
    dropCard();
  }
  assert.equal(files.files.length, 0);
});

test("command menu reuses the export snapshot while its query changes", t => {
  const scrollIntoView = window.Element.prototype.scrollIntoView;
  window.Element.prototype.scrollIntoView = () => {};
  const captures = [];
  const demo = demoExporter({ reason: doc => { captures.push(doc); return ""; } });
  const dropCard = exportFormats.defineCard(CARD);
  const drop = exportFormats.register(demo.decl);
  t.after(() => {
    closeCommandMenu(false);
    window.Element.prototype.scrollIntoView = scrollIntoView;
    drop();
    dropCard();
  });
  assert.equal(openCommandMenu(), true);
  const input = document.getElementById("cmdk-input");
  const onOpen = captures.at(-1);
  assert.ok(onOpen);
  for (const query of ["z", "zebra"]) {
    input.value = query;
    input.dispatchEvent(new window.Event("input"));
    assert.equal(document.querySelector('#cmdk-list [data-cmd="export-demo-sheet"]').getAttribute("aria-disabled"), null);
  }
  assert.ok(captures.length >= 3);
  assert.ok(captures.every(doc => doc === onOpen));
});

test("the file name comes from the exporter that built the bytes, even if its registration changes mid-build", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const demo = demoExporter({
    build: async () => {
      await held;
      return { data: "bytes from the first registration" };
    }
  });
  const dropCard = exportFormats.defineCard(CARD);
  const drop = exportFormats.register(demo.decl);
  let dropOther = () => {};
  try {
    const pending = localFileMenuControls().buildFileData("demo-sheet", "report");
    drop();
    dropOther = exportFormats.register({
      ...demo.decl,
      fileName: (base) => base + " - replacement.demo",
      build: () => ({ data: "bytes from the replacement" })
    });
    release();
    const made = await pending;
    assert.equal(made.data, "bytes from the first registration");
    assert.equal(made.filename, "report - demo.demo", "the name follows the exporter that made the bytes, not the replacement");
  } finally {
    release();
    dropOther();
    drop();
    dropCard();
  }

  let release2;
  const held2 = new Promise((resolve) => { release2 = resolve; });
  const dropCard2 = exportFormats.defineCard(CARD);
  const drop2 = exportFormats.register(demoExporter({ build: async () => { await held2; return { data: "x" }; } }).decl);
  try {
    const pending = localFileMenuControls().buildFileData("demo-sheet", "report");
    drop2();
    release2();
    const made = await pending;
    assert.equal(made.filename, "report - demo.demo", "unregistering mid-build does not change the name either");
  } finally {
    release2();
    drop2();
    dropCard2();
  }
});

test("a second variant joins an existing card as one more choice", () => {
  const stacked = exportFormats.byAction("export-md");
  assert.ok(stacked);
  const drop = exportFormats.register({
    id: "md-demo", action: "export-md-demo", card: "md", choice: { value: "demo", label: "Demo shape" },
    name: "Markdown, demo", menuLabel: "Markdown, demo (.md)", fileName: (base) => base + " - demo.md",
    build: () => ({ data: "demo" })
  });
  try {
    assert.deepEqual(exportFormats.card("md")?.variants.map((v) => v.choice?.value), ["stacked", "table", "demo"]);
    openExportDialog({ action: "export-md-demo" });
    assert.deepEqual(
      Array.from(document.querySelectorAll('#export-options input[name="export-choice"]')).map((i) => i.value),
      ["stacked", "table", "demo"]);
    assert.equal(document.getElementById("export-go").textContent, "Export Markdown, demo");
  } finally {
    closeExportDialog();
    drop();
  }
  assert.deepEqual(exportFormats.card("md")?.variants.map((v) => v.choice?.value), ["stacked", "table"]);
});

test("only the Splitpage script card offers the script's files, and in the browser it does not offer them at all", () => {
  try {
    openExportDialog({ action: "export-splitpage" });
    assert.equal(document.querySelector('input[name="export-format"]:checked').value, "splitpage");
    assert.equal(document.querySelector('#export-options [data-toggle="files"]'), null, "the browser cannot read the files, so the option is not drawn");
    assert.equal(document.getElementById("export-options").hidden, true);
    assert.equal(document.getElementById("export-filename").textContent, localFileMenuControls().exportBaseName() + ".splitpage");
    assert.equal(document.getElementById("export-go").textContent, "Export Splitpage script");
    assert.equal(exportFormats.card("splitpage")?.toggle?.id, "files");
    for (const card of exportFormats.cards()) {
      if (card.id === "splitpage") continue;
      assert.notEqual(card.toggle?.id, "files", card.id + " keeps no links, so it has no files option");
    }
    const request = localFileMenuControls().exportRequest("splitpage", { files: true });
    assert.equal(request.options.files, false, "a files option asked for where it is not offered reads as off");
  } finally {
    closeExportDialog();
  }
});

test("an offered card toggle is drawn, and its detail joins the summary only while it is on", async () => {
  let on = false;
  let asked = 0;
  const dropCard = exportFormats.defineCard({ ...CARD, group: "whole",
    toggle: { id: "files", label: "Include the demo files", on: () => on, set: (v) => { on = v; }, offered: () => true,
              detail: async () => { asked++; return "3 files (1.0 KB)"; } } });
  const drop = exportFormats.register(demoExporter().decl);
  try {
    openExportDialog({ action: "export-demo-sheet" });
    const box = document.querySelector('#export-options input[data-toggle="files"]');
    assert.ok(box, "the toggle is drawn on a card with no choices");
    assert.equal(document.getElementById("export-options").hidden, false);
    assert.equal(box.checked, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(asked, 0, "no detail is asked for while the toggle is off");
    box.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(on, true);
    assert.equal(asked, 1);
    assert.match(document.getElementById("export-summary").textContent, / · 3 files \(1\.0 KB\)$/);
  } finally {
    closeExportDialog();
    drop();
    dropCard();
  }
});

test("the byte-capture matrix lists every registered file builder, so a new format cannot skip its cases", () => {
  const matrix = readFileSync(new URL("./m4-matrix-exports.test.mjs", import.meta.url), "utf8");
  const kinds = new Set((/const KINDS = \[([^\]]*)\]/.exec(matrix) || ["", ""])[1].match(/"[^"]+"/g)?.map((k) => k.slice(1, -1)));
  const registered = exportFormats.exporters().filter((e) => e.build).map((e) => e.id).concat(["txt"]);
  assert.deepEqual(registered.filter((id) => !kinds.has(id)), [], "add the new exporter to KINDS in m4-matrix-exports.test.mjs");
});
