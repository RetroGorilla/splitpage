import "./_dom.mjs";
import { after, test } from "node:test";
import { appendFileSync } from "node:fs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { seededRandom } from "./merge-corpus.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
window.confirm = () => true;
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { currentDocument, projectedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { applyTakenDraft } = await import("../bootstrap/wiring/drafts.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");
const { restoreMergeSnapshot } = await import("../bootstrap/wiring/session-merge.ts");
const { appActions } = await import("../bootstrap/wiring/ports/actions.ts");
const { writerControls } = await import("../bootstrap/wiring/writer.ts");
const { settleBeforeCapture } = await import("../bootstrap/wiring/settle-document-input.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");

const SHA = c => c.repeat(64);
let counter = 0;
const w = () => "w" + (++counter) + "q";
const image = c => ({ sha256: SHA(c), width: 4, height: 4, mime: "image/png" });
const T = "2026-01-01T10:00:00.000Z";
const tagSpan = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;

function fullRaw() {
  counter = 0;
  const tagNames = { prop: w(), location: w(), cast: w(), vfx: w(), sound: w(), gear: w() };
  const shot = w();
  const video = () => ({ href: "https://youtu.be/abc", poster: true });
  const tags = Object.entries(tagNames).map(([cat, name], i) => ({ id: "t" + i, cat, name, owner: "p1", notes: w(), status: ["needed", "sourcing", "have", "returned"][i % 4],
    ...(i < 3 ? { path: w() } : {}), ...(i === 1 ? { sharedFold: true } : {}), ...(i === 0 ? { unmergedEdits: [{ field: "notes", value: w() }, { field: "path", value: w() }] } : {}) }));
  const row = (id, extra) => ({ id, visualText: w() + " " + w(), audioText: w() + " " + w() + " " + w(), status: "ready", updatedAt: T, updatedBy: "Ann", imageRef: null, ...extra });
  return { schema: 3, title: w(), titleOrigin: "user", titleVersion: "2", docId: "d" + "7".repeat(32), rev: 4, wordsPerMinute: 160, targetSeconds: 120, paragraphsDecided: true,
    lastEditedBy: "Ann", lastEditedAt: T, personColors: { Ann: "#80BDFB" },
    rows: [
      row("r1", { paragraphStart: true, lengthSeconds: 12, imageRef: image("a"), imageName: w(), imageLinks: [video()],
        moreImages: [{ imageRef: image("b"), name: w(), links: [video()], annotation: { imageRef: image("c"), marks: [{ type: "rect", x: 1, y: 1, w: 2, h: 2, color: "#ff0000" }] } }] }),
      row("r2", { audioText: `${w()} <strong>${w()}</strong> ${tagSpan("prop", tagNames.prop)} <span class="cmt-anchor" data-cmt="c1">${w()}</span> ${w()}`,
        visualText: `${w()} ${tagSpan("location", tagNames.location)}<br><span class="broll-key" data-broll-id="S1" contenteditable="false">B-roll:</span> ${shot}` }),
      row("r3", { paragraphStart: true, status: "shot", audioText: `<em>${w()}</em><br>${w()} ${tagSpan("sound", tagNames.sound)} ${tagSpan("cast", tagNames.cast)}`, visualText: `${tagSpan("vfx", tagNames.vfx)} ${tagSpan("gear", tagNames.gear)} <a href="https://example.com/">${w()}</a>` }),
      row("r4", { status: "todo" })
    ],
    archivedBeats: [row("x1"), row("x2")],
    sections: [{ id: "s1", name: w(), firstSceneId: "r1" }, { id: "s2", name: w(), firstSceneId: "r3" }],
    comments: [
      { id: "c1", rowId: "r2", field: "audioText", anchorId: "c1", kind: "anchor", author: "Ann", body: w(), quotedText: w(), assignee: "Sam", createdAt: T, updatedAt: T, resolved: false,
        replies: [{ id: "q1", author: "Bob", body: w(), createdAt: T }, { id: "q2", author: "Ann", body: w(), createdAt: T }] },
      { id: "c2", rowId: "r3", field: "visualText", anchorId: "c2", kind: "anchor", author: "Bob", body: w(), resolved: true, resolvedBy: "Ann", resolvedAt: T, createdAt: T, replies: [] },
      { id: "c3", rowId: "r4", field: "audioText", anchorId: "c3", kind: "conflict", author: "Ann", body: w(), resolved: false, createdAt: T, replies: [] },
      { id: "c4", rowId: null, field: "title", kind: "conflict", author: "Ann", body: w(), createdAt: T, replies: [] }
    ],
    people: [{ id: "p1", name: w() }, { id: "p2", name: "Sam" }],
    productionTags: tags,
    brollShots: [
      { id: "S1", name: shot, desc: w(), status: "unshot", reshoot: true, notes: w(), owner: "p1", audioRef: w(), location: w(), origin: "script", props: [{ id: "t0", name: tagNames.prop }] },
      { id: "S2", name: w(), desc: w(), status: "shot", reshoot: false, notes: w(), owner: "p2", audioRef: w(), location: w(), origin: "list", props: [w()] }
    ],
    packaging: {
      titles: [{ id: "k1", text: w() }, { id: "k2", text: w() }],
      thumbnails: [
        { id: "h1", imageRef: image("d"), name: w(), note: w(), favourite: true, layers: { ann: { by: "Ann", rev: 2, marks: [{ type: "rect", x: 1, y: 1, w: 2, h: 2, color: "#ff0000" }] } }, cleared: { bob: 1 } },
        { id: "h2", imageRef: image("e"), name: w(), note: w(), layers: {} }],
      pairs: [{ id: "m1", thumb: "h1", title: "k1", ready: true }]
    } };
}

const FULL = migrateRows(JSON.parse(JSON.stringify(fullRaw())));
const FULL_TEXT = JSON.stringify(FULL);
const isObject = v => !!v && typeof v === "object" && !Array.isArray(v);
const nodes = [];
(function walk(value, path) {
  if (path.length) nodes.push(path);
  if (value && typeof value === "object") for (const key of Object.keys(value)) walk(value[key], [...path, Array.isArray(value) ? Number(key) : key]);
})(FULL, []);
const patternOf = path => path.map((k, i) => typeof k === "number" ? "*" : (path[i - 1] === "layers" || path[i - 1] === "cleared" || path[i - 1] === "personColors") ? "<person>" : k).join(".");
const patterns = new Map();
for (const path of nodes) (patterns.get(patternOf(path)) || patterns.set(patternOf(path), []).get(patternOf(path))).push(path);
const PATTERNS = [...patterns.keys()];

const at = (doc, path) => path.reduce((v, k) => v == null ? undefined : v[k], doc);
const badToString = () => JSON.parse('{"toString":1,"valueOf":1}');
const KINDS = {
  number: () => 7, negative: () => -1.5, huge: () => 1e308, true: () => true, false: () => false, null: () => null, object: () => ({ a: 1 }), badToString: badToString,
  array: () => ["a", "b"], emptyArray: () => [], emptyObject: () => ({}), nestedArray: () => [[[badToString()]]], longString: () => "n".repeat(20000), emptyString: () => "",
  nanString: r => ["NaN", "Infinity", "-0", "1e999", "undefined", "null"][Math.floor(r() * 6)],
  protoString: r => ["__proto__", "constructor", "toString", "hasOwnProperty"][Math.floor(r() * 4)],
  arrayOfSelf: (r, v) => [v]
};
const MARKUP = {
  unclosedTag: v => v + "<strong><span class=\"tag-anchor\"", strayClose: v => "</div></span>" + v,
  anchorNowhere: v => v + ' <span class="cmt-anchor" data-cmt="nowhere">z</span><span class="broll-key" data-broll-id="nowhere">B-roll:</span>',
  emptyAnchors: v => v + '<span class="tag-anchor" data-tag-cat="" data-tag-name=""></span><span class="cmt-anchor"></span><span class="broll-key"></span>',
  badBlob: v => v + '<img data-blob="zz"><img><a class="video-embed-card">c</a>'
};
const ALL_KINDS = [...Object.keys(KINDS), ...Object.keys(MARKUP), "missingKey", "extraKey", "duplicatedId", "danglingId", "swapRecords"];
const RECORD = /^(rows|comments|people|productionTags|brollShots|sections|archivedBeats)\.\*$|^packaging\.(titles|thumbnails|pairs)\.\*$|replies\.\*$|moreImages\.\*$/;
const ID_KEY = /^(id|rowId|anchorId|firstSceneId|owner|thumb|title|docId|sha256)$/;

function damage(r, plan) {
  const doc = JSON.parse(FULL_TEXT), done = [], spoiled = [];
  const pick = list => list[Math.floor(r() * list.length)];
  const count = plan ? plan.length : 1 + Math.floor(r() * r() * 3);
  for (let i = 0, tries = 0; i < count && tries < 60; tries++) {
    const pattern = plan ? plan[i][0] : pick(PATTERNS), kind = plan ? plan[i][1] : pick(ALL_KINDS);
    const path = pick(patterns.get(pattern));
    const parent = at(doc, path.slice(0, -1)), key = path[path.length - 1];
    if (!parent || typeof parent !== "object" || !(key in parent)) continue;
    const value = parent[key];
    if (kind in KINDS) parent[key] = KINDS[kind](r, value);
    else if (kind in MARKUP) { if (typeof value !== "string" || !/Text$|body$/.test(pattern)) continue; parent[key] = MARKUP[kind](value); i++; done.push([pattern, kind]); continue; }
    else if (kind === "missingKey") { if (Array.isArray(parent)) parent.splice(key, 1); else delete parent[key]; }
    else if (kind === "extraKey") { if (!isObject(value)) continue; Object.defineProperty(value, pick(["zzz", "__proto__", "constructor", "toString", "length"]), { value: badToString(), enumerable: true, writable: true, configurable: true }); i++; done.push([pattern, kind]); continue; }
    else if (kind === "duplicatedId") {
      if (key !== "id" || typeof path[path.length - 2] !== "number") continue;
      const list = at(doc, path.slice(0, -2)); if (!Array.isArray(list)) continue;
      const other = list.find((x, n) => n !== path[path.length - 2] && x && x.id !== undefined); if (!other) continue; parent[key] = other.id;
    } else if (kind === "danglingId") { if (!ID_KEY.test(String(key))) continue; parent[key] = "nowhere"; }
    else {
      if (!RECORD.test(pattern)) continue;
      const otherPattern = pick(PATTERNS.filter(p => RECORD.test(p) && p !== pattern)), otherPath = pick(patterns.get(otherPattern));
      const otherParent = at(doc, otherPath.slice(0, -1)), otherKey = otherPath[otherPath.length - 1];
      if (!otherParent || otherParent[otherKey] === undefined) continue;
      parent[key] = otherParent[otherKey]; otherParent[otherKey] = value; spoiled.push(otherPath);
    }
    spoiled.push(path); done.push([pattern, kind]); i++;
  }
  return { doc, done, spoiled };
}

const DROPS_TEXT = new Set(["number", "negative", "huge", "true", "false", "null"]);
function wordsKept(spoiled) {
  const out = [];
  (function walk(value, path) {
    if (spoiled.some(s => s.every((k, i) => path[i] === k))) return;
    if (typeof value === "string") for (const m of value.match(/w\d+q/g) || []) out.push([m, patternOf(path), path]);
    else if (value && typeof value === "object") for (const key of Object.keys(value)) walk(value[key], [...path, Array.isArray(value) ? Number(key) : key]);
  })(FULL, []);
  return out;
}

const errors = [];
const console0 = [...new Set([window.console, globalThis.console])];
const realLog = console.log;
for (const c of console0) { c.error = e => errors.push(String(e && e.stack || e)); c.warn = () => {}; }
window.addEventListener("error", e => errors.push(String(e.error && e.error.stack || e.message)));
process.on("unhandledRejection", e => errors.push("unhandled " + String(e && e.stack || e)));
const tick = () => new Promise(r => setImmediate(r));
async function settle() { for (let i = 0; i < 2; i++) { try { if (projectedSession()) settleBeforeCapture(); else undoOwner().flush(); } catch (e) { errors.push(String(e.stack)); } await tick(); } }
const toastBox = () => document.getElementById("toast-host");
const errorToasts = () => [...toastBox().querySelectorAll(".toast.error")].map(t => t.textContent);

function visible() {
  const out = [];
  (function walk(el) {
    if (el.hidden || el.id === "toast-host" || el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "TEMPLATE") return;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") out.push(el.value);
    for (const c of el.childNodes) if (c.nodeType === 1) walk(c); else if (c.nodeType === 3) out.push(c.data);
  })(document.body);
  return out.join(" ");
}

let stamp = 0;
const fileOf = (text, name) => new File([text], name || "damaged.splitpage", { lastModified: ++stamp });
const handleFor = (text, name) => { const file = fileOf(text, name); return { file, handle: { kind: "file", name: file.name, getFile: async () => file, queryPermission: async () => "granted", requestPermission: async () => "granted", isSameEntry: async o => o && o.name === file.name } }; };
async function openText(text, name, handled) {
  const { file, handle } = handleFor(text, name);
  return openDocument({ kind: "file", file, handle: handled ? handle : null, options: { skipSnapshot: true } });
}
async function openClean() {
  if (writerControls().writerFlowControl()) writerControls().closeWriter();
  const clean = JSON.parse(FULL_TEXT);
  clean.title = "Clean";
  await openText(JSON.stringify(clean), "clean.splitpage", true);
  await settle();
}

const ENTRIES = {
  open: async text => ({ ok: await openText(text) }),
  beside: async text => { await openClean(); return { ok: await openText(text, "copy of clean.splitpage", true) }; },
  drop: async text => {
    const before = currentDocument();
    window.__newTab.open();
    const page = document.getElementById("newtab-page"), { file } = handleFor(text, "dropped.splitpage");
    const e = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files: [file], items: [], types: ["Files"] } });
    page.dispatchEvent(e);
    for (let i = 0; i < 200 && currentDocument() === before; i++) await new Promise(r => setTimeout(r, 2));
    return { ok: currentDocument() !== before };
  },
  draft: async text => ({ ok: await applyTakenDraft({ header: { origin: { kind: "untitled" } }, stateJson: text }) !== "failed" }),
  version: async text => {
    await openClean();
    const ticket = historyOwner().captureSnapshot("damaged", JSON.parse(text));
    if (!ticket) return { ok: false, refused: "not captured" };
    const stored = await ticket.done;
    if (!stored.stored) return { ok: false, refused: "not stored " + stored.code };
    const out = await restoreMergeSnapshot(ticket.id);
    return { ok: out === "restored", refused: out };
  },
  history: async (text, seed) => {
    await openClean();
    const doc = JSON.parse(text), id = currentDocument().docId;
    const base = JSON.parse(JSON.stringify(currentDocument())); base.title = "Base " + seed;
    const ticket = historyOwner().captureSnapshot("base", base);
    await ticket.done;
    const bundle = JSON.parse(JSON.stringify(await historyOwner().exportHistoryAll()));
    const own = bundle.docs.find(d => d.docId === id), snap = own.snapshots.find(x => x.meta.id === ticket.id);
    snap.meta.id = "s" + String(seed).padStart(12, "0") + snap.meta.id.slice(13);
    snap.stateJson = JSON.stringify({ ...doc, docId: id });
    if (seed % 7 === 0) snap.meta[Object.keys(snap.meta)[seed % Object.keys(snap.meta).length]] = [null, 7, {}, "x", JSON.parse('{"toString":1}')][seed % 5];
    const result = await historyOwner().importHistoryBundle({ docs: [{ docId: id, title: "Clean", snapshots: [snap] }] });
    if (!result.added) return { ok: seed % 7 === 0 ? undefined : false, refused: "not imported " + JSON.stringify(result).slice(0, 120) };
    const out = await restoreMergeSnapshot(snap.meta.id);
    return { ok: out === "restored", refused: out };
  }
};

