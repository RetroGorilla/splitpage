import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { seededRandom } from "./merge-corpus.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { sanitizeHtml, scriptCellOf } from "../bootstrap/richtext.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { projection } from "../core/text/runs.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
window.scrollTo = () => {};
globalThis.CustomEvent = window.CustomEvent;
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const env = process.env;
const REMOVED = env.REMOVED === "1";
const only = env.SEED ? env.SEED.split(",").map(Number) : null;
const N = Number(env.N || 40), FROM = Number(env.FROM || 0), STEPS = Number(env.STEPS || 10);
const SKIP = new Set((env.SKIP || "").split(",").filter(Boolean));
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const tag = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${name}</span>`;
const source = () => ({ schema: 5, title: "Fuzz title here", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "Alpha one two.", visualText: "Wide shot here", paragraphStart: true },
    { id: "r2", audioText: `Beta <strong>bold</strong> ${tag("prop", "mug")} end.`, visualText: `See ${tag("prop", "mug")} now` },
    { id: "r3", audioText: "Gamma noted three.", visualText: "", paragraphStart: true },
    { id: "r4", audioText: "Delta four five.", visualText: "Close up" }],
  sections: [{ id: "s1", name: "Opening scene", firstSceneId: "r1" }, { id: "s2", name: "Middle part", firstSceneId: "r3" }] });

const plain = html => projection(scriptCellOf(html || ""));
const allText = d => [d.rows.map(r => plain(r.audioText)).join(""), d.rows.map(r => plain(r.visualText)).join(""), d.title,
  (d.sections ?? []).map(s => s.name).join("\u0002")].join("\u0001");
const count = (text, word) => text.split(word).length - 1;
const strip = d => ({ title: d.title, rows: d.rows.map(r => [r.id, r.audioText, r.visualText, !!r.paragraphStart]),
  sections: (d.sections ?? []).map(s => [s.id, s.name, s.firstSceneId]), comments: (d.comments ?? []).map(c => [c.id, c.rowId, c.body]) });
const root = () => document.getElementById("writer-doc");
const flow = () => writerControls().writerFlowControl();
const tokenAt = (text, at) => [...text.matchAll(/[ktp]\d+q/g)].some(m => m.index < at && at < m.index + m[0].length);

function fire(target, Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

async function settle() {
  await wait(3);
  settleBeforeCapture();
  await wait(3);
}

const errors = [];
window.addEventListener("error", event => { errors.push(String(event.error?.stack ?? event.message)); event.preventDefault(); });

async function run(seed, mode, surface, t) {
  const r = seededRandom(seed * 13 + (surface === "writer" ? 1 : 2) + (mode === "shared" ? 5 : 0));
  const pick = list => list[Math.floor(r() * list.length)], upto = k => Math.floor(r() * (k + 1)), chance = p => r() < p;
  const writer = surface === "writer";
  const log = [], told = [], live = new Set(), mine = new Set(), theirs = new Set();
  let serial = seed * 100, app = null, peer = null, usedHistory = false;
  errors.length = 0;
  const peerLost = new Set(), peerGone = new Set();
  let joinedByPeer = false;
  t.mock.method(notices, "show", (...a) => { told.push(String(a[0])); });
  t.mock.method(console, "error", (...a) => { errors.push(a.map(x => x?.stack ?? String(x)).join(" ")); });
  t.mock.method(console, "warn", () => {});
  const note = line => { log.push(line); if (only) process.stdout.write("  " + line + "\n"); };
  const fail = (kind, detail = "") => { throw Object.assign(new Error(kind), { fault: kind, detail }); };
  const doc = () => currentDocument();

  openSolo(t, source(), { format4: true });
  if (mode === "shared") {
    adoptReplacement(migrateRows(source()));
    const result = await sharedEntry().enter(undefined, undefined, undefined, entryPorts => (hydration, failedClose) => {
      const { backend, native } = openNativeEditor(entryPorts, hydration, failedClose);
      app = native;
      return { ...backend, unconfirmedEdits: () => false };
    });
    assert.equal(result?.ok, true);
    peer = openNativeSession({ kind: "state", state: app.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  }
  const pull = () => { if (peer) applyNativePeerUpdate(peer, app.encodeState()); };
  const push = () => { if (peer) applyNativePeerUpdate(app, peer.encodeState()); };

  if (writer) { writerControls().openWriter(); root().focus(); }
  await settle();
  const start = JSON.stringify(strip(doc()));

  function cellOf(kind, id) {
    if (kind === "title") return document.getElementById(writer ? "writer-title" : "doc-title");
    if (kind === "heading") return root()?.querySelector(`.wr-heading[data-scene="${id}"]`);
    if (writer) return root()?.querySelector(`.wr-beat[data-id="${id}"]`);
    return document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="${kind === "visual" ? "visualText" : "audioText"}"]`);
  }
  const textFor = (kind, id, d = doc()) => kind === "title" ? d.title : kind === "heading" ? d.sections.find(s => s.id === id)?.name ?? ""
    : plain(d.rows.find(x => x.id === id)?.[kind === "visual" ? "visualText" : "audioText"]);
  const boundary = (text, at) => { while (at > 0 && tokenAt(text, at)) at--; return at; };

  function choose(kindWanted) {
    const kinds = writer ? ["narration", "narration", "narration", "narration", "heading", "title"]
      : ["narration", "narration", "narration", "visual", "visual", "title"];
    let kind = kindWanted ?? pick(kinds);
    if (kind === "heading" && !doc().sections?.length) kind = "narration";
    const id = kind === "title" ? "" : kind === "heading" ? pick(doc().sections).id : pick(doc().rows).id;
    return { kind, id };
  }

  function place(target, from, to = from) {
    const { kind, id } = target;
    if (kind === "title") {
      const input = cellOf(kind);
      input.focus();
      input.setSelectionRange(from, to);
    } else if (writer) {
      root().focus();
      const point = offset => kind === "heading" ? { kind: "heading", sceneId: id, offset } : { kind: "beat", rowId: id, offset };
      flow().place({ anchor: point(from), head: point(to) });
    } else {
      const cell = cellOf(kind, id);
      if (!cell) return false;
      cell.focus();
      setCellSelection(cell, from, to);
    }
    fire(document, "Event", "selectionchange", {});
    return true;
  }

  function somewhere(kindWanted, selecting = 0) {
    for (let i = 0; i < 6; i++) {
      const target = choose(kindWanted), text = textFor(target.kind, target.id);
      let from = boundary(text, pick([0, text.length, upto(text.length), upto(text.length)])), to = from;
      if (chance(selecting)) {
        to = boundary(text, upto(text.length));
        if (to < from) [from, to] = [to, from];
      }
      if (place(target, from, to)) return { ...target, from, to };
    }
    return null;
  }

  const host = () => document.activeElement;
  function insertDefault(text) {
    const active = host();
    if (active instanceof window.HTMLInputElement) { active.setRangeText(text, active.selectionStart, active.selectionEnd, "end"); return; }
    const selection = document.getSelection(), range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    selection.collapse(node, text.length);
  }
  function insert(inputType, data) {
    const active = host(), input = active instanceof window.HTMLInputElement, selection = document.getSelection();
    if (!input && (!selection.rangeCount || !active.matches("#writer-doc, .cell-editable") || !active.contains(selection.anchorNode))) return;
    const range = input ? null : selection.getRangeAt(0).cloneRange();
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
    Object.defineProperty(event, "getTargetRanges", { value: () => range ? [range] : [] });
    if (!active.dispatchEvent(event)) return;
    if (inputType === "insertText") insertDefault(data);
    fire(active, "InputEvent", "input", { inputType, data });
  }
  const typeText = text => { for (const c of text) insert("insertText", c); };
  const key = (k, o = {}) => {
    const event = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o });
    host().dispatchEvent(event);
    return event.defaultPrevented;
  };

  function begin() {
    const target = host(), input = target instanceof window.HTMLInputElement;
    const selection = document.getSelection();
    let selected = "";
    if (input) selected = target.value.slice(target.selectionStart, target.selectionEnd);
    else selected = selection.rangeCount ? selection.getRangeAt(0).toString() : "";
    const comp = { target, input, data: "", node: null, at: 0, started: false };
    const event = fire(target, "CompositionEvent", "compositionstart", { cancelable: true, data: selected });
    comp.refused = event.defaultPrevented;
    return comp;
  }

  function mutate(comp, next) {
    if (comp.input) {
      const el = comp.target;
      if (!comp.started) { comp.at = el.selectionStart; el.setRangeText("", el.selectionStart, el.selectionEnd, "end"); }
      el.value = el.value.slice(0, comp.at) + next + el.value.slice(comp.at + comp.data.length);
      el.setSelectionRange(comp.at + next.length, comp.at + next.length);
    } else {
      if (!comp.started) {
        const selection = document.getSelection();
        if (!selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        if (range.startContainer.nodeType === 3) { comp.node = range.startContainer; comp.at = range.startOffset; }
        else { comp.node = document.createTextNode(""); range.insertNode(comp.node); comp.at = 0; }
      }
      comp.node.replaceData(comp.at, comp.data.length, next);
      document.getSelection().collapse(comp.node, comp.at + next.length);
    }
    comp.started = true;
    comp.data = next;
    return true;
  }

  function intact(comp) {
    if (!comp.started || comp.refused || comp.tapped || told.length) return;
    if (comp.input) {
      if (comp.target.value.slice(comp.at, comp.at + comp.data.length) !== comp.data) fail("composing text repainted", "title " + comp.target.value);
    } else if (!comp.node.isConnected || comp.node.data.slice(comp.at, comp.at + comp.data.length) !== comp.data) {
      fail("composing text repainted", `node connected=${comp.node.isConnected} "${comp.node.data}" wanted "${comp.data}"`);
    }
  }

  function update(comp, next, inputType = "insertCompositionText") {
    intact(comp);
    const type = inputType, data = type === "insertCompositionText" ? next : null;
    fire(comp.target, "KeyboardEvent", "keydown", { key: "Unidentified", keyCode: 229, isComposing: true });
    fire(comp.target, "InputEvent", "beforeinput", { inputType: type, isComposing: true, data });
    if (type === "insertCompositionText") fire(comp.target, "CompositionEvent", "compositionupdate", { data: next });
    if (!mutate(comp, next)) return;
    fire(comp.target, "InputEvent", "input", { inputType: type, isComposing: true, data });
    if (type !== "insertCompositionText") fire(comp.target, "CompositionEvent", "compositionupdate", { data: next });
  }

  const finishComposition = comp => {
    if (comp.ended) return;
    comp.ended = true;
    intact(comp);
    fire(comp.target, "CompositionEvent", "compositionend", { data: comp.data });
    if (env.FIREFOX === "1") fire(comp.target, "InputEvent", "input", { inputType: "insertCompositionText", data: comp.data });
  };

  function excuse(words) { for (const w of words) live.delete(w); }
  const lostOn = (before, after, words) => [...words].filter(w => count(after, w) < count(before, w));

  const peerText = () => allText(peer.document());
  function peerOp(at) {
    if (!peer) return;
    const synced = chance(.8);
    if (synced) pull();
    const d = peer.document();
    const word = "p" + ++serial + "q";
    const near = at && at.kind !== "title" && at.kind !== "heading" && d.rows.some(x => x.id === at.id) && chance(.8);
    const row = near ? d.rows.find(x => x.id === at.id) : pick(d.rows);
    const field = near && at.kind === "visual" ? "visual" : "narration";
    const textOfRow = () => plain(field === "visual" ? row.visualText : row.audioText);
    const spot = () => {
      const text = textOfRow();
      const from = near ? Math.min(at.from, text.length) : upto(text.length), to = near ? Math.min(at.to, text.length) : from;
      const where = pick(["before", "inside", "after", "at"]);
      const value = where === "before" ? upto(from) : where === "inside" ? from + upto(Math.max(0, to - from)) : where === "after" ? to + upto(text.length - to) : from;
      return boundary(text, value);
    };
    const range = (target, from, to = from) => {
      const found = peer.commands.anchorText(target, from, to);
      return found.kind === "anchored" ? found.range : null;
    };
    const before = peerText();
    const ops = ["type", "type", "type", "delete", "delete", "split", "move", "undo", "redo", "format", "comment", "tag", "join"];
    if (REMOVED) ops.push("remove", "remove", "remove", "remove", "remove");
    if (at?.kind === "title") ops.push("title", "title", "title", "title");
    if (at?.kind === "heading") ops.push("heading", "heading", "heading", "heading");
    const op = pick(ops.filter(o => !SKIP.has("p" + o)));
    let out = null, what = "";
    if (op === "type") {
      const x = spot(), g = range({ beat: row.id, cell: field }, x);
      if (g) out = peer.commands.typeText(g, word, {});
      if (out?.kind === "written") theirs.add(word);
      what = `${row.id}.${field}@${x} ${word}`;
    } else if (op === "delete") {
      const text = textOfRow();
      const a = near && chance(.6) ? Math.max(0, at.from - upto(6)) : upto(text.length);
      const b = Math.min(text.length, near && chance(.6) ? at.to + upto(6) : a + upto(6));
      const g = a < b && range({ beat: row.id, cell: field }, a, b);
      if (g) out = peer.commands.deleteText(g);
      what = `${row.id}.${field}@${a}-${b}`;
    } else if (op === "split") {
      const text = plain(row.audioText), x = boundary(text, near && chance(.6) ? Math.min(at.from, text.length) : upto(text.length));
      const g = range({ beat: row.id, cell: "narration" }, x);
      if (g) out = peer.commands.splitRow(g);
      what = `${row.id}@${x}`;
    } else if (op === "join" && d.rows.length > 1) {
      pull();
      const rows = peer.document().rows;
      const index = rows.findIndex(x => x.id === row.id);
      let lower = near && chance(.5) && index + 1 < rows.length ? index + 1 : Math.max(1, index);
      if (!REMOVED && at && rows[lower].id === at.id) lower = index + 1 < rows.length ? index + 1 : 0;
      if (lower > 0 && (REMOVED || !at || rows[lower].id !== at.id)) {
        out = peer.commands.joinRow(rows[lower].id, rows[lower - 1].id, " ");
        what = `${rows[lower].id} into ${rows[lower - 1].id}`;
      }
    } else if (op === "move") {
      pull();
      const other = pick(peer.document().rows);
      if (other.id !== row.id) out = peer.commands.moveBlocks([{ kind: "beat", id: row.id }], { kind: "beat", id: other.id });
      what = `${row.id} before ${other.id}`;
    } else if (op === "remove" && d.rows.length > 2) {
      pull();
      out = peer.commands.removeRows([row.id]);
      if (out.kind === "written") peerGone.add(row.id);
      what = row.id;
    } else if (op === "undo") out = peer.commands.undo();
    else if (op === "redo") out = peer.commands.redo();
    else if (op === "format" || op === "comment") {
      const text = textOfRow();
      const a = near ? Math.max(0, at.from - upto(5)) : upto(text.length), b = Math.min(text.length, near ? at.to + upto(5) : a + upto(5));
      const g = a < b && range({ beat: row.id, cell: field }, a, b);
      if (g && op === "format") out = peer.commands.formatText(g, { kind: "plain", mark: pick(["b", "i", "hl"]), on: chance(.8) });
      else if (g) out = peer.commands.createComment({ field: field === "visual" ? "visualText" : "audioText", rowId: row.id, anchorId: "c" + serial, quotedText: text.slice(a, b),
        author: "Peer", body: "note", createdAt: "2026-12-01T00:00:00.000Z", range: g });
      what = `${row.id}.${field}@${a}-${b}`;
    } else if (op === "tag") {
      const found = pick(d.productionTags ?? []);
      if (found) out = peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [found.id], fields: { name: pick(["cup", "mugs", "big mug"]) + serial } });
      what = found?.name ?? "";
    } else if (op === "title") {
      const x = boundary(d.title, chance(.5) && at ? Math.min(at.from, d.title.length) : upto(d.title.length));
      if (chance(.6)) {
        const g = range({ beat: "", cell: "title" }, x);
        if (g) out = peer.commands.typeTitle(g, word);
        if (out?.kind === "written") theirs.add(word);
        what = `@${x} ${word}`;
      } else {
        const b = Math.min(d.title.length, x + 1 + upto(5)), g = x < b && range({ beat: "", cell: "title" }, x, b);
        if (g) out = peer.commands.deleteTitle(g);
        what = `delete ${x}-${b}`;
      }
    } else if (op === "heading") {
      const scene = d.sections?.find(s => s.id === at.id);
      if (scene) {
        const x = boundary(scene.name, chance(.5) ? Math.min(at.from, scene.name.length) : upto(scene.name.length));
        const g = range({ beat: at.id, cell: "name" }, x);
        if (g) out = peer.commands.renameHeading(g, word);
        if (out?.kind === "written") theirs.add(word);
        what = `${at.id}@${x} ${word}`;
      }
    }
    if (out?.kind !== "written") return;
    if (op === "join") joinedByPeer = true;
    const lost = lostOn(before, peerText(), new Set([...mine, ...theirs]));
    excuse(lost);
    for (const w of lost) peerLost.add(w);
    if (at && at.from < at.to && theirs.has(word)) theirs.delete(word);
    const deliver = chance(.85);
    if (deliver) push();
    note(`    peer ${op} ${what}${synced ? "" : " (unaware)"}${deliver ? "" : " (held)"}`);
    if (theirs.has(word) && count(peerText(), word) === 1) live.add(word);
  }

  function selectedWords(at) {
    if (!at || at.from === at.to) return [];
    const text = textFor(at.kind, at.id), gone = text.slice(0, at.from) + text.slice(at.to);
    return lostOn(text, gone, mine).concat(lostOn(text, gone, theirs));
  }

  const commands = {
    Enter: () => { if (!key("Enter") && !(host() instanceof window.HTMLInputElement)) insert(writer ? "insertParagraph" : "insertLineBreak", null); },
    AltEnter: () => { key("Enter", { altKey: true }); },
    Tab: () => { key("Tab"); },
    Bold: () => { key("b", { ctrlKey: true }); },
    Undo: () => { usedHistory = true; key("z", { ctrlKey: true }); },
    BoldButton: () => {
      const button = document.querySelector(writer ? '#writer .wr-fmt[data-cmd="bold"]' : '#rows .mini-toolbar button[data-cmd="bold"]');
      if (!button) return;
      fire(button, "Event", "pointerdown", { cancelable: true });
      fire(button, "MouseEvent", "click", { cancelable: true });
    }
  };

  async function composeStep() {
    const takeBack = chance(.2);
    let at = somewhere(undefined, takeBack ? 0 : .25);
    if (!at) return;
    let taken = "";
    if (takeBack) {
      const text = textFor(at.kind, at.id);
      const blanked = text.replace(/[ktp]\d+q/g, m => " ".repeat(m.length));
      const words = [...blanked.matchAll(/[A-Za-z]{3,}/g), ...text.matchAll(/[ktp]\d+q/g)];
      if (!words.length) return;
      const found = pick(words);
      taken = found[0];
      const caret = found.index + (/\d/.test(taken) ? taken.length : pick([taken.length, taken.length, 1, 0]));
      at = { ...at, from: caret, to: caret };
      if (!place(at, caret)) return;
    }
    if (chance(.15)) peerOp(at);
    const word = "k" + ++serial + "q", android = !takeBack && chance(.25);
    const replaced = selectedWords(at);
    told.length = 0;
    const where = `${at.kind} ${at.id}@${at.from}-${at.to}`;
    const comp = begin();
    note(`compose ${word} ${where}${takeBack ? ` taking back "${taken}"` : ""}${android ? " android" : ""}${comp.refused ? " (start refused)" : ""}`);
    let comment = null;
    if (takeBack) {
      const spot = comp.input ? null : document.getSelection().anchorNode;
      if (comp.input) comp.at = comp.target.value.lastIndexOf(taken, comp.target.selectionStart);
      else {
        let from = -1;
        for (let i = spot?.data?.indexOf(taken) ?? -1; i >= 0; i = spot.data.indexOf(taken, i + 1)) if (i <= document.getSelection().anchorOffset) from = i;
        if (from < 0) { note("    word not in one node"); fire(comp.target, "CompositionEvent", "compositionend", { data: "" }); await settle(); return; }
        comp.node = spot;
        comp.at = from;
      }
      comp.started = true;
      comp.data = taken;
      fire(comp.target, "CompositionEvent", "compositionupdate", { data: taken });
      const base = textFor(at.kind, at.id).indexOf(taken);
      comment = { ...at, from: base, to: base + taken.length };
      replaced.push(...(/\d/.test(taken) ? [taken] : []));
    }
    peerLost.clear();
    const near = comment ?? at;
    const words = [word];
    const updates = 1 + upto(3);
    const steps = [];
    for (let i = 1; i < updates; i++) steps.push(word.slice(0, Math.max(1, Math.floor(word.length * i / updates))));
    steps.push(word);
    if (android) {
      const second = "k" + ++serial + "q";
      steps.push(word + " ", word + " " + second.slice(0, 2), word + " " + second);
      words.push(second);
    }
    for (const [index, next] of steps.entries()) {
      if (comp.ended) break;
      if (chance(.2)) peerOp(near);
      if (android && index && chance(.2) && comp.data.length > 1) {
        update(comp, comp.data.slice(0, -1), "deleteContentBackward");
        note("    backspace inside");
      }
      update(comp, next);
      if (chance(.15)) await wait(2);
      if (comp.started && !comp.input && !comp.node.isConnected) {
        if (!comp.refused && !told.length) fail("composing text repainted", "after " + next);
        note("    composing node gone, browser ends the composition");
        finishComposition(comp);
        break;
      }
    }
    if (chance(.45)) peerOp(near);
    if (chance(.1)) peerOp(near);
    const endings = ["commit", "commit", "cancel", "blur", "blurLate", "caret", "click", "command", "command", "command", "letter", "letter"];
    const ending = pick(endings.filter(e => !SKIP.has(e)));
    let expected = words;
    let command = "";
    if (ending === "cancel") {
      if (!comp.ended) update(comp, "");
      finishComposition(comp);
      expected = [];
    } else if (ending === "blur") {
      finishComposition(comp);
      host()?.blur?.();
    } else if (ending === "blurLate") {
      host()?.blur?.();
      finishComposition(comp);
    } else if (ending === "caret") {
      const moved = somewhere();
      command = moved ? `to ${moved.kind} ${moved.id}@${moved.from}` : "";
      finishComposition(comp);
    } else if (ending === "click") {
      const button = pick([...document.querySelectorAll(writer ? "#writer .wr-fmt[data-cmd='bold'], #writer-title" : "#rows .mini-toolbar button[data-cmd='bold'], #doc-title, #rows .row-num")]);
      if (button && chance(.5)) {
        command = button.id || button.className;
        fire(button, "Event", "pointerdown", { cancelable: true });
        fire(button, "MouseEvent", "mousedown", { cancelable: true });
        comp.tapped = true;
        finishComposition(comp);
        fire(button, "MouseEvent", "mouseup", {});
        fire(button, "MouseEvent", "click", { cancelable: true });
      } else {
        fire(document.body, "Event", "pointerdown", { cancelable: true });
        comp.tapped = true;
        const moved = somewhere();
        command = moved ? `to ${moved.kind} ${moved.id}@${moved.from}` : "";
        finishComposition(comp);
      }
    } else if (ending === "command") {
      comp.tapped = true;
      command = pick(Object.keys(commands).filter(c => (writer ? c !== "AltEnter" : true) && !SKIP.has(c)));
      if (chance(.15)) {
        if (command === "Enter" || command === "Tab") key(command, { isComposing: true, keyCode: 229 });
        else commands[command]();
        command += " while composing";
        finishComposition(comp);
      } else {
        finishComposition(comp);
        commands[command]();
      }
    } else {
      finishComposition(comp);
      await wait(Number(env.PAUSE || 0));
      if (ending === "letter") {
        const typed = "t" + ++serial + "q";
        command = typed;
        const before = allText(doc());
        typeText(typed);
        await settle();
        if (count(allText(doc()), typed) === 1) { mine.add(typed); live.add(typed); }
        else if (!told.length) fail("letter after composition lost", `${typed} count ${count(allText(doc()), typed)} was ${count(before, typed)}`);
      }
    }
    note(`  end ${ending} ${command}`);
    await settle();
    push();
    await settle();
    excuse(replaced);
    if (takeBack && (peerLost.has(taken) || peerGone.has(at.id))) { expected = []; note("    the co-writer deleted the word being changed"); }
    if (/Undo/.test(command)) excuse([...live]);
    const text = allText(doc());
    for (const w of expected) {
      mine.add(w);
      const n = count(text, w);
      if (n > 1) fail("committed word doubled", `${w} x${n} ${JSON.stringify(text)}`);
      if (n === 1) live.add(w);
      else if (!told.length && !/Undo|cancel/.test(command)) {
        fail("committed word lost", `${w} ${JSON.stringify(text)}`);
      }
    }
    if (ending === "cancel" && words.some(w => count(text, w))) fail("cancelled word stored", JSON.stringify(text));
    if (told.length) note("    notice " + told.join(" | "));
  }

  async function typeStep() {
    const at = somewhere(undefined, .15);
    if (!at) return;
    const word = "t" + ++serial + "q", replaced = selectedWords(at);
    told.length = 0;
    note(`type ${word} ${at.kind} ${at.id}@${at.from}-${at.to}`);
    typeText(word);
    await settle();
    excuse(replaced);
    mine.add(word);
    if (count(allText(doc()), word) === 1) live.add(word);
    else if (!told.length) fail("typed word lost", `${word} ${JSON.stringify(allText(doc()))}`);
  }

  async function historyStep() {
    const redo = chance(.35);
    usedHistory = true;
    if (writer) root().focus(); else document.querySelector("#rows .cell-editable")?.focus();
    key("z", { ctrlKey: true, shiftKey: redo });
    note(redo ? "redo" : "undo");
    await settle();
    excuse([...live]);
  }

  const shown = node => node.textContent.replace(/[\u200b\n]/g, "");
  function checkScreen(label) {
    const d = doc();
    for (const x of d.rows) {
      for (const [kind, field] of writer ? [["narration", "audioText"]] : [["narration", "audioText"], ["visual", "visualText"]]) {
        const cell = cellOf(kind, x.id);
        const want = plain(x[field]).replace(/\n/g, "");
        if (!cell) { if (want || kind === "narration") fail("screen misses beat", `${label} ${x.id} ${field}`); continue; }
        const got = shown(cell).replace(/B-roll:/g, "\uFFFC");
        if (got !== want) fail("screen differs", `${label} ${x.id} ${field} shown "${got}" stored "${want}"`);
      }
    }
    const title = cellOf("title");
    if (title && title.value !== d.title) fail("screen differs", `${label} title shown "${title.value}" stored "${d.title}"`);
    if (writer) for (const s of d.sections ?? []) {
      const heading = cellOf("heading", s.id);
      if (heading && shown(heading) !== s.name) fail("screen differs", `${label} heading shown "${shown(heading)}" stored "${s.name}"`);
    }
  }

  function checkDocument(label) {
    const d = doc();
    for (const [name, list] of [["row", d.rows], ["section", d.sections ?? []], ["comment", d.comments ?? []], ["tag", d.productionTags ?? []]]) {
      const ids = list.map(x => x.id);
      if (ids.some(id => !id)) fail(name + " without id", label);
      if (new Set(ids).size !== ids.length) fail("duplicate " + name + " ids", label + " " + ids);
    }
    if (errors.length) fail("console error", errors[0].slice(0, 900));
    const text = allText(d);
    for (const w of live) if (count(text, w) !== 1) fail(count(text, w) ? "word doubled" : "word gone", `${label} ${w} x${count(text, w)} ${JSON.stringify(text)}`);
  }

  async function probe(label) {
    told.length = 0;
    const letter = "Ω";
    const before = count(allText(doc()), letter);
    const active = host();
    let here = false;
    if (chance(.5) && writer && active === root()) {
      const range = flow()?.selection();
      const p = range?.anchor;
      here = !!p && p.kind === "beat" && range.head.offset === p.offset && !tokenAt(textFor("narration", p.rowId), p.offset);
    }
    if (here) { typeText(letter); await settle(); }
    let landed = count(allText(doc()), letter) - before;
    if (!landed) {
      const row = pick(doc().rows);
      if (writer && !root()?.querySelector(".wr-beat")) fail("writer closed", label);
      place({ kind: "narration", id: row.id }, 0);
      told.length = 0;
      typeText(letter);
      await settle();
      landed = count(allText(doc()), letter) - before;
    }
    if (landed !== 1) fail("editor stops taking typing", `${label} letter landed ${landed} times; notices ${told.join("|")}`);
    if (peer) {
      pull();
      const row = pick(peer.document().rows), mark = "§" + ++serial + "q";
      const g = peer.commands.anchorText({ beat: row.id, cell: "narration" }, 0);
      if (g.kind === "anchored") peer.commands.typeText(g.range, mark, {});
      push();
      await settle();
      const cell = cellOf("narration", row.id);
      if (count(allText(doc()), mark) !== 1 || !cell || !shown(cell).includes(mark)) fail("co-writer change does not appear", `${label} ${row.id} ${mark}`);
      theirs.add(mark);
    }
  }

  const redoKey = async back => {
    if (writer) root().focus(); else (document.querySelector("#rows .cell-editable")).focus();
    key("z", { ctrlKey: true, shiftKey: !back });
    await settle();
  };
  async function unwind(back) {
    let still = 0, skipped = false;
    for (let i = 0; i < 300 && still < 4; i++) {
      told.length = 0;
      const was = JSON.stringify(strip(doc()));
      await redoKey(back);
      if (told.some(x => /could not be (undone|redone)/.test(x))) { skipped = true; still = 0; }
      else still = JSON.stringify(strip(doc())) === was ? still + 1 : 0;
    }
    return skipped;
  }

  try {
    await probe("start");
    for (let n = 0; n < STEPS; n++) {
      const step = pick([composeStep, composeStep, composeStep, composeStep, typeStep, historyStep]);
      if (SKIP.has(step.name)) continue;
      await step();
      told.length = 0;
      pull();
      push();
      await settle();
      if (writer && !root()?.querySelector(".wr-beat")) { writerControls().openWriter(); root().focus(); await settle(); note("reopened writer"); }
      if (peer) {
        try { assert.deepEqual(strip(app.document()), strip(peer.document())); } catch (e) { fail("copies differ", e.message.slice(0, 800)); }
      }
      checkDocument("step " + n);
      checkScreen("step " + n);
      await probe("step " + n);
      note("  probe ok");
      checkDocument("probe " + n);
    }
    const end = JSON.stringify(strip(doc()));
    const kept = [...live].filter(w => theirs.has(w));
    const skipped = await unwind(true);
    const undone = allText(doc());
    if (!peer) {
      if (JSON.stringify(strip(doc())) !== start) fail("undo all does not restore the start", JSON.stringify(strip(doc())) + "\n WANT " + start);
    } else if (skipped) note("an undo step was skipped");
    else {
      const left = [...mine].filter(w => count(undone, w));
      if (left.length || undone.includes("Ω")) fail(joinedByPeer ? "undo leaves my words after a co-writer's join" : "undo leaves my words", left.join() + " " + JSON.stringify(undone));
      const gone = kept.filter(w => count(undone, w) !== 1);
      if (gone.length) fail("undo removes co-writer words", gone.join() + " " + JSON.stringify(undone));
    }
    await unwind(false);
    if (!usedHistory) {
      const now = JSON.stringify(strip(doc()));
      if (now !== end) fail("redo all does not restore the end", now + "\n WANT " + end);
    }
    if (errors.length) fail("console error", errors[0].slice(0, 900));
  } catch (error) {
    error.log = log;
    throw error;
  } finally {
    writerControls().closeWriter();
    await settle();
    peer?.close();
    if (mode === "shared" && sharedSession() && !sharedEntry().leave().ok) forceLeaveSharedSession();
  }
}

