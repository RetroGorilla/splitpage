import { bootApp, closeApp } from "./_app-boot.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { sidePanels } from "../bootstrap/wiring/ports/panels.ts";

test("a panel uses the same viewport cap during resize and when reopened", { timeout: 10000 }, async (t) => {
  t.after(closeApp);
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const panels = sidePanels();
  const mouse = (target, type, clientX) => {
    target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
  };
  for (const [id, viewport, width] of [
    ["comments-panel", 1180, 348],
    ["beat-panel", 1181, 376],
    ["gear-panel", 1180, 720]
  ]) {
    window.innerWidth = viewport;
    panels.open(id);
    const panel = document.getElementById(id);
    const handle = document.getElementById(id + "-resize-handle");
    mouse(handle, "mousedown", 700);
    mouse(document, "mousemove", 100);
    const dragged = panel.style.getPropertyValue("--panel-width");
    mouse(document, "mouseup", 100);
    panels.close(id);
    panels.open(id);
    assert.equal(dragged, width + "px", `${id} at ${viewport}px during the drag`);
    assert.equal(panel.style.getPropertyValue("--panel-width"), dragged, `${id} when reopened`);
    panels.close(id);
  }
});
