import { beginInsertion } from "../common/insertion.ts";
import type { InsertionSession, PendingInsertion } from "../common/insertion.ts";
import type { TextInsertion } from "../../application/session/ports.ts";
import {
  backspaceAt, beatPos, caretAt, comparePos, deleteForwardAt, enterAt, enterInHeading, finalizeHeading, flowOf, HEADING_MARKER, headingPos, inlineMarkdown,
  isCollapsed, isPendingHeading, joinWithPrevious, lineBreakAt, logicalText, orderedRange, pasteText, renameHeading, replaceRange,
  setMarkAcross, selectionToOwnBeat, startParagraph, stepFrom, typeWithMarks, withinOneBeat
} from "../../core/flow/flow.ts";
import { removeEmptyHeading as emptyHeadingEdit } from "../../core/flow/remove-empty-heading.ts";
import type { FlowDoc, FlowEdit, FlowOutcome, FlowPorts, FlowPos, FlowRange, FlowRow } from "../../core/flow/flow.ts";
import { typingMarks } from "../../core/text/edits.ts";
import { storesSameText, toHtml } from "../../core/text/html.ts";
import { cellLength, cleanText, projection } from "../../core/text/runs.ts";
import { editorKeys, resolveSelection, takeSnapshot } from "../../core/text/selection.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import { hasSetLength } from "../../core/document/timing.ts";
import { formatDuration } from "../../core/production/timing.ts";
import type { MarkName, Marks, Run } from "../../core/text/runs.ts";
import { domKeys, domToPos, posToDom } from "../common/cell-dom.ts";
import { ensureCaretSpots, isCaretSpot, protectedTagAt } from "../common/dom.ts";
import { createFlowBeatMenu } from "./flow-beat-menu.ts";
import type { EditorSelection } from "../../application/editing/selection.ts";
import type { CommonDocumentSession, DocumentStructureIntent } from "../../application/session/document-session.ts";

const ZWSP = String.fromCharCode(0x200B);
const ZWSP_ALL = new RegExp(ZWSP, "g");
const INPUT_MARKS: Readonly<Record<string, MarkName>> = {
  formatBold: "b", formatItalic: "i", formatUnderline: "u", formatStrikeThrough: "s"
};

export interface SurfacePorts {
  readonly clipboard?: {
    readonly mount: (handlers: Readonly<Record<"copy" | "cut" | "paste", (event: ClipboardEvent) => void>>) => () => void;
    readonly copy: (range: FlowRange, data: DataTransfer, cut: boolean) => void;
    readonly paste: (range: FlowRange, data: Pick<DataTransfer, "getData">) => FlowOutcome | undefined;
  };
  readonly insertionSession?: InsertionSession;
  readonly nativeHeadingCandidate?: (beat: string) => boolean;
  readonly lifetime: Pick<CommonDocumentSession, "epoch">;
  readonly heldSelection: Pick<EditorSelection<object, unknown, unknown>, "rememberFlow" | "resolveFlow" | "forget">;
  readonly root: HTMLElement;
  readonly doc: () => FlowDoc;
  readonly flow: FlowPorts;
  readonly decode: (html: string) => Run[];
  readonly storedHtml: (html: string) => string;
  readonly moveBeat: (range: FlowRange, direction: -1 | 1) => void;
  readonly editingBlocked: () => boolean;
  readonly syncBeat: (rowId: string, runs: readonly Run[], insertion?: TextInsertion) => void;
  readonly commit: (name: string, operation: (doc: FlowDoc) => FlowOutcome, before: FlowRange | null, structure?: DocumentStructureIntent) => FlowOutcome;
  readonly undo: (dir: "undo" | "redo") => void;
  readonly breakTyping: () => void;
  readonly notice: (text: string, tone?: "warn") => void;
  readonly changed: () => void;
  readonly selectionPlaced?: () => void;
  readonly selectionMoved: (range: FlowRange | null) => void;
  readonly settings: () => SurfaceSettings;
  readonly openFind: () => void;
  readonly plainVisual: (row: FlowRow) => string;
  readonly beatInput?: (event: InputEvent, beat: HTMLElement) => void;
  readonly typeAtBeatEdge?: (beat: HTMLElement, text: string) => boolean;
  readonly beatKeydown?: (event: KeyboardEvent, beat: HTMLElement) => boolean;
  readonly beatSelection?: (beat: HTMLElement | null) => void;
  readonly leaveBeat?: (beat: HTMLElement) => void;
  readonly openVisual?: (rowId: string) => void;
  readonly beatLink?: { readonly available: (rowId: string) => boolean; readonly copy: (rowId: string) => void };
}

export interface SurfaceSettings {
  readonly enter: "single" | "double";
  readonly tick: "delete" | "join";
  readonly gapTyping: "before" | "here";
  readonly markdown: boolean;
}

export interface Surface {
  readonly finish: () => FlowRange | null;
  readonly paint: () => void;
  readonly repaint: (restore?: boolean) => void;
  readonly refreshBeat: (rowId: string) => void;
  readonly canKeepShownBeat: (rowId: string, el: HTMLElement, row: FlowRow) => boolean;
  readonly markShownBeat: (rowId: string, el: HTMLElement, row: FlowRow) => void;
  readonly focusBack: () => void;
  readonly selection: () => FlowRange | null;
  readonly place: (range: FlowRange, scroll?: boolean) => void;
  readonly restoreAfterReplay: (range: FlowRange) => void;
  readonly prepareVisual: (range: FlowRange) => FlowRange | null;
  readonly inputTarget: (event: InputEvent) => FlowRange | null;
  readonly format: (mark: MarkName) => void;
  readonly pendingMarks: () => Marks | null;
  readonly takeTypingMarks: (beat: string, offset: number) => Marks | null;
  readonly holdEmptyHeading: (id: string, name: string | null) => void;
  readonly heldEmptyHeadings: () => ReadonlyMap<string, string>;
  readonly apply: (name: string, operation: (doc: FlowDoc) => FlowOutcome, before: FlowRange | null) => FlowOutcome;
  readonly toOwnBeat: (range: FlowRange) => string | null;
  readonly domRange: (range: FlowRange) => Range | null;
  readonly domCheck: () => string[];
  readonly setSelectionListener: (active: boolean) => void;
  readonly dispose: () => void;
}

function isText(node: Node | null): node is Text {
  return !!node && node.nodeType === 3;
}

function isElement(node: Node | null): node is HTMLElement {
  return !!node && node.nodeType === 1;
}

function elementOf(node: Node | null): HTMLElement | null {
  if (!node) return null;
  return isElement(node) ? node : node.parentElement;
}

function withMark(marks: Marks, mark: MarkName, on: boolean): Marks {
  const kept = Object.entries(marks).filter(([name]) => name !== mark);
  if (on) kept.push([mark, true]);
  return Object.fromEntries(kept) as Marks;
}

function beatHtml(runs: readonly Run[]): string {
  const html = toHtml(runs);
  if (!html) return ZWSP;
  return /<br\s*\/?>$/.test(html) ? html + ZWSP : html;
}

