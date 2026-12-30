import { formatDuration, totalSeconds } from "../../core/production/timing.ts";
import { cssAttr } from "../common/dom.ts";
import { withinOneBeat } from "../../core/flow/flow.ts";
import { WRITER_SIZE_MAX, WRITER_SIZE_MIN } from "../../application/preferences/preferences.ts";
import { rememberCellSelection } from "../common/cell-selection.ts";
import { domToPos, posToDom } from "../common/cell-dom.ts";
import { beatPos, caretAt } from "../../core/flow/flow.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { syncAnchorResolvedClasses } from "../common/comment-anchors.ts";

import type { FlowWriter, FlowWriterMaker, WriterFeaturePorts } from "./ports.ts";
import type { UndoDirection } from "../../application/editing/undo/undo.ts";
import type { DocumentView } from "../../application/session/document-session.ts";

type WriterDocument = Pick<DocumentView, "title" | "rows"> & { readonly comments?: DocumentView["comments"] };
type WriterCurrentDocument = (...args: Parameters<WriterFeaturePorts["document"]["current"]>) => WriterDocument | null;
type WriterRow = DocumentView["rows"][number];
interface WriterRedoBoundary {
  top: ReturnType<WriterFeaturePorts["undo"]["last"]>;
  mark: number;
  lifetime: ReturnType<WriterFeaturePorts["undo"]["lifetime"]>;
  serial: number;
}
let currentDocument: WriterFeaturePorts["document"]["current"] | null;
let editAllowed: WriterFeaturePorts["edits"]["allowed"] | null;
let capability: WriterFeaturePorts["capability"] | null;
let productionReaders: WriterFeaturePorts["text"]["productionReaders"] | null;
let htmlToPlainText: WriterFeaturePorts["text"]["htmlToPlainText"] | null;
let editorSelection: WriterFeaturePorts["editing"]["selection"] | null;
let paintGuard: WriterFeaturePorts["editing"]["paint"] | null;
let lastUndoEntry: WriterFeaturePorts["undo"]["last"] | null;
let nextRedoEntry: WriterFeaturePorts["undo"]["nextRedo"] | null;
let undoLifetime: WriterFeaturePorts["undo"]["lifetime"] | null;
let undoMark: WriterFeaturePorts["undo"]["mark"] | null;
let undoSerial: WriterFeaturePorts["undo"]["serial"] | null;
let sidePanels: WriterFeaturePorts["panels"] | null;
let preferences: WriterFeaturePorts["preferences"] | null;
let viewFlags: WriterFeaturePorts["view"] | null;
let showToast: WriterFeaturePorts["notices"]["show"] | null;
let appActions: WriterFeaturePorts["actions"] | null;
let hideTagGhost: WriterFeaturePorts["dismissTagGhost"] | null;
let scheduleIdleRefresh: WriterFeaturePorts["scheduleStats"] | null;
let activeWriter: object | null = null;
let flowMaker: FlowWriterMaker | null = null;
let flowWriter: FlowWriter | null = null;
let flowUndoStep: ((dir: UndoDirection) => void) | null = null;
let selectionFormatting: WriterFeaturePorts["formatting"] | null = null;
let writerLinkCell: HTMLElement | null = null;
let stopWriterLinks: (() => void) | null = null;

let writerUndoMark = 0;
let reopenOnRedo: WriterRedoBoundary | null = null;
let openedFromScreen: string | null = null;

export function renderWriter() {
  (paintGuard as WriterFeaturePorts["editing"]["paint"])().whilePainting(function () { paintWriterDraw(drawWriter()); });
}

export function drawWriter() {
  const doc = (currentDocument as WriterCurrentDocument)() as WriterDocument;
  return {
    title: doc.title || "",
    readOnly: !(editAllowed as WriterFeaturePorts["edits"]["allowed"])()
  };
}

