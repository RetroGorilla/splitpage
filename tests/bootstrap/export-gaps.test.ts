import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, before, after, type TestContext } from "node:test";
import { bootNativeEntrySwitchFixture, nativeEntrySwitchFixture, stopNativeEntrySwitchFixture } from "./native-entry-switch-support.ts";
import { setSoloFormat4Enabled } from "../../src/bootstrap/wiring/solo-format4.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../../src/bootstrap/wiring/session-owner.ts";
import { documentTransitions, openDocument } from "../../src/bootstrap/wiring/transition-owners.ts";
import { localFileMenuControls } from "../../src/bootstrap/wiring/local-files.ts";
import { exportFormats } from "../../src/bootstrap/wiring/export-registry.ts";
import { captureExportDocument, exportDocumentOf } from "../../src/bootstrap/wiring/export-capture.ts";
import { migrateRows } from "../../src/bootstrap/document-ports.ts";
import { exportAssetsNow } from "../../src/adapters/formats/export-assets.ts";
import { toMarkdownTableDoc } from "../../src/adapters/formats/export-text.ts";
import { detectTwoColumnFormat, parseImportRows } from "../../src/adapters/formats/import-text.ts";
import { normalizeImportedRows } from "../../src/adapters/formats/import-rows.ts";
import { buildCsv, csvToRows } from "../../src/adapters/formats/csv.ts";
import { docxToRows } from "../../src/adapters/formats/docx.ts";
import { zipRead } from "../../src/adapters/formats/zip.ts";
import { intern } from "../../src/adapters/storage/02c-blobs.ts";
import { archiveAt } from "../../src/core/document/archive.ts";
import { rowSlots } from "../../src/core/document/gallery.ts";
import { toPlainText } from "../../src/core/text/projections.ts";
import { exportServices } from "../../src/application/export/services.ts";
import { sanitizeHtml } from "../../src/bootstrap/richtext.ts";
import { readWorkbook, sheetNamed, recordsOf } from "../adapters/formats/xlsx-reader.mjs";

before(bootNativeEntrySwitchFixture);
after(stopNativeEntrySwitchFixture);

const TITLE = 'Review <draft> & "cut" | *v2* [a_b] #1 \\ `x`';
const URL_LINK = "https://example.com/a_(1).mp4";
const FILE_NAME = "take [1] _b_.mov";
const MISSING = { sha256: "a".repeat(64), mime: "image/png", width: 4, height: 4 };

type Doc = ReturnType<typeof migrateRows>;

function jpeg(salt: number) {
  const ref = intern(new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 4, 0, 4, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt, 0xFF, 0xD9]));
  assert.ok(ref);
  return ref;
}

const anchored = (id: string, words: string) => '<span class="cmt-anchor" data-cmt="' + id + '">' + words + "</span>";
const comment = (id: string, rowId: string, body: string, quotedText: string) =>
  ({ id, rowId, field: "audioText", author: "Ann", createdAt: "2026-10-01T10:00:00.000Z", quotedText, body, replies: [] });

function awkward(): Doc {
  const doc = migrateRows({
    schema: 5, title: TITLE, titleOrigin: "user", docId: "d" + "7".repeat(32),
    rows: [
      { id: "r1", visualText: "Wide", audioText: '<span class="stage-dir">whispering</span> Hello ' + anchored("live", "there"), status: "todo",
        imageRef: jpeg(1), moreImages: [{ imageRef: jpeg(2) }, { links: [{ href: URL_LINK, poster: true }] }, { links: [{ name: FILE_NAME, poster: true }] }] },
      { id: "r2", visualText: "", audioText: "Two " + anchored("moved", "kept") + ".", status: "todo",
        moreImages: [{ links: [{ href: "https://example.com/only-link", poster: true }] }] },
      { id: "r3", visualText: "Old", audioText: "Gone " + anchored("hidden", "ARCHIVEDWORDS") + ".", status: "todo" }
    ],
    comments: [
      comment("live", "r1", "LIVENOTE", "there"),
      comment("moved", "r3", "MOVEDNOTE", "kept"),
      comment("hidden", "r3", "SECRETNOTE", "ARCHIVEDWORDS"),
      comment("unmarked", "r3", "SECRETTOO", "ARCHIVEDWORDS"),
      comment("deleted", "r9", "DELETEDNOTE", "removed words")
    ]
  });
  archiveAt(doc, 2);
  return doc;
}

