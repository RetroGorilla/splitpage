import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import type { Mark } from "../../../src/core/document/gallery.ts";
import type { MarkEditor, MarkToolMemory } from "../../../src/features/common/mark-editor.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.getComputedStyle = win.getComputedStyle.bind(win);
const { createMarkEditor, drawMarks, markHit, outlineFor, textMarkAt } = await import("../../../src/features/common/mark-editor.ts");

const TOOLBAR = '<div class="bar">' +
  '<button data-aact="tool" data-tool="pen" aria-pressed="true"></button>' +
  '<button data-aact="tool" data-tool="highlight"></button>' +
  '<button data-aact="tool" data-tool="text"></button>' +
  '<button data-aact="tool" data-tool="eraser"></button>' +
  '<div class="colors"></div>' +
  '<button data-aact="size" data-size="0"></button><button data-aact="size" data-size="1"></button><button data-aact="size" data-size="2"></button>' +
  '<button data-aact="undo"></button><button data-aact="redo"></button><button data-aact="clear"></button>' +
  '</div><div class="stage"><div class="frame"><img class="img"><canvas class="canvas"></canvas></div></div><p class="status"></p>';

type Calls = { name: string; args: unknown[] }[];

function recordingContext(calls: Calls): CanvasRenderingContext2D {
  const target: Record<string, unknown> = { measureText: () => ({ width: 20 }) };
  return new Proxy(target, {
    get: (t, key): unknown => Reflect.get(t, key) ?? ((...args: unknown[]) => { calls.push({ name: String(key), args }); }),
    set: (t, key, value): boolean => Reflect.set(t, key, value)
  }) as unknown as CanvasRenderingContext2D;
}

function memory(): MarkToolMemory {
  return { tool: "pen", color: { pen: "#e5383b", highlight: "#ffb703", text: "#e5383b" }, size: { pen: 1, highlight: 1, text: 1 } };
}

function surfaceOf(w: number, h: number) {
  return { w, h, family: "sans-serif", ruler: recordingContext([]) };
}

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
realm.requestAnimationFrame = (run: FrameRequestCallback) => { frames.set(++nextFrame, run); return nextFrame; };
realm.cancelAnimationFrame = (id: number) => { frames.delete(id); };
const calls: Calls = [];
win.HTMLCanvasElement.prototype.getContext = (() => recordingContext(calls)) as unknown as HTMLCanvasElement["getContext"];

function setup(t: TestContext, host = win.document.body) {
  host.innerHTML = TOOLBAR;
  const q = (sel: string): HTMLElement => { const el = host.querySelector<HTMLElement>(sel); assert.ok(el); return el; };
  frames.clear();
  const frame = q(".frame");
  const stage = q(".stage");
  t.mock.method(frame, "getBoundingClientRect", () => new win.DOMRect(0, 0, 100, 100));
  t.mock.method(stage, "getBoundingClientRect", () => new win.DOMRect(0, 0, 116, 116));
  const button = (sel: string): HTMLButtonElement => q(sel) as HTMLButtonElement;
  const img = q(".img") as HTMLImageElement;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  const tools = memory();
  const painted: { ready: boolean; saving: boolean }[] = [];
  const editor = createMarkEditor({
    toolbar: q(".bar"), swatches: q(".colors"), stage, frame,
    canvas: q(".canvas") as HTMLCanvasElement, img, status: q(".status")
  }, { memory: tools, onPaint: (state) => { painted.push({ ...state }); } });
  t.after(() => { editor.dispose(); });
  return { editor, tools, frame, q, button, painted, host };
}

function pointer(frame: HTMLElement, type: string, x: number, y = x): void {
  const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 3 }, pointerType: { value: "pen" } });
  frame.dispatchEvent(event);
}

function keydown(editor: MarkEditor, init: KeyboardEventInit): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", { cancelable: true, ...init });
  editor.handleKey(event);
  return event;
}

function opened(t: TestContext, marks: Mark[] = []) {
  const h = setup(t);
  h.editor.open(marks);
  h.editor.ready();
  return h;
}

test("outlines pick a dark edge for light colours and a light edge for dark ones", () => {
  assert.equal(outlineFor("#ffffff"), "#111111");
  assert.equal(outlineFor("#ffb703"), "#111111");
  assert.equal(outlineFor("#111111"), "#ffffff");
  assert.equal(outlineFor("#3a86ff"), "#ffffff");
});

