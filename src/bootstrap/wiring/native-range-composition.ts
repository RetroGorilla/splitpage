import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import { storedSceneName } from "../../core/document/scenes.ts";
import { caretAt, flowOf, isCollapsed, orderedRange, replaceRange, withinOneBeat } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowPos, FlowRange, FlowRow } from "../../core/flow/flow.ts";
import { sliceCell, typingMarks } from "../../core/text/edits.ts";
import { cellLength, cleanText, commentIds } from "../../core/text/runs.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { undoGesture } from "../../features/undo/routes.ts";
import { scriptCellOf } from "../richtext.ts";
import { writerNarration } from "./native-narration-surfaces.ts";
import { followNativeWords } from "./native-tag-follow.ts";
import { documentReader } from "./ports/document.ts";
import { writerControls } from "./writer.ts";

type FlowEditing = (doc: FlowDoc, ports: FlowPorts) => FlowOutcome;

interface RangeCompositionPorts {
  readonly native: Parameters<typeof followNativeWords>[0] & Pick<ReturnType<typeof openNativeSession>, "document" | "revision">;
  readonly stopped: () => boolean;
  readonly refusal: () => string | null;
  readonly settle: () => boolean;
  readonly refuse: (reason: string) => void;
  readonly write: (range: FlowRange, operation: FlowEditing) => FlowRange | undefined;
  readonly publish: () => void;
  readonly report: ReportPort;
}

interface HeldRange {
  readonly range: FlowRange;
  readonly live: (() => FlowRange | null) | null;
  text: string;
}

const STALE = "native-selection-stale";
const PENDING = "native-input-pending";
const UNSUPPORTED = "native-input-unavailable";
const TAPS = "#writer .wr-fmt[data-cmd]";

export function spansFlowBlocks(range: FlowRange): boolean {
  return !isCollapsed(range) && !withinOneBeat(range) && !(range.anchor.kind === "heading" &&
    range.head.kind === "heading" && range.anchor.sceneId === range.head.sceneId);
}

export function typeOverBlocks(range: FlowRange, text: string): FlowEditing {
  return (doc, ports) => {
    const { from } = orderedRange(doc, range);
    const row = from.kind === "beat" ? doc.rows.find(row => row.id === from.rowId) : null;
    const marks: Marks = row ? typingMarks(ports.cells(row.audioText), from.offset) : {};
    // why: a selection across beats never lies wholly inside one link, so the typed text stays outside it
    delete marks.href;
    return replaceRange(doc, range, [{ text, marks }], ports, true);
  };
}

const keyOf = (pos: FlowPos): string => pos.kind === "beat" ? "beat:" + pos.rowId : "heading:" + pos.sceneId;
const lengthOf = (row: FlowRow): number => cellLength(scriptCellOf(row.audioText));

function touchedBlocks(doc: FlowDoc, from: FlowPos, to: FlowPos) {
  const blocks = flowOf(doc).flatMap((block): { key: string; row: FlowRow | null; stored: string }[] => block.kind === "heading"
    ? [{ key: "heading:" + block.scene.id, row: null, stored: block.scene.name }]
    : block.beats.map(row => ({ key: "beat:" + row.id, row, stored: JSON.stringify(row) })));
  const first = blocks.findIndex(block => block.key === keyOf(from)), last = blocks.findIndex(block => block.key === keyOf(to));
  return first < 0 || last < first ? [] : blocks.slice(first, last + 1);
}

// why: a comment that keeps any of its words outlives the replacement, so a co-writer may go on using it meanwhile
function replacedComments(doc: FlowDoc, from: FlowPos, to: FlowPos): string {
  const touched = new Set(touchedBlocks(doc, from, to).map(block => block.row?.id));
  const whole = new Set<string>(), gone = new Set<string>(), kept = new Set<string>();
  const note = (into: Set<string>, cell: readonly Run[]) => { for (const id of commentIds(cell)) into.add(id); };
  for (const row of doc.rows) {
    const inside = touched.has(row.id), cell = scriptCellOf(row.audioText), length = cellLength(cell);
    const start = !inside ? length : keyOf(from) === "beat:" + row.id ? from.offset : 0;
    const end = inside && keyOf(to) === "beat:" + row.id ? to.offset : length;
    const all = inside && start === 0 && end === length;
    if (all) whole.add(row.id);
    note(gone, sliceCell(cell, start, end));
    note(kept, sliceCell(cell, 0, start));
    note(kept, sliceCell(cell, end, length));
    note(all ? gone : kept, scriptCellOf(row.visualText));
  }
  return JSON.stringify(doc.comments.filter(comment => {
    const anchor = comment.anchorId || comment.id;
    return !kept.has(anchor) && (gone.has(anchor) || !!comment.rowId && whole.has(comment.rowId));
  }));
}

