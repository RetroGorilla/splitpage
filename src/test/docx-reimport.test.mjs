import "./_dom.mjs";
import "./_export-services-started.mjs";
import { liveDoc, liveWithAssets } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { strBytes } from "../adapters/formats/bytes.ts";
import { zipRead, zipWrite } from "../adapters/formats/zip.ts";
import { htmlToPlainText } from "../bootstrap/plain-text.ts";
import { buildDocx, buildNarrationDocx, docxToRows } from "../adapters/formats/docx.ts";
import { csvToRows } from "../adapters/formats/csv.ts";
import { parseImportRows } from "../adapters/formats/import-text.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const jpegBytes = (w, h, salt) => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt || 0, 0xFF, 0xD9]);
const pic = (bytes) => {
  const rec = intern(bytes);
  assert.ok(rec, "fake picture interned");
  return { rec, html: '<img class="comment-img" data-blob="' + rec.sha256 + '">' };
};

const asFile = (bytes, name) => new File([bytes], name || "script.docx");
const plainRows = (rows) => rows.map((r) => ({ v: htmlToPlainText(r.visualText), a: htmlToPlainText(r.audioText) }));

test("a Splitpage export reopens as exactly its script: no comment rows, no comment pictures", async () => {
  const rowPic = pic(jpegBytes(300, 200, 1));
  const cPic = pic(jpegBytes(120, 80, 2)), rPic = pic(jpegBytes(640, 480, 3));
  loadTestDocument(migrateRows({
    schema: 2, title: "Round trip",
    rows: [
      { id: "r0", visualText: "Host on camera", audioText: "Welcome <strong>back</strong>.", status: "todo", imageRef: rowPic.rec },
      { id: "r1", visualText: "", audioText: "Narration only.", status: "todo" },
      { id: "r2", visualText: "Wide shot", audioText: "", status: "todo" }
    ],
    comments: [
      { id: "c0", rowId: "r0", field: "audioText", author: "Ann", quotedText: "Welcome", assignee: "Bob",
        createdAt: "2026-09-01T10:00:00Z", body: "COMMENTLINE " + cPic.html + " AFTERPIC",
        replies: [{ id: "rp0", author: "Bob", createdAt: "2026-09-02T10:00:00Z", body: "REPLYLINE " + rPic.html }] },
      { id: "c1", rowId: "r2", field: "visualText", author: "Cy", createdAt: "2026-09-03T10:00:00Z",
        body: cPic.html, resolved: true, resolvedBy: "Ann", replies: [] }
    ]
  }));
  const expected = plainRows(currentDocument().rows);
  const bytes = buildDocx(...liveWithAssets());

  const parsed = await docxToRows(asFile(bytes));
  assert.equal(parsed.title, "Round trip");
  assert.deepEqual(plainRows(parsed.rows), expected, "the script's rows, and only those");
  const all = JSON.stringify(parsed.rows);
  for (const word of ["Comments", "COMMENTLINE", "REPLYLINE", "Ann", "Welcome”"]) {
    assert.equal(all.indexOf(word), -1, word + " leaked into a row");
  }
  assert.equal(parsed.rows[0].imageRef && parsed.rows[0].imageRef.sha256, rowPic.rec.sha256);
  assert.deepEqual(parsed.rows.slice(1).map((r) => r.imageRef), [null, null]);
});

const W_DOC = (body) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + "</w:body></w:document>";
const para = (text, style) => "<w:p>" + (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : "") +
  '<w:r><w:t xml:space="preserve">' + text + "</w:t></w:r></w:p>";
const cell = (text) => "<w:tc>" + para(text) + "</w:tc>";
const table = (styleId, cells) => "<w:tbl><w:tblPr>" + (styleId ? '<w:tblStyle w:val="' + styleId + '"/>' : "") + "</w:tblPr>" +
  cells.map((r) => "<w:tr>" + r.map(cell).join("") + "</w:tr>").join("") + "</w:tbl>";
const foreignDocx = (body) => zipWrite([{ name: "word/document.xml", data: strBytes(W_DOC(body)) }]);

test("Word rejects damaged script text even when the changed XML is well formed", async () => {
  const bytes = foreignDocx(para("Take 1."));
  const offset = Buffer.from(bytes).indexOf("Take 1.");
  assert.ok(offset > 0);
  bytes[offset + 5] ^= 1;
  await assert.rejects(docxToRows(asFile(bytes)), /damaged-zip-entry/);
});

test("Word refuses a damaged picture instead of silently dropping it from the script", async () => {
  const jpeg = jpegBytes(300, 200, 42);
  loadTestDocument(migrateRows({
    schema: 2, title: "Scene",
    rows: [{ id: "r0", visualText: "Wide", audioText: "Hello", status: "todo", imageRef: pic(jpeg).rec }]
  }));
  const bytes = buildDocx(...liveWithAssets());
  const offset = Buffer.from(bytes).indexOf(jpeg);
  assert.ok(offset > 0);
  bytes[offset + jpeg.length - 3] ^= 1;
  await assert.rejects(docxToRows(asFile(bytes)), /damaged-zip-entry/);
});

test("Word import reads tracked insertions and wrapped runs in paragraph order", async () => {
  const paragraph = '<w:p><w:r><w:t xml:space="preserve">Before. </w:t></w:r>' +
    '<w:ins w:id="1"><w:r><w:rPr><w:b/></w:rPr><w:t>Inserted.</w:t></w:r></w:ins>' +
    '<w:del w:id="2"><w:r><w:delText>Deleted.</w:delText></w:r></w:del>' +
    '<w:smartTag><w:r><w:t xml:space="preserve"> Smart tag.</w:t></w:r></w:smartTag>' +
    '<w:sdt><w:sdtPr/><w:sdtContent><w:ins w:id="3"><w:r><w:t xml:space="preserve"> Control.</w:t></w:r></w:ins></w:sdtContent></w:sdt>' +
    '<w:fldSimple w:instr="PAGE"><w:r><w:t xml:space="preserve"> Field.</w:t></w:r></w:fldSimple>' +
    '<w:r><w:t xml:space="preserve"> After.</w:t></w:r></w:p>';
  const imported = await docxToRows(asFile(foreignDocx(paragraph)));
  assert.deepEqual(plainRows(imported.rows), [{ v: "", a: "Before. Inserted. Smart tag. Control. Field. After." }]);
  assert.match(imported.rows[0].audioText, /<strong>Inserted\.<\/strong>/);
});

test("Word import skips deleted runs inside a hyperlink", async () => {
  const paragraph = '<w:p><w:hyperlink w:anchor="chapter"><w:r><w:t>Kept.</w:t></w:r>' +
    '<w:del w:id="1"><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:t>Deleted field result.</w:t></w:r></w:del></w:hyperlink></w:p>';
  const imported = await docxToRows(asFile(foreignDocx(paragraph)));
  assert.deepEqual(plainRows(imported.rows), [{ v: "", a: "Kept." }]);
});

test("Word import keeps moved text only at its destination", async () => {
  const paragraph = '<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r>' +
    '<w:moveFrom w:id="1"><w:r><w:t>Old position.</w:t></w:r></w:moveFrom>' +
    '<w:r><w:t xml:space="preserve">B </w:t></w:r>' +
    '<w:moveTo w:id="2"><w:r><w:t>New position.</w:t></w:r></w:moveTo></w:p>';
  const imported = await docxToRows(asFile(foreignDocx(paragraph)));
  assert.deepEqual(plainRows(imported.rows), [{ v: "", a: "A B New position." }]);
});

