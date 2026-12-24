import test from "node:test";
import assert from "node:assert/strict";
import { mountOverlay } from "../../../src/features/overlay/mount.ts";
import type { OverlayPorts, OverlayMount } from "../../../src/features/overlay/mount.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakeScreen } from "../fakes.ts";

type Realm = Window & typeof globalThis;
const expectedOrder = ["document:mousedown/C", "toolbar:mousedown/B", "window:keydown/B", "document:focusout/B", "writer-bar:mousedown/B", "document:focusin/B", "window:keydown/B"];
const SIDE_PANELS = ["comments-panel", "production-panel", "gear-panel", "broll-panel", "history-panel", "beat-panel"];

function harness() {
  const win = jsdomWindow() as unknown as Realm;
  const doc = win.document;
  doc.body.innerHTML = '<div class="toolbar" id="toolbar"><button class="btn"><span id="toolbar-button"></span></button><input id="toolbar-input"></div>' +
    '<div class="row-menu-wrap"><button id="menu-item"></button></div><input id="outside">' +
    '<div id="rows"><div class="cell-editable" id="cell" tabindex="0">The host walks in</div></div>' +
    '<div id="production-panel" hidden><button id="production-button"></button></div><div id="comment-modal" hidden></div>' +
    '<div id="comments-panel" hidden><button id="comments-button"></button></div>' +
    '<div id="gear-panel" hidden><button id="gear-button"></button></div><div id="broll-panel" hidden><button id="broll-button"></button></div>' +
    '<div id="history-panel" hidden><button id="history-button"></button></div><section id="tagging-help" hidden></section>' +
    '<div id="beat-panel" hidden><button id="beat-step"></button><button id="beat-back"></button></div>' +
    '<div id="writer"><div id="writer-doc" class="is-flow" tabindex="0"><p class="wr-beat" id="first" tabindex="0"></p><p class="wr-beat" id="second" tabindex="0"></p></div><button id="wr-close"></button>' +
    '<div class="writer-bar" id="writer-bar"><button class="wr-fmt"><span id="writer-button"></span></button><input id="writer-input"></div></div>' +
    '<nav id="phone-bar"><button class="phone-tab" id="phone-script"></button></nav><div class="modal-backdrop" id="modal"><input id="modal-input"></div><div class="toast"><button id="toast-button"></button></div>';
  const el = (id: string): HTMLElement => {
    const target = doc.getElementById(id);
    assert.ok(target, id);
    return target;
  };
  doc.querySelector(".toolbar");
  const calls: string[] = [];
  const view = fakeScreen();
  const state = { selected: false, writer: false, painting: false, ghost: false, find: false };
  const log = (name: string) => (): void => { calls.push(name); };
  const ports: OverlayPorts = {
    screen: view.screen,
    closeRowMenus: log("close-menus"), selectedKeys: () => state.selected ? ["tag"] : [],
    clearProductionSelection: () => { calls.push("clear-selection"); state.selected = false; },
    renderProduction: log("render"), closeCommentComposer: (cancelled) => { calls.push("composer:" + cancelled); },
    closeSidePanel: (id) => { calls.push("close:" + id); el(id).hidden = true; },
    findOpen: () => state.find, writerOpen: () => state.writer,
    closeFind: () => { state.find = false; },
    paintingScreen: () => state.painting, hasTagGhost: () => state.ghost,
    hideTagGhost: () => { calls.push("ghost"); state.ghost = false; }, closeWriter: log("writer"),
    focus: (target) => { calls.push("focus:" + target.id); target.focus(); }
  };
  const order: string[] = [];
  const records = [
    { id: "document", target: doc as EventTarget, expected: ["mousedown/C", "focusout/B", "focusin/B"] },
    { id: "toolbar", target: el("toolbar") as EventTarget, expected: ["mousedown/B"] },
    { id: "window", target: win as EventTarget, expected: ["keydown/B", "keydown/B"] },
    { id: "writer-bar", target: el("writer-bar") as EventTarget, expected: ["mousedown/B"] }
  ].map(({ id, target, expected }) => {
    const added: string[] = [];
    const held: { fn: EventListenerOrEventListenerObject | null; key: string }[] = [];
    const active: typeof held = [];
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    const key = (type: string, options?: boolean | EventListenerOptions): string => type + ((typeof options === "boolean" ? options : options?.capture) ? "/C" : "/B");
    target.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void => {
      const entry = { fn, key: key(type, options) };
      added.push(entry.key); held.push(entry); active.push(entry); order.push(id + ":" + entry.key);
      add(type, fn, options);
    };
    target.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void => {
      const index = active.findIndex((entry) => entry.fn === fn && entry.key === key(type, options));
      assert.ok(index >= 0, id + ":" + type);
      active.splice(index, 1);
      remove(type, fn, options);
    };
    return { id, expected, added, held, active };
  });
  function fire(target: EventTarget, type: string, key?: string): Event {
    const event = key === undefined ? new win.Event(type, { bubbles: true, cancelable: true }) :
      new win.KeyboardEvent(type, { bubbles: true, cancelable: true, key });
    target.dispatchEvent(event);
    return event;
  }
  const begin = () => mountOverlay({ window: win, ports });
  function stages(owner: OverlayMount): void {
    owner.mountToolbar(); owner.mountCommentsEscape(); owner.mountWriterBar(); owner.mountWriterFocus();
  }
  const mount = () => { const owner = begin(); stages(owner); return owner; };
  return { win, doc, el, calls, state, ports, view, order, records, fire, begin, stages, mount };
}

