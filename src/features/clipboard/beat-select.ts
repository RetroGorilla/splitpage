import type { BeatSelectPorts } from "./ports.ts";
import type { BeatRemovalStage, DocumentView, Command } from "../../application/session/document-session.ts";
import { refsIn } from "../../../shared/blob-policy.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { cssAttr } from "../common/dom.ts";
import {
  BEATS_MIME, buildBeatPayload, parseBeatPayload, beatPaste, beatsOnClipboard, setLiveCut
} from "./beat-clip.ts";
import { pasteBeatsCommand, removeBeatsCommand } from "../../application/commands/beats.ts";
import { shiftBeatsCommand } from "../../application/commands/rows.ts";
import { cappedLongText } from "../../core/document/text-policy.ts";
import { galleryOverflowNotice } from "../../application/effects/gallery-overflow.ts";
import { EVERY_OVERLAY, inFront } from "../../application/screen.ts";
import { IS_MAC } from "../common/key-chips.ts";
import { linkOpenedBy } from "../common/link-press.ts";
import { jumpBehavior } from "../common/motion.ts";

const TOLERANCE = 4;
const SCROLL_ZONE = 120;
const SCROLL_MIN = 6;
const SCROLL_MAX = 28;
const NOT_A_BEAT_CLICK = "a[href], button, input, textarea, select, summary, label, .row-menu, .link-popover, .video-popover, .mini-toolbar";
const BEAT_PICTURE = ".scene-gallery-tile";
const SPLIT_VIEW = "#root, #rows";
const READ_ONLY_PREVIEW = ".shared-history-preview";
const HIDES_BEATS ='#rows .hidden-shot-strip, #rows .section-fold[aria-expanded="false"]';

let ports: BeatSelectPorts | null = null;
let track: { cell: HTMLElement; rowId: string | null; x: number; y: number; beat: boolean } | null = null;
interface BeatSelection {
  anchor: string | null | undefined;
  focus: string | null | undefined;
  ids: Set<string>;
  doc: DocumentView | null;
  docId: string | null;
  epoch: number;
}
interface BeatPayload {
  ids: readonly string[];
  nonce: string | null;
  out: ReturnType<typeof buildBeatPayload>;
}
let sel: BeatSelection | null = null;
let lastClicked: { id: string; doc: DocumentView | null } | null = null;
let swallowClick = false;
let scroll: { dir: number; speed: number; raf: number } | null = null;
let styleEl: HTMLStyleElement | null = null;
let menuEl: HTMLDivElement | null = null;
const REFUSED = false;
let pendingCut = false;
let commanded = false;
let originInSplit = true;
let clipWritten: BeatPayload | typeof REFUSED | null = null;

function selectionOf(anchor: string | null | undefined, focus: string | null | undefined, ids: Set<string>): BeatSelection {
  const doc = (ports as BeatSelectPorts).document.current();
  return { anchor: anchor, focus: focus, ids: ids, doc: doc, docId: doc ? doc.docId : null, epoch: (ports as BeatSelectPorts).lifetime.epoch() };
}

function hasBeatSelection() {
  if (!sel) return false;
  const doc = (ports as BeatSelectPorts).document.current();
  if (sel.doc === doc) return true;
  // why: a shared publication replaces the document object for every peer edit, so the selection follows it; a
  // standalone replacement is a reload or a new document and ends the selection
  const present = doc && (ports as BeatSelectPorts).sharing() && doc.docId === sel.docId && (ports as BeatSelectPorts).lifetime.epoch() === sel.epoch
    ? new Set(doc.rows.map(function (r) { return r.id; })) : null;
  const ids = present ? new Set(Array.from(sel.ids).filter(function (id) { return present.has(id); })) : null;
  if (!ids || !ids.size) { clearBeatSelection(); return false; }
  const order = sel.doc ? sel.doc.rows.map(function (r) { return r.id; }) : [];
  const kept = order.filter(function (id) { return ids.has(id); });
  const anchorFirst = order.indexOf(sel.anchor as string) <= order.indexOf(sel.focus as string);
  const anchor = sel.anchor && ids.has(sel.anchor) ? sel.anchor : anchorFirst ? kept[0] : kept[kept.length - 1];
  const focus = sel.focus && ids.has(sel.focus) ? sel.focus : anchorFirst ? kept[kept.length - 1] : kept[0];
  sel = { ...sel, anchor: anchor, focus: focus, ids: ids, doc: doc };
  paint();
  return true;
}

function selectedBeatIds() {
  if (!hasBeatSelection()) return [];
  const rows = ((ports as BeatSelectPorts).document.current() as DocumentView).rows;
  const chosen = (sel as NonNullable<typeof sel>).ids;
  const ids = rows.filter(function (r) { return chosen.has(r.id); }).map(function (r) { return r.id; });
  if (!document.querySelector(HIDES_BEATS)) return ids;
  const shown = new Set(Array.from(rowEls(), function (el) { return el.getAttribute("data-id"); }));
  return ids.filter(function (id) { return shown.has(id); });
}

