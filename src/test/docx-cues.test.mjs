import "./_dom.mjs";
import "./_export-services-started.mjs";
import "./_preferences-started.mjs";
import { liveWithAssets } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows, productionReaders } from "../bootstrap/document-ports.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { cuesInCell } from "../core/text/cues.ts";
import { spokenText } from "../core/text/projections.ts";
import { rowSeconds } from "../core/production/timing.ts";
import { strBytes } from "../adapters/formats/bytes.ts";
import { zipRead, zipWrite } from "../adapters/formats/zip.ts";
import { buildDocx, docxToRows } from "../adapters/formats/docx.ts";
import { audioDirectionsHtml } from "../adapters/formats/audio-import.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const DIR = (inner) => `<span class="stage-dir">${inner}</span>`;
const CUE = (inner) => `<span class="audio-cue">${inner}</span>`;
const LINK = (inner) => `<a href="https://example.com/slam" target="_blank" rel="noopener">${inner}</a>`;
const cueNames = (html) => cuesInCell(fromHtml(html)).map((c) => c.name);

function scriptOf(cells) {
  return migrateRows({
    schema: 2, title: "Cues", wordsPerMinute: 150,
    rows: cells.map(([visualText, audioText], i) => ({ id: "r" + i, status: "todo", visualText, audioText }))
  });
}

function exported(s) {
  const was = currentDocument();
  loadTestDocument(s);
  try { return buildDocx(...liveWithAssets()); } finally { loadTestDocument(was); }
}

async function partsOf(bytes) {
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const files = {};
  for (const name of zip.names) files[name] = await zip.get(name);
  return files;
}

const textOf = (bytes) => new TextDecoder().decode(bytes);

async function withDocumentXml(bytes, edit) {
  const files = await partsOf(bytes);
  const xml = edit(textOf(files["word/document.xml"]));
  return zipWrite(Object.keys(files).map((name) => ({ name, data: name === "word/document.xml" ? strBytes(xml) : files[name] })));
}

const reopened = async (bytes) => (await docxToRows(new File([bytes], "script.docx"))).rows;

const ROUND_TRIP = [
  ["Hall", CUE("SFX: boom")],
  ["Hall", CUE("SFX: boom " + DIR("loud"))],
  ["Hall", CUE(DIR("SFX:") + " door slam")],
  ["Hall", "Hi.<br>" + CUE(DIR("SFX: door") + " slam")],
  ["Hall", CUE(DIR("SFX: door slam"))],
  ["Stage", DIR("SFX: tap") + " Hello audience."],
  ["Stage", CUE("<strong>S</strong>FX: <em>door</em> " + LINK("slam"))],
  ["SFX: boom in the Visual column", "Music: theme<br>" + CUE("Music: theme")]
];
const ROUND_TRIP_CUES = [["boom"], ["boom"], ["door slam"], ["slam"], [""], [], ["door slam"], ["theme"]];

test("Word exports keep literal double parentheses spoken and real directions marked", async () => {
  const audio = "Read ((every word)) aloud. " + DIR("look (up)") + " Keep ((speaking)).";
  const bytes = exported(scriptOf([["", audio]]));
  const [row] = await reopened(bytes);
  assert.equal(row.audioText, audio);
  assert.equal(spokenText(fromHtml(row.audioText)), "Read ((every word)) aloud. Keep ((speaking)).");
  const edited = await withDocumentXml(bytes, xml => xml.replace(">Read </w:t>", ">Read ((quietly)) </w:t>"));
  assert.equal((await reopened(edited))[0].audioText, audio.replace("Read ", "Read " + DIR("quietly") + " "));
  assert.equal(audioDirectionsHtml("Read ((quietly)) aloud."), "Read " + DIR("quietly") + " aloud.");
});

test("an opening pair typed before a Word literal cannot use the literal's closing pair", async () => {
  const audio = "Read ((look (up))) aloud.";
  const bytes = exported(scriptOf([["", audio]]));
  const edited = await withDocumentXml(bytes, xml => xml.replace(">Read </w:t>", ">Read ((before </w:t>"));
  const closingStyle = /<w:rPr><w:rStyle w:val="SplitpageLiteralParen"\/><\/w:rPr>(?=<w:t xml:space="preserve">\)<\/w:t>)/g;
  const xml = textOf((await partsOf(bytes))["word/document.xml"]);
  assert.equal([...xml.matchAll(closingStyle)].length, 3);
  const earlierExport = await withDocumentXml(edited, xml => xml.replace(closingStyle, ""));
  for (const fixture of [edited, earlierExport]) {
    const [row] = await reopened(fixture);
    assert.equal(row.audioText, "Read ((before ((look (up))) aloud.");
  }
});

