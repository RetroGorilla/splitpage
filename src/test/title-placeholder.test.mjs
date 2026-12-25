import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readBuiltCss } from "../../tools/css-colours.mjs";

const page = new window.DOMParser().parseFromString(readFileSync(new URL("../page.html", import.meta.url), "utf8"), "text/html");
const { css } = readBuiltCss();

test("both title boxes show the app's name for an unnamed script as a placeholder, and keep their label", () => {
  for (const id of ["doc-title", "writer-title"]) {
    const box = page.getElementById(id);
    assert.ok(box, id);
    assert.equal(box.getAttribute("placeholder"), "Untitled Script", id);
    assert.equal(box.getAttribute("aria-label"), "Script title", id);
    assert.equal(box.getAttribute("value") || "", "", id + " holds no text of its own");
  }
});

test("the title placeholders are drawn in the faint text colour", () => {
  for (const cls of [".doc-title", ".writer-title"]) {
    const rule = new RegExp("\\" + cls + "::placeholder[^{]*\\{[^}]*color:\\s*var\\(--text-faint\\)[^}]*opacity:\\s*1");
    assert.match(css, rule, cls);
  }
});