function beatsBetween(anchorId: string | null | undefined, focusId: string | null | undefined) {
  const rows = ((ports as BeatSelectPorts).document.current() as DocumentView).rows;
  let a = -1, b = -1;
  rows.forEach(function (r, i) {
    if (r.id === anchorId) a = i;
    if (r.id === focusId) b = i;
  });
  if (a === -1 && b === -1) return new Set<string>();
  if (a === -1) a = b;
  if (b === -1) b = a;
  return new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(function (r) { return r.id; }));
}

export function selectBeats(anchorId: string | null | undefined, focusId?: string | null | undefined) {
  const focus = focusId || anchorId;
  originInSplit = true;
  sel = selectionOf(anchorId, focus, beatsBetween(anchorId, focus));
  paint();
}

function overlayInFront() {
  return !!inFront(["loading", ...EVERY_OVERLAY], (ports as BeatSelectPorts).screen());
}

function leaveText() {
  const s = window.getSelection();
  if (s) s.removeAllRanges();
  if (inEditable()) (document.activeElement as HTMLElement).blur();
  (ports as BeatSelectPorts).rows.closeMenus();
}

function selectAllBeats() {
  const doc = (ports as BeatSelectPorts).document.current();
  if (!doc || inEditable() || overlayInFront()) return false;
  closeBeatMenu();
  if (!doc.rows.length) return true;
  const ids = new Set(doc.rows.map(function (r) { return r.id; }));
  const first = (doc.rows[0] as NonNullable<typeof doc.rows[number]>).id;
  sel = selectionOf(first, first, ids);
  originInSplit = true;
  leaveText();
  paint();
  prefetchPictures();
  return true;
}

function beatUnder(target: Element) {
  if (!target.closest || (!target.closest(BEAT_PICTURE) && target.closest(NOT_A_BEAT_CLICK))) return null;
  const cell = target.closest(".cell-editable");
  if (cell && !(ports as BeatSelectPorts).scriptCell(cell)) return null;
  const row = target.closest("#rows .row[data-id]");
  return row ? row.getAttribute("data-id") : null;
}

function cursorBeat() {
  const a = document.activeElement;
  return a && a.classList.contains("cell-editable") && a.closest("#rows") && (ports as BeatSelectPorts).scriptCell(a) ? a.getAttribute("data-id") : null;
}

function rangeStart() {
  const doc = (ports as BeatSelectPorts).document.current();
  const id = cursorBeat() || (lastClicked && lastClicked.doc === doc ? lastClicked.id : null);
  return id && doc && doc.rows.some(function (r) { return r.id === id; }) ? id : null;
}

function extendTo(id: string) {
  const anchor = hasBeatSelection() ? (sel as NonNullable<typeof sel>).anchor : rangeStart();
  if (!sel && (!anchor || anchor === id)) return false;
  sel = selectionOf(anchor, id, beatsBetween(anchor, id));
  return true;
}

function toggleBeat(id: string) {
  const ids = hasBeatSelection() ? (sel as NonNullable<typeof sel>).ids : new Set<string>();
  if (ids.has(id)) ids.delete(id); else ids.add(id);
  sel = ids.size ? selectionOf(id, id, ids) : null;
}

function selectionClick(e: MouseEvent) {
  const toggle = (IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey;
  const extend = e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
  if (e.button !== 0 || (!toggle && !extend) || (ports as BeatSelectPorts).rowDrag.dragging() || overlayInFront()) return false;
  const id = beatUnder(e.target as Element);
  if (!id) return false;
  if (toggle) toggleBeat(id);
  else if (!extendTo(id)) return false;
  lastClicked = { id: id, doc: (ports as BeatSelectPorts).document.current() };
  e.preventDefault();
  e.stopPropagation();
  swallowClick = true;
  leaveText();
  paint();
  if (sel) prefetchPictures();
  return true;
}

function noteClickedBeat(e: MouseEvent) {
  if (e.button !== 0) return;
  const row = (e.target as Element).closest && (e.target as Element).closest("#rows .row[data-id]");
  const id = row ? row.getAttribute("data-id") : null;
  if (id) lastClicked = { id: id, doc: (ports as BeatSelectPorts).document.current() };
}

function onDocClick(e: MouseEvent) {
  if (!swallowClick) return;
  swallowClick = false;
  e.preventDefault();
  e.stopPropagation();
}

function clearBeatSelection() {
  if (!sel && !track) return;
  sel = null;
  if (track && track.beat) endTrack();
  paint();
  closeBeatMenu();
}

function paint() {
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "scene-selection-style";
    document.head.appendChild(styleEl);
  }
  const ids = sel ? selectedBeatIds() : [];
  document.body.classList.toggle("has-scene-selection", ids.length > 0);
  if (!ids.length) { styleEl.textContent = ""; return; }
  const of = function (id: string) { return '#rows .row[data-id="' + cssAttr(id) + '"]'; };
  const bar = "inset 3px 0 0 var(--focus-ring)";
  const top = ",inset 0 2px 0 var(--focus-ring)";
  const bottom = ",inset 0 -2px 0 var(--focus-ring)";
  const place = new Map(((ports as BeatSelectPorts).document.current() as DocumentView).rows.map(function (r, i) { return [r.id, i] as const; }));
  const follows = function (a: string | undefined, b: string | undefined) {
    return a !== undefined && b !== undefined && (place.get(a) as number) + 1 === place.get(b);
  };
  const tops: string[] = [], bottoms: string[] = [], both: string[] = [];
  ids.forEach(function (id, i) {
    const opens = !follows(ids[i - 1], id), closes = !follows(id, ids[i + 1]);
    if (opens && closes) both.push(of(id));
    else if (opens) tops.push(of(id));
    else if (closes) bottoms.push(of(id));
  });
  const edge = function (list: string[], shadow: string) { return list.length ? list.join(",") + "{box-shadow:" + bar + shadow + ";}" : ""; };
  styleEl.textContent =
    ids.map(of).join(",") + "{background:var(--selection);box-shadow:" + bar + ";}" +
    edge(tops, top) + edge(bottoms, bottom) + edge(both, top + bottom);
}

