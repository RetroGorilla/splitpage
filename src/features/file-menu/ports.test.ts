import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createExportRegistry } from "../../application/export/registry.ts";
import type { ExportAssets } from "../../application/export/assets.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import { buildExportDocument } from "../../core/document/export-document.ts";
import { migrateRows } from "../../core/migrate.ts";
import { fakeMigration } from "../../../tests/core/migrate-ports.ts";
import { fakeNotices } from "../../../tests/features/fakes.ts";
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
  const source = migrateRows({ schema: 5, title: "Test", rows: [] }, fakeMigration().ports);
  const captured = buildExportDocument(source, "2026-10-23T12:00:00.000Z", { production: [], commentNumbers: {}, broll: [] });
  let current: ReturnType<DocumentReader["current"]> = source;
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
    held: [] as string[],
    loaded: Promise.resolve([] as string[]),
    loads: 0,
    assets: (shas: readonly string[]): ExportAssets => ({ shas, missing: [], picture: (sha) => shas.includes(sha) ? { bytes: new Uint8Array(1), mime: "image/png" } : null })
  };
  const ports: FileMenuExportPorts = {
    document: { current: () => current },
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
    capture: () => captured,
    pictures: {
      held: () => pictures.assets(pictures.held),
      load: () => { pictures.loads++; return pictures.loaded.then(pictures.assets); }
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
    loading: () => { current = null; } };
}

test("the dialog promises pictures only once their bytes load, and loads them once per opening", async () => {
  const h = harness();
  const sha = "a".repeat(64);
  h.registry.defineCard({ id: "md", group: "whole", name: "Markdown", ext: ".md", icon: "i-file", purpose: "Text", pictures: true });
  h.registry.register({ id: "md", action: "export-md", card: "md", name: "Markdown", menuLabel: "Markdown",
    bundlesPictures: true, pictureRefs: () => [sha, sha],
    fileName: (base, opts) => opts.imageBundle ? base + " (with images).zip" : base + ".md", build: () => ({ data: "" }) });
  const ports: FileMenuExportPorts = { ...h.ports, fileName: (format, opts) => h.registry.byId(format)?.fileName("Trip", opts) ?? "" };
  let arrive: (shas: string[]) => void = () => undefined;
  h.pictures.loaded = new Promise((resolve) => { arrive = resolve; });
  const dialog = mountExportDialog(ports);
  const text = (id: string) => document.getElementById(id)?.textContent ?? "";
  try {
    assert.equal(dialog.exportFileNameFor("export-md"), "Trip.md");
    assert.equal(h.pictures.loads, 0, "nothing loads until the dialog opens");
    dialog.openExportDialog({ action: "export-md" });
    assert.equal(text("export-filename"), "Trip.md");
    assert.match(text("export-summary"), /\b2 pictures left out — not available on this computer$/);
    document.querySelector<HTMLInputElement>('#export-formats input[value="pdf"]')?.dispatchEvent(new window.Event("change", { bubbles: true }));
    document.querySelector<HTMLInputElement>('#export-formats input[value="md"]')?.dispatchEvent(new window.Event("change", { bubbles: true }));
    arrive([sha]);
    await h.pictures.loaded;
    await Promise.resolve();
    assert.equal(text("export-filename"), "Trip (with images).zip");
    assert.match(text("export-summary"), /\b2 pictures in a zip beside it$/);
    assert.equal(h.pictures.loads, 1, "one load per opening, however often the dialog repaints");
    dialog.closeExportDialog();
    assert.equal(dialog.exportFileNameFor("export-md"), "Trip.md", "a closed dialog keeps nothing it loaded");
    h.pictures.held = [sha];
    dialog.openExportDialog({ action: "export-md" });
    assert.equal(text("export-filename"), "Trip (with images).zip", "pictures already in memory count at once");
    assert.equal(h.pictures.loads, 2);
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
