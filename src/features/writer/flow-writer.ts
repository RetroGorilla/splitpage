import type { TextInsertion } from "../../application/session/ports.ts";
import { standaloneFlowCommand } from "../../application/commands/flow.ts";
import type { UndoDirection } from "../../application/editing/undo/undo.ts";
import type { Command, CommandOutcome, DocumentStructureIntent } from "../../application/session/document-session.ts";
import { beatPos, caretAt, isCollapsed, logicalText, orderedRange, withinOneBeat } from "../../core/flow/flow.ts";
import { setVisualForRange } from "../../core/flow/visual.ts";
import type { FlowDoc, FlowOutcome, FlowRange, FlowRow, FlowSelectionPair } from "../../core/flow/flow.ts";
import { addComment, breakLine, deleteRange, insertCell, insertOnOwnLines } from "../../core/text/edits.ts";
import type { MarkName, Run } from "../../core/text/runs.ts";
import { createSurface } from "./flow-surface.ts";
import type { FlowWriter, FlowWriterPorts, SharedReplay } from "./ports.ts";
import { firstMatchFrom, pickedFlowText, searchFlow, visualMatchHighlight } from "./flow-find.ts";
import { replaceFlowMatches } from "../../core/flow/find-replace.ts";
import { rowSlots } from "../../core/document/gallery.ts";
import { escapeHtml, safeImageSrc } from "../../core/document/text-policy.ts";
import { toHtml } from "../../core/text/html.ts";
import { autoLinkCell } from "../../core/text/links.ts";
import { cellLength } from "../../core/text/runs.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import { createFlowVisualBox } from "./flow-visual-box.ts";
import { createFindReturn } from "./find-return.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { clipboardContent, clipboardEndsInBlock, clipboardInlineSpaces, layoutClipboardBlocks } from "../common/clipboard-blocks.ts";
import { tidyClipboardHtml } from "../common/clipboard-html.ts";
import { inheritOpenedTags } from "../common/clipboard-tags.ts";

const MARK_OF: Readonly<Record<string, MarkName>> = { bold: "b", italic: "i", underline: "u", strikeThrough: "s", highlight: "hl", direction: "dir" };
const SHOWN_TAGS: Readonly<Record<string, string>> = { bold: "strong", italic: "em", underline: "u", strikeThrough: "s", highlight: "mark", direction: ".stage-dir" };
const SETTINGS = { enter: "double", tick: "delete", gapTyping: "here", markdown: true } as const;