export function paintWriterDraw(draw: ReturnType<typeof drawWriter>) {
  const doc = (document.getElementById("writer-doc") as HTMLElement);
  if (flowWriter && !flowWriter.isCurrent()) {
    if (!detachFlowWriter()) return;
    attachFlowWriter();
    writerUndoMark = (undoMark as WriterFeaturePorts["undo"]["mark"])();
    reopenOnRedo = null;
  }
  if (flowWriter) {
    const title = (document.getElementById("writer-title") as HTMLInputElement);
    if (document.activeElement !== title) title.value = draw.title;
    title.readOnly = draw.readOnly;
    const editable = draw.readOnly ? "false" : "true";
    // why: rewriting contenteditable, even unchanged, restyles every beat of the Writer on each repaint
    if (doc.getAttribute("contenteditable") !== editable) doc.setAttribute("contenteditable", editable);
    flowWriter.repaint();
    const shown = (currentDocument as WriterCurrentDocument)();
    if (shown?.comments) syncAnchorResolvedClasses({ comments: shown.comments }, document);
    updateWriterStats();
  }
}

let writerWordTotal = 0;

function setWriterStat(id: string, value: string): void {
  const el = document.getElementById(id) as HTMLElement;
  if (el.textContent === value) return;
  const child = el.firstChild;
  // why: replacing text children invalidates body :has() rules across the hidden split view
  if (child?.nodeType === 3 && el.childNodes.length === 1) (child as Text).data = value;
  else el.textContent = value;
}

function updateWriterSelectionCount() {
  const selected = flowWriter?.selectedText();
  const words = selected == null ? writerWordTotal
    : (productionReaders as WriterFeaturePorts["text"]["productionReaders"]).wordCount(escapeHtml(selected));
  setWriterStat("wr-words", words.toLocaleString());
}

export function updateWriterStats() {
  const doc = (currentDocument as WriterCurrentDocument)();
  if (!(viewFlags as WriterFeaturePorts["view"])().writerOpen() || !doc) return;
  let words = 0;
  doc.rows.forEach(function (row) { words += (productionReaders as WriterFeaturePorts["text"]["productionReaders"]).wordCount(row.audioText); });
  writerWordTotal = words;
  setWriterStat("wr-scenes", String(doc.rows.length));
  updateWriterSelectionCount();
  setWriterStat("wr-runtime", formatDuration(totalSeconds((currentDocument as WriterCurrentDocument)() as WriterDocument, (productionReaders as WriterFeaturePorts["text"]["productionReaders"]))));
}

export function scheduleWriterStats() {
  if (!(viewFlags as WriterFeaturePorts["view"])().writerOpen()) return;
  (scheduleIdleRefresh as WriterFeaturePorts["scheduleStats"])("writerStats");
}

export function onWriterFormat(btn: Element) {
  if (flowWriter) {
    const command = btn.getAttribute("data-cmd") ?? "";
    const visual = document.querySelector(".wr-flow-visual-box:not([hidden])");
    // why: an open Visual box holds the selection, so no bar command may fall through to the narration
    if (visual) { if (command === "tag") visual.querySelector<HTMLElement>(".wr-flow-visual-tag")?.click(); return; }
    if (command === "tag" || command === "link") {
      const range = flowWriter.selection();
      if (!range || !withinOneBeat(range) || range.head.kind !== "beat") return;
      flowWriter.place(range);
      const beat = document.querySelector<HTMLElement>('#writer-doc .wr-beat[data-id="' + cssAttr(range.head.rowId) + '"]');
      if (!beat) return;
      if (command === "link") writerLinkCell = beat;
      const bar = document.querySelector(".writer-bar");
      if (bar) selectionFormatting?.selection(btn, beat, bar);
    }
    else if (command === "comment") flowWriter.comment();
    else flowWriter.format(command);
    updateWriterFormatState();
    return;
  }
}

export function updateWriterFormatState() {
  const range = flowWriter?.selection();
  const crossBeat = !!range && !withinOneBeat(range);
  // why: a query inside the bar walks only the bar, and each button changed below makes the next query walk again
  const bar = document.getElementById("writer")?.querySelector(".writer-bar");
  const comment = bar?.querySelector<HTMLButtonElement>('.wr-fmt[data-cmd="comment"]');
  if (comment) {
    const access = capability && capability.comment();
    comment.disabled = crossBeat || access?.allowed === false;
    comment.title = access?.allowed === false ? access.reason
      : crossBeat ? "Comments must stay within one beat." : "Comment on the selected words";
  }
  ["tag", "link"].forEach(command => {
    const button = bar?.querySelector<HTMLButtonElement>('.wr-fmt[data-cmd="' + command + '"]');
    if (!button) return;
    button.disabled = crossBeat;
    button.title = crossBeat ? (command === "tag" ? "Tags" : "Links") + " must stay within one beat."
      : command === "tag" ? "Label as a prop, location, cast member or effect" : "Add link";
  });
  if (flowWriter) updateWriterSelectionCount();
  const model = flowWriter?.marks();
  ["bold", "italic", "underline", "strikeThrough", "direction", "highlight"].forEach(function (cmd) {
    const btn = bar?.querySelector<HTMLElement>('.wr-fmt[data-cmd="' + cmd + '"]');
    if (btn) btn.classList.toggle("is-active", !!(model && (model as Record<string, unknown>)[cmd]));
  });
}