test("Writer focus yields to the screen overlay in front", () => {
  const h = harness();
  const owner = h.mount();
  h.state.writer = true;
  try {
    for (const blocker of ["dialog", "launcher", "tour", "prompter"] as const) {
      h.view.state[blocker] = true;
      h.el("outside").focus();
      assert.equal(h.doc.activeElement, h.el("outside"), blocker);
      h.el("outside").blur();
      h.view.state[blocker] = false;
    }
    h.el("outside").focus();
    assert.equal(h.doc.activeElement, h.el("writer-doc"));
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: all seven registrations retain target, order, phase and multiplicity across disposal and remount", () => {
  const h = harness();
  let owner = h.begin();
  try {
    assert.deepEqual(h.order, [expectedOrder[0]]);
    h.stages(owner); h.stages(owner);
    assert.deepEqual(h.order, expectedOrder);
    for (const r of h.records) { assert.deepEqual(r.added, r.expected, r.id); assert.equal(r.active.length, r.expected.length, r.id); }
    owner.dispose(); owner.dispose(); h.stages(owner);
    for (const r of h.records) assert.equal(r.active.length, 0, r.id);
    assert.deepEqual(h.order, expectedOrder);
    owner = h.mount();
    assert.deepEqual(h.order, [...expectedOrder, ...expectedOrder]);
    for (const r of h.records) { assert.deepEqual(r.added, [...r.expected, ...r.expected], r.id); assert.equal(r.active.length, r.expected.length, r.id); }
    owner.dispose();
    for (const r of h.records) assert.equal(r.active.length, 0, r.id);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: captured outside mousedown closes menus before a target stops propagation and shields nested menu targets", () => {
  const h = harness();
  const owner = h.mount();
  h.el("outside").addEventListener("mousedown", (event) => { h.calls.push("target"); event.stopPropagation(); });
  try {
    const event = h.fire(h.el("outside"), "mousedown");
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(h.calls, ["close-menus", "target"]);
    h.calls.length = 0;
    h.fire(h.el("menu-item"), "mousedown");
    assert.deepEqual(h.calls, []);
    h.fire(h.doc, "mousedown");
    assert.deepEqual(h.calls, ["close-menus"]);
    owner.dispose(); h.calls.length = 0;
    h.fire(h.el("outside"), "mousedown");
    assert.deepEqual(h.calls, ["target"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: toolbar and Writer formatting retain selection only for their button descendants", () => {
  const h = harness();
  const owner = h.mount();
  try {
    for (const id of ["toolbar-button", "writer-button"]) assert.equal(h.fire(h.el(id), "mousedown").defaultPrevented, true, id);
    for (const id of ["toolbar", "toolbar-input", "writer-bar", "writer-input"]) assert.equal(h.fire(h.el(id), "mousedown").defaultPrevented, false, id);
    owner.dispose();
    for (const id of ["toolbar-button", "writer-button"]) assert.equal(h.fire(h.el(id), "mousedown").defaultPrevented, false, id);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Escape clears visible production selection before composer or panel without stopping later handlers", () => {
  const h = harness();
  const owner = h.mount();
  let later = 0;
  h.win.addEventListener("keydown", () => { later++; });
  try {
    h.state.selected = true;
    h.el("production-panel").hidden = false;
    h.el("comment-modal").hidden = false;
    assert.equal(h.fire(h.win, "keydown", "Escape").defaultPrevented, true);
    assert.deepEqual(h.calls, ["clear-selection", "render"]);
    h.calls.length = 0; h.el("production-panel").hidden = true; h.el("comments-panel").hidden = false;
    assert.equal(h.fire(h.win, "keydown", "Escape").defaultPrevented, true);
    assert.deepEqual(h.calls, ["composer:true"]);
    h.calls.length = 0; h.el("comment-modal").hidden = true;
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, ["close:comments-panel"]);
    h.calls.length = 0;
    h.fire(h.win, "keydown", "Escape"); h.fire(h.win, "keydown", "Enter");
    assert.deepEqual(h.calls, []);
    assert.equal(later, 5);
    h.state.selected = true; h.el("production-panel").hidden = true; h.el("comment-modal").hidden = false;
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, ["composer:true"]);
    assert.equal(h.state.selected, true);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Writer focus trap preserves paint, closed Writer, modal, toast and internal-focus exceptions", () => {
  const h = harness();
  const owner = h.mount();
  try {
    h.fire(h.el("outside"), "focusin");
    h.state.writer = true; h.state.painting = true;
    h.fire(h.el("outside"), "focusin");
    h.state.painting = false;
    for (const id of ["first", "second", "wr-close", "writer-input", "toast-button"]) h.fire(h.el(id), "focusin");
    h.view.state.dialog = true;
    h.fire(h.el("modal-input"), "focusin");
    h.view.state.dialog = false;
    h.fire(h.doc, "focusin");
    assert.deepEqual(h.calls, []);
    h.el("outside").focus();
    assert.deepEqual(h.calls, ["focus:writer-doc"]);
    assert.equal(h.doc.activeElement, h.el("writer-doc"));
    h.calls.length = 0; h.el("modal").hidden = true;
    h.fire(h.el("modal-input"), "focusin");
    assert.deepEqual(h.calls, ["focus:writer-doc"]);
    h.calls.length = 0; h.el("first").remove();
    h.fire(h.el("outside"), "focusin");
    assert.deepEqual(h.calls, ["focus:writer-doc"]);
    h.calls.length = 0; h.el("writer-doc").classList.remove("is-flow");
    h.fire(h.el("outside"), "focusin");
    assert.deepEqual(h.calls, ["focus:wr-close"]);
    h.calls.length = 0; h.el("wr-close").remove();
    h.fire(h.el("outside"), "focusin");
    assert.deepEqual(h.calls, []);
    owner.dispose(); h.el("writer-doc").classList.add("is-flow");
    h.el("outside").focus();
    assert.deepEqual(h.calls, []);
    assert.equal(h.doc.activeElement, h.el("outside"));
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: the Writer focus trap leaves focus on a phone bar tab", () => {
  const h = harness();
  const owner = h.mount();
  try {
    h.state.writer = true;
    h.el("phone-script").focus();
    assert.deepEqual(h.calls, []);
    assert.equal(h.doc.activeElement, h.el("phone-script"));
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: the Writer focus trap lets keyboard focus move through the Beat panel", () => {
  const h = harness();
  const owner = h.mount();
  try {
    h.state.writer = true;
    h.el("beat-panel").hidden = false;
    h.el("beat-step").focus();
    h.el("beat-back").focus();
    assert.deepEqual(h.calls, []);
    assert.equal(h.doc.activeElement, h.el("beat-back"));
    h.el("outside").focus();
    assert.deepEqual(h.calls, ["focus:writer-doc"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Writer Escape dismisses the ghost before closing and preserves interleaved window handler order", () => {
  const h = harness();
  h.win.addEventListener("keydown", () => { h.calls.push("before"); });
  const owner = h.begin();
  owner.mountCommentsEscape();
  h.win.addEventListener("keydown", () => { h.calls.push("between"); });
  owner.mountWriterFocus();
  h.win.addEventListener("keydown", () => { h.calls.push("after"); });
  try {
    h.state.writer = true; h.state.ghost = true; h.el("comment-modal").hidden = false;
    assert.equal(h.fire(h.win, "keydown", "Escape").defaultPrevented, true);
    assert.deepEqual(h.calls, ["before", "composer:true", "between", "after"]);
    h.calls.length = 0; h.el("comment-modal").hidden = true;
    assert.equal(h.fire(h.win, "keydown", "Escape").defaultPrevented, false);
    assert.deepEqual(h.calls, ["before", "between", "ghost", "after"]);
    h.calls.length = 0;
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, ["before", "between", "writer", "after"]);
    h.calls.length = 0; h.state.writer = false;
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, ["before", "between", "after"]);
    h.calls.length = 0; h.state.writer = true;
    h.fire(h.win, "keydown", "Enter");
    assert.deepEqual(h.calls, ["before", "between", "after"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Escape that a dialog takes leaves the Writer open behind it", () => {
  const h = harness();
  const owner = h.mount();
  h.state.writer = true;
  try {
    h.view.state.dialog = true;
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, []);
    h.view.state.dialog = false;
    h.el("modal-input").addEventListener("keydown", (event) => { event.preventDefault(); }, { once: true });
    h.fire(h.el("modal-input"), "keydown", "Escape");
    assert.deepEqual(h.calls, []);
    h.fire(h.win, "keydown", "Escape");
    assert.deepEqual(h.calls, ["writer"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("Writer permits keyboard focus on the occurrence control", () => {
  const h = harness();
  const owner = h.mount();
  const button = h.doc.createElement("button");
  button.id = "tag-edit-action";
  h.doc.body.append(button);
  h.state.writer = true;
  try {
    button.focus();
    assert.equal(h.doc.activeElement, button);
    assert.deepEqual(h.calls, []);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: every row acts once after remount and retained handlers stop at disposal", () => {
  const h = harness();
  const prior = h.mount();
  prior.dispose();
  const owner = h.mount();
  try {
    h.state.writer = true; h.el("comments-panel").hidden = false;
    h.fire(h.el("outside"), "mousedown");
    h.fire(h.el("toolbar-button"), "mousedown");
    h.fire(h.win, "keydown", "Escape");
    h.fire(h.win, "keydown", "Escape");
    h.fire(h.el("writer-button"), "mousedown");
    h.fire(h.el("outside"), "focusin");
    assert.deepEqual(h.calls, ["close-menus", "close-menus", "close:comments-panel", "writer", "close-menus", "focus:writer-doc"]);
    owner.dispose(); h.calls.length = 0;
    for (const r of h.records) {
      for (const entry of r.held) {
        assert.equal(typeof entry.fn, "function");
        const event = new h.win.KeyboardEvent(entry.key.split("/")[0] as string, { key: "Escape" });
        Object.defineProperty(event, "target", { value: h.el("outside") });
        (entry.fn as EventListener)(event);
      }
    }
    assert.deepEqual(h.calls, []);
    h.fire(h.win, "keydown", "Escape"); h.fire(h.el("outside"), "mousedown"); h.fire(h.el("outside"), "focusin");
    assert.deepEqual(h.calls, []);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: disposal removes every listener newest first and silences retained callbacks", () => {
  const h = harness();
  const added: { target: EventTarget; type: string; fn: EventListenerOrEventListenerObject | null; options: boolean | AddEventListenerOptions | undefined }[] = [];
  const removed: typeof added = [];
  for (const target of [h.doc, h.win, h.el("toolbar"), h.el("writer-bar")]) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void => {
      added.push({ target, type, fn, options });
      assert.ok(fn);
      add(type, fn, options);
    };
    target.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void => {
      removed.push({ target, type, fn, options });
      assert.ok(fn);
      remove(type, fn, options);
    };
  }
  const owner = h.mount();
  try {
    assert.equal(added.length, 7);
    assert.deepEqual(added.filter((entry) => entry.options === true).map((entry) => [entry.target, entry.type]), [[h.doc, "mousedown"]]);
    owner.dispose();
    owner.dispose();
    assert.equal(removed.length, 7);
    assert.deepEqual(removed, [...added].reverse());
    h.calls.length = 0;
    for (const entry of added) {
      assert.equal(typeof entry.fn, "function");
      (entry.fn as EventListener)(new h.win.Event(entry.type));
    }
    assert.deepEqual(h.calls, []);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: detached targets keep their open-only behavior until disposal", () => {
  const h = harness();
  const owner = h.mount();
  const button = h.el("toolbar-button");
  h.el("toolbar").remove();
  try {
    assert.equal(h.fire(button, "mousedown").defaultPrevented, true);
    owner.dispose();
    assert.equal(h.fire(button, "mousedown").defaultPrevented, false);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Escape from the script closes whichever side panel is open and leaves the caret where it was", () => {
  const h = harness();
  const owner = h.mount();
  try {
    for (const id of SIDE_PANELS) {
      h.el(id).hidden = false;
      h.el("cell").focus();
      const event = h.fire(h.el("cell"), "keydown", "Escape");
      assert.equal(event.defaultPrevented, true, id);
      assert.deepEqual(h.calls, ["close:" + id], id);
      assert.equal(h.el(id).hidden, true, id);
      assert.equal(h.doc.activeElement, h.el("cell"), id);
      h.calls.length = 0;
    }
    h.fire(h.el("cell"), "keydown", "Escape");
    assert.deepEqual(h.calls, []);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: whatever is nearer keeps Escape and the panel closes on the next press", () => {
  const h = harness();
  const owner = h.mount();
  const nearer: [string, () => void, () => void][] = [
    ["a handler that used the press", () => { h.el("cell").addEventListener("keydown", (event) => { event.preventDefault(); }, { once: true }); }, () => {}],
    ["a handler that stopped the press", () => { h.el("cell").addEventListener("keydown", (event) => { event.stopPropagation(); }, { once: true }); }, () => {}],
    ["the Find bar", () => { h.state.find = true; }, () => { h.state.find = false; }],
    ["the tagging reference", () => { h.el("tagging-help").hidden = false; }, () => { h.el("tagging-help").hidden = true; }],
    ...(["loading", "dialog", "launcher", "tour", "newtab", "prompter", "shotlist"] as const).map((blocker): [string, () => void, () => void] =>
      [blocker, () => { h.view.state[blocker] = true; }, () => { h.view.state[blocker] = false; }])
  ];
  try {
    for (const id of SIDE_PANELS) {
      for (const [name, open, close] of nearer) {
        h.el(id).hidden = false;
        h.el("cell").focus();
        open();
        h.fire(h.el("cell"), "keydown", "Escape");
        assert.deepEqual(h.calls, [], id + " under " + name);
        assert.equal(h.el(id).hidden, false, id + " under " + name);
        if (name === "the Find bar") assert.equal(h.state.find, false);
        if (name === "the tagging reference") assert.equal(h.el("tagging-help").hidden, false);
        close();
        h.fire(h.el("cell"), "keydown", "Escape");
        assert.deepEqual(h.calls, ["close:" + id], id + " after " + name);
        h.calls.length = 0;
      }
    }
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Escape from a focused toast or during composition leaves the panel open", () => {
  const h = harness();
  const owner = h.mount();
  try {
    h.el("comments-panel").hidden = false;
    h.fire(h.el("toast-button"), "keydown", "Escape");
    const composing = new h.win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape", isComposing: true });
    h.el("cell").dispatchEvent(composing);
    assert.deepEqual(h.calls, []);
    assert.equal(h.el("comments-panel").hidden, false);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: closing a panel from inside it puts focus and the selection back in the script", () => {
  const h = harness();
  const owner = h.mount();
  try {
    for (const id of SIDE_PANELS) {
      h.el(id).hidden = false;
      const cell = h.el("cell");
      cell.focus();
      const range = h.doc.createRange();
      range.setStart(cell.firstChild as Text, 4);
      range.setEnd(cell.firstChild as Text, 8);
      h.win.getSelection()?.removeAllRanges();
      h.win.getSelection()?.addRange(range);
      const inside = h.el(id).querySelector("button") as HTMLElement;
      inside.focus();
      h.win.getSelection()?.removeAllRanges();
      h.fire(inside, "keydown", "Escape");
      assert.deepEqual(h.calls, ["close:" + id, "focus:cell"], id);
      assert.equal(h.doc.activeElement, cell, id);
      const back = h.win.getSelection()?.getRangeAt(0);
      assert.equal(back?.startOffset, 4, id);
      assert.equal(back?.endOffset, 8, id);
      h.calls.length = 0;
    }
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: beside the Writer one Escape closes the panel and the next closes the Writer", () => {
  const h = harness();
  const owner = h.mount();
  try {
    h.state.writer = true;
    h.el("beat-panel").hidden = false;
    h.el("writer-doc").focus();
    h.calls.length = 0;
    h.fire(h.el("writer-doc"), "keydown", "Escape");
    assert.deepEqual(h.calls, ["close:beat-panel"]);
    assert.equal(h.doc.activeElement, h.el("writer-doc"));
    h.calls.length = 0;
    h.fire(h.el("writer-doc"), "keydown", "Escape");
    assert.deepEqual(h.calls, ["writer"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: first Escape leaves a filled panel field intact, second closes the panel", () => {
  const h = harness();
  const owner = h.mount();
  try {
    const panel = h.el("gear-panel");
    panel.hidden = false;
    const field = h.doc.createElement("textarea");
    field.id = "gear-quickadd-input";
    panel.append(field);
    h.el("cell").focus();
    field.focus();
    field.value = "Drone";
    assert.equal(h.fire(field, "keydown", "Escape").defaultPrevented, true);
    assert.equal(field.value, "Drone");
    assert.equal(panel.hidden, false);
    assert.equal(h.doc.activeElement, h.el("cell"));
    assert.deepEqual(h.calls, ["focus:cell"]);
    h.fire(h.el("cell"), "keydown", "Escape");
    assert.equal(panel.hidden, true);
    assert.deepEqual(h.calls, ["focus:cell", "close:gear-panel"]);
  } finally { owner.dispose(); h.win.close(); }
});

test("overlay: Escape from a panel field that holds typed text and did not use the press keeps the panel open", () => {
  const h = harness();
  const owner = h.mount();
  try {
    for (const id of SIDE_PANELS) {
      h.el(id).insertAdjacentHTML("beforeend", '<input class="add"><textarea class="note"></textarea><div class="reply" contenteditable="true" tabindex="0"></div>');
      h.el(id).hidden = false;
      const fields = [h.el(id).querySelector("input.add"), h.el(id).querySelector("textarea.note"), h.el(id).querySelector(".reply")] as HTMLElement[];
      for (const field of fields) {
        if (field.matches("input, textarea")) (field as HTMLInputElement).value = "Park"; else field.textContent = "First";
        field.focus();
        h.fire(field, "keydown", "Escape");
        assert.deepEqual(h.calls, [], id + " " + field.className);
        assert.equal(h.el(id).hidden, false, id + " " + field.className);
        if (field.matches("input, textarea")) (field as HTMLInputElement).value = "  "; else field.textContent = "";
      }
      h.fire(fields[0] as HTMLElement, "keydown", "Escape");
      assert.deepEqual(h.calls, ["close:" + id], id + " with the field empty");
      h.calls.length = 0;
    }
  } finally { owner.dispose(); h.win.close(); }
});