function invoke(id) { appActions.invoke(id, "menu"); }
const TABS = {
  split: async doc => { if (writerControls().writerFlowControl()) writerControls().closeWriter(); invoke("split"); await settle();
    const n = document.querySelectorAll('#rows .cell-editable[data-field="audioText"]').length; return n === doc.rows.length ? null : "cells " + n + " of " + doc.rows.length; },
  writer: async doc => { writerControls().openWriter(); await settle(); const n = document.querySelectorAll("#writer-doc .wr-beat").length; const out = n === doc.rows.length ? null : "beats " + n + " of " + doc.rows.length; writerControls().closeWriter(); await settle(); return out; },
  production: async doc => { invoke("workspace-production"); await settle(); return shown(doc.productionTags.filter(t => ["prop", "location", "cast", "gear"].includes(t.cat)).map(t => t.name)); },
  post: async doc => { invoke("workspace-post"); await settle(); return shown(doc.productionTags.filter(t => ["vfx", "sound"].includes(t.cat)).map(t => t.name)); },
  packaging: async doc => { invoke("workspace-packaging"); await settle(); return shown((doc.packaging?.titles ?? []).map(t => t.text)); },
  present: async doc => { invoke("split"); await settle(); invoke("present"); await settle(); const out = shown(doc.rows.map(x => x.audioText)); document.getElementById("pp-close").click(); await settle(); return out; }
};
function shown(texts) {
  const want = texts.flatMap(t => String(t).match(/w\d+q/g) || []);
  if (!want.length) return null;
  const all = visible();
  return want.some(x => all.includes(x)) ? null : "none of " + want.slice(0, 3).join();
}

