import test from "node:test";
import assert from "node:assert/strict";
import type { WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";
import { createPostPlaces } from "../../../src/features/tags/post-places.ts";
import { POST_SHEET_COLUMNS, createPostSheetViews } from "../../../src/features/tags/post-sheet.ts";
import { beatScope, click, rowKeys, settle, sheetFixture } from "./sheet-support.ts";

function views(h: ReturnType<typeof sheetFixture>) {
  const set = createPostSheetViews(h.ports);
  const byId = (id: string) => {
    const view = set.views.find(item => item.id === id);
    if (!view) throw new Error("missing view " + id);
    return view;
  };
  return { set, byId };
}

test("post views are All post, VFX, Music & SFX and Assets, and fit the workspace contract", () => {
  const h = sheetFixture();
  const { set } = views(h);
  const asWorkspace: readonly WorkspaceView[] = set.views;
  assert.deepEqual(asWorkspace.map(view => [view.id, view.label, view.count?.()]),
    [["all", "All post", 3], ["vfx", "VFX & graphics", 2], ["sound", "Music & SFX", 1], ["assets", "Assets & paths", 2]]);
  set.dispose();
});

test("All post lists only VFX and sound, grouped by category, with the movable post columns", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("all").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion", "sound boom", "vfx title card"]);
  assert.deepEqual([...h.list.querySelectorAll("tr.sgrp")].map(row => row.textContent),
    ["VFX & graphics (1 · 1 remaining)", "Music & SFX (1 · 1 remaining)", "Not in the script (1 · 1 remaining)"]);
  const heads = [...h.list.querySelectorAll<HTMLElement>("th[data-col-tbl]")];
  assert.deepEqual(heads.map(th => [th.dataset["colTbl"], th.dataset["colId"], th.firstChild?.textContent]),
    POST_SHEET_COLUMNS.map(def => ["post", def.id, def.label]));
  assert.ok(heads.every(th => th.draggable && th.querySelector(".col-resizer")));
  set.dispose();
});

test("an empty post tab says what it lacks, and says there are no post items only when there are none", () => {
  const h = sheetFixture();
  const sounds = h.doc.productionTags.filter(tag => tag?.cat === "sound").map(tag => ({ ...tag, path: "" }));
  const doc = { ...h.doc, rows: [], productionTags: sounds as typeof h.doc.productionTags };
  const set = createPostSheetViews({ ...h.ports, document: { ...h.ports.document, current: () => doc } });
  const empty = (at: number) => {
    set.views[at]?.render(h.list, h.ctx);
    return h.list.querySelector(".sec-empty")?.textContent;
  };
  assert.deepEqual([empty(1), empty(3)], ["No VFX or graphics yet.", "No items with a file path or link yet."]);
  const none = createPostSheetViews({ ...h.ports, document: { ...h.ports.document,
    current: () => ({ ...h.doc, rows: [], productionTags: [] }) } });
  none.views[2]?.render(h.list, h.ctx);
  assert.match(h.list.querySelector(".sec-empty")?.textContent ?? "", /^No post items or assets yet\./);
  set.dispose();
  none.dispose();
});

test("the VFX, sound and assets views filter their rows", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("vfx").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion", "vfx title card"]);
  assert.deepEqual([...h.list.querySelectorAll("tr.sgrp")].map(row => row.textContent), ["Not in the script (1 · 1 remaining)"]);
  byId("sound").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["sound boom"]);
  byId("assets").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion", "sound boom"]);
  assert.equal(byId("assets").hasItem?.("vfx title card"), false);
  assert.equal(byId("all").hasItem?.("prop hat"), false);
  set.dispose();
});

