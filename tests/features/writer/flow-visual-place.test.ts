import { test } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { placeFlowVisualBox } from "../../../src/features/writer/flow-visual-place.ts";

function placed(viewHeight: number) {
  const page = jsdomWindow("<!doctype html><div></div>");
  const win = page as unknown as Window;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 844 });
  Object.defineProperty(win, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: { height: viewHeight, offsetTop: 0, scale: 1 } });
  const box = page.document.querySelector("div") as HTMLElement;
  box.getBoundingClientRect = () => ({ height: 300 }) as DOMRect;
  placeFlowVisualBox(win, box, { left: 20, bottom: 400 } as DOMRect);
  return { top: box.style.top, limit: box.style.maxHeight };
}

test("the Writer's Visual box opens above the on-screen keyboard", () => {
  assert.deepEqual(placed(508), { top: "196px", limit: "484px" });
});

test("with no keyboard the Visual box is placed by the window, as before", () => {
  assert.deepEqual(placed(844), { top: "408px", limit: "" });
});