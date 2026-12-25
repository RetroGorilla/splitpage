import { ANNOTATION_COLORS, MAX_MARKS, normalizeMarks } from "../../core/document/gallery.ts";
import { cappedLongText, codePointPrefix } from "../../core/document/text-policy.ts";

import type { Mark } from "../../core/document/gallery.ts";

export type MarkDrawingTool = "pen" | "highlight" | "text";
export type MarkTool = MarkDrawingTool | "eraser";
type StrokeMark = Extract<Mark, { kind: "pen" | "highlight" }>;
type LabelMark = Extract<Mark, { kind: "text" }>;
type Point = { fx: number; fy: number; x: number; y: number };
type Gesture =
  | { kind: "draw"; id: number; last: Point; mark: StrokeMark }
  | { kind: "erase"; id: number; last: Point; removed: boolean }
  | { kind: "place"; id: number; at: Point }
  | { kind: "text"; id: number; index: number; start: Point; x: number; y: number; moved: boolean };

export interface MarkToolMemory {
  tool: MarkTool;
  color: Partial<Record<MarkTool, string>>;
  size: Record<MarkDrawingTool, number>;
}

export interface MarkSurface {
  readonly w: number;
  readonly h: number;
  readonly family: string;
  readonly ruler: CanvasRenderingContext2D;
}

export interface MarkEditorElements {
  readonly toolbar: HTMLElement;
  readonly swatches: HTMLElement;
  readonly stage: HTMLElement;
  readonly frame: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly img: HTMLImageElement;
  readonly status: HTMLElement;
}

export interface MarkEditorOptions {
  readonly memory: MarkToolMemory;
  readonly onPaint?: (state: { readonly ready: boolean; readonly saving: boolean }) => void;
}

export interface MarkEditorSnapshot {
  readonly tool: MarkTool;
  readonly marks: Mark[];
  readonly undo: number;
  readonly redo: number;
  readonly text: Mark | null;
  readonly ready: boolean;
  readonly w: number;
  readonly h: number;
}

export interface MarkEditor {
  readonly open: (marks: readonly Mark[]) => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
  readonly ready: () => void;
  readonly isReady: () => boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly isSaving: () => boolean;
  readonly layout: () => void;
  readonly redraw: () => void;
  readonly paint: () => void;
  readonly setStatus: (text: string) => void;
  readonly marks: () => Mark[];
  readonly changed: () => boolean;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly clear: () => void;
  readonly setTool: (tool: MarkTool) => void;
  readonly setColor: (color: string) => void;
  readonly setSize: (size: number) => void;
  readonly editingText: () => boolean;
  readonly commitText: () => void;
  readonly finishGesture: () => void;
  readonly focusTool: () => void;
  readonly handleKey: (e: KeyboardEvent) => void;
  readonly fontsReady: () => Promise<unknown>;
  readonly fontFamily: () => string;
  readonly snapshot: () => MarkEditorSnapshot | null;
  readonly dispose: () => void;
}

interface Session {
  start: string;
  marks: Mark[];
  undo: string[];
  redo: string[];
  gesture: Gesture | null;
  text: { index: number; mark: LabelMark } | null;
  ready: boolean;
  saving: boolean;
  w: number;
  h: number;
}

const COLOR_NAMES = ["Red", "Yellow", "Green", "Blue", "Black", "White"];
const SIZES: Record<MarkDrawingTool, [number, number, number]> = {
  pen: [0.004, 0.008, 0.016],
  highlight: [0.02, 0.035, 0.06],
  text: [0.03, 0.045, 0.07]
};
const DEFAULT_COLORS: Record<MarkDrawingTool, string> = {
  pen: ANNOTATION_COLORS[0] as string,
  highlight: ANNOTATION_COLORS[1] as string,
  text: ANNOTATION_COLORS[0] as string
};
const HIGHLIGHT_ALPHA = 0.35;
const TEXT_LINE = 1.25;
const TEXT_OUTLINE = 0.12;
const MAX_TEXT = 500;
const MAX_POINTS = 2000;
const MAX_HISTORY = 200;
const STEP_PX = 1.5;
const ERASER_PX = 8;
const MOVE_PX = 4;
const TEXT_BOX = "annotate-textbox";
const TOOL_KEYS: Record<string, MarkTool> = { p: "pen", h: "highlight", t: "text", e: "eraser" };
const HINTS: Record<MarkTool, string> = {
  pen: "",
  highlight: "",
  text: "Click the picture to type. Click a text to change it, or drag it to move it.",
  eraser: "Drag over a mark to erase it."
};

