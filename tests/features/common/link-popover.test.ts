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
  assert.ok(popover);
  for (const [selector, expected] of [
    ['[data-action="link-cancel"]', null],
    ['[data-action="link-confirm"]', "https://example.com"],
    ["input", "https://example.com"]
  ] as const) {
    const result: (string | null)[] = [];
    openLinkPopover(popover, href => result.push(href));
    const input: HTMLInputElement | null = popover.querySelector("input");
    assert.ok(input);
    assert.equal(input.value, "", "the address starts empty each time");
    input.value = "example.com";
    const target: HTMLElement | null = popover.querySelector(selector);
    assert.ok(target);
    target.focus();
    assert.equal(document.activeElement, target);
    assert.equal(target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), false);
    assert.deepEqual(result, [expected], selector);
    assert.equal(popover.hidden, true);
    assert.equal(target.isConnected, true, "the focused control stays until focus leaves it");
    target.blur();
    assert.equal(popover.childElementCount, 0);
  }
});

test("a link popover closed with focus elsewhere drops its controls at once, and an old blur cannot empty a reopened one", t => {
  const host = document.createElement("div");
  host.innerHTML = editableCellHtml({ toolbar: "script", value: "x" }) + "<button>Elsewhere</button>";
  document.body.append(host);
  t.after(() => host.remove());
  const popover = host.querySelector<HTMLElement>(".link-popover");
  const elsewhere = host.querySelector<HTMLElement>(":scope > button");
  assert.ok(popover && elsewhere);
  const close = openLinkPopover(popover, () => {});
  elsewhere.focus();
  assert.equal(popover.querySelectorAll("input, button").length, 3, "an open popover keeps its controls without focus");
  close();
  assert.equal(popover.childElementCount, 0);
  openLinkPopover(popover, () => {})();
  openLinkPopover(popover, () => {});
  popover.querySelector("button")?.focus();
  assert.equal(popover.querySelectorAll("input, button").length, 3);
});
