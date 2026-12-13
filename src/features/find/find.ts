import { countInPieces, countInTags, findInCell, matchesInPieces, searchablePieces } from "../../core/text/search.ts";
import type { FindControls, FindNativeAccess, FindNativeBulkTag, FindNativeReplace, FindPorts } from "./ports.ts";
import type { FindOptions } from "../../application/find-options.ts";
import type { BulkTagTotals } from "../../application/commands/bulk-tags.ts";
import type { CellRewrite } from "../../application/commands/document-edit.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { DocumentRow, DocumentTag } from "../../core/document/validated.ts";

type FindDocumentView = { readonly rows: DocumentView["rows"]; readonly productionTags: DocumentView["productionTags"] };
type FindRuntimePorts = Omit<FindPorts, "document"> & {
  readonly document: {
    readonly onChange: FindPorts["document"]["onChange"];
    readonly onRefresh: FindPorts["document"]["onRefresh"];
    readonly current: () => FindDocumentView | null;
    readonly read: <T>(select: (doc: FindDocumentView | null) => T) => T;
  };
};

type FindMatch = { rowId: string; field: "visualText" | "audioText"; nth: number; from: number; to: number };

import { domRangeFor } from "../common/find-dom.ts";
import { mountFind } from "./mount.ts";
import { normalizeTagName, registryTagHooks } from "../../core/document/tags.ts";
import { isBlankTagName } from "../../core/production/tags.ts";
import { TAG_CATEGORIES, tagCategory } from "../../core/production/looks.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { rewriteCellsCommand, rewrittenCopies } from "../../application/commands/document-edit.ts";
import { tagCellsCommand } from "../../application/commands/production-records.ts";
import { cssAttr } from "../common/dom.ts";
import { idMap } from "../../core/document/id-map.ts";
import { beatPos } from "../../core/flow/flow.ts";
import { escapeHtml, withoutLoneSurrogates } from "../../core/document/text-policy.ts";
import { replaceText } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { cleanText, isMediaRun, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { presentFindRanges } from "./present-ranges.ts";
import { captureFindEscape } from "./keyboard-lock.ts";
import type { WriterSearchMatch } from "../common/writer-find.ts";
import type { WriterFindAccess } from "../common/writer-find.ts";
import { holdFocus, returnHeldFocus } from "../common/held-focus.ts";
import type { HeldFocus } from "../common/held-focus.ts";

let ports: FindRuntimePorts | null = null;

let findMatches: FindMatch[] = [];
let splitMatchHtml: string | null = null;
let splitFindDirty = false;
let findIndex = -1;
let findInTags = 0;
let presentRanges: Range[] = [];
let stopViewChange: (() => void) | null = null;
let stopSplitFindChanges: (() => void) | null = null;
let nativeReplace: FindNativeReplace | null = null;
let releaseEscapeLock: (() => void) | null = null;
let writerFind: WriterFindAccess | null = null;
let writerMatches: readonly WriterSearchMatch[] = [];
let restoreFindBar: (() => void) | null = null;
let stopWriterFindEvents: (() => void) | null = null;
let flushWriterFind: (() => void) | null = null;
let writerFindUpdating = false;
let writerRevealOwed = false;
let heldFocus: HeldFocus | null = null;

function findingInPresent() {
  return !!document.getElementById("findbar")?.classList.contains("is-present");
}

function matchCount() {
  return findingInPresent() ? presentRanges.length : writerFind ? writerMatches.length : findMatches.length;
}

function findNeedle() {
  return (document.getElementById("find-input") as HTMLInputElement).value || "";
}

const MEDIA_HTML = /<img[\s>]|video-embed-card/i;

function cellReader(): (html: string) => readonly Run[] {
  const native = (ports as FindRuntimePorts).native?.()?.cells;
  if (native) return native;
  const text = (ports as FindRuntimePorts).text;
  return html => MEDIA_HTML.test(html || "") ? text.scriptCellOf(html) : text.cellOf(html);
}

function domOffsets(model: readonly Run[], hits: readonly { from: number; to: number }[]) {
  const out: { from: number; to: number }[] = [];
  let index = 0, pos = 0, media = 0;
  const at = (offset: number) => {
    while (index < model.length && pos < offset) {
      const run = model[index++] as Run;
      if (isMediaRun(run)) media++;
      pos += run.atom ? 1 : run.text.length;
    }
    return offset - media;
  };
  for (const hit of hits) out.push({ from: at(hit.from), to: at(hit.to) });
  return out;
}

function domOffset(model: readonly Run[], at: number) {
  let pos = 0, media = 0;
  for (const run of model) {
    if (pos >= at) break;
    if (isMediaRun(run)) media++;
    pos += run.atom ? 1 : run.text.length;
  }
  return at - media;
}

export function findInRows(rows: readonly DocumentRow[] | null | undefined, needle: string, matchCase: boolean, nativeHits?: WriterSearchMatch[]) {
  const matches: FindMatch[] = [];
  let inTags = 0;
  if (!needle) return { matches: matches, inTags: inTags };
  const read = cellReader();
  (rows || []).forEach(function (row) {
    (["visualText", "audioText"] as const).forEach(function (field) {
      const pieces = searchablePieces(read(row[field] as string));
      matchesInPieces(pieces, needle, matchCase).forEach((hit, nth) => {
        matches.push({ rowId: row.id, field, nth, ...hit });
        nativeHits?.push(field === "visualText" ? { kind: "visual", rowId: row.id, ...hit }
          : { kind: "narration", range: { anchor: beatPos(row.id, hit.from), head: beatPos(row.id, hit.to) } });
      });
      inTags += countInPieces(pieces, needle, matchCase);
    });
  });
  return { matches: matches, inTags: inTags };
}

export function noMatchLabel(inTags: number) {
  if (!inTags) return "No matches";
  return "No matches · " + (inTags === 1 ? "1 in a tag" : inTags + " in tags");
}

export function replaceInHtml(html: string, needle: string, replacement: unknown, nth: number, matchCase: boolean, hooks?: Parameters<typeof toHtml>[1]) {
  let cell = (ports as FindRuntimePorts).text.cellOf(html);
  const shown = cellReader()(html);
  let hits = findInCell(shown, needle, matchCase);
  if (nth !== -1) hits = hits[nth] ? [hits[nth]] : [];
  if (!hits.length) return { html: html, changed: 0 };
  const matches = domOffsets(shown, hits);
  const text = replacement == null ? "" : String(replacement);
  const todo = matches.slice().reverse();
  if (MEDIA_HTML.test(html || "")) {
    const body = (ports as FindRuntimePorts).text.inertBody(html);
    let expect = projection(cell);
    for (let i = 0; i < todo.length; i++) {
      const range = domRangeFor(body, (todo[i] as { from: number; to: number; }).from, (todo[i] as { from: number; to: number; }).to, expect);
      if (!range) return { html: html, changed: 0 };
      range.deleteContents();
      if (text) range.insertNode(body.ownerDocument.createTextNode(text));
      expect = expect.slice(0, (todo[i] as { from: number; to: number; }).from) + text + expect.slice((todo[i] as { from: number; to: number; }).to);
    }
    Array.prototype.forEach.call(body.querySelectorAll("strong, em, u, s, mark, a, span.cmt-anchor, span.stage-dir"), function (el: Element) {
      if (el.parentNode && !el.textContent && !el.querySelector("img, br")) el.parentNode.removeChild(el);
    });
    return { html: (ports as FindRuntimePorts).text.sanitizeHtml(body.innerHTML), changed: matches.length };
  }
  todo.forEach(function (m) { cell = replaceText(cell, m.from, m.to, text); });
  return { html: toHtml(cell, hooks), changed: matches.length };
}

function refreshFindMatches(keepIndex: boolean) {
  splitFindDirty = false;
  const native = (ports as FindRuntimePorts).native?.();
  const needle = findNeedle(), matchCase = (ports as FindRuntimePorts).options.matchesCase();
  nativeReplace = null;
  if (writerFind) {
    const found = writerFind.search(needle, matchCase);
    writerMatches = found.matches;
    nativeReplace = native?.capture(writerMatches, needle, matchCase) ?? null;
    findInTags = found.inTags;
    findIndex = writerMatches.length ? keepIndex ? Math.max(0, Math.min(findIndex, writerMatches.length - 1)) : 0 : -1;
    updateFindCount();
    return;
  }
  if (findingInPresent()) {
    findMatches = [];
    presentRanges = presentFindRanges(document.getElementById("prompter-content") as HTMLElement, needle, matchCase);
    findInTags = 0;
    findIndex = presentRanges.length ? (keepIndex ? Math.max(0, Math.min(findIndex, presentRanges.length - 1)) : 0) : -1;
    if (highlightsSupported()) {
      const highlight = new Highlight();
      for (const range of presentRanges) highlight.add(range);
      CSS.highlights.set(PRESENT_HL, highlight);
    }
    updateFindCount();
    return;
  }
  const rows = (ports as FindRuntimePorts).document.current()?.rows ?? [];
  const hits = native ? [] as WriterSearchMatch[] : undefined;
  const found = findInRows(rows, needle, matchCase, hits);
  if (native && hits) nativeReplace = native.capture(hits, needle, matchCase);
  findMatches = found.matches;
  findInTags = found.inTags;
  if (!findMatches.length) findIndex = -1;
  else if (!keepIndex || findIndex < 0) findIndex = 0;
  else if (findIndex >= findMatches.length) findIndex = findMatches.length - 1;
  updateFindCount();
  refreshBulkTagRow();
}

function updateFindCount() {
  const el = document.getElementById("find-count");
  if (!el) return;
  const needle = findNeedle();
  el.removeAttribute("title");
  if (!needle) { el.textContent = ""; el.classList.remove("none"); return; }
  if (!matchCount()) {
    el.textContent = noMatchLabel(findInTags);
    if (findInTags) el.title = "Find never changes a tag's words — rename it in Production instead.";
    el.classList.add("none");
    return;
  }
  el.classList.remove("none");
  el.textContent = (findIndex + 1) + " of " + matchCount();
}

function currentMatchRange() {
  if (findIndex < 0 || !findMatches[findIndex]) return null;
  const m = (findMatches[findIndex] as FindMatch);
  const cell = document.querySelector<HTMLElement>('#rows .row[data-id="' + cssAttr(m.rowId) + '"] .cell-editable[data-field="' + m.field + '"]');
  if (!cell) return null;
  const idx = (ports as FindRuntimePorts).document.read(function (doc) { return rowIndexOf(doc, m.rowId); });
  if (idx === -1) return null;
  const html = (((ports as FindRuntimePorts).document.current() as FindDocumentView).rows[idx] as DocumentRow)[m.field] as string;
  const model = cellReader()(html);
  const range = domRangeFor(cell, domOffset(model, m.from), domOffset(model, m.to), projection((ports as FindRuntimePorts).text.cellOf(html)));
  return range ? { cell: cell, range: range } : null;
}

const FIND_HL = "splitpage-find-match";
const PRESENT_HL = "splitpage-present-matches";

function highlightsSupported() {
  return !!(window.CSS && CSS.highlights && window.Highlight);
}

function revealFindMatch(navigate = true) {
  if (writerFind) {
    const match = writerMatches[findIndex];
    const active = document.activeElement as HTMLElement | null;
    const updating = writerFindUpdating;
    writerFindUpdating = true;
    let range: Range | null;
    try { range = match && (navigate || match.kind === "narration") ? writerFind.reveal(match) : null; }
    finally { writerFindUpdating = updating; }
    if (active && document.getElementById("findbar")?.contains(active)) active.focus({ preventScroll: true });
    if (highlightsSupported()) {
      if (range) CSS.highlights.set(FIND_HL, new Highlight(range));
      else CSS.highlights.delete(FIND_HL);
    }
    return;
  }
  if (findingInPresent()) {
    const range = presentRanges[findIndex];
    if (highlightsSupported()) {
      if (range) CSS.highlights.set(FIND_HL, new Highlight(range));
      else CSS.highlights.delete(FIND_HL);
    }
    return;
  }
  const m = (findMatches[findIndex] as FindMatch);
  splitMatchHtml = m ? splitMatchSource(m) : null;
  if (m && navigate) (ports as FindRuntimePorts).shotHiding().reveal(m.rowId);
  const hit = currentMatchRange();
  if (highlightsSupported()) {
    if (hit) CSS.highlights.set(FIND_HL, new Highlight(hit.range));
    else CSS.highlights.delete(FIND_HL);
  }
  if (!hit || !navigate) return;
  const row = hit.cell.closest(".row");
  if (!row) return;
  const top = Math.max(0, document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0);
  const room = window.innerHeight - top;
  const rowBox = row.getBoundingClientRect();
  const box = rowBox.height <= room ? rowBox : hit.range.getBoundingClientRect();
  window.scrollTo({ top: Math.max(0, window.scrollY + box.top - top - (room - box.height) / 2), behavior: "smooth" });
}

export function findQueryChanged() {
  refreshFindMatches(false);
  revealFindMatch();
}

function stepFind(dir: number) {
  flushSplitFind();
  const count = matchCount();
  if (!count) return;
  findIndex = (findIndex + dir + count) % count;
  updateFindCount();
  revealFindMatch();
  if (findingInPresent()) (ports as FindRuntimePorts).present.jump(presentRanges[findIndex] as Range);
}

function splitMatchSource(match: FindMatch) {
  const rows = (ports as FindRuntimePorts).document.current()?.rows ?? [];
  return rows.find(row => row.id === match.rowId)?.[match.field] ?? null;
}

function splitIndexFrom(match: FindMatch, offset: number) {
  const rows = (ports as FindRuntimePorts).document.current()?.rows ?? [];
  const rowIdx = rows.findIndex(row => row.id === match.rowId);
  if (rowIdx < 0) return findIndex;
  return splitIndexInRows(rows, rowIdx, match.field, offset);
}

function flushSplitFind() {
  if (!splitFindDirty || writerFind || findingInPresent()) return;
  const match = findMatches[findIndex];
  const before = splitMatchHtml;
  refreshFindMatches(true);
  if (match && findMatches.length) {
    const after = splitMatchSource(match);
    let from = match.from;
    if (before !== null && after !== null && before !== after) {
      const read = cellReader();
      const oldText = projection(read(before)), newText = projection(read(after));
      if (!newText.startsWith(oldText.slice(0, match.to)) && newText.endsWith(oldText.slice(match.from))) {
        from += newText.length - oldText.length;
      }
    }
    findIndex = splitIndexFrom(match, from);
    updateFindCount();
  }
  revealFindMatch(!!document.getElementById("findbar")?.contains(document.activeElement));
}

function advanceSplitAfterReplace(match: FindMatch, replacement: string) {
  if (!findMatches.length) return;
  findIndex = splitIndexFrom(match, match.from + cleanText(replacement).length);
  updateFindCount();
}

function replaceCurrent() {
  if (findingInPresent()) return;
  if ((ports as FindRuntimePorts).native?.()) { replaceNativeMatches(false); return; }
  if (writerFind) { replaceWriterMatches(false); return; }
  flushSplitFind();
  const needle = findNeedle();
  if (!needle || findIndex < 0 || !findMatches[findIndex]) return;
  revealFindMatch();
  const m = (findMatches[findIndex] as FindMatch);
  const replacement = (document.getElementById("replace-input") as HTMLInputElement).value || "";
  const matchCase = (ports as FindRuntimePorts).options.matchesCase();
  const idx = (ports as FindRuntimePorts).document.read(function (doc) { return rowIndexOf(doc, m.rowId); });
  if (idx === -1) return;
  function replaced(doc: FindDocumentView) {
    const row = doc.rows[rowIndexOf(doc, m.rowId)];
    if (!row) return [];
    const res = replaceInHtml(row[m.field] as string, needle, replacement, m.nth, matchCase, registryTagHooks(doc.productionTags));
    return res.changed ? [{ rowId: m.rowId, field: m.field, html: res.html }] : [];
  }
  if (!(ports as FindRuntimePorts).edits.edit(rewriteCellsCommand("replace-match", replaced, (ports as FindRuntimePorts).edits.stamps, { needs: "edit", stamped: true }))) return;
  refreshFindMatches(true);
  advanceSplitAfterReplace(m, replacement);
  revealFindMatch();
}

export function replaceAll() {
  if (findingInPresent()) return;
  if ((ports as FindRuntimePorts).native?.()) { replaceNativeMatches(true); return; }
  if (writerFind) { replaceWriterMatches(true); return; }
  if ((ports as FindRuntimePorts).sharedCommands.refuseUnsupported()) return;
  const needle = findNeedle();
  if (!needle) return;
  const replacement = (document.getElementById("replace-input") as HTMLInputElement).value || "";
  const matchCase = (ports as FindRuntimePorts).options.matchesCase();
  function replacedAll(doc: FindDocumentView | null) {
    const hooks = registryTagHooks((doc as FindDocumentView).productionTags);
    const out: { total: number; rewrites: CellRewrite[] } = { total: 0, rewrites: [] };
    (doc as FindDocumentView).rows.forEach(function (row) {
      ["visualText", "audioText"].forEach(function (field) {
        const res = replaceInHtml(row[field] as string, needle, replacement, -1, matchCase, hooks);
        if (!res.changed) return;
        out.total += res.changed;
        out.rewrites.push({ rowId: row.id, field: field, html: res.html });
      });
    });
    return out;
  }
  const total = (ports as FindRuntimePorts).document.read(replacedAll).total;
  const read = cellReader();
  const inTags = ((ports as FindRuntimePorts).document.current() as FindDocumentView).rows.reduce(function (n, row) {
    return n + countInTags(read(row.visualText as string), needle, (ports as FindRuntimePorts).options.matchesCase()) +
               countInTags(read(row.audioText as string), needle, (ports as FindRuntimePorts).options.matchesCase());
  }, 0);
  const tagNote = inTags
    ? " · " + inTags + " left inside tag" + (inTags === 1 ? "" : "s") + " — rename those in Production"
    : "";
  if (!total || !(ports as FindRuntimePorts).edits.edit(rewriteCellsCommand("replace-all", function (doc) { return replacedAll(doc).rewrites; }, (ports as FindRuntimePorts).edits.stamps, { needs: "edit", stamped: true }))) {
    (ports as FindRuntimePorts).notices.show(inTags
      ? "Only found inside tags — rename it in Production instead."
      : "Nothing to replace.", "warn");
    return;
  }
  refreshFindMatches(false);
  revealFindMatch();
  (ports as FindRuntimePorts).notices.show("Replaced " + total + " match" + (total === 1 ? "" : "es") + tagNote, "ok");
}

function replaceWriterMatches(all: boolean) {
  if (!writerFind || !findNeedle()) return;
  flushWriterFind?.();
  const matches = all ? writerMatches : writerMatches[findIndex] ? [writerMatches[findIndex] as WriterSearchMatch] : [];
  if (!matches.length) return;
  const replacement = (document.getElementById("replace-input") as HTMLInputElement).value || "";
  revealFindMatch();
  writerFindUpdating = true;
  let changed: boolean;
  try { changed = writerFind.replace(matches, replacement); }
  finally { writerFindUpdating = false; }
  if (!changed) return;
  refreshFindMatches(!all);
  if (!all && matches[0]) advanceWriterAfterReplace(matches[0], replacement);
  revealFindMatch();
  if (all) (ports as FindRuntimePorts).notices.show("Replaced " + matches.length + " match" + (matches.length === 1 ? "" : "es"), "ok");
}

function advanceWriterAfterReplace(match: WriterSearchMatch, replacement: string) {
  if (!writerFind || !writerMatches.length) return;
  const length = cleanText(replacement).length;
  const end = match.kind === "visual" ? beatPos(match.rowId, 0)
    : { ...match.range.anchor, offset: match.range.anchor.offset + length };
  const index = writerFind.firstFrom(writerMatches, { anchor: end, head: end });
  let next = index;
  while (next < writerMatches.length) {
    const candidate = writerMatches[next];
    if (candidate?.kind !== "visual" || end.kind !== "beat" || end.offset !== 0 || candidate.rowId !== end.rowId) break;
    if (match.kind === "visual" && candidate.from >= match.from + length) break;
    next++;
  }
  findIndex = next < writerMatches.length ? next : 0;
  updateFindCount();
}

function replaceNativeMatches(all: boolean) {
  if (!nativeReplace || !findNeedle() || !all && findIndex < 0) return;
  const replacement = (document.getElementById("replace-input") as HTMLInputElement).value || "";
  const inTags = findInTags;
  const writerMatch = writerFind && !all ? writerMatches[findIndex] : undefined;
  const splitMatch = !writerFind && !all ? findMatches[findIndex] : undefined;
  writerFindUpdating = true;
  let changed;
  try { changed = nativeReplace(all ? null : findIndex, replacement); }
  finally { writerFindUpdating = false; }
  if (changed === null) return;
  refreshFindMatches(!all);
  if (changed && writerMatch) advanceWriterAfterReplace(writerMatch, replacement);
  if (changed && splitMatch) advanceSplitAfterReplace(splitMatch, replacement);
  revealFindMatch();
  if (!all) return;
  if (!changed) {
    (ports as FindRuntimePorts).notices.show(inTags ? "Only found inside tags — rename it in Production instead." : "Nothing to replace.", "warn");
    return;
  }
  const tagNote = !writerFind && inTags ? " · " + inTags + " left inside tag" + (inTags === 1 ? "" : "s") + " — rename those in Production" : "";
  (ports as FindRuntimePorts).notices.show("Replaced " + changed + " match" + (changed === 1 ? "" : "es") + tagNote, "ok");
}

function toggleFindVisuals() {
  if (!writerFind) return;
  writerFind.setVisuals(!writerFind.visuals());
  paintFindVisuals();
  findQueryChanged();
}

function paintFindVisuals() {
  const button = document.getElementById("find-visuals");
  if (!button) return;
  button.hidden = !writerFind;
  button.setAttribute("aria-pressed", writerFind?.visuals() ? "true" : "false");
  button.classList.toggle("is-active", !!writerFind?.visuals());
}

function mountWriterFindEvents() {
  if (stopWriterFindEvents) return;
  let active = true;
  let queued = false;
  const bar = document.getElementById("findbar");
  function flush() {
    if (!active || !queued) return;
    queued = false;
    refreshFindMatches(!!(ports as FindRuntimePorts).native?.());
    const navigate = !!bar?.contains(document.activeElement);
    writerRevealOwed = !navigate && writerMatches[findIndex]?.kind === "visual";
    revealFindMatch(navigate);
  }
  flushWriterFind = flush;
  const stopChanges = (ports as FindRuntimePorts).document.onChange(() => {
    if (writerFindUpdating || queued) return;
    queued = true;
    queueMicrotask(flush);
  });
  function focused() {
    if (!writerRevealOwed || writerFindUpdating) return;
    writerRevealOwed = false;
    revealFindMatch();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.isComposing) return;
    if (document.activeElement?.closest("#writer-doc")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (document.activeElement?.closest(".wr-flow-visual-text")) closeFindBar();
    else leaveFindAtMatch();
  }
  const button = document.getElementById("find-visuals");
  button?.addEventListener("click", toggleFindVisuals);
  bar?.addEventListener("focusin", focused);
  window.addEventListener("keydown", escape, true);
  stopWriterFindEvents = () => {
    active = false;
    stopChanges();
    bar?.removeEventListener("focusin", focused);
    flushWriterFind = null;
    writerRevealOwed = false;
    button?.removeEventListener("click", toggleFindVisuals);
    window.removeEventListener("keydown", escape, true);
  };
}

let bulkTagCat: string | null = null;
let bulkTagPreview: { readonly native: FindNativeAccess; readonly needle: string; readonly matchCase: boolean;
  readonly plan: BulkTagTotals; readonly apply: FindNativeBulkTag } | null = null;

function bulkTagNeedle() {
  return withoutLoneSurrogates(findNeedle()).trim();
}

function bulkTagRowEl() { return document.getElementById("find-tag-row"); }

function bulkTagOpen() {
  const row = bulkTagRowEl();
  return !!(row && !row.hidden);
}

export function closeBulkTag() {
  bulkTagPreview = null;
  const row = bulkTagRowEl();
  if (row) row.hidden = true;
  const btn = (document.getElementById("find-tag") as HTMLElement);
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function bulkTagRefusal(needle: string, plan: BulkTagTotals) {
  if (isBlankTagName(needle)) return "Type the words to tag in the Find box first.";
  if (needle.length > 80) return "That is too long to be a tag's name.";
  if (plan.hits) return "";
  if (plan.inTags) return "Every mention of \u201c" + needle + "\u201d in the Visual column is tagged already.";
  if (plan.skipped) return "No mention of \u201c" + needle + "\u201d in the Visual column can be tagged as it stands.";
  return "No whole-word mention of \u201c" + needle + "\u201d in the Visual column.";
}

function renderBulkTagRow() {
  const runtime = ports as FindRuntimePorts;
  const needle = bulkTagNeedle();
  const rows = runtime.document.current()?.rows ?? [], matchCase = runtime.options.matchesCase();
  const native = writerFind ? null : runtime.native?.();
  const counted = runtime.bulkTag(rows, needle, (bulkTagCat as string), needle, matchCase, true);
  const apply = native && !isBlankTagName(needle) && needle.length <= 80 ? native.captureBulkTags(rows, needle, matchCase) : null;
  const plan = apply ? { ...counted, hits: apply.hits, skipped: counted.skipped + Math.max(0, counted.hits - apply.hits) } : counted;
  const why = bulkTagRefusal(needle, plan);
  bulkTagPreview = native && apply && !why ? { native, needle, matchCase, plan, apply } : null;
  const ask = (document.getElementById("find-tag-ask") as HTMLElement);
  const go = (document.getElementById("find-tag-go") as HTMLButtonElement);
  const cat = tagCategory(bulkTagCat) || (TAG_CATEGORIES[0] as NonNullable<ReturnType<typeof tagCategory>>);
  (document.getElementById("find-tag-cats") as HTMLElement).innerHTML = TAG_CATEGORIES.map(function (c) {
    const on = c.id === cat.id;
    return '<button type="button" class="tag-cat-btn' + (on ? ' is-active' : '') +
      '" style="--dot:' + c.color + '" data-tag-cat="' + c.id + '" role="radio" aria-checked="' +
      (on ? 'true' : 'false') + '">' +
      '<span class="tag-cat-dot" aria-hidden="true"></span>' + escapeHtml(c.label) + '</button>';
  }).join("");
  if (why) {
    ask.textContent = why;
  } else {
    const not: string[] = [];
    if (plan.inTags) not.push(plan.inTags + " already tagged");
    if (plan.skipped) not.push(plan.skipped + " can\u2019t be tagged");
    ask.innerHTML = "Tag " + plan.hits + " mention" + (plan.hits === 1 ? "" : "s") + " of <em>" +
      escapeHtml(needle) + "</em> as " + escapeHtml(cat.label) + "?" +
      (not.length ? ' <span class="find-tag-note">(' + escapeHtml(not.join(" \u00b7 ")) + ")</span>" : "");
  }
  go.disabled = !!why;
  return plan;
}

function defaultBulkTagCat(needle: string) {
  const key = normalizeTagName(needle);
  const tags = (ports as FindRuntimePorts).document.current()?.productionTags || [];
  for (let i = 0; i < tags.length; i++) {
    if (normalizeTagName((tags[i] as DocumentTag).name) === key && tagCategory((tags[i] as DocumentTag).cat)) return (tags[i] as DocumentTag).cat;
  }
  return bulkTagCat || (TAG_CATEGORIES[0] as NonNullable<ReturnType<typeof tagCategory>>).id;
}

export function openBulkTag() {
  if (findingInPresent()) return;
  if (!(ports as FindRuntimePorts).document.current()) return;
  bulkTagCat = defaultBulkTagCat(bulkTagNeedle());
  const row = bulkTagRowEl();
  (row as HTMLElement).hidden = false;
  (document.getElementById("find-tag") as HTMLElement).setAttribute("aria-expanded", "true");
  renderBulkTagRow();
  const active = (row as HTMLElement).querySelector<HTMLElement>(".tag-cat-btn.is-active");
  if (active) active.focus();
}

function toggleBulkTag() {
  if (bulkTagOpen()) closeBulkTag();
  else openBulkTag();
}

export function pickBulkTagCat(cat: string | null) {
  if (!tagCategory(cat)) return;
  bulkTagCat = cat;
  renderBulkTagRow();
  const btn = document.querySelector<HTMLElement>('#find-tag-cats .tag-cat-btn[data-tag-cat="' + cssAttr((cat as string)) + '"]');
  if (btn) btn.focus();
}

function refreshBulkTagRow() {
  if (bulkTagOpen()) renderBulkTagRow();
}

export function runBulkTag() {
  if (findingInPresent()) return;
  const runtime = ports as FindRuntimePorts;
  const native = writerFind ? null : runtime.native?.();
  if (!native && runtime.sharedCommands.refuseUnsupported()) return;
  const doc = runtime.document.current();
  if (!doc) return;
  const needle = bulkTagNeedle(), matchCase = runtime.options.matchesCase();
  const cat = tagCategory(bulkTagCat) || (TAG_CATEGORIES[0] as NonNullable<ReturnType<typeof tagCategory>>);
  const preview = native && bulkTagPreview?.native === native && bulkTagPreview.needle === needle && bulkTagPreview.matchCase === matchCase
    ? bulkTagPreview : null;
  const counted = preview?.plan ?? runtime.bulkTag(doc.rows, needle, cat.id, needle, matchCase, true);
  const apply = native ? preview?.apply ?? native.captureBulkTags(doc.rows, needle, matchCase) : null;
  const done = apply && !preview ? { ...counted, hits: apply.hits, skipped: counted.skipped + Math.max(0, counted.hits - apply.hits) } : counted;
  const why = bulkTagRefusal(needle, done);
  if (why) { runtime.notices.show(why, "warn"); return; }
  let hits = done.hits;
  if (apply) {
    const applied = apply(cat.id);
    if (applied === null) return;
    if (!applied) {
      refreshBulkTagRow();
      runtime.notices.show("These mentions changed. Try tagging again.", "warn");
      return;
    }
    hits = applied;
  } else {
    runtime.undo.breakCoalescing();
    const tagged = rewrittenCopies(["visualText"], rows => { runtime.bulkTag(rows as DocumentRow[], needle, cat.id, needle, matchCase, false); });
    if (!runtime.edits.edit(tagCellsCommand("bulk-tag", tagged, { cat: cat.id, name: needle }, runtime.edits.stamps))) {
      runtime.notices.show("Nothing to tag.", "warn");
      return;
    }
    runtime.undo.breakCoalescing();
  }
  closeBulkTag();
  refreshFindMatches(false);
  revealFindMatch();
  let note = "";
  const skipped = done.skipped + done.hits - hits;
  if (done.inTags) note += " \u00b7 " + done.inTags + " already tagged";
  if (skipped) note += " \u00b7 " + skipped + " skipped";
  runtime.notices.show("Tagged " + hits + " as " + cat.label + note, "ok");
}

export function openFindBar() {
  if ((document.getElementById("findbar") as HTMLElement).hidden) {
    heldFocus = (ports as FindRuntimePorts).present.isOpen() ? null : holdFocus(document, (ports as FindRuntimePorts).selection);
  }
  if (!stopViewChange) stopViewChange = (ports as FindRuntimePorts).present.onViewChange(function () {
    if ((ports as FindRuntimePorts).present.isOpen()) {
      if (!findingInPresent()) openFindBar();
      else findQueryChanged();
    } else if (findingInPresent()) closeFindBar();
  });
  (ports as FindRuntimePorts).flags.setFindOpen(true);
  const bar = document.getElementById("findbar") as HTMLElement;
  const present = (ports as FindRuntimePorts).present.isOpen();
  writerFind = present ? null : (ports as FindRuntimePorts).writer?.() ?? null;
  const writerFrom = writerFind?.selection() ?? null;
  // why: the top bar is its own stacking context below the Writer and Present layers, so the bar floats from theirs
  const layer = present ? document.body : writerFind ? document.getElementById("writer") : null;
  if (layer && bar.parentNode !== layer) {
    if (!restoreFindBar) {
      const parent = bar.parentNode;
      const next = bar.nextSibling;
      restoreFindBar = () => { parent?.insertBefore(bar, next?.parentNode === parent ? next : null); };
    }
    layer.append(bar);
    closeBulkTag();
  }
  bar.classList.toggle("is-writer", !!writerFind);
  if (writerFind) mountWriterFindEvents();
  if (!stopSplitFindChanges) {
    const runtime = ports as FindRuntimePorts;
    let active = true, queued = false;
    const stopRefresh = runtime.document.onRefresh(jobs => {
      if (jobs.has("find")) flushSplitFind();
    });
    const stop = runtime.document.onChange(({ changes }) => {
      if (queued || writerFind || writerFindUpdating || findingInPresent() || !findNeedle()) return;
      if (!runtime.native?.()) {
        if (!changes.whole && !changes.cells.some(cell => cell.field === "audioText" || cell.field === "visualText" || !cell.field) &&
            !changes.rowsInserted.length && !changes.rowsRemoved.length && !changes.rowsMoved && !changes.docFields.includes("rows")) return;
        splitFindDirty = true;
        runtime.requestRefresh("find");
        return;
      }
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!active || writerFind || findingInPresent() || !findNeedle()) return;
        refreshFindMatches(true);
        revealFindMatch();
      });
    });
    stopSplitFindChanges = () => { active = false; stop(); stopRefresh(); };
  }
  paintFindVisuals();
  bar.classList.toggle("is-present", present);
  bar.hidden = false;
  if (present) {
    closeBulkTag();
    (ports as FindRuntimePorts).present.setSearching(true, closeFindBar);
    releaseEscapeLock ??= captureFindEscape(window);
  }
  const input = (document.getElementById("find-input") as HTMLInputElement);
  const sel = window.getSelection();
  const picked = writerFind ? writerFind.pickedText().trim() : sel && !sel.isCollapsed ? String(sel).trim() : "";
  if (picked && picked.length <= 200 && picked.indexOf("\n") === -1) input.value = picked;
  const from = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  input.focus();
  input.select();
  refreshFindMatches(false);
  if (matchCount()) {
    findIndex = writerFind ? writerFind.firstFrom(writerMatches, writerFrom) : firstMatchFrom(from);
    updateFindCount();
  }
  revealFindMatch();
}