test("Word import preserves wrapped hyperlink text and its destination", async () => {
  const href = "https://example.com/chapter";
  const relationshipNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const paragraph = '<w:p><w:hyperlink xmlns:r="' + relationshipNS + '" r:id="rId1">' +
    '<w:r><w:t>Start</w:t></w:r>' +
    '<w:moveTo w:id="1"><w:r><w:t xml:space="preserve"> moved</w:t></w:r></w:moveTo>' +
    '<w:customXml w:element="label"><w:r><w:t xml:space="preserve"> custom</w:t></w:r></w:customXml>' +
    '<w:dir w:val="rtl"><w:r><w:t xml:space="preserve"> direction</w:t></w:r></w:dir>' +
    '<w:bdo w:val="ltr"><w:r><w:t xml:space="preserve"> override</w:t></w:r></w:bdo>' +
    '<w:r><w:t xml:space="preserve"> end</w:t></w:r></w:hyperlink></w:p>';
  const relationships = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + relationshipNS + '/hyperlink" Target="' + href + '" TargetMode="External"/>' +
    '</Relationships>';
  const bytes = zipWrite([
    { name: "word/document.xml", data: strBytes(W_DOC(paragraph)) },
    { name: "word/_rels/document.xml.rels", data: strBytes(relationships) }
  ]);
  const imported = await docxToRows(asFile(bytes));
  assert.deepEqual(plainRows(imported.rows), [{ v: "", a: "Start moved custom direction override end" }]);
  const html = new DOMParser().parseFromString(imported.rows[0].audioText, "text/html");
  assert.deepEqual(Array.from(html.querySelectorAll("a"), link => [link.textContent.trim(), link.getAttribute("href")]),
    ["Start", "moved", "custom", "direction", "override", "end"].map(text => [text, href]));
});

test("a user's own Word document with a Comments heading still imports it and what follows", async () => {
  const body = para("My script", "Title") +
    table("TableGrid", [["Visual", "Audio"], ["Opening shot", "Hello there."]]) +
    para("Comments", "Heading1") +
    para("We should cut this line.") +
    para("Production breakdown", "Heading1") +
    para("Two lights.");
  const parsed = await docxToRows(asFile(foreignDocx(body)));
  assert.equal(parsed.title, "My script");
  assert.deepEqual(plainRows(parsed.rows), [
    { v: "Opening shot", a: "Hello there." },
    { v: "Comments", a: "" },
    { v: "", a: "We should cut this line." },
    { v: "Production breakdown", a: "" },
    { v: "", a: "Two lights." }
  ]);
});

test("only the export's own headings, in its own style, after its own table end the script", async () => {
  const script = table("SplitpageTable", [["No.", "Visual", "Audio"], ["01", "Shot", "Line."]]);
  const read = async (tail) => plainRows((await docxToRows(asFile(foreignDocx(para("T", "Title") + script + tail)))).rows);
  assert.deepEqual(await read(para("Comments") + para("kept")), [
    { v: "Shot", a: "Line." }, { v: "", a: "Comments" }, { v: "", a: "kept" }
  ]);
  assert.deepEqual(await read(para("Notes", "Heading1") + para("kept")), [
    { v: "Shot", a: "Line." }, { v: "Notes", a: "" }, { v: "", a: "kept" }
  ]);
  assert.deepEqual(await read(para("Production breakdown", "Heading1") + para("dropped") +
    para("Comments", "Heading1") + para("dropped too")), [{ v: "Shot", a: "Line." }]);
  assert.deepEqual(await read(para("B-roll shot list", "Heading1") + para("Beat 01") + para("a shot")),
    [{ v: "Shot", a: "Line." }]);
  const before = await docxToRows(asFile(foreignDocx(para("T", "Title") + para("Comments", "Heading1") + script)));
  assert.deepEqual(plainRows(before.rows), [{ v: "Comments", a: "" }, { v: "Shot", a: "Line." }]);
});

