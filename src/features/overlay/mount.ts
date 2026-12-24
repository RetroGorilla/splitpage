import { createViewLifetime } from "../common/view-lifetime.ts";
import { fileConflictTarget } from "../common/dialog-focus.ts";
import { escapeClosesSidePanel, inFront } from "../../application/screen.ts";
import type { ScreenState } from "../../application/screen.ts";
import { SIDE_PANEL_IDS } from "../../application/preferences/panel-widths.ts";
import { writerFocusTarget } from "../common/writer-focus.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

const SCRIPT_SURFACE = "#rows .cell-editable, #writer-doc";

export interface OverlayPorts {
  readonly screen: () => ScreenState;
  readonly closeRowMenus: () => void;
  readonly selectedKeys: () => readonly string[];
  readonly clearProductionSelection: () => void;
  readonly renderProduction: () => void;
  readonly closeCommentComposer: (cancelled: boolean) => void;
  readonly closeSidePanel: (id: string) => void;
  readonly findOpen: () => boolean;
  readonly closeFind: () => void;
  readonly writerOpen: () => boolean;
  readonly paintingScreen: () => boolean;
  readonly hasTagGhost: () => boolean;
  readonly hideTagGhost: () => void;
  readonly closeWriter: () => void;
  readonly focus: (target: HTMLElement) => void;
}

export interface OverlayMount {
  readonly mountToolbar: () => void;
  readonly mountCommentsEscape: () => void;
  readonly mountWriterBar: () => void;
  readonly mountWriterFocus: () => void;
  readonly dispose: () => void;
}

export function mountOverlay(mount: { window: Window; ports: OverlayPorts }): OverlayMount {
  const win = mount.window;
  const doc = win.document;
  const ports = mount.ports;
  const life = createViewLifetime(win, () => true);
  const { listen } = life;
  const stages = new Set<string>();
  let scriptSpot: { readonly cell: HTMLElement; readonly range: Range | null } | null = null;
  function stage(name: string, install: () => void): void {
    if (!life.active() || stages.has(name)) return;
    stages.add(name);
    install();
  }
  function openSidePanel(): HTMLElement | null {
    for (const id of SIDE_PANEL_IDS) {
      const panel = doc.getElementById(id);
      if (panel && !panel.hidden) return panel;
    }
    return null;
  }
  function backToScript(): void {
    const spot = scriptSpot;
    if (!spot || !spot.cell.isConnected) return;
    ports.focus(spot.cell);
    if (!spot.range || !spot.cell.contains(spot.range.startContainer)) return;
    const selection = win.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(spot.range);
  }
  life.release(() => { scriptSpot = null; });
  function holdsTypedText(panel: HTMLElement, target: EventTarget | null): boolean {
    const field = target as HTMLElement | null;
    if (!field || typeof field.nodeType !== "number" || !panel.contains(field)) return false;
    if (field.matches?.("input, textarea")) return (field as HTMLInputElement).value.trim() !== "";
    const box = field.closest?.('[contenteditable="true"], [contenteditable=""]');
    return !!box && panel.contains(box) && (box.textContent ?? "").trim() !== "";
  }
  listen(doc, "mousedown", function (e) {
    if (!e.target?.closest?.(".row-menu-wrap") && !fileConflictTarget(e.target)) ports.closeRowMenus();
  }, true);
  return {
    mountToolbar: () => stage("toolbar", () => {
      listen(doc.querySelector(".toolbar"), "mousedown", function (e) {
        if (e.target?.closest?.(".btn")) e.preventDefault();
      });
    }),
    mountCommentsEscape: () => stage("comments", () => {
      listen(win, "keydown", function (e) {
        if (e.key !== "Escape") return;
        if (ports.selectedKeys().length && doc.getElementById("production-panel")?.hidden === false) {
          e.preventDefault();
          ports.clearProductionSelection();
          ports.renderProduction();
          return;
        }
        if (doc.getElementById("comment-modal")?.hidden === false) { e.preventDefault(); ports.closeCommentComposer(true); return; }
        const panel = openSidePanel();
        const find = ports.findOpen();
        if ((!panel && !find) || !escapeClosesSidePanel({
          screen: ports.screen(),
          used: e.defaultPrevented,
          composing: e.isComposing,
          nearerOpen: !!e.target?.closest?.(".toast") || ports.hasTagGhost() ||
            (!find && doc.getElementById("tagging-help")?.hidden === false)
        })) return;
        if (find) {
          if (!e.target?.closest?.(SCRIPT_SURFACE) && !panel?.contains(e.target)) return;
          e.preventDefault();
          ports.closeFind();
          return;
        }
        if (!panel) return;
        e.preventDefault();
        if (holdsTypedText(panel, e.target)) {
          // why: other panel editors can submit or discard drafts on blur
          if (!e.target.matches("#gear-quickadd-input, #broll-add-input")) return;
          backToScript();
          if (doc.activeElement === e.target) e.target.blur();
          return;
        }
        const fromPanel = panel.contains(doc.activeElement);
        ports.closeSidePanel(panel.id);
        if (fromPanel) backToScript();
      });
      listen(doc, "focusout", function (e) {
        const cell = e.target?.closest?.<HTMLElement>(SCRIPT_SURFACE);
        if (!cell) return;
        const selection = win.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        scriptSpot = { cell, range: range && cell.contains(range.startContainer) ? range.cloneRange() : null };
      });
    }),
    mountWriterBar: () => stage("writer-bar", () => {
      listen(doc.querySelector(".writer-bar"), "mousedown", function (e) {
        if (e.target?.closest?.(".wr-fmt")) e.preventDefault();
      });
    }),
    mountWriterFocus: () => stage("writer-focus", () => {
      listen(doc, "focusin", function (e) {
        if (!ports.writerOpen() || ports.paintingScreen()) return;
        if (inFront(["dialog", "launcher", "tour", "prompter"], ports.screen())) return;
        const el = e.target;
        if (!el?.closest) return;
        if (el.closest("#writer")) return;
        if (el.closest(".topbar, #phone-bar, #comments-panel, #beat-panel, #wpm-editor, #identity-editor, #tag-edit-action, .tag-field")) return;
        if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && el.closest("#shared-popover")) return;
        if (el.closest(".toast")) return;
        const back = writerFocusTarget(doc);
        if (back) ports.focus(back);
      });
      listen(win, "keydown", function (e) {
        if (!ports.writerOpen() || e.key !== "Escape" || e.defaultPrevented) return;
        if (inFront(["dialog"], ports.screen())) return;
        if (ports.hasTagGhost()) { ports.hideTagGhost(); return; }
        ports.closeWriter();
      });
    }),
    dispose: life.dispose
  };
}