test("path cells open links in the browser and local paths in the file manager without opening the inspector", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("all").render(h.list, h.ctx);
  const link = h.list.querySelector('[data-path-cell="vfx explosion"] .path-link');
  assert.equal(link?.querySelector("use")?.getAttribute("href"), "#i-link");
  click(link?.querySelector(".path-txt"));
  const local = h.list.querySelector('[data-path-cell="sound boom"] .path-link');
  assert.equal(local?.querySelector("use")?.getAttribute("href"), "#i-folder");
  click(local);
  assert.deepEqual(h.calls, [["link", "https://example.com/explosion"], ["reveal", "edit/sfx/boom.wav"]]);
  assert.deepEqual(h.shell.opened, []);
  assert.equal(h.list.querySelector('[data-path-cell="vfx title card"]')?.textContent, "No file linked");
  click(h.list.querySelector('tr.srow[data-key="vfx title card"] td'));
  assert.deepEqual(h.shell.opened, ["vfx title card"]);
  set.dispose();
});

test("the inspector shows the item's beat with its Visual and Audio text", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const all = byId("all");
  all.render(h.list, h.ctx);
  const column = (kind: string) => h.inspectorHost.querySelector('[data-beat-col="' + kind + '"] .beat-col-text');
  all.inspectItem?.(h.inspectorHost, "vfx explosion");
  assert.equal(h.inspectorHost.querySelector(".beat-head")?.textContent, "Beat A.3");
  assert.equal(column("visual")?.textContent, "Explosion Drone");
  assert.equal(column("audio")?.textContent, "Three");
  assert.equal(h.inspectorHost.querySelectorAll(".tag-sample").length, 2);
  assert.equal(h.inspectorHost.querySelector(".tag-anchor"), null);
  all.inspectItem?.(h.inspectorHost, "vfx title card");
  assert.equal(h.inspectorHost.querySelector(".beat-preview"), null);
  set.dispose();
});

test("a VFX item in several beats is one row per beat, showing the words tagged there, and each row writes to its own place", () => {
  const h = sheetFixture();
  const doc = { ...h.doc, rows: h.doc.rows.map(row => row.id === "r1" ? { ...row, visualText: h.tagged("vfx", "Explosion", "a big explosion") } : row) };
  const set = createPostSheetViews({ ...h.ports, document: { ...h.ports.document, current: () => doc } });
  const vfx = set.views[1];
  assert.ok(vfx);
  vfx.render(h.list, h.ctx);
  const cells = (col: string) => [...h.list.querySelectorAll('td[data-col="' + col + '"]')].map(cell => cell.textContent);
  assert.deepEqual([cells("element"), cells("beats")], [["a big explosion", "Explosion", "Title card"], ["A.1", "A.3", "Not in script"]]);
  const [first = "", second = "", third = ""] = rowKeys(h.list);
  assert.equal(new Set([first, second, third]).size, 3);
  click(h.list.querySelectorAll("[data-status-key]")[1]);
  assert.deepEqual(h.calls.at(-1), ["status", second, null]);
  vfx.inspectItem?.(h.inspectorHost, first);
  assert.equal(h.inspectorHost.querySelector(".beat-head")?.textContent, "Beat A.1");
  assert.equal(h.inspectorHost.querySelector(".insp-title")?.textContent, "a big explosion");
  assert.equal(h.inspectorHost.querySelector('[data-act="rename"]'), null);
  vfx.inspectItem?.(h.inspectorHost, third);
  assert.ok(h.inspectorHost.querySelector('[data-act="rename"]'));
  h.shell.scope = beatScope("Beat A.3", "r3");
  vfx.render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [second]);
  set.dispose();
});

