import type { UndoDirection } from "../../application/editing/undo/undo.ts";

export interface UndoRouteHooks {
  readonly afterApply: (steps: readonly unknown[], dir: UndoDirection, offset?: number) => void;
  readonly onRefused: (reason: string | undefined, dir: UndoDirection) => void;
}

export interface UndoRoutePorts {
  readonly replay: (dir: UndoDirection) => void;
  readonly writerStep: (dir: UndoDirection) => boolean;
  readonly allowed: (dir: UndoDirection) => boolean;
  readonly stale: () => boolean;
  readonly scriptCell: (el: Element) => boolean;
  readonly latest: () => unknown;
  readonly warn: (message: string) => void;
  readonly afterReplay: (steps: readonly unknown[], dir: UndoDirection, offset?: number) => void;
  readonly install: (hooks: UndoRouteHooks) => () => void;
}

interface UndoRoutesMount {
  readonly window: Window;
  readonly roots: readonly Element[];
  readonly ports: UndoRoutePorts;
}

export interface UndoRoutes {
  readonly key: (e: KeyboardEvent) => boolean;
  readonly step: (dir: UndoDirection) => void;
  readonly undoIfLatest: (entry: unknown) => void;
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

const MOVED_ON = "Something else has changed since — Ctrl+Z undoes one step at a time.";

export function undoGesture(e: KeyboardEvent): UndoDirection | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const z = e.key === "z" || e.key === "Z";
  const y = e.key === "y" || e.key === "Y";
  if ((z && e.shiftKey) || (y && !e.shiftKey)) return "redo";
  return z ? "undo" : null;
}

export function mountUndoRoutes(mount: UndoRoutesMount): UndoRoutes {
  const ports = mount.ports;
  const realm = mount.window as Realm;
  let open = true;

  function scriptCellAround(target: EventTarget | null): boolean {
    if (!(target instanceof realm.Element)) return false;
    const host = target.closest("[contenteditable]");
    if (host?.getAttribute("data-undo-owner") === "document") return true;
    const cell = target.closest(".cell-editable");
    return cell !== null && ports.scriptCell(cell);
  }

  function ownsItsUndo(el: Element | null): boolean {
    if (!el || el === realm.document.body) return false;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") return true;
    if (el instanceof realm.HTMLElement && el.isContentEditable) return !scriptCellAround(el);
    return false;
  }

  function step(dir: UndoDirection): void {
    if (!open || ports.stale() || !ports.allowed(dir)) return;
    if (ports.writerStep(dir)) return;
    ports.replay(dir);
  }

  function key(e: KeyboardEvent): boolean {
    if (!open || e.defaultPrevented) return false;
    const dir = undoGesture(e);
    if (!dir) return false;
    if (ownsItsUndo(realm.document.activeElement)) return false;
    e.preventDefault();
    step(dir);
    return true;
  }

  function inRoot(target: EventTarget | null): boolean {
    return target instanceof realm.Node && mount.roots.some((root) => root.contains(target));
  }

  function editingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof realm.Element)) return true;
    if (target instanceof realm.HTMLElement && target.isContentEditable) return true;
    return target.closest(".cell-editable, [contenteditable]") !== null;
  }

  function onWindowKeydown(e: Event): void {
    const k = e as KeyboardEvent;
    if (k.isComposing || k.keyCode === 229) return;
    if (inRoot(e.target) && editingTarget(e.target)) return;
    key(k);
  }

  function onBeforeInput(e: Event): void {
    if (e.defaultPrevented) return;
    const inputType = (e as InputEvent).inputType;
    if (inputType !== "historyUndo" && inputType !== "historyRedo") return;
    if (!scriptCellAround(e.target)) return;
    e.preventDefault();
    step(inputType === "historyRedo" ? "redo" : "undo");
  }

  let release: (() => void) | null = ports.install({
    afterApply: ports.afterReplay,
    onRefused: (reason, dir) => { ports.warn("Could not " + dir + " — " + (reason || "the document has changed since") + "."); }
  });
  mount.window.addEventListener("keydown", onWindowKeydown);
  mount.roots.forEach((root) => { root.addEventListener("beforeinput", onBeforeInput); });

  return {
    key: key,
    step: step,
    undoIfLatest(entry: unknown): void {
      if (!open) return;
      if (ports.latest() === entry) ports.replay("undo");
      else ports.warn(MOVED_ON);
    },
    dispose(): void {
      if (!open) return;
      open = false;
      mount.window.removeEventListener("keydown", onWindowKeydown);
      mount.roots.forEach((root) => { root.removeEventListener("beforeinput", onBeforeInput); });
      const done = release;
      release = null;
      done?.();
    }
  };
}
