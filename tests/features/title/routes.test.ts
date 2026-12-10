import { test } from "node:test";
import assert from "node:assert/strict";
import { mountTitleRoutes } from "../../../src/features/title/routes.ts";
import type { TitleRoutes } from "../../../src/features/title/routes.ts";
import { changeSet } from "../../../src/application/session/change-set.ts";
import { harness } from "../../application/session-fakes.ts";
import type { HarnessHooks } from "../../application/session-fakes.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";

type Realm = Window & typeof globalThis;

function page() {
  const win = jsdomWindow() as unknown as Realm;
  win.document.body.innerHTML = '<input id="doc-title" value="Draft"><input id="writer-title" value="Draft">';
  const input = (id: string): HTMLInputElement => win.document.getElementById(id) as HTMLInputElement;
  return { win, main: input("doc-title"), writer: input("writer-title") };
}

function opened(p: ReturnType<typeof page>, hooks?: HarnessHooks) {
  const h = harness(undefined, hooks);
  h.session.adopt({ title: "Draft", docId: "d" + "4".repeat(32), rows: [] });
  h.log.length = 0;
  h.published.length = 0;
  const pages: string[] = [];
  const calls: string[] = [];
  const title = (): string | null => h.session.read((doc) => (doc ? doc.title : null));
  const mount = (): TitleRoutes => mountTitleRoutes({
    main: p.main,
    writer: p.writer,
    ports: {
      run: (command) => { calls.push("run"); return h.session.run(command); },
      current: title,
      pageTitle: () => { pages.push(String(title())); },
      undo: { breakCoalescing: () => { calls.push("break"); } },
      gesture: (e) => (e.ctrlKey && e.key === "z" ? (e.shiftKey ? "redo" : "undo") : e.ctrlKey && e.key === "y" ? "redo" : null),
      step: (dir) => { calls.push(dir); }
    }
  });
  return { h, pages, calls, title, mount };
}

function inputOf(p: ReturnType<typeof page>, input: HTMLInputElement, value: string, inputType: string): void {
  input.value = value;
  input.dispatchEvent(new p.win.InputEvent("input", { bubbles: true, inputType }));
}

test("title routes: Ctrl+Z and Ctrl+Y in either title step the document's undo, not the box's own", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  for (const box of [p.main, p.writer]) {
    const undo = new p.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    box.dispatchEvent(undo);
    assert.equal(undo.defaultPrevented, true);
    const redo = new p.win.KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true });
    box.dispatchEvent(redo);
    assert.equal(redo.defaultPrevented, true);
    const history = new p.win.InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true });
    box.dispatchEvent(history);
    assert.equal(history.defaultPrevented, true);
    const plain = new p.win.KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true });
    box.dispatchEvent(plain);
    assert.equal(plain.defaultPrevented, false);
  }
  assert.deepEqual(t.calls, ["undo", "redo", "undo", "undo", "redo", "undo"]);
});

test("title routes: a gesture already taken, or with no document open, is left alone", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  const taken = new p.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
  taken.preventDefault();
  p.main.dispatchEvent(taken);
  assert.deepEqual(t.calls, []);
  const h = harness();
  const calls: string[] = [];
  const q = page();
  mountTitleRoutes({ main: q.main, writer: q.writer, ports: {
    run: (c) => h.session.run(c), current: () => null, pageTitle: () => {},
    undo: { breakCoalescing: () => { calls.push("break"); } }, gesture: () => "undo", step: (dir) => { calls.push(dir); }
  } });
  const none = new q.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
  q.main.dispatchEvent(none);
  assert.equal(none.defaultPrevented, false);
  assert.deepEqual(calls, []);
});

test("title routes: typing joins the group, a paste, drop or cut is a step of its own, and leaving the box ends the group", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  inputOf(p, p.main, "Drafts", "insertText");
  assert.deepEqual(t.calls, ["run"]);
  t.calls.length = 0;
  for (const kind of ["insertFromPaste", "insertFromDrop", "deleteByCut"]) {
    inputOf(p, p.writer, p.writer.value + kind.length, kind);
    assert.deepEqual(t.calls, ["break", "run", "break"], kind);
    t.calls.length = 0;
  }
  p.main.dispatchEvent(new p.win.FocusEvent("blur"));
  p.writer.dispatchEvent(new p.win.FocusEvent("blur"));
  assert.deepEqual(t.calls, ["break", "break"]);
});