test("a sound cue in several beats steps through them, and a beat filter picks the beat shown", () => {
  const h = sheetFixture();
  const doc = { ...h.doc, rows: h.doc.rows.map(row => ["r1", "r4"].includes(row.id) ? { ...row, visualText: h.cue("SFX: Boom") } : row) };
  const set = createPostSheetViews({ ...h.ports, document: { ...h.ports.document, current: () => doc } });
  const all = set.views[0];
  assert.ok(all);
  const head = () => h.inspectorHost.querySelector(".beat-head")?.textContent;
  const audio = () => h.inspectorHost.querySelector('[data-beat-col="audio"] .beat-col-text')?.textContent;
  all.render(h.list, h.ctx);
  all.inspectItem?.(h.inspectorHost, "sound boom");
  assert.deepEqual([head(), audio()], ["Beat A.1‹1 of 2›", "One"]);
  click(h.inspectorHost.querySelector('[data-act="beat-next"]'));
  assert.deepEqual([head(), audio()], ["Beat A.4‹2 of 2›", "Four"]);
  all.refreshInspector?.(h.inspectorHost, "sound boom");
  assert.equal(audio(), "Four");
  click(h.inspectorHost.querySelector('[data-act="beat-next"]'));
  assert.equal(audio(), "One");
  h.shell.scope = beatScope("Beat A.4", "r4");
  all.refreshInspector?.(h.inspectorHost, "sound boom");
  assert.deepEqual([head(), audio()], ["Beat A.4", "Four"]);
  set.dispose();
});

test("the inspector path field writes live, syncs the table cell and routes Open by kind", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const all = byId("all");
  all.render(h.list, h.ctx);
  all.inspectItem?.(h.inspectorHost, "vfx title card");
  const host = h.inspectorHost;
  assert.match(host.querySelector('label[for$="-notes"]')?.textContent ?? "", /Edit notes & links/);
  const open = () => host.querySelector<HTMLButtonElement>('[data-act="open-path"]');
  assert.equal(open()?.disabled, true);
  const input = host.querySelector<HTMLInputElement>('[data-field="path"]');
  if (!input) throw new Error("no path field");
  const W = h.win as Window & typeof globalThis;
  input.focus();
  input.value = "edit/gfx/title.mogrt";
  input.dispatchEvent(new W.Event("input", { bubbles: true }));
  assert.deepEqual(h.calls.at(-1), ["path", "vfx title card", "edit/gfx/title.mogrt", false]);
  assert.equal(h.list.querySelector('[data-path-cell="vfx title card"] .path-link')?.getAttribute("data-path"), "edit/gfx/title.mogrt");
  assert.equal(open()?.disabled, false);
  assert.equal(open()?.querySelector("use")?.getAttribute("href"), "#i-folder");
  click(open());
  assert.deepEqual(h.calls.at(-1), ["reveal", "edit/gfx/title.mogrt"]);
  input.value = "https://example.com/title";
  input.dispatchEvent(new W.Event("input", { bubbles: true }));
  assert.equal(open()?.querySelector("use")?.getAttribute("href"), "#i-link");
  click(open());
  assert.deepEqual(h.calls.at(-1), ["link", "https://example.com/title"]);

  input.setSelectionRange(2, 6);
  all.refreshInspector?.(host, "vfx title card");
  const again = host.querySelector<HTMLInputElement>('[data-field="path"]');
  assert.equal(again?.value, "https://example.com/title");
  assert.equal(h.win.document.activeElement, again);
  assert.deepEqual([again?.selectionStart, again?.selectionEnd], [2, 6]);
  input.dispatchEvent(new W.FocusEvent("focusout", { bubbles: true }));
  set.dispose();
});

test("clearing an asset path keeps the row and inspector available while editing", { timeout: 5000 }, (t) => {
  const h = sheetFixture();
  let doc = h.doc;
  const post = createPostSheetViews({
    ...h.ports,
    document: { ...h.ports.document, current: () => doc },
    writers: {
      ...h.writers,
      setPath: (key, path) => {
        assert.equal(key, "sound boom");
        doc = { ...doc, productionTags: doc.productionTags.map(tag => tag?.name === "Boom" ? { ...tag, path } : tag) };
        shell.render();
      }
    }
  });
  const host = h.win.document.createElement("section");
  h.win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "post", getViewId: () => "assets", setViewId() {}, getViews: () => post.views });
  t.after(() => { shell.dispose(); post.dispose(); h.win.close(); });
  const pathBox = () => host.querySelector<HTMLInputElement>('.tag-insp [data-field="path"]');
  const writePath = (value: string) => {
    const box = pathBox();
    assert.ok(box);
    box.value = value;
    box.dispatchEvent(new h.win.Event("input", { bubbles: true }));
  };
  shell.openInspector("sound boom");
  pathBox()?.focus();
  writePath("");
  assert.equal(shell.inspectedId(), "sound boom");
  assert.equal(h.win.document.activeElement, pathBox());
  assert.ok(rowKeys(host).includes("sound boom"));
  writePath("edit/sfx/new-boom.wav");
  assert.equal(host.querySelector('[data-path-cell="sound boom"] .path-link')?.getAttribute("data-path"), "edit/sfx/new-boom.wav");
  writePath("");
  shell.closeInspector();
  assert.deepEqual(rowKeys(host), ["vfx explosion"]);
});

