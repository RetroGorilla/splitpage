import { test } from "node:test";
import assert from "node:assert/strict";
import { mountFlowSeg } from "../../../src/features/title/flow-seg.ts";
import { fakeActions, fakeWorkspace } from "../fakes.ts";
import { viewHarness } from "../view-harness.ts";

function setup() {
  const h = viewHarness();
  const ws = fakeWorkspace();
  const { actions, calls } = fakeActions();
  let posts = 0;
  let counts = 0;
  const documentListeners = new Set<() => void>();
  const before = h.entries.length;
  const mounted = mountFlowSeg(h.window, {
    workspace: ws.workspace,
    actions,
    postCount: () => { counts++; return posts; },
    onDocumentChange: (listener) => { documentListeners.add(listener); return () => { documentListeners.delete(listener); }; }
  });
  const pressed = (): string[] => ["btn-write", "btn-split", "btn-production", "btn-post"].filter((id) => h.el(id).getAttribute("aria-pressed") === "true");
  return {
    h, ws, calls, mounted, pressed, before, documentListeners,
    countCalls: (): number => counts,
    setPosts: (n: number): void => { posts = n; for (const listener of [...documentListeners]) listener(); }
  };
}

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });
const quiet = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 450); });

test("the production flow segment holds Write, Split, Production and Post in order", () => {
  const h = viewHarness();
  const seg = h.document.querySelector(".flow-seg");
  assert.ok(seg);
  assert.equal(seg.getAttribute("role"), "group");
  assert.equal(seg.getAttribute("aria-label"), "Production flow");
  assert.deepEqual([...seg.querySelectorAll("button")].map((b) => b.id), ["btn-write", "btn-split", "btn-production", "btn-post"]);
  assert.ok(h.el("btn-production").querySelector("#production-badge"));
  assert.ok(h.el("btn-post").querySelector("#post-badge"));
  assert.ok(h.el("btn-sidekick").querySelector("#comments-badge"));
  assert.ok(h.el("hide-shot-toggle").closest(".toolbar"), "Hide filmed beats moved out of the document meta");
  const row = h.document.querySelector(".topbar-row");
  assert.deepEqual([...(row?.children ?? [])].map((c) => c.className), ["topbar-left", "flow-seg", "toolbar"], "the segment is the row's middle column");
  assert.equal(h.document.querySelector(".toolbar")?.lastElementChild?.id, "btn-command", "Search ends the toolbar");
  for (const id of ["btn-gear", "btn-broll", "btn-comments"]) assert.ok(h.el(id).closest(".flow-legacy[hidden]"), id + " stays in the page for its hooks");
  h.window.close();
});

test("the segment shows the current step and follows the workspace and the writer", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  assert.deepEqual(s.pressed(), ["btn-split"]);
  assert.equal(s.h.document.body.getAttribute("data-flow-step"), "split");
  s.ws.workspace.set("post");
  assert.deepEqual(s.pressed(), ["btn-post"]);
  s.ws.setWriter(true);
  assert.deepEqual(s.pressed(), ["btn-write"]);
  assert.equal(s.h.document.body.getAttribute("data-flow-step"), "write");
  s.ws.setWriter(false);
  assert.deepEqual(s.pressed(), ["btn-post"]);
});

test("Production and Post run their actions from the button, and the step already showing does nothing", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.h.fire(s.h.el("btn-split"), "click");
  s.h.fire(s.h.el("btn-production"), "click");
  s.h.fire(s.h.el("btn-post"), "click");
  assert.deepEqual(s.calls, [{ id: "workspace-production", source: "button" }, { id: "workspace-post", source: "button" }]);
  s.ws.workspace.set("post");
  s.h.fire(s.h.el("btn-post"), "click");
  s.h.fire(s.h.el("btn-split"), "click");
  assert.deepEqual(s.calls.slice(2), [{ id: "split", source: "button" }]);
});

test("from the writer every step but Write runs its action, Production included", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.ws.setWriter(true);
  s.h.fire(s.h.el("btn-production"), "click");
  s.h.fire(s.h.el("btn-split"), "click");
  assert.deepEqual(s.calls, [{ id: "workspace-production", source: "button" }, { id: "split", source: "button" }]);
});

test("the Production side panel opening or closing leaves the workspace step alone", async (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const panel = s.h.el("production-panel");
  panel.hidden = false;
  await settle();
  assert.equal(s.ws.workspace.stored(), "split");
  assert.deepEqual(s.pressed(), ["btn-split"]);
  s.ws.workspace.set("post");
  panel.hidden = true;
  await settle();
  assert.equal(s.ws.workspace.stored(), "post");
  assert.deepEqual(s.pressed(), ["btn-post"]);
  assert.deepEqual(s.ws.sets, ["post"]);
});

test("the Post badge counts post items once edits settle, and hides at zero", async (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const badge = s.h.el("post-badge");
  assert.equal(badge.hidden, true);
  const counted = s.countCalls();
  for (let i = 0; i < 20; i++) s.setPosts(3);
  assert.equal(s.countCalls(), counted, "no count runs on the keystroke itself");
  await quiet();
  assert.equal(s.countCalls(), counted + 1, "a burst of edits counts once");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "3");
  s.setPosts(120);
  await quiet();
  assert.equal(badge.textContent, "99+");
  s.setPosts(0);
  await quiet();
  assert.equal(badge.hidden, true);
});

test("dispose removes the segment's listeners and subscriptions", async (t) => {
  const s = setup();
  t.after(() => { s.h.window.close(); });
  assert.ok(s.h.entries.length > s.before);
  s.mounted.dispose();
  s.mounted.dispose();
  assert.equal(s.h.entries.length, s.before);
  assert.equal(s.ws.listenerCount(), 0);
  assert.equal(s.documentListeners.size, 0);
  assert.equal(s.h.document.body.hasAttribute("data-flow-step"), false);
  s.h.el("production-panel").hidden = false;
  await settle();
  assert.deepEqual(s.ws.sets, []);
});