async function onEveryEditor(t: TestContext, doc: () => Doc, run: (editor: string) => Promise<void>) {
  for (const format4 of [false, true]) await t.test(format4 ? "Format 4" : "legacy", async () => {
    setSoloFormat4Enabled(format4);
    try {
      adoptReplacement(doc());
      assert.equal(projectedSession(), format4);
      await run(format4 ? "Format 4" : "legacy");
    } finally { setSoloFormat4Enabled(false); }
  });
  await t.test("shared", async () => {
    const fixture = nativeEntrySwitchFixture();
    documentTransitions().open({ from: { raw: doc() }, reason: "export gaps" });
    try {
      assert.deepEqual((await fixture.enterNative()).outcome, { ok: true });
      assert.equal(sharedSession(), true);
      await run("shared");
    } finally { fixture.close(); }
  });
}

const build = (kind: string, opts?: Record<string, unknown>) => localFileMenuControls().buildFileData(kind, "x", opts);

async function textOf(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  const zip = await zipRead((data as Uint8Array).slice().buffer);
  const parts = await Promise.all(zip.names.filter((name: string) => name.endsWith(".xml")).sort()
    .map(async (name: string) => Buffer.from(await zip.get(name) as Uint8Array).toString("utf8")));
  return parts.join("\n");
}

const media = (row: unknown) => rowSlots(row).flatMap(slot => [
  ...(slot.ref ? [slot.ref.sha256] : []),
  ...slot.links.map(link => link.href ?? "file " + link.name)
]);

const plainText = (html: unknown) => toPlainText(exportServices().cellOf(html));

// why: an opened file's rows go through the document's own reader, which puts file links after the pictures.
const imported = (text: string) => migrateRows({ schema: 5, title: "Back",
  rows: normalizeImportedRows(parseImportRows(text, detectTwoColumnFormat(text) ? "twocolumn" : "paragraph"), sanitizeHtml) }).rows;

test("comments that belong only to an archived beat stay out of every export that prints them", async t => {
  await onEveryEditor(t, awkward, async () => {
    const printed: Record<string, string> = {};
    for (const kind of ["md", "md-table", "csv", "xlsx", "txt", "docx"]) printed[kind] = await textOf((await build(kind)).data);
    const doc = captureExportDocument();
    const page = exportFormats.byId("pdf")?.printPage?.({ doc, assets: exportAssetsNow(doc), options: {} });
    printed["pdf"] = String(page);
    for (const [kind, text] of Object.entries(printed)) {
      assert.doesNotMatch(text, /SECRETNOTE|SECRETTOO|ARCHIVEDWORDS/, kind);
      for (const kept of ["LIVENOTE", "MOVEDNOTE", "DELETEDNOTE"]) assert.match(text, new RegExp(kept), kind + " " + kept);
    }
    const copy = String((await build("splitpage")).data);
    assert.match(copy, /SECRETNOTE/);
    assert.match(copy, /ARCHIVEDWORDS/);
  });
});

test("two-column Markdown carries every picture, video link and file name, and reads them back", async t => {
  await onEveryEditor(t, awkward, async () => {
    const source = captureExportDocument().beats;
    const made = String((await build("md-table")).data);
    assert.equal(made.match(/!\[visual (\d+ )?for beat/g)?.length, 2);
    assert.ok(made.includes("<br>▶ [example.com/a_\\(1\\).mp4](" + URL_LINK + ")<br>▶ take \\[1\\] \\_b\\_.mov _(video file)_<br>Wide |"), made);
    assert.match(made, /_\(video file\)_/);
    for (const text of [made, made.replace("| Wide", "| Wider").replace("<br>Wide ", "<br>Wider ")]) {
      const rows = imported(text);
      assert.deepEqual(rows.map(media), source.map(media));
      assert.match(plainText(rows[0]?.visualText), /^Wider?$/);
      assert.equal(plainText(rows[1]?.visualText), "");
      assert.equal(plainText(rows[0]?.audioText), plainText(source[0]?.audioText));
    }
  });
});

test("typed words that look like a media line stay words in two-column Markdown", () => {
  const typed = ["▶ take.mov (file)", "▶ [clip](https://example.com/x)", "&lt;!-- --&gt; note",
    "![visual 2 for beat 1](data:image/png;base64,AAAA)", '▶ <a href="https://example.com/y">y</a>', "▶ take.mov <i>(file)</i>"];
  for (const visualText of typed) {
    const doc = exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [{ id: "r1", visualText, audioText: "a", status: "todo" }] }));
    const rows = imported(toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) }));
    assert.notEqual(plainText(rows[0]?.visualText), "", visualText);
    assert.equal(plainText(rows[0]?.visualText), plainText(doc.beats[0]?.visualText), visualText);
    assert.deepEqual(rows.map(media), [[]], visualText);
  }
});

