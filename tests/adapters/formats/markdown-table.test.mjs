import "../../../src/test/_dom.mjs";
import "../../../src/test/_preferences-started.mjs";
import "../../../src/test/_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../../../src/bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { mountProductionTagsFeature as initTags } from "../../../src/bootstrap/wiring/production-tags.ts";
import { detectTwoColumnFormat, parseImportRows } from "../../../src/adapters/formats/import-text.ts";
import { parseMarkdownTable } from "../../../src/adapters/formats/markdown-table.ts";
import { signStackedMarkdown, signedAsStackedCommonMark, signedAsTableCommonMark } from "../../../src/adapters/formats/stacked-markdown.ts";
import { cellOf, sanitizeHtml } from "../../../src/bootstrap/richtext.ts";
import { normalizeImportedRows } from "../../../src/adapters/formats/import-rows.ts";
import { escapeCommonMark, toCommonMark } from "../../../src/core/text/projections.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { seeded, seededStackedRows } from "./fixtures/stacked-cells.mjs";
import { NEAR_MISSES, NEAR_MISS_BASE, nearMissPastes, oneCharacterEdits, readingDigest } from "./fixtures/stacked-edits.mjs";
import { exportMetaLine, toMarkdownDoc, toMarkdownTableDoc } from "../../../src/adapters/formats/export-text.ts";
import { LONG_DEMO } from "../../../src/starters/index.ts";
import { exportDocumentOf } from "../../../src/bootstrap/wiring/export-capture.ts";
import { exportFacts } from "../../../src/adapters/formats/export-kit.ts";
import { loadTestDocument } from "../../../src/test/_document.mjs";

initTags();

const cells = (rows) => rows.map((r) => [r.visualText, r.audioText]);
const stackedMd = (html) => toCommonMark(escapeCommonMark(cellOf(html)));

test("stacked imports distinguish scene headers from legacy Scene and current Beat rows", () => {
  for (const word of ["Scene", "Beat"]) {
    const text = `# Video\n\n_2 ${word.toLowerCase()}s · 0:02 running time_\n\n## Scene B · 0:02\n\n### ${word} B.1 · 00:00\n\n**Filmed** · Read 0:01\n\n*Visual —* Wide\n\nHello\n\n---\n\n### ${word} B.2 · 00:01\n\n_(blank ${word.toLowerCase()})_\n`;
    assert.equal(detectTwoColumnFormat(text), "stacked");
    assert.deepEqual(cells(parseImportRows(text, "twocolumn")), [["Wide", "Hello"], ["", ""]]);
  }
});

test("a plain two-column table, header and separator both consumed", () => {
  const out = parseMarkdownTable([
    "| Visual | Audio |",
    "| --- | --- |",
    "| wide shot | Hello there. |",
    "| cutaway | And then this. |"
  ].join("\n"));
  assert.deepEqual(cells(out), [["wide shot", "Hello there."], ["cutaway", "And then this."]]);
  assert.deepEqual(out.map((r) => r.statusText), ["", ""]);
});

test("no header at all: the first two columns are Visual and Audio", () => {
  const out = parseMarkdownTable("| a | b |\n| c | d |");
  assert.deepEqual(cells(out), [["a", "b"], ["c", "d"]]);
});

test("the header names the columns, wherever they sit", () => {
  const out = parseMarkdownTable([
    "| # | Narration | Screen | Status |",
    "| --- | --- | --- | --- |",
    "| 01 | Hello. | wide shot | shot |"
  ].join("\n"));
  assert.deepEqual(cells(out), [["wide shot", "Hello."]]);
  assert.equal(out[0].statusText, "shot");
});

test("a header naming only one column never points both fields at it", () => {
  const audioFirst = parseMarkdownTable("| Audio | Notes |\n| --- | --- |\n| Hello. | wide shot |");
  assert.deepEqual(cells(audioFirst), [["wide shot", "Hello."]]);

  const audioSecond = parseMarkdownTable("| Notes | Audio |\n| --- | --- |\n| wide shot | Hello. |");
  assert.deepEqual(cells(audioSecond), [["wide shot", "Hello."]]);

  const visualOnly = parseMarkdownTable("| Notes | Visual |\n| --- | --- |\n| Hello. | wide shot |");
  assert.deepEqual(cells(visualOnly), [["wide shot", "Hello."]]);
});

test("an escaped pipe stays inside its cell", () => {
  const out = parseMarkdownTable([
    "| Visual | Audio | Status |",
    "| --- | --- | --- |",
    "| a \\| b | c \\| d | shot |"
  ].join("\n"));
  assert.deepEqual(cells(out), [["a | b", "c | d"]]);
  assert.equal(out[0].statusText, "shot");
});

test("the Cast and Music/SFX wrap symbols in an imported table stay plain text in their cells", () => {
  const text = ["| Visual | Audio |", "| --- | --- |", "| \\|rain\\| on ^Maya^ | a \\| b ^ c |"].join("\n");
  assert.equal(detectTwoColumnFormat(text), "table");
  const out = parseImportRows(text, "twocolumn");
  assert.deepEqual(cells(out), [["|rain| on ^Maya^", "a | b ^ c"]]);
  assert.ok(!out.some((r) => /tag-anchor/.test(r.visualText + r.audioText)));
});

test("cells holding | and ^ read back from both Markdown exports as the same text", () => {
  loadTestDocument(migrateRows({ schema: 2, title: "Pipes", rows: [{ id: "r1", visualText: "|rain| on ^Maya^", audioText: "a | b ^ c", status: "todo" }] }));
  const doc = exportDocumentOf(currentDocument());
  for (const md of [toMarkdownTableDoc(doc, { export: true }), toMarkdownTableDoc(doc)]) {
    assert.deepEqual(cells(parseImportRows(md, "twocolumn")), [["|rain| on ^Maya^", "a | b ^ c"]], md);
  }
});

test("a separator row is never data, however it is written", () => {
  const out = parseMarkdownTable([
    "| Visual | Audio |",
    "|:---|---:|",
    "| a | b |",
    "| :--: | :--: |",
    "| c | d |"
  ].join("\n"));
  assert.deepEqual(cells(out), [["a", "b"], ["c", "d"]]);
});

test("a pipe in the title is ignored by both Markdown table layouts", () => {
  const rows = [{ id: "r1", visualText: "Wide shot", audioText: "Hello.", status: "ready" }];
  for (const title of ["Episode 4 | Coffee review", "| Coffee review", "Episode 4 | Visual | Audio"]) {
    const doc = exportDocumentOf(migrateRows({ title, rows }));
    for (const md of [toMarkdownTableDoc(doc, { export: true }), toMarkdownTableDoc(doc)]) {
      assert.deepEqual(cells(parseImportRows(md, "twocolumn")), [["Wide shot", "Hello."]], md);
    }
  }
});

test("lines with no pipe in them are ignored", () => {
  const out = parseMarkdownTable([
    "# A heading",
    "",
    "Some prose about the script.",
    "| Visual | Audio |",
    "| --- | --- |",
    "| a | b |"
  ].join("\n"));
  assert.deepEqual(cells(out), [["a", "b"]]);
});

