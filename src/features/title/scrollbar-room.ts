import { createViewLifetime } from "../common/view-lifetime.ts";

export function measureScrollbar(document: Document): number {
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:absolute;top:-200px;left:0;width:100px;height:100px;overflow-y:scroll;visibility:hidden;pointer-events:none";
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width > 0 ? width : 0;
}

export function mountScrollbarRoom(window: Window): { refresh: () => void; dispose: () => void } {
  const root = window.document.documentElement;
  const topbar = window.document.querySelector<HTMLElement>(".topbar");
  const life = createViewLifetime(window);
  let shown = "";
  let shownTop = "";
  let ratio = 0;

  function refreshTopbar(): void {
    if (!life.active() || !topbar) return;
    const value = topbar.offsetHeight + "px";
    if (value === shownTop) return;
    shownTop = value;
    // why: a custom property set on the root restyles every element, and only body's scroll bar reads this one
    window.document.body.style.setProperty("--topbar-height", value);
  }

  function refreshScrollbar(): void {
    ratio = window.devicePixelRatio;
    const value = measureScrollbar(window.document) + "px";
    if (value === shown) return;
    shown = value;
    root.style.setProperty("--scrollbar-size", value);
  }

  function refresh(): void {
    if (!life.active()) return;
    refreshTopbar();
    refreshScrollbar();
  }

  const Observer = (window as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  const observed = !!topbar && typeof Observer === "function";
  // why: the probe and the height read each force a layout, and only a new pixel ratio changes the bar's width
  life.listen(window, "resize", function () {
    if (!life.active()) return;
    if (!observed) refreshTopbar();
    if (window.devicePixelRatio !== ratio) refreshScrollbar();
  });
  if (topbar && typeof Observer === "function") {
    const observer = new Observer(refreshTopbar);
    observer.observe(topbar);
    life.release(function () { observer.disconnect(); });
  }
  life.release(function () {
    root.style.removeProperty("--scrollbar-size");
    window.document.body.style.removeProperty("--topbar-height");
  });
  refresh();
  return { refresh, dispose: life.dispose };
}
