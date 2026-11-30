import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLAIN_TAG_KEYWORDS } from "../features/tags/plain-tag-text.ts";
import { TAG_CATEGORIES } from "../core/production/looks.ts";

const html = readFileSync(new URL("../page.html", import.meta.url), "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");
const card = doc.getElementById("tagging-help");
const rows = [...card.querySelectorAll(".tagging-help-table tbody tr")];
const catOf = (row) => row.querySelector("th .tag-sample").getAttribute("data-tag-cat");

test("the table has one row per category, in the app's category order, each named by its own label", () => {
  assert.deepEqual(rows.map(catOf), TAG_CATEGORIES.map((c) => c.id));
  assert.deepEqual(rows.map((r) => r.querySelector("th .tag-sample").textContent), TAG_CATEGORIES.map((c) => c.label));
});

test("each row lists every name-and-colon keyword the tagger takes for its category, once", () => {
  const listed = {};
  rows.forEach((row) => {
    row.querySelectorAll("td:nth-child(3) code").forEach((c) => {
      const m = /^([A-Za-z]+):$/.exec(c.textContent);
      assert.ok(m, "a keyword and its colon: " + c.textContent);
      const k = m[1].toLowerCase();
      assert.ok(!(k in listed), k + " listed once");
      listed[k] = catOf(row);
    });
  });
  assert.deepEqual(listed, PLAIN_TAG_KEYWORDS);
});

test("each row shows one wrap whose symbols make its category", () => {
  const pairs = { "[]": "prop", "{}": "location", "^^": "cast", "~~": "vfx", "||": "sound", "<>": "gear" };
  const shown = rows.map((r) => [...r.querySelectorAll("td:nth-child(2) code")].map((c) => c.textContent));
  assert.ok(shown.every((codes) => codes.length === 1 && /^.text.$/.test(codes[0])), JSON.stringify(shown));
  assert.deepEqual(shown.map(([w]) => pairs[w.charAt(0) + w.charAt(w.length - 1)]), rows.map(catOf));
});

test("the keys that are not about tagging sit in a folded part", () => {
  const more = card.querySelector("details.tagging-help-more");
  assert.ok(more && !more.hasAttribute("open"));
  assert.match(more.textContent, /Ctrl\s*Enter/);
  assert.match(more.textContent, /Ctrl\s*F/);
  assert.ok(!card.querySelector(".tagging-help-body").textContent.replace(more.textContent, "").includes("Enter"));
});