function rowEls() {
  return document.querySelectorAll("#rows .row[data-id]");
}

function rowIdAtY(y: number) {
  const els = rowEls();
  if (!els.length) return null;
  for (let i = 0; i < els.length; i++) {
    if (y <= (els[i] as Element).getBoundingClientRect().bottom) return (els[i] as Element).getAttribute("data-id");
  }
  return (els[els.length - 1] as Element).getAttribute("data-id");
}

function onRowsMouseDown(e: MouseEvent) {
  if (e.button !== 0 || (ports as BeatSelectPorts).rowDrag.dragging()) return;
  if (linkOpenedBy(e, IS_MAC, (ports as BeatSelectPorts).scriptCell)) return;
  const cell = (e.target as Element).closest && (e.target as Element).closest<HTMLElement>(".cell-editable");
  if (!cell || !(ports as BeatSelectPorts).scriptCell(cell) || !cell.closest("#rows")) return;
  track = { cell: cell, rowId: cell.getAttribute("data-id"), x: e.clientX, y: e.clientY, beat: false };
}

function onMouseMove(e: MouseEvent) {
  if (!track) return;
  if (!(e.buttons & 1)) { endTrack(); return; }
  track.x = e.clientX;
  track.y = e.clientY;
  if (!track.beat) {
    const r = track.cell.getBoundingClientRect();
    if (e.clientY >= r.top - TOLERANCE && e.clientY <= r.bottom + TOLERANCE) return;
    startBeats();
  }
  e.preventDefault();
  followPointer();
  updateScroll();
}

function startBeats() {
  (track as NonNullable<typeof track>).beat = true;
  selectBeats((track as NonNullable<typeof track>).rowId);
  document.body.classList.add("is-scene-selecting");
  const s = window.getSelection();
  if (s) s.removeAllRanges();
  if (document.activeElement === (track as NonNullable<typeof track>).cell) (track as NonNullable<typeof track>).cell.blur();
  (ports as BeatSelectPorts).rows.closeMenus();
}

function followPointer() {
  if (!track || !sel) return;
  const id = rowIdAtY(track.y);
  if (id && id !== sel.focus) selectBeats(sel.anchor, id);
}

function endTrack() {
  const was = track;
  track = null;
  stopScroll();
  document.body.classList.remove("is-scene-selecting");
  if (was && was.beat && sel) prefetchPictures();
}

function onMouseUp() {
  if (track) endTrack();
}

function onDragStart() {
  if (track && !track.beat) track = null;
}

function onSelectionChange() {
  if (!track || !track.beat) return;
  const s = window.getSelection();
  if (s && s.rangeCount && !s.isCollapsed) s.removeAllRanges();
}

function updateScroll() {
  const vh = window.innerHeight;
  const y = (track as NonNullable<typeof track>).y; let dir = 0, depth = 0;
  if (y < SCROLL_ZONE) { dir = -1; depth = SCROLL_ZONE - y; }
  else if (y > vh - SCROLL_ZONE) { dir = 1; depth = y - (vh - SCROLL_ZONE); }
  if (!dir) { stopScroll(); return; }
  const speed = SCROLL_MIN + Math.max(0, Math.min(1, depth / SCROLL_ZONE)) * (SCROLL_MAX - SCROLL_MIN);
  if (scroll) { scroll.dir = dir; scroll.speed = speed; return; }
  scroll = { dir: dir, speed: speed, raf: requestAnimationFrame(scrollStep) };
}

function scrollStep() {
  if (!scroll || !track) { scroll = null; return; }
  window.scrollBy(0, scroll.dir * scroll.speed);
  followPointer();
  scroll.raf = requestAnimationFrame(scrollStep);
}

function stopScroll() {
  if (!scroll) return;
  cancelAnimationFrame(scroll.raf);
  scroll = null;
}

