import "./_dom.mjs";
import "./_export-services-started.mjs";
import { liveDoc } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { escapeHtml } from "../core/document/text-policy.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { withPageHead } from "../core/document/ids.ts";
import { cellOf } from "../bootstrap/richtext.ts";
import { spokenText, toPlainText } from "../core/text/projections.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { exportMetaLine } from "../adapters/formats/export-text.ts";
import { buildBreakdownCsv, buildBrollCsv, buildCsv, csvToRows } from "../adapters/formats/csv.ts";
import { LONG_DEMO } from "../starters/index.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { exportFacts } from "../adapters/formats/export-kit.ts";
import { loadTestDocument } from "./_document.mjs";
import { rowVideoLinks } from "../core/document/gallery.ts";
import { videoLinkText } from "../adapters/storage/02d-gallery.ts";

initTags();

const demo = () => { loadTestDocument(migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state)))); return currentDocument(); };

function sheet(text) {
  assert.equal(text.charCodeAt(0), 0xFEFF, "a BOM, so Excel reads UTF-8");
  const src = text.slice(1);
  assert.ok(!/[^\r]\n(?=[^"]*$)/.test(src.split('"').filter((_, i) => i % 2 === 0).join("")), "CRLF between rows");
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') { q = true; continue; }
    if (c === ",") { row.push(f); f = ""; continue; }
    if (c === "\r") continue;
    if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; continue; }
    f += c;
  }
  row.push(f); rows.push(row);
  return rows;
}

const HEAD = ["Beat", "Start", "Status", "Read", "Read set by hand", "Visual", "Audio", "Tags", "B-roll", "Open comments"];

test("the script's sheet: a row per scene with its start, status, read time, tags, b-roll and open threads", () => {
  const s = demo();
  const rows = sheet(buildCsv(liveDoc()));
  assert.deepEqual(rows[0], HEAD);
  const beat = (n) => rows[n];
  assert.deepEqual(beat(1).slice(0, 5), ["A.1", "00:00", "Filmed", "0:10", ""]);
  assert.equal(beat(1)[5], toPlainText(cellOf(s.rows[0].visualText)));
  assert.equal(beat(1)[6], toPlainText(cellOf(s.rows[0].audioText)));
  assert.equal(beat(1)[7], "Prop: Pentax K1000; Location: workbench; Music/SFX: shutter click");
  assert.deepEqual(beat(2).slice(0, 5), ["A.2", "00:10", "Filmed", "0:06", "yes"]);
  assert.deepEqual(beat(25).slice(0, 5), ["A.25", "08:14", "To do", "0:12", "yes"]);
  assert.equal(rows.slice(1, 31).filter((r) => r[4] === "yes").length, 2);
  assert.equal(beat(5)[7], "Prop: toothpick, light seal kit, naphtha; Gear: overhead rig");
  assert.equal(beat(21)[7], "", "nothing tagged in beat 21");
  assert.equal(beat(4)[8], "A.4.1 fingertip pushing on the sticky old foam (filmed)");
  assert.equal(beat(6)[8], "A.6.1 the toothpick lifting a long strand of goo (filmed, flagged)");
  assert.equal(beat(22)[8], "A.22.1 feet on the gravel path, low angle (to film)");
  assert.deepEqual([3, 9, 18, 24].map((n) => beat(n)[9]), ["1", "", "2", "3"]);
  assert.deepEqual(beat(10).slice(0, 4), ["A.10", "02:48", "Ready", "0:38"]);
  assert.deepEqual(beat(13).slice(0, 4), ["A.13", "03:43", "To do", "0:45"]);
});

test("the sheet's totals are labelled, the target beside them, and the comments carry their numbers", () => {
  demo();
  const rows = sheet(buildCsv(liveDoc()));
  assert.deepEqual(rows[31], ["Total", "", "13 of 30 filmed", "9:44", "", "", "", "", "", ""]);
  assert.deepEqual(rows[32], ["Target", "", "0:44 over", "9:00", "", "", "", "", "", ""]);
  assert.deepEqual(rows[33], [""]);
  assert.deepEqual(rows[34], ["Comments"]);
  assert.deepEqual(rows[35], ["No.", "Location", "Status", "Assigned to", "Author", "Date", "Quoted text", "Comment"]);
  const c = rows.slice(36);
  assert.deepEqual(c[0].slice(0, 5), ["1", "Beat A.3 · Audio", "Open", "", "Jo (editor)"]);
  assert.equal(c[0][6], "Some of them really, really don't.");
  assert.deepEqual(c[1].slice(0, 5), ["", "", "", "", "↳ Sam"], "the reply under its thread");
  assert.deepEqual(c[2].slice(0, 3), ["", "Beat A.9 · Audio", "Resolved by Sam"], "resolved: no number");
  assert.deepEqual(c[3].slice(0, 5), ["2", "Beat A.18 · Audio", "Open", "Jo (editor)", "Sam"]);
  assert.deepEqual(c[4].slice(0, 2), ["3", "Beat A.24 · Audio"]);
  assert.ok(!buildCsv(liveDoc()).includes("Row "), "the app says Scene");
});

test("the new sheet reopens as exactly its scenes: no totals, no comments", () => {
  const s = demo();
  const back = csvToRows(buildCsv(liveDoc()));
  assert.equal(back.length, 30);
  back.forEach((r, i) => {
    const visual = [toPlainText(cellOf(s.rows[i].visualText)), ...rowVideoLinks(s.rows[i]).map(l => "▶ " + videoLinkText(l))];
    assert.equal(r.visualText, escapeHtml(visual.filter(Boolean).join("\n")).replace(/\n/g, "<br>"), "scene " + (i + 1));
    const audio = escapeHtml(toPlainText(cellOf(s.rows[i].audioText), { directions: "doubled" })).replace(/\n/g, "<br>");
    assert.equal(r.audioText, audio.replace(/\(\(([^()]*)\)\)/g, '<span class="stage-dir">$1</span>'), "scene " + (i + 1));
  });
});

test("CSV formula prefixes are protected on export and restored on reimport", () => {
  const beats = [
    ["- Wide shot of host", "=2+3"],
    ["+ Wide shot, then close", "@host"],
    ["'=2+3", "''- Cutaway"],
    ["Ordinary shot", "'Twas quiet"]
  ];
  const rows = beats.map(([visualText, audioText], i) => ({ id: "r" + i, visualText, audioText }));
  loadTestDocument(migrateRows({ title: "Protected CSV", rows }));
  const csv = buildCsv(liveDoc());
  assert.deepEqual(sheet(csv).slice(1, 5).map(row => row.slice(5, 7)), [
    ["'- Wide shot of host", "'=2+3"],
    ["'+ Wide shot, then close", "'@host"],
    ["''=2+3", "'''- Cutaway"],
    beats[3]
  ]);
  assert.deepEqual(csvToRows(csv).map(row => [row.visualText, row.audioText]),
    beats.map(row => row.map(escapeHtml)));
});

test("a sound cue line in a CSV is a cue again, not words to read, and ((words)) are a direction", () => {
  loadTestDocument(migrateRows({ schema: 2, rows: [{ id: "r0", visualText: "SFX: board", audioText: '<span class="audio-cue">SFX: click</span><br>Welcome &amp; hello.' }] }));
  const [own] = csvToRows(buildCsv(liveDoc()));
  assert.equal(own.audioText, currentDocument().rows[0].audioText);
  assert.equal(own.visualText, "SFX: board", "only the Audio column holds cues");
  assert.equal(spokenText(cellOf(own.audioText)), "Welcome & hello.");
  const [theirs] = csvToRows('Visual,Audio\nHost,"((smiles)) Welcome.\nMusic: theme"');
  assert.equal(theirs.audioText, '<span class="stage-dir">smiles</span> Welcome.<br><span class="audio-cue">Music: theme</span>');
});

test("CSV import keeps numbered empty beats and recognizes scene-qualified indexes", () => {
  loadTestDocument(migrateRows({ rows: [{ id: "r0" }, { id: "r1", audioText: "Credits" }] }));
  const values = csv => csvToRows(csv).map(row => [row.visualText, row.audioText]);
  assert.deepEqual(values(buildCsv(liveDoc())), [["", ""], ["", "Credits"]]);
  assert.deepEqual(values("Z.7,Wide,Hello\nAA.1,Close,Goodbye"), [["Wide", "Hello"], ["Close", "Goodbye"]]);
});

test("CSV exports keep balanced parentheses within a stage direction", () => {
  const directions = ["look (up)", "(turn (slowly))", "hold ()", "wait (up) (then down)"];
  const audioTexts = directions.map(text => 'Wait <span class="stage-dir">' + text + '</span> now.');
  loadTestDocument(migrateRows({ schema: 2, rows: audioTexts.map((audioText, i) => ({ id: "r" + i, audioText })) }));
  const csv = buildCsv(liveDoc());
  assert.deepEqual(sheet(csv).slice(1, 5).map(row => row[6]), [
    "Wait ((look (up))) now.", "Wait (( (turn (slowly)))) now.", "Wait ((hold ())) now.", "Wait ((wait (up) (then down))) now."
  ]);
  assert.deepEqual(csvToRows(csv).map(row => row.audioText), audioTexts);
  for (const header of ['Visual,"Audio"', "Visual,Audio", HEAD.join(",")]) {
    const row = header.startsWith("Beat") ? ",,,,,Wide,Wait ((look (up))) now.,,," : "Wide,Wait ((look (up))) now.";
    assert.equal(csvToRows(header + "\n" + row)[0].audioText, audioTexts[0]);
  }
});

test("CSV directions use the innermost doubled parentheses across the 28 reviewed scripts", () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/csv-direction-review.json", import.meta.url), "utf8"));
  for (const [id, visualText, audioText, visual, audio] of cases) {
    loadTestDocument(migrateRows({ schema: 2, rows: [{ id: "r", visualText, audioText }] }));
    assert.deepEqual(csvToRows(buildCsv(liveDoc())).map(row => [row.visualText, row.audioText]), [[visual, audio]], id);
  }
});