test("hit tests find strokes within their width and the topmost text label", () => {
  const surface = surfaceOf(100, 100);
  const stroke: Mark = { kind: "pen", color: "#e5383b", width: 0.02, points: [0.1, 0.1, 0.9, 0.1] };
  assert.equal(markHit(stroke, 50, 10, 0, surface), true);
  assert.equal(markHit(stroke, 50, 12, 0, surface), false);
  assert.equal(markHit(stroke, 50, 12, 2, surface), true);
  const dot: Mark = { kind: "pen", color: "#e5383b", width: 0.02, points: [0.5, 0.5] };
  assert.equal(markHit(dot, 50, 51, 0, surface), true);
  const label = (x: number): Mark => ({ kind: "text", color: "#e5383b", size: 0.1, x, y: 0, text: "Hi" });
  const marks = [label(0), stroke, label(0.1)];
  assert.equal(textMarkAt(marks, 12, 5, surface), 2);
  assert.equal(textMarkAt(marks, 2, 5, surface), 0);
  assert.equal(textMarkAt(marks, 90, 90, surface), -1);
});

test("drawMarks strokes pens and highlights and outlines then fills each text line", () => {
  const calls: Calls = [];
  const ctx = recordingContext(calls);
  drawMarks(ctx, [
    { kind: "pen", color: "#e5383b", width: 0.01, points: [0, 0, 0.5, 0.5, 1, 1] },
    { kind: "highlight", color: "#ffb703", width: 0.03, points: [0.5, 0.5] },
    { kind: "text", color: "#111111", size: 0.05, x: 0.1, y: 0.1, text: "one\ntwo" }
  ], 200, 100, "serif");
  const names = calls.map((c) => c.name);
  assert.deepEqual(names.filter((n) => n === "stroke" || n === "fill" || n === "arc" || n === "quadraticCurveTo"), ["quadraticCurveTo", "stroke", "arc", "fill"]);
  assert.deepEqual(calls.filter((c) => c.name === "strokeText" || c.name === "fillText").map((c) => [c.name, c.args[0]]),
    [["strokeText", "one"], ["strokeText", "two"], ["fillText", "one"], ["fillText", "two"]]);
  assert.equal(ctx.font, "700 10px serif");
});

test("the editor builds its colour swatches and attaches nothing to the window", (t) => {
  const addWindow = t.mock.method(win, "addEventListener");
  const h = setup(t);
  assert.equal(h.q(".colors").children.length, 6);
  assert.equal(addWindow.mock.calls.length, 0);
  assert.equal(h.editor.isOpen(), false);
  assert.equal(h.editor.snapshot(), null);
});

test("a pen stroke is recorded, undone, redone and cleared, and changed() follows the marks", (t) => {
  const h = opened(t);
  assert.equal(h.editor.snapshot()?.w, 100);
  pointer(h.frame, "pointerdown", 10);
  pointer(h.frame, "pointermove", 40);
  pointer(h.frame, "pointerup", 60);
  const drawn = h.editor.snapshot();
  assert.equal(drawn?.marks.length, 1);
  assert.deepEqual(drawn?.marks[0], { kind: "pen", color: "#e5383b", width: 0.008, points: [0.1, 0.1, 0.4, 0.4, 0.6, 0.6] });
  assert.equal(h.editor.changed(), true);
  h.editor.undo();
  assert.deepEqual([h.editor.snapshot()?.marks.length, h.editor.snapshot()?.redo], [0, 1]);
  assert.equal(h.editor.changed(), false);
  assert.equal(keydown(h.editor, { key: "y", ctrlKey: true }).defaultPrevented, true);
  assert.equal(h.editor.snapshot()?.marks.length, 1);
  (h.button('[data-aact="clear"]')).click();
  assert.deepEqual([h.editor.snapshot()?.marks.length, h.editor.snapshot()?.undo], [0, 2]);
  assert.equal(h.button('[data-aact="clear"]').disabled, true);
  assert.equal(h.button('[data-aact="undo"]').disabled, false);
});

test("tool, colour and size choices live in the caller's memory and survive a new session", (t) => {
  const h = opened(t);
  keydown(h.editor, { key: "h" });
  assert.equal(h.tools.tool, "highlight");
  assert.equal(h.frame.getAttribute("data-tool"), "highlight");
  (h.button('[data-color="#3a86ff"]')).click();
  (h.button('[data-aact="size"][data-size="2"]')).click();
  assert.deepEqual([h.tools.color.highlight, h.tools.size.highlight], ["#3a86ff", 2]);
  assert.equal(h.q('[data-color="#3a86ff"]').getAttribute("aria-pressed"), "true");
  h.editor.close();
  h.editor.open([]);
  h.editor.ready();
  pointer(h.frame, "pointerdown", 20);
  pointer(h.frame, "pointerup", 20);
  assert.deepEqual(h.editor.snapshot()?.marks[0], { kind: "highlight", color: "#3a86ff", width: 0.06, points: [0.2, 0.2] });
  keydown(h.editor, { key: "e" });
  assert.equal(h.button('[data-aact="size"]').disabled, true);
  assert.equal(h.q(".status").textContent, "Drag over a mark to erase it.");
});