function prefetchPictures() {
  const ids = selectedBeatIds();
  if (!ids.length) return;
  const want = Object.create(null);
  ids.forEach(function (id) { want[id] = true; });
  const doc = (ports as BeatSelectPorts).document.current();
  const rows = (doc as DocumentView).rows.filter(function (r) { return want[r.id]; });
  const comments = ((doc as DocumentView).comments || []).filter(function (c) { return c && want[c.rowId as string]; });
  const shas = refsIn({ rows: rows, comments: comments });
  if (shas.length) (ports as BeatSelectPorts).pictures.ensureBytes(shas);
}

function count(n: number) { return n === 1 ? "1 beat" : n + " beats"; }

function payloadOfSelection(cut: boolean): BeatPayload {
  const ids = selectedBeatIds();
  const nonce = cut ? (ports as BeatSelectPorts).nonce() : null;
  const out = buildBeatPayload((ports as BeatSelectPorts).document.current(), ids, { cut: nonce });
  return { ids: ids, nonce: nonce, out: out };
}

function putBeats(cd: DataTransfer, w: BeatPayload, strict?: boolean) {
  if (strict) cd.setData(BEATS_MIME, w.out.json);
  else try { cd.setData(BEATS_MIME, w.out.json); } catch (e) { }
  cd.setData("text/html", w.out.html);
  cd.setData("text/plain", w.out.text);
  return w;
}

function onBeforeCopy(e: Event) {
  if (hasBeatSelection() && !inEditable() && !outsideSplit(e.target)) e.preventDefault();
}

function inEditable() {
  const a = document.activeElement;
  return !!(a && a !== document.body && ((a as HTMLElement).isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)));
}

function onCopyEvent(e: ClipboardEvent) {
  if (!hasBeatSelection() || inEditable() || !e.clipboardData || (!commanded && outsideSplit(e.target))) return;
  const cut = e.type === "cut" || pendingCut;
  pendingCut = false;
  e.stopImmediatePropagation();
  if (cut) {
    cutInto(e, e.clipboardData);
    return;
  }
  e.preventDefault();
  const w = putBeats(e.clipboardData, payloadOfSelection(false));
  clipWritten = w;
  announceLeftOut(count(w.ids.length) + " copied", w.out.leftOut, "ok");
}

function cutInto(e: ClipboardEvent, cd: DataTransfer) {
  if (!(ports as BeatSelectPorts).sharing()) {
    e.preventDefault();
    const written = putBeats(cd, payloadOfSelection(true));
    clipWritten = written;
    afterCut(written);
    return;
  }
  const nonce = (ports as BeatSelectPorts).nonce();
  let staged: BeatPayload | null = null;
  let failure: { error: unknown } | null = null;
  const entry = takeOut(selectedBeatIds(), function (live, ids) {
    const w = { ids: ids, nonce: nonce, out: buildBeatPayload(live, ids, { cut: nonce }) };
    try { putBeats(cd, w, true); } catch (error) { failure = { error: error }; return false; }
    staged = w;
    return true;
  });
  const w = staged as BeatPayload | null;
  // why: a shared Cut stages what the admitted removal will take out before writing it; a refused removal or a
  // failed write leaves the clipboard as it was, since only a cancelled event keeps the staged data
  if (failure) { clipWritten = REFUSED; throw (failure as { error: unknown }).error; }
  if (entry === REFUSED || !w) { clipWritten = REFUSED; return; }
  e.preventDefault();
  clipWritten = w;
  setLiveCut(nonce, ((ports as BeatSelectPorts).document.current() as DocumentView).docId);
  announceCut(w, entry);
}

function announceLeftOut(msg: string, leftOut: string[], kind?: "ok" | "warn") {
  if (leftOut.length) {
    (ports as BeatSelectPorts).notices.show(msg + ". " + (leftOut.length === 1 ? "One picture" : leftOut.length + " pictures") +
      " didn't fit on the clipboard: " + (leftOut.length === 1 ? "it pastes" : "they paste") +
      " only where Splitpage already has " + (leftOut.length === 1 ? "it" : "them") + ".", "warn");
  } else {
    (ports as BeatSelectPorts).notices.show(msg + ".", kind || "ok");
  }
}

function execCopy() {
  try { return document.execCommand("copy"); } catch (e) { return false; }
}

function runClipboardCommand(cut: boolean) {
  pendingCut = cut;
  commanded = true;
  clipWritten = null;
  const ok = execCopy();
  pendingCut = false;
  commanded = false;
  if (clipWritten === REFUSED || (ok && clipWritten)) return;
  const ids = selectedBeatIds();
  if (!ids.length || !navigator.clipboard) { (ports as BeatSelectPorts).notices.show("Could not reach the clipboard.", "warn"); return; }
  if (cut && (ports as BeatSelectPorts).sharing()) { sharedClipboardCut(ids); return; }
  const nonce = cut ? (ports as BeatSelectPorts).nonce() : null;
  const started = (ports as BeatSelectPorts).document.current();
  const out = buildBeatPayload(started, ids, { cut: nonce });
  const startedId = started ? started.docId : null;
  const epoch = (ports as BeatSelectPorts).lifetime.epoch();
  writeClipboard(out).then(function () {
    if (!cut) announceLeftOut(count(ids.length) + " copied", out.leftOut);
    else if (sameDocument(started, startedId, epoch)) afterCut({ ids: ids, nonce: nonce, out: out });
  }, function () { (ports as BeatSelectPorts).notices.show("Could not reach the clipboard.", "warn"); });
}

