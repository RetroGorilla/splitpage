import { test } from "node:test";
import assert from "node:assert/strict";
import { retagTagAnchors } from "../../../src/adapters/richtext/tag-anchors.ts";
import { jsdomParser } from "./jsdom.mjs";

const Parser: new () => DOMParser = jsdomParser();
const bodyOf = (html: string): HTMLElement => new Parser().parseFromString(html, "text/html").body;
const tag = (cat: string, name: string, content: string): string =>
  `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${content}</span>`;

test("renames matching anchors and preserves their content and other names", () => {
  const body = bodyOf(tag("prop", "Mug", "<em>first</em>") + tag("prop", "Mug", "second") + tag("prop", "Kettle", "other"));
  assert.equal(retagTagAnchors(body, "prop", "mug", "Tea Cup"),
    tag("prop", "Tea Cup", "<em>first</em>") + tag("prop", "Tea Cup", "second") + tag("prop", "Kettle", "other"));
  assert.equal(body.querySelectorAll('[data-tag-name="Tea Cup"]').length, 2);
});

test("unwraps matching anchors while preserving every child and its order", () => {
  const body = bodyOf("before " + tag("prop", "Mug", "a<em>b</em><strong>c</strong>d") + tag("prop", "Mug", "") + " after");
  const child = body.querySelector("em");
  assert.equal(retagTagAnchors(body, "prop", "mug", null), "before a<em>b</em><strong>c</strong>d after");
  assert.equal(body.querySelector("em"), child);
  assert.equal(body.querySelectorAll(".tag-anchor").length, 0);
});

test("leaves other categories and elements without the tag-anchor class untouched", () => {
  const other = tag("gear", "Mug", "gear");
  const plain = '<span data-tag-cat="prop" data-tag-name="Mug">plain</span>';
  for (const toName of ["Cup", null]) {
    const body = bodyOf(tag("prop", "Mug", "prop") + other + plain);
    assert.equal(retagTagAnchors(body, "prop", "mug", toName),
      (toName === null ? "prop" : tag("prop", "Cup", "prop")) + other + plain);
  }
});

test("a merge into the item whose anchor holds the merged one leaves the outer anchor once, keeping every child", () => {
  const link = '<a href="https://e.x/">umbr</a>';
  const inner = tag("sound", "umbrella", link + "<strong>ella</strong>");
  const outer = (content: string, name = "Rain on umbrella") => tag("sound", name, content);
  const cases: [string, string][] = [
    [outer("<em>rain</em> on " + inner), outer("<em>rain</em> on " + link + "<strong>ella</strong>")],
    [outer(inner + " in the rain"), outer(link + "<strong>ella</strong> in the rain")],
    [outer("the " + tag("location", "Park", "big " + inner) + " now"), outer("the " + tag("location", "Park", "big " + link + "<strong>ella</strong>") + " now")],
    [outer("x " + inner, "RAIN ON  umbrella"), outer("x " + link + "<strong>ella</strong>", "RAIN ON  umbrella")]
  ];
  for (const [html, want] of cases) assert.equal(retagTagAnchors(bodyOf(html), "sound", "umbrella", "Rain on umbrella"), want);
  assert.equal(retagTagAnchors(bodyOf(outer("rain on " + tag("sound", "Umbrella", "x"))), "sound", "rain on umbrella", "umbrella"),
    tag("sound", "umbrella", "rain on x"), "merging the outer into the inner keeps one label over all the words");
});

test("a rename that nests nothing new leaves every anchor in place", () => {
  const self = tag("sound", "umbrella", "an " + tag("sound", "Umbrella", "umbrella"));
  assert.equal(retagTagAnchors(bodyOf(self), "sound", "umbrella", "Brolly"), tag("sound", "Brolly", "an " + tag("sound", "Brolly", "umbrella")));
  const apart = tag("sound", "umbrella", "a") + " " + tag("sound", "Rain", "b");
  assert.equal(retagTagAnchors(bodyOf(apart), "sound", "umbrella", "Rain"), tag("sound", "Rain", "a") + " " + tag("sound", "Rain", "b"));
  const other = tag("sound", "Rain", "rain " + tag("sound", "Rain", "drops"));
  assert.equal(retagTagAnchors(bodyOf(other), "sound", "umbrella", "Rain"), other, "an existing repeat of the kept item is not this merge's");
});

test("matches names after trimming, case folding and collapsing whitespace", () => {
  for (const toName of ["New Name", null]) {
    const body = bodyOf(tag("prop", "  TEA\t \nCup  ", "cup"));
    assert.equal(retagTagAnchors(body, "prop", "tea cup", toName),
      toName === null ? "cup" : tag("prop", "New Name", "cup"));
  }
});