// why: these cells are what earlier versions wrote for typed words, which the same typed words must still give.
const EARLIER_CELLS = [
  ['▶ <a href="https://example.com/a">Clip A</a> then cut to <a href="https://example.com/b">Clip B</a>',
    "▶ [Clip A](https://example.com/a) then cut to [Clip B](https://example.com/b)"],
  ['▶ <a href="https://example.com/c">Final cut, first ten seconds</a>', "▶ [Final cut, first ten seconds](https://example.com/c)"],
  ['▶ <a href="https://example.com/d">Start</a><br>middle line<br>end <a href="https://example.com/e">later</a>',
    "▶ [Start](https://example.com/d)<br>middle line<br>end [later](https://example.com/e)"],
  ['▶ <a href="mailto:sam@example.com">Ask Sam</a>', "▶ [Ask Sam](mailto:sam@example.com)"],
  ["▶ take.mov (file)", "▶ take.mov (file)"]
] as const;

test("a table an earlier version wrote keeps its media-looking words as words", () => {
  for (const [visualText, cell] of EARLIER_CELLS) {
    const doc = exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [{ id: "r1", visualText, audioText: "a", status: "todo" }] }));
    const made = toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) });
    assert.ok(made.includes("| " + cell + " | a |"), made);
    assert.doesNotMatch(made, /media lines/);
    const rows = imported(made);
    assert.equal(plainText(rows[0]?.visualText), plainText(doc.beats[0]?.visualText), cell);
    assert.deepEqual(rows.map(media), [[]], cell);
  }
});

const galleried = () => exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [
  { id: "r1", visualText: "Cover first", audioText: "a", status: "todo",
    moreImages: [{ links: [{ href: URL_LINK, poster: true }] }, { imageRef: jpeg(11) }] },
  { id: "r2", visualText: "Thumbnail", audioText: "b", status: "todo", imageRef: jpeg(12),
    moreImages: [{ imageRef: jpeg(13), links: [{ href: "https://example.com/v", poster: true }] }, { links: [{ name: FILE_NAME, poster: true }] },
      { imageRef: jpeg(14) }] },
  ...EARLIER_CELLS.map(([visualText], at) => ({ id: "typed" + at, visualText, audioText: "c", status: "todo" }))
] }));

test("two-column Markdown keeps the gallery's order, so a video cover stays the cover", () => {
  const doc = galleried();
  const made = toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) });
  assert.match(made, /\| ▶ \[[^|]*<br>!\[visual 2 for beat A\.1\]\([^)]*\)<br>Cover first \|/);
  const rows = imported(made);
  assert.deepEqual(rows.map(media), doc.beats.map(media));
  assert.equal(rowSlots(rows[0])[0]?.ref, null);
  assert.deepEqual(rows.map(row => plainText(row.visualText)), doc.beats.map(row => plainText(row.visualText)));
});

test("a video address holding a closing bracket before an opening one keeps the beat's media", () => {
  const doc = exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [{ id: "r1", visualText: "Words after", audioText: "a", status: "todo",
    moreImages: [{ links: [{ href: "https://example.com/clip[1](2).mp4", poster: true }] }, { imageRef: jpeg(15) }] }] }));
  const rows = imported(toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) }));
  assert.deepEqual(rows.map(media), [["https://example.com/clip[1%5D(2).mp4", media(doc.beats[0])[1]]]);
  assert.equal(plainText(rows[0]?.visualText), "Words after");
});

