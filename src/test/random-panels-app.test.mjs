// why: a random tester for the panels; env SEED, FROM, N, STEPS, MODES and REPLAY choose what runs
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, typeAt } from "./_solo-format4.mjs";
import { seededRandom } from "./merge-corpus.mjs";
import { menuItem } from "./_row-menu.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { handleImageFile } from "../bootstrap/wiring/rows.ts";
import { captureExportDocument } from "../bootstrap/wiring/export-capture.ts";
import { buildSplitpageFile, parseProjectFileState } from "../adapters/formats/project-file.ts";
import { openProductionPanel } from "../features/tags/panels.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { isRuledTagCategory } from "../core/document/tags.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
window.scrollTo = () => {};
window.print = () => {};
globalThis.CustomEvent = window.CustomEvent;
const onboarding = () => localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
onboarding();
await bootApp();
after(closeApp);

const env = process.env;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const tag = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${name}</span>`;
const source = () => ({ schema: 5, title: "Panels", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: `Open on ${tag("prop", "mug")} with ${tag("cast", "Ann")} in ${tag("location", "Barn")}.`,
      visualText: '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> City streets', paragraphStart: true },
    { id: "r2", audioText: `Then ${tag("gear", "Lens")} and ${tag("vfx", "Glow")} and ${tag("sound", "Boom")}.`, visualText: `See ${tag("prop", "mug")} now` },
    { id: "r3", audioText: `Back to ${tag("location", "Barn")} again ${tag("sound", "Boom")}.`, visualText: "Close up here", paragraphStart: true },
    { id: "r4", audioText: "Delta four five.", visualText: "" }],
  sections: [{ id: "s1", name: "Opening", firstSceneId: "r1" }, { id: "s2", name: "Middle", firstSceneId: "r3" }],
  brollShots: [
    { id: "b1", name: "City streets", origin: "script", status: "unshot" },
    { id: "b2", name: "Harbour", origin: "list", status: "unshot" }] });

const jpeg = salt => "data:image/jpeg;base64," + Buffer.from([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 20, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  salt & 255, salt >> 8 & 255, 0xFF, 0xD9]).toString("base64");

const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, sorted(value[k])])) : value;
const copy = value => JSON.parse(JSON.stringify(value));
const strip = doc => {
  const d = copy(doc);
  for (const key of ["docId", "schema", "savedAt", "updatedAt", "rev", "revision", "lastEditedBy", "lastEditedAt", "editor", "history", "appVersion"]) delete d[key];
  for (const list of [d.rows, d.productionTags, d.brollShots, d.comments, d.people, d.sections]) for (const item of list ?? []) {
    for (const key of ["editedAt", "editedBy", "updatedAt", "lastEditedAt", "lastEditedBy", "updatedBy"]) delete item[key];
    if (item.imageRef === null) delete item.imageRef;
  }
  for (const key of ["productionTags", "brollShots", "comments", "people", "sections"]) if (!d[key]?.length) delete d[key];
  // why: a script shot's stored name only repeats its line, and saving writes the line's words
  for (const shot of d.brollShots ?? []) if (shot.origin === "script") delete shot.name;
  if (d.packaging && !Object.values(d.packaging).some(v => v?.length)) delete d.packaging;
  return sorted(d);
};
const json = doc => JSON.stringify(strip(doc));
function diff(got, want, path = "", out = []) {
  if (JSON.stringify(got) === JSON.stringify(want) || out.length > 5) return out;
  if (got && want && typeof got === "object" && typeof want === "object") {
    for (const k of new Set([...Object.keys(got), ...Object.keys(want)])) diff(got[k], want[k], path + "." + k, out);
  } else out.push(path + ": got " + JSON.stringify(got)?.slice(0, 220) + " want " + JSON.stringify(want)?.slice(0, 220));
  return out;
}
const differs = (got, want) => diff(got, want).join("\n   ");

const ROOTS = ["#comment-modal", "#gallery-modal", "#workspace", "#broll-page", "#broll-panel", "#gear-panel", "#production-panel", "#comments-panel", "#beat-panel", ".tag-field"];
const SKIP_TEXT = /^(CSV|Print|Browse…|Choose media folder…|Copy|Packing list|Open)$/;
const SKIP = [".sheet-clear-never", ".pk-add", ".pk-add-tile", "[data-gact=add]", "[data-gact=open]", "[data-gact=link]", "[data-gact^=media]", "[data-gact=play]", "[data-gact=retry-thumb]",
  "[data-act=open-path]", "[data-act=open-url]", "[data-act=browse]", "[data-act=copy-ready]", "[data-action^=export]", ".path-link", "[data-cmd=image]", "a[href]",
  "[data-action=copy-beat-link]", "input[type=file]", ".col-resizer", "#identity-input", ".reply-name-input", "#comment-name"].join(",");

const shownEl = el => !el.closest("[hidden]") && !el.disabled && !(el.closest("details:not([open])") && !el.closest("summary"));
const modalOpen = () => ["#comment-modal", "#gallery-modal"].find(sel => !document.querySelector(sel).hidden);
const roots = () => (modalOpen() ? [modalOpen(), ".tag-field"] : ROOTS).flatMap(sel => [...document.querySelectorAll(sel)].filter(el => !el.closest("[hidden]")).map(el => [sel, el]));
const isText = el => !el.readOnly && el.matches("textarea, [contenteditable=true], .cell-editable") || !el.readOnly && el.matches("input") && ["text", "search", ""].includes(el.getAttribute("type") ?? "");
const words = el => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim().slice(0, 40);
function keyOf(el) {
  const attrs = ["data-act", "data-action", "data-gact", "data-add", "data-view-id", "data-group", "data-group-by", "data-filter", "data-status", "data-bulk", "data-field",
    "data-input", "data-feed", "data-sidekick-tab", "role", "type", "name", "data-cmd"].map(a => el.hasAttribute(a) ? `[${a}=${el.getAttribute(a)}]` : "").join("");
  const classes = [...el.classList].filter(c => !/^(is-|active$|armed$)/.test(c)).sort().join(".");
  const id = el.id && !/\d/.test(el.id) ? "#" + el.id : "";
  return el.tagName.toLowerCase() + id + (classes ? "." + classes : "") + attrs;
}
const CONTROLS = "button, input, textarea, select, summary, [contenteditable=true], tr.srow, [role=button], .comment-card, .pk-title, .broll-row";
function controls() {
  const out = [], seen = new Set();
  for (const [rootSel, root] of roots()) for (const el of root.querySelectorAll(CONTROLS)) {
    if (seen.has(el) || !shownEl(el) || el.matches(SKIP) || el.tagName === "BUTTON" && SKIP_TEXT.test(el.textContent.trim())) continue;
    seen.add(el);
    out.push({ el, root: rootSel, key: keyOf(el) });
  }
  return out;
}
const describe = (item, all) => {
  const same = all.filter(c => c.root === item.root && c.key === item.key);
  return { root: item.root, key: item.key, nth: same.indexOf(item), words: words(item.el) };
};
function find(at) {
  const same = controls().filter(c => c.root === at.root && c.key === at.key);
  return (same[at.nth] && words(same[at.nth].el) === at.words ? same[at.nth] : same.find(c => words(c.el) === at.words) ?? same[at.nth])?.el ?? null;
}

function fire(target, Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const key = (k, init = {}) => fire(document.activeElement ?? document.body, "KeyboardEvent", "keydown", { key: k, ...init });
const typedIn = el => !!el?.matches?.("input:not([type=checkbox]):not([type=radio]), textarea") && el.value !== el.defaultValue;
function leave(next = null) {
  const active = document.activeElement;
  if (!active || active === document.body || active === next) return;
  if (typedIn(active)) fire(active, "Event", "change");
  if (document.activeElement === active) active.blur?.();
}
function click(el) {
  fire(el, "MouseEvent", "pointerdown");
  const down = fire(el, "MouseEvent", "mousedown");
  if (!down.defaultPrevented) {
    const focusable = el.closest("button, input, textarea, select, summary, [tabindex], [contenteditable=true]");
    leave(focusable);
    focusable?.focus();
  }
  fire(el, "MouseEvent", "pointerup");
  fire(el, "MouseEvent", "mouseup");
  if (el.isConnected) el.click();
}
const valueOf = el => el.matches("input, textarea") ? el.value : el.textContent;
function put(el, text, append) {
  leave(el);
  el.focus();
  const next = append ? valueOf(el) + " " + text : text;
  if (el.matches("input, textarea")) {
    el.value = el.maxLength > 0 ? next.slice(0, el.maxLength) : next;
    el.setSelectionRange?.(el.value.length, el.value.length);
    fire(el, "InputEvent", "input", { inputType: "insertText", data: text });
  } else {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: next });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
    if (el.dispatchEvent(event)) {
      el.textContent = next;
      fire(el, "InputEvent", "input", { inputType: "insertText", data: text });
    }
  }
}

function visibleText(root) {
  const out = [];
  const walk = node => {
    if (node.nodeType === 3) { const text = node.nodeValue.replace(/\s+/g, " ").trim(); if (text) out.push(text); return; }
    if (node.nodeType !== 1 || node.hidden || /^(svg|canvas|datalist|script|style)$/i.test(node.tagName)) return;
    for (const a of ["aria-pressed", "aria-checked", "aria-selected"]) if (node.hasAttribute(a)) out.push(a.slice(5) + "=" + node.getAttribute(a));
    if (node.matches("input")) out.push(`[${node.type === "checkbox" ? node.checked : node.value}]`);
    else if (node.matches("textarea")) out.push(`[${node.value}]`);
    else if (node.matches("select")) out.push(`{${node.value}: ${node.selectedOptions[0]?.textContent}}`);
    else for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return out.join("|");
}

const SIDE = [["#broll-panel", "btn-broll"], ["#gear-panel", "btn-gear"], ["#comments-panel", "btn-comments"]];
const activeSheet = () => {
  const ws = document.getElementById("workspace");
  if (!ws || ws.hidden) return null;
  const tab = ws.querySelector('.sheet-tab[aria-selected="true"]');
  const label = ws.querySelector(".sheet-tabs")?.getAttribute("aria-label") ?? "";
  return { ws, kind: label.startsWith("Post") ? "post" : label.startsWith("Packaging") ? "packaging" : "production", view: tab?.dataset.viewId };
};

async function settle() {
  await wait(2);
  settleBeforeCapture();
  await wait(2);
}

async function until(done) {
  for (let i = 0; i < 40 && !done(); i++) await new Promise(resolve => setImmediate(resolve));
}

const errors = [];
window.addEventListener("error", event => { errors.push(String(event.error?.stack ?? event.message)); event.preventDefault(); });

const SURFACES = [["production", "overview"], ["production", "items"], ["production", "items"], ["production", "broll"], ["production", "broll"], ["production", "prep"],
  ["production", "shoot"], ["production", "people"], ["production", "packing"], ["post", "all"], ["post", "all"], ["post", "vfx"], ["post", "sound"], ["post", "assets"],
  ["packaging", "board"], ["packaging", "board"], ["packaging", "board"], ["broll-panel"], ["broll-panel"], ["gear-panel"], ["comments-panel"], ["production-panel"], ["split"]];

async function run(seed, mode, steps, replay, t) {
  localStorage.clear();
  onboarding();
  const r = seededRandom(seed * 31 + (mode === "shared" ? 7 : 1));
  const chaos = seededRandom(seed * 97 + 3);
  t.mock.method(Math, "random", () => chaos());
  const pick = list => list[Math.floor(r() * list.length)], upto = k => Math.floor(r() * (k + 1)), chance = p => r() < p;
  const told = [], log = [], done = [];
  let ledger = [], serial = 0, picture = seed % 1000, usedHistory = false, hook = null;
  errors.length = 0;
  t.mock.method(notices, "show", (...a) => { told.push(String(a[0])); });
  t.mock.method(console, "error", (...a) => { errors.push(a.map(x => x?.stack ?? String(x)).join(" ")); });
  t.mock.method(console, "warn", () => {});
  t.mock.method(window, "open", () => null);
  const ImageBefore = globalThis.Image;
  globalThis.Image = class {
    width = 20;
    height = 20;
    naturalWidth = 20;
    naturalHeight = 20;
    set src(value) { this.s = value; if (value) queueMicrotask(() => this.onload?.()); }
    get src() { return this.s; }
  };
  t.after(() => { globalThis.Image = ImageBefore; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => new Proxy({ measureText: () => ({ width: 1 }) }, { get: (o, k) => o[k] ?? (() => {}), set: () => true }));
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => jpeg(++picture));
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
  const fail = (kind, detail = "") => { throw Object.assign(new Error(kind), { fault: kind, detail }); };
  const doc = () => currentDocument();

  openSolo(t, source(), { format4: true });
  if (mode === "shared") {
    adoptReplacement(migrateRows(source()));
    hook = window.__sharedTest;
    assert.equal((await hook.enter())?.ok, true);
  }
  closeWorkspace();
  await settle();
  const start = strip(doc());

  const surfaceNow = () => {
    const sheet = activeSheet();
    if (sheet) return [sheet.kind, sheet.view];
    const side = SIDE.find(([sel]) => !document.querySelector(sel).hidden);
    return side ? [side[0].slice(1)] : ["split"];
  };
  const inspectedNow = () => {
    const open = document.querySelector("#workspace .broll-insp, #workspace .tag-insp");
    return open ? open.dataset.id ?? open.dataset.key : null;
  };
  function reinspect(id) {
    if (!id || inspectedNow() === id) return;
    const row = [...document.querySelectorAll("#workspace [data-id], #workspace [data-key], #workspace [data-open-key]")]
      .find(el => (el.dataset.id ?? el.dataset.key ?? el.dataset.openKey) === id && el.matches("tr, .sheet-quiet-row, button"));
    if (row) click(row);
  }
  const cellOf = (row, field) => document.querySelector(`#rows .cell-editable[data-id="${row}"][data-field="${field}"]`);
  const pickedRows = () => doc().rows.filter(row => cellOf(row.id, "audioText"));

  const giveUpComment = () => { ledger = ledger.filter(entry => !entry.id.startsWith("#comment-modal")); };
  function openSurface([kind, view]) {
    leave();
    if (!document.getElementById("comment-modal").hidden) { giveUpComment(); click(document.getElementById("comment-close")); }
    if (!document.getElementById("gallery-modal").hidden) click(document.getElementById("gallery-close"));
    if (kind === "split") { closeWorkspace(); return; }
    if (kind === "production" || kind === "post" || kind === "packaging") {
      openWorkspace(kind, view === "board" ? undefined : view);
      return;
    }
    closeWorkspace();
    if (kind === "production-panel") { if (document.getElementById("production-panel").hidden) openProductionPanel(); return; }
    const [, button] = SIDE.find(([sel]) => sel === "#" + kind);
    if (document.getElementById(kind).hidden) click(document.getElementById(button));
  }

  function selectWord(cell, seedAt) {
    const walker = document.createTreeWalker(cell, window.NodeFilter.SHOW_TEXT);
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest(".tag-anchor, .broll-key, .cmt-anchor")) continue;
      for (const m of node.nodeValue.matchAll(/[A-Za-z]{2,}\d*/g)) found.push([node, m.index, m.index + m[0].length]);
    }
    if (!found.length) return false;
    const [node, from, to] = found[seedAt % found.length];
    cell.focus();
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    fire(document, "Event", "selectionchange");
    return true;
  }

  function reach(at) {
    const aimed = find(at);
    if (aimed && aimed !== document.activeElement) leave(aimed);
    return aimed?.isConnected ? aimed : find(at);
  }

  const behindModal = ["type", "tag", "comment", "menu", "picture", "thumbnail", "history"];
  const actions = {
    async surface(a) { openSurface(a.to); },
    async click(a) {
      const el = reach(a.at);
      if (!el) return "skipped";
      if (/cancel|close/i.test(a.at.key + a.at.words) || /delete|remove|Delete|Remove/.test(a.at.key + a.at.words)) ledger = [];
      if (a.at.key.includes("[data-act=theirs]")) ledger = [];
      click(el);
    },
    async fill(a) {
      const el = reach(a.at);
      if (!el || !isText(el)) return "skipped";
      const id = a.at.root + " " + a.at.key + " " + a.at.nth;
      ledger = ledger.filter(entry => entry.el !== el && (a.append ? true : entry.id !== id));
      const before = valueOf(el);
      put(el, a.text, a.append);
      if (a.text && !el.matches("[type=search]") && valueOf(el).toLowerCase().includes(a.text.toLowerCase())) ledger.push({ el, id, value: a.text, told: told.length, step: log.length, before, surface: surfaceNow(), inspected: inspectedNow() });
      if (a.then === "enter") { const e = key("Enter"); if (!e.defaultPrevented && el.matches("input") && el.form) el.form.requestSubmit(); if (!e.defaultPrevented && el.matches("input")) fire(el, "Event", "change"); }
      else if (a.then === "escape") { key("Escape"); ledger = ledger.filter(entry => entry.value !== a.text); }
      else if (a.then === "blur") { if (el.matches("input, textarea") && el.value !== before) fire(el, "Event", "change"); el.blur(); }
      else if (a.then === "pause") await wait(750);
    },
    async select(a) {
      const el = find(a.at);
      if (!el || !el.matches("select") || !el.options.length) return "skipped";
      el.focus();
      el.selectedIndex = a.index % el.options.length;
      fire(el, "Event", "input");
      fire(el, "Event", "change");
    },
    async key(a) {
      const active = document.activeElement;
      if (a.key === "Escape") ledger = [];
      if (a.key === "blur") { if (active?.matches?.("input, textarea") && active.value !== active.defaultValue) fire(active, "Event", "change"); active?.blur?.(); }
      else key(a.key);
    },
    async type(a) {
      leave();
      closeWorkspace();
      const row = pickedRows()[a.row % pickedRows().length];
      const cell = row && cellOf(row.id, a.field);
      if (!cell) return "skipped";
      const length = cell.textContent.length;
      typeAt(cell, a.text.startsWith("B-roll") ? 0 : length, a.text.startsWith("B-roll") ? a.text : " " + a.text);
      await settle();
      document.activeElement?.blur?.();
    },
    async tag(a) {
      leave();
      closeWorkspace();
      const row = pickedRows()[a.row % pickedRows().length];
      const cell = row && cellOf(row.id, a.field);
      if (!cell || !selectWord(cell, a.word)) return "skipped";
      const button = cell.closest(".field-wrap")?.querySelector('.mini-toolbar [data-cmd="tag"]');
      if (!button) return "skipped";
      click(button);
      const field = document.querySelector(".tag-field");
      if (!field) return "skipped";
      if (a.name) { const input = field.querySelector(".tag-field-input"); input.value = a.name; fire(input, "InputEvent", "input"); }
      const choice = field.querySelector(`.tag-field-new[data-tag-cat="${a.cat}"]`) ?? field.querySelector(".tag-field-new");
      if (!choice) return "skipped";
      click(choice);
    },
    async comment(a) {
      leave();
      closeWorkspace();
      const row = pickedRows()[a.row % pickedRows().length];
      const cell = row && cellOf(row.id, a.field);
      if (!cell || !selectWord(cell, a.word)) return "skipped";
      const button = cell.closest(".field-wrap")?.querySelector('.mini-toolbar [data-cmd="comment"]');
      if (!button) return "skipped";
      click(button);
      const body = document.getElementById("comment-body-editable");
      if (document.getElementById("comment-modal").hidden) return "skipped";
      put(body, a.text);
      if (a.post) click(document.getElementById("comment-post"));
    },
    async menu(a) {
      leave();
      closeWorkspace();
      const row = pickedRows()[a.row % pickedRows().length];
      if (!row) return "skipped";
      const item = menuItem(row.id, a.action);
      if (!item || item.disabled || item.hidden) return "skipped";
      ledger = [];
      click(item);
    },
    async picture(a) {
      leave();
      closeWorkspace();
      const row = pickedRows()[a.row % pickedRows().length];
      if (!row) return "skipped";
      const count = () => JSON.stringify(doc().rows.map(x => [x.imageRef, x.moreImages]));
      const before = count(), said = told.length;
      handleImageFile(row.id, new window.File(["p" + a.salt], `pic${a.salt}.jpg`, { type: "image/jpeg" }));
      await until(() => count() !== before || told.length > said);
    },
    async thumbnail(a) {
      leave();
      openWorkspace("packaging");
      const input = document.querySelector("#workspace .pk-file");
      if (!input) return "skipped";
      Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["t" + a.salt], `thumb${a.salt}.png`, { type: "image/png" })] });
      const count = () => doc().packaging?.thumbnails.length ?? 0;
      const before = count(), said = told.length;
      fire(input, "Event", "change");
      await until(() => count() !== before || told.length > said);
    },
    async openGallery(a) {
      leave();
      closeWorkspace();
      const tiles = [...document.querySelectorAll('#rows [data-action="gallery-open"]')];
      if (!tiles.length) return "skipped";
      click(tiles[a.row % tiles.length]);
    },
    async history(a) {
      usedHistory = true;
      ledger = [];
      closeWorkspace();
      if (!document.getElementById("comment-modal").hidden || !document.getElementById("gallery-modal").hidden) return "skipped";
      document.activeElement?.blur?.();
      fire(document.body, "KeyboardEvent", "keydown", { key: "z", ctrlKey: true, shiftKey: a.redo });
    },
    async peer(a) {
      if (!hook) return "skipped";
      const d = hook.read().peer, peer = hook.nativePeer;
      const at = list => list?.[a.n % (list?.length || 1)];
      let out;
      if (a.what === "tag") { const found = at(d.productionTags); if (found) out = peer.registry({ kind: "set", collection: "tags", ids: [found.id], fields: { [a.field]: a.field === "status" ? a.status : a.text } }); }
      else if (a.what === "shot") { const found = at(d.brollShots); if (found) out = peer.registry({ kind: "set", collection: "shots", ids: [found.id], fields: a.field === "status" ? { status: a.n % 2 ? "shot" : "unshot" } : { notes: a.text } }); }
      else if (a.what === "person") out = peer.registry({ kind: "create", collection: "people", fields: { name: a.text } });
      else if (a.what === "unperson") { const found = at(d.people); if (found) out = peer.registry({ kind: "remove", collection: "people", ids: [found.id] }); }
      else if (a.what === "unshot") { const found = at((d.brollShots ?? []).filter(s => s.origin === "list")); if (found) out = peer.registry({ kind: "remove", collection: "shots", ids: [found.id] }); }
      else if (a.what === "title") out = peer.packaging({ kind: "addTitle", text: a.text });
      else if (a.what === "editTitle") { const found = at(d.packaging?.titles); if (found) out = peer.packaging({ kind: "editTitle", id: found.id, text: a.text }); }
      else if (a.what === "unTitle") { const found = at(d.packaging?.titles); if (found) out = peer.packaging({ kind: "removeTitle", id: found.id }); }
      else if (a.what === "thumb") { const found = at(d.packaging?.thumbnails); if (found) out = peer.packaging({ kind: a.n % 2 ? "thumbnailNote" : "renameThumbnail", id: found.id, note: a.text, name: a.text }); }
      else if (a.what === "unThumb") { const found = at(d.packaging?.thumbnails); if (found) out = peer.packaging({ kind: "removeThumbnail", id: found.id }); }
      else if (a.what === "resolve") { const found = at(d.comments); if (found) out = found.resolved ? peer.reopenComment(found.id) : peer.resolveComment(found.id); }
      else if (a.what === "uncomment") { const found = at(d.comments); if (found) out = peer.removeComment(found.id); }
      else if (a.what === "type") { const found = at(d.rows); if (found) out = peer.type(found.id, 0, a.text + " "); }
      if (out?.kind !== "written") return "skipped";
      ledger = ledger.filter(entry => !/note|title|name|pk-/.test(entry.id));
    }
  };

  function generate() {
    const roll = r();
    const text = "zq" + seed + "x" + ++serial;
    const all = controls();
    const groups = new Map();
    for (const c of all) (groups.get(c.root + c.key) ?? groups.set(c.root + c.key, []).get(c.root + c.key)).push(c);
    const texts = all.filter(c => isText(c.el));
    const selects = all.filter(c => c.el.matches("select"));
    const field = () => chance(.6) ? "audioText" : "visualText";
    if (roll < .10 || !all.length) return { op: "surface", to: pick(SURFACES) };
    if (roll < .42) { const item = pick(pick([...groups.values()])); return { op: "click", at: describe(item, all) }; }
    if (roll < .64 && texts.length) {
      const item = pick(texts);
      const names = [...(doc().productionTags ?? []).map(x => x.name), ...(doc().people ?? []).map(x => x.name), "Lens", "mug", ""];
      const value = chance(.08) ? pick(names) : text;
      return { op: "fill", at: describe(item, all), text: value, append: chance(.15), then: pick(["enter", "enter", "blur", "blur", "open", "open", "escape", "pause"]) };
    }
    if (roll < .68 && selects.length) return { op: "select", at: describe(pick(selects), all), index: upto(9) };
    if (roll < .72) return { op: "key", key: pick(["Enter", "Escape", "blur", "blur"]) };
    if (roll < .82 && mode === "shared") {
      return { op: "peer", what: pick(["tag", "tag", "shot", "shot", "person", "unperson", "unshot", "title", "editTitle", "unTitle", "thumb", "unThumb", "resolve", "uncomment", "type"]),
        n: upto(9), field: pick(["notes", "status"]), status: pick(["needed", "sourcing", "have"]), text: "pq" + seed + "x" + ++serial };
    }
    const script = pick(["type", "type", "tag", "tag", "comment", "comment", "menu", "picture", "thumbnail", "thumbnail", "openGallery", "history", "surface", "surface", "surface"]);
    if (script === "type") {
      const kind = pick(["word", "gear", "broll"]);
      return { op: "type", row: upto(9), field: kind === "broll" ? "visualText" : field(), text: kind === "gear" ? `<${text}>` : kind === "broll" ? `B-roll: ${text} ` : text };
    }
    if (script === "tag") return { op: "tag", row: upto(9), field: field(), word: upto(9), cat: pick(["prop", "location", "cast", "gear", "vfx", "sound"]), name: chance(.3) ? pick(["", "Lens", "mug", text]) : "" };
    if (script === "comment") return { op: "comment", row: upto(9), field: field(), word: upto(9), text, post: chance(.75) };
    if (script === "menu") return { op: "menu", row: upto(9), action: pick(["archive", "toggle-hide", "duplicate", "delete", "split", "insert-below", "status", "move-down"]) };
    if (script === "picture") return { op: "picture", row: upto(2), salt: ++serial };
    if (script === "thumbnail") return { op: "thumbnail", salt: ++serial };
    if (script === "openGallery") return { op: "openGallery", row: upto(3) };
    if (script === "history") return { op: "history", redo: chance(.35) };
    return { op: "surface", to: pick(SURFACES) };
  }

  const boxes = () => [...document.querySelectorAll("input, textarea, [contenteditable=true]")];
  const dirty = () => boxes().some(el => el.hasAttribute("data-unsaved") || el.matches("input:not([type=checkbox]):not([type=radio]):not([type=search]), textarea") &&
    !el.closest("[hidden], #rows, .gear-quickadd, #settings-modal") && el.value !== el.defaultValue);

  async function checkLedger(label) {
    const stored = JSON.stringify(doc()).toLowerCase();
    const kept = [];
    for (const entry of ledger) {
      const value = entry.value.toLowerCase();
      const boxed = () => boxes().some(el => valueOf(el).toLowerCase().includes(value));
      if (stored.includes(value)) continue;
      if (boxed()) { kept.push(entry); continue; }
      if (told.length > entry.told) { log.push(`    (typed "${entry.value}" not stored; notices: ${told.slice(entry.told).join(" / ")})`); continue; }
      openSurface(entry.surface);
      for (const chip of document.querySelectorAll('#broll-panel [data-filter="all"], #broll-page [data-filter="all"], #comments-filter-seg [data-filter="all"]')) {
        if (!chip.closest("[hidden]")) click(chip);
      }
      const search = document.querySelector("#workspace input[type=search]");
      if (search?.value && !search.closest("[hidden]")) { search.value = ""; fire(search, "InputEvent", "input"); }
      reinspect(entry.inspected);
      await settle();
      if (boxed() || JSON.stringify(doc()).toLowerCase().includes(value)) { kept.push(entry); continue; }
      if (told.length > entry.told) continue;
      if (entry.id.includes("broll-prop-input") || entry.id.includes("sheet-add-path")) { log.push(`    (known: "${entry.value}" dropped from ${entry.id})`); continue; }
      fail("typed value silently gone in " + entry.id.replace(/ \d+$/, ""), `${label} "${entry.value}" from step ${entry.step} in ${entry.id} on ${entry.surface}`);
    }
    ledger = kept;
  }

  function checkDocument(label) {
    if (errors.length) fail("console error", errors[0].slice(0, 1200));
    const d = doc();
    for (const [name, list] of [["row", d.rows], ["tag", d.productionTags], ["shot", d.brollShots], ["comment", d.comments], ["person", d.people],
      ["thumbnail", d.packaging?.thumbnails], ["title", d.packaging?.titles], ["pair", d.packaging?.pairs]]) {
      const ids = (list ?? []).map(x => x.id);
      if (ids.some(id => !id)) fail(name + " without id", label);
      if (new Set(ids).size !== ids.length) fail("duplicate " + name + " ids", label + " " + ids);
    }
    const domIds = [...document.querySelectorAll("[id]")].filter(el => !el.closest("svg")).map(el => el.id);
    const twice = domIds.find((id, i) => domIds.indexOf(id) !== i);
    if (twice) fail("duplicate DOM id", label + " " + twice);
    const holder = document.createElement("div");
    for (const row of d.rows) for (const field of ["audioText", "visualText"]) {
      holder.innerHTML = row[field] || "";
      for (const anchor of holder.querySelectorAll(".tag-anchor")) {
        const name = (anchor.dataset.tagName ?? "").split(" ~")[0], cat = anchor.dataset.tagCat;
        if (isRuledTagCategory(cat) && anchor.textContent.toLowerCase() !== name.toLowerCase()) fail("tag text differs from its name", `${label} ${row.id} "${anchor.textContent}" is named "${name}"`);
        if (d.productionTags && !d.productionTags.some(x => x.cat === cat && x.name.toLowerCase() === name.toLowerCase())) log.push(`    (no registry entry for ${cat} ${name})`);
      }
    }
  }

  function checkCounts(label) {
    const sheet = activeSheet();
    if (sheet && !sheet.ws.querySelector("input[type=search]")?.value && sheet.ws.querySelector(".sheet-scope")?.hidden !== false) {
      const tab = sheet.ws.querySelector('.sheet-tab[aria-selected="true"]');
      const count = Number(tab?.querySelector(".sheet-tab-count")?.textContent ?? 0);
      const list = sheet.ws.querySelector(".sheet-list");
      const unique = (sel, attr) => new Set([...list.querySelectorAll(sel)].map(el => el.getAttribute(attr))).size;
      let listed = null;
      if (["items", "packing", "vfx", "sound", "all"].includes(sheet.view)) listed = unique("tr.srow", "data-key");
      else if (sheet.view === "broll" && sheet.kind === "production") listed = new Set([...list.querySelectorAll(".broll-sheet-filmed:not(:checked)")].map(el => el.dataset.id)).size;
      else if (sheet.view === "shoot") listed = unique(".shoot-loc", "data-shoot-key");
      if (listed !== null && listed !== count) fail("tab count differs from its list", `${label} ${sheet.kind} ${sheet.view}: count ${count}, rows ${listed}`);
      const head = sheet.ws.querySelector(".pk-titles-section .pk-count");
      if (head) {
        const titles = sheet.ws.querySelectorAll(".pk-title").length, thumbs = sheet.ws.querySelectorAll(".pk-tile").length;
        const want = [doc().packaging?.titles.length ?? 0, doc().packaging?.thumbnails.length ?? 0];
        if (titles !== want[0] || thumbs !== want[1] || Number(head.textContent || 0) !== want[0]) fail("packaging list differs", `${label} shown ${titles}/${thumbs} stored ${want}`);
      }
    }
    const panel = document.getElementById("broll-panel");
    if (panel && !panel.hidden) {
      const on = panel.querySelector('[data-action="broll-filter"][aria-checked="true"] .broll-chip-n');
      const rows = new Set([...panel.querySelectorAll(".broll-row")].map(el => el.dataset.id)).size;
      if (on && Number(on.textContent) !== rows) fail("B-roll filter count differs from its list", `${label} chip ${on.textContent}, rows ${rows}`);
    }
  }

  async function checkFresh(label) {
    if (dirty() || document.activeElement?.matches?.("input, textarea, select, [contenteditable=true]")) return;
    if (!document.getElementById("comment-modal").hidden || !document.getElementById("gallery-modal").hidden || document.querySelector(".tag-field:not([hidden])")) return;
    const sheet = activeSheet();
    const badges = () => ["production-badge", "post-badge", "gear-badge", "broll-badge", "comments-badge"].map(id => { const el = document.getElementById(id); return el && !el.hidden ? el.textContent : ""; }).join();
    const read = () => {
      const out = { badges: badges() };
      const s = activeSheet();
      if (s) out.sheet = [...s.ws.querySelectorAll(".sheet-tabs, .sheet-list")].map(visibleText).join("\n");
      for (const [sel] of SIDE) { const el = document.querySelector(sel); if (el && !el.hidden) out[sel] = visibleText(el); }
      return out;
    };
    const before = read();
    if (sheet) {
      openWorkspace("split");
      closeWorkspace();
      openWorkspace(sheet.kind, sheet.kind === "packaging" ? undefined : sheet.view);
    }
    for (const [sel, button] of SIDE) if (!document.querySelector(sel).hidden) { click(document.getElementById(button)); click(document.getElementById(button)); }
    await wait(1);
    const now = read();
    for (const k of Object.keys(before)) if (now[k] !== undefined && before[k] !== now[k]) {
      const a = before[k].split("|"), b = now[k].split("|");
      let i = 0;
      while (a[i] === b[i] && i < a.length) i++;
      fail("panel shows something other than a fresh draw", `${label} ${k} ${sheet ? sheet.kind + " " + sheet.view : ""}\n shown: ${a.slice(Math.max(0, i - 6), i + 6).join("|")}\n fresh: ${b.slice(Math.max(0, i - 6), i + 6).join("|")}`);
    }
  }

  function checkCopies(label) {
    if (!hook) return;
    const { app, peer } = hook.read();
    if (json(app) !== json(peer)) fail("copies differ", label + " app vs peer " + differs(strip(app), strip(peer)));
  }

  async function historyAll(redo) {
    let still = 0;
    for (let i = 0; i < 400 && still < 5; i++) {
      const was = json(doc());
      fire(document.body, "KeyboardEvent", "keydown", { key: "z", ctrlKey: true, shiftKey: redo });
      await settle();
      still = json(doc()) === was ? still + 1 : 0;
    }
  }

  function tidy() {
    if (!document.getElementById("comment-modal").hidden) { giveUpComment(); click(document.getElementById("comment-close")); }
    if (!document.getElementById("gallery-modal").hidden) click(document.getElementById("gallery-close"));
    for (const [sel, button] of SIDE) if (!document.querySelector(sel).hidden) click(document.getElementById(button));
    const production = document.getElementById("production-panel");
    if (production && !production.hidden) click(document.getElementById("production-close"));
    closeWorkspace();
    document.activeElement?.blur?.();
  }

  try {
    openSurface(SURFACES[seed % SURFACES.length]);
    for (let n = 0; n < (replay ? replay.length : steps); n++) {
      const step = replay ? replay[n] : generate();
      const label = "step " + n;
      log.push(`${n}: ${JSON.stringify(step)}`);
      done.push(step);
      const said = told.length;
      const out = modalOpen() && behindModal.includes(step.op) ? "skipped" : await actions[step.op](step);
      if (out === "skipped") { log.pop(); done.pop(); continue; }
      await settle();
      if (told.length > said) log.push("    notice: " + told.slice(said).join(" / "));
      checkDocument(label);
      await checkLedger(label);
      checkCopies(label);
      checkCounts(label);
      if (step.fresh ?? (step.fresh = chance(.35))) await checkFresh(label);
    }
    tidy();
    await settle();
    checkDocument("end");
    await checkLedger("end");
    checkCopies("end");
    const end = strip(doc());
    const file = buildSplitpageFile(captureExportDocument());
    const parsed = await parseProjectFileState({ name: "a.splitpage", size: file.length, text: async () => file });
    const state = parsed?.state ?? parsed?.doc ?? parsed;
    if (!state?.rows) fail("saved file does not reopen", JSON.stringify(parsed)?.slice(0, 400));
    const reopened = strip(migrateRows(copy(state)));
    // why: a shot for a script line that has no stored record yet is made again on every load
    const held = new Set((end.brollShots ?? []).map(x => x.id));
    if (reopened.brollShots) reopened.brollShots = reopened.brollShots.filter(x => held.has(x.id) || !x.id.startsWith("bs-load-"));
    if (!reopened.brollShots?.length) delete reopened.brollShots;
    if (JSON.stringify(reopened) !== JSON.stringify(end)) fail("reopened file differs", differs(reopened, end));
    if (!hook) {
      await historyAll(false);
      const undone = strip(doc());
      await historyAll(true);
      const redone = strip(doc());
      if (errors.length) fail("console error", errors[0].slice(0, 1200));
      const rows = d => JSON.stringify(d.rows);
      if (!usedHistory) {
        if (rows(undone) !== rows(start)) fail("undo all does not restore the script", differs(undone.rows, start.rows));
        for (const k of ["comments", "packaging"]) if (JSON.stringify(undone[k]) !== JSON.stringify(start[k])) fail("undo all does not restore " + k, differs(undone[k], start[k]));
        for (const k of Object.keys(end)) if (JSON.stringify(redone[k]) !== JSON.stringify(end[k])) fail("redo all does not restore " + k, differs(redone[k], end[k]));
      }
    }
  } catch (error) {
    error.log = log;
    error.steps = done;
    if (!error.fault) error.detail = error.stack?.slice(0, 1500);
    throw error;
  } finally {
    try { tidy(); } catch { }
    await settle();
    if (sharedSession()) { if (!hook?.leave()?.ok) forceLeaveSharedSession(); }
  }
}