for (const header of [
  ["Scene", "Visuals", "Narration"],
  ["#", "Video", "Voiceover"],
  ["#", "Pictures", "Narrations"],
  ["#", "Screens", "Scripts"],
  ["#", "Video description", "Audio / VO"],
  ["#", "Video:", "Audio:"],
  ["#", "Visual (B-roll)", "Audio (VO)"],
  ["#", "Video", "Audio narration"],
  ["#", "Video:", "Audio (VO)"],
  ["#", "Video: (B-roll)", "Audio (VO):"],
  ["#", "Video", "Audio / SFX"],
  ["#", "Video", "Audio - VO"],
  ["#", "Video notes", "Audio notes"],
  ["#", "Visual", "Narration script"],
  ["#", "Video", "Audio track"],
  ["Visual", "Audio / SFX"],
  ["#", "Video", "VO/SFX"],
  ["#", "Video", "Audio & VO"],
  ["#", "Video", "Audio (VO) / SFX"],
  ["#", "Camera direction", "Audio"],
  ["#", "Shot type", "Audio"],
  ["#", "Video & Graphics", "Audio"],
  ["#", "Video Clip", "Audio"],
  ["#", "Visual cues", "Audio"],
  ["#", "Video", "Audio – VO"],
  ["#", "Video", "Audio, VO"],
  ["#", "Video clips", "Audio cues"],
  ["#", "Camera angle", "Audio cue"],
  ["#", "Camera directions", "Audio track 1"],
  ["#", "Shot list", "Audio content"],
  ["#", "Video footage", "Audio source"],
  ["#", "Visual elements", "Audio description"],
  ["#", "B-roll footage", "Dialogue lines"],
  ["#", "Video 1", "Audio 1"],
  ["#", "Video.", "Audio."],
  ["#", "Camera shot", "Script lines"],
  ["#", "Camera movement", "VO lines"],
  ["#", "Screen text", "Audio"],
  ["#", "Screen recording", "Audio"],
  ["#", "Visual idea(s)", "Audio"],
  ["#", "Video track", "Audio"],
  ["#", "Video source", "Audio"],
  ["#", "Video*", "Audio*"],
  ["#", "Video", "Audio and sound effects"],
  ["#", "Visual description of the scene", "Audio"],
  ["#", "Video", "Voice over and music"],
  ["#", "Video", "Audio (VO) narration notes"],
  ["Video\nWhat we see on screen", "Audio\nWhat we hear"],
  ["#", "Video", "Audio: VO and music bed"],
  ["#", "Shot description and camera notes", "Narration"],
  ["Video", "Audio and sound effects"],
  ["Video notes mention grain.", "Audio track cuts out."],
  ["Video. Camera turns", "Audio? Next line"]
]) {
  test("Word recognizes " + header.join(" | "), async () => {
    const beat = header.length === 2 ? ["Wide shot", "Hello."] : ["1", "Wide shot", "Hello."];
    const labels = header.map(label => label.replaceAll("&", "&amp;").replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">'));
    const imported = await docxToRows(asFile(foreignDocx(table("TableGrid", [labels, beat]))));
    assert.deepEqual(plainRows(imported.rows), [{ v: "Wide shot", a: "Hello." }], header.join(" | "));
  });
}

test("Word preserves established header forms across the legacy keywords", async () => {
  const visuals = ["Video", "Visual", "Picture", "Image", "Shot", "Shots", "Action", "Camera", "B-roll", "Screen", "Graphic", "Graphics"];
  const audios = ["Audio", "Voice", "VO", "Narration", "Narrator", "Dialogue", "Dialog", "Script", "Line", "Lines", "Copy", "Speech"];
  const suffixes = ["", " source", " main source", " track 1", " (VO/SFX):", ".", "*", " / notes",
    " description for this scene", " (guide) notes for the track", ". More detail here", ": full description for this scene"];
  const headings = suffixes.flatMap(suffix => [
    ...visuals.map(visual => [visual + suffix, "Audio"]),
    ...audios.map(audio => ["Video", audio + suffix])
  ]);
  const body = headings.map(([visual, audio], i) => table("TableGrid", [
    i % 2 ? ["#", visual, audio] : [visual, audio],
    i % 2 ? ["1", "Shot " + i, "Line " + i] : ["Shot " + i, "Line " + i]
  ])).join("");
  const imported = await docxToRows(asFile(foreignDocx(body)));
  assert.deepEqual(plainRows(imported.rows), headings.map((_, i) => ({ v: "Shot " + i, a: "Line " + i })));
});

test("Word prefers exact script columns over earlier aliases and production notes", async () => {
  for (const other of ["Voice actor", "Audio notes", "Line number", "Script"]) {
    const imported = await docxToRows(asFile(foreignDocx(table("TableGrid", [
      [other, "Shot", "Audio", "Visual"], ["Pat", "1", "Welcome", "Wide"]
    ]))));
    assert.deepEqual(plainRows(imported.rows), [{ v: "Wide", a: "Welcome" }], other);
  }
});

const tabbed = rows => rows.map(row => row.join("\t")).join("\n");
const piped = ([head, ...body]) => [head, head.map(() => "---"), ...body].map(row => "| " + row.join(" | ") + " |").join("\n");
const csvField = value => /[",\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
const readers = {
  sheet: rows => parseImportRows(tabbed(rows), "twocolumn"),
  markdown: rows => parseImportRows(piped(rows), "twocolumn"),
  csv: rows => csvToRows(rows.map(row => row.map(csvField).join(",")).join("\n")),
  word: async rows => (await docxToRows(asFile(foreignDocx(table("TableGrid", rows))))).rows
};

const SHOTS = ["Wide shot of the harbour", "Close on a fisher's hands"];
const NARRATION = ["The harbour wakes long before the town does.", "Nets are mended on the quay while it is still dark."];
const INTERVIEW = ["We never set an alarm, the gulls do it for us.", "My father taught me this knot on that same step."];
const MUSIC = ["Music in", "Gulls, then a door"];
const beats = (...columns) => columns[0].map((_, at) => columns.map(column => column[at]));

async function assertColumns(head, body, visual, spoken) {
  for (const [name, read] of Object.entries(readers)) {
    assert.deepEqual(plainRows(await read([head, ...body])), body.map(row => ({ v: row[visual] ?? "", a: row[spoken] })),
      name + ": " + head.join(" | ") + " " + JSON.stringify(body));
  }
}

test("every reader takes the narration over the music and effects under Audio, wherever its column stands", async () => {
  const names = ["Dialogue", "Dialog", "Dialogues", "Narration", "NARRATION", " Narration ", "Narration:", "VO", "VO:", "V.O.",
    "Voiceover", "Voice over", "Voice-over", "Script", "Narration (VO)", "Narration (V.O.)", "Dialogue / VO"];
  for (const name of names) {
    await assertColumns(["Visual", name, "Audio"], beats(SHOTS, NARRATION, MUSIC), 0, 1);
    await assertColumns(["Visual", "Audio", name], beats(SHOTS, MUSIC, NARRATION), 0, 2);
    await assertColumns([name, "Visual", "Audio"], beats(NARRATION, SHOTS, MUSIC), 1, 0);
  }
  await assertColumns(["Visual", "Narration", "Audio:"], beats(SHOTS, NARRATION, MUSIC), 0, 1);
  await assertColumns(["Visual", "Audio:", "Dialogue"], beats(SHOTS, MUSIC, NARRATION), 0, 2);
});

test("every reader takes Picture and Words as the headings, in either order and beside notes or numbers", async () => {
  const notes = ["check the mic", ""], numbers = ["1", "2"];
  for (const picture of ["Picture", "Pictures", "PICTURE"]) {
    await assertColumns([picture, "Words"], beats(SHOTS, NARRATION), 0, 1);
    await assertColumns(["Words", picture], beats(NARRATION, SHOTS), 1, 0);
    await assertColumns([picture, "Words", "Notes"], beats(SHOTS, NARRATION, notes), 0, 1);
    await assertColumns(["#", picture, "Words"], beats(numbers, SHOTS, NARRATION), 1, 2);
  }
});

const byPosition = async (rows, names, visual = 0, spoken = 1) => {
  for (const name of names) {
    assert.deepEqual(plainRows(await readers[name](rows)), rows.map(row => ({ v: row[visual], a: row[spoken] })), name + ": " + JSON.stringify(rows));
  }
};

test("a first beat made of words other readers know as headings is kept", async () => {
  for (const first of [["Camera", "Copy"], ["Action", "Speech"], ["Picture", "Copy"], ["Camera", "Words"], ["Picture", "Morning, everyone."], ["Harbour", "Words"]]) {
    await byPosition([first, ["Control room", "Stand by."]], ["sheet", "markdown"]);
    await byPosition([[...first, "Go"], ["Control room", "Stand by.", "Wait"]], ["markdown"]);
    assert.deepEqual(plainRows(readers.sheet([[...first, "Go"], ["Control room", "Stand by.", "Wait"]])),
      [{ v: first[0], a: first[1] + " Go" }, { v: "Control room", a: "Stand by. Wait" }], first.join(" | "));
  }
  await byPosition([["Picture", "Words", "Go"], ["Control room", "Stand by.", "Wait"]], ["markdown", "word"]);
});

test("a countdown or a numbered Scene or Shot column stays the visual", async () => {
  const cutaways = ["Crowd", "Clock"];
  for (const [name, cells] of [["Visual", ["10", "9"]], ["Scene", ["1", "2"]], ["Scene", ["101A", ""]], ["Shot", ["1", "2"]], ["Scene", ["Harbour", "2"]]]) {
    for (const reader of ["sheet", "markdown"]) {
      assert.deepEqual(plainRows(await readers[reader]([[name, "B-roll", "Audio"], ...beats(cells, cutaways, NARRATION)])),
        cells.map((v, at) => ({ v, a: NARRATION[at] })), reader + ": " + name + " " + cells);
      assert.deepEqual(plainRows(await readers[reader]([[name, "Picture", "Audio"], ...beats(cells, ["", ""], NARRATION)])),
        cells.map((v, at) => ({ v, a: NARRATION[at] })), reader + ": " + name + " beside Picture " + cells);
    }
  }
});

test("a Words column that holds a count, or stands beside another column of words, does not replace the spoken text", async () => {
  for (const counts of [["2", "1"], ["\u2014", "1"], ["1,204", "~12"], ["12 words", "9 words"]]) {
    const body = beats(SHOTS, NARRATION, counts);
    for (const name of ["sheet", "markdown", "csv"]) {
      assert.deepEqual(plainRows(await readers[name]([["Visual", "Spoken text", "Words"], ...body])),
        body.map(([v, a]) => ({ v, a })), name + ": " + counts);
    }
    await byPosition([["Visual", "Spoken text", "Words"], ...body], ["word"]);
    await byPosition([["Picture", "Spoken text", "Words"], ...body], ["markdown", "word"]);
    await byPosition([["Picture", "Words"], ...beats(SHOTS, counts)], ["sheet", "markdown", "word"]);
  }
  await byPosition([["Picture", "Spoken text", "Words"], ...beats(SHOTS, NARRATION, INTERVIEW)], ["markdown", "word"]);
  assert.deepEqual(plainRows(readers.csv([["Picture", "Spoken text", "Words"], ...beats(SHOTS, NARRATION, INTERVIEW)])),
    beats(SHOTS, NARRATION).map(([v, a]) => ({ v, a })));
});

test("a few filled cells do not beat an Audio column that holds the narration", async () => {
  for (const [name, cells] of [
    ["Dialogue", ["Sam: Hi", ""]], ["Script", ["p. 3", ""]], ["Script", ["p. 3", "p. 4"]], ["VO", ["Yes", "Yes"]],
    ["VO", ["Pat", "Pat"]], ["Dialogue", ["-", "N/A"]], ["Narration", ["", ""]]
  ]) {
    await assertColumns(["Visual", "Audio", name], beats(SHOTS, NARRATION, cells), 0, 1);
    await assertColumns(["Visual", name, "Audio"], beats(SHOTS, cells, NARRATION), 0, 2);
    await assertColumns([name, "Visual", "Audio"], beats(cells, SHOTS, NARRATION), 1, 2);
  }
});

test("a dash, N/A and none count as empty cells", async () => {
  for (const [filler, note] of [[["-", "–"], "♪"], [["—", "--"], "♪"], [["N/A", "none"], "Rain"], [["n/a", "None"], "Rain"]]) {
    await assertColumns(["Visual", "Dialogue", "Audio"], beats(SHOTS, filler, [note, ""]), 0, 2);
  }
  await assertColumns(["Visual", "Dialogue", "Audio"], beats(SHOTS, ["Go.", ""], ["-", "N/A"]), 0, 1);
});

test("an Audio column keeps its place beside a heading that only mentions the spoken words", async () => {
  for (const name of ["Narration (French)", "Dialogue (Sarah)", "Script (old)", "Voice actor", "Audio notes", "Line number",
    "Script notes", "VO notes", "Narrator", "Voice", "Line", "Speech", "Copy"]) {
    await assertColumns(["Visual", name, "Audio"], beats(SHOTS, INTERVIEW, MUSIC), 0, 2);
    await assertColumns(["Visual", "Audio", name], beats(SHOTS, MUSIC, INTERVIEW), 0, 1);
  }
});

test("between two columns of spoken words the first that holds more than Audio is taken", async () => {
  await assertColumns(["Visual", "Narration", "Dialogue", "Audio"], beats(SHOTS, NARRATION, INTERVIEW, MUSIC), 0, 1);
  await assertColumns(["Visual", "Audio", "Dialogue", "Narration"], beats(SHOTS, MUSIC, INTERVIEW, NARRATION), 0, 2);
  await assertColumns(["Visual", "VO", "Narration", "Audio"], beats(SHOTS, ["Pat", "Pat"], NARRATION, MUSIC), 0, 2);
  await assertColumns(["Visual", "Voice actor", "Dialogue", "Audio"], beats(SHOTS, ["Sam", "Ann"], NARRATION, MUSIC), 0, 2);
  await assertColumns(["Visual", "Dialogue", "Audio"], beats(SHOTS, [NARRATION[0], ""], MUSIC), 0, 1);
});

test("known limit: effects notes longer than very short lines are still taken as the spoken words", async () => {
  const effects = ["Thunder rolls far off, then rain on tin", "The bell tolls twice over the water"];
  await assertColumns(["Visual", "Dialogue", "Audio"], beats(SHOTS, ["Go.", "Now!"], effects), 0, 2);
});

test("a web address under Audio does not count as text", async () => {
  const link = "https://media.example.com/audio/music/harbour-dawn/slow-strings-version-three.mp3";
  await assertColumns(["Script", "Audio", "Visual"], [[NARRATION[0], link, SHOTS[0]]], 2, 0);
});

test("a Video column of web addresses is still filled beside an empty Visual column", async () => {
  const links = ["https://media.example.com/harbour.mp4", "https://media.example.com/quay.mp4"];
  await assertColumns(["Visual", "Video", "Audio"], beats(["", ""], links, NARRATION), 1, 2);
});

test("an Audio column with no text at all leaves each reader's earlier choice in place", async () => {
  const body = beats(SHOTS, NARRATION, ["", ""]);
  for (const [name, takenBy] of [["Narration (English)", ["csv", "word"]], ["Narrator", ["word"]]]) {
    for (const [reader, read] of Object.entries(readers)) {
      assert.deepEqual(plainRows(await read([["Visual", name, "Audio"], ...body])),
        body.map(row => ({ v: row[0], a: takenBy.includes(reader) ? row[1] : "" })), reader + ": " + name);
    }
  }
});

test("an empty Visual column does not hide a filled Video or Picture column", async () => {
  for (const name of ["Video", "Videos", "Picture", "Video:"]) {
    for (const empty of [["", ""], ["-", "N/A"]]) {
      await assertColumns(["Visual", name, "Audio"], beats(empty, SHOTS, NARRATION), 1, 2);
      await assertColumns([name, "Visual", "Audio"], beats(SHOTS, empty, NARRATION), 0, 2);
    }
  }
  await assertColumns(["Video", "Visual", "Audio"], beats(NARRATION, [SHOTS[0], ""], MUSIC), 1, 2);
  await assertColumns(["Shot", "Visual", "Audio"], beats(["1", "2"], ["", ""], NARRATION), 1, 2);
});

test("a Word section label merged over an empty Dialogue column does not put it ahead of Audio", async () => {
  const merged = '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + para("Act two: the boats come home") + "</w:tc>";
  const body = table("TableGrid", [["Visual", "Notes", "Dialogue", "Audio"], ["Wide shot", "", "", "Rain"]])
    .replace("</w:tbl>", "<w:tr>" + cell("") + cell("") + merged + "</w:tr></w:tbl>");
  const imported = await docxToRows(asFile(foreignDocx(body)));
  assert.deepEqual(plainRows(imported.rows), [{ v: "Wide shot", a: "Rain" }, { v: "", a: "Act two: the boats come home" }]);
});

const FILE_READERS = ["csv", "word"];
const ONE_QUOTE = ["Sam: We never set an alarm.", ""];
const ACTORS = ["Sam", "Ann"];

async function assertFileColumns(head, body, visual, spoken) {
  for (const name of FILE_READERS) {
    assert.deepEqual(plainRows(await readers[name]([head, ...body])), body.map(row => ({ v: row[visual], a: row[spoken] })),
      name + ": " + head.join(" | ") + " " + JSON.stringify(body));
  }
}

test("CSV and Word take spoken words with more text than the loose heading they would have taken", async () => {
  for (const spoken of ["Dialogue", "Dialog", "Narration", "Narration:", "VO", "V.O.", "Voice over", "Script",
    "Narration (VO)", "Dialogue / VO"]) {
    for (const loose of ["Voice actor", "Audio (SFX)", "Audio notes"]) {
      await assertFileColumns(["Visual", loose, spoken], beats(SHOTS, ACTORS, NARRATION), 0, 2);
      await assertFileColumns(["Visual", spoken, loose], beats(SHOTS, NARRATION, ACTORS), 0, 1);
      await assertFileColumns([loose, "Visual", spoken], beats(ACTORS, SHOTS, NARRATION), 1, 2);
    }
  }
});

test("every reader reads an actor or effects column beside Dialogue as the narration", async () => {
  await assertColumns(["Visual", "Voice actor", "Dialogue"], beats(SHOTS, ACTORS, NARRATION), 0, 2);
  await assertColumns(["Visual", "Audio (SFX)", "Dialogue"], beats(SHOTS, MUSIC, NARRATION), 0, 2);
});

test("among several headings for the spoken words the first with more text is taken", async () => {
  await assertFileColumns(["Visual", "Voice actor", "Narration", "Dialogue"], beats(SHOTS, ACTORS, NARRATION, INTERVIEW), 0, 2);
  await assertFileColumns(["Visual", "Voice actor", "Dialogue", "Narration"], beats(SHOTS, ACTORS, INTERVIEW, NARRATION), 0, 2);
  await assertFileColumns(["Visual", "Voice actor", "Voiceover", "Dialogue"], beats(SHOTS, ACTORS, ["", ""], INTERVIEW), 0, 3);
  await assertColumns(["Visual", "Narration (French)", "Narration"], beats(SHOTS, ONE_QUOTE, NARRATION), 0, 2);
});

test("a web address, a dash and N/A do not count against the spoken words", async () => {
  const links = ["https://media.example.com/audio/music/harbour-dawn/slow-strings-version-three.mp3", "N/A"];
  await assertFileColumns(["Visual", "Audio (SFX)", "Dialogue"], beats(SHOTS, links, ["Go.", "-"]), 0, 2);
});

test("without an Audio column, shorter or empty spoken words leave each reader's choice as it was", async () => {
  const longEffects = ["Thunder rolls far off, then rain on tin", "The bell tolls twice over the water"];
  for (const [head, columns, sheet, csv = sheet, word = csv] of [
    [["Audio (VO)", "Dialogue"], [NARRATION, ONE_QUOTE], 2, 1],
    [["Narration (English)", "Dialogue"], [NARRATION, ONE_QUOTE], 2, 1],
    [["Narrator", "Dialogue"], [NARRATION, ONE_QUOTE], 2, 2, 1],
    [["Audio (VO)", "Script"], [NARRATION, ["p. 3", "p. 4"]], 2, 1],
    [["Voice over text", "VO"], [NARRATION, ACTORS], 2, 1],
    [["Audio (SFX)", "Dialogue"], [longEffects, ["Go.", "Now!"]], 2, 1],
    [["Voice actor", "Dialogue"], [["Samantha Reyes", "Annika Berg"], ["Go.", "Now!"]], 2, 1],
    [["Narration (French)", "Narration"], [INTERVIEW.map(line => line + " Every morning."), NARRATION], 2, 1],
    [["Dialogue", "Voice actor"], [["", ""], ACTORS], 1],
    [["Voiceover", "Audio (VO)"], [["", ""], NARRATION], 1, 1, 2],
    [["V.O.", "Script"], [ACTORS, NARRATION], 2]
  ]) {
    const body = beats(SHOTS, ...columns);
    for (const [name, at] of Object.entries({ sheet, markdown: sheet, csv, word })) {
      assert.deepEqual(plainRows(await readers[name]([["Visual", ...head], ...body])), body.map(row => ({ v: row[0], a: row[at] })),
        name + ": " + head.join(" | "));
    }
  }
});

test("a CSV table with no heading row keeps the columns of its first row", async () => {
  const body = [["Wide shot", "Hello.", "V.O."], ["Close up", "Yes.", NARRATION[0]]];
  assert.deepEqual(plainRows(await readers.csv(body)), body.map(row => ({ v: row[0], a: row[1] })));
});

test("a table with one loose heading for the spoken words imports it, filled or not", async () => {
  for (const name of ["Voice actor", "Audio (SFX)", "Audio notes", "Narration (French)"]) {
    for (const cells of [NARRATION, ["", ""]]) {
      for (const reader of FILE_READERS) {
        const rows = await readers[reader]([["Visual", name], ...beats(SHOTS, cells)]);
        assert.deepEqual(plainRows(rows), SHOTS.map((v, i) => ({ v, a: cells[i] })), reader + ": " + name);
      }
    }
  }
});

test("Word takes the exact Visual column, and a narrated Voiceover column over Audio", async () => {
  const headings = ["#", "Visuals", "Visual", "Voiceover", "Audio"];
  const imported = await docxToRows(asFile(foreignDocx(table("TableGrid", [
    headings, ["1", "Stock footage of boats", SHOTS[0], NARRATION[0], "Gulls"]
  ]))));
  assert.deepEqual(plainRows(imported.rows), [{ v: SHOTS[0], a: NARRATION[0] }]);
});

for (const [visual, audio] of [
  ["Videos of the river at dawn", "Voices rise as the sun comes up."],
  ["Screens flash red", "Scripts are on the table."],
  ["Pictures of the family", "Narrators often start like this."],
  ["Screens flash red", "Scripts run."],
  ["Screens flash red:", "Scripts run. (off camera)"],
  ["Screens. Flash red", "Scripts? Run"],
  ["Scene", "Narration"]
]) {
  test("Word keeps a data-first table starting with " + visual, async () => {
    const imported = await docxToRows(asFile(foreignDocx(table("TableGrid", [[visual, audio], ["Close-up", "Next."]]))));
    assert.deepEqual(plainRows(imported.rows), [{ v: visual, a: audio }, { v: "Close-up", a: "Next." }]);
  });
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const wAttr = (el, name) => el.getAttributeNS(W, name) || el.getAttribute("w:" + name);
const kids = (el, name) => Array.from(el.childNodes).filter((n) => n.localName === name);
const runStyle = (r) => { const s = r.getElementsByTagNameNS(W, "rStyle")[0]; return s ? wAttr(s, "val") : ""; };
const paraStyle = (p) => { const s = p.getElementsByTagNameNS(W, "pStyle")[0]; return s ? wAttr(s, "val") : ""; };
const prop = (r, name, a) => { const e = r.getElementsByTagNameNS(W, name)[0]; return e ? wAttr(e, a || "val") : null; };
const THIN = String.fromCharCode(0x2009);

async function parts(bytes) {
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const text = async (name) => { const b = await zip.get(name); return b ? new TextDecoder().decode(b) : null; };
  const xml = (s) => {
    const x = new DOMParser().parseFromString(s, "application/xml");
    assert.equal(x.getElementsByTagName("parsererror").length, 0);
    return x;
  };
  const doc = xml(await text("word/document.xml"));
  return { text, xml, doc, body: doc.getElementsByTagNameNS(W, "body")[0] };
}

const tagSpan = (cat, name, inner) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${inner || name}</span>`;
const cmtSpan = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
const DIR = (inner) => `<span class="stage-dir">${inner}</span>`;
const CUE = (inner) => `<span class="audio-cue">${inner}</span>`;
const KEY = (id) => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span>`;

function roundTripState(pic) {
  return {
    schema: 2, title: "Round trip, then and now", wordsPerMinute: 150, targetSeconds: 60,
    rows: [
      { id: "r0", status: "shot",
        visualText: "Wide on the " + tagSpan("location", "workbench") + ", the " + tagSpan("prop", "Pentax K1000", "<strong>Pentax</strong> K1000") + " in frame.<br>" + KEY("bs_1") + " dust in the light",
        audioText: "Forty dollars. " + DIR("beat") + " " + cmtSpan("c0", "The meter's <em>dead</em>,") + " the seals are <u>gone</u>, <s>sadly</s> and the <mark>shutter</mark> sticks. See <a href=\"https://example.com/k1000\">the manual</a>." },
      { id: "r1", status: "ready", lengthSeconds: 12, imageRef: pic, imageLinks: [{ href: "https://www.youtube.com/watch?v=abc123", poster: true }],
        visualText: tagSpan("vfx", "Title card") + " over the montage.",
        audioText: "Welcome back.<br>" + CUE("SFX: " + tagSpan("sound", "door slam")) + "<br>" + cmtSpan("c1", "Old oil") + " has gone gummy." },
      { id: "r2", status: "todo", visualText: "Close on the needle.", audioText: "" },
      { id: "r3", status: "todo", visualText: "", audioText: cmtSpan("c2", tagSpan("cast", "Rita") + " says hello") + " and waves." }
    ],
    comments: [
      { id: "c0", rowId: "r0", field: "audioText", author: "Jo", createdAt: "2026-09-20T10:00:00Z", quotedText: "The meter's dead,", body: "Hold here.",
        replies: [{ id: "rp0", author: "Sam", createdAt: "2026-09-20T11:00:00Z", body: "OK." }] },
      { id: "c1", rowId: "r1", field: "audioText", author: "Jo", createdAt: "2026-09-21T10:00:00Z", quotedText: "Old oil", body: "Check this.",
        resolved: true, resolvedBy: "Sam", replies: [] },
      { id: "c2", rowId: "r3", field: "audioText", author: "Ann", createdAt: "2026-09-22T10:00:00Z", quotedText: "Rita says hello", body: "Nice.", replies: [] }
    ]
  };
}

const PIC = intern(jpegBytes(320, 180, 7));
const loadRoundTrip = () => { loadTestDocument(migrateRows(roundTripState(PIC))); };

test("Post paths and multiline B-roll notes appear in the Word appendix and stay out of imported beats", async () => {
  const state = roundTripState(PIC);
  const path = "assets/plates & mattes/title.exr";
  state.productionTags = [{ cat: "vfx", name: "Title plate", path },
    { cat: "sound", name: "Wind", path: "C:\\private-client\\wind.wav", unmergedEdits: [{ field: "path", value: "\\\\private-client\\old wind.wav" }] }];
  state.brollShots = [{ id: "bs_1", name: "dust in the light", notes: "First take\nSecond take" }];
  loadTestDocument(migrateRows(state));
  const bytes = buildDocx(...liveWithAssets());
  const { body } = await parts(bytes);
  assert.ok(body.textContent.includes("File path / link: " + path));
  assert.ok(body.textContent.includes("File path / link: wind.wav"));
  assert.equal(body.textContent.includes("private-client"), false);
  const note = kids(body, "p").find(p => p.textContent === "First takeSecond take");
  assert.equal(note.getElementsByTagNameNS(W, "br").length, 1);
  const imported = await docxToRows(asFile(bytes));
  assert.equal(imported.rows.length, state.rows.length);
  assert.equal(JSON.stringify(imported.rows).includes(path), false);
});

test("Word re-import keeps file attachments alongside videos without adding their names to the beat text", async () => {
  const links = [{ name: "rushes.mp4", poster: true }, { name: "cue sheet.pdf" }];
  loadTestDocument(migrateRows({ rows: [{ id: "r0", visualText: "Cutaway", moreImages: links.map(link => ({ links: [link] })) }] }));
  const { rows } = await docxToRows(asFile(buildDocx(...liveWithAssets())));
  assert.equal(rows[0].visualText, "Cutaway");
  assert.deepEqual(rows[0].moreImages.map(item => item.links[0]), links);
});

const MANUAL = '<a href="https://example.com/k1000" target="_blank" rel="noopener">the manual</a>';
const R0_AUDIO = 'Forty dollars. <span class="stage-dir">beat</span> The meter\'s <em>dead</em>, the seals are <u>gone</u>, <s>sadly</s> and the <mark>shutter</mark> sticks. See ' + MANUAL + ".";
const OLD_READ = {
  script: {
    title: "Round trip, then and now",
    rows: [
      { v: "Wide on the workbench, the <strong>Pentax</strong> K1000 in frame.<br>B-roll: dust in the light", a: R0_AUDIO, pic: null, more: [] },
      { v: "Title card over the montage.", a: 'Welcome back.<br><span class="audio-cue">SFX: door slam</span><br>Old oil has gone gummy.',
        pic: PIC.sha256, more: [[{ href: "https://www.youtube.com/watch?v=abc123", poster: true }]] },
      { v: "Close on the needle.", a: "", pic: null, more: [] },
      { v: "", a: "Rita says hello and waves.", pic: null, more: [] }
    ]
  },
  narration: {
    title: "Round trip, then and now",
    rows: [
      { v: "", a: R0_AUDIO, pic: null, more: [] },
      { v: "", a: "Welcome back.<br>Old oil has gone gummy.", pic: null, more: [] },
      { v: "", a: "Rita says hello and waves.", pic: null, more: [] }
    ]
  }
};

async function readBack(bytes) {
  const r = await docxToRows(asFile(bytes));
  return {
    title: r.title,
    rows: r.rows.map((x) => ({
      v: x.visualText, a: x.audioText, pic: x.imageRef ? x.imageRef.sha256 : null,
      more: (x.moreImages || []).map((m) => m.imageRef ? m.imageRef.sha256 : m.links)
    }))
  };
}

const fixture = (name) => new Uint8Array(readFileSync(new URL("./fixtures/" + name, import.meta.url)));

test("a .docx exported before #169 reopens exactly as it did, script and narration", async () => {
  assert.deepEqual(await readBack(fixture("splitpage-3.0.0-beta.8.docx")), OLD_READ.script);
  assert.deepEqual(await readBack(fixture("splitpage-3.0.0-beta.8-narration.docx")), OLD_READ.narration);
});

test("the same script exported now reopens as exactly the same rows: nothing drawn round the words comes back", async () => {
  loadRoundTrip();
  assert.deepEqual(await readBack(buildDocx(...liveWithAssets())), OLD_READ.script);
  loadRoundTrip();
  assert.deepEqual(await readBack(buildNarrationDocx(liveDoc(), { directions: true })), OLD_READ.narration);
});

test("the title's meta line, tags, markers, the b-roll chip and the comments' underlines are each in their own style", async () => {
  loadRoundTrip();
  const { body } = await parts(buildDocx(...liveWithAssets()));
  const paras = kids(body, "p");
  assert.equal(paraStyle(paras[0]), "Title");
  assert.equal(paraStyle(paras[1]), "SplitpageMeta");
  assert.match(paras[1].textContent, /^4 beats · 0:\d\d running time · Target 1:00 · 0:\d\d under · 1 of 4 filmed · .+$/);

  const script = kids(body, "tbl")[0];
  const runs = Array.from(script.getElementsByTagNameNS(W, "r"));
  const run = (text) => runs.find((r) => r.textContent === text);
  assert.deepEqual(runs.filter((r) => runStyle(r) === "SplitpageMarker").map((r) => r.textContent.split(THIN).join("")), ["1", "2"]);
  const bench = run("workbench");
  assert.equal(runStyle(bench), "SplitpageTag");
  assert.equal(prop(bench, "color"), "2A7449");
  assert.equal(prop(bench, "u"), "single");
  assert.equal(prop(bench, "u", "color"), "2A7449");
  assert.equal(runStyle(run("Pentax")), "SplitpageTag");
  assert.ok(run("Pentax").getElementsByTagNameNS(W, "b").length, "the writer's bold inside a tag stays");
  assert.equal(runStyle(run("door slam")), "SplitpageCue");
  assert.equal(prop(run("door slam"), "u", "color"), "AB413E");
  const key = runs.find((r) => runStyle(r) === "SplitpageBroll");
  assert.equal(key.textContent, THIN + "B-roll:" + THIN);
  assert.equal(prop(key, "bdr", "color"), "00717F");
  assert.equal(prop(run("The meter's "), "u"), "dotted");
  assert.equal(prop(run("The meter's "), "u", "color"), "9E5800");
  assert.equal(prop(run("Old oil"), "u", "color"), "64635E");
  assert.equal(prop(run("Rita"), "color"), "A53C75");
  assert.equal(prop(run("Rita"), "u"), "dotted");
  assert.equal(prop(run("gone"), "u"), "single");
  assert.equal(prop(run("gone"), "u", "color"), null);
});

test("the scene gutter and the read time sit either side of the script and are read past", async () => {
  loadRoundTrip();
  const { body } = await parts(buildDocx(...liveWithAssets()));
  const trs = kids(kids(body, "tbl")[0], "tr");
  const cells = (tr) => kids(tr, "tc");
  assert.deepEqual(cells(trs[0]).map((tc) => tc.textContent), ["Beat", "Visual", "Audio", "Read"]);
  assert.ok(trs[0].getElementsByTagNameNS(W, "tblHeader").length, "the header repeats on every page");
  assert.equal(prop(cells(trs[0])[1].getElementsByTagNameNS(W, "r")[0], "color"), "2863AB");
  assert.equal(prop(cells(trs[0])[2].getElementsByTagNameNS(W, "r")[0], "color"), "9E5800");
  assert.equal(cells(trs[1])[0].textContent, "A · 0:21");
  const data = [trs[0], ...trs.slice(2)];
  const gutter = kids(cells(data[2])[0], "p").map((p) => p.textContent);
  assert.deepEqual(gutter, ["A.2", "00:07", "● Ready"]);
  assert.deepEqual(kids(cells(data[1])[0], "p").map((p) => p.textContent)[2], "✓ Filmed");
  assert.deepEqual(kids(cells(data[3])[0], "p").map((p) => p.textContent)[2], "○ To do");
  const read = (tr) => cells(tr)[3].getElementsByTagNameNS(W, "r")[0];
  assert.equal(read(data[2]).textContent.split(THIN).join(""), "0:12");
  assert.ok(read(data[2]).getElementsByTagNameNS(W, "bdr").length);
  assert.equal(read(data[1]).getElementsByTagNameNS(W, "bdr").length, 0);
  assert.ok(trs.slice(1).every((tr) => tr.getElementsByTagNameNS(W, "cantSplit").length));
});

test("the breakdown is grouped by category and no item's row splits across a page", async () => {
  loadRoundTrip();
  const { body } = await parts(buildDocx(...liveWithAssets()));
  const paras = kids(body, "p");
  const heading = paras.find((p) => p.textContent === "Production breakdown");
  assert.equal(paraStyle(heading), "Heading1");
  assert.ok(heading.getElementsByTagNameNS(W, "pageBreakBefore").length, "the appendix starts a page of its own");
  const trs = kids(kids(body, "tbl")[1], "tr");
  assert.deepEqual(kids(trs[0], "tc").map((tc) => tc.textContent), ["Item", "Status", "Beats", "Assigned to", "Notes"]);
  assert.ok(trs.every((tr) => tr.getElementsByTagNameNS(W, "cantSplit").length), "a row that can split");
  const groups = trs.filter((tr) => tr.getElementsByTagNameNS(W, "gridSpan").length);
  assert.deepEqual(groups.map((tr) => tr.textContent), [
    "● Props & set dressing  1", "● Locations & shots  1", "● Cast & wardrobe  1", "● VFX & graphics  1", "● Music & SFX  1"
  ]);
  assert.equal(prop(groups[0].getElementsByTagNameNS(W, "r")[1], "color"), "764AA2");
  assert.ok(groups.every((tr) => tr.getElementsByTagNameNS(W, "keepNext").length));
  const pentax = trs.find((tr) => kids(tr, "tc")[0].textContent === "Pentax K1000");
  assert.deepEqual(kids(pentax, "tc").slice(1, 3).map((tc) => tc.textContent), ["○ Needed", "A.1"]);
});

test("the b-roll shot list, by scene, with a box for each shot", async () => {
  loadRoundTrip();
  currentDocument().brollShots = [{ id: "bs_1", name: "dust in the light", status: "shot", location: "Workbench", reshoot: true, notes: "Needs a haze.", props: [] }];
  loadTestDocument(migrateRows(currentDocument()));
  const { body } = await parts(buildDocx(...liveWithAssets()));
  const paras = kids(body, "p").map((p) => p.textContent);
  const at = paras.indexOf("B-roll shot list");
  assert.ok(at > 0);
  assert.deepEqual(paras.slice(at + 1, at + 6), [
    "1 of 1 filmed · 1 flagged", "Beat A.1  00:001/1 filmed", "☑A.1.1 dust in the light", "Workbench  ·  Flagged", "Needs a haze."
  ]);
  assert.deepEqual(plainRows((await docxToRows(asFile(buildDocx(...liveWithAssets())))).rows).map((r) => r.v),
    ["Wide on the workbench, the Pentax K1000 in frame.\nB-roll: dust in the light", "Title card over the montage.", "Close on the needle.", ""]);
});

test("the narration: its meta line and each scene's number in the margin, none of it read back", async () => {
  loadRoundTrip();
  const { body } = await parts(buildNarrationDocx(liveDoc(), { directions: true }));
  const paras = kids(body, "p");
  assert.equal(paraStyle(paras[1]), "SplitpageMeta");
  assert.match(paras[1].textContent, /^Narration · 3 beats · \d+ words · about 0:\d\d at 150 wpm$/);
  assert.equal(paras[2].textContent, "A · 0:21");
  const beats = paras.slice(3);
  assert.ok(beats.every((p) => paraStyle(p) === "SplitpageNarration"));
  assert.deepEqual(beats.map((p) => {
    const r = p.getElementsByTagNameNS(W, "r")[0];
    return runStyle(r) + ":" + r.textContent;
  }), ["SplitpageSceneNo:A.1", "SplitpageSceneNo:A.2", "SplitpageSceneNo:A.4"]);
  assert.ok(beats.every((p) => prop(p, "ind", "hanging") && p.getElementsByTagNameNS(W, "tab").length));
  assert.equal(body.getElementsByTagNameNS(W, "tbl").length, 0, "prose, not a table");
});

test("the package says what it is: a title Word shows, Splitpage, the day; page X of Y in the footer", async () => {
  loadRoundTrip();
  const { text, xml } = await parts(buildDocx(...liveWithAssets()));
  const core = xml(await text("docProps/core.xml"));
  const one = (ns, name) => core.getElementsByTagNameNS(ns, name)[0].textContent;
  assert.equal(one("http://purl.org/dc/elements/1.1/", "title"), "Round trip, then and now");
  assert.equal(one("http://purl.org/dc/elements/1.1/", "creator"), "Splitpage");
  assert.match(one("http://purl.org/dc/terms/", "created"), /^\d{4}-\d\d-\d\dT00:00:00Z$/);
  assert.match(await text("docProps/app.xml"), /<Application>Splitpage<\/Application>/);
  const types = await text("[Content_Types].xml");
  assert.ok(types.includes('PartName="/docProps/core.xml"') && types.includes('PartName="/docProps/app.xml"') && types.includes('PartName="/word/settings.xml"'));
  const rels = await text("_rels/.rels");
  assert.ok(rels.includes('Target="docProps/core.xml"') && rels.includes('Target="docProps/app.xml"'));
  assert.match(await text("word/settings.xml"), /compatibilityMode" w:uri="http:\/\/schemas.microsoft.com\/office\/word" w:val="15"/);
  const footer = xml(await text("word/footer1.xml"));
  assert.deepEqual(Array.from(footer.getElementsByTagNameNS(W, "instrText")).map((i) => i.textContent.trim()), ["PAGE", "NUMPAGES"]);
  assert.equal(Array.from(footer.getElementsByTagNameNS(W, "t")).map((t) => t.textContent).join(""), "Round trip, then and nowPage 1 of 1");
});

test("a title cut short in the footer never ends in half an emoji (#434)", async () => {
  const grin = String.fromCodePoint(0x1F600);
  loadTestDocument(migrateRows({ schema: 2, title: "x".repeat(88) + grin + "tail", rows: [{ id: "r0", visualText: "V", audioText: "A.", status: "todo" }], comments: [] }));
  const { text, xml } = await parts(buildDocx(...liveWithAssets()));
  assert.equal(xml(await text("word/footer1.xml")).getElementsByTagNameNS(W, "t")[0].textContent, "x".repeat(88) + "…");
});

test("a title cut short in the footer never cuts a family emoji in half (#2116)", async () => {
  const family = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467);
  loadTestDocument(migrateRows({ schema: 2, title: "x".repeat(85) + family + "tail", rows: [{ id: "r0", visualText: "V", audioText: "A.", status: "todo" }], comments: [] }));
  const { text, xml } = await parts(buildDocx(...liveWithAssets()));
  assert.equal(xml(await text("word/footer1.xml")).getElementsByTagNameNS(W, "t")[0].textContent, "x".repeat(85) + "…");
});

test("a long title wraps on the page and is cut short in the footer; an empty script reopens empty", async () => {
  const long = "A title that goes on and on: " + "and on ".repeat(20).trim();
  loadTestDocument(migrateRows({ schema: 2, title: long, rows: [{ id: "r0", visualText: "V", audioText: "A.", status: "todo" }], comments: [] }));
  const { text, xml, body } = await parts(buildDocx(...liveWithAssets()));
  assert.equal(kids(body, "p")[0].textContent, long);
  const foot = xml(await text("word/footer1.xml")).getElementsByTagNameNS(W, "t")[0].textContent;
  assert.ok(foot.length <= 90 && foot.endsWith("…") && long.startsWith(foot.slice(0, -1)), foot);

  loadTestDocument(migrateRows({ schema: 2, title: "Empty", rows: [], comments: [] }));
  const empty = await parts(buildDocx(...liveWithAssets()));
  assert.match(kids(empty.body, "p")[1].textContent, /^0 beats · 0:00 running time · /);
  const back = await docxToRows(asFile(buildDocx(...liveWithAssets())));
  assert.equal(back.title, "Empty");
  assert.deepEqual(back.rows, []);
});

test("a coloured underline is the export's drawing only in the export's own file; in anyone else's it is an underline", async () => {
  const run = '<w:r><w:rPr><w:u w:val="single" w:color="FF0000"/></w:rPr><w:t>red line</w:t></w:r>';
  const tableOf = (style) => "<w:tbl><w:tblPr>" + (style ? '<w:tblStyle w:val="' + style + '"/>' : "") + "</w:tblPr>" +
    "<w:tr>" + cell("Visual") + cell("Audio") + "</w:tr><w:tr>" + cell("Shot") + "<w:tc><w:p>" + run + "</w:p></w:tc></w:tr></w:tbl>";
  const mine = await docxToRows(asFile(foreignDocx(tableOf("TableGrid"))));
  assert.equal(mine.rows[0].audioText, "<u>red line</u>");
  const ours = await docxToRows(asFile(foreignDocx(tableOf("SplitpageTable"))));
  assert.equal(ours.rows[0].audioText, "red line");
});

test("a narration export reopens beat for beat; a bold or bracketed line is a Visual guess only in anyone else's file", async () => {
  const lines = ["First line.", "<strong>THE END IS NEAR.</strong>", "Third line.", DIR("laughs"), "Fifth line.", "Sixth line.", "Seventh line."];
  loadTestDocument(migrateRows({ schema: 2, title: "Narration", rows: lines.map((audioText, i) => ({ id: "r" + i, status: "todo", visualText: "", audioText })), comments: [] }));
  const ours = await docxToRows(asFile(buildNarrationDocx(liveDoc(), { directions: true })));
  assert.deepEqual(ours.rows.map((r) => ({ v: r.visualText, a: r.audioText })), currentDocument().rows.map((r) => ({ v: "", a: r.audioText })));

  const bold = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>THE END IS NEAR.</w:t></w:r></w:p>';
  const body = para("First line.") + bold + para("Third line.") + para("(laughs)") + para("Fifth line.") + para("Sixth line.") + para("Seventh line.");
  assert.deepEqual(plainRows((await docxToRows(asFile(foreignDocx(body)))).rows), [
    { v: "", a: "First line." }, { v: "THE END IS NEAR.", a: "Third line." }, { v: "(laughs)", a: "Fifth line." },
    { v: "", a: "Sixth line." }, { v: "", a: "Seventh line." }
  ]);
});

test("the breakdown's heads, old and new, are never read as a scene", async () => {
  for (const head of [["Category", "Item", "Status", "Assigned to", "Mentions", "Scenes", "Notes"], ["Item", "Status", "Scenes", "Assigned to", "Notes"]].flatMap(head => [head, head.map(word => word === "Scenes" ? "Beats" : word)])) {
    const body = table(null, [["Visual", "Audio"], ["Shot", "Line."]]) + table(null, [head, head.map((h) => h + " value")]);
    assert.deepEqual(plainRows((await docxToRows(asFile(foreignDocx(body)))).rows), [{ v: "Shot", a: "Line." }], head.join("|"));
  }
});