test("a held path draft refills the path field", () => {
  const h = sheetFixture();
  h.drafts.set("path|vfx explosion", "edit/draft.mov");
  const { set, byId } = views(h);
  byId("all").inspectItem?.(h.inspectorHost, "vfx explosion");
  const input = h.inspectorHost.querySelector<HTMLInputElement>('[data-field="path"]');
  assert.equal(input?.value, "edit/draft.mov");
  assert.equal(input?.getAttribute("data-unsaved"), "true");
  set.dispose();
});

test("Browse… picks a file and writes it through setPath", async () => {
  const h = sheetFixture({ picked: "D:/media/glow.mov" });
  const { set, byId } = views(h);
  const all = byId("all");
  all.render(h.list, h.ctx);
  all.inspectItem?.(h.inspectorHost, "vfx title card");
  click(h.inspectorHost.querySelector('[data-act="browse"]'));
  await settle();
  assert.equal(h.picks(), 1);
  assert.deepEqual(h.calls.at(-1), ["path", "vfx title card", "D:/media/glow.mov", true]);
  assert.equal(h.list.querySelector('[data-path-cell="vfx title card"] .path-link')?.getAttribute("data-path"), "D:/media/glow.mov");
  set.dispose();
});

test("a cancelled pick writes nothing, and Browse… is hidden when picking is unavailable", async () => {
  const cancelled = sheetFixture({ picked: null });
  const first = views(cancelled);
  first.byId("all").inspectItem?.(cancelled.inspectorHost, "vfx title card");
  click(cancelled.inspectorHost.querySelector('[data-act="browse"]'));
  await settle();
  assert.deepEqual(cancelled.calls, []);
  first.set.dispose();

  const h = sheetFixture({ canPick: false });
  const { set, byId } = views(h);
  byId("all").inspectItem?.(h.inspectorHost, "vfx title card");
  assert.ok(h.inspectorHost.querySelector('[data-act="open-path"]'));
  assert.equal(h.inspectorHost.querySelector('[data-act="browse"]'), null);
  set.dispose();
});

test("Add post asset creates the item with its path and the view's category", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const submit = (view: string, name: string, path: string, cat?: string) => {
    const v = byId(view);
    v.render(h.list, h.ctx);
    click(h.list.querySelector('[data-add="start"]'));
    v.render(h.list, h.ctx);
    const form = h.list.querySelector<HTMLFormElement>("form[data-add-form]");
    if (!form) throw new Error("no form");
    (form.elements.namedItem("name") as HTMLInputElement).value = name;
    (form.elements.namedItem("path") as HTMLInputElement).value = path;
    if (cat) (form.elements.namedItem("cat") as HTMLSelectElement).value = cat;
    form.dispatchEvent(new (h.win as Window & typeof globalThis).Event("submit", { bubbles: true, cancelable: true }));
  };
  submit("sound", "Theme", "https://example.com/theme");
  assert.deepEqual(h.calls.at(-1), ["add", "sound", "Theme", "https://example.com/theme"]);
  submit("all", "LUT grade", "", "vfx");
  assert.deepEqual(h.calls.at(-1), ["add", "vfx", "LUT grade", ""]);
  submit("all", "Stinger", "edit/sfx/stinger.wav", "sound");
  assert.deepEqual(h.calls.at(-1), ["add", "sound", "Stinger", "edit/sfx/stinger.wav"]);
  set.dispose();
});

