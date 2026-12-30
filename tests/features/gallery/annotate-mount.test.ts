import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createActionRegistry, registerAll } from "../../../src/application/actions.ts";
import type { DocumentRow } from "../../../src/core/document/validated.ts";
import type { Mark } from "../../../src/core/document/gallery.ts";
import { rowSlots } from "../../../src/core/document/gallery.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { galleryActions } from "../../../src/features/gallery/actions.ts";
import type { GalleryMount, GalleryPorts } from "../../../src/features/gallery/ports.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeCollaboration, fakeDocument, fakeNotices, fakeOwnership, fakePictures } from "../fakes.ts";

type AnnotateState = { tool: string; marks: Mark[]; undo: number; redo: number; text: Mark | null; ready: boolean };
const win = jsdomWindow() as unknown as Window & typeof globalThis & {
  __annotateTest?: { state: () => AnnotateState | null };
};
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.getComputedStyle = win.getComputedStyle.bind(win);
const annotate = await import("../../../src/features/gallery/annotate.ts");
const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");

function element(id: string): HTMLElement {
  const el = win.document.getElementById(id);
  assert.ok(el);
  return el;
}

function click(id: string): void {
  element(id).click();
}

function pointer(type: string, x = 0): void {
  const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x });
  Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "pen" } });
  element("annotate-frame").dispatchEvent(event);
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve); });
}