test("CSV import preserves leading apostrophes in external and older Splitpage sheets", () => {
  for (const csv of ["Visual,Audio\n'- Wide,'=2+3", HEAD.join(",") + "\r\n1,,Ready,,,'- Wide,'=2+3,,,\r\n2,,Ready,,,Close,- Bye,,,"]) {
    const [first] = csvToRows(csv);
    assert.deepEqual([first.visualText, first.audioText], [escapeHtml("'- Wide"), escapeHtml("'=2+3")]);
  }
});

test("our own CSV saved again by Excel, which drops the header's quotes, still takes its protection off", () => {
  loadTestDocument(migrateRows({ schema: 2, title: "Saved in Excel", rows: [
    { id: "r0", visualText: "- Wide shot", audioText: "@Sam walks in" }, { id: "r1", visualText: "'=2+3", audioText: "'Twas quiet" }
  ] }));
  const saved = buildCsv(liveDoc()).replace('"Visual"', "Visual");
  assert.equal(saved.slice(1).split("\r\n", 1)[0], HEAD.join(","), "setup: the header Excel writes");
  assert.deepEqual(csvToRows(saved).map(row => [row.visualText, row.audioText]), [["- Wide shot", "@Sam walks in"], ["'=2+3", "'Twas quiet"]]);
});

