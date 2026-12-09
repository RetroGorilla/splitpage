import { test } from "node:test";
import assert from "node:assert/strict";
import { stackedMarkdownCell } from "../../../src/adapters/formats/stacked-markdown.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { RunInput } from "../../../src/core/text/runs.ts";

const T = (text: string, marks: RunInput["marks"] = {}): RunInput => ({ text, marks });
const read = (md: string, directions = true) => stackedMarkdownCell(md, directions);

test("the stacked reader takes CommonMark's escapes, emphasis, strikethrough and links", () => {
  assert.deepEqual(read("\\*a\\* **b** *c* ~~d~~ C:\\Users C:\\\\ [e](https://e.x/a\\(1\\))"), normalizeCell([
    T("*a* "), T("b", { b: true }), T(" "), T("c", { i: true }), T(" "), T("d", { s: true }), T(" C:\\Users C:\\ "),
    T("e", { href: "https://e.x/a(1)" })
  ]));
  assert.deepEqual(read("[C:\\\\](https://e.x/) [x\\](y)"), normalizeCell([T("C:\\", { href: "https://e.x/" }), T(" [x](y)")]));
});

test("the stacked reader turns the export's own HTML tags into marks and leaves any other tag as text", () => {
  assert.deepEqual(read("<u>a</u> <mark>b</mark> <STRONG>c</STRONG> <em>d</em> <s>e</s>"), normalizeCell([
    T("a", { u: true }), T(" "), T("b", { hl: true }), T(" "), T("c", { b: true }), T(" "), T("d", { i: true }), T(" "), T("e", { s: true })
  ]));
  assert.deepEqual(read("<u>open <em>x</em> </s> <br> <script>y</script>"), normalizeCell([
    T("<u>open "), T("x", { i: true }), T(" </s> <br> <script>y</script>")
  ]));
});

test("a table cell's <br> tags are its line breaks, and an escaped one stays text", () => {
  assert.deepEqual(stackedMarkdownCell("a<br>b \\<br> c<BR/>d\\\\<br />e", false, true), normalizeCell([T("a\nb <br> c\nd\\\ne")]));
  assert.deepEqual(stackedMarkdownCell("a<br>b", false), normalizeCell([T("a<br>b")]), "a stacked cell keeps the tag as text");
});

test("the stacked reader keeps backticks, entities, pictures and bare addresses as typed", () => {
  assert.deepEqual(read("`a` &amp; ![p](https://e.x/p.png) <https://e.x/> https://e.x/"),
    normalizeCell([T("`a` &amp; !"), T("p", { href: "https://e.x/p.png" }), T(" <https://e.x/> https://e.x/")]));
  assert.deepEqual(read("[x](javascript:alert(1))"), normalizeCell([T("[x](javascript:alert(1))")]));
});

test("the stacked reader keeps spaces round a line break", () => {
  assert.deepEqual(read("a \n  b\n\nc"), normalizeCell([T("a \n  b\n\nc")]));
});

test("the stacked reader reads ((…)) as a direction across lines and marks, and an unclosed one as text", () => {
  assert.deepEqual(read("a ((b **c**\nd)) e"), normalizeCell([
    T("a "), T("b ", { dir: true }), T("c", { dir: true, b: true }), T("\nd", { dir: true }), T(" e")
  ]));
  assert.deepEqual(read("\\((x)) ((y\\)) z"), normalizeCell([T("((x)) ((y)) z")]));
  assert.deepEqual(read("((y\\)))"), normalizeCell([T("y)", { dir: true })]));
  assert.deepEqual(read("((a"), normalizeCell([T("((a")]));
  assert.deepEqual(read("((a))", false), normalizeCell([T("((a))")]));
});