function setup(t: TestContext, existingMarks = 0) {
  const parsed = new win.DOMParser().parseFromString(page, "text/html");
  const modal = parsed.getElementById("annotate-modal");
  assert.ok(modal);
  win.document.body.innerHTML = '<button id="outside">Outside</button>' + modal.outerHTML;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  realm.requestAnimationFrame = (run: FrameRequestCallback) => { frames.set(++nextFrame, run); return nextFrame; };
  realm.cancelAnimationFrame = (id: number) => { frames.delete(id); };
  realm.ResizeObserver = undefined;
  const context: Record<string, unknown> = { measureText: () => ({ width: 20 }) };
  const ctx = new Proxy(context, { get: (target, key): unknown => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  t.mock.method(element("annotate-frame"), "getBoundingClientRect", () => new win.DOMRect(0, 0, 100, 100));
  t.mock.method(win.HTMLCanvasElement.prototype, "getContext", () => ctx);
  t.mock.method(win.HTMLCanvasElement.prototype, "toBlob", (callback: BlobCallback) => {
    callback(new Blob([new Uint8Array([2])], { type: "image/png" }));
  });
  const store = fakePictures();
  const ref = store.pictures.intern(new Uint8Array([1]));
  assert.ok(ref);
  const row: Record<string, unknown> = { id: "r1", imageRef: ref };
  const refs = { [ref.sha256]: ref };
  if (existingMarks) {
    const flattened = store.pictures.intern(new Uint8Array([3]));
    assert.ok(flattened);
    refs[flattened.sha256] = flattened;
    row.imageRef = flattened;
    row.imageAnnotation = { imageRef: ref, marks: [
      { kind: "text", color: "#e5383b", size: 0.045, x: 0, y: 0, text: "Existing label" },
      ...Array.from({ length: existingMarks - 1 }, () => ({ kind: "pen", color: "#e5383b", width: 0.008, points: [0.8, 0.8] }))
    ] };
  }
  const reader = fakeDocument(migrateRows({ schema: 2, rows: [row] }, fakeMigration(refs).ports));
  const notices = fakeNotices();
  const ownership = fakeOwnership();
  const edits: { rowId: string; message: string; row: DocumentRow }[] = [];
  let accepted = true, held = false;
  const collaboration = fakeCollaboration();
  const ports: GalleryPorts = {
    document: reader.document, notices: notices.notices,
    collaboration,
    pictures: { ...store.pictures, store: picture => { void store.pictures.persist([picture.sha256]); return picture; } },
    ownership: ownership.ownership,
    cells: { editGallery: (rowId, message, edit) => {
      const source = reader.document.current()?.rows[0];
      assert.ok(source);
      const row = JSON.parse(JSON.stringify(source)) as DocumentRow;
      edit(row);
      edits.push({ rowId, message, row });
      return { changed: accepted && !held, held };
    } }
  };
  const holder: { current: GalleryMount | null } = { current: null };
  const registry = createActionRegistry();
  const unregister = registerAll(registry, galleryActions(() => holder.current));
  const mount = () => { holder.current = annotate.startAnnotate(ports); return holder.current; };
  const loaded = async () => {
    assert.equal(registry.invoke("annotate-picture", "button", { rowId: "r1", slot: 0 }).kind, "ran");
    await settle();
    const img = element("annotate-img");
    Object.defineProperties(img, { naturalWidth: { value: 100, configurable: true }, naturalHeight: { value: 100, configurable: true } });
    img.dispatchEvent(new win.Event("load"));
    await settle();
    assert.equal(win.__annotateTest?.state()?.ready, true);
  };
  const dispose = () => { holder.current?.dispose(); holder.current = null; unregister(); };
  return { ports, collaboration, registry, reader, store, ref, notices, ownership, edits, frames, mount, loaded, dispose,
    refuse: () => { accepted = false; }, hold: () => { held = true; } };
}

test("gallery mounts with ports, refuses missing originals, and keeps its action hidden", async (t) => {
  const h = setup(t);
  try {
    assert.equal(h.registry.invoke("annotate-picture", "button").kind, "unavailable");
    h.mount();
    assert.equal(h.registry.view("annotate-picture")?.visible, false);
    assert.equal(annotate.openAnnotator("absent", 0), false);
    assert.equal(annotate.openAnnotator("r1", 1), false);
    h.store.forget(h.ref.sha256);
    assert.equal(annotate.openAnnotator("r1", 0), true);
    await settle();
    assert.equal(annotate.annotatorOpen(), false);
    assert.equal(h.notices.shown.at(-1)?.message, "The original of this picture isn’t available here, so it can’t be annotated right now.");
    h.reader.replace(null);
    assert.equal(annotate.openAnnotator("r1", 0), false);
  } finally {
    h.dispose();
  }
});

test("drawing, local undo and redo save through picture storage and cell editing", async (t) => {
  const h = setup(t);
  try {
    h.mount();
    await h.loaded();
    pointer("pointerdown");
    pointer("pointerup");
    assert.equal(win.__annotateTest?.state()?.marks.length, 1);
    click("annotate-undo");
    assert.equal(win.__annotateTest?.state()?.marks.length, 0);
    click("annotate-redo");
    assert.equal(win.__annotateTest?.state()?.marks.length, 1);
    click("annotate-done");
    await settle();
    assert.equal(h.edits.length, 1);
    assert.equal(h.edits[0]?.rowId, "r1");
    assert.equal(h.edits[0]?.message, "Picture annotated");
    const saved = h.edits[0];
    assert.ok(saved);
    assert.equal(rowSlots(saved.row)[0]?.annotation?.marks.length, 1);
    assert.equal(h.store.persisted.length, 1);
    assert.equal(annotate.annotatorOpen(), false);
  } finally {
    h.dispose();
  }
});

test("the annotator saves all 500 visible marks and refuses another stroke", { timeout: 5000 }, async (t) => {
  const h = setup(t, 499);
  t.after(h.dispose);
  h.mount();
  await h.loaded();
  pointer("pointerdown", 40);
  pointer("pointerup", 40);
  assert.equal(win.__annotateTest?.state()?.marks.length, 500);
  pointer("pointerdown", 50);
  pointer("pointerup", 50);
  const visible = win.__annotateTest?.state()?.marks;
  assert.equal(visible?.length, 500);
  click("annotate-done");
  await settle();
  const saved = h.edits[0];
  assert.ok(saved);
  assert.deepEqual(rowSlots(saved.row)[0]?.annotation?.marks, visible);
});

test("a full annotation shows the limit and allows edits to existing labels", { timeout: 5000 }, async (t) => {
  const h = setup(t, 500);
  t.after(h.dispose);
  h.mount();
  await h.loaded();
  const full = win.__annotateTest?.state()?.marks;
  win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "h", cancelable: true }));
  pointer("pointerdown", 50);
  pointer("pointerup", 50);
  assert.match(element("annotate-status").textContent ?? "", /500 marks/);
  assert.equal(win.__annotateTest?.state()?.marks.length, full?.length);
  win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "t", cancelable: true }));
  pointer("pointerdown", 50);
  pointer("pointerup", 50);
  assert.equal(win.document.querySelector(".annotate-textbox"), null);
  pointer("pointerdown", 1);
  pointer("pointerup", 1);
  const box = win.document.querySelector<HTMLTextAreaElement>(".annotate-textbox");
  assert.ok(box);
  box.value = "Edited label";
  click("annotate-cancel");
  assert.equal(element("annotate-cancel").textContent, "Discard changes?");
  win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "p", cancelable: true }));
});