test("a file whose media marker was removed or edited keeps every word", () => {
  const doc = galleried();
  const made = toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) });
  assert.match(made, /<!-- media lines --><!-- CommonMark table sha256:/);
  for (const mark of ["", "<!-- media -->", "<!--media lines-->"]) {
    const rows = imported(made.replace("<!-- media lines -->", mark));
    rows.forEach((row, at) => {
      const words = plainText(row.visualText);
      for (const word of plainText(doc.beats[at]?.visualText).split(/\s+/)) assert.ok(words.includes(word), mark + " " + word);
    });
  }
  for (const typed of ["▶ [Ask Sam](mailto:sam@example.com)", "▶ [one](https://example.com/1) and [two](https://example.com/2)",
    "▶ [one](https://example.com/1)and[two](https://example.com/2)", "▶ [open<br>close](https://example.com/3)"]) {
    const rows = imported(made.replace("Thumbnail |", typed + " |"));
    for (const word of typed.match(/Ask|Sam|one|and|two|open|close/g) ?? []) assert.ok(plainText(rows[1]?.visualText).includes(word), typed);
  }
  const edited = imported(made.replace("Thumbnail |", "▶ [Drone shot](https://example.com/a)<br>Wide |"));
  assert.match(plainText(edited[1]?.visualText), /Drone shot[\s\S]*Wide/);
  const alone = made.replace(/\| ▶ \[Clip A\][^|]*\|/, "| ▶ [Drone shot](https://example.com/a)<br>Wide |");
  assert.notEqual(alone, made);
  assert.match(plainText(imported(alone)[2]?.visualText), /Drone shot[\s\S]*Wide/);
  assert.deepEqual(imported(alone).map(media)[2], []);
});

function random(seed: number) {
  return (n: number) => (seed = (seed * 48271) % 2147483647) % n;
}

test("seeded two-column media and CSV directions survive a round trip", () => {
  const next = random(20261223);
  const words = ["a", "b c", "|", "\\", "[", "]", "(", ")", "*", "_", "<", ">", "`", "#", "%", "é", "▶", "!", " "];
  const word = () => Array.from({ length: 1 + next(6) }, () => words[next(words.length)]).join("");
  for (let run = 0; run < 150; run++) {
    const items = Array.from({ length: next(5) }, (_, at) => [
      { links: [{ href: "https://example.com/" + at + "/" + encodeURI(word()), poster: true }] },
      { links: [{ name: "f" + word().replace(/[\\/<>:"|?*]/g, "-") + (next(2) ? ".mov" : ".pdf"), poster: true }] },
      { imageRef: jpeg(20 + at) },
      { imageRef: jpeg(30 + at), links: [{ href: "https://example.com/t" + at, poster: true }] }
    ][next(4)]);
    const balanced = () => next(2) ? "look (left) now" : "slowly";
    const audio = Array.from({ length: 1 + next(4) }, () => next(2)
      ? '<span class="stage-dir">' + balanced() + "</span>" : "say " + ["this", "(that)", "it, then"][next(3)]).join(" ");
    const doc = exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [
      { id: "r1", visualText: next(2) ? "Wide" : "", audioText: audio, status: "todo", moreImages: items }] }));
    const table = imported(toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) }));
    assert.deepEqual(table.map(media), doc.beats.map(media), "run " + run);
    const back = csvToRows(buildCsv(doc));
    const expected = sanitizeHtml(String(doc.beats[0]?.audioText));
    assert.equal(back[0]?.audioText, expected, "run " + run);
  }
});

test("CSV and Excel list video links and file names, and CSV writes directions the import reads", async t => {
  await onEveryEditor(t, awkward, async () => {
    const csv = String((await build("csv")).data);
    assert.ok(csv.includes('"Wide\n▶ ' + URL_LINK + "\n▶ " + FILE_NAME + ' (video file)"'), csv);
    assert.ok(csv.includes("((whispering)) Hello there"), csv);
    assert.match(String(csvToRows(csv)[0]?.audioText), /^<span class="stage-dir">whispering<\/span> Hello there$/);
    const book = await readWorkbook((await build("xlsx")).data);
    const rows = recordsOf(sheetNamed(book, "Script"));
    assert.equal(rows[0].Visual, "Wide\n▶ " + URL_LINK + "\n▶ " + FILE_NAME + " (video file)");
    assert.equal(rows[0].Audio, "(whispering) Hello there");
    assert.equal(rows[1].Visual, "▶ https://example.com/only-link");
  });
  assert.match(String(csvToRows("Visual,Audio\nv,(softly) hi")[0]?.audioText), /^\(softly\) hi$/);
});

