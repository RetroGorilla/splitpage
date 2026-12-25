import { deleteConfirmation } from "../bootstrap/wiring/production-editing-owners.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { createHeldImageDecode } from "./_m4-matrix.mjs";

await bootApp();
const { commentSorting } = await import("../bootstrap/wiring/ports/preferences.ts");
const { mountCommentsFeature } = await import("../bootstrap/wiring/comments.ts");
const { documentTransitions } = await import("../bootstrap/wiring/transition-owners.ts");
const { render } = await import("../features/rows/render.ts");
const { openCommentComposer, openCommentsPanel, closeCommentComposer } = await import("../features/comments/comments.ts");
import { soloUndo } from "./_solo-undo.mjs";
after(closeApp);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const rootEvents = ["click", "mousedown", "input", "focusout", "paste", "keydown", "focusin", "beforeinput", "compositionstart", "compositionend", "dragstart", "dragend", "drop"];
const targets = {
  document: ["input", "compositionend"],
  window: ["pointerup/C", "pointercancel/C", "blur"],
  "comments-list": ["pointerdown/C"],
  "comment-modal": [...rootEvents, "mousedown", "click"], "comments-panel": [...rootEvents, "change"],
  "btn-comments": ["click"], "comments-panel-close": ["click"], "comments-sort": ["change"],
  "comment-close": ["click"], "comment-cancel": ["click"], "comment-post": ["click"], "comment-image-input": ["change"]
};

function open() {
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "d" + "c".repeat(32), title: "Comments lifetime",
      rows: [{ id: "r1", status: "todo", visualText: "Scene", audioText: "One" }],
      comments: [{ id: "c_one", kind: "anchor", rowId: "r1", field: "audioText", anchorId: "c_one", quotedText: "One", author: "Ada", body: "Existing comment", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", resolved: false, replies: [] }]
    } },
    reason: "comments-lifetime"
  });
  render();
}

function composer() {
  openCommentComposer({ id: "c_new", rowId: "r1", field: "audioText", quotedText: "One" });
}

function mount() {
  const owner = mountCommentsFeature();
  owner.mountRoots();
  owner.mountControls();
  return owner;
}