test("a sheet exported before #169's columns reopens as its scenes, its comments left out", () => {
  const old = "﻿" + [
    "Scene,Status,Est. time,Visual,Audio",
    '01,Shot,0:10,"Wide on the kettle.\nB-roll: steam",Hello there.',
    "02,To do,0:02,Close,Goodbye.",
    ",,0:12,,",
    "",
    "Comments",
    "Location,Status,Assigned to,Author,Date,Quoted text,Comment",
    'Row 01 · Audio,Open,,Ann,"Sep 1, 2026, 10:00 AM",Hello there.,Nice.',
    ',,,↳ Bob,"Sep 2, 2026, 10:00 AM",,Agreed.'
  ].join("\r\n");
  assert.deepEqual(csvToRows(old).map((r) => [r.visualText, r.audioText]), [
    ["Wide on the kettle.<br>B-roll: steam", "Hello there."],
    ["Close", "Goodbye."]
  ]);
});

test("somebody else's sheet keeps what follows a row that says Comments", () => {
  const theirs = "No.,Visual,Audio,Status\n1,Wide,Hello,done\nComments,,,\n2,Close,Bye,done\n";
  assert.deepEqual(csvToRows(theirs).map((r) => [r.visualText, r.audioText]),
    [["Wide", "Hello"], ["Close", "Bye"]]);
  const noStatus = "Scene,Visual,Audio\n1,Wide,Hello\nComments,,\n2,Close,Bye\n";
  assert.equal(csvToRows(noStatus).length, 2, "not our header: nothing is cut");
});

