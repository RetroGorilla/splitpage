import { escapeHtml } from "../../core/document/text-policy.ts";
import { slotPoster } from "../common/gallery.ts";
import type { Slot } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";

interface ZoomPan {
  id: number;
  sx: number;
  sy: number;
  x: number;
  y: number;
}

interface ZoomState {
  w: number;
  h: number;
  s: number;
  x: number;
  y: number;
  full: boolean;
  pan: ZoomPan | null;
  moved: boolean;
}

export interface GalleryZoomContext {
  readonly slots: readonly Slot[];
  readonly shown: readonly number[];
  readonly selected: number;
}

export interface GalleryZoomPorts {
  readonly context: () => GalleryZoomContext | null;
  readonly pictureHtml: (slot: Slot) => string;
  readonly select: (slotIndex: number) => void;
  readonly returnFocus: () => void;
}

export interface GalleryZoom {
  readonly isOpen: () => boolean;
  readonly open: () => void;
  readonly close: (quiet?: boolean) => void;
  readonly refresh: () => void;
  readonly element: () => HTMLElement;
  readonly onKeydown: (e: KeyboardEvent) => void;
  readonly dispose: () => void;
}

const ZOOM_PAD = 48;

function zoomEl(): HTMLElement { return document.getElementById("gallery-zoom") as HTMLElement; }
function zoomStage(): HTMLElement { return document.getElementById("gallery-zoom-stage") as HTMLElement; }

function clampAxis(pos: number, size: number, room: number): number {
  return size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, pos));
}

