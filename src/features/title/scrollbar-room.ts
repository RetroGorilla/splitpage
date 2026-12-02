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
  const life = createViewLifetime(window);
  let shown = "";

  function refresh(): void {
    if (!life.active()) return;
    const value = measureScrollbar(window.document) + "px";
    if (value === shown) return;
    shown = value;
    root.style.setProperty("--scrollbar-size", value);
  }

  life.listen(window, "resize", refresh);
  life.release(function () { root.style.removeProperty("--scrollbar-size"); });
  refresh();
  return { refresh, dispose: life.dispose };
}
