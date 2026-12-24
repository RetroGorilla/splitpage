import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { SceneView } from "../../application/editing/scene-view.ts";
import type { FocusMemory } from "../../application/editing/focus-memory.ts";
import type { RowDrag } from "../../application/editing/row-drag.ts";
import type { ClipboardPort, NoticePort } from "../../application/effects/ports.ts";
import type { IdSource } from "../../core/document/ports.ts";
import { addSceneCommand, moveSceneCommand, removeSceneCommand, renameSceneCommand } from "../../application/commands/scenes.ts";
import { moveBeatCommand, moveBeatsCommand } from "../../application/commands/rows.ts";
import { sceneBeforeBeat, sceneFirstBeatId, sceneForBeat, sceneGroups } from "../../core/document/scenes.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cssAttr } from "../common/dom.ts";
import { boxName, holdBox, openBoxGroup, returnBox, sameName, showStoredAgain, startTyping, touched } from "../common/open-boxes.ts";
import { replacing } from "../common/same-box.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { closeRowMenus } from "./row-menu.ts";
import { withFoldMotion } from "./row-motion.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

export interface SceneControlsPorts {
  readonly document: Pick<DocumentReader, "current" | "numbering">;
  readonly edits: Pick<DocumentEdits, "allowed" | "run">;
  readonly scenes: SceneView;
  readonly focus: Pick<FocusMemory<Element>, "focusedRow">;
  readonly drag: Pick<RowDrag, "dragging" | "end"> & Partial<Pick<RowDrag, "draggingIds">>;
  readonly ids: Pick<IdSource, "id">;
  readonly notices: NoticePort;
  readonly clipboard: ClipboardPort;
  readonly scroll: (x: number, y: number) => void;
  readonly stopScroll: () => void;
}

interface SceneDropBoundary {
  readonly id: string;
  readonly after: boolean;
  readonly firstBeatId: string;
  readonly marker: Element;
}

function sceneBoxName(sceneId: string | null, input: HTMLInputElement): string {
  return sceneId === null ? boxName("the name of the new scene", "", "the script") : boxName("the new name for the scene", input.defaultValue, "the script");
}

function shownSceneHeader(doc: Document, id: string): HTMLElement | null {
  const selector = '.section-header[data-section-id="' + cssAttr(id) + '"]';
  return doc.querySelector('#writer:not([hidden]) ' + selector) ?? doc.querySelector(selector);
}

function showSceneHint(doc: Document, active: Element | null, text: string): void {
  doc.querySelectorAll<HTMLElement>(".section-hint").forEach(el => {
    const shown = !!active && el.closest(".section-header") === active;
    el.hidden = !shown; el.textContent = shown ? text : "";
  });
  const live = doc.getElementById("section-hint-live");
  if (live) live.textContent = active ? text : "";
}

interface SceneReferenceState {
  readonly drop: { readonly node: Element; readonly mark: string } | null;
  readonly hint: Element | null;
  readonly menus: WeakSet<Element>;
}

let readSceneReference: (() => SceneReferenceState) | null = null;
export function sceneUiForReference() { return readSceneReference?.() ?? null; }

function watchSceneUi(life: ReturnType<typeof createViewLifetime>, doc: Document, sceneDrop: () => SceneDropBoundary | null) {
  const menus = new WeakSet<Element>();
  let hint: Element | null = null, beatTarget: Element | null = null;
  const read = () => {
    const drag = sceneDrop();
    return { drop: drag ? { node: drag.marker, mark: drag.after ? "section-drop-after" : "section-drop-before" }
      : beatTarget ? { node: beatTarget, mark: "section-drop-before" } : null, hint, menus };
  };
  readSceneReference = read;
  life.release(() => { if (readSceneReference === read) readSceneReference = null; });
  life.listen(doc, "toggle", event => {
    if (!event.target.hasAttribute("open")) menus.delete(event.target);
  }, true);
  life.listen(doc, "click", event => {
    const menu = event.target.closest(".section-more > summary")?.parentElement;
    if (menu?.matches("details:not([open])")) menus.add(menu);
    else if (menu) menus.delete(menu);
  }, true);
  return { hint: (target: Element | null) => { hint = target; }, beat: (target: Element | null) => { beatTarget = target; } };
}