test("a script with no target and no comments: no Target row, no Comments block", () => {
  loadTestDocument(migrateRows({ schema: 2, title: "Plain", rows: [{ id: "r0", visualText: "Wide", audioText: "Hello there.", status: "ready" }] }));
  const rows = sheet(buildCsv(liveDoc()));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(0, 3), ["A.1", "00:00", "Ready"]);
  assert.equal(rows[2][0], "Total");
  assert.equal(rows[2][2], "0 of 1 filmed");
  assert.equal(csvToRows(buildCsv(liveDoc())).length, 1);
});

test("the breakdown sheet: the old columns where they were, when each item is first needed and its group after them", () => {
  demo();
  const rows = sheet(buildBreakdownCsv(liveDoc()));
  assert.deepEqual(rows[0], ["Category", "Item", "Status", "Assigned to", "Mentions", "Beats", "In script", "Notes", "B-roll shots",
                             "First beat at", "Group"]);
  const item = (name) => rows.find((r) => r[1] === name);
  assert.deepEqual(item("Pentax K1000").slice(9), ["00:00", "Props & set dressing"]);
  assert.deepEqual(item("button cell battery").slice(0, 3), ["Prop", "button cell battery", "Sourcing"]);
  assert.deepEqual(item("button cell battery").slice(9), ["03:43", "Props & set dressing"]);
  assert.deepEqual(item("Riverside park").slice(9), ["06:43", "Locations & shots"]);
  assert.deepEqual(item("lo-fi bed").slice(9), ["01:50", "Music & SFX"]);
  assert.deepEqual(item("gimbal").slice(9), ["05:11", "Gear"]);
  assert.ok(rows.slice(1).every((r) => r.length === 11));
});

test("the b-roll sheet: the scene's start after the columns it had", () => {
  demo();
  const rows = sheet(buildBrollCsv(liveDoc()));
  assert.deepEqual(rows[0], ["Beat", "Shot", "Status", "Flagged", "Location", "Props", "Cuts against", "Assigned to", "Note", "Description",
                             "Beat start"]);
  assert.equal(rows.length, 10);
  assert.deepEqual([rows[1][0], rows[1][1], rows[1][10]], ["A.4", "A.4.1 fingertip pushing on the sticky old foam", "01:03"]);
  assert.deepEqual([rows[2][0], rows[2][3], rows[2][10]], ["A.6", "yes", "01:50"]);
  assert.deepEqual(rows.slice(1).map((r) => r[10]), ["01:03", "01:50", "02:48", "04:28", "05:11", "05:56", "06:43", "07:25", "08:28"]);
});

const SHELL = '<!doctype html><html lang="en"><head>\n<meta charset="utf-8">\n<!-- an injected <script> is not a script -->\n' +
  "<title>Splitpage</title>\n" +
  '<meta name="description" content="A two-column visual/audio script editor with a built-in teleprompter reader.">\n' +
  '</head><body><script id="state-data" type="application/json">\n{"title":"<title>x</title>"}\n</script></body></html>';

test("the standalone page is named for the script: its title and the export's meta line", () => {
  demo();
  const html = withPageHead(SHELL, { title: LONG_DEMO.state.title + " — SplitShare", description: exportMetaLine(exportFacts(exportDocumentOf(currentDocument()))) });
  assert.ok(html.includes("<title>I Fixed a $40 Film Camera (and Shot a Roll With It) — SplitShare</title>"));
  assert.ok(html.includes('<meta name="description" content="30 beats · 9:44 running time · Target 9:00 · 0:44 over · 13 of 30 filmed · '));
  assert.equal((html.match(/<title>/g) || []).length, 2, "the document's own text in the body is left alone");
  assert.ok(html.endsWith('{"title":"<title>x</title>"}\n</script></body></html>'));
  assert.ok(!html.includes("A two-column visual/audio"));
});

test("the page's head escapes the title, keeps a $& in it, and adds a description where the shell has none", () => {
  const html = withPageHead(SHELL.replace(/<meta name="description"[^>]*>\n/, ""),
    { title: 'Ben & "Jerry" <3 $& $1', description: "a\nb" });
  assert.ok(html.includes("<title>Ben &amp; &quot;Jerry&quot; &lt;3 $&amp; $1</title>\n<meta name=\"description\" content=\"a b\">"), html);
  assert.equal(withPageHead(SHELL, {}), SHELL);
});