test("late encoding loses document ownership and never edits the replacement", async (t) => {
  const h = setup(t);
  try {
    let encode: BlobCallback | undefined;
    t.mock.method(win.HTMLCanvasElement.prototype, "toBlob", (callback: BlobCallback) => { encode = callback; });
    h.mount();
    await h.loaded();
    pointer("pointerdown");
    pointer("pointerup");
    click("annotate-done");
    await settle();
    assert.ok(encode);
    h.ownership.replace();
    encode(new Blob([new Uint8Array([2])]));
    await settle();
    assert.equal(h.edits.length, 0);
    assert.equal(annotate.annotatorOpen(), false);
    assert.equal(h.notices.shown.at(-1)?.message, "The annotations were not saved because the script changed.");
  } finally {
    h.dispose();
  }
});

test("a refused gallery edit leaves the annotator open and reports the failure", async (t) => {
  const h = setup(t);
  try {
    h.refuse();
    h.mount();
    await h.loaded();
    pointer("pointerdown");
    pointer("pointerup");
    click("annotate-done");
    await settle();
    assert.equal(h.edits.length, 1);
    assert.equal(annotate.annotatorOpen(), true);
    assert.equal(h.notices.shown.at(-1)?.message, "Could not save the annotations to this picture.");
  } finally {
    h.dispose();
  }
});

test("a gallery edit held by the shared session leaves the annotator open and adds no warning to the session's refusal", async (t) => {
  const h = setup(t);
  try {
    h.hold();
    h.mount();
    await h.loaded();
    pointer("pointerdown");
    pointer("pointerup");
    const shown = h.notices.shown.length;
    click("annotate-done");
    await settle();
    assert.equal(h.edits.length, 1);
    assert.equal(annotate.annotatorOpen(), true);
    assert.equal(h.notices.shown.length, shown);
  } finally {
    h.dispose();
  }
});

function key(init: KeyboardEventInit): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", { cancelable: true, ...init });
  win.dispatchEvent(event);
  return event;
}

function disabled(id: string): boolean {
  return (element(id) as HTMLButtonElement).disabled;
}

function deferEncoding(t: TestContext): () => void {
  let encode: BlobCallback | undefined;
  t.mock.method(win.HTMLCanvasElement.prototype, "toBlob", (callback: BlobCallback) => { encode = callback; });
  return () => {
    assert.ok(encode, "the flatten is waiting for the encoder");
    encode(new Blob([new Uint8Array([2])]));
  };
}

function savedMarks(edits: { row: DocumentRow }[]): unknown[] | undefined {
  assert.equal(edits.length, 1);
  const saved = edits[0];
  assert.ok(saved);
  return rowSlots(saved.row)[0]?.annotation?.marks;
}

async function drawThreeUndoOne(): Promise<void> {
  key({ key: "p" });
  for (const x of [10, 40, 70]) {
    pointer("pointerdown", x);
    pointer("pointerup", x);
  }
  click("annotate-undo");
  assert.equal(win.__annotateTest?.state()?.marks.length, 2);
  assert.equal(win.__annotateTest?.state()?.redo, 1);
}

const pressesWhileSaving: [string, () => void][] = [
  ["Clear button", () => { click("annotate-clear"); }],
  ["Undo button", () => { click("annotate-undo"); }],
  ["Redo button", () => { click("annotate-redo"); }],
  ["Ctrl+Z", () => { assert.equal(key({ key: "z", ctrlKey: true }).defaultPrevented, true); }],
  ["Ctrl+Y", () => { assert.equal(key({ key: "y", ctrlKey: true }).defaultPrevented, true); }],
  ["Ctrl+Shift+Z", () => { assert.equal(key({ key: "Z", ctrlKey: true, shiftKey: true }).defaultPrevented, true); }],
  ["eraser key", () => { key({ key: "e" }); }],
  ["text tool button", () => { (win.document.querySelector('[data-aact="tool"][data-tool="text"]') as HTMLButtonElement).click(); }]
];