test("solo and shared script exports reopen with the intended Visual, Audio and directions", async t => {
  const visualLabel = "<em>Visual —</em> the title is on the wall.";
  const literal = "Read ((every word)) aloud.";
  const direction = 'Wait <span class="stage-dir">look (up)</span> now.';
  const source = () => migrateRows({ schema: 5, title: "Directions", rows: [
    { id: "r1", audioText: visualLabel },
    { id: "r2", audioText: literal },
    { id: "r3", audioText: direction }
  ] });
  const cells = (rows: readonly Pick<Doc["rows"][number], "visualText" | "audioText">[]) =>
    rows.map(row => [row.visualText, row.audioText]);
  await onEveryEditor(t, source, async () => {
    const markdown = await build("md", { asExport: true });
    assert.deepEqual(cells(imported(String(markdown.data))), cells(source().rows));
    const csv = await build("csv", { asExport: true });
    assert.equal(csvToRows(String(csv.data))[2]?.audioText, direction);
    const { data } = await build("docx", { asExport: true });
    assert.ok(data instanceof Uint8Array);
    const back = await docxToRows({ arrayBuffer: async () => Uint8Array.from(data).buffer });
    assert.deepEqual(cells(back.rows), cells(source().rows));
  });
});

test("a formula-like Visual cell with a video link stays guarded", () => {
  const doc = exportDocumentOf(migrateRows({ schema: 5, title: "T", rows: [
    { id: "r1", visualText: "=1+1", audioText: "a", status: "todo", moreImages: [{ links: [{ href: URL_LINK, poster: true }] }] }] }));
  assert.match(buildCsv(doc), /"'=1\+1\n▶ /);
});

test("Word and both Markdown shapes warn about a missing picture unless the dialog said so", async t => {
  const lost = () => migrateRows({ schema: 5, title: "Lost", docId: "d" + "6".repeat(32),
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo", imageRef: jpeg(3), moreImages: [{ imageRef: MISSING }] }] });
  await onEveryEditor(t, lost, async editor => {
    for (const kind of ["docx", "md", "md-table"]) {
      const warned = (await build(kind)).warnings;
      assert.equal(warned.length, 1, kind);
      assert.match(warned[0] ?? "", editor === "shared" ? /^Pictures left out of / : /^1 image could not be included in /, kind);
      assert.equal((await build(kind, { leftOutSaid: true })).warnings.length, editor === "shared" ? 1 : 0, kind);
    }
    assert.equal((await build("splitpage", { leftOutSaid: true })).warnings.length, 1);
  });
});

test("an exported title is escaped and reads back exactly", async t => {
  await onEveryEditor(t, awkward, async () => {
    const files: [string, string][] = [];
    for (const kind of ["md", "md-table"]) {
      const made = String((await build(kind)).data);
      assert.ok(made.startsWith('# Review \\<draft\\> & "cut" \\| \\*v2\\* \\[a\\_b\\] \\#1 \\\\ \\`x\\`\n'), made.split("\n")[0]);
      files.push([kind, made]);
    }
    for (const [kind, made] of files) {
      if (sharedSession()) break;
      await openDocument({ kind: "file", file: new File([made], "in.md", { lastModified: 1 }), handle: null, options: { skipSnapshot: true } });
      assert.equal(currentDocument()?.title, TITLE, kind);
    }
  });
});

test("someone else's Markdown heading keeps today's reading", async () => {
  await openDocument({ kind: "file", file: new File(["# A \\*star\\* <br> day\n\nText."], "in.md", { lastModified: 1 }), handle: null,
    options: { skipSnapshot: true } });
  assert.equal(currentDocument()?.title, "A \\*star\\*  day");
});

const PLAIN_DIGESTS = { md: "79fc7e7852a366da", "md-table": "b3aef65a85d816eb", csv: "f46cb5b24e65e650",
  xlsx: "62672f96488a1774", txt: "8bb95d9d1c8544c0", docx: "e013e219250a26a3" };

test("a script with none of these things exports the same bytes as before", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 9, 1, 12) });
  const plain = () => migrateRows({ schema: 5, title: "Plain script, take 2", docId: "d" + "5".repeat(32), rows: [
    { id: "r1", visualText: "Wide on the harbour", audioText: "Every morning (early).", status: "todo" },
    { id: "r2", visualText: "Close | hands", audioText: "Mara mends nets.", status: "shot" }] });
  await onEveryEditor(t, plain, async () => {
    const made: Record<string, string> = {};
    for (const kind of ["md", "md-table", "csv", "xlsx", "txt", "docx"]) {
      made[kind] = createHash("sha256").update(await textOf((await build(kind)).data)).digest("hex").slice(0, 16);
    }
    assert.deepEqual(made, PLAIN_DIGESTS);
  });
});
