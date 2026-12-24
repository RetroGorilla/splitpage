import { createSceneBoundaryRemoval } from "../../application/editing/scene-boundary.ts";
import { removeSceneCommand } from "../../application/commands/scenes.ts";
import { shiftBeatsTarget } from "../../application/commands/rows.ts";
import { sceneGroups, scenesEmptiedBy, soleBeatSceneMovedBy } from "../../core/document/scenes.ts";
import type { DocumentScene } from "../../core/document/scenes.ts";
import { mountSceneBoundary } from "../../features/editing/scene-boundary.ts";
import { mountSceneControls } from "../../features/rows/scene-controls.ts";
import { documentReader } from "./ports/document.ts";
import { edits } from "./ports/editing.ts";
import { clipboard, notices } from "./ports/effects.ts";
import { ids } from "./ports/identity.ts";
import { focusMemory, rowDrag, sceneView } from "./editor-owners.ts";
import { stopDragScroll, updateDragScroll } from "./rows.ts";
import { openBoxes } from "./save-owners.ts";
import { breakUndoGroup } from "./undo.ts";

interface SceneHeadersMount {
  readonly confirmMove: (rowId: string, dir: -1 | 1, repeat?: boolean, keyboard?: boolean) => boolean;
  readonly removedBy: (rowId: string, dir: -1 | 1) => DocumentScene | undefined;
  readonly confirmBeatsMove: (rowIds: readonly string[], dir: -1 | 1) => boolean;
  readonly pressEdge: (id: string, dir: -1 | 1, word: boolean) => void;
  readonly cancelPress: () => void;
  readonly dispose: () => void;
}

let mounted: SceneHeadersMount | null = null;
let headerPresses = 0;
const BARE_MODIFIERS: readonly string[] = Object.freeze(["Alt", "Shift", "Control", "Meta"]);

export function mountSceneHeaders(): SceneHeadersMount {
  const controls = mountSceneControls(window, {
    document: documentReader, edits, scenes: sceneView(), focus: focusMemory(),
    drag: rowDrag(), ids, notices, clipboard, scroll: updateDragScroll, stopScroll: stopDragScroll
  });
  const boundary = createSceneBoundaryRemoval({
    timers: {
      now: () => Date.now(),
      start: (run, ms) => window.setTimeout(run, ms),
      stop: timer => window.clearTimeout(timer as number)
    },
    hint: (id, text) => {
      controls.hint(id, text);
      document.querySelector("#writer-doc [data-move-hint]")?.removeAttribute("data-move-hint");
      if (id) document.querySelector('#writer-doc .wr-heading[data-scene="' + CSS.escape(id) + '"]')?.setAttribute("data-move-hint", text);
    },
    remove: (id, key) => {
      if (key.startsWith("Alt+")) { breakUndoGroup(); return; }
      const doc = documentReader.current();
      const group = doc && sceneGroups(doc).find(item => item.scene.id === id);
      const previous = doc && group && doc.rows[group.start - 1];
      if (doc && previous) sceneView().reveal(doc, previous.id);
      breakUndoGroup();
      edits.run(removeSceneCommand(id));
    }
  });
  let input: ReturnType<typeof mountSceneBoundary> | null = null;
  function syncInput(): void {
    boundary.cancel();
    const scenes = documentReader.current()?.sections;
    if (Array.isArray(scenes) && scenes.length) {
      input ??= mountSceneBoundary(window, { document: documentReader, boundary, allowed: edits.allowed });
    } else { input?.dispose(); input = null; }
  }
  syncInput();
  const offChange = documentReader.onChange(syncInput);
  const offReplaced = documentReader.onReplaced(() => { syncInput(); controls.reset(); });
  function holdsRemoval(scene: DocumentScene | undefined, dir: -1 | 1): boolean {
    if (!scene) { boundary.cancel(); return false; }
    return !boundary.press(scene.id, dir < 0 ? "Alt+ArrowUp" : "Alt+ArrowDown");
  }
  function removedBy(rowId: string, dir: -1 | 1): DocumentScene | undefined {
    const doc = documentReader.current();
    return doc && edits.allowed() ? soleBeatSceneMovedBy(doc, rowId, dir) : undefined;
  }
  function confirmMove(rowId: string, dir: -1 | 1, repeat = false, keyboard = false): boolean {
    const scene = removedBy(rowId, dir);
    if (scene && keyboard && input) return repeat || !input.press(scene.id, dir < 0 ? "Alt+ArrowUp" : "Alt+ArrowDown");
    return !!scene && repeat || holdsRemoval(scene, dir);
  }
  function confirmBeatsMove(rowIds: readonly string[], dir: -1 | 1): boolean {
    const doc = documentReader.current();
    const shift = doc && edits.allowed() ? shiftBeatsTarget(doc.rows, rowIds, dir) : null;
    return holdsRemoval(doc && shift ? scenesEmptiedBy(doc, new Set(shift.ordered))[0] : undefined, dir);
  }
  function pressEdge(id: string, dir: -1 | 1, word: boolean): void {
    if (word) boundary.cancel();
    else input?.press(id, dir < 0 ? "Backspace" : "Delete");
  }
  const stopBoxes = openBoxes.add(controls.boxes);
  const headers: SceneHeadersMount = {
    confirmMove,
    removedBy,
    confirmBeatsMove,
    pressEdge,
    cancelPress: boundary.cancel,
    dispose() {
      if (mounted === headers) mounted = null;
      stopBoxes(); offChange(); offReplaced(); input?.dispose(); boundary.dispose(); controls.dispose();
    }
  };
  mounted = headers;
  return headers;
}

export function pressSceneHeaderEdge(id: string, dir: -1 | 1, word: boolean): void {
  headerPresses++;
  mounted?.pressEdge(id, dir, word);
}

// why: a key the editor stops never reaches the boundary's own listener, so a pending press is dropped here
export function endingHeaderPress(listener: (event: Event) => void): (event: Event) => void {
  return function intercept(event) {
    const before = headerPresses, alreadyStopped = event.cancelBubble;
    listener(event);
    if (event.type !== "keydown" || alreadyStopped || !event.cancelBubble || headerPresses !== before) return;
    const { key, repeat } = event as KeyboardEvent;
    if (!repeat && !BARE_MODIFIERS.includes(key)) mounted?.cancelPress();
  };
}

export function holdsSceneMove(source: Element, rowId: string, dir: -1 | 1, repeat: boolean, settle: () => unknown): boolean {
  // why: typing still waiting would publish after the press and drop the warning
  if (!source.closest("#rows, #writer-doc") || !mounted?.removedBy(rowId, dir)) return false;
  if (settle()) return true;
  headerPresses++;
  return mounted.confirmMove(rowId, dir, repeat, true);
}

export function confirmBeatsMove(rowIds: readonly string[], dir: -1 | 1): boolean {
  return mounted?.confirmBeatsMove(rowIds, dir) ?? false;
}