function followBlocks(native: RangeCompositionPorts["native"], range: FlowRange): () => FlowRange | null {
  const read = () => native.document() as unknown as FlowDoc;
  const doc = read(), revision = native.revision(), { from, to } = orderedRange(doc, range), before = touchedBlocks(doc, from, to);
  function followEdge(edge: FlowPos, first: boolean) {
    const old = before.at(first ? 0 : -1);
    const end = old?.row ? lengthOf(old.row) : 0, empty = edge.offset === (first ? end : 0);
    const words = edge.kind === "heading" || empty ? null
      : followNativeWords(native, edge.rowId, "audioText", first ? edge.offset : 0, first ? end : edge.offset);
    return ({ row, stored }: { readonly row: FlowRow | null; readonly stored: string }): FlowPos | null => {
      if (edge.kind === "heading") return stored === old?.stored ? edge : null;
      const length = row ? lengthOf(row) : 0, live = empty ? { from: length, to: 0 } : words?.();
      if (!live || !empty && (first ? live.to !== length : live.from !== 0)) return null;
      const offset = first ? live.from : live.to;
      // why: a beat selected from end to end goes as a whole, with its Visual and media, so nothing in it may have changed
      return offset === (first ? 0 : length) && stored !== old?.stored ? null : { ...edge, offset };
    };
  }
  const start = followEdge(from, true), stop = followEdge(to, false);
  return () => {
    if (native.revision() === revision) return range;
    const live = read(), now = touchedBlocks(live, from, to), first = now[0], last = now.at(-1);
    if (!first || !last || now.length !== before.length) return null;
    if (!now.every((block, index) => {
      const old = before[index], edge = index === 0 || index === before.length - 1;
      return block.key === old?.key && (edge || block.stored === old.stored);
    })) return null;
    const a = start(first), b = stop(last);
    if (!a || !b || replacedComments(live, a, b) !== replacedComments(doc, from, to)) return null;
    return range.anchor === from ? { anchor: a, head: b } : { anchor: b, head: a };
  };
}

// why: a phone keyboard rewrites the page itself while it composes, so the script changes once, at the end
export function startRangeComposition({ native, stopped, refusal, settle, refuse, write, publish, report }: RangeCompositionPorts) {
  let waiting: HeldRange | null = null, endsLate = false;
  const flow = () => writerControls()?.writerFlowControl();

  function capture(range: FlowRange): HeldRange["live"] {
    const refused = refusal();
    if (refused) { refuse(refused); return null; }
    if (!settle() || JSON.stringify(flow()?.selection()) !== JSON.stringify(range)) { refuse(STALE); return null; }
    return followBlocks(native, range);
  }

  // why: the browser may put the composed word into a beat nearby, so only a beat that still reads as stored was tapped
  function tappedAway(range: FlowRange): FlowRange | null {
    const shown = documentReader.current(), node = document.getSelection()?.focusNode;
    const block = (node instanceof Element ? node : node?.parentElement)?.closest(".wr-beat, .wr-heading");
    const place = block && flow()?.selection();
    if (!shown || !place) return null;
    const { from, to } = orderedRange(shown as unknown as FlowDoc, range), { head } = place;
    if (touchedBlocks(shown as unknown as FlowDoc, from, to).some(({ key }) => key === keyOf(head))) return null;
    const row = head.kind === "beat" ? shown.rows.find(item => item.id === head.rowId) : null;
    const same = head.kind === "heading" ? block.textContent === storedSceneName(shown, head.sceneId) : !!row && writerNarration.painted(block, row);
    return same ? place : null;
  }

  function end(text: string): void {
    const done = waiting;
    waiting = null;
    if (!done || stopped()) return;
    const root = document.getElementById("writer-doc"), focused = document.activeElement === root || document.activeElement === document.body;
    const words = cleanText(text), left = tappedAway(done.range);
    publish();
    writerControls()?.restoreWriterPaint();
    const range = done.live?.() ?? null;
    let written: FlowRange | undefined;
    try {
      const refused = words && range ? refusal() : null;
      if (refused) refuse(refused);
      else if (words && range) written = write(range, typeOverBlocks(range, words));
      else if (words && done.live) refuse(STALE);
    } catch (error) {
      report(error);
      refuse(UNSUPPORTED);
    }
    // why: a selection that a co-writer changed is let go, so the next key cannot delete their words
    const at = left ?? written ?? range ?? (done.live ? caretAt(done.range.head) : done.range);
    if (focused) flow()?.place(at, !!written && !left);
  }

  function endEarly(text: string): void {
    endsLate = true;
    end(text);
  }

  function start(range: FlowRange): void {
    waiting = { live: capture(range), range, text: "" };
  }

  return {
    composing: () => waiting !== null,
    finish: () => {
      endsLate = false;
      if (waiting) end(waiting.text);
    },
    abandon: () => { end(""); },
    settleTap: (target: Element | null) => { if (waiting && target?.closest(TAPS)) endEarly(waiting.text); },
    intercept(event: Event, settleHeading: () => void): boolean {
      if (!waiting) {
        if (endsLate && event.type === "compositionend") {
          endsLate = false;
          event.stopImmediatePropagation();
          return true;
        }
        if (event.type !== "compositionstart" || stopped()) return false;
        const range = flow()?.selection();
        if (!range || !spansFlowBlocks(range)) return false;
        event.stopImmediatePropagation();
        settleHeading();
        start(flow()?.selection() ?? range);
        return true;
      }
      if (event.type === "focusin") return false;
      if (event.type === "focusout") {
        const left = waiting;
        queueMicrotask(() => { if (waiting === left && document.activeElement?.id !== "writer-doc") endEarly(left.text); });
        return false;
      }
      event.stopImmediatePropagation();
      if (event.type === "compositionend") { end((event as CompositionEvent).data); return true; }
      if (event.type === "compositionupdate") { waiting.text = (event as CompositionEvent).data; return true; }
      const change = event.type === "input" || event.type === "beforeinput" ? event as InputEvent : null;
      if (event.type === "input" && change?.data != null) waiting.text = change.data;
      else if (change?.inputType === "deleteCompositionText") waiting.text = "";
      if (event.type === "input" || change?.isComposing || change?.inputType.includes("Composition") || event.type === "pointerdown" || event.type === "click") return true;
      const key = event.type === "keydown" ? event as KeyboardEvent : null;
      if (key && (key.isComposing || key.keyCode === 229)) return true;
      event.preventDefault();
      if (!key || undoGesture(key)) refuse(PENDING);
      return true;
    }
  };
}