export function readWriterSize() {
  return (preferences as WriterFeaturePorts["preferences"])().writerSize();
}

export function applyWriterSize(px: number | null, remember: boolean) {
  const el = (document.getElementById("writer") as HTMLElement);
  if (px == null) {
    el.style.removeProperty("--wr-font");
    const actual = parseFloat(getComputedStyle(el).getPropertyValue("--wr-font"));
    if (isFinite(actual)) (document.getElementById("wr-size") as HTMLInputElement).value = String(Math.round(actual));
    return;
  }
  const n = Math.min(WRITER_SIZE_MAX, Math.max(WRITER_SIZE_MIN, Math.round(px)));
  el.style.setProperty("--wr-font", n + "px");
  (document.getElementById("wr-size") as HTMLInputElement).value = String(n);
  if (remember) (preferences as WriterFeaturePorts["preferences"])().setWriterSize(n);
}

export function openWriter(keepMark?: number | null) {
  const active = writerFlowControl();
  if (active) {
    const range = active.selection();
    if (range) active.place(range);
    return;
  }
  const selection = window.getSelection();
  const node = selection?.focusNode;
  const cell = (node?.nodeType === 3 ? node.parentElement : node as Element | null)?.closest?.('#rows .cell-editable[data-id]');
  const remembered = (editorSelection as WriterFeaturePorts["editing"]["selection"])().resolve();
  const rowId = cell?.getAttribute("data-id") ?? remembered?.rowId;
  const offset = cell
    ? (cell.getAttribute("data-field") === "audioText" && node ? domToPos(cell, node, selection?.focusOffset ?? 0) ?? 0 : 0)
    : (remembered?.field === "audioText" ? remembered.head : 0);
  const at = rowId ? caretAt(beatPos(rowId, offset)) : null;
  const phone = !!window.matchMedia?.("(max-width: 760px)").matches;
  // why: the script has to be measured before Write or a closing panel changes its layout
  const seen = !at && phone ? beatOnScreen() : null;
  openedFromScreen = null;
  const el = (document.getElementById("writer") as HTMLElement);
  writerUndoMark = keepMark == null ? (undoMark as WriterFeaturePorts["undo"]["mark"])() : keepMark;
  reopenOnRedo = null;
  const panels = (sidePanels as WriterFeaturePorts["panels"])();
  const sidekickOpen = ["beat-panel", "comments-panel"].some(id => document.getElementById(id)?.hidden === false);
  // why: a phone has no room beside the narration, so an open panel would cover the page being written
  if (phone || !sidekickOpen) panels.closeAll();
  if ((viewFlags as WriterFeaturePorts["view"])().findOpen()) (appActions as WriterFeaturePorts["actions"]).invoke("find", "button", "close");
  (document.getElementById("writer-title") as HTMLInputElement).value = ((currentDocument as WriterCurrentDocument)() as WriterDocument).title || "";
  applyWriterSize(readWriterSize(), false);
  el.inert = false;
  el.hidden = false;
  (viewFlags as WriterFeaturePorts["view"])().setWriterOpen(true);
  attachFlowWriter();
  renderWriter();
  (document.getElementById("writer-scroll") as HTMLElement).scrollTop = 0;

  const rows = ((currentDocument as WriterCurrentDocument)() as WriterDocument).rows;
  let blank: WriterRow | null | undefined = null;
  for (let i = 0; i < rows.length; i++) {
    if (!(htmlToPlainText as WriterFeaturePorts["text"]["htmlToPlainText"])((rows[i] as WriterRow).audioText)) { blank = rows[i]; break; }
  }
  if (flowWriter && at) flowWriter.place(at, true);
  else if (flowWriter && seen && rows.some(row => row.id === seen)) {
    flowWriter.caret(seen, 0);
    showAtTop(seen);
    openedFromScreen = seen;
  }
  else if (blank) flowWriter?.caret(blank.id, 0);
  else if (rows.length) flowWriter?.caret((rows[rows.length - 1] as WriterRow).id, "end");
  updateWriterFormatState();
}

