import { cssDurationMs } from "../common/css-duration.ts";
import { headerParts, measureParts, playParts, stopHeaderGlide } from "../common/header-glide.ts";
import { listMotionOK } from "../common/list-motion.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { mountFlowTopbar } from "./flow-topbar.ts";
import { mountFlowSeg } from "./flow-seg.ts";
import type { FlowSegPorts } from "./flow-seg.ts";
import { mountScrollbarRoom } from "./scrollbar-room.ts";
import { mountTopbarFit } from "./topbar-fit.ts";

export function mountTopbar({ window, steps }: { window: Window; steps?: FlowSegPorts }) {
  const document = window.document;
  const life = createViewLifetime(window);
  const { listen } = life;
  const flow = mountFlowTopbar(window);
  life.release(flow.dispose);
  life.release(mountScrollbarRoom(window).dispose);
  life.release(mountTopbarFit(window).dispose);
  if (steps) life.release(mountFlowSeg(window, steps).dispose);
  const row = document.querySelector(".topbar-row");
  if (row && typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(function () {
      if (life.active()) flow.refresh();
    });
    observer.observe(row);
    life.release(function () { observer.disconnect(); });
  } else {
    listen(window, "resize", flow.refresh);
  }

  const titleInput = document.querySelector<HTMLInputElement>("#doc-title");
  if (titleInput) {
    listen(titleInput, "mouseenter", function () {
      titleInput.title = titleInput.value || "";
    });
  }

  (function setupCondensingTopbar() {
    const topbarElement = document.querySelector<HTMLElement>(".topbar");
    if (!topbarElement) return;
    const topbar: HTMLElement = topbarElement;

    const ENTER_AT = 64;
    const LEAVE_AT = 24;
    let condensed = false;
    let queued = false;
    let playing: Animation[] = [];
    let sheddingTimer = 0;
    let scrollFrame = 0;
    life.release(function () {
      if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
      stopPlaying();
      topbar.classList.remove("is-condensed", "is-condensing");
    });

    function stopPlaying() {
      for (const animation of playing) {
        try { animation.cancel(); } catch (e) {}
      }
      playing = [];
      stopHeaderGlide(headerParts(topbar));
      if (sheddingTimer) { window.clearTimeout(sheddingTimer); sheddingTimer = 0; }
    }

    function setCondensed(next: boolean, animate: boolean) {
      const parts = animate ? headerParts(topbar) : null;
      const before = parts ? measureParts(window, parts) : null;
      const yBefore = scrollTop();
      stopPlaying();

      condensed = next;
      topbar.classList.toggle("is-condensed", next);
      topbar.classList.toggle("is-condensing", next && !!animate);

      topbar.getBoundingClientRect();
      if (scrollTop() !== yBefore) window.scrollTo(window.scrollX || 0, yBefore);

      if (!parts || !before) return;

      playing = playParts(window, parts, before);
      if (next) {
        sheddingTimer = window.setTimeout(function () {
          sheddingTimer = 0;
          topbar.classList.remove("is-condensing");
        }, cssDurationMs(window, "--dur-move", 180));
      }
    }

    function scrollTop() {
      return window.scrollY || document.documentElement.scrollTop || 0;
    }

    function applyCondensedState(animate: boolean) {
      queued = false;
      const y = scrollTop();
      if (!condensed && y > ENTER_AT) setCondensed(true, animate && listMotionOK(window));
      else if (condensed && y < LEAVE_AT) setCondensed(false, animate && listMotionOK(window));
    }

    function onScroll() {
      if (queued) return;
      queued = true;
      scrollFrame = window.requestAnimationFrame(function () {
        scrollFrame = 0;
        if (life.active()) applyCondensedState(true);
      });
    }

    listen(window, "scroll", onScroll, { passive: true });
    applyCondensedState(false);
  })();
  return { refreshWriterChrome: flow.refresh, dispose: life.dispose };
}
