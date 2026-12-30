import { randomHexBytes } from "../../adapters/identity/ids.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeTextRange, NativeUndoSelectionInput } from "../../adapters/collab/native/text-commands.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { scenesInOrder, storedSceneName } from "../../core/document/scenes.ts";
import { backspaceAt, deleteForwardAt, enterAt, enterInHeading, FLOW_REFUSALS, headingPos, isCollapsed, lineBreakAt, pasteText, replaceRange, SCENE_NAME_MAX } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowRange } from "../../core/flow/flow.ts";
import { cleanText } from "../../core/text/runs.ts";
import { copyFlowClipboard } from "../../features/clipboard/flow-clip.ts";
import { readSelection } from "../../features/common/cell-dom.ts";
import { migrateRows } from "../document-ports.ts";
import { nativeAnchors } from "./native-anchors.ts";
import type { NativeAnchorReads } from "./native-anchors.ts";
import { composedChange, composedWord, isUnchanged } from "./native-composed-word.ts";
import type { ComposedWord } from "./native-composed-word.ts";
import type { createEmptiedHeadings } from "./native-emptied-headings.ts";
import { inputRange } from "./native-input-range.ts";
import { joinDirection } from "./native-join-edge.ts";
import { STALE, UNSUPPORTED } from "./native-refusals.ts";
import { writerControls, writerFlowPorts } from "./writer.ts";

interface HeadingInputPorts {
  readonly native: NativeAnchorReads & Parameters<typeof composedWord>[0] & Pick<ReturnType<typeof openNativeSession>, "document" | "resolveTextSelection">;
  readonly session: Pick<SharedDocumentSession, "refuse">;
  readonly emptied: Pick<ReturnType<typeof createEmptiedHeadings>, "emptiedEntry" | "emptyHeading" | "pasteIntoEmptied" | "nameEmptiedHeading" | "removeEmptiedHeading">;
  readonly refuse: (reason: string) => void;
  readonly admissionRefusal: () => string | null;
  readonly beforePress: () => string | null;
  readonly stopped: () => boolean;
  readonly applyFlow: (range: FlowRange, operation: (doc: FlowDoc, ports: FlowPorts, shown: DocumentView) => FlowOutcome) => boolean | undefined;
  readonly publish: () => void;
}

