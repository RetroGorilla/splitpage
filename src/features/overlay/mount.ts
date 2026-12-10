import { createViewLifetime } from "../common/view-lifetime.ts";
import { inFront } from "../../application/screen.ts";
import type { ScreenState } from "../../application/screen.ts";
import { writerFocusTarget } from "../common/writer-focus.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

export interface OverlayPorts {
  readonly screen: () => ScreenState;
  readonly closeRowMenus: () => void;
  readonly selectedKeys: () => readonly string[];
  readonly clearProductionSelection: () => void;
  readonly renderProduction: () => void;
  readonly closeCommentComposer: (cancelled: boolean) => void;
  readonly closeCommentsPanel: () => void;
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
  function stage(name: string, install: () => void): void {
    if (!life.active() || stages.has(name)) return;
    stages.add(name);
    install();
  }
  listen(doc, "mousedown", function (e) {
    if (!e.target?.closest?.(".row-menu-wrap")) ports.closeRowMenus();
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
        if (doc.getElementById("comment-modal")?.hidden === false) ports.closeCommentComposer(true);
        else if (doc.getElementById("comments-panel")?.hidden === false) ports.closeCommentsPanel();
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
        if (el.closest(".topbar, #comments-panel, #beat-panel, #wpm-editor, #identity-editor, #tag-edit-action, .tag-field")) return;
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