export function createFlowWriter(ports: FlowWriterPorts): FlowWriter {
  const root = ports.root;
  const epoch = ports.lifetime.epoch();
  const isCurrent = () => ports.lifetime.epoch() === epoch;
  let replaying: FlowSelectionPair | null = null;
  let replayDir: UndoDirection = "undo";
  let findVisuals = false;
  let visual: ReturnType<typeof createFlowVisualBox> | null = null;

  function took(outcome: CommandOutcome): boolean {
    if (outcome.kind === "failed") throw outcome.error;
    if (outcome.kind === "rejected" && !outcome.notified) ports.notice(outcome.reason, "warn");
    return outcome.kind === "applied" || outcome.kind === "committed";
  }

  // why: the surface paints its own edits, and the rows behind the writer are redrawn when it closes
  function syncBeat(rowId: string, runs: readonly Run[], insertion?: TextInsertion): void {
    if (!isCurrent() || ports.editingBlocked()) return;
    ports.shown(() => { took(ports.wholeFieldText.commit(rowId, "audioText", runs, insertion)); });
  }

  function runPlanned(command: Command): CommandOutcome {
    return ports.shown(() => ports.run({
      ...command,
      plan: (doc, capability) => {
        const plan = command.plan(doc, capability);
        if (plan && !("refused" in plan)) ports.undo.breakCoalescing();
        return plan;
      }
    }));
  }

  function commit(name: string, operation: (doc: FlowDoc) => FlowOutcome, before: FlowRange | null, structure?: DocumentStructureIntent): FlowOutcome {
    if (!isCurrent() || ports.editingBlocked()) return null;
    let result: FlowOutcome = null;
    const command = standaloneFlowCommand(name, doc => {
      result = operation(doc);
      return result;
    }, ports.text, before);
    const outcome = runPlanned(structure ? { ...command, structure } : command);
    const applied = took(outcome);
    return applied || outcome.kind === "noop" ? result : null;
  }

  function breakTyping(): void {
    if (isCurrent() && ports.insertionSession?.()) ports.undo.breakCoalescing();
  }

  const surface = createSurface({
    ...(ports.clipboard ? { clipboard: ports.clipboard } : {}),
    ...(ports.insertionSession ? { insertionSession: ports.insertionSession } : {}),
    ...(ports.nativeHeadingCandidate ? { nativeHeadingCandidate: ports.nativeHeadingCandidate } : {}),
    ...(ports.beatLink ? { beatLink: ports.beatLink } : {}),
    ...(ports.tagEdit ? { tagEdit: ports.tagEdit } : {}),
    root,
    lifetime: ports.lifetime,
    heldSelection: ports.heldSelection,
    doc: ports.doc,
    flow: ports.flow,
    decode: ports.decode,
    storedHtml: ports.storedHtml,
    syncBeat,
    editingBlocked: ports.editingBlocked,
    moveBeat: (range, direction) => {
      if (!isCurrent() || ports.editingBlocked() || range.head.kind !== "beat") return;
      const command = ports.moveBeat(range.head.rowId, direction);
      const moved = runPlanned({
        ...command,
        plan: (doc, capability) => {
          const plan = command.plan(doc, capability);
          return plan && !("refused" in plan) ? { ...plan, selection: { before: range, after: range } } : plan;
        }
      });
      if (took(moved)) {
        surface.repaint();
        surface.place(range);
        ports.changed();
      }
    },
    commit,
    undo: dir => { if (isCurrent()) ports.undo.step(dir); },
    breakTyping,
    notice: (text, tone) => { ports.notice(text, tone ?? "ok"); },
    changed: ports.changed,
    ...(ports.selectionPlaced ? { selectionPlaced: ports.selectionPlaced } : {}),
    selectionMoved: () => { ports.selectionMoved(); visual?.refresh(); },
    settings: () => SETTINGS,
    openFind: () => { ports.openFind?.(); },
    plainVisual: ports.plainVisual,
    beatInput: (event, beat) => { if (isCurrent()) ports.beatInput(event, beat); },
    typeAtBeatEdge: (beat, words) => isCurrent() && ports.typeAtBeatEdge(beat, words),
    beatKeydown: (event, beat) => isCurrent() && ports.beatKeydown(event, beat),
    beatSelection: beat => { if (isCurrent()) ports.beatSelection(beat); },
    leaveBeat: beat => { if (isCurrent()) ports.leaveBeat(beat); },
    openVisual: rowId => { writer.openVisual(rowId); }
  });

  visual = createFlowVisualBox({
    ...(ports.captureVisualSelection ? { captureSelection: (range: FlowRange) => {
      const save = ports.captureVisualSelection?.(range);
      return save ? (html: string) => save(toHtml(ports.decode(ports.storedHtml(html)))) : null;
    } } : {}),
    root, doc: ports.doc, selection: surface.selection, prepare: surface.prepareVisual, place: range => { surface.place(range); }, current: isCurrent,
    plainVisual: ports.plainVisual,
    blocked: ports.editingBlocked,
    thumbnails: row => rowSlots(row).map(slot => {
      if (slot.ref && ports.pictures) return ports.pictures.imgHtml(slot.ref, "wr-flow-visual-thumb");
      const url = safeImageSrc(slot.dataUrl);
      return url ? '<img class="wr-flow-visual-thumb" src="' + escapeHtml(url) + '" alt="' + escapeHtml(slot.name || "Picture") + '">' : "";
    }).join(""),
    save: (range, html, first) => {
      if (!isCurrent() || range.head.kind !== "beat") return null;
      const clean = toHtml(ports.decode(ports.storedHtml(html)));
      let after = range;
      if (first) {
        const result = commit("visual-selection", doc => setVisualForRange(doc, range, clean, ports.flow), range);
        if (!result || !("selection" in result)) return null;
        after = result.selection;
      } else {
        const outcome = ports.shown(() => ports.wholeFieldText.commit(range.head.kind === "beat" ? range.head.rowId : "", "visualText", ports.decode(clean)));
        if (!took(outcome) && outcome.kind !== "noop") return null;
      }
      ports.heldSelection.rememberFlow(epoch, after);
      if (first) surface.repaint();
      else surface.refreshBeat(range.head.rowId);
      ports.changed();
      return after;
    },
    input: (event, cell) => { if (isCurrent()) ports.visualInput?.(event, cell); },
    beforeWrite: cell => ports.visualBeforeWrite?.(cell) ?? null,
    drafting: cell => ports.visualDrafting?.(cell) ?? false,
    leave: (cell, reason) => { if (isCurrent()) { ports.visualLeave?.(cell, reason); if (cell.dataset.id) surface.refreshBeat(cell.dataset.id); } },
    keydown: (event, cell) => isCurrent() && !!ports.visualKeydown?.(event, cell),
    notice: message => { ports.notice(message, "warn"); },
    undo: dir => { if (isCurrent()) ports.undo.step(dir); },
    breakTyping,
    ...(ports.visualClipboard ? { copy: ports.visualClipboard.copy } : {}),
    paste: (cell, data, first) => {
      const selection = cellSelection(cell);
      if (!selection) return false;
      const holder = document.createElement("div");
      holder.innerHTML = data.getData("text/html");
      holder.querySelectorAll("img, .video-embed-card").forEach(element => element.remove());
      const wordComments = tidyClipboardHtml(holder);
      const lines = layoutClipboardBlocks(holder);
      const plain = () => data.getData("text/plain");
      const spaces = clipboardInlineSpaces(holder, plain);
      const endsInBlock = clipboardEndsInBlock(holder);
      const html = holder.innerHTML;
      const content = clipboardContent(html ? ports.decode(html) : [], endsInBlock, wordComments ? () => "" : plain, spaces);
      const pasted = { ...content, cell: autoLinkCell(content.cell) };
      if (!cellLength(pasted.cell)) return false;
      const old = ports.decode(ports.storedHtml(cell.innerHTML));
      const rest = deleteRange(old, selection.from, selection.to);
      const checked = ports.visualClipboard?.comments(html, pasted.cell, first ? null : cell.dataset.id ?? null, rest);
      const runs = checked?.runs ?? pasted.cell;
      const named = ports.visualPasteTags?.(runs) ?? runs;
      const piece = inheritOpenedTags(cell, selection, named);
      const line = piece === pasted.cell && !html && data.getData("text/plain") === "\n" ? breakLine(old, selection.from, selection.to) : null;
      const placed = !line && lines && pasted.text === null ? insertOnOwnLines(rest, selection.from, piece, lines) : null;
      const next = line ?? placed ?? insertCell(rest, selection.from, piece);
      const restore = ports.visualBeforeWrite?.(cell);
      cell.innerHTML = toHtml(next.cell);
      ensureCaretSpots(cell);
      const at = line?.pos ?? placed?.end ?? selection.from + cellLength(named);
      setCellSelection(cell, at, at);
      restore?.({ from: at, to: at });
      return checked?.consume ?? true;
    }
  });

  const home = createFindReturn({ epoch, doc: ports.doc, cellOf: row => ports.flow.cells(row.audioText), finish: surface.finish,
    place: range => { surface.place(range, true); }, fallback: surface.focusBack, visual: () => visual });

  function rowOf(rowId: string): FlowRow | undefined {
    return ports.doc().rows.find(row => row.id === rowId);
  }

  function caret(rowId: string, offset: number | "end"): void {
    const row = rowOf(rowId);
    if (!row) return;
    const at = offset === "end" ? ports.decode(row.audioText ?? "").reduce((sum, run) => sum + (run.atom ? 1 : run.text.length), 0) : offset;
    surface.place(caretAt(beatPos(rowId, at)), true);
  }

  function format(command: string): void {
    const mark = MARK_OF[command];
    if (mark) surface.format(mark);
  }

  function marks(): Record<string, boolean> {
    const range = surface.selection();
    const state: Record<string, boolean> = {};
    const pending = surface.pendingMarks() as Readonly<Record<string, unknown>> | null;
    const focus = window.getSelection()?.focusNode ?? null;
    const at = focus && focus.nodeType === 3 ? focus.parentElement : focus as Element | null;
    Object.keys(MARK_OF).forEach(command => {
      const mark = MARK_OF[command] as string;
      if (pending) { state[command] = !!pending[mark]; return; }
      state[command] = !!(range && at && root.contains(at) && at.closest(SHOWN_TAGS[command] as string));
    });
    return state;
  }

  function beforeReplay(dir: UndoDirection): void {
    visual?.close(false, "history");
    const entry = dir === "undo" ? ports.undo.last() : ports.undo.nextRedo();
    replaying = entry?.selection ?? null;
    replayDir = dir;
  }

  function afterReplay(steps: readonly unknown[], shared?: SharedReplay, offset?: number): void {
    surface.repaint();
    const recorded = shared ? shared.recorded : replaying, dir = shared ? shared.dir : replayDir;
    replaying = null;
    const placed = ports.replayPlacement(recorded, dir, steps);
    if (placed?.kind === "recorded") surface.restoreAfterReplay(placed.range);
    else if (placed?.kind === "step") surface.restoreAfterReplay(caretAt(beatPos(placed.step.rowId, offset ?? ports.caretAfterStep(placed.step))));
    ports.changed();
  }

  function comment(): void {
    if (!isCurrent()) return;
    const range = surface.selection();
    if (!range || isCollapsed(range) || !withinOneBeat(range) || range.head.kind !== "beat") {
      ports.notice("Select some text inside one beat, then add a comment.", "warn");
      return;
    }
    const doc = ports.doc();
    const { from, to } = orderedRange(doc, range);
    const row = rowOf(range.head.rowId);
    if (!row || from.kind !== "beat" || to.kind !== "beat") return;
    const id = ports.newCommentId();
    const quotedText = logicalText(doc, range, ports.flow);
    if (ports.anchorComment) {
      if (!ports.anchorComment(id, row.id, from.offset, to.offset)) return;
    } else {
      const next = addComment(ports.decode(row.audioText ?? ""), from.offset, to.offset, id);
      ports.undo.breakCoalescing();
      syncBeat(row.id, next);
      surface.repaint();
    }
    ports.openComment({ id, rowId: row.id, field: "audioText", quotedText });
  }

  function jumpComment(id: string, rowId?: string | null, field?: string | null): void {
    if (!isCurrent()) return;
    if (field === "visualText" && rowId && rowOf(rowId)) { caret(rowId, 0); return; }
    for (const row of ports.doc().rows) {
      let offset = 0;
      for (const run of ports.flow.cells(row.audioText)) {
        if (run.marks.cmt?.includes(id)) {
          caret(row.id, offset);
          const anchor = root.querySelector<HTMLElement>('.wr-beat[data-id="' + CSS.escape(row.id) + '"] .cmt-anchor[data-cmt="' + CSS.escape(id) + '"]');
          if (anchor) {
            anchor.classList.remove("flash");
            void anchor.offsetWidth;
            anchor.classList.add("flash");
          }
          return;
        }
        offset += run.atom ? 1 : run.text.length;
      }
    }
    ports.notice("That text is no longer in the script.", "warn");
  }

  // why: a comment box takes the keyboard while it is open, so the caret goes back to where it was when it closes
  const dialogs = ["comment-modal"].map(id => root.ownerDocument.getElementById(id)).filter((element): element is HTMLElement => !!element);
  const observer = new MutationObserver(() => {
    if (dialogs.every(dialog => dialog.hidden) && root.isConnected && isCurrent()) surface.focusBack();
  });
  const observeDialogs = () => dialogs.forEach(dialog => observer.observe(dialog, { attributes: true, attributeFilter: ["hidden"] }));
  observeDialogs();

  const writer: FlowWriter = {
    openVisual: (rowId, highlight) => {
      if (!isCurrent() || !rowOf(rowId)) return;
      surface.place(caretAt(beatPos(rowId, 0)), true);
      visual?.open(caretAt(beatPos(rowId, 0)), highlight);
    },
    find: {
      visuals: () => findVisuals,
      setVisuals: value => { findVisuals = value; },
      search: (needle, matchCase) => isCurrent() ? searchFlow(ports.doc(), needle, matchCase, findVisuals, ports.flow) : { matches: [], inTags: 0 },
      reveal: (match, scroll = true) => {
        if (!isCurrent()) return null;
        if (match.kind === "visual") {
          writer.openVisual(match.rowId, visualMatchHighlight(ports.doc(), match, ports.flow));
          return null;
        }
        const range = surface.domRange(match.range);
        if (!scroll) return range;
        const node = range?.startContainer;
        (node?.nodeType === 3 ? node.parentElement : node as HTMLElement | undefined)?.scrollIntoView({ block: "center" });
        return range;
      },
      replace: (matches, text) => {
        const before = surface.selection();
        const result = commit("writer-find-replace", doc => replaceFlowMatches(doc, matches, text, ports.flow), before);
        if (!result || !("rows" in result)) return false;
        surface.repaint();
        visual?.refresh();
        ports.changed();
        return true;
      },
      leave: match => {
        if (!isCurrent()) return;
        if (!match) { home.goBack(); return; }
        home.drop();
        if (match.kind === "visual") {
          writer.openVisual(match.rowId, visualMatchHighlight(ports.doc(), match, ports.flow));
          visual?.close(false);
          caret(match.rowId, 0);
        }
        else surface.place(match.range, true);
      },
      drop: home.drop,
      hold: from => isCurrent() ? home.hold(from) : null,
      pickedText: () => pickedFlowText(ports.doc(), surface.selection(), ports.flow),
      firstFrom: (matches, range) => firstMatchFrom(ports.doc(), matches, range)
    },
    isCurrent,
    finish: () => { visual?.close(false); return isCurrent() ? surface.finish() : null; },
    repaint: restore => { if (isCurrent()) { surface.repaint(restore); visual?.refresh(restore); home.follow(); } },
    canKeepShownBeat: (rowId, el, row) => isCurrent() && surface.canKeepShownBeat(rowId, el, row),
    markShownBeat: (rowId, el, row) => { if (isCurrent()) surface.markShownBeat(rowId, el, row); },
    placeVisualAside: () => { if (isCurrent()) visual?.refresh(); },
    caret,
    format,
    inputTarget: surface.inputTarget,
    formatAtCaret: surface.format,
    takeTypingMarks: surface.takeTypingMarks,
    holdEmptyHeading: surface.holdEmptyHeading,
    heldEmptyHeadings: surface.heldEmptyHeadings,
    marks,
    beforeReplay,
    afterReplay,
    comment,
    jumpComment,
    selection: surface.selection,
    selectedText: () => {
      const range = surface.selection();
      return range && !isCollapsed(range) ? logicalText(ports.doc(), range, ports.flow) : null;
    },
    place: (range, scroll) => { surface.place(range, scroll); },
    check: surface.domCheck,
    setDocumentObservers: active => {
      if (active) observeDialogs();
      else observer.disconnect();
      surface.setSelectionListener(active);
    },
    discardVisual: () => {
      visual?.dispose(true);
      visual = null;
    },
    dispose: () => {
      home.drop();
      ports.closeFind?.();
      observer.disconnect();
      visual?.dispose();
      surface.dispose();
      return true;
    }
  };
  return writer;
}