for (const [name, press] of pressesWhileSaving) {
  test("while saving, the " + name + " leaves the drawing unchanged and the saved picture matches the screen", { timeout: 5000 }, async (t) => {
    const h = setup(t);
    t.after(h.dispose);
    const encode = deferEncoding(t);
    h.mount();
    await h.loaded();
    await drawThreeUndoOne();
    const before = win.__annotateTest?.state();
    click("annotate-done");
    await settle();
    assert.equal(element("annotate-status").textContent, "Saving…");
    assert.deepEqual([disabled("annotate-undo"), disabled("annotate-redo"), disabled("annotate-clear"), disabled("annotate-done")], [true, true, true, true]);
    press();
    const after = win.__annotateTest?.state();
    assert.deepEqual(after?.marks, before?.marks);
    assert.equal(after?.tool, before?.tool);
    assert.equal(after?.undo, before?.undo);
    assert.equal(after?.redo, before?.redo);
    assert.equal(win.document.querySelector(".annotate-textbox"), null);
    encode();
    await settle();
    await settle();
    assert.deepEqual(savedMarks(h.edits), after?.marks);
    assert.equal(annotate.annotatorOpen(), false);
  });
}

test("Done pressed while a pen stroke is held saves that stroke and the pointer-up adds nothing after", { timeout: 5000 }, async (t) => {
  const h = setup(t);
  t.after(h.dispose);
  const encode = deferEncoding(t);
  h.mount();
  await h.loaded();
  key({ key: "p" });
  pointer("pointerdown", 10);
  pointer("pointerup", 10);
  pointer("pointerdown", 40);
  pointer("pointermove", 60);
  click("annotate-done");
  await settle();
  const shown = win.__annotateTest?.state()?.marks;
  assert.equal(shown?.length, 2);
  pointer("pointermove", 80);
  pointer("pointerup", 90);
  assert.deepEqual(win.__annotateTest?.state()?.marks, shown);
  encode();
  await settle();
  await settle();
  assert.deepEqual(savedMarks(h.edits), shown);
  assert.equal(annotate.annotatorOpen(), false);
});

test("Done pressed while a label placement is held opens no text box during saving", { timeout: 5000 }, async (t) => {
  const h = setup(t);
  t.after(() => { key({ key: "p" }); h.dispose(); });
  const encode = deferEncoding(t);
  h.mount();
  await h.loaded();
  key({ key: "p" });
  pointer("pointerdown", 10);
  pointer("pointerup", 10);
  key({ key: "t" });
  pointer("pointerdown", 60);
  click("annotate-done");
  await settle();
  pointer("pointerup", 60);
  assert.equal(win.document.querySelector(".annotate-textbox"), null);
  assert.equal(win.__annotateTest?.state()?.text, null);
  const shown = win.__annotateTest?.state()?.marks;
  encode();
  await settle();
  await settle();
  assert.deepEqual(savedMarks(h.edits), shown);
  assert.equal(annotate.annotatorOpen(), false);
});

test("after a refused save the annotator's controls work again", { timeout: 5000 }, async (t) => {
  const h = setup(t);
  t.after(h.dispose);
  h.refuse();
  const encode = deferEncoding(t);
  h.mount();
  await h.loaded();
  await drawThreeUndoOne();
  click("annotate-done");
  await settle();
  assert.equal(disabled("annotate-undo"), true);
  encode();
  await settle();
  await settle();
  assert.equal(annotate.annotatorOpen(), true);
  assert.deepEqual([disabled("annotate-undo"), disabled("annotate-redo"), disabled("annotate-clear"), disabled("annotate-done")], [false, false, false, false]);
  click("annotate-redo");
  assert.equal(win.__annotateTest?.state()?.marks.length, 3);
  key({ key: "z", ctrlKey: true });
  assert.equal(win.__annotateTest?.state()?.marks.length, 2);
  key({ key: "e" });
  assert.equal(win.__annotateTest?.state()?.tool, "eraser");
  key({ key: "p" });
  click("annotate-clear");
  assert.equal(win.__annotateTest?.state()?.marks.length, 0);
});

for (const how of ["Cancel button", "Escape"]) {
  test("while saving, " + how + " still discards and nothing is saved", { timeout: 5000 }, async (t) => {
    const h = setup(t);
    t.after(h.dispose);
    const encode = deferEncoding(t);
    h.mount();
    await h.loaded();
    key({ key: "p" });
    pointer("pointerdown", 10);
    pointer("pointerup", 10);
    click("annotate-done");
    await settle();
    assert.equal(element("annotate-status").textContent, "Saving…");
    for (let i = 0; i < 2; i++) {
      if (how === "Escape") key({ key: "Escape" }); else click("annotate-cancel");
    }
    assert.equal(annotate.annotatorOpen(), false);
    encode();
    await settle();
    await settle();
    assert.equal(h.edits.length, 0);
  });
}