function fire(target, type, props = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

test("comments app: panel sort and filter changes announce to another preference listener", () => {
  open();
  const owner = mount();
  const announced = [];
  const listen = (event) => { announced.push(event.detail); };
  const nodeCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = window.CustomEvent;
  document.addEventListener("splitpage:pref", listen);
  try {
    openCommentsPanel();
    const sort = document.getElementById("comments-sort");
    sort.value = "recent";
    fire(sort, "change");
    fire(document.querySelector('#comments-filter-seg [data-filter="all"]'), "click");
    assert.equal(commentSorting.current(), "recent");
    assert.equal(localStorage.getItem("splitpage-comments-sort"), "recent");
    assert.equal(localStorage.getItem("splitpage-comments-filter"), '{"mode":"all","assignee":""}');
    assert.deepEqual(announced, [
      { key: "splitpage-comments-sort", value: "recent" },
      { key: "splitpage-comments-filter", value: '{"mode":"all","assignee":""}' }
    ]);
  } finally {
    document.removeEventListener("splitpage:pref", listen);
    globalThis.CustomEvent = nodeCustomEvent;
    localStorage.removeItem("splitpage-comments-sort");
    localStorage.removeItem("splitpage-panel-grouping");
    localStorage.removeItem("splitpage-comments-filter");
    owner.dispose();
  }
});

test("comments app: every document, root and control registration is removed and installed once on remount", () => {
  mountCommentsFeature().dispose();
  const order = [];
  const records = Object.entries(targets).map(([id, expected]) => {
    const target = id === "document" ? document : id === "window" ? window : document.getElementById(id);
    const added = [];
    const active = [];
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    const phase = (options) => typeof options === "boolean" ? options : !!options?.capture;
    target.addEventListener = function (type, fn, options) {
      const registration = type + (phase(options) ? "/C" : "");
      added.push(registration); active.push({ type, fn, capture: phase(options) }); order.push(id + ":" + registration);
      if (id === "comments-sort") assert.equal(this.value, commentSorting.current());
      return add.call(this, type, fn, options);
    };
    target.removeEventListener = function (type, fn, options) {
      const index = active.findIndex((entry) => entry.type === type && entry.fn === fn && entry.capture === phase(options));
      assert.ok(index >= 0, id + ":" + type);
      active.splice(index, 1);
      return remove.call(this, type, fn, options);
    };
    return { id, target, expected, added, active, add, remove };
  });
  let owner;
  try {
    owner = mount();
    assert.deepEqual(order, [
      "document:input", "document:compositionend",
      ...rootEvents.map((type) => "comment-modal:" + type), ...rootEvents.map((type) => "comments-panel:" + type),
      "btn-comments:click", "comments-panel-close:click", "comments-list:pointerdown/C",
      "window:pointerup/C", "window:pointercancel/C", "window:blur", "comments-panel:change", "comments-sort:change",
      "comment-close:click", "comment-cancel:click", "comment-post:click", "comment-modal:mousedown", "comment-modal:click", "comment-image-input:change"
    ]);
    assert.equal(order.length, 42);
    for (const r of records) assert.deepEqual(r.added, r.expected, r.id);
    owner.dispose(); owner.dispose();
    for (const r of records) assert.equal(r.active.length, 0, r.id);
    owner = mount();
    for (const r of records) {
      assert.deepEqual(r.added, [...r.expected, ...r.expected], r.id);
      assert.equal(r.active.length, r.expected.length, r.id);
    }
    owner.dispose();
    for (const r of records) assert.equal(r.active.length, 0, r.id);
  } finally {
    owner?.dispose();
    for (const r of records) { r.target.addEventListener = r.add; r.target.removeEventListener = r.remove; }
  }
});

for (const scenario of ["dispose and reopen", "same-ID document replacement", "stale completion after remount", "composer reopened", "same-ID body replacement", "normal completion"]) {
  test("comments app: held image completion, " + scenario, { timeout: 20000 }, async () => {
    open();
    const owner = mount();
    composer();
    const decode = createHeldImageDecode({ dataUrl: PNG });
    const restoreDecode = decode.install(window);
    decode.holdDecode();
    let replacement;
    try {
      const input = document.getElementById("comment-image-input");
      Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["image"], "picture.png", { type: "image/png" })] });
      fire(input, "change");
      assert.equal(input.value, "");
      await decode.arrivedAtDecode();
      assert.equal(decode.gates.parked("image.decode").length, 1);
      if (scenario === "dispose and reopen") {
        owner.dispose();
        open();
        composer();
      } else if (scenario === "same-ID document replacement") {
        const before = currentDocument();
        open();
        assert.notEqual(currentDocument(), before);
        assert.equal(currentDocument().docId, before.docId);
        composer();
      } else if (scenario === "stale completion after remount") {
        owner.dispose();
        replacement = mount();
        composer();
      } else if (scenario === "composer reopened") {
        closeCommentComposer(false);
        composer();
      } else if (scenario === "same-ID body replacement") {
        const body = document.getElementById("comment-body-editable");
        body.replaceWith(body.cloneNode(true));
      }
      const body = document.getElementById("comment-body-editable");
      body.innerHTML = "Replacement draft";
      const before = JSON.stringify(currentDocument());
      const modal = document.getElementById("comment-modal").innerHTML;
      const toast = document.getElementById("toast-host").innerHTML;
      decode.releaseDecode();
      await new Promise(setImmediate);
      assert.equal(decode.gates.parked("image.decode").length, 0);
      assert.equal(JSON.stringify(currentDocument()), before);
      if (scenario === "normal completion") {
        assert.equal(body.querySelectorAll("img").length, 1);
        assert.match(body.textContent, /Replacement draft/);
      } else {
        assert.equal(body.innerHTML, "Replacement draft");
        assert.equal(document.getElementById("comment-modal").innerHTML, modal);
        assert.equal(document.getElementById("toast-host").innerHTML, toast);
      }
    } finally {
      decode.gates.releaseAll("image.decode");
      await new Promise(setImmediate);
      restoreDecode();
      owner.dispose(); replacement?.dispose();
    }
  });
}

test("comments app: the thread menu opens with the arrow keys and closes on Escape or Tab", () => {
  open();
  const owner = mount();
  try {
    openCommentsPanel();
    const button = () => document.querySelector('[data-action="comment-menu"][data-id="c_one"]');
    const item = () => document.querySelector(".comment-menu-item");
    const press = key => fire(document.activeElement, "keydown", { key });
    for (const arrow of ["ArrowDown", "ArrowUp"]) {
      button().focus();
      assert.equal(press(arrow).defaultPrevented, true, arrow);
      assert.equal(document.activeElement, item(), arrow + " opens the menu on its item");
      assert.equal(press(arrow).defaultPrevented, true, arrow + " does not scroll the list");
      assert.equal(document.activeElement, item());

      assert.equal(press("Escape").defaultPrevented, true);
      assert.equal(item(), null);
      assert.equal(document.activeElement, button(), "Escape returns to the button");
      assert.equal(document.getElementById("comments-panel").hidden, false, "and leaves the panel open");
    }

    press("ArrowDown");
    button().focus();
    assert.equal(press("Escape").defaultPrevented, true);
    assert.equal(item(), null, "Escape on the button closes the menu too");
    assert.equal(document.getElementById("comments-panel").hidden, false);

    press("ArrowDown");
    assert.equal(press("Tab").defaultPrevented, false, "Tab moves on as usual");
    assert.equal(item(), null);
    assert.equal(button().getAttribute("aria-expanded"), "false");
  } finally { owner.dispose(); }
});