test("a Splitpage .docx reopens every cue as the cue it was, and a line that opens with a direction as spoken words", async () => {
  const s = scriptOf(ROUND_TRIP);
  assert.deepEqual(s.rows.map((r) => cueNames(r.audioText)), ROUND_TRIP_CUES);
  const rows = await reopened(exported(s));
  assert.deepEqual(rows.map((r) => r.audioText), s.rows.map((r) => r.audioText));
  assert.deepEqual(rows.map((r) => r.visualText), s.rows.map((r) => r.visualText));
  assert.deepEqual(rows.map((r) => cueNames(r.audioText)), ROUND_TRIP_CUES);

  const back = scriptOf(rows.map((r) => [r.visualText, r.audioText]));
  loadTestDocument(back);
  try {
    assert.equal(spokenText(fromHtml(back.rows[5].audioText)), "Hello audience.");
    assert.equal(productionReaders.wordCount(back.rows[5].audioText), 2);
    assert.ok(rowSeconds(back.rows[5], back, productionReaders) > 0, "the dialogue keeps its read time");
  } finally {
    loadTestDocument(null);
  }
});

test("the .docx defines the cue styles once and puts them only on the runs of cue lines, the label run of each among them", async () => {
  const files = await partsOf(exported(scriptOf(ROUND_TRIP)));
  const styles = textOf(files["word/styles.xml"]);
  for (const id of ["SplitpageCue", "SplitpageCueDirection"]) {
    assert.equal(styles.split('w:styleId="' + id + '"').length - 1, 1, id + " is defined once");
  }
  assert.match(styles, /w:styleId="SplitpageCueDirection"><w:name w:val="[^"]+"\/><w:basedOn w:val="SplitpageDirection"\/>/);

  const doc = new DOMParser().parseFromString(textOf(files["word/document.xml"]), "application/xml");
  const table = doc.getElementsByTagNameNS(W, "tbl")[0];
  const styleOf = (r) => {
    const st = r.getElementsByTagNameNS(W, "rStyle")[0];
    return st ? st.getAttributeNS(W, "val") || st.getAttribute("w:val") : "";
  };
  const isCueStyle = (r) => /^SplitpageCue(Direction)?$/.test(styleOf(r));
  const lines = [];
  for (const tc of Array.from(table.getElementsByTagNameNS(W, "tc"))) {
    let line = [];
    lines.push(line);
    for (const r of Array.from(tc.getElementsByTagNameNS(W, "r"))) {
      if (r.getElementsByTagNameNS(W, "br").length) { line = []; lines.push(line); continue; }
      line.push(r);
    }
  }
  const text = (line) => line.map((r) => r.textContent).join("");
  const marked = lines.filter((line) => line.some(isCueStyle)).map(text);
  assert.deepEqual(marked, [
    "SFX: boom", "SFX: boom (loud)", "(SFX:) door slam", "(SFX: door) slam", "(SFX: door slam)", "SFX: door slam", "Music: theme"
  ]);
  for (const line of lines.filter((l) => l.some(isCueStyle))) {
    const label = line.find((r) => !/^[()]$/.test(r.textContent));
    assert.ok(isCueStyle(label), "the label run of " + text(line) + " carries a cue style");
    assert.ok(line.every((r) => isCueStyle(r) || /^[()]$/.test(r.textContent) || styleOf(r) === "SplitpageDirection"));
  }
  assert.equal(Array.from(doc.getElementsByTagNameNS(W, "r")).filter(isCueStyle).length, lines.flat().filter(isCueStyle).length,
    "no run outside the script table carries a cue style");
  assert.equal(lines.find((l) => text(l) === "(SFX: door slam)").filter(isCueStyle).map(styleOf)[0], "SplitpageCueDirection");
  assert.ok(lines.some((l) => text(l) === "Music: theme" && !l.some(isCueStyle)), "the same words that were not a cue carry no cue style");
});

test("a cue whose size and font were changed in Word stays a cue; a line given the cue's 9 pt does not become one", async () => {
  const s = scriptOf([
    ["Hall", CUE("SFX: boom")],
    ["Hall", CUE(DIR("SFX:") + " door slam")],
    ["Hall", CUE(DIR("SFX: door slam"))],
    ["Stage", DIR("SFX: tap") + " Hello audience."],
    ["Stage", "SFX" + DIR("tap") + ": not a label"]
  ]);
  const bytes = await withDocumentXml(exported(s), (xml) => xml
    .split('<w:sz w:val="18"/>').join('<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/>')
    .replace(/<w:r>(<w:t xml:space="preserve">)/g, '<w:r><w:rPr><w:sz w:val="18"/></w:rPr>$1')
    .replace(/(<w:rStyle w:val="SplitpageDirection"\/><w:i\/><w:color w:val="6B6A65"\/>)(<\/w:rPr>)/g, '$1<w:sz w:val="18"/>$2'));
  const xml = textOf((await partsOf(bytes))["word/document.xml"]);
  assert.ok(!xml.includes('<w:sz w:val="20"/><w:sz'), "one size per run");
  assert.ok(xml.includes('<w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve"> Hello audience.</w:t>'));
  const rows = await reopened(bytes);
  assert.deepEqual(rows.map((r) => r.audioText), s.rows.map((r) => r.audioText));
  assert.deepEqual(rows.map((r) => cueNames(r.audioText)), [["boom"], ["door slam"], [""], [], []]);
});