for (const earlier of ["none", "still announced", "dismissed"]) {
  test(`a shared restore while an annotation saves closes the drawing at once and saves nothing (earlier restore: ${earlier})`, { timeout: 5000 }, async (t) => {
    const h = setup(t);
    t.after(h.dispose);
    const encode = deferEncoding(t);
    h.collaboration.enter();
    h.mount();
    if (earlier !== "none") h.collaboration.noteRestore(7);
    if (earlier === "dismissed") h.collaboration.dismissRestore();
    await h.loaded();
    pointer("pointerdown", 10);
    pointer("pointerup", 10);
    click("annotate-done");
    await settle();
    h.collaboration.noteRestore(9);
    assert.equal(annotate.annotatorOpen(), false);
    encode();
    await settle();
    await settle();
    assert.equal(h.edits.length, 0);
    assert.deepEqual(h.notices.shown.map((n) => n.message), ["The annotations were not saved because the script changed."]);
  });
}

const notRestoredWhileSaving: [string, (h: ReturnType<typeof setup>) => void, (h: ReturnType<typeof setup>) => void][] = [
  ["a restore during the drawing", (h) => { h.collaboration.noteRestore(9); }, () => {}],
  ["dismissing an earlier restore", () => {}, (h) => { h.collaboration.dismissRestore(); }],
  ["another change to the shared state", () => {}, (h) => { h.collaboration.setLocalPending(true); }],
  ["the shared session ending", () => {}, (h) => { h.collaboration.leave(); }]
];

for (const [name, drawing, saving] of notRestoredWhileSaving) {
  test(name + " does not stop an annotation from saving", { timeout: 5000 }, async (t) => {
    const h = setup(t);
    t.after(h.dispose);
    const encode = deferEncoding(t);
    h.collaboration.enter();
    h.collaboration.noteRestore(7);
    h.mount();
    await h.loaded();
    pointer("pointerdown", 10);
    pointer("pointerup", 10);
    drawing(h);
    click("annotate-done");
    await settle();
    saving(h);
    assert.equal(annotate.annotatorOpen(), true);
    encode();
    await settle();
    await settle();
    assert.equal(savedMarks(h.edits)?.length, 1);
    assert.deepEqual(h.notices.shown, []);
  });
}

test("disposal closes drawing, cancels frames, removes swatches and listeners, and permits remount", async (t) => {
  const h = setup(t);
  try {
    const addWindow = t.mock.method(win, "addEventListener");
    const removeWindow = t.mock.method(win, "removeEventListener");
    const addFrame = t.mock.method(element("annotate-frame"), "addEventListener");
    const removeFrame = t.mock.method(element("annotate-frame"), "removeEventListener");
    const first = h.mount();
    assert.deepEqual(addWindow.mock.calls.map(({ arguments: args }) => args[0]), ["keydown", "resize"]);
    assert.deepEqual(addFrame.mock.calls.map(({ arguments: args }) => args[0]), ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]);
    await h.loaded();
    pointer("pointerdown");
    pointer("pointermove", 20);
    assert.equal(h.frames.size, 1);
    first.dispose();
    first.dispose();
    assert.equal(annotate.annotatorOpen(), false);
    assert.equal(element("annotate-modal").hidden, true);
    assert.equal(element("annotate-colors").children.length, 0);
    assert.equal(h.frames.size, 0);
    assert.equal(win.__annotateTest, undefined);
    assert.deepEqual(removeWindow.mock.calls.map(({ arguments: args }) => args[0]), ["keydown", "resize"]);
    assert.deepEqual(removeFrame.mock.calls.map(({ arguments: args }) => args[0]), ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]);
    const key = new win.KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    win.dispatchEvent(key);
    assert.equal(key.defaultPrevented, false);
    h.mount();
    first.dispose();
    assert.equal(element("annotate-colors").children.length, 6);
    await h.loaded();
    click("annotate-cancel");
    assert.equal(annotate.annotatorOpen(), false);
    assert.equal(h.edits.length, 0);
  } finally {
    h.dispose();
  }
});