test("a scene with nothing typed in it is dropped by default and kept with keepEmpty", () => {
  const md = [
    "| # | Visual | Audio | Status |",
    "| --- | --- | --- | --- |",
    "| 01 | a | b | todo |",
    "| 02 |  |  | todo |",
    "| 03 | c | d | todo |"
  ].join("\n");
  assert.deepEqual(cells(parseMarkdownTable(md)), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(cells(parseMarkdownTable(md, { keepEmpty: true })),
    [["a", "b"], ["", ""], ["c", "d"]]);
});

test("a row with nothing in ANY column reads as a separator, keepEmpty or not", () => {
  const md = "| Visual | Audio |\n| --- | --- |\n| a | b |\n|  |  |\n| c | d |";
  assert.deepEqual(cells(parseMarkdownTable(md, { keepEmpty: true })), [["a", "b"], ["c", "d"]]);
});

test("a row with only one of the two cells filled is always kept", () => {
  assert.deepEqual(cells(parseMarkdownTable("| Visual | Audio |\n| --- | --- |\n| a |  |\n|  | d |")),
    [["a", ""], ["", "d"]]);
});

test("CRLF and untrimmed cells", () => {
  const out = parseMarkdownTable("| Visual | Audio |\r\n| --- | --- |\r\n|   a   |   b   |\r\n");
  assert.deepEqual(cells(out), [["a", "b"]]);
});

test("nothing table-shaped at all gives an empty list, never a throw", () => {
  assert.deepEqual(parseMarkdownTable(""), []);
  assert.deepEqual(parseMarkdownTable("just some prose\nwith no pipes"), []);
  assert.deepEqual(parseMarkdownTable("| Visual | Audio |\n| --- | --- |"), []);
});

test("a short row does not read a neighbour's column", () => {
  const out = parseMarkdownTable("| Visual | Audio | Status |\n| --- | --- | --- |\n| a |");
  assert.deepEqual(cells(out), [["a", ""]]);
  assert.equal(out[0].statusText, "");
});

test("a Two columns export reads back as its scenes only, not its breakdown or comments", () => {
  const tag = (cat, name) =>
    `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
  loadTestDocument(migrateRows({
    schema: 2, title: "Two col",
    rows: [
      { id: "r1", visualText: "Wide " + tag("vfx", "explosion"), audioText: "Hello there.", status: "todo" },
      { id: "r2", visualText: "Close on the " + tag("prop", "mug"), audioText: "Coffee time.", status: "todo" }
    ],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", author: "Ann", body: "a | b | c",
      createdAt: "2026-09-01T10:00:00Z", replies: [] }]
  }));
  const md = toMarkdownTableDoc(exportDocumentOf(currentDocument()));
  assert.match(md, /## Production breakdown/);
  assert.match(md, /## Comments/);
  const expected = [["Wide explosion", "Hello there."], ["Close on the mug", "Coffee time."]];
  assert.deepEqual(cells(parseMarkdownTable(md)), expected);
  assert.equal(detectTwoColumnFormat(md), "table");
  assert.deepEqual(cells(parseImportRows(md, "twocolumn")), expected);
});

test("someone else's table keeps what follows its own Comments heading", () => {
  const md = "| Visual | Audio |\n| --- | --- |\n| a | b |\n\n## Comments\n\n| c | d |";
  assert.deepEqual(cells(parseMarkdownTable(md)), [["a", "b"], ["c", "d"]]);
});

test("the stacked Markdown export of the long demo reads back as its 30 scenes", () => {
  loadTestDocument(migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state))));
  const orig = currentDocument().rows;
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.match(md, /## Production breakdown/);
  assert.match(md, /## Comments/);
  assert.equal(detectTwoColumnFormat(md), "stacked");
  const out = parseImportRows(md, "twocolumn");
  assert.equal(out.length, 30);
  out.forEach((r, i) => {
    assert.equal(r.visualText, stackedMd(orig[i].visualText), "scene " + (i + 1) + " Visual");
    assert.equal(r.audioText, stackedMd(orig[i].audioText), "scene " + (i + 1) + " Audio");
  });
});

test("a stacked export's blank scene, video link and multi-line cells", () => {
  loadTestDocument(migrateRows({
    schema: 2, title: "Stack",
    rows: [
      { id: "r1", visualText: "Wide<br>then close", audioText: "Hello <strong>there</strong>.<br><br>Second para.", status: "todo",
        imageLinks: ["https://www.youtube.com/watch?v=aqz-KE-bpKQ"] },
      { id: "r2", visualText: "", audioText: "", status: "todo" },
      { id: "r3", visualText: "", audioText: "Just audio.", status: "todo" }
    ]
  }));
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.deepEqual(cells(parseImportRows(md, "twocolumn")), [
    ["Wide\nthen close", "Hello **there**.\n\nSecond para."],
    ["", ""],
    ["", "Just audio."]
  ]);
});

test("Markdown that only looks like the stacked export reads as it always did", () => {
  assert.equal(detectTwoColumnFormat("# Notes\n\nSome intro.\n\n### Beat 01\n\nWords."), null);
  assert.equal(detectTwoColumnFormat("### Beat 01\n\nWords.\n\n### Beat 02\n\nMore."), null);
});

const demo = () => { loadTestDocument(migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state)))); return currentDocument(); };

test("the stacked export of the long demo: meta line, scene headings, status and read time", () => {
  demo();
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  const lines = md.split("\n");
  assert.equal(lines[0], "# " + LONG_DEMO.state.title);
  const meta = "_" + exportMetaLine(exportFacts(exportDocumentOf(currentDocument())));
  assert.ok(lines[2].startsWith(meta + "<!-- CommonMark sha256:"), lines[2]);
  assert.match(lines[2], /^_30 beats · 9:44 running time · Target 9:00 · 0:44 over · 13 of 30 filmed · .*2026<!-- CommonMark sha256:[0-9a-f]{64} -->_$/);
  assert.ok(md.includes("### Beat A.1 · 00:00\n\n**Filmed** · Read 0:10\n\n*Visual —* Cold open"));
  assert.ok(md.includes("### Beat A.4 · 01:03\n\n**Filmed** · Read 0:37\n"));
  assert.ok(md.includes("### Beat A.10 · 02:48\n\n**Ready** · Read 0:38\n"));
  assert.ok(md.includes("### Beat A.13 · 03:43\n\n**To do** · Read 0:45\n"));
  assert.ok(md.includes("### Beat A.2 · 00:10\n\n**Filmed** · Read 0:06, set by hand\n"));
  assert.equal((md.match(/, set by hand$/gm) || []).length, 2);
  assert.ok(!/\bRow\b/.test(md), "the app says Scene");
  assert.ok(md.includes("*Visual —* Close-up: the back door open, crumbling foam in the channels.  \n" +
    "Lower third: “Problem 1 — light seals”  \nB-roll: fingertip pushing on the sticky old foam\n\nFirst problem."));
});

test("the stacked export numbers each open thread after its words, and a resolved one not at all", () => {
  demo();
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.ok(md.includes("really, really don't.<sup>1</sup> This one"), "scene 03");
  assert.ok(md.includes("Buy two.<sup>2</sup>\n"), "scene 18");
  assert.ok(md.includes("nothing left to show you.<sup>3</sup>\n"), "scene 24");
  assert.equal((md.match(/<sup>\d+<\/sup>/g) || []).length, 3, "scene 09's resolved thread has none");
  assert.ok(md.includes("gummy in the escapement.\n"));
  const tail = md.slice(md.indexOf("## Comments"));
  assert.ok(tail.includes("**1 · Beat A.3 · Audio** — Jo (editor)"));
  assert.ok(tail.includes("**2 · Beat A.18 · Audio** _(assigned to Jo (editor))_ — Sam"));
  assert.ok(tail.includes("**3 · Beat A.24 · Audio** — Jo (editor)"));
  assert.ok(tail.includes("**Beat A.9 · Audio** _(resolved by Sam)_ — Jo (editor)"));
  assert.ok(tail.indexOf("**1 · ") < tail.indexOf("**Beat A.9") && tail.indexOf("**Beat A.9") < tail.indexOf("**2 · "), "script order");
  assert.ok(tail.includes("> ↳ **Sam** · "));
});

test("the export tail: the breakdown by category, the b-roll shot list as task lists, then the comments", () => {
  demo();
  for (const md of [toMarkdownDoc(exportDocumentOf(currentDocument())), toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true })]) {
    const at = (s) => md.indexOf(s);
    assert.ok(at("## Production breakdown") < at("## B-roll shot list") && at("## B-roll shot list") < at("## Comments"));
    const bd = md.slice(at("## Production breakdown"), at("## B-roll shot list"));
    assert.deepEqual(bd.match(/^### .*$/gm), [
      "### Props & set dressing (6)", "### Locations & shots (4)", "### Cast & wardrobe (2)",
      "### VFX & graphics (13)", "### Music & SFX (10)", "### Gear (3)"
    ]);
    assert.equal((bd.match(/^\| Item \| Status \| Beats \| Assigned to \| Notes \|$/gm) || []).length, 6);
    assert.ok(bd.includes("| Pentax K1000 | Have it | A.1, A.28 | Sam | The $40 flea-market body. Keep the lens cap on between setups. |"));
    assert.ok(bd.includes("| toothpick | Have it | A.5, A.7 | — |  |"), "nobody assigned: a dash, as the panel shows it");
    assert.ok(bd.includes("| gimbal | Returned | A.16 | — | Borrowed for the shop day. |"));
    assert.ok(!/\| Prop \|/.test(bd), "the category is the heading, not a column");
    const br = md.slice(at("## B-roll shot list"), at("## Comments"));
    assert.ok(br.includes("_3 of 9 filmed · 1 flagged_"));
    assert.ok(br.includes("**Beat A.4** · 01:03 · 1/1 filmed\n\n- [x] A.4.1 fingertip pushing on the sticky old foam\n"));
    assert.ok(br.includes("- [x] A.6.1 the toothpick lifting a long strand of goo — **Flagged** · Note: "));
    assert.ok(br.includes("**Beat A.22** · 06:43 · 0/1 filmed\n\n- [ ] A.22.1 feet on the gravel path, low angle — Riverside park\n"));
    assert.equal((br.match(/^- \[[ x]\] /gm) || []).length, 9);
    assert.equal((br.match(/^- \[x\] /gm) || []).length, 3);
    assert.ok(!/FLAGGED/.test(br));
  }
});

test("the new stacked export reads back as exactly its scenes, and nothing round them", () => {
  const s = demo();
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.equal(detectTwoColumnFormat(md), "stacked");
  const out = parseImportRows(md, "twocolumn");
  assert.equal(out.length, 30);
  out.forEach((r, i) => {
    assert.equal(r.visualText, stackedMd(s.rows[i].visualText), "scene " + (i + 1) + " Visual");
    assert.equal(r.audioText, stackedMd(s.rows[i].audioText), "scene " + (i + 1) + " Audio");
    assert.ok(!/<sup>|· Read |^\*\*Shot\*\*/.test(r.visualText + r.audioText));
  });
});

test("a thread's marker sits outside a mark that ends with it, inside one that goes on, before a space", () => {
  const cmt = (id, inner) => '<span class="cmt-anchor" data-cmt="' + id + '">' + inner + "</span>";
  const doc = migrateRows({
    schema: 2, title: "Markers",
    rows: [
      { id: "r0", visualText: "", status: "todo",
        audioText: "<strong>" + cmt("a", "Bold words") + " run on</strong> and " + cmt("b", "<em>end here</em>") + ". Then " + cmt("c", "trailing ") + "space." },
      { id: "r1", visualText: "Look " + cmt("d", "one " + cmt("e", "two")) + " [1] stays", audioText: "Say (1) and " + cmt("f", "gone") + " too.", status: "todo" }
    ],
    comments: ["a", "b", "c", "d", "e", "f"].map((id) => ({
      id, rowId: id < "d" ? "r0" : "r1", field: id === "d" || id === "e" ? "visualText" : "audioText",
      author: "Ann", body: id, resolved: id === "f", createdAt: "2026-09-01T10:00:00Z", replies: []
    }))
  });
  loadTestDocument(doc);
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.ok(md.includes("**Bold words<sup>1</sup> run on** and *end here*<sup>2</sup>. Then trailing<sup>3</sup> space."), md);
  assert.ok(md.includes("*Visual —* Look one two<sup>4</sup><sup>5</sup> [1] stays"), md);
  assert.ok(md.includes("Say (1) and gone too."), "resolved: no marker");
  const out = parseImportRows(md, "twocolumn");
  assert.deepEqual(out.map((r) => [r.visualText, r.audioText]),
    doc.rows.map((r) => [stackedMd(r.visualText), stackedMd(r.audioText)]));
  assert.equal(out[1].visualText, "Look one two [1] stays");
});

test("a stacked export written before #169's look still reads back as its scenes", () => {
  const old = [
    "# Old one", "",
    "_3 beats · est. 0:12 running time_", "",
    "### Beat 01", "",
    "▶ [youtube.com/watch?v=aqz-KE-bpKQ](https://www.youtube.com/watch?v=aqz-KE-bpKQ)", "",
    "*Visual —* Wide on the **kettle**.", "B-roll: steam rising", "",
    "Hello there. *(beat)* Welcome back.", "", "---", "",
    "### Beat 02", "", "_(blank scene)_", "", "---", "",
    "### Beat 03", "", "Just audio.", "", "---", "",
    "## Production breakdown", "",
    "| Category | Item | Status | Assigned to | Mentions | Scenes | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| Prop | kettle | Needed |  | 1 | 01 |  |", "",
    "## Comments", "",
    "**Row 01 · Audio** — Ann · Sep 1, 2026, 10:00 AM", "", "> Hello there.", "", "Nice.", "", "---", ""
  ].join("\n");
  assert.equal(detectTwoColumnFormat(old), "stacked");
  assert.deepEqual(cells(parseImportRows(old, "twocolumn")), [
    ["Wide on the **kettle**.\nB-roll: steam rising", "Hello there. *(beat)* Welcome back."],
    ["", ""],
    ["", "Just audio."]
  ]);
});

const DIR = (inner) => `<span class="stage-dir">${inner}</span>`;

const reopened = (rows) => {
  const doc = migrateRows({ schema: 2, title: "Reopened", rows: rows.map((r, i) => ({ id: "r" + i, visualText: "", status: "todo", ...r })) });
  loadTestDocument(doc);
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  return { doc, md, rows: normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml) };
};

const withCueItalics = (html) => {
  const runs = cellOf(html);
  if (!runs.some((r) => r.marks.cue)) return html;
  return toHtml(normalizeCell(runs.map((r) => (r.marks.cue ? { ...r, marks: { ...r.marks, i: true } } : r))));
};
const writtenCells = (rows) => rows.map((r) => [r.visualText, withCueItalics(r.audioText)]);

test("a stacked export reopens typed Markdown characters as the text that was typed", () => {
  const typed = ["*stars*", "~~gone~~", "**two**", "a_b_c", "C:\\path\\*", "`tick`", "[x](https://e.x/)", "<u>x</u>", "&amp;", "((aside))"];
  const { doc, rows } = reopened(typed.map((t) => ({
    visualText: "See " + t.replace(/&/g, "&amp;").replace(/</g, "&lt;"),
    audioText: "Say <strong>" + t.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</strong> end"
  })));
  assert.deepEqual(cells(rows), cells(doc.rows));
});

test("stacked exports keep label-shaped dialogue in Audio", () => {
  const { doc, rows } = reopened([
    { audioText: "<em>Visual —</em> the title is on the wall." },
    { audioText: "<em>Visual —</em>" },
    { visualText: "<em>Visual —</em> a caption", audioText: "<em>Visual —</em> spoken" },
    { audioText: "<em>Audio —</em> spoken<br>### Beat 8 · 00:20<br>## Scene 1 · 0:10" },
    { audioText: "▶ [Cutaway](https://example.com/clip)<br>## B-roll shot list" },
    { audioText: "![visual for beat 1](images/beat-1.png)" },
    { audioText: "<strong>To do</strong> · Read 0:01" },
    { audioText: "<em>(blank beat)</em>" }
  ]);
  assert.deepEqual(cells(rows), cells(doc.rows));
});

test("a stacked export reopens a link whose label ends in a backslash", () => {
  const { doc, md, rows } = reopened([{ audioText: 'Open <a href="https://e.x/">C:\\</a> now' }]);
  assert.ok(md.includes("[C:\\\\](https://e.x/)"), md);
  assert.deepEqual(cells(rows), cells(doc.rows));
});

test("a stacked export reopens bold inside link-shaped text as bold, not as visible stars", () => {
  const { doc, rows } = reopened([{ visualText: "[draft](<strong>today</strong>)", audioText: "Read [draft](<strong>today</strong>) and [x](<em>y</em>)" }]);
  assert.deepEqual(cells(rows), cells(doc.rows));
  assert.ok(!rows[0].audioText.includes("**"));
});

test("a stacked export reopens multiline and long stage directions as directions", () => {
  const long = Array.from({ length: 50 }, (_, i) => "beat" + i).join(" ");
  const { doc, md, rows } = reopened([
    { audioText: "Before " + DIR("first line<br>second line") + " after" },
    { audioText: DIR(long) + " then " + DIR("hold (quietly) <strong>now</strong>") },
    { audioText: DIR("(already bracketed)") + " and <em>(aside)</em> " + DIR("a\\") }
  ]);
  assert.ok(long.length > 200);
  assert.ok(md.includes("Before ((first line  \nsecond line)) after"), md);
  assert.deepEqual(cells(rows), cells(doc.rows));
});

test("a stacked export reopens a stage direction that starts a line as a direction, never as a sound cue", () => {
  const CUE = (inner) => `<span class="audio-cue">${inner}</span>`;
  const { doc, md, rows } = reopened([
    { audioText: DIR("SFX: tap") + " Hello audience." },
    { audioText: "Before<br>" + DIR("Music: low") + " Hello again.<br>" + CUE("SFX: boom") + "<br>after" }
  ]);
  assert.ok(md.includes("((SFX: tap)) Hello audience."), md);
  assert.ok(!rows[0].audioText.includes("audio-cue"), rows[0].audioText);
  assert.deepEqual(cells(rows), writtenCells(doc.rows));
});

const OLD_MARKER = "<!-- CommonMark -->";
const SIGNED_MARKER_RE = /<!-- CommonMark sha256:[0-9a-f]{64} -->/;
const signed = (md) => {
  const lines = md.split("\n");
  return signStackedMarkdown(lines, lines.findIndex((l) => l.startsWith("_")));
};
const readCells = (md) => cells(normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml));
const readByMain = (md) => {
  const parsed = parseImportRows(md, "twocolumn");
  return parsed.every((r) => !("commonMark" in r));
};

test("a stacked export's sound-cue lines reopen with the italics main's reader gives them", () => {
  const md = signed("# Cues\n\n_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_\n\n## A · 0:01\n\n### Beat A.1 · 00:00\n\n" +
    "**To do** · Read 0:01\n\n*SFX: boom*  \nSFX: *boom*  \nMusic: low\n\n---\n");
  assert.ok(parseImportRows(md, "twocolumn")[0].commonMark);
  const read = readCells(md);
  assert.deepEqual(read, readCells(md.replace(SIGNED_MARKER_RE, "")));
  assert.equal((read[0][1].match(/<em>/g) || []).length, 2, read[0][1]);
});

test("a stacked export reopens seeded cells of Markdown's own characters, links and directions as the same cells", () => {
  for (const seed of [1889, 1902, 7]) {
    const doc = migrateRows({ schema: 2, title: "Seeded", rows: seededStackedRows(seed, 250) });
    loadTestDocument(doc);
    const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
    const rows = normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml);
    assert.equal(rows.length, doc.rows.length);
    rows.forEach((r, i) => {
      assert.equal(r.visualText, doc.rows[i].visualText, "seed " + seed + " row " + i + " Visual");
      assert.equal(r.audioText, withCueItalics(doc.rows[i].audioText), "seed " + seed + " row " + i + " Audio");
    });
  }
});

test("a stacked export written before CommonMark escapes reopens exactly as it did then", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/stacked-markdown-main.json", import.meta.url), "utf8"));
  assert.ok(!fixture.markdown.includes("<!-- CommonMark"));
  const rows = normalizeImportedRows(parseImportRows(fixture.markdown, "twocolumn"), sanitizeHtml);
  assert.equal(rows.length, fixture.count);
  assert.deepEqual(cells(rows), fixture.read);
  const md = "# Old\n\n_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_\n\n### Beat A.1 · 00:00\n\n**To do** · Read 0:01\n\n" +
    "*Visual —* C:\\props\\_camera\n\nOpen [C:\\](https://e.x/) and *(beat)*\n\n---\n";
  assert.deepEqual(cells(normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml)), [[
    "C:\\props\\_camera", 'Open <a href="https://e.x/" target="_blank" rel="noopener">C:\\</a> and <em>(beat)</em>'
  ]]);
  const meta = "_1 beat · 0:01 running time · " + OLD_MARKER + "_";
  const beat = "### Beat 1 · 00:00\n\n**To do** · Read 0:01\n\nSay C:\\! and *(beat)*\n\n---\n";
  const lookalikes = [
    "# Pasted\n\n" + meta + "\n\n### Beat 01\n\nSay C:\\! and *(beat)*\n",
    "# Pasted\n" + meta + "\n\n" + beat,
    "# Pasted\n\n" + meta + "\n" + beat,
    "# Pasted\n\n\n" + meta + "\n\n" + beat,
    "# Pasted\n\n  " + meta + "\n\n" + beat,
    "# Pasted\n\n_1 beat · 0:01 running time_\n\n" + meta + "\n\n" + beat,
    "# Pasted\n\n" + meta.replace("_1 beat", "_1 scene") + "\n\n### Scene 1 · 00:00\n\nSay C:\\! and *(beat)*\n",
    "# Pasted\n\n" + meta + "\n\n## A · 0:01\n\n### Scene 1 · 00:00\n\nSay C:\\! and *(beat)*\n"
  ];
  lookalikes.forEach((paste) => {
    const read = readCells(paste);
    assert.ok(readByMain(paste), paste);
    assert.deepEqual(read, readCells(paste.replace(OLD_MARKER, "")), paste);
    assert.ok(read.length === 1 && read[0][1].includes("C:\\!"), paste + "\n" + JSON.stringify(read));
  });
});

test("every stacked export the writer makes is read by the CommonMark reader", () => {
  const row = (id, extra) => ({ id, visualText: "Wide", audioText: "Say C:\\! and *stars*", status: "todo", ...extra });
  const docs = [
    { schema: 2, title: "", rows: [row("r0")] },
    { schema: 2, title: "Plain", rows: [row("r0", { status: "shot" }), row("r1")] },
    { schema: 2, title: "# Hash *title* \\ here", targetSeconds: 30, rows: [row("r0", { lengthSeconds: 30 })] },
    { schema: 2, title: "Over", targetSeconds: 20, rows: [row("r0", { lengthSeconds: 3725 }), row("r1")] },
    { schema: 2, title: "Under", targetSeconds: 600, rows: [row("r0"), row("r1", { status: "ready" })] },
    { schema: 2, title: "Sections", rows: [row("r0"), row("r1"), row("r2")],
      sections: [{ id: "h1", name: "Cold *open* \\ [1] · now", firstSceneId: "r0" }, { id: "h2", name: "Two", firstSceneId: "r2" }] },
    { schema: 2, title: "Late section", rows: [row("r0"), row("r1")], sections: [{ id: "h1", name: "Later", firstSceneId: "r1" }] },
    { schema: 2, title: "Over a day", targetSeconds: 600, rows: [row("r0", { lengthSeconds: 43201 }), row("r1", { lengthSeconds: 43200 })] }
  ];
  const outputs = docs.map((d) => { loadTestDocument(migrateRows(d)); return exportDocumentOf(currentDocument()); })
    .flatMap((doc) => [toMarkdownDoc(doc), toMarkdownDoc(doc, { beats: 1 })]);
  demo();
  const demoExport = toMarkdownDoc(exportDocumentOf(currentDocument()));
  outputs.forEach((md) => {
    const rows = parseImportRows(md, "twocolumn");
    assert.ok(rows.length > 0 && rows.every((r) => r.commonMark === true), md);
    assert.match(md.split("\n")[2], /<!-- CommonMark sha256:[0-9a-f]{64} -->_$/);
    assert.deepEqual(readCells(md), rows.map(() => ["Wide", "Say C:\\! and *stars*"]), md);
  });
  assert.ok(parseImportRows(demoExport, "twocolumn").every((r) => r.commonMark === true));
  assert.ok(outputs.some((md) => md.startsWith("# Untitled Script\n")), "no title");
  assert.ok(outputs.some((md) => md.includes(" · on target · ")) && outputs.some((md) => /\d:\d\d:\d\d running time/.test(md)));
  const overADay = outputs.find((md) => md.includes("24:00:01 running time · Target 10:00 · 23:50:01 over · 0 of 2 filmed"));
  assert.ok(overADay && overADay.includes("\n## A · 24:00:01\n"), overADay);
});

test("a stacked export copied with CRLF line endings, or without its last line break, still opens with the CommonMark reader", () => {
  const { doc, md } = reopened([{ visualText: "Wide C:\\x", audioText: "Say C:\\! and *stars*<br>" + DIR("beat") + " on" }, { audioText: "Two" }]);
  const variants = [md.replace(/\n/g, "\r\n"), md.replace(/\n/g, "\r"), md.trimEnd(), "\n\n" + md + "\n\n", md.replace(/\n/g, "\r\n").trimEnd() + "\r\n\r\n"];
  variants.forEach((text) => {
    assert.ok(parseImportRows(text, "twocolumn").every((r) => r.commonMark === true), JSON.stringify(text.slice(0, 120)));
    assert.deepEqual(readCells(text), cells(doc.rows));
  });
});

test("any one-character edit to a stacked export, with its marker kept, reads exactly as main reads the edited file", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/stacked-markdown-edits-main.json", import.meta.url), "utf8"));
  assert.ok(parseImportRows(fixture.markdown, "twocolumn").every((r) => r.commonMark === true), "the unedited export is the writer's");
  assert.deepEqual(readCells(fixture.markdown)[0][1].includes("Say C:\\! and *stars*"), true);
  const edits = oneCharacterEdits(fixture.markdown, fixture.seed);
  assert.equal(edits.length, fixture.read.length);
  const marker = SIGNED_MARKER_RE.exec(fixture.markdown)[0];
  assert.ok(edits.length >= fixture.markdown.length - marker.length - 4, "an edit at every position outside the marker, but white space at the ends");
  edits.forEach((e, i) => {
    const where = e.kind + " " + JSON.stringify(e.ch) + " at " + e.at;
    assert.ok(e.text.includes(marker), where);
    assert.ok(readByMain(e.text), where);
    assert.equal(readingDigest(readCells(e.text)), fixture.read[i], where);
  });
  assert.equal(new Set(edits.map((e) => e.kind)).size, 3);
});

test("a paste that differs from the writer's output anywhere, its marker kept, reads exactly as main's reader reads it", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/stacked-markdown-edits-main.json", import.meta.url), "utf8"));
  const written = fixture.nearMissBase;
  const read = readCells;
  assert.equal(written, signed(NEAR_MISS_BASE));
  assert.ok(parseImportRows(written, "twocolumn")[0].commonMark, "the control is the writer's own shape");
  assert.deepEqual(read(written), [["", "Say C:! and <em>(beat)</em>"]]);
  assert.ok(readByMain(written.replace(SIGNED_MARKER_RE, OLD_MARKER)), "the unsigned marker");
  assert.ok(readByMain(written.replace(/sha256:[0-9a-f]/, "sha256:" + (written.match(/sha256:([0-9a-f])/)[1] === "0" ? "1" : "0"))), "a wrong checksum");
  const pastes = nearMissPastes(written);
  assert.equal(pastes.length, fixture.nearMissRead.length);
  pastes.forEach((paste, i) => {
    assert.notEqual(paste, written, NEAR_MISSES[i][0]);
    assert.ok(readByMain(paste), paste);
    assert.equal(readingDigest(read(paste)), fixture.nearMissRead[i], paste);
    assert.ok(read(paste).some((r) => r.join("\n").includes("C:\\!")), paste + "\n" + JSON.stringify(read(paste)));
  });
});

const TABLE_LINE = "| # | Visual | Audio | Status |";
const noteOn = (rowId) => ({ id: "c-" + rowId, rowId, field: "visualText", author: "Ann", body: "note", resolved: false, createdAt: "2026-09-01T10:00:00Z", replies: [] });
const exported = (rows, comments) => {
  const doc = migrateRows({ schema: 2, title: "Lines", rows: rows.map((r, i) => ({ id: "r" + i, visualText: "", status: "todo", ...r })), comments });
  loadTestDocument(doc);
  return { doc, md: toMarkdownDoc(exportDocumentOf(currentDocument())) };
};

test("an untouched stacked export with a comments tail and a table-like line in a beat reopens without extra backslashes", () => {
  const { doc, md } = exported([{ visualText: "Wide", audioText: "Say C:\\!<br>" + TABLE_LINE }], [noteOn("r0")]);
  assert.ok(md.includes("\n## Comments\n") && md.includes("\n" + TABLE_LINE + "\n"), md);
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true));
  const read = readCells(md);
  assert.deepEqual(read, cells(doc.rows));
  assert.ok(read[0][1].startsWith("Say C:\\!<br>"), read[0][1]);
});

test("a stacked export with a table-like line in a beat and a comments section added by hand reads as main reads it", () => {
  const { md } = exported([{ visualText: "Wide", audioText: "Say C:\\!<br>" + TABLE_LINE }], []);
  assert.ok(!md.includes("## Comments") && parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  const edited = md + "\n## Comments\n\nAdded by hand\n";
  assert.ok(readByMain(edited), edited);
  assert.deepEqual(readCells(edited), readCells(edited.replace(SIGNED_MARKER_RE, "")));
});

test("a stacked export whose beats hold table-like, tail-heading and rule lines reopens exactly", () => {
  const rows = [
    { visualText: "Wide<br>" + TABLE_LINE + "<br>| --- | --- | --- | --- |", audioText: "## Comments<br>Say C:\\!<br>---" },
    { visualText: "---", audioText: "Intro<br><br>## Production breakdown<br><br>| # | Start | Status | Visual | Audio | Read |<br><br>---<br><br>end" },
    { audioText: "## B-roll shot list" },
    { visualText: "## Comments", audioText: "---<br>## Comments" }
  ];
  for (const comments of [[], [noteOn("r0"), noteOn("r3")]]) {
    const { doc, md } = exported(rows, comments);
    assert.equal(md.includes("\n## Comments\n\n**"), comments.length > 0, md);
    assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
    assert.deepEqual(readCells(md), cells(doc.rows), md);
  }
});

const exportOf = (title, rows, comments = [], sections, more = {}) => {
  const doc = migrateRows({ schema: 2, title, rows: rows.map((r, i) => ({ id: "r" + i, visualText: "", status: "todo", ...r })), comments, sections, ...more });
  loadTestDocument(doc);
  const captured = exportDocumentOf(currentDocument());
  return { doc, md: toMarkdownDoc(captured), preview: toMarkdownDoc(captured, { beats: 1 }) };
};

test("a stacked export of a script whose title is only spaces, or runs over lines, reopens through the CommonMark reader", () => {
  for (const [title, line] of [["   ", "# Untitled Script"], ["\n\t", "# Untitled Script"], ["One\nTwo  \n", "# One Two"]]) {
    const { doc, md } = exportOf(title, [{ audioText: "Say C:\\!" }]);
    assert.equal(md.split("\n")[0], line, JSON.stringify(title));
    assert.ok(signedAsStackedCommonMark(md) && parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
    assert.deepEqual(readCells(md), cells(doc.rows), md);
    assert.deepEqual(readCells(md), [["", "Say C:\\!"]]);
  }
});

test("a beat holding a rule paragraph followed by a tail heading paragraph keeps the whole script", () => {
  const rows = [
    { audioText: "Before<br><br>---<br><br>## Comments<br><br>after" },
    { visualText: "Wide<br>---", audioText: "## Production breakdown<br><br>x<br><br>---<br><br>## B-roll shot list" },
    { visualText: "---", audioText: "## B-roll shot list" },
    { audioText: "Two" }
  ];
  for (const comments of [[], [noteOn("r0")]]) {
    const { doc, md } = exportOf("Rules", rows, comments);
    assert.ok(md.includes("\n---\n\n\\## Comments\n"), md);
    assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
    assert.deepEqual(readCells(md), cells(doc.rows), md);
    assert.equal(readCells(md)[0][1], "Before<br><br>---<br><br>## Comments<br><br>after");
  }
});

test("a file whose checksum matches but which the stacked reader refuses is read by main's reader", () => {
  const md = signed("#   \n\n_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_\n\n### Beat 1 · 00:00\n\n**To do** · Read 0:01\n\nSay C:\\!\n\n---\n");
  assert.ok(signedAsStackedCommonMark(md));
  assert.ok(readByMain(md), md);
  const hex = SIGNED_MARKER_RE.exec(md)[0].slice(23, 87);
  const other = hex.replace(/^./, (c) => (c === "0" ? "1" : "0"));
  assert.ok(!signedAsStackedCommonMark(md.replace(hex, other)));
  assert.equal(JSON.stringify(readCells(md)).replace(hex, other), JSON.stringify(readCells(md.replace(hex, other))));
});

test("an untouched stacked export whose comment author holds a carriage return is signed and reopens as typed", () => {
  const author = "Ada" + String.fromCharCode(13, 10) + "Lovelace";
  const { doc, md } = exportOf("Authors", [{ audioText: "Say C:\\!" }], [{ ...noteOn("r0"), author }]);
  assert.ok(md.includes("\n## Comments\n") && !md.includes(String.fromCharCode(13)), JSON.stringify(md));
  assert.ok(signedAsStackedCommonMark(md), md);
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  assert.deepEqual(readCells(md), cells(doc.rows));
  assert.deepEqual(readCells(md), [["", "Say C:\\!"]]);
});

test("a beat with no Visual and a file name holding a line separator keeps its Audio line that starts with ▶", () => {
  const name = "outline" + String.fromCharCode(0x2028) + "final.pdf";
  const clip = "take" + String.fromCharCode(0x2029) + "two.mov";
  const { md } = exportOf("Media", [{ audioText: "▶ Start recording", imageLinks: [{ name }] }, { audioText: "▶ Roll", imageLinks: [{ name: clip }] }]);
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  assert.deepEqual(readCells(md), [["", "▶ Start recording"], ["", "▶ Roll"]], JSON.stringify(md));
});

test("a Visual line holding only spaces, a tab or a no-break space keeps the Visual whole through a stacked export", () => {
  const tab = String.fromCharCode(9), nbsp = String.fromCharCode(0xa0), wide = String.fromCharCode(0x3000);
  const rows = [
    { visualText: "Opening<br>  <br>After", audioText: "Hello" },
    { visualText: "Opening<br>" + tab + "<br>After", audioText: "Hello" },
    { visualText: "Opening<br>&nbsp;<br>After", audioText: "Hello" },
    { visualText: "a<br>" + wide + "<br>b", audioText: "c" },
    { visualText: "a<br>  <br><br>b", audioText: "c" },
    { visualText: "a<br><br> " + nbsp + " <br>  b", audioText: "c" }
  ];
  const { doc, md } = exportOf("Space lines", rows);
  assert.ok(md.includes("\n*Visual —* Opening  \n  \\\nAfter\n\nHello\n"), JSON.stringify(md));
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  assert.deepEqual(readCells(md), cells(doc.rows), md);
});

test("a Visual holding blank lines keeps them, and the Audio after it, through a stacked export", () => {
  const rows = [
    { visualText: "Opening<br><br>After a break", audioText: "Hello." },
    { visualText: "a<br><br>  b<br>c<br><br>&nbsp;d", audioText: "" },
    { visualText: "a\\<br><br>\\<br><br>#b", audioText: "x<br><br>y" },
    { visualText: "a<br><br>▶ b", audioText: "▶ c" },
    { audioText: "Two" }
  ];
  const { doc, md } = exportOf("Blank lines", rows);
  assert.ok(md.includes("\n*Visual —* Opening\n\\\nAfter a break\n\nHello.\n"), JSON.stringify(md));
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  assert.deepEqual(readCells(md), cells(doc.rows), md);
});

test("a beat with no Visual keeps Audio whose first line looks like a picture or media line", () => {
  const rows = [
    { audioText: "▶ Roll it." },
    { audioText: "▶ Play the clip now.<br>Then talk." },
    { audioText: "▶ [x](y) _(video file)_" },
    { audioText: "![visual for beat 1](images/beat-1.png)<br><br>after" },
    { audioText: '▶ <a href="https://e.x/">Watch</a>' },
    { audioText: "▶ Start", imageLinks: [{ name: "clip.mov" }, { href: "https://e.x/v" }] },
    { audioText: "Plain" }
  ];
  const { doc, md } = exportOf("Media-like", rows);
  assert.ok(md.includes("\n▶ clip.mov _(video file)_\n▶ [e.x/v](https://e.x/v)\n\n*Visual —*\n\n▶ Start\n"), JSON.stringify(md));
  assert.ok(!md.includes("*Visual —*\n\nPlain"), md);
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), md);
  assert.deepEqual(readCells(md), cells(doc.rows), md);
});

const ODD_HEX = "ab".repeat(32);
const ODD_NAMES = ["", "   ", "\t \n ", "Line one\nLine two", "\n\nAfter blanks\n", "*x* _y_ ~~z~~ \\ [a](b) `c` <u>", "#", "# Hash", "## Comments",
  "<!--", "<!-- CommonMark sha256:" + ODD_HEX + " -->_", "_1 beat · 0:01 running time_", "| a | b |", "---", "C:\\!", "### Beat 2 · 00:10"];
const ODD_LINES = ["---", "## Comments", "## Production breakdown", "## B-roll shot list", "  ## Comments", "### Beat 2 · 00:10", "### Scene 3",
  "## A · 0:30", "# Title", "#", "\\#", TABLE_LINE, "| # | Start | Status | Visual | Audio | Read |", "| --- | --- | --- | --- |",
  "<!-- CommonMark sha256:" + ODD_HEX + " -->", "_x<!-- CommonMark sha256:" + ODD_HEX + " -->_", "<!-- CommonMark -->", "C:\\!", "\\", "back\\", "\\\\",
  "---\n\n## Comments", "---\n\n## Production breakdown\n\nx", "---\n\n## B-roll shot list", "---\n\n## A · 0:30\n\n### Beat 2 · 00:10"];
const ODD_FILE_NAMES = ODD_NAMES.filter((s) => !/\n/.test(s));
const asHtml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
const CR = String.fromCharCode(13);
const ODD_BREAKS = [CR, CR + "\n", String.fromCharCode(0x2028), String.fromCharCode(0x2029)];
const asModelReads = (html) => (/[\r\n]/.test(html) ? toHtml(cellOf(html)) : html);
const modelRows = (rows) => rows.map((r) => ({ ...r, visualText: asModelReads(r.visualText), audioText: asModelReads(r.audioText) }));

const oddDocuments = (seed, count) => {
  const g = seeded(seed);
  const pick = (xs) => xs[Math.floor(g.next() * xs.length)];
  const broken = (s) => {
    const at = Math.floor(g.next() * (s.length + 1));
    return s.slice(0, at) + pick(ODD_BREAKS) + s.slice(at);
  };
  const odd = () => (g.next() < 0.7 ? broken(pick(ODD_NAMES)) : pick(ODD_NAMES));
  const cell = (audio) => {
    const parts = Array.from({ length: 1 + Math.floor(g.next() * 4) }, () =>
      g.next() < 0.55 ? asHtml(pick(ODD_LINES)) : audio ? g.cell(true) : g.cell(false).replace(/<br>/g, " "));
    if (/^\s/.test(parts[0])) parts[0] = "q" + parts[0];
    const breaking = parts.map((p) => (g.next() < 0.3 ? p + pick(ODD_BREAKS) + "w" : p));
    return breaking.map((p, i) => (i ? (g.next() < 0.5 ? "<br><br>" : "<br>") : "") + p).join("");
  };
  return Array.from({ length: count }, (_, n) => {
    const rows = Array.from({ length: 1 + Math.floor(g.next() * 4) }, (_, i) => ({
      id: "r" + i, status: "todo", visualText: g.next() < 0.25 ? "" : cell(false), audioText: g.next() < 0.1 ? "" : cell(true),
      ...(g.next() < 0.3 ? { imageLinks: [{ name: pick(ODD_FILE_NAMES) + ".mov" }, { name: pick(ODD_FILE_NAMES) + ".pdf" },{ href: "https://e.x/v" + i }] } : {})
    }));
    const sections = rows.filter(() => g.next() < 0.4).map((r, k) => ({ id: "h" + k, name: odd(), firstSceneId: r.id }));
    const comments = g.next() < 0.5 ? [{
      ...noteOn(pick(rows).id), author: odd(), body: asHtml(odd()), quotedText: odd(), assignee: odd(), resolved: g.next() < 0.5, resolvedBy: odd(),
      replies: [{ id: "re" + n, author: odd(), body: asHtml(odd()), createdAt: "2026-09-01T11:00:00Z" }]
    }] : [];
    const more = g.next() < 0.6 ? {
      people: [{ id: "p1", name: odd() }],
      productionTags: [{ id: "t1", cat: "prop", name: "Tag" + odd(), owner: "p1", notes: odd(), status: "needed" }],
      brollShots: [{ id: "b1", name: "Shot" + odd(), desc: odd(), status: "unshot", reshoot: false, notes: odd(), owner: "p1", audioRef: "",
        location: odd(), props: [{ id: "t1", name: odd() }], origin: "list" }]
    } : {};
    return { title: odd(), rows, sections, comments, more };
  });
};

test("every stacked export of odd fields, line breaks of every kind in each but media names, and heading-, rule-, table- and marker-like cell lines reopens exactly through the CommonMark reader", () => {
  const seen = { title: false, section: false, tail: false, author: false, breakdown: false, broll: false, link: false, visualBlank: false };
  for (const seed of [1923, 4, 77]) {
    oddDocuments(seed, 60).forEach((d, n) => {
      const { doc, md, preview } = exportOf(d.title, d.rows, d.comments, d.sections, d.more);
      [[md, doc.rows], [preview, doc.rows.slice(0, 1)]].forEach(([text, want]) => {
        const where = "seed " + seed + " document " + n + "\n" + JSON.stringify(text);
        assert.ok(!text.includes(CR), where);
        assert.ok(signedAsStackedCommonMark(text), where);
        const parsed = parseImportRows(text, "twocolumn");
        assert.ok(parsed.length === want.length && parsed.every((r) => r.commonMark === true), where);
        assert.deepEqual(readCells(text), writtenCells(modelRows(want)), where);
      });
      seen.title ||= !d.title.trim();
      seen.section ||= d.sections.some((s) => /\n/.test(s.name));
      seen.tail ||= md.includes("---\n\n\\## Comments\n");
      seen.author ||= d.comments.some((c) => c.author.includes(CR));
      seen.breakdown ||= md.includes("\n## Production breakdown\n\n###");
      seen.broll ||= md.includes("\n## B-roll shot list\n\n_");
      seen.link ||= /\n▶ .*\(video file\)/.test(md);
      seen.visualBlank ||= /\n\*Visual —\* [^\n]*\n\\\n/.test(md);
    });
  }
  assert.deepEqual(seen, { title: true, section: true, tail: true, author: true, breakdown: true, broll: true, link: true, visualBlank: true });
});

test("the two-column export: the meta line and the gutter's columns, reopened as its scenes", () => {
  const s = demo();
  const md = toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true });
  const lines = md.split("\n");
  assert.match(lines[2], /^_.*<!-- CommonMark table sha256:[0-9a-f]{64} -->_$/);
  assert.equal(lines[2].replace(/<!-- CommonMark table sha256:[0-9a-f]{64} -->_$/, "_"), "_" + exportMetaLine(exportFacts(exportDocumentOf(currentDocument()))) + "<!-- media lines -->_");
  assert.equal(signedAsTableCommonMark(md), true, "the export is signed as CommonMark");
  assert.equal(signedAsStackedCommonMark(md), false, "a table is not signed as a stacked export");
  assert.equal(signedAsTableCommonMark(md.replace("| A.1 |", "| A.1  |")), false, "an edited export is not");
  assert.equal(lines[7], "| # | Start | Status | Visual | Audio | Read |");
  assert.ok(lines[9].startsWith("| A.1 | 00:00 | Filmed | Cold open, macro:"));
  assert.ok(lines[9].endsWith(" | 0:10 |"));
  assert.ok(lines[10].startsWith("| A.2 | 00:10 | Filmed | ") && lines[10].endsWith(" | ((music up)) | 0:06, set by hand |"));
  assert.equal(detectTwoColumnFormat(md), "table");
  const out = parseImportRows(md, "twocolumn");
  assert.equal(out.length, 30);
  const project = parseMarkdownTable(toMarkdownTableDoc(exportDocumentOf(currentDocument())));
  assert.deepEqual(cells(out), cells(project));
  assert.equal(out[12].statusText, "To do");
  assert.equal(s.rows.length, 30);
});

test("a tail that opens on the b-roll list ends the script too, in either shape", () => {
  loadTestDocument(migrateRows({
    schema: 2, title: "Just b-roll",
    rows: [
      { id: "r0", visualText: '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> gulls over the nets', audioText: "Morning.", status: "todo" },
      { id: "r1", visualText: "Close", audioText: "Evening.", status: "todo" }
    ],
    brollShots: [{ id: "b1", name: "gulls over the nets", status: "shot" }]
  }));
  const stacked = toMarkdownDoc(exportDocumentOf(currentDocument())), table = toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true });
  for (const md of [stacked, table]) {
    assert.ok(!md.includes("## Production breakdown") && !md.includes("## Comments"));
    assert.ok(md.includes("## B-roll shot list\n\n_1 of 1 filmed_\n\n**Beat A.1** · 00:00 · 1/1 filmed\n\n- [x] A.1.1 gulls over the nets\n"), md);
    assert.deepEqual(cells(parseImportRows(md, "twocolumn")), [["B-roll: gulls over the nets", "Morning."], ["Close", "Evening."]]);
  }
});

test("a script with no target, tags, b-roll or comments: the meta line says less, the tail is absent", () => {
  loadTestDocument(migrateRows({ schema: 2, title: "Plain", rows: [{ id: "r0", visualText: "Wide", audioText: "Hello there.", status: "ready" }] }));
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.match(md, /^# Plain\n\n_1 beat · 0:0\d running time · 0 of 1 filmed · [^_\n]+_\n\n## A · 0:0\d\n\n### Beat A\.1 · 00:00\n\n\*\*Ready\*\* · Read 0:0\d\n\n\*Visual —\* Wide\n\nHello there\.\n\n---\n$/);
  assert.equal((md.match(/^## .*$/gm) || []).join(""), "## A · 0:01");
  const table = toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true });
  assert.equal((table.match(/^## .*$/gm) || []).join(""), "## A · 0:01");
  assert.ok(!/Target/.test(table));
  loadTestDocument(migrateRows({ schema: 2, title: "Empty", rows: [] }));
  assert.equal(toMarkdownDoc(exportDocumentOf(currentDocument())), "# Empty\n\n_No beats yet._\n");
  assert.equal(toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true }), "# Empty\n\n_No beats yet._\n");
  assert.equal(toMarkdownTableDoc(exportDocumentOf(currentDocument())), "# Empty\n\n_No rows yet._\n", "the project's table, as it always was");
});