const kindOf = error => error.fault ?? "threw " + String(error.message).slice(0, 100);

async function attempt(seed, mode, steps, replay, t) {
  let caught = null;
  await t.test("run", async t => {
    try { await run(seed, mode, steps, replay, t); } catch (error) { caught = error; }
  });
  return caught;
}

async function shrink(seed, mode, kind, first, t) {
  let best = first.steps, error = first;
  for (let size = Math.ceil(best.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let at = best.length - size; at >= 0; at -= size) {
      const trial = best.slice(0, at).concat(best.slice(at + size));
      const again = await attempt(seed, mode, trial.length, trial, t);
      if (again && kindOf(again) === kind) { best = trial; error = again; }
    }
  }
  return { steps: best, error };
}

const STEPS = Number(env.STEPS || 0), N = Number(env.N || 20), FROM = Number(env.FROM || 0);
const only = env.SEED ? env.SEED.split(",").map(Number) : null;
const MINUTES = Number(env.MINUTES || 0);

for (const mode of (env.MODES || "solo,shared").split(",")) {
  test(`random panels ${mode}`, async t => {
    const found = new Map();
    const seeds = only ?? Array.from({ length: N }, (_, i) => FROM + i + 1);
    const replay = env.REPLAY ? JSON.parse(readFileSync(env.REPLAY, "utf8")) : null;
    const until = MINUTES ? Date.now() + MINUTES * 60000 / (env.MODES?.split(",").length ?? 2) : Infinity;
    let ran = 0, last = 0;
    for (const seed of seeds) {
      if (Date.now() > until) break;
      ran++;
      last = seed;
      const error = await attempt(seed, mode, STEPS || 10 + seed * 7 % 21, replay, t);
      if (!error) continue;
      const kind = kindOf(error);
      const list = found.get(kind) ?? [];
      list.push({ seed, error });
      found.set(kind, list);
    }
    for (const [kind, list] of found) {
      list.sort((a, b) => a.error.steps.length - b.error.steps.length);
      const { seed, error } = list[0];
      const small = env.SHRINK === "0" || replay ? { steps: error.steps, error } : await shrink(seed, mode, kind, error, t);
      const name = `${env.OUT || "."}/${mode}-${seed}.json`;
      if (env.OUT) writeFileSync(name, JSON.stringify(small.steps));
      process.stdout.write(`\n** ${mode}: ${kind} (${list.length} of ${ran}) seeds ${list.map(x => x.seed).slice(0, 12).join(",")}\n` +
        `   replay: SEED=${seed} MODES=${mode}${env.OUT ? " REPLAY=" + name : ""}\n   ${String(small.error.detail).slice(0, 1500)}\n   steps:\n     ${small.error.log.join("\n     ")}\n`);
    }
    process.stdout.write(`\n== ${mode}: ${ran} seeds ${seeds[0]}..${last}, ${found.size} kinds of failure\n`);
    assert.equal(found.size, 0, [...found.keys()].join("; "));
  });
}