function writeClipboard(out: BeatPayload["out"]) {
  return typeof ClipboardItem === "function" && navigator.clipboard.write
    ? navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([out.html], { type: "text/html" }),
        "text/plain": new Blob([out.text], { type: "text/plain" })
      })])
    : navigator.clipboard.writeText(out.text);
}

function sharedClipboardCut(ids: string[]) {
  const nonce = (ports as BeatSelectPorts).nonce();
  let staged: BeatPayload | null = null;
  let copied: readonly string[] = [];
  // why: the async clipboard cannot be written inside the removal, so a declined removal reads what it would take out,
  // and the removal after the write goes ahead only if that is still exactly what was copied
  const read = (ports as BeatSelectPorts).edits.run(removeBeatsCommand(ids, function (live, taken, members) {
    copied = members;
    staged = { ids: taken, nonce: nonce, out: buildBeatPayload(live, taken, { cut: nonce }) };
    return false;
  }));
  if (read.kind === "failed") throw read.error;
  const w = staged as BeatPayload | null;
  const started = (ports as BeatSelectPorts).document.current();
  if (!w || !started) return;
  const startedId = started.docId, epoch = (ports as BeatSelectPorts).lifetime.epoch();
  writeClipboard(w.out).then(function () {
    const now = (ports as BeatSelectPorts).document.current();
    if (!now || now.docId !== startedId || (ports as BeatSelectPorts).lifetime.epoch() !== epoch || !(ports as BeatSelectPorts).sharing()) return;
    let changed = false;
    const entry = takeOut(w.ids.slice(), function (live, taken, members) {
      changed = members.length !== copied.length || members.some((id, i) => id !== copied[i])
        || buildBeatPayload(live, taken, { cut: nonce }).json !== w.out.json;
      return !changed;
    });
    if (entry === REFUSED) {
      if (changed) (ports as BeatSelectPorts).notices.show(count(w.ids.length) + " copied but not cut, because someone changed them meanwhile.", "warn");
      return;
    }
    setLiveCut(nonce, now.docId);
    announceCut(w, entry);
  }, function () { (ports as BeatSelectPorts).notices.show("Could not reach the clipboard.", "warn"); });
}

function sameDocument(started: DocumentView | null, startedId: string | null, epoch: number) {
  const now = (ports as BeatSelectPorts).document.current();
  return !!started && now === started && now.docId === startedId && (ports as BeatSelectPorts).lifetime.epoch() === epoch;
}

function afterCut(w: BeatPayload) {
  setLiveCut(w.nonce, ((ports as BeatSelectPorts).document.current() as DocumentView).docId);
  const entry = takeOut(w.ids.slice());
  if (entry !== REFUSED) announceCut(w, entry);
}

function announceCut(w: BeatPayload, entry: ReturnType<BeatSelectPorts["undo"]["last"]>) {
  const msg = count(w.ids.length) + ((ports as BeatSelectPorts).sharing() ? " cut" : " cut — paste them with Ctrl+V");
  if (w.out.leftOut.length) announceLeftOut(msg, w.out.leftOut);
  else offerUndo(msg + ".", entry);
}

function runBeatCommand(command: Command) {
  const outcome = (ports as BeatSelectPorts).edits.run(command);
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.kind === "applied" || outcome.kind === "committed";
}

function takeOut(ids: string[], stage?: BeatRemovalStage) {
  const given = ports as BeatSelectPorts;
  given.undo.breakCoalescing();
  // why: reading shared Undo flushes typing and can publish a peer join before removal captures the visible members
  let before = given.sharing() ? null : given.undo.last();
  const outcome = given.edits.run(removeBeatsCommand(ids, (live, taken, members) => {
    before = given.undo.last();
    return stage?.(live, taken, members) ?? true;
  }));
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind !== "applied" && outcome.kind !== "committed") return REFUSED;
  sel = null;
  paint();
  given.undo.flush();
  given.undo.breakCoalescing();
  given.production.scheduleRefresh();
  const entry = given.undo.last();
  return entry === before ? null : entry;
}

function shiftSelectedBeats(dir: -1 | 1): "moved" | "held" | "unchanged" {
  const ids = selectedBeatIds();
  if (!ids.length) return "unchanged";
  if ((ports as BeatSelectPorts).holdMove(ids, dir)) return "held";
  (ports as BeatSelectPorts).undo.breakCoalescing();
  const outcome = (ports as BeatSelectPorts).edits.run(shiftBeatsCommand(ids, dir));
  if (outcome.kind !== "applied" && outcome.kind !== "committed") return "unchanged";
  paint();
  (ports as BeatSelectPorts).production.scheduleRefresh();
  return "moved";
}

export function moveSelectedBeats(dir: -1 | 1) {
  return shiftSelectedBeats(dir) === "moved";
}

