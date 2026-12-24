import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createExportRegistry } from "../../application/export/registry.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import { buildExportDocument } from "../../core/document/export-document.ts";
import { migrateRows } from "../../core/migrate.ts";
import { fakeMigration } from "../../../tests/core/migrate-ports.ts";
import { fakeDocument, fakeNotices } from "../../../tests/features/fakes.ts";
import { startExportDialog as mountExportDialog } from "./export-dialog.ts";
import type { FileMenuExportPorts } from "./ports.ts";

function harness() {
  document.body.innerHTML = '<button id="back">Back</button><div id="file-menu"><div class="menu-hidden-actions"></div></div>' +
    '<button id="menu-export-again"><span class="mi-label"></span><span class="mi-why"></span></button>' +
    '<div id="export-modal" hidden><div id="export-formats"></div><div id="export-options"></div>' +
    '<div id="export-preview"></div><div id="export-summary"></div><div id="export-filename"></div>' +
    '<div id="export-why"></div><button id="export-close"></button><button id="export-cancel"></button>' +
    '<button id="export-go"></button></div>';
  localStorage.clear();
  const source = migrateRows({ schema: 5, title: "Test", docId: "d" + "1".repeat(32), rows: [] }, fakeMigration().ports);
  let current: ReturnType<DocumentReader["current"]> = source;
  const capture = () => buildExportDocument(current ?? source, "2026-10-23T12:00:00.000Z", { production: [], commentNumbers: {}, broll: [] });
  const registry = createExportRegistry();
  registry.defineCard({ id: "pdf", group: "whole", name: "PDF", ext: ".pdf", icon: "i-pdf", purpose: "Print it" });
  registry.register({ id: "pdf", action: "export-pdf", card: "pdf", name: "PDF", menuLabel: "PDF",
    fileName: (base) => base + ".pdf", build: () => ({ data: "" }) });
  const notices = fakeNotices();
  const menuListeners = new Set<() => void>();
  const formatListeners = new Set<() => void>();
  const exported: string[] = [];
  const effects: string[][] = [];
  const pictures = {
    readable: new Set<string>(),
    loads: 0,
    settle: [] as (() => void)[]
  };
  const ports: FileMenuExportPorts = {
    document: { ...fakeDocument().document, current: () => current },
    text: { cellOf: () => [] },
    notices: notices.notices,
    menuItems: {
      setLabel: (_item, label) => { effects.push(["label", label]); },
      setReason: (_item, reason) => { effects.push(["reason", reason]); }
    },
    exports: {
      ...registry,
      onChange: (listener) => {
        formatListeners.add(listener);
        const off = registry.onChange(listener);
        return () => { formatListeners.delete(listener); off(); };
      }
    },
    capture,
    pictures: {
      readable: (sha) => pictures.readable.has(sha),
      load: () => { pictures.loads++; return new Promise<void>((resolve) => { pictures.settle.push(resolve); }); }
    },
    preview: {
      facts: () => ({ seconds: 0, runtime: "0:00", words: 0, date: "23 October", target: null, status: { todo: 0, ready: 0, shot: 0 } }),
      beats: () => [], breakdown: () => [], shots: () => [], runs: () => [], narration: () => [],
      meta: () => "", shotSummary: () => "", commentCount: () => 0,
      markdown: () => "", markdownTable: () => "", tagColor: () => null
    },
    fileName: () => "test.pdf",
    exportAction: (action) => { exported.push(action); return true; },
    printWorkflow: () => false,
    onMenuRefresh: (listener) => { menuListeners.add(listener); return () => { menuListeners.delete(listener); }; }
  };
  return { ports, registry, menuListeners, formatListeners, exported, effects, notices, pictures,
    loading: () => { current = null; },
    replace: (title: string) => { current = migrateRows({ schema: 5, title, docId: "d" + "2".repeat(32), rows: [] }, fakeMigration().ports); } };
}

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const element = (id: string) => {
  const found = document.getElementById(id);
  assert.ok(found, id);
  return found;
};