export function createSurface(ports: SurfacePorts): Surface {
  const root = ports.root;
  const epoch = ports.lifetime.epoch();
  let rendered = new WeakMap<HTMLElement, string>();
  let composing = false;
  const queuedPastes: Pick<DataTransfer, "getData">[] = [];
  let mouseDown = false;
  let clicks = 0;
  let pending: { pos: FlowPos; marks: Marks } | null = null;
  let pendingHeading: string | null = null;
  const headingCandidates = new Set<string>();
  const headingLineEnds = new WeakMap<Element, number>();
  const emptyHeadings = new Map<string, string>();
  const heldHeadings = new Map<string, string>();
  let lastBeat: string | null = null;
  let painting = false;
  let repaintOwed = false;
  const compositionTargets = new Set<HTMLElement>();
  let syncingComposition = false;
  const beatMenu = createFlowBeatMenu(root, {
    canJoin: rowId => {
      const rows = ports.doc().rows;
      const index = rows.findIndex(row => row.id === rowId);
      return { back: index > 0, next: index >= 0 && index < rows.length - 1 };
    },
    joinBack: rowId => { join(rowId, selection() ?? heldRange()); },
    joinNext: rowId => {
      const rows = ports.doc().rows;
      join(rows[rows.findIndex(row => row.id === rowId) + 1]?.id, selection() ?? heldRange());
    },
    addVisual: rowId => { ports.openVisual?.(rowId); },
    ...(ports.beatLink ? { beatLink: ports.beatLink } : {})
  });

  function cellOf(row: FlowRow): readonly Run[] { return ports.flow.cells(row.audioText); }

  function beatEl(rowId: string): HTMLElement | null {
    return root.querySelector<HTMLElement>('.wr-beat[data-id="' + CSS.escape(rowId) + '"]');
  }

  function headingEl(sceneId: string): HTMLElement | null {
    return root.querySelector<HTMLElement>('.wr-heading[data-scene="' + CSS.escape(sceneId) + '"]');
  }

  function textBefore(el: HTMLElement): string | null {
    let found: string | null = null;
    for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) {
      found = (prev.textContent || "").replace(ZWSP_ALL, "");
      if (found) return found;
    }
    return found;
  }

  // why: a run-on beat starts with a zero-width space so the browser sees a word break there; without it
  // double-click, Ctrl+arrow, line wrapping and spellcheck all read "store" + "and" as one word
  function syncSpots(el: HTMLElement, lead: boolean, empty: boolean): void {
    const first = el.firstChild;
    if (empty) {
      if (el.textContent === ZWSP) return;
      if (!(el.textContent || "").includes(ZWSP)) el.appendChild(document.createTextNode(ZWSP));
      return;
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const keepFirst = lead && text === first;
      if (isCaretSpot(el, text)) continue;
      const keepEnd = !text.nextSibling && text.previousSibling?.nodeName === "BR" && text.parentNode === el;
      for (let at = text.data.length - 1; at >= 0; at--) {
        if (text.data[at] !== ZWSP) continue;
        if ((keepFirst && at === 0) || (keepEnd && at === text.data.length - 1)) continue;
        text.deleteData(at, 1);
      }
    }
    if (lead && isText(first)) {
      if (first.data[0] !== ZWSP) first.insertData(0, ZWSP);
    } else if (lead) {
      el.insertBefore(document.createTextNode(ZWSP), first);
    }
    ensureCaretSpots(el, true);
  }

  function decorate(el: HTMLElement, row: FlowRow, label: string): void {
    const cell = cellOf(row);
    const text = projection(cell);
    const visual = ports.flow.hasVisual(row);
    const before = textBefore(el);
    const noGap = before === null || /\s$/.test(before) || /^\s/.test(text);
    el.classList.toggle("is-empty", !text);
    el.classList.toggle("is-visual-only", !text && visual);
    el.classList.toggle("is-blank", !text && !visual);
    el.classList.toggle("is-filmed", row.status === "shot");
    el.classList.toggle("no-gap", noGap);
    const headingCandidate = headingCandidates.has(row.id);
    if (headingCandidate) headingLineEnds.set(el, text.indexOf("\n"));
    el.classList.toggle("is-pending-heading", (headingCandidate || ports.nativeHeadingCandidate?.(row.id) === true)
      && isPendingHeading(ports.doc(), row.id, ports.flow));
    if (el.getAttribute("data-num") !== label) el.setAttribute("data-num", label);
    if (!text && visual) {
      const note = ports.plainVisual(row) + (hasSetLength(row) ? " · " + formatDuration(row.lengthSeconds) : "");
      if (el.getAttribute("data-visual") !== note) el.setAttribute("data-visual", note);
    }
    else el.removeAttribute("data-visual");
    syncSpots(el, !noGap && !!text, !text);
  }

  function paint(): void {
    // why: a composed batch can publish edits that re-enter paint before its remaining targets have synced
    if (composing || syncingComposition) { repaintOwed = true; return; }
    syncComposition();
    repaintOwed = false;
    painting = true;
    const doc = ports.doc();
    const keptBeats = new Map<string, HTMLElement>();
    root.querySelectorAll<HTMLElement>(".wr-beat").forEach(el => keptBeats.set(el.getAttribute("data-id") as string, el));
    const keptHeads = new Map<string, HTMLElement>();
    root.querySelectorAll<HTMLElement>(".wr-heading").forEach(el => keptHeads.set(el.getAttribute("data-scene") as string, el));
    const pars = Array.from(root.querySelectorAll<HTMLElement>(":scope > .wr-par"));
    let cursor: Node | null = root.firstChild;
    function place(parent: Node, node: Node, at: Node | null): Node | null {
      if (node === at) return at ? at.nextSibling : null;
      parent.insertBefore(node, at);
      return at;
    }
    const numbering = deriveDocumentNumbering(doc);
    flowOf(doc).forEach(function (block) {
      if (block.kind === "heading") {
        let el = keptHeads.get(block.scene.id);
        if (!el) {
          el = document.createElement("h2");
          el.className = "wr-heading";
          el.setAttribute("data-scene", block.scene.id);
        }
        keptHeads.delete(block.scene.id);
        const name = emptyHeadings.get(block.scene.id) ?? heldHeadings.get(block.scene.id) ?? block.scene.name;
        if (el.textContent !== name || !name && !el.firstChild) {
          el.textContent = name;
          // why: an empty block has no line box, so the browser cannot place the caret or type into it without one
          if (!name) el.append(document.createElement("br"));
        }
        const sceneTag = numbering.beats[block.scene.firstSceneId]?.scene.letter ?? "";
        if (el.getAttribute("data-letter") !== sceneTag) el.setAttribute("data-letter", sceneTag);
        cursor = place(root, el, cursor);
        return;
      }
      let par: HTMLElement | undefined = isElement(cursor) && cursor.classList.contains("wr-par") ? cursor : pars.shift();
      if (par && par === cursor) { const at = pars.indexOf(par); if (at !== -1) pars.splice(at, 1); }
      if (!par) {
        par = document.createElement("div");
        par.className = "wr-par";
      }
      cursor = place(root, par, cursor);
      let inner: Node | null = par.firstChild;
      block.beats.forEach(function (row) {
        let el = keptBeats.get(row.id);
        const runs = cellOf(row);
        const html = beatHtml(runs);
        if (!el) {
          el = document.createElement("span");
          el.className = "wr-beat";
          el.setAttribute("data-id", row.id);
          el.setAttribute("data-field", "audioText");
          el.innerHTML = html;
          rendered.set(el, html);
        } else if (rendered.get(el) !== html) {
          el.innerHTML = html;
          rendered.set(el, html);
        }
        keptBeats.delete(row.id);
        inner = place(par as Node, el, inner);
        const beat = numbering.beats[row.id];
        decorate(el, row, beat ? beat.scene.letter + beat.short : "");
      });
      while (inner) {
        const next: Node | null = inner.nextSibling;
        if (!isElement(inner) || !inner.classList.contains("wr-beat")) (par as Node).removeChild(inner);
        inner = next;
      }
      const leftovers = Array.from(par.children).filter(child => child.classList.contains("wr-beat") && !block.beats.some(row => row.id === child.getAttribute("data-id")));
      leftovers.forEach(child => child.remove());
    });
    while (cursor) {
      const next: Node | null = cursor.nextSibling;
      root.removeChild(cursor);
      cursor = next;
    }
    keptBeats.forEach(el => { if (el.isConnected) el.remove(); });
    keptHeads.forEach(el => { if (el.isConnected) el.remove(); });
    painting = false;
    beatMenu.repainted();
    // why: the base is what this pass showed, so it is read here; a later read could describe text nobody saw
  }

  function posFromDom(node: Node, offset: number): FlowPos | null {
    const el = elementOf(node);
    if (!el || !root.contains(el)) return null;
    const beat = el.closest<HTMLElement>(".wr-beat");
    if (beat) {
      const at = domToPos(beat, node, offset);
      return at === null ? null : beatPos(beat.getAttribute("data-id") as string, at);
    }
    const heading = el.closest<HTMLElement>(".wr-heading");
    if (heading) {
      const probe = document.createRange();
      probe.selectNodeContents(heading);
      probe.setEnd(node, offset);
      return headingPos(heading.getAttribute("data-scene") as string, probe.toString().length);
    }
    const holder = isElement(node) ? node : el;
    const child = holder.childNodes[isElement(node) ? offset : 0] as Node | undefined;
    if (child) return firstPosIn(child) ?? lastPosBefore(holder, isElement(node) ? offset : 0);
    return lastPosBefore(holder, holder.childNodes.length);
  }

  function firstPosIn(node: Node): FlowPos | null {
    if (!isElement(node)) return null;
    if (node.classList.contains("wr-heading")) return headingPos(node.getAttribute("data-scene") as string, 0);
    const beat = node.classList.contains("wr-beat") ? node : node.querySelector<HTMLElement>(".wr-beat");
    return beat ? beatPos(beat.getAttribute("data-id") as string, 0) : null;
  }

  function lastPosIn(node: Node): FlowPos | null {
    if (!isElement(node)) return null;
    if (node.classList.contains("wr-heading")) return headingPos(node.getAttribute("data-scene") as string, (node.textContent || "").length);
    const beats = node.classList.contains("wr-beat") ? [node] : Array.from(node.querySelectorAll<HTMLElement>(".wr-beat"));
    const beat = beats[beats.length - 1];
    if (!beat) return null;
    return beatPos(beat.getAttribute("data-id") as string, beatLength(beat.getAttribute("data-id") as string));
  }

  function beatLength(rowId: string): number {
    const row = ports.doc().rows.find(item => item.id === rowId);
    return row ? cellLength(cellOf(row)) : 0;
  }

  function lastPosBefore(holder: Node, index: number): FlowPos | null {
    for (let at = index - 1; at >= 0; at--) {
      const found = lastPosIn(holder.childNodes[at] as Node);
      if (found) return found;
    }
    return holder === root ? null : posFromDom(holder.parentNode as Node, Array.prototype.indexOf.call((holder.parentNode as Node).childNodes, holder));
  }

  function selection(allowStale = false): FlowRange | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.anchorNode || !sel.focusNode) return null;
    if (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null;
    const anchor = posFromDom(sel.anchorNode, sel.anchorOffset);
    const head = posFromDom(sel.focusNode, sel.focusOffset);
    const range = anchor && head ? { anchor, head } : null;
    if (range && !allowStale && !rangeExists(range)) {
      ports.heldSelection.forget();
      sel.removeAllRanges();
      return null;
    }
    return range;
  }

  function rangeExists(range: FlowRange): boolean {
    const doc = ports.doc();
    return [range.anchor, range.head].every(pos => pos.kind === "beat"
      ? doc.rows.some(row => row.id === pos.rowId)
      : flowOf(doc).some(block => block.kind === "heading" && block.scene.id === pos.sceneId));
  }

  function heldRange(): FlowRange | null {
    const range = ports.heldSelection.resolveFlow();
    if (range && (!rangeExists(range) || !rangeFits(range))) {
      ports.heldSelection.forget();
      return null;
    }
    return range;
  }

  function rangeFits(range: FlowRange): boolean {
    const doc = ports.doc();
    return [range.anchor, range.head].every(pos => {
      if (pos.offset < 0) return false;
      if (pos.kind === "beat") {
        const row = doc.rows.find(item => item.id === pos.rowId);
        return !!row && pos.offset <= cellLength(cellOf(row));
      }
      return flowOf(doc).some(block => block.kind === "heading" && block.scene.id === pos.sceneId && pos.offset <= block.scene.name.length);
    });
  }

  function domPoint(pos: FlowPos): { node: Node; offset: number } | null {
    if (pos.kind === "beat") {
      const el = beatEl(pos.rowId);
      if (!el) return null;
      const point = posToDom(el, pos.offset);
      return isText(point.node) && point.node.data[point.offset] === ZWSP ? { node: point.node, offset: point.offset + 1 } : point;
    }
    const el = headingEl(pos.sceneId);
    if (!el) return null;
    const text = el.firstChild;
    if (!isText(text)) return { node: el, offset: 0 };
    return { node: text, offset: Math.min(pos.offset, text.length) };
  }

  function applySelection(range: FlowRange, scroll?: boolean, placed?: () => void): void {
    const a = domPoint(range.anchor), h = domPoint(range.head);
    const sel = window.getSelection();
    if (!a || !h || !sel) return;
    ports.heldSelection.rememberFlow(epoch, range);
    root.focus({ preventScroll: true });
    sel.setBaseAndExtent(a.node, a.offset, h.node, h.offset);
    placed?.();
    noteSelection();
    if (scroll) {
      const target = elementOf(h.node);
      if (target) target.scrollIntoView({ block: "nearest" });
    }
  }

  function place(range: FlowRange, scroll?: boolean): void {
    applySelection(range, scroll, ports.selectionPlaced);
  }

  // why: the app paints from outside on undo, reloads and merges; a beat whose text changed gets a new DOM, so the
  // selection is carried across by model position. Composing text must never be repainted, so that waits.
  function remapForRepaint(range: FlowRange): FlowRange | null {
    const key = (pos: FlowPos) => pos.kind === "beat" ? "beat:" + pos.rowId : "heading:" + pos.sceneId;
    const shown = new Map(Array.from(root.querySelectorAll<HTMLElement>(".wr-beat, .wr-heading"), el =>
      [el.classList.contains("wr-beat") ? "beat:" + el.dataset.id : "heading:" + el.dataset.scene, el]));
    const doc = ports.doc();
    const current = new Map(flowOf(doc).flatMap(block => block.kind === "heading"
      ? [["heading:" + block.scene.id, block.scene.name.split("")]] as [string, readonly string[]][]
      : block.beats.map(row => ["beat:" + row.id, editorKeys(cellOf(row))] as [string, readonly string[]])));
    const world = { epoch, order: [...current.keys()], keys: (id: string) => current.get(id) ?? null };
    const order = [...shown.keys()];
    const shownKeys = (pos: FlowPos): readonly string[] | null => {
      const el = shown.get(key(pos));
      return el ? pos.kind === "beat" ? domKeys(el) : (el.textContent ?? "").split("") : null;
    };
    const resolve = (pos: FlowPos, inside: -1 | 0 | 1): FlowPos | null => {
      const id = key(pos), keys = shownKeys(pos);
      if (!keys) return null;
      if (inside === -1 && !pos.offset) return current.has(id) ? pos : null;
      const snapshot = takeSnapshot({ epoch, rowId: id, field: "audioText", anchor: pos.offset, head: pos.offset + inside,
        affinity: pos.offset > 0 ? "backward" : "forward" }, keys, order);
      const mapped = resolveSelection(snapshot, world);
      if (!mapped || snapshot.selection.anchor !== snapshot.selection.head && mapped.anchor === mapped.head) return null;
      return mapped.rowId.startsWith("beat:") ? beatPos(mapped.rowId.slice(5), mapped.anchor) : headingPos(mapped.rowId.slice(8), mapped.anchor);
    };
    if (!isCollapsed(range)) {
      const backward = (order.indexOf(key(range.anchor)) - order.indexOf(key(range.head)) || range.anchor.offset - range.head.offset) > 0;
      const anchor = resolve(range.anchor, backward ? -1 : 1), head = resolve(range.head, backward ? 1 : -1);
      if (anchor && head) return { anchor, head };
      if (rangeFits(range) && [range.anchor, range.head].every(pos => {
        const keys = shownKeys(pos);
        return !keys || keys.length === current.get(key(pos))?.length;
      })) return range;
    }
    // why: an end whose own letter is gone marks no words any more, and guessing would let the next key hit others
    const caret = resolve(range.head, 0);
    return caret && caretAt(caret);
  }

  function repaint(restore = false): void {
    if (restore) rendered = new WeakMap();
    if (composing || syncingComposition) { repaintOwed = true; return; }
    const selected = selection(true);
    const before = selected ? remapForRepaint(selected) : null;
    if (selected && !before) {
      ports.heldSelection.forget();
      window.getSelection()?.removeAllRanges();
    }
    if (before) ports.heldSelection.rememberFlow(epoch, before);
    const focused = document.activeElement === root;
    if (before && !focused) window.getSelection()?.removeAllRanges();
    paint();
    if (!before || !focused) return;
    const now = selection(), live = window.getSelection();
    const doc = ports.doc();
    // why: moving a kept beat can leave the browser's selection beside it, where no key can type
    const strayed = [live?.anchorNode, live?.focusNode].some(node => !node || !elementOf(node)?.closest(".wr-beat, .wr-heading"));
    // why: painting can preserve a browser-generated selection while Writer is still waiting for explicit placement
    if (!now || strayed || comparePos(doc, now.anchor, before.anchor) !== 0 || comparePos(doc, now.head, before.head) !== 0) applySelection(before);
    noteSelection();
  }

  function focusBack(): void {
    const first = ports.doc().rows[0];
    const target = heldRange() ?? (first ? caretAt(beatPos(first.id, 0)) : null);
    if (target) place(target, true);
    else root.focus({ preventScroll: true });
  }

  function apply(name: string, operation: (doc: FlowDoc) => FlowOutcome, before: FlowRange | null, focus = true,
    structure?: DocumentStructureIntent): FlowOutcome {
    const outcome = ports.commit(name, operation, before ?? selection(), structure);
    if (!outcome) return null;
    if ("refused" in outcome) { ports.notice(outcome.refused); return outcome; }
    if ("move" in outcome) { place(caretAt(outcome.move), true); return outcome; }
    paint();
    if (focus) place(outcome.selection, true);
    else ports.heldSelection.rememberFlow(epoch, outcome.selection);
    if (outcome.notice) ports.notice(outcome.notice, outcome.noticeTone);
    ports.changed();
    noteSelection();
    return outcome;
  }

  function join(lower: string | undefined, before: FlowRange | null): void {
    if (lower) apply("join", doc => joinWithPrevious(doc, lower, ports.flow), before, true, { kind: "join-beats", id: lower, selection: before });
  }

  function repairOrphans(edited?: HTMLElement | null): boolean {
    let found = false;
    const local = edited?.parentElement?.classList.contains("wr-par") ? edited : null;
    const isBeat = (node: Node | null): node is HTMLElement => isElement(node) && node.classList.contains("wr-beat");
    function repairChild(child: ChildNode): void {
      if (isBeat(child)) return;
      const text = (child.textContent || "").replace(ZWSP_ALL, "");
      found = true;
      if (text) {
        const previous = child.previousSibling;
        const next = child.nextSibling;
        const home = isBeat(previous) ? previous : isBeat(next) ? next : null;
        if (home) {
          home.insertAdjacentText(home === previous ? "beforeend" : "afterbegin", text);
          syncBeatEl(home);
        }
      }
      child.remove();
    }
    if (local) {
      let child = local.previousSibling;
      if (child && !isBeat(child)) {
        while (child.previousSibling && !isBeat(child.previousSibling)) child = child.previousSibling;
        while (child && child !== local) {
          const next: ChildNode | null = child.nextSibling;
          repairChild(child);
          child = next;
        }
      }
      child = local.nextSibling;
      while (child && !isBeat(child)) {
        const next: ChildNode | null = child.nextSibling;
        repairChild(child);
        child = next;
      }
    } else {
      root.querySelectorAll<HTMLElement>(":scope > .wr-par").forEach(par => {
        Array.from(par.childNodes).forEach(repairChild);
      });
      Array.from(root.childNodes).forEach(function (child) {
        if (isElement(child) && (child.classList.contains("wr-par") || child.classList.contains("wr-heading"))) return;
        const text = (child.textContent || "").replace(ZWSP_ALL, "");
        found = true;
        if (text) {
          const previous = child.previousSibling;
          const home = isElement(previous) ? (previous.classList.contains("wr-beat") ? previous : previous.querySelector<HTMLElement>(".wr-beat:last-child")) : null;
          if (home) {
            home.insertAdjacentText("beforeend", text);
            syncBeatEl(home);
          }
        }
        child.remove();
      });
    }
    (local ?? root).querySelectorAll<HTMLElement>(local ? ".wr-beat" : ".wr-beat .wr-beat").forEach(function (inner) {
      found = true;
      inner.replaceWith(...Array.from(inner.childNodes));
    });
    return found;
  }

  function syncBeatEl(el: HTMLElement, typed = false, leaving = false, insertion?: TextInsertion): void {
    if (ports.editingBlocked()) return;
    const rowId = el.getAttribute("data-id");
    if (!rowId) return;
    const stored = ports.storedHtml(el.innerHTML.replace(ZWSP_ALL, ""));
    const runs = ports.decode(stored);
    // why: leaving a beat with nothing typed stores nothing, even if its markup is not yet the model's form
    if (!leaving || !storesSameText(ports.doc().rows.find(row => row.id === rowId)?.audioText, runs, ports.flow.cells)) {
      ports.syncBeat(rowId, runs, insertion);
    }
    rendered.set(el, beatHtml(runs));
    const doc = ports.doc();
    const index = doc.rows.findIndex(row => row.id === rowId);
    const row = doc.rows[index];
    if (row) {
      decorate(el, row, el.getAttribute("data-num") || "");
      const nextEl = el.nextElementSibling as HTMLElement | null;
      const next = doc.rows[index + 1];
      if (nextEl && next) decorate(nextEl, next, nextEl.getAttribute("data-num") || "");
    }
    updatePendingHeading(rowId, el, typed);
  }

  function updatePendingHeading(rowId: string, el: HTMLElement, typed = false): void {
    const eligible = isPendingHeading(ports.doc(), rowId, ports.flow);
    if (typed && eligible) headingCandidates.add(rowId);
    const isPending = eligible && headingCandidates.has(rowId);
    el.classList.toggle("is-pending-heading", isPending);
    if (isPending) pendingHeading = rowId;
    else if (pendingHeading === rowId) pendingHeading = null;
  }

  function currentBeatRow(range: FlowRange): FlowRow | null {
    if (range.head.kind !== "beat") return null;
    const id = range.head.rowId;
    return ports.doc().rows.find(row => row.id === id) ?? null;
  }

  function maybeInlineMarkdown(): void {
    if (!ports.settings().markdown) return;
    const range = selection();
    if (!range || !isCollapsed(range) || range.head.kind !== "beat") return;
    const row = currentBeatRow(range);
    if (!row) return;
    const made = inlineMarkdown(ports.flow.cells(row.audioText), range.head.offset);
    if (!made) return;
    apply("inline-markdown", doc => {
      const live = doc.rows.find(item => item.id === row.id);
      const converted = live && inlineMarkdown(ports.flow.cells(live.audioText), range.head.offset);
      if (!converted) return null;
      const rows = doc.rows.map(item => item.id === row.id ? { ...item, audioText: toHtml(converted.cell) } : item);
      return { rows, sections: doc.sections as FlowEdit["sections"], removedComments: [], selection: caretAt(beatPos(row.id, converted.caret)) };
    }, range);
    pending = { pos: beatPos(row.id, made.caret), marks: withMark(typingMarks(made.cell, made.caret), made.mark, false) };
  }

  function typedInModel(text: string, at: number): void {
    const range = selection();
    if (range?.head.kind !== "beat") return;
    const beat = beatEl(range.head.rowId);
    if (beat) updatePendingHeading(range.head.rowId, beat, at < 2);
    if (/[*~]$/.test(text)) maybeInlineMarkdown();
  }

  let insertion: PendingInsertion | undefined;

  function onInput(event: Event): void {
    const take = insertion;
    insertion = undefined;
    if (painting) return;
    if (composing) {
      const target = elementOf(event.target as Node | null)?.closest<HTMLElement>(".wr-beat, .wr-heading")
        ?? elementOf(window.getSelection()?.focusNode ?? null)?.closest<HTMLElement>(".wr-beat, .wr-heading");
      if (target && root.contains(target)) compositionTargets.add(target);
      return;
    }
    const input = event as InputEvent;
    const sel = window.getSelection();
    const el = elementOf(sel?.anchorNode ?? null);
    const beat = el?.closest<HTMLElement>(".wr-beat") ?? null;
    const heading = el?.closest<HTMLElement>(".wr-heading") ?? null;
    const repaired = repairOrphans(beat);
    if (beat) {
      const correction = input.inputType === "insertReplacementText" && !input.isComposing;
      if (correction) ports.breakTyping();
      ports.beatInput?.(input, beat);
      const head = selection()?.head;
      const edit = !repaired && head?.kind === "beat" && head.rowId === beat.getAttribute("data-id")
        ? take?.(input, beat, head.offset) : undefined;
      syncBeatEl(beat, input.inputType === "insertText" && (head?.offset ?? 2) - (input.data?.length ?? 0) < 2, false, edit);
      if (correction) ports.breakTyping();
      if (input.inputType === "insertText" && input.data && /[*~]$/.test(input.data)) maybeInlineMarkdown();
    } else if (heading) {
      const id = heading.getAttribute("data-scene") as string;
      const name = (heading.textContent || "").replace(ZWSP_ALL, "");
      const pos = selection()?.head ?? headingPos(id, name.length);
      if (name.trim()) {
        emptyHeadings.delete(id);
        apply("rename-scene", doc => renameHeading(doc, id, name, pos.offset), null);
      } else {
        emptyHeadings.set(id, name);
      }
    }
    if (repaired) paint();
    ports.changed();
    noteSelection();
  }

  function range0(event: InputEvent): FlowRange | null {
    const targets = event.getTargetRanges();
    const target = targets[0];
    if (!target) return null;
    const anchor = posFromDom(target.startContainer, target.startOffset);
    const head = posFromDom(target.endContainer, target.endOffset);
    return anchor && head ? { anchor, head } : null;
  }

  function coversWholeBeat(range: FlowRange): boolean {
    if (!withinOneBeat(range) || range.anchor.kind !== "beat") return false;
    const { from, to } = orderedRange(ports.doc(), range);
    return from.offset === 0 && to.offset >= beatLength(range.anchor.rowId);
  }

  function resolveInBeat(range: FlowRange): FlowRange {
    const doc = ports.doc();
    const { from, to } = orderedRange(doc, range);
    if (from.kind === "beat" && to.kind === "beat" && from.rowId !== to.rowId && to.offset === 0) {
      const index = doc.rows.findIndex(row => row.id === (to as { rowId: string }).rowId);
      const prev = doc.rows[index - 1];
      const header = flowOf(doc).some(block => block.kind === "heading" && block.scene.firstSceneId === to.rowId);
      if (prev && prev.id === from.rowId && !header) return { anchor: from, head: beatPos(prev.id, beatLength(prev.id)) };
    }
    return { anchor: from, head: to };
  }

  function onlyBoundary(range: FlowRange): boolean {
    const doc = ports.doc();
    const { from, to } = orderedRange(doc, range);
    if (to.offset !== 0) return false;
    const positions = flowOf(doc).flatMap(block => block.kind === "heading"
      ? [{ pos: headingPos(block.scene.id, 0), length: block.scene.name.length }]
      : block.beats.map(row => ({ pos: beatPos(row.id, 0), length: cellLength(cellOf(row)) })));
    const index = positions.findIndex(item => comparePos(doc, item.pos, { ...from, offset: 0 }) === 0);
    const start = positions[index], next = positions[index + 1];
    return !!start && !!next && from.offset === start.length && comparePos(doc, next.pos, to) === 0;
  }

  function onBeforeInput(event: Event): void {
    insertion = undefined;
    if (event.defaultPrevented) return;
    const input = event as InputEvent;
    if (composing) return;
    const type = input.inputType;
    if (type === "historyUndo" || type === "historyRedo") {
      event.preventDefault();
      ports.undo(type === "historyUndo" ? "undo" : "redo");
      return;
    }
    if (type.startsWith("format")) {
      event.preventDefault();
      const mark = INPUT_MARKS[type];
      if (mark) format(mark, range0(input));
      return;
    }
    if (type === "insertFromPaste" || type === "insertFromDrop" || type === "deleteByCut" || type === "deleteByDrag") {
      event.preventDefault();
      return;
    }
    if (type !== "insertParagraph" && type !== "insertLineBreak" && type !== "insertText" &&
        type !== "insertReplacementText" && !type.startsWith("delete")) return;
    const range = selectionForEdit();
    if (!range) return;
    if (type === "insertParagraph" || type === "insertLineBreak") {
      event.preventDefault();
      const target = range0(input) ?? range;
      if (type === "insertParagraph" && isCollapsed(target) && target.head.kind === "heading" && emptyHeadings.has(target.head.sceneId)) {
        removeEmptyHeading(target.head.sceneId, range, "below");
        return;
      }
      apply(type === "insertLineBreak" ? "line-break" : "enter", doc => type === "insertLineBreak"
        ? lineBreakAt(doc, target, ports.flow)
        : isCollapsed(target) && target.head.kind === "heading"
          ? enterInHeading(doc, target.head, ports.flow)
          : isCollapsed(target) && target.head.kind === "beat" && pendingHeading === target.head.rowId
            ? finalizeHeading(doc, target.head.rowId, target.head.offset, null, ports.flow)
          : enterAt(doc, target, ports.flow), range);
      return;
    }
    if (type === "insertText" || type === "insertReplacementText") {
      const data = input.data ?? input.dataTransfer?.getData("text/plain") ?? "";
      const target = range0(input) ?? range;
      if (type === "insertText" && data && isCollapsed(range) && isCollapsed(target) &&
          range.head.kind === "beat" && comparePos(ports.doc(), range.head, target.head) !== 0 &&
          ports.settings().gapTyping === "here") {
        const row = currentBeatRow(range);
        const beat = beatEl(range.head.rowId);
        if (row && beat) {
          event.preventDefault();
          const marks = pending && comparePos(ports.doc(), pending.pos, range.head) === 0
            ? pending.marks : typingMarks(cellOf(row), range.head.offset);
          const made = typeWithMarks(ports.doc(), range.head, data, marks, ports.flow);
          const updated = made && "rows" in made ? made.rows.find(item => item.id === row.id) : null;
          if (updated && made && "rows" in made) {
            beat.innerHTML = beatHtml(ports.flow.cells(updated.audioText));
            place(made.selection);
            ports.beatInput?.(input, beat);
            syncBeatEl(beat, range.head.offset < 2);
            typedInModel(data, range.head.offset);
            ports.changed();
            noteSelection();
          }
          pending = null;
          return;
        }
      }
      if (pending && type === "insertText" && isCollapsed(target) && isCollapsed(range) &&
          comparePos(ports.doc(), pending.pos, target.head) === 0 && comparePos(ports.doc(), pending.pos, range.head) === 0 && input.data) {
        event.preventDefault();
        const marks = pending.marks;
        apply("type", doc => typeWithMarks(doc, range.head, input.data ?? "", marks, ports.flow), range);
        pending = null;
        typedInModel(input.data, range.head.offset);
        return;
      }
      pending = null;
      if (isCollapsed(target) && withinOneBeat(range) && range.head.kind === "beat" && data) {
        const beat = beatEl(range.head.rowId);
        if (beat && ports.typeAtBeatEdge?.(beat, data)) {
          event.preventDefault();
          syncBeatEl(beat);
          ports.changed();
          return;
        }
        if (beat && isCollapsed(range)) insertion = beginInsertion(input, beat, "audioText", ports.insertionSession, range.head.offset);
      }
      if (!isCollapsed(target) && !withinOneBeat(target)) {
        event.preventDefault();
        apply("replace-selection", doc => replaceRange(doc, target, data ? [{ text: data, marks: acrossBeatsMarks(target, doc) }] : [], ports.flow, true), range);
        return;
      }
      if (ports.settings().gapTyping === "before" && isCollapsed(range) && range.head.kind === "beat" && range.head.offset === 0 && beatLength(range.head.rowId)) {
        const redirect = caretBeforeTick(range.head.rowId);
        if (redirect) {
          event.preventDefault();
          apply("type", doc => {
            const row = doc.rows.find(item => item.id === redirect.rowId);
            return row ? typeWithMarks(doc, beatPos(redirect.rowId, redirect.offset), input.data ?? "", typingMarks(cellOf(row), redirect.offset), ports.flow) : null;
          }, null);
          return;
        }
      }
      return;
    }
    const backward = type.endsWith("Backward") || type === "deleteContentBackward";
    const target = range0(input);
    const effective = target && !isCollapsed(target) ? target : range;
    const resolved = isCollapsed(range) ? resolveInBeat(effective) : effective;
    const atBoundary = isCollapsed(resolved) || onlyBoundary(effective);
    if (atBoundary && isCollapsed(range) && type === "deleteContentBackward" && range.head.offset === 0) {
      event.preventDefault();
      if (range.head.kind === "heading" && emptyHeadings.has(range.head.sceneId)) {
        removeEmptyHeading(range.head.sceneId, range, "above");
        return;
      }
      apply("backspace", doc => backspaceAt(doc, range.head, ports.flow, { tick: ports.settings().tick }), range);
      return;
    }
    if (atBoundary && isCollapsed(range) && type === "deleteContentForward") {
      const pos = range.head;
      const atEnd = pos.kind === "beat" ? pos.offset >= beatLength(pos.rowId) : (headingEl(pos.sceneId)?.textContent || "").length <= pos.offset;
      if (atEnd) {
        event.preventDefault();
        apply("delete", doc => deleteForwardAt(doc, pos, ports.flow), range);
        return;
      }
    }
    if (isCollapsed(effective)) {
      if (backward && effective.head.offset === 0) {
        event.preventDefault();
        if (effective.head.kind === "heading" && emptyHeadings.has(effective.head.sceneId)) {
          removeEmptyHeading(effective.head.sceneId, range, "above");
          return;
        }
        apply("backspace", doc => backspaceAt(doc, effective.head, ports.flow, { tick: ports.settings().tick }), range);
      }
      return;
    }
    const isHeadingOnly = resolved.anchor.kind === "heading" && resolved.head.kind === "heading" && resolved.anchor.sceneId === resolved.head.sceneId;
    if (isHeadingOnly) {
      return;
    }
    if (isCollapsed(resolved)) {
      event.preventDefault();
      apply(backward ? "backspace" : "delete", doc => backward
        ? backspaceAt(doc, range.head, ports.flow, { tick: ports.settings().tick })
        : deleteForwardAt(doc, range.head, ports.flow), range);
      return;
    }
    // why: native edits stay in the caret's beat; Chromium can aim a word delete at the next or previous beat
    const elsewhere = resolved.anchor.kind === "beat" && (range.head.kind !== "beat" || resolved.anchor.rowId !== range.head.rowId);
    if (!withinOneBeat(resolved) || coversWholeBeat(resolved) || elsewhere) {
      event.preventDefault();
      apply("delete-selection", doc => replaceRange(doc, resolved, [], ports.flow), range);
    }
  }

  function acrossBeatsMarks(range: FlowRange, doc: FlowDoc): Marks {
    const { from } = orderedRange(doc, range);
    if (from.kind !== "beat") return {};
    const row = doc.rows.find(item => item.id === from.rowId);
    const marks = row ? typingMarks(cellOf(row), from.offset) : {};
    delete marks.href;
    return marks;
  }

  function caretBeforeTick(rowId: string): { rowId: string; offset: number } | null {
    const doc = ports.doc();
    const el = beatEl(rowId);
    const prevEl = el?.previousElementSibling as HTMLElement | null;
    if (!prevEl || !prevEl.classList.contains("wr-beat") || prevEl.classList.contains("is-empty")) return null;
    const index = doc.rows.findIndex(row => row.id === rowId);
    const prev = doc.rows[index - 1];
    return prev ? { rowId: prev.id, offset: cellLength(cellOf(prev)) } : null;
  }

  function onEnter(event: KeyboardEvent, range: FlowRange): void {
    event.preventDefault();
    if (event.altKey) return;
    if (range.head.kind === "beat") {
      const beat = beatEl(range.head.rowId);
      if (beat) syncBeatEl(beat);
    }
    if (event.shiftKey && !(event.ctrlKey || event.metaKey)) {
      apply("line-break", doc => lineBreakAt(doc, range, ports.flow), range);
      return;
    }
    if (isCollapsed(range) && range.head.kind === "heading" && emptyHeadings.has(range.head.sceneId)) {
      removeEmptyHeading(range.head.sceneId, range, "below");
      return;
    }
    if (!isCollapsed(range) && ports.settings().enter === "double") {
      apply("enter", doc => enterAt(doc, range, ports.flow), range);
      return;
    }
    let caret = range;
    if (!isCollapsed(range)) {
      const cleared = apply("delete-selection", doc => replaceRange(doc, range, [], ports.flow), range);
      if (!cleared || !("selection" in cleared)) return;
      caret = cleared.selection;
    }
    const pos = caret.head;
    if (pos.kind === "heading") {
      apply("enter-heading", doc => enterInHeading(doc, pos, ports.flow), caret);
      return;
    }
    if (pendingHeading && pendingHeading === pos.rowId) {
      const row = pos.rowId;
      pendingHeading = null;
      apply("make-heading", doc => finalizeHeading(doc, row, pos.offset, null, ports.flow), caret);
      return;
    }
    if (ports.settings().enter === "double") {
      apply("enter", doc => enterAt(doc, caret, ports.flow), caret);
      return;
    }
    apply("start-paragraph", doc => startParagraph(doc, pos, ports.flow), caret);
  }

  function format(mark: MarkName, target?: FlowRange | null): void {
    let before = selection() ?? heldRange();
    if (before && !rangeFits(before)) {
      ports.heldSelection.forget();
      window.getSelection()?.removeAllRanges();
      return;
    }
    let range = target ?? before;
    if (!range) return;
    if (target && before) {
      const doc = ports.doc();
      const selected = orderedRange(doc, before);
      const intended = orderedRange(doc, target);
      if (comparePos(doc, selected.from, intended.from) === 0 && comparePos(doc, selected.to, intended.to) === 0) range = before;
    }
    place(range);
    if (isCollapsed(range)) {
      if (range.head.kind !== "beat") return;
      const row = currentBeatRow(range);
      if (!row) return;
      const base = pending && comparePos(ports.doc(), pending.pos, range.head) === 0 ? pending.marks : typingMarks(cellOf(row), range.head.offset);
      pending = { pos: range.head, marks: withMark(base, mark, !base[mark]) };
      ports.selectionMoved(range);
      return;
    }
    if (leavePendingHeading(false, range)) {
      range = selection();
      if (!range) return;
      before = range;
    }
    const selected = range;
    apply("format", doc => setMarkAcross(doc, selected, mark, ports.flow), before);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (composing) return;
    const key = event.key;
    const selected = selection();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && !event.altKey && (key === "z" || key === "Z")) {
      event.preventDefault();
      ports.undo(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (ctrl && !event.altKey && (key === "y" || key === "Y")) {
      event.preventDefault();
      ports.undo("redo");
      return;
    }
    if (ctrl && !event.altKey && (key === "f" || key === "F")) {
      event.preventDefault();
      ports.openFind();
      return;
    }
    const edits = key === "Enter" && !event.altKey ||
      event.altKey && (key === "Backspace" || !ctrl && (key === "ArrowUp" || key === "ArrowDown"));
    const range = edits ? selectionForEdit(selected) : selected;
    if (!range) return;
    if (event.altKey && !ctrl && (key === "ArrowUp" || key === "ArrowDown") && range.head.kind === "beat") {
      event.preventDefault();
      const beat = beatEl(range.head.rowId);
      if (beat) syncBeatEl(beat);
      ports.moveBeat(range, key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (withinOneBeat(range) && range.head.kind === "beat") {
      const beat = beatEl(range.head.rowId);
      if (beat && ports.beatKeydown?.(event, beat)) {
        syncBeatEl(beat);
        ports.changed();
        return;
      }
    }
    if (key === "Enter") { onEnter(event, range); return; }
    if ((key === "ArrowRight" || key === "ArrowLeft") && !ctrl && !event.shiftKey && !event.altKey && isCollapsed(range) && range.head.kind === "beat" && !beatLength(range.head.rowId)) {
      // why: an empty beat's caret spot has two sides but looks like one, so a native press seems to do nothing
      const step = stepFrom(ports.doc(), range.head.rowId, key === "ArrowRight", ports.flow);
      if (step) {
        event.preventDefault();
        place(caretAt(step), true);
      }
      return;
    }
    if (event.altKey && key === "Backspace") {
      event.preventDefault();
      if (range.head.kind !== "beat") return;
      const id = range.head.rowId, rows = ports.doc().rows, index = rows.findIndex(row => row.id === id);
      const next = index < 0 ? undefined : rows[index + 1];
      join(range.head.offset === 0 || !next ? rows[index]?.id : next.id, range);
      return;
    }
    if (ctrl && !event.altKey && !event.shiftKey) {
      const mark: MarkName | null = key === "b" || key === "B" ? "b" : key === "i" || key === "I" ? "i" : key === "u" || key === "U" ? "u" : null;
      if (mark) {
        event.preventDefault();
        format(mark);
      }
    }
  }

  function onCopy(event: ClipboardEvent): void {
    const range = selection();
    if (!range || isCollapsed(range) || !event.clipboardData) return;
    event.preventDefault();
    if (ports.clipboard) ports.clipboard.copy(range, event.clipboardData, false);
    else event.clipboardData.setData("text/plain", logicalText(ports.doc(), range, ports.flow));
  }

  function onCut(event: ClipboardEvent): void {
    const selected = selection();
    if (!selected || isCollapsed(selected) || !event.clipboardData) return;
    const range = selectionForEdit(selected);
    if (!range) return;
    event.preventDefault();
    if (ports.clipboard) ports.clipboard.copy(range, event.clipboardData, true);
    else event.clipboardData.setData("text/plain", logicalText(ports.doc(), range, ports.flow));
    apply("cut", doc => replaceRange(doc, range, [], ports.flow), range);
  }

  function onPaste(event: ClipboardEvent): void {
    event.preventDefault();
    if (!event.clipboardData) return;
    const values = new Map(Array.from(event.clipboardData.types, type => [type, event.clipboardData?.getData(type) ?? ""]));
    const data = { getData: (type: string) => values.get(type) ?? "" };
    if (composing) { queuedPastes.push(data); return; }
    pasteData(data);
  }

  function pasteData(data: Pick<DataTransfer, "getData">): void {
    const range = selectionForEdit();
    const text = data.getData("text/plain");
    if (!range) return;
    const { from } = orderedRange(ports.doc(), range);
    if (from.kind === "beat" && from.offset < 2) {
      headingCandidates.delete(from.rowId);
      if (pendingHeading === from.rowId) pendingHeading = null;
    }
    const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n+/);
    const empty = from.kind === "heading" && isCollapsed(range) ? emptyHeadings.get(from.sceneId) : undefined;
    let target = range;
    if (from.kind === "heading" && empty !== undefined) {
      const block = flowOf(ports.doc()).find(item => item.kind === "heading" && item.scene.id === from.sceneId);
      if (block?.kind !== "heading") return;
      target = { anchor: headingPos(from.sceneId, 0), head: headingPos(from.sceneId, block.scene.name.length) };
      emptyHeadings.delete(from.sceneId);
    }
    const result = apply("paste", doc => {
      const structural = ports.clipboard?.paste(target, data);
      if (structural !== undefined) return structural;
      return cleanText(text) ? pasteText(doc, target, paragraphs, ports.flow) : null;
    }, range);
    if (from.kind === "heading" && empty !== undefined && (!result || !("selection" in result))) emptyHeadings.set(from.sceneId, empty);
  }

  function noteSelection(): void {
    const range = selection();
    if (range) ports.heldSelection.rememberFlow(epoch, range);
    const head = range?.head;
    if (head?.kind === "beat" && headingCandidates.has(head.rowId) && isPendingHeading(ports.doc(), head.rowId, ports.flow)) {
      const row = ports.doc().rows.find(item => item.id === head.rowId);
      const lineEnd = row ? projection(cellOf(row)).indexOf("\n") : -1;
      const el = elementOf(window.getSelection()?.focusNode ?? null)?.closest(".wr-beat");
      if (el?.getAttribute("data-id") === head.rowId) headingLineEnds.set(el, lineEnd);
      if (lineEnd === -1 || head.offset <= lineEnd) pendingHeading = head.rowId;
    }
    const currentBeat = head && head.kind === "beat" ? head.rowId : null;
    if (range && document.activeElement === root && !composing) transitionBeat(currentBeat);
    if (pending && (!range || !isCollapsed(range) || comparePos(ports.doc(), pending.pos, range.head) !== 0)) pending = null;
    ports.beatSelection?.(currentBeat && document.activeElement === root && !composing ? beatEl(currentBeat) : null);
    ports.selectionMoved(range);
  }

  function transitionBeat(next: string | null): void {
    if (lastBeat === next) return;
    const previous = lastBeat;
    lastBeat = next;
    if (previous) {
      const beat = beatEl(previous);
      if (beat) {
        beat.classList.remove("is-current");
        const before = selection();
        ports.leaveBeat?.(beat);
        syncBeatEl(beat, false, true);
        if (before && document.activeElement === root) {
          const after = selection();
          if (!after || comparePos(ports.doc(), before.anchor, after.anchor) !== 0 ||
              comparePos(ports.doc(), before.head, after.head) !== 0) applySelection(before);
        }
      }
    }
    if (next) beatEl(next)?.classList.add("is-current");
  }

  function onHostBlur(event: Event): void {
    const next = (event as FocusEvent).relatedTarget;
    if (!next || next === document.body || composing) return;
    transitionBeat(null);
    leavePendingHeading(true);
    leaveEmptyHeadings(true);
    ports.beatSelection?.(null);
  }

  function removeEmptyHeading(id: string, range: FlowRange | null, landing: "above" | "below" | "keep"): void {
    emptyHeadings.delete(id);
    const before = caretAt(headingPos(id, 0));
    apply("remove-empty-heading", doc => emptyHeadingEdit(doc, id, range, landing, ports.flow), before, document.activeElement === root);
  }

  function leaveEmptyHeadings(force = false): void {
    if (composing || mouseDown) return;
    const range = selection();
    if (!force && !range) return;
    for (const [id] of emptyHeadings) {
      if (!force && range?.head.kind === "heading" && range.head.sceneId === id) continue;
      removeEmptyHeading(id, range, "keep");
    }
  }

  function selectionForEdit(range = selection()): FlowRange | null {
    // why: the browser can deliver selectionchange after the edit that followed it.
    return range && leavePendingHeading(false, range) ? selection() : range;
  }

  function leavePendingHeading(force = false, current?: FlowRange): boolean {
    if (!pendingHeading || mouseDown || composing) return false;
    const range = current ?? selection() ?? heldRange();
    if (!force) {
      if (!range || document.activeElement !== root) return false;
      const at = range.head;
      const beat = elementOf(window.getSelection()?.focusNode ?? null)?.closest(".wr-beat");
      const first = beat?.parentElement?.firstElementChild;
      if (at.kind === "beat" && beat?.getAttribute("data-id") === at.rowId && first?.getAttribute("data-id") === pendingHeading) {
        const lineEnd = headingLineEnds.get(first);
        if (lineEnd !== undefined && (lineEnd === -1 || at.rowId === pendingHeading && at.offset <= lineEnd)) return false;
      }
      const block = flowOf(ports.doc()).find(item => item.kind === "paragraph" && item.beats.some(row => row.id === pendingHeading));
      if (block?.kind === "paragraph" && at.kind === "beat" && block.beats.some(row => row.id === at.rowId)) {
        const candidate = block.beats.find(row => row.id === pendingHeading);
        const lineEnd = candidate ? projection(cellOf(candidate)).indexOf("\n") : -1;
        if (lineEnd === -1 || (at.rowId === pendingHeading && at.offset <= lineEnd)) return false;
      }
    }
    const row = pendingHeading;
    pendingHeading = null;
    const outcome = apply("make-heading", doc => finalizeHeading(doc, row, null, range, ports.flow), range, document.activeElement === root);
    return !!outcome && "rows" in outcome;
  }

  function prepareVisual(range: FlowRange): FlowRange | null {
    if (!pendingHeading || composing || !withinOneBeat(range) || range.head.kind !== "beat") return range;
    const row = pendingHeading;
    const target = range.head;
    pendingHeading = null;
    const outcome = apply("make-heading", doc => {
      const result = finalizeHeading(doc, row, null, range, ports.flow);
      if (!result || !("selection" in result)) return result;
      if (result.rows.some(beat => beat.id === target.rowId)) {
        const selected = result.selection;
        return withinOneBeat(selected) && selected.head.kind === "beat" && selected.head.rowId === target.rowId
          ? result : { ...result, selection: caretAt(beatPos(target.rowId, 0)) };
      }
      const oldScenes = new Set(flowOf(doc).flatMap(block => block.kind === "heading" ? [block.scene.id] : []));
      const heading = result.sections?.find(scene => !oldScenes.has(scene.id));
      return heading ? { ...result, selection: caretAt(headingPos(heading.id, Math.min(heading.name.length, Math.max(0, target.offset - 2)))) } : result;
    }, range);
    if (!ports.doc().rows.some(beat => beat.id === target.rowId)) return null;
    return outcome && "selection" in outcome ? outcome.selection : range;
  }

  function onSelectionChange(): void {
    if (painting) return;
    noteSelection();
    leavePendingHeading();
    if (document.activeElement === root) leaveEmptyHeadings();
  }

  function onCompositionStart(): void {
    insertion = undefined;
    leavePendingHeading();
    composing = true;
  }

  function onCompositionEnd(): void {
    composing = false;
    syncComposition();
    ports.changed();
    if (repaintOwed) repaint();
    for (const data of queuedPastes.splice(0)) pasteData(data);
  }

  function syncComposition(): void {
    if (composing || syncingComposition) return;
    syncingComposition = true;
    try {
      const at = selection()?.head;
      const targets = Array.from(compositionTargets).filter(el => root.contains(el));
      const headings = targets.filter(el => el.classList.contains("wr-heading")).map(el => ({
        id: el.getAttribute("data-scene") as string, name: (el.textContent ?? "").replace(ZWSP_ALL, "")
      }));
      repairOrphans();
      for (const el of targets) {
        if (el.classList.contains("wr-beat") && root.contains(el)) syncBeatEl(el, true);
      }
      for (const { id, name } of headings) {
        if (!name.trim()) { emptyHeadings.set(id, name); continue; }
        emptyHeadings.delete(id);
        const offset = at?.kind === "heading" && at.sceneId === id ? at.offset : name.length;
        apply("rename-scene", doc => renameHeading(doc, id, name, offset), null);
      }
      compositionTargets.clear();
    } finally {
      syncingComposition = false;
    }
  }

  function finish(): FlowRange | null {
    const at = selection() ?? heldRange();
    composing = false;
    syncComposition();
    for (const data of queuedPastes.splice(0)) pasteData(data);
    transitionBeat(null);
    leavePendingHeading(true);
    leaveEmptyHeadings(true);
    return at && rangeExists(at) ? at : heldRange();
  }

  function onMouseDown(event: Event): void {
    if (!composing && beatMenu.openAtTick(event as MouseEvent)) return;
    const press = event as MouseEvent;
    mouseDown = true;
    clicks = press.detail;
    // why: the browser clears a selection that is clicked again, and only after mouseup, too late to select the tag there
    if (press.button === 0 && !press.shiftKey && clicks < 3 && selectClickedTag(press.target as Element)) press.preventDefault();
  }

  // why: a triple-click ends at the next paragraph's start, and deleting that would pull the next paragraph up
  function trimTripleClick(): void {
    const range = selection();
    if (!range || isCollapsed(range)) return;
    const doc = ports.doc();
    const { from } = orderedRange(doc, range);
    if (from.kind !== "beat") return;
    const block = flowOf(doc).find(item => item.kind === "paragraph" && item.beats.some(row => row.id === from.rowId));
    if (!block || block.kind !== "paragraph") return;
    const last = block.beats[block.beats.length - 1] as FlowRow;
    place({ anchor: beatPos((block.beats[0] as FlowRow).id, 0), head: beatPos(last.id, beatLength(last.id)) });
  }

  // why: the caret a click leaves inside a locked tag takes no key, so the click selects the tag as it does in Split
  function selectClickedTag(pressed: Element | null = null): boolean {
    const sel = window.getSelection();
    const tag = protectedTagAt(pressed ?? elementOf(sel?.focusNode ?? null));
    if (composing || !tag?.parentNode || !root.contains(tag)) return false;
    if (pressed ? !sel || sel.isCollapsed || !sel.containsNode(tag, true) : !tag.contains(sel?.anchorNode ?? null)) return false;
    const index = Array.prototype.indexOf.call(tag.parentNode.childNodes, tag) as number;
    const anchor = posFromDom(tag.parentNode, index), head = posFromDom(tag.parentNode, index + 1);
    if (!anchor || !head) return false;
    place({ anchor, head });
    return true;
  }

  function onMouseUp(): void {
    if (mouseDown) selectClickedTag();
    mouseDown = false;
    if (clicks === 3) trimTripleClick();
    clicks = 0;
    leavePendingHeading();
    if (document.activeElement === root) leaveEmptyHeadings();
  }

  function toOwnBeat(range: FlowRange): string | null {
    if (isCollapsed(range)) return range.head.kind === "beat" ? range.head.rowId : null;
    if (!withinOneBeat(range) || range.head.kind !== "beat") return null;
    const outcome = apply("own-beat", doc => selectionToOwnBeat(doc, range, ports.flow), range);
    return outcome && "selection" in outcome && outcome.selection.head.kind === "beat" ? outcome.selection.head.rowId : range.head.rowId;
  }

  function domRange(range: FlowRange): Range | null {
    const { from, to } = orderedRange(ports.doc(), range);
    const start = domPoint(from), end = domPoint(to);
    if (!start || !end) return null;
    const made = document.createRange();
    made.setStart(start.node, start.offset);
    made.setEnd(end.node, end.offset);
    return made;
  }

  function domCheck(): string[] {
    const problems: string[] = [];
    if (composing) return problems;
    ports.doc().rows.forEach(function (row) {
      const el = beatEl(row.id);
      if (!el) { problems.push("beat " + row.id + " has no element"); return; }
      const stored = ports.storedHtml(el.innerHTML.replace(ZWSP_ALL, ""));
      const shown = projection(ports.decode(stored));
      const held = projection(cellOf(row));
      if (shown !== held) problems.push("beat " + row.id + " shows " + JSON.stringify(shown) + " but holds " + JSON.stringify(held));
    });
    root.querySelectorAll(":scope > .wr-par > :not(.wr-beat)").forEach(() => problems.push("stray element in a paragraph"));
    root.querySelectorAll(":scope > .wr-par").forEach(par => {
      par.childNodes.forEach(node => { if (isText(node) && node.data.replace(ZWSP_ALL, "")) problems.push("stray text in a paragraph: " + node.data); });
    });
    return problems;
  }

  const listeners: [EventTarget, string, EventListener][] = [
    [root, "beforeinput", onBeforeInput],
    [root, "input", onInput],
    [root, "keydown", onKeydown as EventListener],
    ...ports.clipboard ? [] : [
      [root, "copy", onCopy as EventListener] as [EventTarget, string, EventListener],
      [root, "cut", onCut as EventListener] as [EventTarget, string, EventListener],
      [root, "paste", onPaste as EventListener] as [EventTarget, string, EventListener]
    ],
    [root, "compositionstart", onCompositionStart],
    [root, "compositionend", onCompositionEnd],
    [root, "mousedown", onMouseDown],
    [root, "focusout", onHostBlur],
    [window, "mouseup", onMouseUp]
  ];
  const selectionChanged = onSelectionChange;
  const setSelectionListener = (active: boolean): void => {
    if (active) document.addEventListener("selectionchange", selectionChanged);
    else document.removeEventListener("selectionchange", selectionChanged);
  };
  listeners.forEach(([target, name, handler]) => target.addEventListener(name, handler));
  setSelectionListener(true);
  const stopClipboard = ports.clipboard?.mount({ copy: onCopy, cut: onCut, paste: onPaste });

  return {
    finish,
    paint,
    repaint,
    refreshBeat: rowId => {
      if (composing || syncingComposition) { repaintOwed = true; return; }
      const el = beatEl(rowId);
      const row = ports.doc().rows.find(beat => beat.id === rowId);
      if (el && row) decorate(el, row, el.getAttribute("data-num") ?? "");
    },
    canKeepShownBeat: (rowId: string, el: HTMLElement, row: FlowRow): boolean => {
      if (composing || syncingComposition || repaintOwed) return false;
      if (!root.contains(el) || !el.classList.contains("wr-beat") || el.getAttribute("data-id") !== rowId) return false;
      const runs = cellOf(row);
      const text = projection(runs);
      if (!text || el.classList.contains("is-empty")) return false;
      if (text.startsWith(HEADING_MARKER) || el.classList.contains("is-pending-heading")) return false;
      const before = textBefore(el);
      const noGap = before === null || /\s$/.test(before) || /^\s/.test(text);
      if (el.classList.contains("no-gap") !== noGap) return false;
      return el.innerHTML.replace(ZWSP_ALL, "") === beatHtml(runs).replace(ZWSP_ALL, "");
    },
    markShownBeat: (rowId: string, el: HTMLElement, row: FlowRow): void => {
      rendered.set(el, beatHtml(cellOf(row)));
      const rows = ports.doc().rows;
      for (let next = el.nextElementSibling; next instanceof HTMLElement && next.classList.contains("wr-beat"); next = next.nextElementSibling) {
        const nextId = next.getAttribute("data-id");
        const nextRow = nextId ? rows.find(beat => beat.id === nextId) : undefined;
        if (nextRow) decorate(next, nextRow, next.getAttribute("data-num") ?? "");
        if ((next.textContent || "").replace(ZWSP_ALL, "")) break;
      }
      if (headingCandidates.has(rowId)) headingLineEnds.set(el, projection(cellOf(row)).indexOf("\n"));
      syncSpots(el, !el.classList.contains("no-gap"), false);
    },
    focusBack,
    inputTarget(event) {
      const target = range0(event);
      if (!target || isCollapsed(target)) return null;
      if (event.inputType.startsWith("delete") && withinOneBeat(target)) {
        const caret = selection();
        if (!caret || !isCollapsed(caret) || caret.head.kind !== "beat" || target.head.kind !== "beat" || caret.head.rowId === target.head.rowId) return null;
      }
      return rangeFits(target) && !onlyBoundary(target) ? target : null;
    },
    selection: () => selection() ?? heldRange(),
    place,
    restoreAfterReplay: range => {
      pendingHeading = null;
      if (emptyHeadings.size || heldHeadings.size) {
        emptyHeadings.clear();
        heldHeadings.clear();
        paint();
      }
      place(range, true);
    },
    prepareVisual,
    format,
    pendingMarks: () => pending ? pending.marks : null,
    takeTypingMarks: (beat, offset) => {
      const held = pending;
      pending = null;
      return held?.pos.kind === "beat" && held.pos.rowId === beat && held.pos.offset === offset ? held.marks : null;
    },
    holdEmptyHeading: (id, name) => {
      if (name === null) heldHeadings.delete(id);
      else heldHeadings.set(id, name);
    },
    heldEmptyHeadings: () => heldHeadings,
    apply,
    toOwnBeat,
    domRange,
    domCheck,
    setSelectionListener,
    dispose: () => {
      stopClipboard?.();
      beatMenu.dispose();
      if (ports.lifetime.epoch() === epoch) ports.heldSelection.forget();
      compositionTargets.clear();
      queuedPastes.length = 0;
      listeners.forEach(([target, name, handler]) => target.removeEventListener(name, handler));
      setSelectionListener(false);
    }
  };
}