test("bulk status looks up the selected Post places in one pass over the script", () => {
  const h = sheetFixture();
  const { productionReaders } = h.ports.text;
  let reads = 0;
  const places = createPostPlaces({
    ...h.ports,
    text: { ...h.ports.text, productionReaders: {
      ...productionReaders,
      tagsInField: html => { reads++; return productionReaders.tagsInField(html); }
    } }
  });
  const ids = places.entries().map(item => item.key);
  assert.deepEqual(ids, ["vfx explosion", "sound boom", "vfx title card"]);
  const rows = h.doc.rows.map(row => row.id === "r1" ? { ...row, visualText: h.tagged("vfx", "Explosion", "Flash") } : row);
  h.document.edit({ ...h.doc, rows });
  reads = 0;
  places.writers.setStatusOf(ids, "have", 2);
  const original = JSON.stringify(["vfx explosion", "r3", "visualText"]);
  assert.deepEqual(h.calls, [["status-of", [original, "sound boom", "vfx title card"], "have"]]);
  assert.deepEqual(h.notShown, [2]);
  assert.equal(reads, rows.length * 2);
});

test("post selection uses its own bulk bar and the post column layout", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const vfx = byId("vfx");
  h.shell.selectMode = true;
  vfx.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="vfx explosion"]'));
  vfx.renderBulkBar?.(h.bulkHost, { exitSelect: () => {} });
  click(h.bulkHost.querySelector('[data-bulk="have"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["vfx explosion"], "have"]);
  vfx.onExitSelect?.();
  h.columns.write("post", { order: ["path", "element", "status", "beats", "owner", "notes"], widths: {} }, POST_SHEET_COLUMNS);
  assert.equal(vfx.isColsCustom?.(), true);
  vfx.resetCols?.();
  assert.equal(vfx.isColsCustom?.(), false);
  set.dispose();
});

test("post counts a pick the search hides as not shown, and the bulk action still marks it", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const vfx = byId("vfx");
  h.shell.selectMode = true;
  vfx.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="vfx explosion"]'));
  click(h.list.querySelector('[data-select-key="vfx title card"]'));
  const bar = () => {
    vfx.render(h.list, h.ctx);
    h.bulkHost.replaceChildren();
    vfx.renderBulkBar?.(h.bulkHost, { exitSelect: () => {} });
    return h.bulkHost.querySelector(".sheet-bulk strong")?.textContent;
  };
  h.shell.query = "title";
  assert.equal(bar(), "2 selected, 1 not shown");
  click(h.bulkHost.querySelector('[data-bulk="have"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["vfx explosion", "vfx title card"], "have"]);
  assert.deepEqual(h.notShown, [1]);
  h.shell.query = "";
  assert.equal(bar(), "2 selected");
  set.dispose();
});

test("dispose stops path clicks and inspector writes", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const all = byId("all");
  all.render(h.list, h.ctx);
  all.inspectItem?.(h.inspectorHost, "sound boom");
  set.dispose();
  click(h.list.querySelector(".path-link"));
  click(h.inspectorHost.querySelector('[data-act="open-path"]'));
  assert.deepEqual(h.calls, []);
});

test("a beat or scene filter keeps only the post elements those beats need, on every post view", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  h.shell.scope = beatScope("Beat A.3", "r3");
  byId("all").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion"]);
  byId("assets").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion"]);
  byId("sound").render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".sec-empty")?.textContent, "No post items or assets needed for Beat A.3.");
  assert.equal(byId("all").hasItem?.("sound boom", h.shell.scope), false);
  assert.equal(byId("all").hasItem?.("sound boom", null), true);
  h.shell.scope = beatScope("Scene A", "r3", "r4");
  byId("all").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion", "sound boom"]);
  byId("vfx").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), ["vfx explosion"]);
  set.dispose();
});