test("the eraser takes away the marks it passes over as one undo step", (t) => {
  const h = opened(t, [
    { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1] },
    { kind: "pen", color: "#e5383b", width: 0.01, points: [0.3, 0.1] },
    { kind: "pen", color: "#e5383b", width: 0.01, points: [0.8, 0.8] }
  ]);
  assert.equal(h.editor.changed(), false);
  h.editor.setTool("eraser");
  pointer(h.frame, "pointerdown", 10, 10);
  pointer(h.frame, "pointermove", 30, 10);
  pointer(h.frame, "pointerup", 30, 10);
  assert.deepEqual(h.editor.marks(), [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.8, 0.8] }]);
  assert.equal(h.editor.snapshot()?.undo, 1);
  h.editor.undo();
  assert.equal(h.editor.marks().length, 3);
});

test("the text tool places a label, commits it, and moves an existing one by dragging", (t) => {
  const h = opened(t);
  h.editor.setTool("text");
  assert.equal(h.q(".status").textContent, "Click the picture to type. Click a text to change it, or drag it to move it.");
  pointer(h.frame, "pointerdown", 20, 50);
  pointer(h.frame, "pointerup", 20, 50);
  const box = h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox");
  assert.ok(box);
  assert.equal(h.editor.editingText(), true);
  const typed = new win.KeyboardEvent("keydown", { key: "e", cancelable: true });
  box.dispatchEvent(typed);
  h.editor.handleKey(typed);
  assert.deepEqual([typed.defaultPrevented, h.tools.tool], [false, "text"], "keys typed into the label are left alone");
  box.value = "Look\r\nhere  ";
  h.editor.commitText();
  assert.equal(h.frame.querySelector(".annotate-textbox"), null);
  const placed = h.editor.marks()[0];
  assert.ok(placed && placed.kind === "text");
  assert.equal(placed.text, "Look\nhere");
  pointer(h.frame, "pointerdown", 21, placed.y * 100 + 1);
  pointer(h.frame, "pointermove", 41, placed.y * 100 + 11);
  assert.equal(h.frame.classList.contains("is-moving"), true);
  pointer(h.frame, "pointerup", 41, placed.y * 100 + 11);
  const moved = h.editor.marks()[0];
  assert.ok(moved && moved.kind === "text");
  assert.deepEqual([moved.x, moved.y], [Math.round((placed.x + 0.2) * 10000) / 10000, Math.round((placed.y + 0.1) * 10000) / 10000]);
  assert.equal(h.editor.snapshot()?.undo, 2);
});