export function deleteSelectedBeats() {
  const ids = selectedBeatIds();
  if (!ids.length) return;
  closeBeatMenu();
  const entry = takeOut(ids);
  if (entry !== REFUSED) offerUndo(count(ids.length) + " deleted.", entry);
}

function offerUndo(msg: string, entry: ReturnType<BeatSelectPorts["undo"]["last"]>, tone: "ok" | "warn" = "ok") {
  if (!entry) { (ports as BeatSelectPorts).notices.show(msg, tone); return; }
  (ports as BeatSelectPorts).notices.showAction(msg, tone, "Undo", function () {
    if ((ports as BeatSelectPorts).undo.last() === entry) (ports as BeatSelectPorts).undo.undo();
    else (ports as BeatSelectPorts).notices.show("Something else has changed since — Ctrl+Z undoes one step at a time.", "warn");
  });
}

function pasteClip(clip: NonNullable<ReturnType<typeof parseBeatPayload>>, afterRowId: string | null | undefined, opts?: Pick<NonNullable<Parameters<typeof beatPaste>[1]>, "title" | "nameMentions"> & { message?: string; pictures?: readonly (() => void)[] }) {
  opts = opts || {};
  (ports as BeatSelectPorts).undo.breakCoalescing();
  const before = (ports as BeatSelectPorts).undo.last();
  const shared = (ports as BeatSelectPorts).sharing();
  // why: shared Undo retains the removed beat records, so even a cut needs fresh row IDs on paste
  const paste = beatPaste(clip, { afterRowId, title: opts.title, freshRows: shared,
    stamp: (ports as BeatSelectPorts).stampRow, nameMentions: opts.nameMentions });
  if (!runBeatCommand(pasteBeatsCommand(paste, shared ? afterRowId : null))) return null;
  if (shared) paste.rememberMove();
  opts.pictures?.forEach(save => save());
  const res = paste.result();
  (ports as BeatSelectPorts).undo.flush();
  (ports as BeatSelectPorts).undo.breakCoalescing();
  (ports as BeatSelectPorts).production.scheduleRefresh();
  if (!(ports as BeatSelectPorts).writerOpen() && (res as NonNullable<typeof res>).rowIds.length) {
    selectBeats((res as NonNullable<typeof res>).rowIds[0], (res as NonNullable<typeof res>).rowIds[(res as NonNullable<typeof res>).rowIds.length - 1]);
    document.querySelector('#rows .row[data-id="' + cssAttr((res as NonNullable<typeof res>).rowIds[0]) + '"]')?.scrollIntoView({ block: "nearest", behavior: jumpBehavior(window) });
  }
  const entry = (ports as BeatSelectPorts).undo.last();
  const msg = opts.message || count((res as NonNullable<typeof res>).rowIds.length) + " pasted";
  const overflow = galleryOverflowNotice((ports as BeatSelectPorts).document.current(), (res as NonNullable<typeof res>).galleryOverflow);
  const extra = [(res as NonNullable<typeof res>).untagged, (res as NonNullable<typeof res>).leftFiles].filter(Boolean).join(" ");
  offerUndo((overflow || msg + ".") + (extra ? " " + extra : ""), entry === before ? null : entry, overflow || extra ? "warn" : "ok");
  const want = clip.refs.filter(function (sha: string) { return clip.carried.indexOf(sha) === -1; });
  if (want.length) {
    const given = ports as BeatSelectPorts, epoch = given.lifetime.epoch();
    given.pictures.ensureBytes(want).then(function (missing) {
      if (!missing.length || ports !== given || given.lifetime.epoch() !== epoch) return;
      (ports as BeatSelectPorts).notices.show((missing.length === 1 ? "A picture" : missing.length + " pictures") +
        " in the pasted beats could not be found here — the beats show where each one was.", "warn");
    });
  }
  return res;
}

function readBeatPaste(cd: DataTransfer) {
  const pictures: (() => void)[] = [];
  const parse = (ports as BeatSelectPorts).sharing()
    ? (json: unknown) => parseBeatPayload(json, save => { pictures.push(save); }) : parseBeatPayload;
  return { clip: beatsOnClipboard(type => cd.getData(type), parse), pictures };
}

export function pasteBeatsAt(cd: DataTransfer | null, cellEl: Element) {
  if (!cd || !(ports as BeatSelectPorts).document.current()) return false;
  const { clip, pictures } = readBeatPaste(cd);
  if (!clip) return false;
  if (!(ports as BeatSelectPorts).sharing()) (ports as BeatSelectPorts).cells.sync(cellEl);
  pasteClip(clip, cellEl.getAttribute("data-id"), { nameMentions: true, pictures });
  return true;
}

function onPasteEvent(e: ClipboardEvent) {
  if (!hasBeatSelection() || inEditable() || !e.clipboardData || outsideSplit(e.target)) return;
  if ((ports as BeatSelectPorts).pasteElsewhere()) return;
  const { clip, pictures } = readBeatPaste(e.clipboardData);
  if (!clip) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const ids = selectedBeatIds();
  pasteClip(clip, ids[ids.length - 1], { nameMentions: true, pictures });
}