function beatOnScreen(): string | null {
  if (window.scrollY <= 0) return null;
  const top = Math.max(0, document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) + 1;
  const rows = Array.from(document.querySelectorAll("#rows > .row"));
  const index = rows.findIndex(row => row.getBoundingClientRect().bottom > top);
  if (index < 0) return null;
  const box = (rows[index] as Element).getBoundingClientRect();
  const next = rows[index + 1];
  // why: a beat mostly scrolled past is not the one being read once the next one starts near the top
  const passed = next && top - box.top > box.bottom - top
    && next.getBoundingClientRect().top < top + (window.innerHeight - top) / 3;
  return ((passed ? next : rows[index]) as Element).getAttribute("data-id");
}

function showAtTop(rowId: string): void {
  const scroller = document.getElementById("writer-scroll") as HTMLElement;
  const beat = scroller.querySelector('.wr-beat[data-id="' + cssAttr(rowId) + '"]');
  if (!beat) return;
  const room = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  scroller.scrollTop += beat.getBoundingClientRect().top - scroller.getBoundingClientRect().top - room;
}

function attachFlowWriter() {
  if (!flowMaker || flowWriter) return;
  const root = (document.getElementById("writer-doc") as HTMLElement);
  root.textContent = "";
  root.classList.add("is-flow");
  root.setAttribute("data-undo-owner", "document");
  root.setAttribute("spellcheck", "true");
  root.setAttribute("tabindex", "0");
  flowWriter = flowMaker.create(root, updateWriterFormatState, (dir) => { flowUndoStep?.(dir); });
  stopWriterLinks = mountWriterLinks();
}

function detachFlowWriter() {
  if (!flowWriter) return true;
  if (flowWriter.settle && !flowWriter.settle()) return false;
  if (flowWriter.dispose() === false) return false;
  stopWriterLinks?.();
  stopWriterLinks = null;
  flowWriter = null;
  updateWriterFormatState();
  const root = (document.getElementById("writer-doc") as HTMLElement);
  root.classList.remove("is-flow");
  root.removeAttribute("data-undo-owner");
  root.removeAttribute("contenteditable");
  root.removeAttribute("spellcheck");
  root.removeAttribute("tabindex");
  root.textContent = "";
  return true;
}

export function connectFlowUndo(step: ((dir: UndoDirection) => void) | null) {
  flowUndoStep = step;
}

export function writerReplayed(steps: readonly unknown[], offset?: number) {
  if (!flowWriter || !(viewFlags as WriterFeaturePorts["view"])().writerOpen()) return false;
  flowWriter.afterReplay(steps, undefined, offset);
  return true;
}

export function writerFlowControl() {
  return flowWriter;
}

export function closeWriter() {
  const el = (document.getElementById("writer") as HTMLElement);
  if (el.hidden) return;
  const flow = flowWriter;
  if (flow?.settle && !flow.settle()) return;
  const wasStale = flowMaker?.splitReady() === false;
  const range = flow?.finish();
  const at = range?.head;
  // why: a caret this opening placed itself would outrank the screen next time and open the keyboard in Split
  const untouched = openedFromScreen !== null
    && [range?.anchor, at].every(end => end?.kind === "beat" && end.rowId === openedFromScreen && end.offset === 0);
  if (!detachFlowWriter()) return;
  if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  el.inert = true;
  el.hidden = true;
  if (flow) flowMaker?.prepareSplit(at?.kind === "beat" ? at.rowId : undefined);
  (viewFlags as WriterFeaturePorts["view"])().setWriterOpen(false);
  (hideTagGhost as WriterFeaturePorts["dismissTagGhost"])();
  if (flow) {
    if (wasStale || !flowMaker?.splitReady()) return;
    if (at?.kind === "beat" && !untouched) {
      const cell = document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + cssAttr(at.rowId) + '"][data-field="audioText"]');
      if (cell) {
        cell.focus({ preventScroll: true });
        const point = posToDom(cell, at.offset);
        window.getSelection()?.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
        rememberCellSelection((editorSelection as WriterFeaturePorts["editing"]["selection"])(), cell);
        cell.scrollIntoView({ block: "center" });
      }
    }
  }
}

