import "./_dom.mjs";
import "./_copy-paste-mounted.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cellFromClipboard, clipboardOfCell } from "../features/clipboard/cell-clipboard.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { toHtml } from "../core/text/html.ts";
import { projection } from "../core/text/runs.ts";

const DOCS_PARAGRAPHS = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
  '<p dir="ltr"><span>One</span></p><p dir="ltr"><span>Two</span></p></b>';

test("a Google Docs paragraph wrapper does not add a blank final line", { timeout: 5000 }, () => {
  assert.equal(projection(cellFromClipboard(DOCS_PARAGRAPHS, "One\nTwo").cell), "One\nTwo");
});

test("an explicit final line break after the Google Docs wrapper is kept once", { timeout: 5000 }, () => {
  const html = DOCS_PARAGRAPHS + '\n<!--EndFragment--><br class="Apple-interchange-newline">';
  assert.equal(projection(cellFromClipboard(html, "One\nTwo\n").cell), "One\nTwo\n");
});

test("a Splitpage cut carries its own trailing line breaks and highlight", { timeout: 5000 }, () => {
  const html = "<mark>One</mark><br>Two<br><br>";
  const copied = clipboardOfCell(fromHtml(html), { keepComments: true, nonce: "here" });
  const pasted = cellFromClipboard(copied.html, copied.text, { nonce: "here" });
  assert.equal(toHtml(pasted.cell), html);
  assert.equal(pasted.fromCut, true);
});