export function newScriptFromSelection() {
  const ids = selectedBeatIds();
  if (!ids.length) return;
  closeBeatMenu();
  const source = (ports as BeatSelectPorts).document.current();
  const title = (source as DocumentView).title || "Untitled Script";
  const clip = parseBeatPayload(buildBeatPayload(source, ids).json);
  if (!clip || !(ports as BeatSelectPorts).startNewScript()) return;
  const first = ((ports as BeatSelectPorts).document.current() as DocumentView).rows[0];
  pasteClip(clip, first ? first.id : null, {
    title: cappedLongText(title + " — " + count(ids.length), 300),
    message: "New script with " + count(ids.length)
  });
}

function inSplit(node: Node | null) {
  const el = node && (node.nodeType === 1 ? node as Element : node.parentElement);
  return !!el && (!!el.closest(SPLIT_VIEW) || !!(menuEl && menuEl.contains(el)));
}

function textSelectedOutside() {
  const s = window.getSelection();
  return !!s && s.rangeCount > 0 && [s.anchorNode, s.focusNode].some(function (n) { return !!n && n.isConnected && n !== document.body && !inSplit(n); });
}

function previewOpen() {
  const preview = document.querySelector(READ_ONLY_PREVIEW);
  return !!preview && !preview.closest("[hidden]");
}

function outsideSplit(target?: EventTarget | null) {
  const node = target as Node | null | undefined;
  if (node && node.nodeType && node !== document && node !== document.body && node !== document.documentElement) {
    const el = node.nodeType === 1 ? node as Element : node.parentElement;
    if (!inSplit(node) || !!(el && el.closest(READ_ONLY_PREVIEW))) return true;
  }
  const a = document.activeElement;
  if (a && a !== document.body) return !inSplit(a);
  // why: with focus on the page body the last press or text selection says where the person is working
  return !originInSplit || textSelectedOutside() || previewOpen();
}

function noteOrigin(e: Event) {
  const target = e.target as Node | null;
  if (target && target !== document && target !== document.body) originInSplit = inSplit(target);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (outsideSplit(e.target)) {
    if (inEditable() && hasBeatSelection()) clearBeatSelection();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === "a" && selectAllBeats()) { e.preventDefault(); return; }
  if (!hasBeatSelection()) return;
  if (menuEl && !menuEl.hidden) {
    if (e.key === "Escape") { e.preventDefault(); closeBeatMenu(); return; }
    if (menuEl.contains(e.target as Node | null)) return;
  }
  if (inEditable()) { clearBeatSelection(); return; }
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  const k = String(e.key || "").toLowerCase();
  if (e.key === "Escape") { e.preventDefault(); clearBeatSelection(); return; }
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && !mod) {
    e.preventDefault();
    e.stopPropagation();
    moveSelectedBeats(e.key === "ArrowUp" ? -1 : 1);
    return;
  }
  if ((e.key === "Delete" || e.key === "Backspace") && !mod) { e.preventDefault(); deleteSelectedBeats(); return; }
  if (mod && !e.shiftKey && (k === "c" || k === "x")) {
    e.preventDefault();
    runClipboardCommand(k === "x");
    return;
  }
  if (mod && k === "v") return;
  if (/^(Shift|Control|Alt|Meta|CapsLock)$/.test(e.key)) return;
  clearBeatSelection();
}

function menuItem(action: string, icon: string, label: string, keys: string, danger?: boolean) {
  return '<button class="gutter-btn row-menu-item' + (danger ? " danger" : "") + '" type="button" role="menuitem" data-scene-action="' +
    action + '"><svg class="mi-icon" aria-hidden="true"><use href="#' + icon + '"/></svg>' +
    '<span class="row-menu-label">' + label + "</span>" + (keys ? '<span class="scene-menu-keys">' + keys + "</span>" : "") + "</button>";
}

function ensureMenu() {
  if (menuEl) return menuEl;
  menuEl = document.createElement("div");
  menuEl.id = "scene-menu";
  menuEl.className = "row-menu scene-menu";
  menuEl.setAttribute("role", "menu");
  menuEl.hidden = true;
  menuEl.innerHTML =
    menuItem("move-up", "i-arrow-up", "Move beats up", "Alt+Up") +
    menuItem("move-down", "i-arrow-down", "Move beats down", "Alt+Down") +
    menuItem("copy", "i-copy", "Copy beats", "Ctrl+C") +
    menuItem("cut", "i-clipboard", "Cut beats", "Ctrl+X") +
    menuItem("delete", "i-trash", "Delete beats", "Del", true) +
    menuItem("new", "i-file-plus", "New script from these beats", "");
  menuEl.addEventListener("mousedown", function (e) { e.preventDefault(); });
  menuEl.addEventListener("click", function (e) {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-scene-action]");
    if (!btn || btn.disabled) return;
    const action = btn.getAttribute("data-scene-action");
    if (action === "move-up" || action === "move-down") {
      if (shiftSelectedBeats(action === "move-up" ? -1 : 1) !== "held") closeBeatMenu();
      return;
    }
    closeBeatMenu();
    if (action === "copy") runClipboardCommand(false);
    else if (action === "cut") runClipboardCommand(true);
    else if (action === "delete") deleteSelectedBeats();
    else if (action === "new") newScriptFromSelection();
  });
  document.body.appendChild(menuEl);
  return menuEl;
}