function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }
function round4(v: number) { return Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000; }

function markFont(px: number, family: string): string { return "700 " + px + "px " + family; }

export function outlineFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lin = function (v: number) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum > 0.4 ? "#111111" : "#ffffff";
}

export function drawMarks(ctx: CanvasRenderingContext2D, marks: readonly Mark[], W: number, H: number, family: string): void {
  marks.forEach(function (m) {
    if (m.kind === "text") drawText(ctx, m, W, H, family);
    else drawStroke(ctx, m, W, H);
  });
}

function drawStroke(ctx: CanvasRenderingContext2D, m: StrokeMark, W: number, H: number): void {
  const p = m.points;
  const n = p.length / 2;
  if (!n) return;
  const lw = m.width * W;
  ctx.save();
  ctx.globalAlpha = m.kind === "highlight" ? HIGHLIGHT_ALPHA : 1;
  ctx.strokeStyle = m.color;
  ctx.fillStyle = m.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = lw;
  ctx.beginPath();
  if (n === 1) {
    ctx.arc((p[0] as number) * W, (p[1] as number) * H, lw / 2, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.moveTo((p[0] as number) * W, (p[1] as number) * H);
  for (let i = 1; i < n - 1; i++) {
    const x = (p[2 * i] as number) * W, y = (p[2 * i + 1] as number) * H;
    ctx.quadraticCurveTo(x, y, (x + (p[2 * i + 2] as number) * W) / 2, (y + (p[2 * i + 3] as number) * H) / 2);
  }
  ctx.lineTo((p[2 * n - 2] as number) * W, (p[2 * n - 1] as number) * H);
  ctx.stroke();
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, m: LabelMark, W: number, H: number, family: string): void {
  const px = m.size * W;
  const lh = px * TEXT_LINE;
  const lines = m.text.split("\n");
  const x = m.x * W, y = m.y * H;
  ctx.save();
  ctx.font = markFont(px, family);
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(1, px * TEXT_OUTLINE);
  ctx.strokeStyle = outlineFor(m.color);
  ctx.fillStyle = m.color;
  lines.forEach(function (line, k) { if (line) ctx.strokeText(line, x, y + lh * (k + 0.5)); });
  lines.forEach(function (line, k) { if (line) ctx.fillText(line, x, y + lh * (k + 0.5)); });
  ctx.restore();
}

function textBounds(m: LabelMark, surface: MarkSurface): { x: number; y: number; w: number; h: number } {
  const W = surface.w, H = surface.h;
  const px = m.size * W;
  surface.ruler.font = markFont(px, surface.family);
  const lines = m.text.split("\n");
  let w = px * 0.5;
  lines.forEach(function (line) { w = Math.max(w, surface.ruler.measureText(line).width); });
  return { x: m.x * W, y: m.y * H, w: w, h: lines.length * px * TEXT_LINE };
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  const cx = ax + t * dx - px, cy = ay + t * dy - py;
  return Math.sqrt(cx * cx + cy * cy);
}

export function markHit(m: Mark, x: number, y: number, reach: number, surface: MarkSurface): boolean {
  const W = surface.w, H = surface.h;
  if (m.kind === "text") {
    const b = textBounds(m, surface);
    return x >= b.x - reach && x <= b.x + b.w + reach && y >= b.y - reach && y <= b.y + b.h + reach;
  }
  const p = m.points;
  const r = m.width * W / 2 + reach;
  if (p.length === 2) return segmentDistance(x, y, (p[0] as number) * W, (p[1] as number) * H, (p[0] as number) * W, (p[1] as number) * H) <= r;
  for (let i = 0; i + 3 < p.length; i += 2) {
    if (segmentDistance(x, y, (p[i] as number) * W, (p[i + 1] as number) * H, (p[i + 2] as number) * W, (p[i + 3] as number) * H) <= r) return true;
  }
  return false;
}

export function textMarkAt(marks: readonly Mark[], x: number, y: number, surface: MarkSurface): number {
  for (let i = marks.length - 1; i >= 0; i--) {
    if ((marks[i] as Mark).kind === "text" && markHit(marks[i] as Mark, x, y, 4, surface)) return i;
  }
  return -1;
}

function buildColorSwatches(host: HTMLElement): HTMLButtonElement[] {
  return ANNOTATION_COLORS.map(function (c, i) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "annotate-swatch";
    b.setAttribute("data-aact", "color");
    b.setAttribute("data-color", c);
    b.setAttribute("aria-pressed", "false");
    b.setAttribute("aria-label", COLOR_NAMES[i] || c);
    b.title = COLOR_NAMES[i] || c;
    b.style.setProperty("--swatch", c);
    host.appendChild(b);
    return b;
  });
}

function isUndoKey(e: KeyboardEvent) {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "z" || e.key === "Z");
}
function isRedoKey(e: KeyboardEvent) {
  return (e.ctrlKey || e.metaKey) && !e.altKey &&
    (((e.key === "z" || e.key === "Z") && e.shiftKey) || ((e.key === "y" || e.key === "Y") && !e.shiftKey));
}

