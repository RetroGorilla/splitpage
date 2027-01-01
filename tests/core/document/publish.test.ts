import { test } from "node:test";
import assert from "node:assert/strict";
import { editPackaging, normalizePackaging, setPublish } from "../../../src/core/document/packaging.ts";
import { PUBLISH_TEXT_MAX, normalizePublish, publishKey, readPublishKey } from "../../../src/core/document/publish.ts";
import type { PublishFields } from "../../../src/core/document/publish.ts";
import { putConflictRecordValue } from "../../../src/core/document/record-conflict.ts";
import { mergePackaging } from "../../../src/core/merge/packaging.ts";
import { publishKit } from "../../../src/core/production/publish-kit.ts";

const pack = (publish?: PublishFields) => normalizePackaging({ thumbnails: [], titles: [], pairs: [], ...(publish ? { publish } : {}) });

test("only known description fields with fitting values are kept", () => {
  assert.deepEqual(normalizePublish({
    opening: "Hi\nthere", ending: "", length: 90.4, "chapter-S1-at": 12, "chapter-S1-url": "https://x.example", "chapter-S1-name": "Two\nlines",
    "link-a-on": false, "link-a-own": false, "credit-b-role": 4, "chapter-S2-at": -1, other: "x", __proto__: null
  }), { opening: "Hi\nthere", length: 90, "chapter-S1-at": 12, "chapter-S1-name": "Two lines", "link-a-on": false });
  assert.equal(normalizePublish({ opening: "" }), undefined);
  assert.equal((normalizePublish({ opening: "x".repeat(PUBLISH_TEXT_MAX + 5) })?.["opening"] as string).length, PUBLISH_TEXT_MAX);
});

test("a row key reads back to its parts", () => {
  assert.deepEqual(readPublishKey(publishKey("chapter", "a-b_1", "name")), { kind: "chapter", ref: "a-b_1", field: "name" });
  assert.equal(readPublishKey("chapter-a-role"), null);
});

test("an edit writes only its own fields, and one that changes nothing is no edit", () => {
  const first = editPackaging(undefined, setPublish({ opening: "Hi", "link-a-on": true }));
  assert.deepEqual(first?.value?.publish, { opening: "Hi", "link-a-on": true });
  assert.equal(editPackaging(first?.value, setPublish({ opening: "Hi" })), null);
  assert.deepEqual(editPackaging(first?.value, setPublish({ opening: null }))?.value?.publish, { "link-a-on": true });
  assert.equal(editPackaging(pack({ opening: "Hi" }), setPublish({ opening: null }))?.value, undefined);
});

test("two copies that changed different fields keep both, and a lost text is reported as a conflict", () => {
  const base = pack({ opening: "Old", "chapter-S1-at": 10 });
  const lost: unknown[] = [];
  const merge = (mine: PublishFields, theirs: PublishFields) => mergePackaging(base, pack(mine), pack(theirs), (place, mineText, theirText) => { lost.push([place, mineText, theirText]); })?.publish;
  assert.deepEqual(merge({ opening: "Mine", "chapter-S1-at": 10 }, { opening: "Old", "chapter-S1-at": 30, ending: "Bye" }), { opening: "Mine", "chapter-S1-at": 30, ending: "Bye" });
  assert.deepEqual(lost, []);
  assert.deepEqual(merge({ opening: "Mine", "chapter-S1-at": 10 }, { opening: "Theirs" }), { opening: "Theirs" });
  assert.deepEqual(lost, [[{ list: "publish", id: "opening", field: "text" }, "Mine", "Theirs"]]);
});

test("a text changed on my side and cleared on theirs is cleared, and mine is reported", () => {
  const lost: unknown[] = [];
  const merged = mergePackaging(pack({ opening: "Old", "chapter-S1-at": 10 }), pack({ opening: "Mine", "chapter-S1-at": 20 }), pack({ ending: "Bye" }),
    (place, mine, theirs) => { lost.push([place.id, mine, theirs]); });
  assert.deepEqual(merged?.publish, { ending: "Bye", "chapter-S1-at": 20 });
  assert.deepEqual(lost, [["opening", "Mine", ""]]);
});

test("a hand-added row edited on one side and removed on the other is kept whole, and an unedited one goes", () => {
  const row = { "link-own-a-own": true, "link-own-a-name": "Shop", "link-own-a-url": "https://shop.example" } as const;
  const edited = { ...row, "link-own-a-name": "My shop" };
  const merge = (mine?: PublishFields, theirs?: PublishFields) => mergePackaging(pack(row), pack(mine), pack(theirs), () => { assert.fail("nothing is lost"); })?.publish;
  assert.deepEqual(merge(edited, undefined), edited);
  assert.deepEqual(merge(undefined, edited), edited);
  const both = { ...row, "link-own-b-name": "Second" }, renamed = { ...both, "link-own-a-name": "My shop" }, left = { "link-own-b-name": "Second" };
  for (const [mine, theirs] of [[renamed, left], [left, renamed]]) {
    assert.deepEqual(Object.keys(mergePackaging(pack(both), pack(mine), pack(theirs))?.publish ?? {}), Object.keys(both), "a kept row stays in its place");
  }
  assert.equal(merge(row, undefined), undefined);
  assert.equal(merge(undefined, row), undefined);
});

test("putting back a conflict text on a removed hand-added row shows the row again", () => {
  const doc: { packaging?: unknown } = {};
  putConflictRecordValue(doc, { list: "publish", id: "link-own-a-name", field: "text" }, "My shop");
  const fields = normalizePackaging(doc.packaging)?.publish ?? {};
  const kit = publishKit({ scenes: [], total: 0, links: [], credits: [], firstWords: "" }, fields);
  assert.deepEqual(kit.links.map(link => link.name), ["My shop"]);
});