function openBeatMenu(x: number, y: number) {
  const ids = selectedBeatIds();
  if (!ids.length) return;
  const menu = ensureMenu();
  menu.setAttribute("aria-label", count(ids.length) + " selected");
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + "px";
}

function closeBeatMenu() {
  if (menuEl) menuEl.hidden = true;
}

function onContextMenu(e: MouseEvent) {
  if (!hasBeatSelection()) return;
  const row = (e.target as Element).closest && (e.target as Element).closest("#rows .row[data-id]");
  if (row && (selectedBeatIds().indexOf as (id: string | null) => number)(row.getAttribute("data-id")) !== -1) {
    e.preventDefault();
    openBeatMenu(e.clientX, e.clientY);
    return;
  }
  clearBeatSelection();
}

function onDocMouseDown(e: MouseEvent) {
  noteOrigin(e);
  if (menuEl && menuEl.contains(e.target as Node | null)) return;
  if (e.button === 2 && hasBeatSelection()) {
    const row = (e.target as Element).closest && (e.target as Element).closest("#rows .row[data-id]");
    if (row && (selectedBeatIds().indexOf as (id: string | null) => number)(row.getAttribute("data-id")) !== -1) { e.preventDefault(); return; }
  }
  if (e.button === 0 && hasBeatSelection()) {
    const grip = (e.target as Element).closest && (e.target as Element).closest('[data-action="drag-grip"]');
    const gripRow = grip && grip.closest("#rows .row[data-id]");
    if (gripRow && (selectedBeatIds().indexOf as (id: string | null) => number)(gripRow.getAttribute("data-id")) !== -1) return;
  }
  closeBeatMenu();
  swallowClick = false;
  if (selectionClick(e)) return;
  if (linkOpenedBy(e, IS_MAC, (ports as BeatSelectPorts).scriptCell)) return;
  if (sel) clearBeatSelection();
  noteClickedBeat(e);
}

export function startBeatSelect(given: BeatSelectPorts) {
  ports = given;
  track = null;
  sel = null;
  lastClicked = null;
  swallowClick = false;
  scroll = null;
  pendingCut = false;
  commanded = false;
  originInSplit = true;
  clipWritten = null;
  const offs: (() => void)[] = [];
  function listen(target: EventTarget, type: string, fn: EventListener, opts?: boolean) {
    target.addEventListener(type, fn, opts);
    offs.push(function () { target.removeEventListener(type, fn, opts); });
  }
  listen(document, "mousedown", onDocMouseDown as EventListener, true);
  listen(document, "mousedown", onRowsMouseDown as EventListener);
  listen(document, "click", onDocClick as EventListener, true);
  listen(document, "mousemove", onMouseMove as EventListener);
  listen(document, "mouseup", onMouseUp);
  listen(document, "dragstart", onDragStart, true);
  listen(document, "selectionchange", onSelectionChange);
  listen(document, "beforecopy", onBeforeCopy, true);
  listen(document, "beforecut", onBeforeCopy, true);
  listen(document, "copy", onCopyEvent as EventListener, true);
  listen(document, "cut", onCopyEvent as EventListener, true);
  listen(document, "paste", onPasteEvent as EventListener, true);
  listen(window, "keydown", onKeyDown as EventListener, true);
  listen(document, "contextmenu", onContextMenu as EventListener);
  listen(window, "resize", closeBeatMenu);
  listen(window, "scroll", function (e) { if (!given.appScrolled(e.target)) closeBeatMenu(); }, true);
  offs.push(given.document.onChange(function (change) {
    if (!sel) return;
    const c = change.changes;
    const doc = given.document.current();
    // why: a peer's text edit moves no beat, so the selection only takes the new document and keeps its paint
    if (given.sharing() && sel.doc && doc && doc.docId === sel.docId && given.lifetime.epoch() === sel.epoch && !c.whole && !c.rowsInserted.length && !c.rowsRemoved.length && !c.rowsMoved) {
      sel = { ...sel, doc: doc };
      return;
    }
    if (hasBeatSelection() && c.rowsMoved) paint();
  }));
  exposeTestHook("__sceneSelectTest", function () { return {
    select: selectBeats,
    clear: clearBeatSelection,
    ids: selectedBeatIds,
    openMenu: openBeatMenu,
    tracking: function () { return track ? { rowId: track.rowId, scene: track.beat } : null; }
  }; }, function (withdraw) { offs.push(withdraw); });
  let disposed = false;
  return { selectedIds: selectedBeatIds, dispose: function () {
    if (disposed) return;
    disposed = true;
    while (offs.length) (offs.pop() as () => void)();
    stopScroll();
    track = null;
    sel = null;
    lastClicked = null;
    document.body.classList.remove("has-scene-selection", "is-scene-selecting");
    if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    styleEl = null;
    menuEl = null;
  } };
}
