import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const layout = readFileSync(new URL("../styles/layout.css", import.meta.url), "utf8");
const all = [...layout.matchAll(/([^{}]+)\{([^{}]*\bcontain:[^{}]*)\}/g)].map((match) => ({ selector: match[1].replace(/\/\*[\s\S]*?\*\//g, "").trim(), body: match[2].trim() }));

test("only a beat's gutter is isolated, only while the window is dragged, and never with paint or size containment", () => {
  assert.deepEqual(all, [{ selector: "body.is-window-resizing .row:not(.has-menu-open) > .gutter", body: "contain: layout style;" }]);
});

test("phones, where the gutter joins the row's grid, get no isolation", () => {
  const at = layout.indexOf("contain: layout style"), query = layout.lastIndexOf("@media", at);
  assert.match(layout.slice(query, at), /^@media \(min-width: 761px\)/);
});