function firstMatchFrom(range: Range | null) {
  if (!range || !findMatches.length) return 0;
  const node = range.startContainer;
  const el = node.nodeType === 1 ? node as Element : node.parentNode as Element | null;
  const cell = el && el.closest ? el.closest("#rows .cell-editable[data-field]") : null;
  const rowEl = cell && cell.closest(".row");
  const rowIdx = rowEl ? (ports as FindRuntimePorts).document.read(function (doc) { return rowIndexOf(doc, (rowEl as Element).getAttribute("data-id")); }) : -1;
  if (rowIdx === -1) return 0;
  const field = ((cell as Element).getAttribute("data-field") as string);
  const rows = ((ports as FindRuntimePorts).document.current() as FindDocumentView).rows;
  const html = (rows[rowIdx] as DocumentRow)[field] as string;
  const read = (ports as FindRuntimePorts).text.cellOf;
  const runs = cellReader()(html);
  const expect = projection(read(html));
  const hits = findInCell(runs, findNeedle(), (ports as FindRuntimePorts).options.matchesCase());
  let nth = 0;
  while (nth < hits.length) {
    const hit = hits[nth] as { from: number; to: number; };
    const r = domRangeFor(cell as Element, domOffset(runs, hit.from), domOffset(runs, hit.to), expect);
    if (r && r.compareBoundaryPoints(Range.START_TO_START, range) >= 0) break;
    nth++;
  }
  return splitIndexInRows(rows, rowIdx, field, hits[nth]?.from ?? Infinity);
}

