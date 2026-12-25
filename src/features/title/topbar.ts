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
  (function setupToolbarLabels() {
    const buttons = document.querySelectorAll<HTMLElement>(".toolbar .panel-toggle, .toolbar .btn-mode");
    if (!buttons.length) return;
    function measure() {
      if (!life.active()) return;
      buttons.forEach(function (btn) {
        const label = btn.querySelector(".btn-label");
        if (!label) return;
        const range = document.createRange();
        range.selectNodeContents(label);
        const w = range.getBoundingClientRect().width;
        if (w > 0) btn.style.setProperty("--label-w", w + "px");
      });
    }
    function closedBox(el: Element) {
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      return { left: r.left - (parseFloat(cs.marginLeft) || 0),
               right: r.right + (parseFloat(cs.marginRight) || 0) };
    }
    function settleReach(btn: HTMLElement) {
      const label = btn.querySelector(".btn-label");
      if (!label) return;
      const growsRight = btn.id === "btn-production" || btn.id === "btn-gear";
      const own = closedBox(btn);
      const text = parseFloat(btn.style.getPropertyValue("--label-w")) || 0;
      const reach = text + (btn.classList.contains("btn-mode") ? 6 : 5);
      let extra = 0;
      let best = Infinity;
      document.querySelectorAll(".toolbar .panel-toggle").forEach(function (other) {
        if (other === btn) return;
        const b = closedBox(other);
        const gap = growsRight ? b.right - (own.right + reach) : (own.left - reach) - b.left;
        const into = growsRight ? (own.right + reach) - b.left > 5 : b.right - (own.left - reach) > 5;
        if ((growsRight ? b.left >= own.right - 0.5 : b.right <= own.left + 0.5) && into && gap >= -0.5 && gap < best) best = gap;
      });
      if (best !== Infinity) extra = Math.max(0, best);
      btn.style.setProperty("--label-x", extra + "px");
    }
    measure();
    try { document.fonts.ready.then(measure); } catch (e) {}
    const toolbar = document.querySelector(".toolbar");
    const row = document.querySelector(".topbar-row");
    let lastWidth = -1;
    let jumpFrame = 0;
    life.release(function () {
      if (jumpFrame) window.cancelAnimationFrame(jumpFrame);
      if (toolbar) toolbar.classList.remove("is-width-jump");
      buttons.forEach(function (btn) { btn.classList.remove("is-label-open"); });
    });
    function widthNow(w: number) {
      flow.refresh();
      const jump = lastWidth >= 0 && Math.abs(w - lastWidth) > 24;
      lastWidth = w;
      if (!jump || !toolbar) return;
      toolbar.classList.add("is-width-jump");
      if (jumpFrame) window.cancelAnimationFrame(jumpFrame);
      jumpFrame = window.requestAnimationFrame(function () {
        jumpFrame = window.requestAnimationFrame(function () {
          jumpFrame = 0;
          toolbar.classList.remove("is-width-jump");
        });
      });
    }
    if (row && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(function (entries) {
        if (!life.active()) return;
        const entry = entries[entries.length - 1];
        if (entry) widthNow(entry.contentRect.width);
      });
      observer.observe(row);
      life.release(function () { observer.disconnect(); });
    } else {
      listen(window, "resize", function () { widthNow(window.innerWidth); });
    }
    buttons.forEach(function (btn) {
      if (btn.id === "btn-write") return;
      listen(btn, "pointerenter", function (e) {
        if ("pointerType" in e && e.pointerType === "touch") return;
        settleReach(btn);
        btn.classList.add("is-label-open");
      });
      listen(btn, "focus", function () { settleReach(btn); });
      listen(btn, "pointerleave", function () {
        btn.classList.remove("is-label-open");
      });
    });
  })();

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
