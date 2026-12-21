import assert from "node:assert/strict";
import { test } from "node:test";
import { autoLinkBefore, autoLinkCell, endsWithTypedUrl, linkSpans } from "./links.ts";

test("linkSpans leaves unsafe, credentialed and hostless addresses as words", () => {
  for (const text of ["javascript:alert(1)", "data:text/html,x", "file:///c:/x", "https://", "https://user:pass@example.com", "www.", "example.com", "a|www.example.com"]) {
    assert.deepEqual(linkSpans(text), [], text);
  }
});

test("linkSpans leaves an address with a user name before the host as words", () => {
  for (const text of ["https://user@host.com", "https://google.com@evil.example", "http://a@b.c/x", "See https://user@host.com/page now", "https://@host.com"]) {
    assert.deepEqual(linkSpans(text), [], text);
    assert.equal(autoLinkBefore([{ text: text + " ", marks: {} }], text.length + 1), null, text);
  }
  assert.deepEqual(linkSpans("https://a.com/@user and https://a.com?to=x@y.z"), [
    { from: 0, to: 19, href: "https://a.com/@user" },
    { from: 24, to: 46, href: "https://a.com?to=x@y.z" }
  ]);
});

test("linkSpans stays linear on long runs of closers, at signs and addresses", () => {
  const started = performance.now();
  assert.equal(linkSpans("https://a.com/" + ")".repeat(100_000))[0]?.to, 14);
  assert.deepEqual(linkSpans("mailto:" + "@".repeat(100_000)), []);
  assert.equal(autoLinkCell([{ text: "https://a.com ".repeat(5_000), marks: {} }]).filter(run => run.marks.href).length, 5_000);
  assert.ok(performance.now() - started < 3_000);
});

test("a second space after an unlinked address does not link it again", () => {
  assert.notEqual(autoLinkBefore([{ text: "https://a.com ", marks: {} }], 14), null);
  assert.equal(autoLinkBefore([{ text: "https://a.com  ", marks: {} }], 15), null);
});

test("endsWithTypedUrl looks only at the word the last space ended", () => {
  assert.equal(endsWithTypedUrl("See (www.example.com "), true);
  assert.equal(endsWithTypedUrl("https://a.com\u00a0"), true);
  for (const text of ["", " ", "https://a.com", "https://a.com now ", "plain words "]) assert.equal(endsWithTypedUrl(text), false, text);
});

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