function splitIndexInRows(rows: readonly DocumentRow[], rowIdx: number, field: string, from: number) {
  const order = idMap<number>();
  rows.forEach(function (row, i) { order[row.id] = i; });
  const at = field === "visualText" ? 0 : 1;
  for (let i = 0; i < findMatches.length; i++) {
    const m = (findMatches[i] as FindMatch), mi = (order[m.rowId] as number), mf = m.field === "visualText" ? 0 : 1;
    if (mi > rowIdx || (mi === rowIdx && (mf > at || (mf === at && m.from >= from)))) return i;
  }
  return 0;
}

export function closeFindBar() {
  returnHeldFocus(document, (ports as FindRuntimePorts).selection, shutFindBar());
}

function shutFindBar(): HeldFocus | null {
  const active = document.activeElement;
  const back = active === null || active === document.body || document.getElementById("findbar")?.contains(active) ? heldFocus : null;
  heldFocus = null;
  stopSplitFindChanges?.();
  stopSplitFindChanges = null;
  nativeReplace = null;
  stopWriterFindEvents?.();
  stopWriterFindEvents = null;
  releaseEscapeLock?.();
  releaseEscapeLock = null;
  const present = findingInPresent();
  const bar = document.getElementById("findbar") as HTMLElement;
  if (present && bar.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  stopViewChange?.();
  stopViewChange = null;
  if (present) (ports as FindRuntimePorts).present.setSearching(false);
  (ports as FindRuntimePorts).flags.setFindOpen(false);
  (document.getElementById("findbar") as HTMLElement).hidden = true;
  document.getElementById("findbar")?.classList.remove("is-present");
  presentRanges = [];
  writerMatches = [];
  writerFind = null;
  restoreFindBar?.();
  restoreFindBar = null;
  document.getElementById("findbar")?.classList.remove("is-writer");
  paintFindVisuals();
  findMatches = [];
  splitMatchHtml = null;
  splitFindDirty = false;
  findIndex = -1;
  findInTags = 0;
  closeBulkTag();
  if (highlightsSupported()) CSS.highlights.delete(FIND_HL);
  if (highlightsSupported()) CSS.highlights.delete(PRESENT_HL);
  if (present && (ports as FindRuntimePorts).present.isOpen()) document.getElementById("pp-play")?.focus({ preventScroll: true });
  return present ? null : back;
}

function leaveFindAtMatch() {
  if (findingInPresent()) { closeFindBar(); return; }
  if (writerFind) {
    const writer = writerFind;
    const match = writerMatches[findIndex];
    shutFindBar();
    writer.leave(match);
    return;
  }
  flushSplitFind();
  const hit = currentMatchRange();
  if (!hit) { closeFindBar(); return; }
  shutFindBar();
  hit.cell.focus();
  const sel = window.getSelection();
  (sel as Selection).removeAllRanges();
  (sel as Selection).addRange(hit.range);
}

export function startFind(given: FindPorts): FindControls {
  ports = given;
  let disposed = false;
  return {
    openFindBar,
    closeFindBar,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      if ((document.getElementById("findbar") as HTMLElement)) shutFindBar();
      else {
        stopSplitFindChanges?.();
        stopSplitFindChanges = null;
        nativeReplace = null;
        stopWriterFindEvents?.();
        stopWriterFindEvents = null;
        writerFind = null;
        writerMatches = [];
        restoreFindBar = null;
        heldFocus = null;
        releaseEscapeLock?.();
        releaseEscapeLock = null;
        stopViewChange?.();
        stopViewChange = null;
        given.present.setSearching(false);
        (ports as FindRuntimePorts).flags.setFindOpen(false);
        findMatches = [];
        splitMatchHtml = null;
        splitFindDirty = false;
        findIndex = -1;
        findInTags = 0;
        if (highlightsSupported()) CSS.highlights.delete(FIND_HL);
        if (highlightsSupported()) CSS.highlights.delete(PRESENT_HL);
        presentRanges = [];
      }
      bulkTagCat = null;
      ports = null;
    }
  };
}

export function mountFindEvents(options: Pick<FindOptions, "matchesCase" | "setMatchCase">) {
  return mountFind({ window: window, ports: {
    closeFindBar, stepFind, replaceCurrent, replaceAll, toggleBulkTag, runBulkTag,
    closeBulkTag, pickBulkTagCat, findQueryChanged, leaveFindAtMatch, bulkTagOpen,
    getFindMatchCase: options.matchesCase,
    setFindMatchCase: options.setMatchCase
  } });
}