export function createHeadingInput({ native, session, emptied: { emptiedEntry, emptyHeading, pasteIntoEmptied, nameEmptiedHeading, removeEmptiedHeading },
  refuse, admissionRefusal, beforePress, stopped, applyFlow, publish }: HeadingInputPorts) {
  const { writerSelection } = nativeAnchors(native);
  let headingComposition: { readonly emptyRange?: FlowRange; readonly id: string; readonly range: NativeTextRange; readonly before: NativeUndoSelectionInput;
    readonly heading: Element; readonly caret: number; word?: ComposedWord | null } | null = null;

  function headingGesture(event: Event, heading: Element, line: boolean, enter: boolean): void {
    const range = writerControls()?.writerFlowControl()?.selection();
    const id = heading.getAttribute("data-scene");
    if (!range || !id || range.anchor.kind !== "heading" || range.head.kind !== "heading" ||
      range.anchor.sceneId !== id || range.head.sceneId !== id) { session.refuse(STALE); return; }
    if (enter && !line && isCollapsed(range) && emptiedEntry(id)) {
      removeEmptiedHeading(id, "below");
      return;
    }
    if (line || enter) {
      applyFlow(range, (doc, ports) => line ? lineBreakAt(doc, range, ports)
        : isCollapsed(range) ? enterInHeading(doc, range.head, ports) : enterAt(doc, range, ports));
      return;
    }
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) { session.refuse(UNSUPPORTED); return; }
    const emptied = event.type === "paste" ? emptiedEntry(id) : null;
    if (emptied) { pasteIntoEmptied(id, emptied, range, data.getData("text/plain")); return; }
    if (event.type === "cut") {
      if (isCollapsed(range)) return;
      applyFlow(range, (doc, ports, shown) => {
        const name = storedSceneName(doc, id);
        if (name === null || name !== heading.textContent) return { refused: STALE };
        const { anchor, head } = range;
        if (Math.min(anchor.offset, head.offset) === 0 && Math.max(anchor.offset, head.offset) === name.length) {
          copyFlowClipboard(shown, range, data, writerFlowPorts, randomHexBytes(16), migrateRows);
        } else data.setData("text/plain", name.slice(Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)));
        return replaceRange(doc, range, [], ports);
      });
      return;
    }
    const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
    if (text) applyFlow(range, (doc, ports) => pasteText(doc, range, text.split(/\n+/), ports));
  }

  function startHeadingComposition(heading: Element): void {
    const refused = admissionRefusal();
    if (refused) { refuse(refused); return; }
    if (beforePress()) return;
    const id = heading.getAttribute("data-scene"), selection = readSelection(heading, document.getSelection());
    const emptied = id && emptiedEntry(id);
    if (id && selection && emptied && emptied.shown === heading.textContent) {
      headingComposition = { id, heading, caret: 0, word: null, range: emptied.range, before: emptied.range, emptyRange: {
        anchor: headingPos(id, selection.anchor), head: headingPos(id, selection.head) } };
      return;
    }
    if (!id || !selection || storedSceneName(native.document(), id) !== heading.textContent) { session.refuse(STALE); return; }
    const { anchor, head } = selection, target = { beat: id, cell: "name" } as const;
    const range = native.commands.anchorText(target, Math.min(anchor, head), Math.max(anchor, head));
    if (range.kind === "refused") { refuse(range.reason); return; }
    let before: NativeUndoSelectionInput = range.range;
    if (anchor > head) {
      const start = native.commands.anchorText(target, anchor), end = native.commands.anchorText(target, head);
      if (start.kind !== "anchored" || end.kind !== "anchored") { session.refuse(STALE); return; }
      before = { anchor: start.range, head: end.range };
    }
    headingComposition = { id, heading, caret: head, range: range.range, before, ...(anchor !== head && { word: null }) };
  }

  function continueHeadingComposition({ type, data }: CompositionEvent): void {
    if (type === "compositionend") finishHeadingComposition(data);
    else if (headingComposition?.word === undefined && headingComposition) {
      const { id, heading, caret, range } = headingComposition, typed = heading.textContent !== storedSceneName(native.document(), id);
      headingComposition.word = typed ? null : composedWord(native, heading, caret, data, range);
    }
  }

  function finishHeadingComposition(text: string): void {
    const composition = headingComposition;
    if (!composition || stopped()) return;
    headingComposition = null;
    if (composition.emptyRange) {
      const emptied = emptiedEntry(composition.id);
      if (emptied && cleanText(text)) pasteIntoEmptied(composition.id, emptied, composition.emptyRange, cleanText(text));
      else writerControls()?.restoreWriterPaint();
      return;
    }
    const change = composedChange(composition.word, composition.heading, text);
    if (change && isUnchanged(change)) {
      publish();
      if (composition.heading.textContent === storedSceneName(native.document(), composition.id)) return;
      const flow = writerControls()?.writerFlowControl(), { selection } = change;
      const kept = selection ? { anchor: headingPos(composition.id, selection.from), head: headingPos(composition.id, selection.to) } : flow?.selection();
      writerControls()?.restoreWriterPaint();
      if (kept) flow?.place(kept);
      return;
    }
    text = change ? change.text : cleanText(text);
    const typed = change ? change.caret - change.at.from : text.length;
    const name = storedSceneName(native.document(), composition.id);
    const changed = change?.live && native.commands.anchorText(composition.range.target, change.live.from, change.live.to);
    const range = !change ? composition.range : changed?.kind === "anchored" ? changed.range : null;
    const live = range && native.resolveTextSelection(range);
    let landing = live?.anchor.offset;
    if ((text || change) && live && name !== null) {
      const refusal = admissionRefusal();
      const next = name.slice(0, live.anchor.offset) + text + name.slice(live.head.offset);
      const tooLong = [...next].length > SCENE_NAME_MAX;
      if (change && !refusal && !next.trim() && emptyHeading(composition.id, name, next, live.anchor.offset)) return;
      if (refusal || !next.trim() || tooLong || cleanText(text) !== text || /[\r\n]/.test(text)) {
        refuse(refusal ?? (tooLong ? FLOW_REFUSALS.sceneName : UNSUPPORTED));
      } else {
        const step = native.commands.renameHeading.withSelection(composition.before, range, text);
        if (step.result.kind === "refused") refuse(step.result.reason);
        else {
          landing = live.anchor.offset + typed;
          const after = native.commands.anchorText(composition.range.target, landing);
          if (step.result.kind === "written" && after.kind === "anchored") step.recordAfter(after.range);
        }
      }
    } else if (text || change) refuse(STALE);
    publish();
    writerControls()?.restoreWriterPaint();
    if (landing !== undefined && name !== null) {
      const anchor = headingPos(composition.id, landing), head = !text && !change && live ? headingPos(composition.id, live.head.offset) : anchor;
      writerControls()?.writerFlowControl()?.place({ anchor, head });
    }
  }

  function headingInput(event: Event, heading: Element, remove: boolean): void {
    const refusal = admissionRefusal();
    if (refusal) { refuse(refusal); return; }
    if (beforePress()) return;
    const id = heading.getAttribute("data-scene") ?? "";
    const control = writerControls()?.writerFlowControl(), emptied = emptiedEntry(id);
    const doc = native.document(), scene = scenesInOrder(doc)?.find(item => item.id === id), previousName = storedSceneName(doc, id);
    const selection = readSelection(heading, document.getSelection());
    if (!scene || !selection || !heading.isConnected || previousName === null || heading.textContent !== (emptied?.shown ?? previousName)) {
      session.refuse(STALE);
      return;
    }
    if (emptied && remove) { removeEmptiedHeading(id, "above"); return; }
    if (remove || !emptied && joinDirection(event, heading, true) === 1) {
      const at = headingPos(id, remove ? 0 : previousName.length);
      applyFlow({ anchor: at, head: at }, (current, ports) =>
        remove ? backspaceAt(current, at, ports) : deleteForwardAt(current, at, ports));
      return;
    }
    const target = { beat: id, cell: "name" } as const;
    const anchor = emptied ? 0 : selection.anchor, head = emptied ? 0 : selection.head;
    let before: NativeUndoSelectionInput;
    if (anchor > head) {
      const directed = writerSelection({ anchor: headingPos(id, anchor), head: headingPos(id, head) });
      if (!directed) { session.refuse(STALE); return; }
      before = directed;
    } else {
      const range = native.commands.anchorText(target, anchor, head);
      if (range.kind === "refused") { session.refuse(range.reason); return; }
      before = range.range;
    }
    const input = event as InputEvent;
    const range = inputRange(input, heading);
    const text = input.inputType === "insertText" || input.inputType === "insertReplacementText" ? input.data ?? input.dataTransfer?.getData("text/plain") ?? ""
      : /^delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward)$/.test(input.inputType) ? "" : null;
    if (!range || text === null || input.isComposing || /[\r\n]/.test(text)) { session.refuse(UNSUPPORTED); return; }
    const painted = emptied?.shown ?? previousName, name = painted.slice(0, range.from) + text + painted.slice(range.to);
    const offset = range.from + text.length, at = headingPos(id, offset);
    if ([...name].length > SCENE_NAME_MAX) { session.refuse(FLOW_REFUSALS.sceneName); return; }
    if (!name.trim() && !control) { session.refuse(UNSUPPORTED); return; }
    if (!name.trim()) { emptyHeading(id, previousName, name, offset); return; }
    if (emptied) { nameEmptiedHeading(id, emptied.range, name, offset, previousName.length); return; }
    const edit = native.commands.anchorText(target, range.from, range.to);
    if (edit.kind === "refused") { session.refuse(edit.reason); return; }
    const step = native.commands.renameHeading.withSelection(before, edit.range, text);
    if (step.result.kind === "refused") { refuse(step.result.reason); return; }
    const after = step.result.kind === "written" && native.commands.anchorText(target, offset);
    if (after) {
      if (after.kind === "anchored") step.recordAfter(after.range);
      publish();
    }
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  return { composingHeading: () => headingComposition !== null, headingGesture, headingInput, startHeadingComposition, continueHeadingComposition, finishHeadingComposition };
}