test("comments app: remount posts and replies once and dispose clears menus, drafts and armed deletion", () => {
  open();
  let owner = mount();
  openCommentsPanel();
  fire(document.querySelector('[data-action="toggle-reply"][data-id="c_one"]'), "click");
  const reply = document.querySelector('.reply-composer[data-for="c_one"] .cell-editable');
  reply.textContent = "Reply once";
  document.querySelector('.reply-composer[data-for="c_one"] .reply-name-input').value = "Ada";
  fire(document.querySelector('[data-action="reply-post"][data-id="c_one"]'), "click");
  assert.equal(currentDocument().comments[0].replies.length, 1);
  fire(document.querySelector('[data-action="comment-menu"][data-id="c_one"]'), "click");
  fire(document.querySelector('[data-action="delete-comment"][data-id="c_one"]'), "click");
  assert.equal(deleteConfirmation().armedId("comment"), "c_one");
  owner.dispose();
  assert.equal(deleteConfirmation().armedId("comment"), null);
  assert.equal(document.querySelector(".comment-menu"), null);
  owner = mount();
  try {
    openCommentsPanel();
    assert.equal(document.querySelector(".reply-composer"), null);
    composer();
    document.getElementById("comment-body-editable").textContent = "Post once";
    document.getElementById("comment-name").value = "Ada";
    fire(document.getElementById("comment-post"), "click");
    assert.equal(currentDocument().comments.filter((comment) => comment.body === "Post once").length, 1);
    const name = document.getElementById("comment-name");
    name.value = "A".repeat(100);
    fire(name, "input", { isComposing: true });
    assert.equal(name.value.length, 100);
    fire(name, "compositionend");
    assert.ok(name.value.length < 100);
  } finally { owner.dispose(); }
});

test("comments app: deleting an overlapped comment unwraps every span in every beat, and one undo restores them", () => {
  const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
  const comment = (id, rowId) => ({ id, kind: "anchor", rowId, field: "audioText", anchorId: id, quotedText: "x", author: "Ada", body: "Note " + id,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", resolved: false, replies: [] });
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "d" + "e".repeat(32), title: "Overlapping comments",
      rows: [
        { id: "r1", status: "todo", visualText: "Scene", audioText: "a" + cmt("C0", "b" + cmt("C1", "c")) + cmt("C1", "d") },
        { id: "r2", status: "todo", visualText: cmt("C1", "Shot"), audioText: cmt("C1", "e") + "f" }
      ],
      comments: [comment("C0", "r1"), comment("C1", "r1")]
    } },
    reason: "comments-overlap"
  });
  render();
  const cells = () => currentDocument().rows.map((row) => [row.visualText, row.audioText]);
  const text = (html) => { const box = document.createElement("div"); box.innerHTML = html; return box.textContent; };
  const marks = (id) => cells().flat().join("").split(`data-cmt="${id}"`).length - 1;
  const beforeCells = cells(), beforeComments = JSON.stringify(currentDocument().comments);
  assert.equal(marks("C1"), 4);
  const owner = mount();
  try {
    soloUndo.flush();
    const undoBefore = soloUndo.sizes().undo;
    openCommentsPanel();
    fire(document.querySelector('[data-action="comment-menu"][data-id="C1"]'), "click");
    fire(document.querySelector('[data-action="delete-comment"][data-id="C1"]'), "click");
    fire(document.querySelector('[data-action="delete-comment"][data-id="C1"]'), "click");
    assert.deepEqual(currentDocument().comments.map((c) => c.id), ["C0"]);
    assert.equal(marks("C1"), 0, "no span of the deleted comment keeps its mark");
    assert.equal(marks("C0"), 1, "the other comment keeps its mark");
    assert.deepEqual(cells().map((pair) => pair.map(text)), beforeCells.map((pair) => pair.map(text)), "the text is untouched");
    assert.equal(document.querySelectorAll('#rows .cmt-anchor[data-cmt="C1"]').length, 0);
    soloUndo.flush();
    assert.equal(soloUndo.sizes().undo, undoBefore + 1, "the delete is one undo step");
    assert.equal(soloUndo.undo().ok, true);
    assert.deepEqual(cells(), beforeCells);
    assert.equal(JSON.stringify(currentDocument().comments), beforeComments);
  } finally { owner.dispose(); }
});