function toolForKey(e: KeyboardEvent): MarkTool | "" {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return "";
  return TOOL_KEYS[String(e.key || "").toLowerCase()] || "";
}

export function createMarkEditor(el: MarkEditorElements, options: MarkEditorOptions): MarkEditor {
  const memory = options.memory;
  const frame = el.frame;
  let s: Session | null = null;
  let drawQueued = false;
  let drawFrame: number | null = null;
  const fontTimers = new Set<ReturnType<typeof setTimeout>>();
  let measureCtx: CanvasRenderingContext2D | null = null;
  let family = "";
  let disposed = false;

  function colorOf(tool: MarkDrawingTool): string { return memory.color[tool] || DEFAULT_COLORS[tool]; }
  function textBoxEl() { return frame.querySelector<HTMLTextAreaElement>("." + TEXT_BOX); }
  function button(act: string) { return el.toolbar.querySelector<HTMLButtonElement>('[data-aact="' + act + '"]'); }

  function uiFont() {
    if (!family) {
      family = getComputedStyle(document.documentElement).getPropertyValue("--font-body").trim() || "sans-serif";
    }
    return family;
  }

  function surface(): MarkSurface {
    if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
    return { w: (s as Session).w, h: (s as Session).h, family: uiFont(), ruler: measureCtx as CanvasRenderingContext2D };
  }

  function fontsReady() {
    const loaded = document.fonts && document.fonts.load ? document.fonts.load(markFont(32, uiFont())).then(null, function () {}) : Promise.resolve();
    return Promise.race([loaded, new Promise<void>(function (r) {
      const timer = setTimeout(function () { fontTimers.delete(timer); r(); }, 1500);
      fontTimers.add(timer);
    })]);
  }

  function setStatus(text: string) {
    if (el.status.textContent !== text) el.status.textContent = text;
    el.status.hidden = !text;
  }

  function layout() {
    if (!s || !s.ready) return;
    const nw = el.img.naturalWidth, nh = el.img.naturalHeight;
    if (!nw || !nh) return;
    const stage = el.stage.getBoundingClientRect();
    const pad = stage.width <= 600 ? 8 : 24;
    let k = Math.min((stage.width - 2 * pad) / nw, (stage.height - 2 * pad) / nh);
    if (!(k > 0)) k = 1;
    s.w = Math.max(1, Math.floor(nw * k));
    s.h = Math.max(1, Math.floor(nh * k));
    frame.style.width = s.w + "px";
    frame.style.height = s.h + "px";
    const dpr = window.devicePixelRatio || 1;
    el.canvas.width = Math.max(1, Math.round(s.w * dpr));
    el.canvas.height = Math.max(1, Math.round(s.h * dpr));
    redraw();
    placeTextBox();
  }

  function redraw() {
    if (drawFrame !== null) cancelAnimationFrame(drawFrame);
    drawQueued = false;
    drawFrame = null;
    if (!s || !s.ready) return;
    const c = el.canvas;
    const ctx = (c.getContext("2d") as CanvasRenderingContext2D);
    ctx.clearRect(0, 0, c.width, c.height);
    const skip = s.text ? s.text.index : -1;
    const list = s.marks.filter(function (m, i) { return i !== skip; });
    if (s.gesture?.kind === "draw" && s.marks.length < MAX_MARKS) list.push(s.gesture.mark);
    drawMarks(ctx, list, c.width, c.height, uiFont());
  }

  function queueRedraw() {
    if (drawQueued) return;
    drawQueued = true;
    drawFrame = requestAnimationFrame(redraw);
  }

  function remember() {
    const e = s as Session;
    e.undo.push(JSON.stringify(e.marks));
    if (e.undo.length > MAX_HISTORY) e.undo.shift();
    e.redo = [];
  }

  function undoMark() {
    if ((s as Session).saving || (s as Session).gesture) return;
    commitText();
    const e = s as Session;
    if (!e.undo.length) return;
    e.redo.push(JSON.stringify(e.marks));
    e.marks = JSON.parse((e.undo.pop() as string)) as Mark[];
    redraw();
    paint();
  }

  function redoMark() {
    if ((s as Session).saving || (s as Session).gesture) return;
    commitText();
    const e = s as Session;
    if (!e.redo.length) return;
    e.undo.push(JSON.stringify(e.marks));
    e.marks = JSON.parse((e.redo.pop() as string)) as Mark[];
    redraw();
    paint();
  }

  function clearAll() {
    if ((s as Session).saving || (s as Session).gesture) return;
    commitText();
    const e = s as Session;
    if (!e.marks.length) return;
    remember();
    e.marks = [];
    redraw();
    paint();
  }

  function pointOf(e: MouseEvent) {
    const r = frame.getBoundingClientRect();
    let fx = r.width ? (e.clientX - r.left) / r.width : 0;
    let fy = r.height ? (e.clientY - r.top) / r.height : 0;
    fx = Math.min(1, Math.max(0, fx));
    fy = Math.min(1, Math.max(0, fy));
    return { fx: fx, fy: fy, x: fx * (s as Session).w, y: fy * (s as Session).h };
  }

  function onPointerDown(e: PointerEvent) {
    if (!s || !s.ready || s.saving) return;
    if (e.target && (e.target as Element).classList && (e.target as Element).classList.contains(TEXT_BOX)) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (s.gesture) return;
    e.preventDefault();
    const p = pointOf(e);
    const tool = memory.tool;
    if (s.text) {
      commitText();
      focusTool();
      if (tool === "text") return;
    }
    const labelAt = tool === "text" ? textMarkAt(s.marks, p.x, p.y, surface()) : -1;
    if (s.marks.length >= MAX_MARKS && tool !== "eraser" && labelAt === -1) return;
    try { frame.setPointerCapture(e.pointerId); } catch (err) { }
    if (tool === "pen" || tool === "highlight") {
      s.gesture = { kind: "draw", id: e.pointerId, last: p,
        mark: { kind: tool, color: colorOf(tool), width: (SIZES[tool][memory.size[tool]] as number), points: [round4(p.fx), round4(p.fy)] } };
      redraw();
    } else if (tool === "eraser") {
      s.gesture = { kind: "erase", id: e.pointerId, last: p, removed: false };
      eraseAt(p.x, p.y);
    } else if (tool === "text") {
      s.gesture = labelAt === -1
        ? { kind: "place", id: e.pointerId, at: p }
        : { kind: "text", id: e.pointerId, index: labelAt, start: p, x: (s.marks[labelAt] as LabelMark).x, y: (s.marks[labelAt] as LabelMark).y, moved: false };
    }
  }

  function onPointerMove(e: PointerEvent) {
    if (!s || !s.ready) return;
    const g = s.gesture;
    if (!g) {
      if (memory.tool === "text" && !s.text) {
        const p0 = pointOf(e);
        frame.classList.toggle("is-over-text", textMarkAt(s.marks, p0.x, p0.y, surface()) !== -1);
      }
      return;
    }
    if (e.pointerId !== g.id) return;
    let events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    if (!events || !events.length) events = [e];
    if (g.kind === "draw") {
      events.forEach(function (ev) {
        const p = pointOf(ev);
        if (Math.hypot(p.x - g.last.x, p.y - g.last.y) < STEP_PX || g.mark.points.length >= MAX_POINTS * 2) return;
        g.mark.points.push(round4(p.fx), round4(p.fy));
        g.last = p;
      });
      queueRedraw();
    } else if (g.kind === "erase") {
      events.forEach(function (ev) {
        const p = pointOf(ev);
        const steps = Math.max(1, Math.ceil(Math.hypot(p.x - g.last.x, p.y - g.last.y) / 3));
        for (let k = 1; k <= steps; k++) {
          eraseAt(g.last.x + (p.x - g.last.x) * k / steps, g.last.y + (p.y - g.last.y) * k / steps);
        }
        g.last = p;
      });
    } else if (g.kind === "text") {
      const q = pointOf(e);
      const dx = q.x - g.start.x, dy = q.y - g.start.y;
      if (!g.moved && Math.abs(dx) + Math.abs(dy) < MOVE_PX) return;
      if (!g.moved) { g.moved = true; remember(); frame.classList.add("is-moving"); }
      const m = s.marks[g.index] as LabelMark;
      m.x = round4(g.x + dx / s.w);
      m.y = round4(g.y + dy / s.h);
      queueRedraw();
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!s) return;
    const g = s.gesture;
    if (!g || e.pointerId !== g.id) return;
    s.gesture = null;
    frame.classList.remove("is-moving");
    if (g.kind === "draw" && s.marks.length < MAX_MARKS) {
      if (e.type === "pointerup") {
        const p = pointOf(e);
        if (Math.hypot(p.x - g.last.x, p.y - g.last.y) >= STEP_PX && g.mark.points.length < MAX_POINTS * 2) {
          g.mark.points.push(round4(p.fx), round4(p.fy));
        }
      }
      remember();
      s.marks.push(g.mark);
    } else if (g.kind === "place" && s.marks.length < MAX_MARKS) {
      startText(-1, g.at);
    } else if (g.kind === "text" && !g.moved) {
      startText(g.index);
    }
    redraw();
    paint();
  }

  function finishGesture() {
    const e = s as Session;
    const g = e.gesture;
    if (!g) return;
    e.gesture = null;
    frame.classList.remove("is-moving");
    if (g.kind === "draw" && e.marks.length < MAX_MARKS) {
      remember();
      e.marks.push(g.mark);
    }
    redraw();
  }

  function onPointerCancel(e: PointerEvent) {
    if (!s) return;
    const g = s.gesture;
    if (!g || e.pointerId !== g.id) return;
    s.gesture = null;
    frame.classList.remove("is-moving");
    if (g.kind === "text" && g.moved) {
      s.marks = JSON.parse((s.undo.pop() as string)) as Mark[];
    }
    redraw();
    paint();
  }

  function eraseAt(x: number, y: number) {
    const e = s as Session;
    const g = e.gesture as Extract<Gesture, { kind: "erase" }>;
    const at = surface();
    let gone = false;
    for (let i = e.marks.length - 1; i >= 0; i--) {
      if (!markHit((e.marks[i] as Mark), x, y, ERASER_PX, at)) continue;
      if (!g.removed) { remember(); g.removed = true; }
      e.marks.splice(i, 1);
      gone = true;
    }
    if (gone) { redraw(); paint(); }
  }

  function startText(index: number, at?: Point) {
    const e = s as Session;
    if (e.saving) return;
    let m: LabelMark;
    if (index >= 0) {
      m = copy(e.marks[index] as LabelMark);
    } else {
      const size = (SIZES.text[memory.size.text] as number);
      const half = size * e.w * TEXT_LINE / 2;
      m = { kind: "text", color: colorOf("text"), size: size,
        x: round4((at as Point).fx), y: round4(((at as Point).y - half) / e.h), text: "" };
    }
    e.text = { index: index, mark: m };
    const box = document.createElement("textarea");
    box.className = TEXT_BOX;
    box.setAttribute("wrap", "off");
    box.setAttribute("rows", "1");
    box.setAttribute("maxlength", String(MAX_TEXT));
    box.setAttribute("spellcheck", "false");
    box.setAttribute("aria-label", "Text on the picture");
    box.value = m.text;
    box.addEventListener("input", placeTextBox);
    frame.appendChild(box);
    placeTextBox();
    redraw();
    paint();
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }

  function placeTextBox() {
    const box = textBoxEl();
    if (!s || !s.text || !box) return;
    const m = s.text.mark;
    const px = m.size * s.w;
    box.style.left = m.x * s.w + "px";
    box.style.top = m.y * s.h + "px";
    box.style.fontSize = px + "px";
    box.style.color = m.color;
    box.style.setProperty("--annotate-outline", outlineFor(m.color));
    box.style.setProperty("--annotate-outline-width", Math.max(1, px * TEXT_OUTLINE) + "px");
    box.style.width = "0px";
    box.style.height = "0px";
    box.style.width = box.scrollWidth + Math.ceil(px * 0.2) + "px";
    box.style.height = box.scrollHeight + "px";
  }

  function commitText() {
    if (!s || !s.text) return;
    const t = s.text;
    const box = textBoxEl();
    const raw = box ? box.value.replace(/\r\n?/g, "\n") : "";
    const cut = cappedLongText(raw, MAX_TEXT);
    const text = (cut.trim() ? cut : codePointPrefix(raw, MAX_TEXT)).replace(/\s+$/, "");
    s.text = null;
    if (box) (box.parentNode as ParentNode).removeChild(box);
    const had = t.index >= 0 ? s.marks[t.index] : null;
    if (!text.trim()) {
      if (had) { remember(); s.marks.splice(t.index, 1); }
    } else {
      const m = copy(t.mark);
      m.text = text;
      if (!had || JSON.stringify(had) !== JSON.stringify(m)) {
        remember();
        if (had) s.marks[t.index] = m; else s.marks.push(m);
      }
    }
    redraw();
    paint();
  }

  function setTool(tool: MarkTool) {
    if ((s as Session).saving) return;
    commitText();
    memory.tool = tool;
    frame.classList.remove("is-over-text");
    paint();
  }

  function setColor(color: string) {
    if (memory.tool === "eraser") return;
    memory.color[memory.tool] = color;
    const e = s as Session;
    if (e.text) {
      e.text.mark.color = color;
      placeTextBox();
    }
    paint();
    refocusText();
  }

  function setSize(i: number) {
    if (memory.tool === "eraser") return;
    memory.size[memory.tool] = i;
    const e = s as Session;
    if (e.text) {
      e.text.mark.size = (SIZES.text[i] as number);
      placeTextBox();
    }
    paint();
    refocusText();
  }

  function refocusText() {
    const box = textBoxEl();
    if (box) box.focus({ preventScroll: true });
  }

  function focusTool() {
    const b = el.toolbar.querySelector<HTMLButtonElement>('[data-aact="tool"][aria-pressed="true"]');
    if (b) b.focus({ preventScroll: true });
  }

  function paint() {
    if (!s) return;
    const bar = el.toolbar;
    const tool = memory.tool;
    bar.querySelectorAll<HTMLButtonElement>('[data-aact="tool"]').forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-tool") === tool ? "true" : "false");
    });
    frame.setAttribute("data-tool", tool);
    const eraser = tool === "eraser";
    const color = s.text ? s.text.mark.color : eraser ? "" : colorOf(tool as MarkDrawingTool);
    bar.querySelectorAll<HTMLButtonElement>('[data-aact="color"]').forEach(function (b) {
      b.disabled = eraser;
      b.setAttribute("aria-pressed", !eraser && b.getAttribute("data-color") === color ? "true" : "false");
    });
    const size = eraser ? -1 : memory.size[tool as MarkDrawingTool];
    bar.querySelectorAll<HTMLButtonElement>('[data-aact="size"]').forEach(function (b) {
      b.disabled = eraser;
      b.setAttribute("aria-pressed", Number(b.getAttribute("data-size")) === size ? "true" : "false");
    });
    const undo = button("undo"), redo = button("redo"), clear = button("clear");
    if (undo) undo.disabled = s.saving || (!s.undo.length && !s.text);
    if (redo) redo.disabled = s.saving || !s.redo.length;
    if (clear) clear.disabled = s.saving || (!s.marks.length && !s.text);
    if (options.onPaint) options.onPaint({ ready: s.ready, saving: s.saving });
    if (s.ready && !s.saving) {
      setStatus(s.marks.length >= MAX_MARKS ? `This picture has ${MAX_MARKS} marks. Erase a mark to add another.` : HINTS[tool]);
    }
  }

  function handleKey(e: KeyboardEvent) {
    if (!s) return;
    const inText = !!(e.target && (e.target as Element).classList && (e.target as Element).classList.contains(TEXT_BOX));
    if (inText) return;
    if (isRedoKey(e) || isUndoKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (isRedoKey(e)) redoMark(); else undoMark();
      return;
    }
    const tool = toolForKey(e);
    if (tool && !s.gesture) {
      e.preventDefault();
      e.stopPropagation();
      setTool(tool);
    }
  }

  function onClick(e: MouseEvent) {
    if (!s) return;
    const b = (e.target as Element).closest && (e.target as Element).closest<HTMLButtonElement>("[data-aact]");
    if (!b || b.disabled) return;
    const act = b.getAttribute("data-aact");
    if (act === "tool") setTool(b.getAttribute("data-tool") as MarkTool);
    else if (act === "color") setColor((b.getAttribute("data-color") as string));
    else if (act === "size") setSize(Number(b.getAttribute("data-size")));
    else if (act === "undo") undoMark();
    else if (act === "redo") redoMark();
    else if (act === "clear") clearAll();
  }

  function close() {
    if (!s) return;
    s = null;
    const box = textBoxEl();
    if (box) (box.parentNode as ParentNode).removeChild(box);
  }

  const swatches = buildColorSwatches(el.swatches);
  el.toolbar.addEventListener("click", onClick);
  frame.addEventListener("pointerdown", onPointerDown);
  frame.addEventListener("pointermove", onPointerMove);
  frame.addEventListener("pointerup", onPointerUp);
  frame.addEventListener("pointercancel", onPointerCancel);
  frame.addEventListener("lostpointercapture", onPointerUp);

  return {
    open: function (marks) {
      const clean = normalizeMarks(marks);
      s = { start: JSON.stringify(clean), marks: clean, undo: [], redo: [], gesture: null, text: null,
        ready: false, saving: false, w: 0, h: 0 };
    },
    close: close,
    isOpen: function () { return !!s; },
    ready: function () {
      if (!s) return;
      s.ready = true;
      layout();
      paint();
    },
    isReady: function () { return !!s && s.ready; },
    setSaving: function (saving) { if (s) s.saving = saving; },
    isSaving: function () { return !!s && s.saving; },
    layout: layout,
    redraw: redraw,
    paint: paint,
    setStatus: setStatus,
    marks: function () { return s ? normalizeMarks(s.marks) : []; },
    changed: function () { return !!s && JSON.stringify(normalizeMarks(s.marks)) !== s.start; },
    undo: function () { if (s) undoMark(); },
    redo: function () { if (s) redoMark(); },
    clear: function () { if (s) clearAll(); },
    setTool: function (tool) { if (s) setTool(tool); },
    setColor: function (color) { if (s) setColor(color); },
    setSize: function (size) { if (s) setSize(size); },
    editingText: function () { return !!s && !!s.text; },
    commitText: commitText,
    finishGesture: function () { if (s) finishGesture(); },
    focusTool: focusTool,
    handleKey: handleKey,
    fontsReady: fontsReady,
    fontFamily: uiFont,
    snapshot: function () {
      return s ? { tool: memory.tool, marks: copy(s.marks), undo: s.undo.length, redo: s.redo.length,
        text: s.text ? copy(s.text.mark) : null, ready: s.ready, w: s.w, h: s.h } : null;
    },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      close();
      el.toolbar.removeEventListener("click", onClick);
      frame.removeEventListener("pointerdown", onPointerDown);
      frame.removeEventListener("pointermove", onPointerMove);
      frame.removeEventListener("pointerup", onPointerUp);
      frame.removeEventListener("pointercancel", onPointerCancel);
      frame.removeEventListener("lostpointercapture", onPointerUp);
      swatches.forEach(function (swatch) { swatch.remove(); });
      if (drawFrame !== null) cancelAnimationFrame(drawFrame);
      drawFrame = null;
      drawQueued = false;
      fontTimers.forEach(function (timer) { clearTimeout(timer); });
      fontTimers.clear();
      measureCtx = null;
      family = "";
    }
  };
}
