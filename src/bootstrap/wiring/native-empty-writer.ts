import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeEditStamp, NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import { cellLength, cleanText } from "../../core/text/runs.ts";
import { undoGesture } from "../../features/undo/routes.ts";
import { scriptCellOf } from "../richtext.ts";
import { writerNarration } from "./native-narration-surfaces.ts";
import { documentReader } from "./ports/document.ts";
import { editAllowed } from "./session-owner.ts";
import { replaySharedIfAllowed } from "./undo.ts";

interface EmptyWriterPorts {
  readonly native: Pick<ReturnType<typeof openNativeSession>, "commands" | "document" | "hasBeatMarker" | "narrationHtml">;
  readonly editAttribution: () => NativeEditStamp;
  readonly report: ReportPort;
  readonly refuse: (reason: string) => void;
  readonly admissionRefusal: () => string | null;
  readonly finish: () => string | null;
  readonly publish: () => void;
  readonly caretAnchor: (beat: string, offset: number) => NativeTextRange | null;
  readonly stopped: () => boolean;
}

const HISTORY = /^history(Undo|Redo)$/;
const UNSUPPORTED = "native-input-unavailable";
const PENDING = "native-input-pending";

export function mountEmptyWriter(root: HTMLElement, ports: EmptyWriterPorts) {
  const { native, editAttribution, report, refuse, admissionRefusal, finish, publish, caretAnchor, stopped } = ports;
  const area = root.ownerDocument.createElement("div");
  area.className = "empty-script";
  const input = area.appendChild(root.ownerDocument.createElement("textarea"));
  input.className = "empty-script-input";
  input.rows = 2;
  input.placeholder = "Start writing";
  input.setAttribute("aria-label", "Start writing");
  input.dataset.undoOwner = "document";
  root.before(area);
  let composing = false, beforeComposition = "", committing = false, disposed = false;

  const isEmpty = () => (documentReader.current()?.rows.length ?? 0) === 0;

  function paint(): void {
    if (disposed) return;
    area.hidden = !isEmpty() && !composing && !input.value;
    input.disabled = !editAllowed();
  }

  function commit(quiet = false): string | null {
    if (disposed || committing) return null;
    if (composing) {
      if (!quiet) refuse(PENDING);
      return PENDING;
    }
    if (!input.value) { paint(); return null; }
    const refusal = admissionRefusal();
    if (refusal) {
      if (!quiet) refuse(refusal);
      return refusal;
    }
    const normalized = input.value.replace(/\r\n?/g, "\n");
    if (cleanText(normalized) !== normalized) {
      if (!quiet) refuse(UNSUPPORTED);
      return UNSUPPORTED;
    }
    committing = true;
    try {
      let step = native.commands.createFirstBeat.withSelection(null, normalized, editAttribution());
      if (step.result.kind === "unchanged") {
        const first = native.document().rows.find(row => native.hasBeatMarker(row.id))?.id;
        if (first) step = native.commands.insertAdjacentBeat.withSelection(null, first, "above", editAttribution(), false, normalized);
      }
      if (step.result.kind === "refused") {
        if (!quiet) refuse(step.result.reason);
        return step.result.reason;
      }
      if (step.result.kind !== "written") return null;
      const created = step.result.created;
      const offset = cellLength(scriptCellOf(native.narrationHtml(created) ?? ""));
      step.recordAfter(caretAnchor(created, offset));
      input.value = "";
      paint();
      publish();
      const fresh = writerNarration.cell(created);
      if (fresh) writerNarration.place(fresh, created, offset, offset, true);
      return null;
    } catch (error) {
      report(error);
      if (!quiet) refuse(UNSUPPORTED);
      return UNSUPPORTED;
    } finally {
      committing = false;
    }
  }

  const onKeydown = (event: Event): void => {
    const key = event as KeyboardEvent;
    const undoing = undoGesture(key);
    if (!undoing) return;
    key.preventDefault();
    key.stopImmediatePropagation();
    if (composing || input.value) {
      if (!stopped()) refuse(PENDING);
      return;
    }
    replaySharedIfAllowed(undoing);
  };

  const onBeforeInput = (event: Event): void => {
    const change = event as InputEvent;
    if (HISTORY.test(change.inputType)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (composing || input.value) {
        if (!stopped()) refuse(PENDING);
        return;
      }
      replaySharedIfAllowed(change.inputType === "historyUndo" ? "undo" : "redo");
      return;
    }
    if (!editAllowed() || !isEmpty() && !composing && !input.value) {
      event.preventDefault();
      if (!editAllowed()) refuse(UNSUPPORTED);
    }
  };

  const onCompositionStart = (event: Event): void => {
    const refusal = admissionRefusal();
    if (refusal) { refuse(refusal); event.preventDefault(); return; }
    if (finish()) { event.preventDefault(); return; }
    composing = true;
    beforeComposition = input.value;
  };

  const onCompositionEnd = (event: Event): void => {
    if (!composing) return;
    composing = false;
    const data = (event as CompositionEvent).data;
    if (!data) {
      input.value = beforeComposition;
      if (!input.value) {
        publish();
        paint();
        return;
      }
    } else if (input.value === beforeComposition) {
      input.value = beforeComposition + data;
    }
    commit();
  };

  const onInput = (event: Event): void => {
    if (composing || (event as InputEvent).isComposing) return;
    commit();
  };

  const onBlur = (): void => {
    if (!composing && input.value) commit();
  };

  const listeners: readonly (readonly [string, EventListener])[] = [
    ["keydown", onKeydown], ["beforeinput", onBeforeInput],
    ["compositionstart", onCompositionStart], ["compositionend", onCompositionEnd],
    ["input", onInput], ["blur", onBlur]
  ];
  for (const [name, listener] of listeners) input.addEventListener(name, listener);
  paint();

  return {
    paint,
    composing: () => composing,
    hasText: () => input.value.length > 0,
    commit,
    abandon: () => {
      if (!composing) return;
      composing = false;
      input.value = beforeComposition;
      paint();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      composing = false;
      for (const [name, listener] of listeners) input.removeEventListener(name, listener);
      area.remove();
    }
  };
}