function pictureDialog() {
  const h = harness();
  h.registry.defineCard({ id: "md", group: "whole", name: "Markdown", ext: ".md", icon: "i-file", purpose: "Text", pictures: true });
  h.registry.register({ id: "md", action: "export-md", card: "md", name: "Markdown", menuLabel: "Markdown",
    bundlesPictures: true, pictureRefs: (doc) => typeof doc === "object" && doc !== null && "title" in doc && doc.title === "Test" ? [SHA, SHA] : [OTHER],
    fileName: (base, opts) => opts.imageBundle ? base + " (with images).zip" : base + ".md", build: () => ({ data: "" }) });
  const ports: FileMenuExportPorts = { ...h.ports, fileName: (format, opts) => h.registry.byId(format)?.fileName("Trip", opts) ?? "" };
  const dialog = mountExportDialog(ports);
  const text = (id: string) => document.getElementById(id)?.textContent ?? "";
  const repaint = () => {
    for (const id of ["pdf", "md"]) document.querySelector<HTMLInputElement>('#export-formats input[value="' + id + '"]')?.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  return { h, dialog, text, repaint };
}

test("the dialog counts only readable pictures, loads them once per opening and repaints when the load settles", async () => {
  const { h, dialog, text, repaint } = pictureDialog();
  try {
    assert.equal(dialog.exportFileNameFor("export-md"), "Trip.md");
    assert.equal(h.pictures.loads, 0, "nothing loads until the dialog opens");
    dialog.openExportDialog({ action: "export-md" });
    assert.equal(text("export-filename"), "Trip.md");
    assert.match(text("export-summary"), /\b2 pictures left out — not available on this computer$/);
    repaint();
    assert.equal(h.pictures.loads, 1, "one load per opening, however often the dialog repaints");
    h.pictures.readable.add(SHA);
    h.pictures.settle.shift()?.();
    await settled();
    assert.equal(text("export-filename"), "Trip (with images).zip");
    assert.match(text("export-summary"), /\b2 pictures in a zip beside it$/);
    dialog.closeExportDialog();
    dialog.openExportDialog({ action: "export-md" });
    assert.equal(text("export-filename"), "Trip (with images).zip", "pictures already readable count at once");
    assert.equal(h.pictures.loads, 2);
    h.pictures.readable.clear();
    repaint();
    assert.equal(text("export-filename"), "Trip.md", "every repaint asks again");
  } finally {
    dialog.dispose();
    localStorage.clear();
  }
});

test("a picture that arrives while the dialog is open counts at the next repaint, before the load settles", () => {
  const { h, dialog, text, repaint } = pictureDialog();
  try {
    dialog.openExportDialog({ action: "export-md" });
    assert.equal(text("export-filename"), "Trip.md");
    h.pictures.readable.add(SHA);
    repaint();
    assert.equal(text("export-filename"), "Trip (with images).zip");
    assert.match(text("export-summary"), /\b2 pictures in a zip beside it$/);
  } finally {
    dialog.dispose();
    localStorage.clear();
  }
});

test("a load from before the script was replaced does not repaint the new script's dialog", async () => {
  const { h, dialog, text } = pictureDialog();
  try {
    dialog.openExportDialog({ action: "export-md" });
    h.replace("Other");
    element("export-filename").textContent = "unpainted";
    h.pictures.readable.add(SHA);
    h.pictures.settle.shift()?.();
    await settled();
    assert.equal(text("export-filename"), "unpainted");
    assert.equal(dialog.exportFileNameFor("export-md"), "Trip.md", "the new script's picture is not readable");
    assert.match(dialog.exportSummary("export-md"), /\b1 picture left out — not available on this computer$/);
  } finally {
    dialog.dispose();
    localStorage.clear();
  }
});

test("Export pressed before the load settles waits for it, and runs with the dialog showing what it writes", async () => {
  const { h, dialog, text } = pictureDialog();
  try {
    dialog.openExportDialog({ action: "export-md" });
    element("export-go").click();
    element("export-go").click();
    await settled();
    assert.deepEqual(h.exported, [], "nothing runs while the pictures load");
    assert.equal(dialog.exportDialogOpen(), true);
    h.pictures.readable.add(SHA);
    h.pictures.settle.shift()?.();
    await settled();
    assert.deepEqual(h.exported, ["export-md"], "it runs once the load settles, once however often it was pressed");
    assert.equal(text("export-filename"), "Trip (with images).zip", "the dialog showed the zip that is written");
    assert.equal(dialog.exportDialogOpen(), false);
    h.pictures.readable.clear();
    dialog.openExportDialog({ action: "export-md" });
    element("export-go").click();
    dialog.closeExportDialog();
    h.pictures.settle.shift()?.();
    await settled();
    assert.deepEqual(h.exported, ["export-md"], "closing the dialog while it waits cancels the export");
  } finally {
    dialog.dispose();
    localStorage.clear();
  }
});

test("the dialog runs with shared port fakes and releases its listeners and subscriptions on remount", () => {
  const h = harness();
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    assert.ok(found);
    return found;
  };
  let dialog = mountExportDialog(h.ports);
  try {
    assert.equal(h.menuListeners.size, 1);
    assert.equal(h.formatListeners.size, 1);
    element("back").focus();
    assert.equal(dialog.openExportDialog(), true);
    assert.equal(element("export-filename").textContent, "test.pdf");
    assert.equal(dialog.exportDialogOpen(), true);
    element("export-modal").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(dialog.exportDialogOpen(), false);
    assert.equal(document.activeElement, element("back"));
    dialog.rememberExport("export-pdf");
    h.menuListeners.forEach((listener) => listener());
    assert.deepEqual(h.effects, [["label", "Export again as PDF"], ["reason", ""]]);
    dialog.openExportDialog();
    element("export-go").click();
    assert.deepEqual(h.exported, ["export-pdf"]);
    dialog.dispose();
    dialog.dispose();
    assert.equal(h.menuListeners.size, 0);
    assert.equal(h.formatListeners.size, 0);
    dialog =mountExportDialog(h.ports);
    dialog.openExportDialog();
    element("export-go").click();
    assert.deepEqual(h.exported, ["export-pdf", "export-pdf"]);
    h.registry.defineCard({ id: "demo", group: "part", name: "Demo", ext: ".demo", icon: "i-file", purpose: "Demo" });
    const remove = h.registry.register({ id: "demo", action: "export-demo", card: "demo", name: "Demo", menuLabel: "Demo",
      fileName: (base) => base + ".demo", build: () => ({ data: "" }) });
    assert.ok(document.querySelector('[data-file-action="export-demo"]'));
    dialog.rememberExport("export-demo");
    remove();
    assert.equal(dialog.lastExportAction(), null);
    assert.equal(dialog.exportAgainItemState().hidden, true);
    h.loading();
    assert.equal(dialog.openExportDialog(), false);
    assert.equal(h.notices.shown[0]?.message, "Still loading…");
  } finally {
    dialog.dispose();
    localStorage.clear();
  }
});
