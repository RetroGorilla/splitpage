import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readBuiltCss } from "../../tools/css-colours.mjs";

const page = new window.DOMParser().parseFromString(readFileSync(new URL("../page.html", import.meta.url), "utf8"), "text/html");
const { css } = readBuiltCss();

function tokens(selector) {
  const at = css.indexOf(selector + " {");
  assert.notEqual(at, -1, "no rule for " + selector);
  const body = css.slice(at + selector.length + 2, css.indexOf("}", at));
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9A-Fa-f]{6})\s*;/g)) out[m[1]] = m[2].toUpperCase();
  return out;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("both title boxes show the app's name for an unnamed script as a placeholder, and keep their label", () => {
  for (const id of ["doc-title", "writer-title"]) {
    const box = page.getElementById(id);
    assert.ok(box, id);
    assert.equal(box.getAttribute("placeholder"), "Untitled Script", id);
    assert.equal(box.getAttribute("aria-label"), "Script title", id);
    assert.equal(box.getAttribute("value") || "", "", id + " holds no text of its own");
  }
});

test("the title placeholders are drawn in the faint text colour, readable in both themes", () => {
  for (const cls of [".doc-title", ".writer-title"]) {
    const rule = new RegExp("\\" + cls + "::placeholder[^{]*\\{[^}]*color:\\s*var\\(--text-faint\\)[^}]*opacity:\\s*1");
    assert.match(css, rule, cls);
  }
  for (const [name, block] of [["light", tokens(":root")], ["dark", tokens(':root[data-theme="dark"], .prompter, .prompter-line, body.pp-nav .topbar-row')]]) {
    for (const ground of ["--bg", "--surface"]) {
      const ratio = contrast(block["--text-faint"], block[ground]);
      assert.ok(ratio >= 4.5, name + " on " + ground + ": " + ratio.toFixed(2));
    }
  }
});