test("in a file that does not mark every cue, a label split across formatting runs is still a cue", async () => {
  const own = await ownExportWith(run("SFX", "<w:b/>") + run(": door slam") + "<w:r><w:br/></w:r>" + run("Mu") + run("sic", "<w:i/>") + run(": theme"));
  const files = await partsOf(own);
  const styles = textOf(files["word/styles.xml"]);
  assert.ok(styles.includes('w:styleId="SplitpageCueDirection"'));
  const old = zipWrite(Object.keys(files).map((name) => ({
    name, data: name === "word/styles.xml" ? strBytes(styles.split('w:styleId="SplitpageCueDirection"').join('w:styleId="OlderStyle"')) : files[name]
  })));
  const audio = (await reopened(old))[0].audioText;
  assert.deepEqual(cueNames(audio), ["door slam", "theme"]);
  assert.equal(spokenText(fromHtml(audio)), "");
  assert.deepEqual(cueNames(audioDirectionsHtml("<strong>SFX</strong>: boom")), ["boom"]);
});

function ownExportWith(runsXml) {
  return withDocumentXml(exported(scriptOf([["Stage", "PLACEHOLDER"]])), (xml) => {
    const at = xml.indexOf("<w:r><w:t xml:space=\"preserve\">PLACEHOLDER</w:t></w:r>");
    assert.ok(at > 0);
    return xml.slice(0, at) + runsXml + xml.slice(at + "<w:r><w:t xml:space=\"preserve\">PLACEHOLDER</w:t></w:r>".length);
  });
}

const run = (text, rPr) => "<w:r>" + (rPr ? "<w:rPr>" + rPr + "</w:rPr>" : "") + '<w:t xml:space="preserve">' + text + "</w:t></w:r>";
const DIR_RPR = '<w:rStyle w:val="SplitpageDirection"/><w:i/><w:color w:val="6B6A65"/>';

test("hand edits in Word that only change sizes read as on main", async () => {
  const nineDirection = await ownExportWith(
    run("S", "<w:b/>") + run("FX: Hello ") + run("(", DIR_RPR) + run("tap", DIR_RPR + '<w:sz w:val="18"/>') + run(")", DIR_RPR) + run(" audience."));
  assert.equal((await reopened(nineDirection))[0].audioText, "<strong>S</strong>FX: Hello " + DIR("tap") + " audience.");

  const cueRPr = '<w:rStyle w:val="SplitpageCueDirection"/><w:i/><w:color w:val="6B6A65"/>';
  const resized = await ownExportWith(run("(", DIR_RPR) + run("SFX: door slam", cueRPr + '<w:sz w:val="20"/>') + run(")", DIR_RPR));
  const audio = (await reopened(resized))[0].audioText;
  assert.equal(audio, CUE(DIR("SFX: door slam")));
  assert.deepEqual(cueNames(audio), [""]);
});

test("in a file that marks every cue, a line typed in Word is a cue only with the Sound cue style on it", async () => {
  const typed = await ownExportWith(run("SFX: whoosh") + "<w:r><w:br/></w:r>" + run("SFX: thud", '<w:rStyle w:val="SplitpageCue"/>'));
  const audio = (await reopened(typed))[0].audioText;
  assert.equal(audio, "SFX: whoosh<br>" + CUE("SFX: thud"));
  assert.deepEqual(cueNames(audio), ["thud"]);
  assert.equal(spokenText(fromHtml(audio)), "SFX: whoosh");
});

test("a .docx written before the cue style for directions reopens as main read it, apart from a cue line whose label sits in a direction and carries no cue style", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/splitpage-main-8ac869f-direction-cues.docx", import.meta.url)));
  const rows = await reopened(bytes);
  const mainRead = [
    CUE(DIR("SFX: door slam")),
    CUE(DIR("SFX:") + " door slam"),
    "Hi.<br>" + CUE(DIR("SFX: door") + " slam"),
    CUE(DIR("SFX: tap") + " Hello audience."),
    CUE("SFX: boom")
  ];
  const now = rows.map((r) => r.audioText);
  assert.deepEqual(now, [DIR("SFX: door slam"), mainRead[1], mainRead[2], DIR("SFX: tap") + " Hello audience.", mainRead[4]]);
  assert.deepEqual(now.map((h, i) => h === mainRead[i]), [false, true, true, false, true]);
});
