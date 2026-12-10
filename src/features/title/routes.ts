import { titleCommand } from "../../application/commands/title.ts";
import type { CommonDocumentSession } from "../../application/session/document-session.ts";
import type { UndoDirection } from "../../application/editing/undo/undo.ts";
import type { UndoControl } from "../../application/editing/undo-control.ts";

interface TitleRoutePorts {
  readonly run: CommonDocumentSession["run"];
  readonly current: () => string | null;
  readonly pageTitle: () => void;
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly gesture: (e: KeyboardEvent) => UndoDirection | null;
  readonly step: (dir: UndoDirection) => void;
}

interface TitleRoutesMount {
  readonly main: HTMLInputElement;
  readonly writer: HTMLInputElement;
  readonly ports: TitleRoutePorts;
}

export interface TitleRoutes {
  readonly dispose: () => void;
}

const SEPARATE_INPUTS: Readonly<Record<string, true>> = Object.freeze({
  insertFromPaste: true, insertFromDrop: true, deleteByCut: true, insertReplacementText: true
});

export function mountTitleRoutes(mount: TitleRoutesMount): TitleRoutes {
  const ports = mount.ports;
  let open = true;

  function take(input: HTMLInputElement, e: Event): boolean {
    const current = ports.current();
    if (current === null) return false;
    const separate = SEPARATE_INPUTS[(e as InputEvent).inputType] === true;
    if (separate) ports.undo.breakCoalescing();
    const outcome = ports.run(titleCommand(input.value));
    if (separate) ports.undo.breakCoalescing();
    if (outcome.kind === "applied" || outcome.kind === "committed") return true;
    if (outcome.kind === "noop") return false;
    input.value = current;
    if (outcome.kind === "failed") throw outcome.error;
    return false;
  }

  function onMainInput(e: Event): void {
    if (take(mount.main, e)) ports.pageTitle();
  }

  function onWriterInput(e: Event): void {
    if (!take(mount.writer, e)) return;
    mount.main.value = mount.writer.value;
    ports.pageTitle();
  }

  function onKeydown(e: Event): void {
    const key = e as KeyboardEvent;
    if (key.defaultPrevented || key.isComposing || key.keyCode === 229 || ports.current() === null) return;
    const dir = ports.gesture(key);
    if (!dir) return;
    e.preventDefault();
    ports.step(dir);
  }

  function onBeforeInput(e: Event): void {
    const inputType = (e as InputEvent).inputType;
    if (e.defaultPrevented || (inputType !== "historyUndo" && inputType !== "historyRedo") || ports.current() === null) return;
    e.preventDefault();
    ports.step(inputType === "historyRedo" ? "redo" : "undo");
  }

  function onLeave(): void {
    ports.undo.breakCoalescing();
  }

  const listeners: readonly (readonly [HTMLInputElement, string, (e: Event) => void])[] = [
    [mount.main, "input", onMainInput],
    [mount.writer, "input", onWriterInput],
    [mount.main, "keydown", onKeydown],
    [mount.writer, "keydown", onKeydown],
    [mount.main, "beforeinput", onBeforeInput],
    [mount.writer, "beforeinput", onBeforeInput],
    [mount.main, "blur", onLeave],
    [mount.writer, "blur", onLeave]
  ];
  listeners.forEach(function ([el, type, fn]) { el.addEventListener(type, fn); });

  return {
    dispose(): void {
      if (!open) return;
      open = false;
      listeners.forEach(function ([el, type, fn]) { el.removeEventListener(type, fn); });
    }
  };
}
