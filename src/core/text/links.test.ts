import assert from "node:assert/strict";
import { test } from "node:test";
import { autoLinkBefore, autoLinkCell, linkSpans } from "./links.ts";

test("linkSpans recognizes http, https, www, and mailto links with boundary checks", () => {
  assert.deepEqual(linkSpans("Visit https://example.com/a?b=1#c and http://test.org"), [
    { from: 6, to: 33, href: "https://example.com/a?b=1#c" },
    { from: 38, to: 53, href: "http://test.org" }
  ]);
  assert.deepEqual(linkSpans("Check www.example.com/page."), [
    { from: 6, to: 26, href: "https://www.example.com/page" }
  ]);
  assert.deepEqual(linkSpans("Email mailto:hello@example.com!"), [
    { from: 6, to: 30, href: "mailto:hello@example.com" }
  ]);
  assert.deepEqual(linkSpans("(https://en.wikipedia.org/wiki/Foo_(bar))."), [
    { from: 1, to: 40, href: "https://en.wikipedia.org/wiki/Foo_(bar)" }
  ]);
  assert.deepEqual(linkSpans("foohttps://example.com"), []);
});

test("autoLinkCell marks unlinked URLs without overwriting existing links or atoms", () => {
  const runs = autoLinkCell([
    { text: "See https://a.com and ", marks: {} },
    { text: "https://b.com", marks: { href: "https://override.com" } },
    { text: " or www.c.com", marks: { b: true } }
  ]);
  assert.deepEqual(runs, [
    { text: "See ", marks: {} },
    { text: "https://a.com", marks: { href: "https://a.com" } },
    { text: " and ", marks: {} },
    { text: "https://b.com", marks: { href: "https://override.com" } },
    { text: " or ", marks: { b: true } },
    { text: "www.c.com", marks: { b: true, href: "https://www.c.com" } }
  ]);
});

test("autoLinkBefore finds only the link immediately before the caret or delimiter", () => {
  assert.deepEqual(autoLinkBefore([{ text: "See https://example.com ", marks: {} }], 24), {
    from: 4,
    to: 23,
    href: "https://example.com"
  });
  assert.deepEqual(autoLinkBefore([{ text: "See https://example.com. ", marks: {} }], 25), {
    from: 4,
    to: 23,
    href: "https://example.com"
  });
  assert.equal(autoLinkBefore([{ text: "See https://example.com hello ", marks: {} }], 30), null);
  assert.equal(autoLinkBefore([
    { text: "https://example.com", marks: { href: "https://example.com" } },
    { text: " ", marks: {} }
  ], 20), null);
});
