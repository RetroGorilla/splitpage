import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeUndoSelection } from "../../adapters/collab/native/text-commands.ts";
import type { SharedUndoOutcome } from "../../application/editing/undo/shared-undo.ts";
import { sharedUndoNotice } from "../../application/editing/undo/shared-undo-notice.ts";
import type { UndoDirection } from "../../application/editing/undo/undo.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { timingMarks } from "../../../shared/timing-marks.ts";
import { stopNativeCaretWait, waitForNativeCaret } from "./native-switch-caret.ts";
import { documentReader } from "./ports/document.ts";
import { undoOwner } from "./undo.ts";
import type { SharedUndoRoute } from "./undo.ts";

export interface NativeUndoInput {
  readonly beforePress: () => string | null;
  readonly show: (selection: NativeUndoSelection) => void;
  readonly endGroup: () => void;
}

export interface NativeUndoRoutePorts {
  readonly native: Pick<ReturnType<typeof openNativeSession>, "commands" | "endTypingGroup" | "latestUndoEntry">;
  readonly standalone?: boolean;
  readonly admission: Pick<SharedDocumentSession, "admit">;
  readonly input: () => NativeUndoInput | null;
  readonly publish: () => void;
  readonly warn: (message: string) => void;
}

interface NativePress {
  readonly outcome: SharedUndoOutcome;
  readonly selection?: NativeUndoSelection;
  readonly narrationPlacementLost?: true;
}

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

const NOTHING: SharedUndoOutcome = Object.freeze({ ok: false, empty: true });

export function nativeUndoRoute({ native, standalone, admission, input, publish, warn }: NativeUndoRoutePorts): SharedUndoRoute {
  function press(direction: UndoDirection): NativePress {
    if (standalone && undoOwner().isHeld()) return { outcome: NOTHING };
    const refused = admission.admit();
    if (refused?.kind === "failed") throw refused.error;
    if (refused) return { outcome: { ok: false, reason: refused.reason } };
    const unsent = input()?.beforePress() ?? null;
    if (unsent) return { outcome: { ok: false, reason: unsent } };
    const result = native.commands[direction]();
    if (result.kind === "refused") return { outcome: { ok: false, reason: result.reason } };
    if (result.kind === "skipped") return { outcome: { ok: false, skipped: true, reason: result.reason } };
    if (result.kind === "unchanged") {
      const nothing = result.spent ? { ok: true, effective: false, label: direction, selection: null, reason: "used-up" } as const : NOTHING;
      return result.narrationPlacementLost ? { outcome: nothing, narrationPlacementLost: true } : { outcome: nothing };
    }
    publish();
    const outcome: SharedUndoOutcome = result.spent
      ? { ok: true, effective: true, label: direction, selection: null, passedUsedUp: true }
      : { ok: true, effective: true, label: direction, selection: null };
    if (result.selection) return { outcome, selection: result.selection };
    return result.narrationPlacementLost ? { outcome, narrationPlacementLost: true } : { outcome };
  }
  return Object.freeze({
    actions: Object.freeze({ undo: () => press("undo").outcome, redo: () => press("redo").outcome }),
    breakGroup: () => {
      const typing = input();
      if (typing) typing.endGroup();
      else native.endTypingGroup();
    },
    latest: () => {
      input()?.beforePress();
      return native.latestUndoEntry();
    },
    replay: (direction: UndoDirection) => {
      if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:start");
      let notice: string | null;
      try {
        const writerFocused = document.activeElement?.id === "writer-doc";
        const { outcome, selection, narrationPlacementLost } = press(direction);
        notice = sharedUndoNotice(outcome, direction);
        if (selection) {
          input()?.show(selection);
        } else if (writerFocused && narrationPlacementLost) {
          if (documentReader.current()?.rows.length) waitForNativeCaret("writer");
          else stopNativeCaretWait("writer");
        }
      } finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:end"); }
      if (notice) warn(notice);
    }
  });
}
