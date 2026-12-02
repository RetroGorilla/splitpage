import { test } from "node:test";
import assert from "node:assert/strict";
import { mountFlowTopbar } from "../../../src/features/title/flow-topbar.ts";
import { viewHarness } from "../view-harness.ts";

test("refreshing the header keeps keyboard focus on Write", (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const mode = h.document.getElementById("btn-write") as HTMLElement;
  const mounted = mountFlowTopbar(h.window);
  t.after(mounted.dispose);
  mode.focus();
  assert.equal(h.document.activeElement, mode);
  mounted.refresh();
  assert.equal(h.document.activeElement, mode);
});

test("disposing the header restores its original control positions", (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const mode = h.document.getElementById("btn-write") as HTMLElement;
  const close = h.document.getElementById("wr-close") as HTMLElement;
  const modeParent = mode.parentElement;
  const closeParent = close.parentElement;
  const mounted = mountFlowTopbar(h.window);
  t.after(mounted.dispose);
  mounted.dispose();
  assert.equal(h.document.querySelector(".writer-format"), null);
  assert.equal(mode.parentElement, modeParent);
  assert.equal(close.parentElement, closeParent);
  assert.equal(h.document.getElementById("wr-export"), null);
  assert.equal(h.document.body.classList.contains("writer-flow-bar"), false);
});

test("the shared writer toolbar preserves an additional button supplied by another phase", (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const button = h.document.createElement("button");
  button.className = "wr-fmt";
  button.setAttribute("data-cmd", "visual");
  button.textContent = "Visual";
  const bar = h.document.querySelector(".writer-bar") as HTMLElement;
  bar.append(button);
  const mounted = mountFlowTopbar(h.window);
  t.after(mounted.dispose);
  assert.equal(button.parentElement, bar);
  assert.equal(button.isConnected, true);
});

test("the shared header restores the existing controls when it unmounts", async (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const mode = h.document.getElementById("btn-write") as HTMLElement;
  const close = h.document.getElementById("wr-close") as HTMLElement;
  const originalMode = mode.outerHTML;
  const originalClose = close.outerHTML;
  const originalParent = close.parentElement;
  const mounted = mountFlowTopbar(h.window);
  const writer = h.document.getElementById("writer") as HTMLElement;
  writer.hidden = false;
  mounted.refresh();
  await Promise.resolve();
  assert.ok(h.document.body.classList.contains("writer-flow-open"));
  assert.ok(h.document.body.classList.contains("flow-seg-bar"));
  assert.ok(mode.closest(".flow-seg"), "Write stays in the production flow segment");
  assert.equal(close.parentElement, originalParent, "close stays in the writer bar, where CSS hides it beside the segment");
  assert.notEqual(close.textContent, "Split view");
  mounted.dispose();
  assert.equal(close.parentElement, originalParent);
  assert.equal(mode.outerHTML, originalMode);
  assert.equal(close.outerHTML, originalClose);
  assert.equal(h.document.querySelector(".writer-format"), null);
  writer.hidden = true;
  await Promise.resolve();
  assert.equal(h.document.body.classList.contains("writer-flow-bar"), false);
});

test("without the production flow segment the writer still moves Write and Split view beside the title", async (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const mode = h.document.getElementById("btn-write") as HTMLElement;
  const close = h.document.getElementById("wr-close") as HTMLElement;
  const seg = h.document.querySelector(".flow-seg") as HTMLElement;
  seg.before(mode);
  seg.remove();
  const mounted = mountFlowTopbar(h.window);
  t.after(mounted.dispose);
  (h.document.getElementById("writer") as HTMLElement).hidden = false;
  mounted.refresh();
  await Promise.resolve();
  assert.equal(h.document.body.classList.contains("flow-seg-bar"), false);
  assert.ok(close.closest(".topbar-row"));
  assert.equal(close.textContent, "Split view");
  assert.equal(mode.nextElementSibling, close);
});

test("a refresh writes the writer's top only when the header's bottom moved", (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const row = h.document.querySelector(".topbar-row") as HTMLElement;
  let bottom = 52;
  row.getBoundingClientRect = () => ({ bottom } as DOMRect);
  const body = h.document.body;
  let writes = 0;
  const set = body.style.setProperty.bind(body.style);
  body.style.setProperty = (property: string, value: string | null, priority?: string) => {
    if (property === "--writer-topbar-bottom") writes++;
    set(property, value, priority);
  };
  const mounted = mountFlowTopbar(h.window);
  t.after(mounted.dispose);
  assert.equal(body.style.getPropertyValue("--writer-topbar-bottom"), "52px");
  mounted.refresh();
  mounted.refresh();
  assert.equal(writes, 1, "an unchanged header writes nothing to the page's body");
  bottom = 60;
  mounted.refresh();
  assert.equal(writes, 2);
  assert.equal(body.style.getPropertyValue("--writer-topbar-bottom"), "60px");
  mounted.dispose();
  assert.equal(body.style.getPropertyValue("--writer-topbar-bottom"), "");
});
