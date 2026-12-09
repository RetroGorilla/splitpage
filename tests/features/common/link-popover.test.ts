import "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { editableCellHtml } from "../../../src/features/common/editable-cell.ts";
import { openLinkPopover } from "../../../src/features/common/link-popover.ts";

Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent });

test("Enter in the link popover activates the focused control", { timeout: 5000 }, t => {
  const host = document.createElement("div");
  host.innerHTML = editableCellHtml({ toolbar: "script", value: "x" });
  document.body.append(host);
  t.after(() => host.remove());
  const popover = host.querySelector<HTMLElement>(".link-popover");
  const input = popover?.querySelector("input");
  assert.ok(popover && input);
  for (const [selector, expected] of [
    ['[data-action="link-cancel"]', null],
    ['[data-action="link-confirm"]', "https://example.com"],
    ["input", "https://example.com"]
  ] as const) {
    const result: (string | null)[] = [];
    openLinkPopover(popover, href => result.push(href));
    input.value = "example.com";
    const target: HTMLElement | null = popover.querySelector(selector);
    assert.ok(target);
    target.focus();
    assert.equal(document.activeElement, target);
    assert.equal(target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), false);
    assert.deepEqual(result, [expected], selector);
    assert.equal(popover.hidden, true);
  }
});