export function writerUndoStep(dir: string) {
  if ((viewFlags as WriterFeaturePorts["view"])().writerOpen()) {
    if (flowWriter?.settle && !flowWriter.settle()) return true;
    flowWriter?.beforeReplay(dir as UndoDirection);
    if (dir === "redo") {
      const next = (nextRedoEntry as WriterFeaturePorts["undo"]["nextRedo"])();
      return !next || next.n <= writerUndoMark;
    }
    const top = (lastUndoEntry as WriterFeaturePorts["undo"]["last"])();
    if (top && top.n > writerUndoMark) return false;
    // why: closing would turn the open visual's typed label into a marker, which is a new edit and not an undo
    if (flowWriter?.holdsPlainLabel?.()) return true;
    const mark = writerUndoMark;
    closeWriter();
    reopenOnRedo = { top: (lastUndoEntry as WriterFeaturePorts["undo"]["last"])(), mark: mark, lifetime: (undoLifetime as WriterFeaturePorts["undo"]["lifetime"])(), serial: (undoSerial as WriterFeaturePorts["undo"]["serial"])() };
    return true;
  }
  const pending = reopenOnRedo;
  reopenOnRedo = null;
  if (!pending || dir !== "redo") return false;
  if ((undoLifetime as WriterFeaturePorts["undo"]["lifetime"])() !== pending.lifetime || (lastUndoEntry as WriterFeaturePorts["undo"]["last"])()?.n !== pending.top?.n || (undoSerial as WriterFeaturePorts["undo"]["serial"])() !== pending.serial) return false;
  openWriter(pending.mark);
  return true;
}

const REFUSAL_BURST_MS = 2000;
const EDIT_CHORDS = ["z", "y", "b", "i", "u"];
const GUARDED_EVENTS = ["keydown", "beforeinput", "input", "paste", "cut", "click"];
let lastRefusalAt = 0;

function refuseWriterEdit() {
  const now = Date.now();
  const access = capability && capability.edit();
  if (now - lastRefusalAt > REFUSAL_BURST_MS && access?.allowed === false) (showToast as WriterFeaturePorts["notices"]["show"])(access.reason, "warn");
  lastRefusalAt = now;
}

function isEditKey(e: KeyboardEvent) {
  const name = String(e.key || "");
  const chord = e.ctrlKey || e.metaKey;
  if (name === "Enter" || name === "Backspace" || name === "Delete") return true;
  if (chord) return EDIT_CHORDS.indexOf(name.toLowerCase()) !== -1;
  if (e.altKey) return name === "ArrowUp" || name === "ArrowDown";
  return name.length === 1 && name !== " ";
}

function attemptsEdit(e: Event) {
  const target = e.target as Element | null;
  if (!target || !target.closest) return false;
  if (e.type === "click") {
    const button = target.closest(".wr-fmt");
    return !!button && (button.getAttribute("data-cmd") !== "comment" || !capability || !capability.comment().allowed);
  }
  if (!target.closest("#writer-doc.is-flow, .wr-flow-visual-text") && target.id !== "writer-title") return false;
  return e.type !== "keydown" || isEditKey(e as KeyboardEvent);
}

function guardWriterEdit(e: Event) {
  if ((editAllowed as WriterFeaturePorts["edits"]["allowed"])() || !attemptsEdit(e)) return;
  e.preventDefault();
  e.stopPropagation();
  refuseWriterEdit();
  if (e.type === "input") {
    renderWriter();
    (document.getElementById("writer-title") as HTMLInputElement).value = ((currentDocument as WriterCurrentDocument)() as WriterDocument).title || "";
  }
}