async function typeAndUndo() {
  invoke("split"); await settle();
  const cell = document.querySelector('#rows .cell-editable[data-field="audioText"]');
  if (!cell) return;
  cell.focus(); setCellSelection(cell, 0, 0);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const e = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
  Object.defineProperty(e, "getTargetRanges", { value: () => [range] });
  cell.dispatchEvent(e); await settle();
  const typed = currentDocument().rows[0].audioText;
  (document.activeElement || document.body).dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  await settle();
  return typed;
}
const build = () => buildSplitpageFile(exportDocumentOf(currentDocument()));
const brief = e => { const lines = String(e).split("\n"); const where = lines.find(l => /src[\\/](?!test)/.test(l)) || ""; return lines[0].replace(/w\d+q/g, "W").slice(0, 100) + " @ " + where.replace(/^.*src[\\/]/, "src/").replace(/\)$/, ""); };

const found = new Map();
function fault(sig, seed, entry, done, more) {
  const list = found.get(sig) || found.set(sig, []).get(sig);
  list.push({ seed, entry, done, more });
}

async function one(seed, plan, only, at = 0) {
  const r = seededRandom(seed * 31 + 5);
  const { doc, done, spoiled } = damage(r, plan);
  const text = JSON.stringify(doc);
  const names = only ? [only.split(",")[at] || only.split(",")[0]] : process.env.ALL ? Object.keys(ENTRIES) : [Object.keys(ENTRIES)[seed % 5]];
  const faults = [];
  for (const entry of names) {
    const bad = (sig, more) => faults.push([sig, entry, more]);
    errors.length = 0; toastBox().textContent = "";
    let stage = "open";
    try {
      if (writerControls().writerFlowControl()) writerControls().closeWriter();
      if (window.__newTab.isOpen()) document.querySelector('#newtab-page [data-newtab-action="dismiss"]').click();
      const out = await ENTRIES[entry](text, seed);
      if (out.ok === undefined) continue;
      await settle();
      if (errors.length) bad("thrown at open: " + brief(errors[0]));
      if (!out.ok) {
        const rowsGone = !Array.isArray(doc.rows);
        if (!rowsGone) bad("refused" + (out.refused ? " " + out.refused : "") + ": " + errorToasts().join().replace(/\S+\.splitpage/g, "F").slice(0, 80));
        continue;
      }
      errors.length = 0;
      const opened = JSON.stringify(currentDocument());
      const lost = wordsKept(spoiled).filter(([word]) => !opened.includes(word));
      if (lost.length) bad("words missing: " + [...new Set(lost.map(x => x[1]))].slice(0, 6).join(" "), lost.slice(0, 3).map(x => x[0] + " " + x[1]).join());
      for (const [tab, draw] of Object.entries(TABS)) {
        stage = tab;
        errors.length = 0;
        const empty = await draw(currentDocument());
        if (errors.length) bad("thrown in " + tab + ": " + brief(errors[0]));
        if (empty) bad("empty " + tab + " tab", empty);
      }
      stage = "type and undo";
      errors.length = 0;
      const before = currentDocument().rows.map(x => x.audioText + "|" + x.visualText);
      await typeAndUndo();
      if (errors.length) bad("thrown typing: " + brief(errors[0]));
      const after = currentDocument().rows.map(x => x.audioText + "|" + x.visualText);
      if (JSON.stringify(before) !== JSON.stringify(after)) bad("undo did not restore the typed letter", JSON.stringify([before[0], after[0]]).slice(0, 200));
      stage = "save";
      errors.length = 0;
      const first = build();
      toastBox().textContent = "";
      if (!await openText(first, "saved.splitpage")) { bad("saved file does not reopen: " + errorToasts().join().slice(0, 80)); continue; }
      await settle();
      const second = build();
      if (errors.length) bad("thrown saving or reopening: " + brief(errors[0]));
      if (second !== first) {
        const a = JSON.parse(first), b = JSON.parse(second);
        const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
        const k = keys[0], x = JSON.stringify(a[k]) || "", y = JSON.stringify(b[k]) || "";
        let n = 0; while (n < x.length && x[n] === y[n]) n++;
        bad("second save differs: " + keys.join(), x.slice(Math.max(0, n - 80), n + 120) + " => " + y.slice(Math.max(0, n - 80), n + 120));
      }
    } catch (e) { bad("threw in " + stage + ": " + brief(e.stack || e)); }
  }
  return { faults, done };
}

