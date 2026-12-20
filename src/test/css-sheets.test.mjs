import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "../../build.mjs";
import { appCss } from "../../tools/css-inputs.mjs";
import { cssSheets, desktopWidthQuery, topLevelRules } from "../../tools/css-sheets.mjs";

const css = appCss();
const sheets = cssSheets(css);

test("the sheets hold the app's CSS unchanged and in order", () => {
  assert.equal(sheets.join(""), css);
  assert.ok(sheets.length > 1);
});

test("a width query that flips on the desktop shares a sheet only with the same query", () => {
  for (const sheet of sheets) {
    const queries = new Set(topLevelRules(sheet).filter((rule) => rule.trim()).map(desktopWidthQuery));
    assert.equal(queries.size, 1, [...queries].join(" | "));
  }
  assert.ok(sheets.some((sheet) => /max-width: 1299px/.test(desktopWidthQuery(sheet) ?? "")));
});

test("phone-only and other queries stay with the rules around them", () => {
  const source = ".a { color: red; }\n@media (max-width: 760px) { .a { color: blue; } }\n@media (min-width: 761px) { .b { top: 0; } }\n" +
    "@media (hover: none) { .a { top: 0; } }\n@container rdb (min-width: 900px) { .a { top: 1px; } }\n";
  assert.deepEqual(cssSheets(source), [source]);
});

test("a desktop query gets its own sheet between the rules it was written between", () => {
  const before = '.a::before { content: "} @media (max-width: 900px) {"; }', query = "\n/* } */ @media (min-width: 761px) and (max-width: 1099px) { .a { top: 0; } .b { top: 0; } }", after = "\n.c { top: 0; }";
  assert.deepEqual(cssSheets(before + query + after), [before, query, after]);
  assert.deepEqual(cssSheets(query + query + after), [query + query, after]);
});

test("CSS that does not balance is refused", () => {
  for (const bad of [".a { color: red;", ".a { } }", "/* open", '.a { content: "open; }']) assert.throws(() => cssSheets(bad), /the CSS/);
});

test("the built page carries one style element for each sheet", () => {
  const page = build(false), head = page.slice(0, page.indexOf("</head>"));
  const bodies = [...head.matchAll(/<style>\n([\s\S]*?)\n<\/style>/g)].map((match) => match[1]);
  assert.equal(bodies.join(""), css.replace(/\n$/, ""));
  assert.equal(bodies.length, sheets.length);
});