for (const mode of (env.MODES || "shared,solo").split(",")) {
  for (const surface of (env.SURFACES || "writer,split").split(",")) {
    test(`composing ${mode} ${surface}`, async t => {
      const found = new Map();
      const seeds = only ?? Array.from({ length: N }, (_, i) => FROM + i + 1);
      for (const seed of seeds) {
        await t.test("seed " + seed, async t => {
          try { await run(seed, mode, surface, t); } catch (error) {
            const kind = error.fault ?? "threw " + String(error.message).slice(0, 100);
            const list = found.get(kind) ?? [];
            list.push({ seed, detail: error.detail ?? error.stack?.slice(0, 1200), log: error.log ?? [] });
            found.set(kind, list);
          }
        });
      }
      for (const [kind, list] of found) {
        list.sort((a, b) => a.log.length - b.log.length);
        const first = list[0];
        process.stdout.write(`\n** ${mode} ${surface}: ${kind} (${list.length} of ${seeds.length}) seeds ${list.map(x => x.seed).slice(0, 15).join(",")}\n` +
          `   replay: SEED=${first.seed} MODES=${mode} SURFACES=${surface} STEPS=${STEPS}\n   ${String(first.detail).slice(0, 900)}\n   steps:\n     ${first.log.join("\n     ")}\n`);
      }
      process.stdout.write(`\n== ${mode} ${surface}: ${seeds.length} seeds from ${seeds[0]}, ${found.size} kinds of failure\n`);
      assert.equal(found.size, 0, [...found.keys()].join("; "));
    });
  }
}