test("seeded damaged files open by every way in, draw, edit, save and reopen", async () => {
  const from = Number(process.env.FROM || 0), count = Number(process.env.COUNT || 40);
  const only = process.env.SEEDS ? process.env.SEEDS.split(",").map(Number) : null;
  const plan = process.env.PLAN ? JSON.parse(process.env.PLAN) : null;
  const tally = {};
  for (const [at, seed] of (only ?? Array.from({ length: count }, (_, i) => from + i + 1)).entries()) {
    const { faults, done } = await one(seed, plan, process.env.ENTRY, at);
    for (const [pattern, kind] of done) tally[kind] = (tally[kind] || 0) + 1;
    for (const [sig, entry, more] of faults) fault(sig, seed, entry, done, more);
    if (only) realLog(seed, JSON.stringify(done), JSON.stringify(faults));
  }
  for (const [sig, list] of found) {
    const best = list.slice().sort((a, b) => a.done.length - b.done.length);
    const record = { sig, n: list.length, entries: [...new Set(list.map(x => x.entry))], fields: [...new Set(best.filter(x => x.done.length === 1).map(x => x.done[0].join(" ")))].slice(0, 40), examples: best.slice(0, 3) };
    if (process.env.OUT) appendFileSync(process.env.OUT, JSON.stringify(record) + "\n");
    else realLog("F", JSON.stringify(record).slice(0, 600));
  }
  realLog("files", only ? only.length : count, "patterns", PATTERNS.length, "kinds", JSON.stringify(tally));
});