export function createGalleryZoom(ports: GalleryZoomPorts): GalleryZoom {
  let state: ZoomState | null = null;
  let animTimer: ReturnType<typeof setTimeout> | null = null;
  let picture = "";
  const offs: (() => void)[] = [];
  let disposed = false;

  function zoomSlots(): number[] {
    const ctx = ports.context();
    if (!ctx) return [];
    return ctx.shown.filter(function (i) {
      const s = ctx.slots[i] as Slot;
      return !slotPoster(s) && !!(s.ref || s.dataUrl);
    });
  }

  function fitScale(current: ZoomState): number {
    const W = window.innerWidth, H = window.innerHeight;
    const pad = W < 600 ? 16 : ZOOM_PAD;
    return Math.min(1, (W - 2 * pad) / current.w, (H - 2 * pad) / current.h);
  }

  function zoomInfo(current: ZoomState): void {
    const ctx = ports.context() as GalleryZoomContext;
    const slot = ctx.slots[ctx.selected] as Slot;
    const pics = zoomSlots();
    const parts: string[] = [];
    if (current.w) parts.push('<span class="scene-gallery-zoom-dims">' + current.w + ' × ' + current.h + '</span>');
    if (slot.name) parts.push('<span class="scene-gallery-zoom-name">' + escapeHtml(slot.name) + '</span>');
    if (current.w) parts.push('<span>' + Math.round(current.s * 100) + '%</span>');
    if (pics.length > 1) parts.push('<span>' + (pics.indexOf(ctx.selected) + 1) + ' / ' + pics.length + '</span>');
    (document.getElementById("gallery-zoom-info") as HTMLElement).innerHTML = parts.join('<span aria-hidden="true">·</span>');
  }

  function layoutZoom(keep?: boolean): void {
    if (!state || !state.w || !state.h) return;
    const fit = fitScale(state);
    const big = fit < 1;
    if (!big) state.full = false;
    const s = state.full ? 1 : fit;
    if (!keep) {
      state.x = (window.innerWidth - state.w * s) / 2;
      state.y = (window.innerHeight - state.h * s) / 2;
    }
    state.s = s;
    state.x = clampAxis(state.x, state.w * s, window.innerWidth);
    state.y = clampAxis(state.y, state.h * s, window.innerHeight);
    const stage = zoomStage();
    const img = stage.querySelector<HTMLImageElement>("img");
    if (img) {
      img.style.width = state.w + "px";
      img.style.height = state.h + "px";
      img.style.transform = "translate(" + state.x + "px, " + state.y + "px) scale(" + s + ")";
    }
    stage.classList.toggle("can-zoom-in", big && !state.full);
    stage.classList.toggle("can-zoom-out", big && state.full);
    zoomInfo(state);
  }

  function altOf(slot: Slot, index: number): string { return slot.name || "Picture " + (index + 1); }

  function paintZoom(): void {
    const current = state as ZoomState;
    const ctx = ports.context() as GalleryZoomContext;
    const slot = ctx.slots[ctx.selected] as Slot;
    const stage = zoomStage();
    stage.innerHTML = picture = ports.pictureHtml(slot);
    const img = stage.querySelector<HTMLImageElement>("img") as HTMLImageElement;
    img.className = "scene-gallery-zoom-img";
    img.draggable = false;
    img.alt = altOf(slot, ctx.selected);
    current.full = false;
    current.w = slot.ref ? (slot.ref as ImageRef).width | 0 : 0;
    current.h = slot.ref ? (slot.ref as ImageRef).height | 0 : 0;
    const measure = function (): void {
      if (!state || img !== zoomStage().querySelector<HTMLImageElement>("img")) return;
      if (img.naturalWidth) { state.w = img.naturalWidth; state.h = img.naturalHeight; }
      layoutZoom();
    };
    if (img.complete && img.naturalWidth) measure();
    else {
      img.addEventListener("load", measure);
      if (current.w) layoutZoom();
    }
  }

  function resetStage(): void {
    if (animTimer !== null) { clearTimeout(animTimer); animTimer = null; }
    document.getElementById("gallery-zoom-stage")?.classList.remove("is-animating", "is-dragging");
  }

  function close(quiet?: boolean): void {
    if (!state) return;
    state = null;
    resetStage();
    zoomEl().hidden = true;
    zoomStage().innerHTML = "";
    if (!quiet) ports.returnFocus();
  }

  function open(): void {
    const ctx = ports.context();
    if (!ctx || zoomSlots().indexOf(ctx.selected) === -1) return;
    state = { w: 0, h: 0, s: 1, x: 0, y: 0, full: false, pan: null, moved: false };
    zoomEl().hidden = false;
    paintZoom();
    zoomEl().focus({ preventScroll: true });
  }

  function refresh(): void {
    if (!state) return;
    const ctx = ports.context();
    if (!ctx || zoomSlots().indexOf(ctx.selected) === -1) { close(); return; }
    const slot = ctx.slots[ctx.selected] as Slot;
    const img = zoomStage().querySelector<HTMLImageElement>("img");
    // why: the same picture painted again would lose the full-size view and a drag under way
    if (!img || ports.pictureHtml(slot) !== picture) { paintZoom(); return; }
    img.alt = altOf(slot, ctx.selected);
    zoomInfo(state);
  }

  function zoomTo(full: boolean, px: number, py: number): void {
    if (!state || !state.w || fitScale(state) >= 1 || state.full === full) return;
    const s1 = full ? 1 : fitScale(state);
    const u = (px - state.x) / state.s, v = (py - state.y) / state.s;
    state.full = full;
    state.x = px - u * s1;
    state.y = py - v * s1;
    const stage = zoomStage();
    stage.classList.add("is-animating");
    if (animTimer !== null) clearTimeout(animTimer);
    animTimer = setTimeout(function () { animTimer = null; stage.classList.remove("is-animating"); }, 260);
    layoutZoom(true);
  }

  function zoomStep(by: number): void {
    const ctx = ports.context();
    const pics = zoomSlots();
    if (!ctx || pics.length < 2) return;
    const k = pics.indexOf(ctx.selected);
    ports.select(pics[(k + by + pics.length) % pics.length] as number);
    paintZoom();
  }

  function onKeydown(e: KeyboardEvent): void {
    const k = e.key;
    if (k === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault();
      zoomStep(k === "ArrowRight" ? 1 : -1);
    } else if ((k === "Enter" || k === " ") && (e.target as Element) === zoomEl() && state) {
      e.preventDefault();
      zoomTo(!state.full, window.innerWidth / 2, window.innerHeight / 2);
    } else if (k === "Tab") {
      e.preventDefault();
      const closeBtn = document.getElementById("gallery-zoom-close");
      ((document.activeElement === closeBtn ? zoomEl() : closeBtn) as HTMLElement).focus({ preventScroll: true });
    }
  }

  function onClick(e: MouseEvent): void {
    e.stopPropagation();
    if (!state) return;
    if (state.moved) { state.moved = false; return; }
    if ((e.target as Element).closest("#gallery-zoom-close")) { close(); return; }
    if ((e.target as Element).classList.contains("scene-gallery-zoom-img") && fitScale(state) < 1) {
      zoomTo(!state.full, e.clientX, e.clientY);
      return;
    }
    if ((e.target as Element).classList.contains("scene-gallery-zoom-img")) return;
    close();
  }

  function onWheel(e: WheelEvent): void {
    if (!state) return;
    e.preventDefault();
    if (e.deltaY < 0) zoomTo(true, e.clientX, e.clientY);
    else if (e.deltaY > 0) zoomTo(false, e.clientX, e.clientY);
  }

  function onPointerDown(e: PointerEvent): void {
    if (!state || !state.full || e.button !== 0 || !(e.target as Element).classList.contains("scene-gallery-zoom-img")) return;
    e.preventDefault();
    state.pan = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: state.x, y: state.y };
    zoomStage().classList.remove("is-animating");
    state.moved = false;
  }

  function onPointerMove(e: PointerEvent): void {
    if (!state || !state.pan || e.pointerId !== state.pan.id) return;
    const dx = e.clientX - state.pan.sx, dy = e.clientY - state.pan.sy;
    if (!state.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    if (!state.moved) {
      try { zoomStage().setPointerCapture(e.pointerId); } catch (err) {}
    }
    state.moved = true;
    zoomStage().classList.add("is-dragging");
    state.x = state.pan.x + dx;
    state.y = state.pan.y + dy;
    layoutZoom(true);
  }

  function onPointerUp(e: PointerEvent): void {
    if (!state || !state.pan || e.pointerId !== state.pan.id) return;
    state.pan = null;
    zoomStage().classList.remove("is-dragging");
  }

  function listen<K extends keyof GlobalEventHandlersEventMap>(target: HTMLElement | Window, type: K, fn: (event: GlobalEventHandlersEventMap[K]) => void, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn as EventListener, opts);
    offs.push(function () { target.removeEventListener(type, fn as EventListener, opts); });
  }

  const z = zoomEl();
  if (z) {
    listen(z, "click", onClick);
    listen(z, "wheel", onWheel, { passive: false });
    listen(z, "pointerdown", onPointerDown);
    listen(z, "pointermove", onPointerMove);
    listen(z, "pointerup", onPointerUp);
    listen(z, "pointercancel", onPointerUp);
    listen(window, "resize", function () { if (state) layoutZoom(true); });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    state = null;
    resetStage();
    while (offs.length) (offs.pop() as () => void)();
  }

  return { isOpen: () => state !== null, open, close, refresh, element: zoomEl, onKeydown, dispose };
}