function type(p: ReturnType<typeof page>, input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new p.win.Event("input", { bubbles: true }));
}

test("title routes: the main title is one set-title edit, then the page title follows", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  type(p, p.main, "Final");
  assert.equal(t.title(), "Final");
  assert.deepEqual(t.h.published.map((c) => c.changes), [changeSet({ docFields: ["title", "titleOrigin"] })]);
  assert.deepEqual(t.pages, ["Final"]);
});

test("title routes: the Writer's title is one set-title edit, mirrored to the main title, then the page title follows", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  type(p, p.writer, "Final");
  assert.equal(t.title(), "Final");
  assert.equal(t.h.published.length, 1);
  assert.equal(p.main.value, "Final");
  assert.deepEqual(t.pages, ["Final"]);
});

test("title routes: an unchanged title makes no edit", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  type(p, p.main, "Draft");
  type(p, p.writer, "Draft");
  assert.deepEqual(t.h.published, []);
  assert.deepEqual(t.pages, []);
});

test("title routes: a refused title puts the document's words back in the box", () => {
  const p = page();
  const t = opened(p);
  t.h.deny("review");
  t.mount();
  type(p, p.writer, "Mine");
  assert.equal(p.writer.value, "Draft");
  assert.equal(p.main.value, "Draft", "nothing is mirrored");
  type(p, p.main, "Mine");
  assert.equal(p.main.value, "Draft");
  assert.equal(t.title(), "Draft");
  assert.deepEqual(t.h.published, []);
  assert.deepEqual(t.pages, []);
});

test("title routes: a failed title is rolled back, puts the words back and is thrown", () => {
  const p = page();
  const t = opened(p, {
    attribute: () => ({ changes: changeSet({ docFields: ["personColors"] }), apply: () => { throw new Error("no colour"); } })
  });
  t.mount();
  const reported: unknown[] = [];
  p.win.addEventListener("error", (e) => { reported.push(e.error); e.preventDefault(); });
  type(p, p.writer, "Broken");
  assert.equal(t.title(), "Draft");
  assert.equal(p.writer.value, "Draft");
  assert.equal(p.main.value, "Draft");
  assert.deepEqual(t.h.published, []);
  assert.equal(reported.length, 1);
  assert.match(String((reported[0] as Error).message), /no colour/);
});

test("title routes: with no document open nothing runs and the box is left alone, as before", () => {
  const p = page();
  const h = harness();
  mountTitleRoutes({ main: p.main, writer: p.writer, ports: {
    run: (c) => h.session.run(c), current: () => null, pageTitle: () => { throw new Error("not reached"); },
    undo: { breakCoalescing: () => {} }, gesture: () => null, step: () => { throw new Error("not reached"); }
  } });
  type(p, p.main, "Nothing");
  assert.equal(p.main.value, "Nothing");
  assert.deepEqual(h.published, []);
});

test("title routes: the accepted input value and caret are left to the browser", () => {
  const p = page();
  const t = opened(p);
  t.mount();
  const title = "a".repeat(299) + " END";
  p.writer.value = title;
  p.writer.setSelectionRange(300, 300);
  p.writer.dispatchEvent(new p.win.Event("input", { bubbles: true }));
  assert.equal(t.title(), title);
  assert.equal(p.writer.value, title);
  assert.equal(p.main.value, title);
  assert.equal(p.writer.selectionStart, 300);
});

test("title routes: dispose removes both registrations, and a remount handles each input once", () => {
  const p = page();
  const t = opened(p);
  const first = t.mount();
  first.dispose();
  first.dispose();
  type(p, p.main, "Gone");
  assert.deepEqual(t.h.published, []);
  const second = t.mount();
  type(p, p.writer, "Back");
  assert.equal(t.h.published.length, 1);
  assert.equal(t.title(), "Back");
  t.calls.length = 0;
  p.main.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(t.calls, ["undo"]);
  second.dispose();
  p.main.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  p.main.dispatchEvent(new p.win.FocusEvent("blur"));
  assert.deepEqual(t.calls, ["undo"]);
});