function mountWriterLinks(): () => void {
  const formatting = selectionFormatting as WriterFeaturePorts["formatting"];
  const bar = document.querySelector<HTMLElement>(".writer-bar") as HTMLElement;
  function finishLink(confirm: boolean): void {
    const range = flowWriter?.selection();
    if (confirm) formatting.confirmLink(bar, writerLinkCell);
    else formatting.cancelLink(bar);
    writerLinkCell = null;
    flowWriter?.repaint();
    if (range && withinOneBeat(range) && range.head.kind === "beat") {
      flowWriter?.place(confirm ? caretAt(beatPos(range.head.rowId, Math.max(range.anchor.offset, range.head.offset))) : range);
    }
  }
  function onClick(event: MouseEvent): void {
    const button = (event.target as Element).closest('[data-action="link-confirm"], [data-action="link-cancel"]');
    if (!button) return;
    event.stopPropagation();
    finishLink(button.getAttribute("data-action") === "link-confirm");
  }
  function onKey(event: KeyboardEvent): void {
    if (!(event.target as Element).matches(".link-popover input")) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finishLink(event.key === "Enter");
  }
  bar.addEventListener("click", onClick);
  bar.addEventListener("keydown", onKey);
  return () => {
    bar.removeEventListener("click", onClick);
    bar.removeEventListener("keydown", onKey);
    formatting.cancelLink(bar);
    writerLinkCell = null;
  };
}

export function startWriter(given: WriterFeaturePorts) {
  flowMaker = given.flow;
  currentDocument = given.document.current;
  editAllowed = given.edits.allowed;
  capability = given.capability;
  productionReaders = given.text.productionReaders;
  htmlToPlainText = given.text.htmlToPlainText;
  editorSelection = given.editing.selection;
  paintGuard = given.editing.paint;
  lastUndoEntry = given.undo.last;
  nextRedoEntry = given.undo.nextRedo;
  undoLifetime = given.undo.lifetime;
  undoMark = given.undo.mark;
  undoSerial = given.undo.serial;
  sidePanels = given.panels;
  preferences = given.preferences;
  viewFlags = given.view;
  showToast = given.notices.show;
  appActions = given.actions;
  hideTagGhost = given.dismissTagGhost;
  scheduleIdleRefresh = given.scheduleStats;
  selectionFormatting = given.formatting;
  const mine = {};
  activeWriter = mine;
  let disposed = false;
  const root = (document.getElementById("writer") as HTMLElement);
  GUARDED_EVENTS.forEach(function (type) { root.addEventListener(type, guardWriterEdit, true); });
  return {
    renderWriter, drawWriter, paintWriterDraw, updateWriterStats, scheduleWriterStats,
    restoreWriterPaint: () => given.editing.paint().whilePainting(() => {
      flowWriter?.repaint(true);
      const shown = (currentDocument as WriterCurrentDocument)();
      if (shown?.comments) syncAnchorResolvedClasses({ comments: shown.comments }, document);
    }),
    onWriterFormat, updateWriterFormatState, readWriterSize, applyWriterSize,
    openWriter, closeWriter, writerUndoStep,
    connectFlowUndo, writerReplayed, writerFlowControl,
    dispose: function (): boolean {
      if (disposed) return true;
      if (activeWriter === mine && flowWriter?.settle && !flowWriter.settle()) return false;
      if (activeWriter === mine) {
        closeWriter();
        if (flowWriter) return false;
      }
      disposed = true;
      if (activeWriter !== mine) return true;
      activeWriter = null;
      GUARDED_EVENTS.forEach(function (type) { root.removeEventListener(type, guardWriterEdit, true); });
      selectionFormatting = null;
      writerLinkCell = null;
      flowMaker = null;
      flowUndoStep = null;
      given.cancelStats();
      writerUndoMark = 0;
      writerWordTotal = 0;
      reopenOnRedo = null;
      openedFromScreen = null;
      lastRefusalAt = 0;
      currentDocument = null;
      editAllowed = null;
      capability = null;
      productionReaders = null;
      htmlToPlainText = null;
      editorSelection = null;
      paintGuard = null;
      lastUndoEntry = null;
      nextRedoEntry = null;
      undoLifetime = null;
      undoMark = null;
      undoSerial = null;
      sidePanels = null;
      preferences = null;
      viewFlags = null;
      showToast = null;
      appActions = null;
      hideTagGhost = null;
      scheduleIdleRefresh = null;
      return true;
    }
  };
}
