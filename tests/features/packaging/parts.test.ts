import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { element, keepFieldFocus } from "../../../src/features/packaging/parts.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;

test("a packaging rebuild keeps a field's selection and the end it was made from", t => {
  const document = win.document, root = document.createElement("div");
  document.body.append(root);
  t.after(() => { root.remove(); });
  const rebuild = () => {
    const field = element(document, "input");
    field.setAttribute("data-input", "title");
    field.value = "Night shot";
    root.replaceChildren(field);
  };
  rebuild();
  for (const direction of ["backward", "forward"] as const) {
    const field = root.querySelector("input") as HTMLInputElement;
    field.focus();
    field.setSelectionRange(6, 10, direction);
    keepFieldFocus(root, rebuild);
    const again = root.querySelector("input") as HTMLInputElement;
    assert.notEqual(again, field);
    assert.equal(document.activeElement, again);
    assert.deepEqual([again.selectionStart, again.selectionEnd, again.selectionDirection], [6, 10, direction]);
  }
});