function tellReplaced(ports: SceneControlsPorts, sceneId: string | null, input: HTMLInputElement, save: () => void): void {
  const stored = (): string | null => {
    const state = ports.document.current();
    return state && sceneId !== null ? sceneGroups(state).find(group => group.scene.id === sceneId)?.scene.name ?? null : null;
  };
  const mine = input.value.trim(), told = replacing(input, stored(), ports.notices, mine);
  save();
  if (sameName(stored() ?? "", mine)) told();
}

export function mountSceneControls(window: Window, ports: SceneControlsPorts): {
  readonly hint: (id: string | null, text: string) => void;
  readonly boxes: OpenBoxGroup;
  readonly reset: () => void;
  readonly dispose: () => void;
} {
  const doc = window.document, life = createViewLifetime(window);
  let dragging: string | null = null;
  let dragPoint: { readonly x: number; readonly y: number } | null = null;
  let sceneDrop: SceneDropBoundary | null = null;
  let dragFrame: number | null = null;
  let naming: {
    readonly sceneId: string | null;
    readonly beatId: string;
    readonly line: HTMLFormElement;
    readonly input: HTMLInputElement;
    readonly save: (name: string, focus: boolean) => void;
    readonly returnTo: HTMLElement | null;
    readonly settle: (focus: boolean) => void;
  } | null = null;
  let pointerAway = false;
  const animations = new Map<HTMLElement, Animation>();
  const header = (id: string) => shownSceneHeader(doc, id);
  const reference = typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS ? watchSceneUi(life, doc, () => sceneDrop) : null;
  function clearDrop(): void {
    reference?.beat(null);
    doc.querySelectorAll(".section-drop-before,.section-drop-after").forEach(el => el.classList.remove("section-drop-before", "section-drop-after"));
  }
  function finishDrag(): void {
    dragging = null; dragPoint = null; sceneDrop = null;
    if (dragFrame !== null) window.cancelAnimationFrame(dragFrame);
    dragFrame = null;
    clearDrop(); ports.stopScroll();
  }
  function liveName(): boolean {
    if (!naming?.line.isConnected || !doc.getElementById("rows")?.contains(naming.line)) return false;
    const state = ports.document.current();
    if (!state) return false;
    if (naming.sceneId !== null) return sceneGroups(state).some(group => group.scene.id === naming?.sceneId)
      && !!header(naming.sceneId)?.contains(naming.line);
    if (!state.rows.some(row => row.id === naming?.beatId)) return false;
    const automatic = naming.line.closest(".section-header");
    return automatic ? automatic === header("") && state.rows[0]?.id === naming.beatId
      : naming.line.nextElementSibling?.getAttribute("data-id") === naming.beatId;
  }
  function animateName(line: HTMLElement, closing: boolean, removed: () => void = () => {}): void {
    const height = line.getBoundingClientRect().height;
    const margin = window.getComputedStyle(line).marginTop;
    animations.get(line)?.cancel();
    animations.delete(line);
    if (!line.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      if (closing) { line.remove(); removed(); }
      return;
    }
    const animation = line.animate([
      { height: closing ? height + "px" : "0px", marginTop: closing ? margin : "0px", opacity: closing ? 1 : 0 },
      { height: closing ? "0px" : height + "px", marginTop: closing ? "0px" : margin, opacity: closing ? 0 : 1 }
    ], { duration: 150, easing: "ease-in-out" });
    animations.set(line, animation);
    animation.onfinish = () => {
      animations.delete(line);
      if (closing) { line.remove(); removed(); }
    };
  }
  function cancelName(motion = false, restoreFocus = true): void {
    const line = naming?.line, previous = naming?.returnTo;
    const returnTo = previous?.isConnected ? previous : line?.closest(".section-header")?.querySelector<HTMLElement>(".section-name");
    naming = null;
    const restore = (): void => {
      if (restoreFocus && !naming && returnTo?.isConnected &&
        (doc.activeElement === doc.body || !!line?.contains(doc.activeElement))) returnTo.focus();
    };
    if (line) {
      line.inert = true;
      if (motion) animateName(line, true, restore);
      else { animations.get(line)?.cancel(); animations.delete(line); line.remove(); }
    }
    if (restoreFocus && returnTo?.isConnected && !motion) returnTo.focus();
  }
  function nameAt(parent: Element, sceneId: string | null, beatId: string, value: string, save: (name: string, focus: boolean) => void, stay = false): void {
    if (!parent.isConnected) return;
    cancelName();
    if (naming) return;
    const returnTo = doc.activeElement as HTMLElement | null;
    const made = doc.createElement("form");
    made.className = "section-rename";
    const input = doc.createElement("input");
    input.type = "text"; input.defaultValue = value;
    input.maxLength = 200;
    input.setAttribute("aria-label", "Scene name");
    made.append(input);
    input.addEventListener("beforeinput", () => startTyping(input));
    input.addEventListener("input", () => showStoredAgain(input));
    function settle(focus: boolean): void {
      if (naming?.line !== made) return;
      if (!liveName()) { cancelName(false, false); return; }
      if (!input.value.trim()) { if (!focus) cancelName(true, false); return; }
      if (!ports.edits.allowed()) return;
      const name = input.value;
      cancelName(false, false);
      tellReplaced(ports, sceneId, input, () => save(name, focus));
    }
    made.addEventListener("submit", event => {
      event.preventDefault();
      settle(true);
    });
    // why: Removing the focused line blurs before detaching it; only a real focus transfer may save here.
    input.addEventListener("blur", event => { if (!pointerAway && event.relatedTarget) settle(false); });
    made.addEventListener("keydown", event => {
      if (naming?.line !== made || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        cancelName();
      }
    });
    const heading = parent.matches(".section-header") ? parent.querySelector('[role="heading"]') : null;
    if (heading) heading.append(made); else parent.before(made);
    naming = { sceneId, beatId, line: made, input, save, returnTo, settle };
    if (!value) animateName(made, false);
    input.focus({ preventScroll: stay });
    if (!stay) input.select();
  }
  function rename(id: string, parent: Element, stay = false): void {
    const state = ports.document.current();
    const scene = state && sceneGroups(state).find(group => group.scene.id === id)?.scene;
    if (!scene) return;
    nameAt(parent, id, sceneFirstBeatId(scene), scene.name, (name, focus) => {
      ports.edits.run(renameSceneCommand(id, name));
      if (focus) header(id)?.querySelector<HTMLButtonElement>(".section-name")?.focus();
    }, stay);
  }
  function saveOpenName(input: HTMLInputElement): void {
    const open = naming, name = input.value.trim();
    if (!open || !ports.edits.allowed()) return;
    if (!name) { input.value = input.defaultValue; return; }
    const held = holdBox(input);
    naming = null;
    tellReplaced(ports, open.sceneId, input, () => open.save(name, false));
    const state = ports.document.current();
    const scene = state && (open.sceneId === null ? sceneBeforeBeat(state, open.beatId)
      : sceneGroups(state).find(group => group.scene.id === open.sceneId)?.scene);
    const parent = scene && sameName(scene.name, name) ? header(scene.id) : null;
    if (!scene || !parent) { naming = open; return; }
    animations.get(open.line)?.cancel(); animations.delete(open.line); open.line.remove();
    parent.querySelector<HTMLElement>(".section-name")?.focus({ preventScroll: true });
    rename(scene.id, parent, true);
    for (const [line, animation] of animations) if (parent.contains(line)) { animation.cancel(); animations.delete(line); }
    returnBox(parent.querySelector<HTMLInputElement>(".section-rename input"), held, true);
  }
  const boxes = openBoxGroup({ boxes: () => naming && liveName() ? [naming.input] : [], name: input => sceneBoxName(naming?.sceneId ?? null, input), commit: saveOpenName });
  function reset(): void {
    cancelName();
    for (const [line, animation] of animations) { animation.cancel(); line.remove(); }
    animations.clear(); finishDrag();
    pointerAway = false;
  }
  const Observer = doc.defaultView?.MutationObserver;
  const rows = doc.getElementById("rows");
  if (Observer && rows) {
    const observer = new Observer(() => {
      if (!naming || liveName()) return;
      const input = naming.input;
      const words = touched(input) && input.value.trim() ? input.value : "";
      cancelName(false, false);
      if (words) ports.notices.showAction("The scene is gone. Its name was not saved.", "warn", "Copy name",
        () => { void ports.clipboard.copyText(words); }, true);
      else ports.notices.show("The scene is gone.", "warn");
    });
    observer.observe(rows, { childList: true, subtree: true });
    life.release(() => observer.disconnect());
  }
  life.listen(doc, "pointerdown", event => {
    pointerAway = !!naming && !naming.line.contains(event.target);
  }, true);
  life.listen(doc, "pointercancel", () => { pointerAway = false; naming?.settle(false); });
  life.listen(window, "blur", () => { pointerAway = false; naming?.settle(false); });
  life.listen(doc, "click", event => {
    const target = event.target;
    const clickedHeader = target.closest<HTMLElement>(".section-header");
    const clickedId = clickedHeader?.getAttribute("data-section-id");
    const summary = target.closest<HTMLElement>(".section-more > summary");
    const openMenu = summary ? !summary.closest<HTMLDetailsElement>("details")?.open : false;
    pointerAway = false;
    if (naming && !naming.line.contains(target)) naming.settle(false);
    const liveHeader = clickedId !== undefined && clickedId !== null ? header(clickedId) : null;
    if (summary && clickedHeader !== liveHeader) {
      event.preventDefault();
      const menu = liveHeader?.querySelector<HTMLDetailsElement>(".section-more");
      if (menu) { menu.open = openMenu; menu.querySelector<HTMLElement>("summary")?.focus(); }
      return;
    }
    const beat = target.closest(".row[data-id]");
    if (beat) ports.focus.focusedRow(beat.getAttribute("data-id") ?? "");
    const add = target.closest('[data-action="add-section"]');
    const action = target.closest("[data-section-action]")?.getAttribute("data-section-action");
    const button = add ?? (action && liveHeader?.querySelector<HTMLElement>('[data-section-action="' + cssAttr(action) + '"]'));
    if (!button) {
      if (!target.closest(".section-more")) doc.querySelectorAll<HTMLDetailsElement>(".section-more[open]").forEach(menu => { menu.open = false; });
      return;
    }
    const state = ports.document.current();
    if (!state) return;
    const divider = liveHeader;
    const id = divider?.getAttribute("data-section-id");
    if (action === "fold" && id) {
      withFoldMotion(id, () => { ports.scenes.toggle(id); });
      header(id)?.querySelector<HTMLButtonElement>(".section-fold")?.focus();
      return;
    }
    if (!ports.edits.allowed()) return;
    if (add) {
      const row = state.rows.find(item => item.id === add.getAttribute("data-id"));
      if (!row) { ports.notices.show("Add a beat before creating a scene.", "warn"); return; }
      closeRowMenus();
      beat?.querySelector<HTMLElement>(".row-more")?.focus();
      const existing = sceneBeforeBeat(state, row.id);
      if (existing) { const parent = header(existing.id); if (parent) rename(existing.id, parent); return; }
      nameAt(beat ?? add.parentElement ?? add, null, row.id, "", (name, focus) => {
        const created = ports.ids.id("section");
        ports.edits.run(addSceneCommand(row.id, created, name));
        if (focus) header(created)?.querySelector<HTMLButtonElement>(".section-name")?.focus();
      });
      return;
    }
    if (action === "name-automatic" && divider) {
      const automatic = ports.document.numbering().scenes.find(scene => scene.id === null);
      const first = automatic && state.rows[automatic.start];
      if (!first) return;
      nameAt(divider, null, first.id, "", (name, focus) => {
        const created = ports.ids.id("section");
        ports.edits.run(addSceneCommand(first.id, created, name));
        if (focus) header(created)?.querySelector<HTMLButtonElement>(".section-name")?.focus();
      });
      return;
    }
    if (!id || !divider) return;
    divider.querySelector<HTMLDetailsElement>("details")?.removeAttribute("open");
    if (action === "rename") {
      divider.querySelector<HTMLElement>(".section-name")?.focus();
      rename(id, divider);
    }
    else if (action === "remove") {
      ports.edits.run(removeSceneCommand(id));
    }
    else if (action === "up" || action === "down") {
      const groups = sceneGroups(state), index = groups.findIndex(group => group.scene.id === id);
      const targetGroup = groups[index + (action === "up" ? -1 : 1)];
      if (targetGroup) ports.edits.run(moveSceneCommand(id, targetGroup.scene.id, action === "down"));
      header(id)?.querySelector<HTMLButtonElement>(".section-name")?.focus();
    }
  });
  function dropTarget(event: Pick<DragEvent, "target" | "clientY">): SceneDropBoundary | null {
    const target = event.target as Element | null, state = ports.document.current();
    if (!state || !target?.closest) return null;
    const divider = target.closest(".section-header"), row = target.closest(".row[data-id]");
    if (dragging) {
      const rows = doc.getElementById("rows"), add = doc.querySelector(".add-row-bar");
      if (!rows || (!rows.contains(target) && !add?.contains(target) && target !== rows.parentElement)) return null;
      const boundaries: SceneDropBoundary[] = sceneGroups(state).flatMap(group => {
        const shown = header(group.scene.id);
        return shown && rows.contains(shown) ? [{
          id: group.scene.id, firstBeatId: sceneFirstBeatId(group.scene), after: false, marker: shown
        }] : [];
      });
      const automatic = header("");
      const firstBeat = state.rows[0];
      if (automatic && firstBeat && rows.contains(automatic) && ports.document.numbering().scenes[0]?.id === null) {
        boundaries.unshift({ id: "", firstBeatId: firstBeat.id, after: false, marker: automatic });
      }
      if (divider) return boundaries.find(boundary => boundary.marker === divider) ?? null;
      const last = boundaries.at(-1), end = rows.lastElementChild;
      if (!last || !end) return null;
      const scriptEnd = { ...last, after: true, marker: end };
      if (add?.contains(target)) return scriptEnd;
      const first = rows.firstElementChild;
      if (!first || event.clientY < first.getBoundingClientRect().top - (parseFloat(window.getComputedStyle(first).marginTop) || 0)) return null;
      boundaries.push(scriptEnd);
      let nearest = null, distance = Infinity;
      for (const boundary of boundaries) {
        const bounds = boundary.marker.getBoundingClientRect();
        if (bounds.height <= 0 || !Number.isFinite(bounds.top) || !Number.isFinite(bounds.bottom)) continue;
        const delta = Math.abs(event.clientY - (boundary.after ? bounds.bottom : bounds.top));
        if (delta < distance) { nearest = boundary; distance = delta; }
      }
      return nearest;
    }
    if (divider?.getAttribute("data-section-id") === "") {
      const automatic = ports.document.numbering().scenes.find(scene => scene.id === null);
      const first = automatic && state.rows[automatic.start];
      return first ? { id: "", firstBeatId: first.id, after: false, marker: divider } : null;
    }
    const id = divider?.getAttribute("data-section-id") ?? (row && sceneForBeat(state, row.getAttribute("data-id") ?? "")?.id);
    const group = id && sceneGroups(state).find(item => item.scene.id === id);
    const shown = id && header(id);
    if (!group || !shown) return null;
    const bounds = (divider ?? row ?? shown).getBoundingClientRect();
    return { id: group.scene.id, firstBeatId: sceneFirstBeatId(group.scene), after: event.clientY > bounds.top + bounds.height / 2, marker: shown };
  }
  function updateSceneDrop(target: EventTarget | null): boolean {
    clearDrop();
    sceneDrop = dragPoint && ports.edits.allowed() ? dropTarget({ target, clientY: dragPoint.y }) : null;
    if (!sceneDrop) { ports.stopScroll(); return false; }
    sceneDrop.marker.classList.add(sceneDrop.after ? "section-drop-after" : "section-drop-before");
    return true;
  }
  function scheduleDragFrame(): void {
    if (dragFrame !== null || !dragging || !dragPoint || typeof window.requestAnimationFrame !== "function") return;
    dragFrame = window.requestAnimationFrame(() => {
      dragFrame = null;
      if (!dragging || !dragPoint) return;
      updateSceneDrop(doc.elementFromPoint(dragPoint.x, dragPoint.y));
      scheduleDragFrame();
    });
  }
  life.listen(doc, "dragstart", event => {
    if (!(event.target instanceof Element)) return;
    const grip = event.target.closest(".section-grip");
    if (!grip) return;
    if (!ports.edits.allowed()) { event.preventDefault(); return; }
    dragging = grip.closest(".section-header")?.getAttribute("data-section-id") ?? null;
    dragPoint = null; sceneDrop = null;
    const drag = event as unknown as DragEvent;
    if (drag.dataTransfer && dragging) {
      drag.dataTransfer.effectAllowed = "move";
      drag.dataTransfer.setData("application/x-splitpage-section", dragging);
    }
    event.stopImmediatePropagation();
  }, true);
  life.listen(doc, "dragover", event => {
    const drag = event as unknown as DragEvent;
    if (dragging) {
      dragPoint = { x: drag.clientX, y: drag.clientY };
      if (updateSceneDrop(event.target)) {
        event.preventDefault(); event.stopImmediatePropagation();
        ports.scroll(drag.clientX, drag.clientY);
      }
      scheduleDragFrame();
      return;
    }
    const target = dropTarget(drag);
    const beatOverHeader = !!ports.drag.dragging() && !!(event.target as Element | null)?.closest?.(".section-header");
    if (!beatOverHeader) return;
    clearDrop();
    if (!target || !ports.edits.allowed()) { ports.stopScroll(); return; }
    event.preventDefault(); event.stopImmediatePropagation();
    target.marker.classList.add("section-drop-before");
    reference?.beat(target.marker);
    ports.scroll(drag.clientX, drag.clientY);
  }, true);
  life.listen(doc, "drop", event => {
    if (dragging) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (sceneDrop?.marker.isConnected && ports.edits.allowed()) {
        const opening = sceneDrop.id ? undefined : { beat: sceneDrop.firstBeatId, id: ports.ids.id("section") };
        ports.edits.run(moveSceneCommand(dragging, sceneDrop.id, sceneDrop.after, opening));
      }
      ports.drag.end(); finishDrag();
      return;
    }
    const target = dropTarget(event as unknown as DragEvent), beat = ports.drag.dragging();
    if (!(beat && (event.target as Element | null)?.closest?.(".section-header")) || !target || !ports.edits.allowed()) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const beats = ports.drag.draggingIds?.() ?? [];
    if (beats.length > 1) ports.edits.run(moveBeatsCommand(beats, target.firstBeatId, false, target.id));
    else ports.edits.run(moveBeatCommand(beat, target.firstBeatId, false, target.id));
    ports.drag.end(); finishDrag();
  }, true);
  life.listen(doc, "dragend", finishDrag, true);
  life.listen(doc, "keydown", event => {
    if (event.key !== "Escape") return;
    const menu = event.target.closest?.<HTMLDetailsElement>(".section-more[open]");
    if (!menu) return;
    event.preventDefault(); event.stopPropagation();
    menu.open = false;
    menu.querySelector<HTMLElement>("summary")?.focus();
  });
  return {
    hint(id, text) {
      const active = id ? header(id) : null;
      reference?.hint(active);
      showSceneHint(doc, active, text);
    },
    boxes,
    reset,
    dispose() { life.dispose(); reset(); }
  };
}
