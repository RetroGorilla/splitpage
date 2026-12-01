import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TITLE_MAX, cappedTitleEdit, fileTitleChange, titleInsertion } from "../../../src/core/document/file-title.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../migrate-ports.ts";
import { diffStates } from "../../../src/application/editing/undo/history.ts";

test("filename versions are terminal, case insensitive, and never incremented", () => {
  for (const suffix of [" v3", " V3", "_v3", "-v3"]) {
    const got = fileTitleChange({ title: "Untitled Script" }, "Headset ad" + suffix + ".md", true);
    assert.equal(got?.title, "Headset ad");
    assert.equal(got?.titleVersion, "v3");
  }
  assert.equal(fileTitleChange({ title: "" }, "Headset.v2 ad V000123.splitpage", true)?.titleVersion, "v000123");
  assert.equal(fileTitleChange({ title: "" }, "Headset v3 draft.md", true)?.title, "Headset v3 draft");
  assert.equal(fileTitleChange({ title: "" }, "Headset ad.md", true)?.titleVersion, undefined);
  assert.equal(fileTitleChange({ title: "" }, "v3.md", true), null);
  assert.equal(fileTitleChange({ title: "Headset", titleOrigin: "file", titleVersion: "v2" }, "V3.md", false), null);
});

for (const title of ["Rev2", "Dev3", "TV3", "Cv3", "Café Rv2", "Headsetv3"]) {
  test("a glued ending stays in the title without a version: " + title, () => {
    const naming = fileTitleChange({ title: "Untitled Script" }, title + ".md", true);
    assert.equal(naming?.title, title);
    assert.equal(naming?.titleVersion, undefined);
  });
}

for (const filename of ["_v3.md", "-v3.md", "__v3.md"]) {
  test("Save As to only a separated version token makes no change: " + filename, () => {
    assert.equal(fileTitleChange({ title: "Headset", titleOrigin: "file", titleVersion: "v2" }, filename, false), null);
  });
}

test("only untouched default titles are eligible on first save", () => {
  for (const title of ["", "Untitled Script", "Untitled"]) {
    assert.equal(fileTitleChange({ title }, "Headset.md", true)?.title, "Headset");
  }
  assert.equal(fileTitleChange({ title: "My title" }, "Headset v3.md", true), null);
  assert.equal(fileTitleChange({ title: "Untitled Script", titleOrigin: "user" }, "Headset.md", true), null);
  assert.equal(fileTitleChange({ title: "Untitled Script" }, "Headset.md", false), null);
});

test("seeded filename variants preserve the chosen title and version digits", () => {
  let seed = 32;
  const choose = (count: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % count; };
  const names = ["Headset ad", "Scene 12", "Café", "Headset.ad"];
  const separators = [" ", "_", "-"];
  for (let i = 0; i < 500; i++) {
    const title = names[choose(names.length)] as string;
    const number = String(choose(100000)).padStart(choose(25) + 1, "0");
    const filename = title + separators[choose(separators.length)] + (choose(2) ? "V" : "v") + number + (choose(2) ? ".md" : ".splitpage");
    const naming = fileTitleChange({ title: "Untitled Script" }, filename, true);
    assert.equal(naming?.title, title, filename);
    assert.equal(naming?.titleVersion, "v" + number, filename);
  }
});

test("file naming fields normalize without adding fields to old scripts, and participate in undo", () => {
  const migrate = (raw: unknown) => migrateRows(raw, fakeMigration().ports);
  const old = migrate({ title: "Old script", rows: [] });
  assert.equal(Object.hasOwn(old, "titleOrigin"), false);
  assert.equal(Object.hasOwn(old, "titleVersion"), false);
  const invalid = migrate({ title: "Old script", rows: [], titleOrigin: "unknown", titleVersion: "<v3>" });
  assert.equal(Object.hasOwn(invalid, "titleOrigin"), false);
  assert.equal(Object.hasOwn(invalid, "titleVersion"), false);
  const named = migrate({ ...old, titleOrigin: "file", titleVersion: "v3" });
  assert.deepEqual(diffStates(old, named).map((s) => s.op === "docField" ? s.key : s.op).sort(), ["titleOrigin", "titleVersion"]);
});

test("typed titles keep angle brackets, retain their text limits and reach a fixed point", () => {
  const migrate = (title: string) => migrateRows({ title, titleOrigin: "user", rows: [] }, fakeMigration().ports);
  const title = "  Understanding <div>\u0000 and <span>\ud800 tags  ";
  const doc = migrate(title);
  assert.equal(doc.title, "  Understanding <div> and <span> tags  ");
  assert.deepEqual(migrateRows(structuredClone(doc), fakeMigration().ports), doc);
  const atLimit = "<a>" + "x".repeat(296) + "\u{1f600}";
  assert.equal(migrate(atLimit + "!").title, atLimit);
});

test("both title fields leave the limit to code, since maxlength counts an emoji as two", () => {
  const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");
  for (const id of ["doc-title", "writer-title"]) {
    const field = page.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0] ?? "";
    assert.ok(field, id);
    assert.doesNotMatch(field, /maxlength/i, id);
  }
});

test("a title insertion keeps what fits in the code points a saved file keeps", () => {
  const film = "\u{1F3AC}";
  assert.equal(titleInsertion("abc", 1, 2, "xyz"), "xyz");
  assert.equal(titleInsertion("a".repeat(299), 299, 299, film + "b"), film);
  assert.equal(titleInsertion(film.repeat(299), 0, 0, "xy"), "x");
  assert.equal(titleInsertion("a".repeat(300), 300, 300, "x"), "");
  assert.equal(titleInsertion("a".repeat(300), 10, 20, "b".repeat(15)), "b".repeat(10));
  assert.equal(titleInsertion("", 0, 0, "a".repeat(299) + " tail"), "a".repeat(299));
  assert.equal(titleInsertion("a".repeat(299), 299, 299, " "), " ", "a space that fits is the writer's own");
});

test("a typed or pasted title past the limit cuts only the new text and keeps the caret after it", () => {
  const film = "\u{1F3AC}";
  const full = "a".repeat(TITLE_MAX);
  assert.equal(cappedTitleEdit(full, full.slice(1)), null);
  assert.deepEqual(cappedTitleEdit(full, full + "x"), { title: full, caret: TITLE_MAX });
  assert.deepEqual(cappedTitleEdit(full, "ab" + full.slice(1)), { title: full, caret: 1 });
  const films = film.repeat(299);
  assert.deepEqual(cappedTitleEdit(films, films.slice(0, 4) + "xyz" + films.slice(4)), { title: films.slice(0, 4) + "x" + films.slice(4), caret: 5 });
  assert.deepEqual(cappedTitleEdit(films, films + "\u{1F3A5}\u{1F3A5}"), { title: films + "\u{1F3A5}", caret: 600 });
  const result = cappedTitleEdit("start", "a".repeat(299) + " tail");
  assert.deepEqual(result, { title: "a".repeat(299), caret: 299 });
});