test("undo waits while a label is held, so the release still opens it", (t) => {
  const h = opened(t);
  h.editor.setTool("text");
  pointer(h.frame, "pointerdown", 20, 50);
  pointer(h.frame, "pointerup", 20, 50);
  const box = h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox");
  assert.ok(box);
  box.value = "Hold";
  h.editor.commitText();
  const placed = h.editor.marks()[0];
  assert.ok(placed && placed.kind === "text");
  pointer(h.frame, "pointerdown", 21, placed.y * 100 + 1);
  assert.equal(keydown(h.editor, { key: "z", ctrlKey: true }).defaultPrevented, true);
  assert.equal(h.editor.marks().length, 1);
  pointer(h.frame, "pointerup", 21, placed.y * 100 + 1);
  assert.equal(h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox")?.value, "Hold");
});

test("clear waits while a label is held, so the release still opens it", (t) => {
  const h = opened(t);
  h.editor.setTool("text");
  pointer(h.frame, "pointerdown", 20, 50);
  pointer(h.frame, "pointerup", 20, 50);
  const box = h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox");
  assert.ok(box);
  box.value = "Hold";
  h.editor.commitText();
  const placed = h.editor.marks()[0];
  assert.ok(placed && placed.kind === "text");
  pointer(h.frame, "pointerdown", 21, placed.y * 100 + 1);
  h.editor.clear();
  assert.equal(h.editor.marks().length, 1);
  pointer(h.frame, "pointerup", 21, placed.y * 100 + 1);
  assert.equal(h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox")?.value, "Hold");
});

test("while saving, drawing, history and tool changes are refused and onPaint reports the state", (t) => {
  const h = opened(t);
  pointer(h.frame, "pointerdown", 10);
  pointer(h.frame, "pointerup", 10);
  h.editor.setSaving(true);
  h.editor.paint();
  assert.deepEqual(h.painted.at(-1), { ready: true, saving: true });
  assert.equal(h.button('[data-aact="undo"]').disabled, true);
  h.editor.undo();
  h.editor.clear();
  keydown(h.editor, { key: "t" });
  pointer(h.frame, "pointerdown", 50);
  pointer(h.frame, "pointerup", 50);
  assert.deepEqual([h.editor.snapshot()?.marks.length, h.editor.snapshot()?.tool], [1, "pen"]);
  h.editor.setSaving(false);
  h.editor.paint();
  assert.deepEqual(h.painted.at(-1), { ready: true, saving: false });
});

test("finishGesture keeps a held stroke, and pointer events before ready draw nothing", (t) => {
  const h = setup(t);
  h.editor.open([]);
  pointer(h.frame, "pointerdown", 10);
  pointer(h.frame, "pointerup", 10);
  assert.equal(h.editor.snapshot()?.marks.length, 0);
  h.editor.ready();
  pointer(h.frame, "pointerdown", 10);
  pointer(h.frame, "pointermove", 50);
  assert.equal(frames.size, 1);
  h.editor.finishGesture();
  assert.equal(frames.size, 0);
  assert.equal(h.editor.snapshot()?.marks.length, 1);
  pointer(h.frame, "pointerup", 80);
  assert.equal(h.editor.snapshot()?.marks.length, 1);
});

test("marks opened in a stored shape that normalising changes count as unchanged until someone draws", (t) => {
  const stored = [{ kind: "pen", color: "#E5383B", width: 0.0100004, points: [0.10004, 0.1, 0.3, 0.3], extra: true }] as unknown as Mark[];
  const h = opened(t, stored);
  assert.equal(h.editor.changed(), false);
  assert.deepEqual(h.editor.snapshot()?.marks, [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.3, 0.3] }]);
  pointer(h.frame, "pointerdown", 60);
  pointer(h.frame, "pointerup", 60);
  assert.equal(h.editor.changed(), true);
});

test("a tool with no remembered colour draws and types in its default colour", (t) => {
  const h = setup(t);
  h.tools.color = {};
  h.editor.open([]);
  h.editor.ready();
  pointer(h.frame, "pointerdown", 20);
  pointer(h.frame, "pointerup", 20);
  h.editor.setTool("highlight");
  pointer(h.frame, "pointerdown", 30);
  pointer(h.frame, "pointerup", 30);
  h.editor.setTool("text");
  pointer(h.frame, "pointerdown", 50, 50);
  pointer(h.frame, "pointerup", 50, 50);
  const box = h.frame.querySelector<HTMLTextAreaElement>(".annotate-textbox");
  assert.ok(box);
  box.value = "Hi";
  h.editor.commitText();
  assert.deepEqual(h.editor.marks().map((m) => [m.kind, m.color]), [["pen", "#e5383b"], ["highlight", "#ffb703"], ["text", "#e5383b"]]);
  assert.equal(h.q('[data-color="#e5383b"]').getAttribute("aria-pressed"), "true");
});

test("two editors keep separate state, and dispose removes swatches, listeners and queued frames", (t) => {
  const a = opened(t);
  const other = win.document.createElement("section");
  win.document.body.appendChild(other);
  const otherHost = win.document.createElement("div");
  other.appendChild(otherHost);
  const b = setup(t, otherHost);
  b.editor.open([]);
  b.editor.ready();
  pointer(a.frame, "pointerdown", 10);
  pointer(a.frame, "pointerup", 10);
  assert.deepEqual([a.editor.snapshot()?.marks.length, b.editor.snapshot()?.marks.length], [1, 0]);
  const removeFrame = t.mock.method(a.frame, "removeEventListener");
  pointer(a.frame, "pointerdown", 10);
  pointer(a.frame, "pointermove", 40);
  assert.equal(frames.size, 1);
  a.editor.dispose();
  a.editor.dispose();
  assert.deepEqual(removeFrame.mock.calls.map(({ arguments: args }) => args[0]), ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]);
  assert.equal(frames.size, 0);
  assert.equal(a.q(".colors").children.length, 0);
  assert.equal(a.editor.snapshot(), null);
  pointer(a.frame, "pointerdown", 10);
  assert.equal(b.editor.snapshot()?.marks.length, 0);
});
