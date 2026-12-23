import { createViewLifetime } from "../common/view-lifetime.ts";

interface PanelsPorts {
  readonly ids: readonly string[];
  readonly readWidth: (id: string) => number;
  readonly defaultWidth: (id: string) => number;
  readonly clampWidth: (width: number, id: string) => number;
  readonly applyWidth: (id: string, width: number) => void;
  readonly saveWidth: (id: string, width: number) => void;
}

export function mountPanels(mount: { window: Window; ports: PanelsPorts }): { dispose: () => void } {
  const { window, ports } = mount;
  const document = window.document;
  const life = createViewLifetime(window);
  for (const id of ports.ids) {
    const panel = document.getElementById(id);
    const handle = document.getElementById(id + "-resize-handle");
    if (!panel || !handle) continue;
    ports.applyWidth(id, ports.readWidth(id));
    let drag: ReturnType<typeof createViewLifetime> | undefined;
    let startX = 0;
    let startWidth = ports.defaultWidth(id);
    function end(): void {
      drag?.dispose();
      drag = undefined;
      handle?.classList.remove("is-dragging");
      document.body.classList.remove("is-panel-resizing");
    }
    life.release(end);
    life.listen(handle, "mousedown", down);
    life.listen(handle, "touchstart", down, { passive: false });
    life.listen(handle, "dblclick", () => {
      ports.saveWidth(id, ports.defaultWidth(id));
      ports.applyWidth(id, ports.readWidth(id));
    });
    function down(event: Event): void {
      end();
      drag = createViewLifetime(window);
      startX = x(event);
      startWidth = ports.readWidth(id);
      handle?.classList.add("is-dragging");
      document.body.classList.add("is-panel-resizing");
      const move = (event: Event): void => {
        if (!panel?.isConnected || !handle?.isConnected) { end(); return; }
        ports.applyWidth(id, ports.clampWidth(startWidth + startX - x(event), id));
      };
      const up = (): void => {
        end();
        if (!panel?.isConnected) return;
        const width = parseFloat(window.getComputedStyle(panel).getPropertyValue("--panel-width")) || ports.defaultWidth(id);
        const capped = ports.clampWidth(width, id);
        ports.saveWidth(id, capped);
        if (capped !== width) ports.applyWidth(id, capped);
      };
      drag.listen(document, "mousemove", move);
      drag.listen(document, "mouseup", up);
      drag.listen(document, "touchmove", move, { passive: false });
      drag.listen(document, "touchend", up);
      drag.listen(document, "touchcancel", up);
      event.preventDefault();
    }
  }
  life.listen(window, "resize", () => {
    if (document.body.classList.contains("is-panel-resizing")) return;
    for (const id of ports.ids) {
      const panel = document.getElementById(id);
      if (panel && !panel.hidden) ports.applyWidth(id, ports.readWidth(id));
    }
  });
  return { dispose: life.dispose };
}

function x(event: Event & { readonly touches?: TouchList; readonly clientX?: number }): number {
  const touch = event.touches?.[0];
  return touch ? touch.clientX : Number(event.clientX);
}
