import "../../../src/test/_dom.mjs";
import "../../../src/test/_export-services-started.mjs";
import { liveDoc, liveWithAssets } from "../../../src/test/_export-now.mjs";
import test from "node:test";
import { Blob as NodeBlob, File } from "node:buffer";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { TextDecoder } from "node:util";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { mountProductionTagsFeature as initTags } from "../../../src/bootstrap/wiring/production-tags.ts";
import { loadTestDocument } from "../../../src/test/_document.mjs";
import { strBytes } from "../../../src/adapters/formats/bytes.ts";
import { zipRead, zipWrite } from "../../../src/adapters/formats/zip.ts";
import { buildDocx, buildNarrationDocx, docxToRows } from "../../../src/adapters/formats/docx.ts";

globalThis.Blob = NodeBlob;
initTags();

const ONE = "5c5e54d3d675e7c65a85aba98c935f349664b2c1f2c5e5260da00ca020634fb6";
const TWO = "c10d66235cdf57f4e82a033825cb11858bd3432389cd0c71615a4191ce067fc8";
const THREE = "54537b37ba128ac4a97b86c4978cd763c6ea4f149cab012184aaa12d08d530bc";
const FOUR = "57d8114ae7d4b371a4879f9234051874df510e2bd12d9f5733b112ac041212ad";

const DIR = (inner) => `<span class="stage-dir">${inner}</span>`;
const CUE = (inner) => `<span class="audio-cue">${inner}</span>`;
const A = (href, inner) => `<a href="${href}" target="_blank" rel="noopener">${inner}</a>`;

async function read(bytes) {
  const parsed = await docxToRows(new File([bytes], "script.docx"));
  return {
    title: parsed.title,
    rows: parsed.rows.map((r) => ({
      v: r.visualText, a: r.audioText,
      pics: (r.imageRef ? [r.imageRef.sha256] : []).concat((r.moreImages || []).map((m) => m.imageRef ? m.imageRef.sha256 : m.links[0].href))
    }))
  };
}
const fromWord = (name) => read(readFileSync(new URL("./fixtures/" + name, import.meta.url)));
const beat = (v, a, ...pics) => ({ v, a, pics });

const LENS = A("https://en.wikipedia.org/wiki/Lens#History", "how lenses began");
const BENCH_AUDIO = "Forty dollars. " + DIR("beat") + " The meter's <em>dead</em>, the seals are <u>gone</u>, <s>sadly</s> and the <mark>shutter</mark> sticks.";
const SAID = "SFX: said out loud, not a cue.<br>See " + LENS + ".";

test("a script export that was edited and saved in Word reopens as its beats", async () => {
  const { title, rows } = await fromWord("splitpage-saved-in-word.docx");
  assert.equal(title, "Saved in Word");
  assert.equal(rows.length, 4, "the summary line under the title is no beat");
  assert.deepEqual(rows[0], beat("Wide on the workbench, the <strong>Pentax</strong> K1000 in frame.<br>B-roll: dust in the light", BENCH_AUDIO));
  assert.equal(rows[1].a, "Welcome back.<br>" + CUE("SFX: door slam") + "<br>" + CUE(DIR("SFX:") + " shutter") + "<br>Old oil has gone gummy.");
  assert.deepEqual(rows[2], beat("Close on the needle.", "Typed in Word."));
  assert.match(rows[3].a, /^SFX: said out loud, not a cue\.<br>/, "every cue is still marked, so this line is spoken");
});

test("a narration export that was edited and saved in Word reopens without its summary, scene lines and beat numbers", async () => {
  const { title, rows } = await fromWord("splitpage-saved-in-word-narration.docx");
  assert.equal(title, "Saved in Word");
  assert.deepEqual(rows.slice(0, 2), [beat("", BENCH_AUDIO), beat("", "Welcome back.<br>Old oil has gone gummy.")]);
  assert.match(rows[2].a, /^SFX: said out loud, not a cue\.<br>.*\. Typed in Word\.$/);
  assert.equal(rows.length, 3);
});

async function repacked(bytes, edit) {
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const entries = [];
  for (const name of zip.names) {
    const data = await zip.get(name);
    entries.push({ name, data: /^word\/(document|styles)\.xml$/.test(name) ? strBytes(edit(new TextDecoder().decode(data))) : data });
  }
  return zipWrite(entries);
}

test("an Audio direction typed into a Splitpage script in Word still becomes a stage direction", async () => {
  const fixture = readFileSync(new URL("./fixtures/splitpage-saved-in-word.docx", import.meta.url));
  const edited = await repacked(fixture, xml => xml.replace("Typed in Word.", "Read ((quietly)) aloud."));
  const { rows } = await read(edited);
  assert.deepEqual(rows[2], beat("Close on the needle.", "Read " + DIR("quietly") + " aloud."));
});

test("every style the exports write is still known by the id Word gives it when it saves", async () => {
  const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
  loadTestDocument(migrateRows({
    schema: 2, title: "Styles",
    rows: [{ id: "r0", status: "todo",
      visualText: '<span class="broll-key" data-broll-id="bs_1" contenteditable="false">B-roll:</span> dust, ' +
        '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp" contenteditable="false">Lamp</span>',
      audioText: cmt("c0", "Hello") + " " + DIR("beat") + " there.<br>" + CUE("SFX: " + DIR("door") + " slam ((now))") +
        "<br>SFX: spoken ((words))" }],
    comments: [{ id: "c0", rowId: "r0", field: "audioText", author: "Jo", createdAt: "2026-09-20T10:00:00Z", quotedText: "Hello", body: "Note.", replies: [] }]
  }));
  const narration = buildNarrationDocx(liveDoc(), { directions: true });
  const olderNarration = await repacked(narration, (xml) => xml.replace("Beat number", "Scene number"));
  for (const bytes of [buildDocx(...liveWithAssets()), narration, olderNarration]) {
    let renamed = 0;
    const ids = new Map();
    await repacked(bytes, (xml) => {
      for (const [, id, name] of xml.matchAll(/w:styleId="(Splitpage\w+)"><w:name w:val="([^"]+)"/g)) ids.set(id, name.replace(/ /g, ""));
      return xml;
    });
    const saved = await repacked(bytes, (xml) => xml.replace(/(w:(?:pStyle|rStyle|basedOn) w:val|w:styleId)="(Splitpage\w+)"/g, (all, attr, id) => {
      if (ids.get(id) !== id) renamed++;
      return attr + '="' + ids.get(id) + '"';
    }));
    assert.ok(renamed > 10, "the styles were renamed");
    const reopened = await read(saved);
    assert.match(reopened.rows[0].a, /SFX: spoken \(\(words\)\)/);
    assert.deepEqual(reopened, await read(bytes));
  }
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const para = (text, pPr) => "<w:p>" + (pPr || "") + '<w:r><w:t xml:space="preserve">' + text + "</w:t></w:r></w:p>";
const picture = (id) => '<w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="' + id + '"/></w:drawing></w:r>';
const cell = (inner) => "<w:tc>" + inner + "</w:tc>";
const row = (...cells) => "<w:tr>" + cells.map((c) => c.startsWith("<") ? c : cell(para(c))).join("") + "</w:tr>";
const table = (...rows) => "<w:tbl>" + rows.join("") + "</w:tbl>";
const control = (inner, sdtPr) => "<w:sdt><w:sdtPr>" + (sdtPr || "") + "</w:sdtPr><w:sdtContent>" + inner + "</w:sdtContent></w:sdt>";
const jpeg = (salt) => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 90, 0, 160, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt, 0xFF, 0xD9]);

const handMade = (body, more) => read(zipWrite([
  { name: "word/document.xml", data: strBytes("<w:document " + W + ' xmlns:r="' + REL + '"><w:body>' + body + "</w:body></w:document>") },
  { name: "word/_rels/document.xml.rels", data: strBytes('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    ["p1", "p2", "p3"].map((id) => '<Relationship Id="' + id + '" Type="' + REL + '/image" Target="media/' + id + '.jpeg"/>').join("") +
    '<Relationship Id="l1" Type="' + REL + '/hyperlink" Target="https://example.com/page" TargetMode="External"/>' +
    '<Relationship Id="l2" Type="' + REL + '/hyperlink" Target="https://example.com/page#top" TargetMode="External"/></Relationships>') },
  { name: "word/media/p1.jpeg", data: jpeg(1) }, { name: "word/media/p2.jpeg", data: jpeg(2) }, { name: "word/media/p3.jpeg", data: jpeg(3) },
  ...(more || [])
]));
const rowsOf = async (body) => (await handMade(body)).rows;
const words = (rows) => rows.map((r) => [r.v, r.a]);

test("a hand-authored Word file still imports typed double parentheses as a direction", async () => {
  assert.deepEqual(await rowsOf(para("Wait ((quietly)) here.")), [beat("", "Wait " + DIR("quietly") + " here.")]);
});

test("Word maps a merged visual and notes cell by its span in each column order", async () => {
  const merged = cell('<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + table(row("Follow the trail")) + para(""));
  for (const [head, data] of [
    [["Visual", "Notes", "Audio"], [merged, "The trail starts here."]],
    [["Notes", "Visual", "Audio"], [merged, "The trail starts here."]],
    [["Audio", "Visual", "Notes"], ["The trail starts here.", merged]],
    [["Audio", "Notes", "Visual"], ["The trail starts here.", merged]]
  ]) {
    assert.deepEqual(words(await rowsOf(table(row(...head), row(...data)))), [["Follow the trail", "The trail starts here."]], head.join(", "));
  }
  for (const [first, last, data] of [
    ["Visual", "Notes", ["Follow the trail", "The trail starts here.", "Tripod"]],
    ["Notes", "Visual", ["Tripod", "The trail starts here.", "Follow the trail"]]
  ]) {
    assert.deepEqual(words(await rowsOf(table(row(first, "Audio", last), row(...data)))), [["Follow the trail", "The trail starts here."]]);
  }
});

const spanned = (text, width) => cell('<w:tcPr><w:gridSpan w:val="' + width + '"/></w:tcPr>' + para(text));

test("Word keeps both cells when a border dragged in one row gives rows different spans", async () => {
  const data = row(spanned("Wide shot", 1), spanned("Welcome back.", 2));
  const dragged = row(spanned("Close up", 2), spanned("Second line.", 1));
  const expected = [["Wide shot", "Welcome back."], ["Close up", "Second line."]];
  assert.deepEqual(words(await rowsOf(table(data, dragged))), expected);
  assert.deepEqual(words(await rowsOf(table(dragged, data))), [...expected].reverse());
  for (const head of [row("Visual", "Audio"), row(spanned("Visual", 2), spanned("Audio", 1))]) {
    assert.deepEqual(words(await rowsOf(table(head, data, dragged))), expected);
  }
});

test("Word keeps Audio in its column when a merged cell has a slightly dragged border", async () => {
  const merged = row(spanned("Close up", 1), spanned("Second line.", 3));
  const expected = [["Wide shot", "Welcome back."], ["Close up", "Second line."]];
  const normal = row(spanned("Wide shot", 2), "Welcome back.", "Tripod");
  assert.deepEqual(words(await rowsOf(table(row(spanned("Visual", 2), "Audio", "Notes"), normal, merged))), expected);
  assert.deepEqual(words(await rowsOf(table(normal, merged))), expected);
  const audioFirst = row(spanned("Welcome back.", 2), "Wide shot", "Tripod");
  const mergedAudioFirst = row(spanned("Second line.", 1), spanned("Close up", 3));
  assert.deepEqual(words(await rowsOf(table(row(spanned("Audio", 2), "Visual", "Notes"), audioFirst, mergedAudioFirst))), expected);
});

test("Word keeps a label merged across the whole row, also when another column comes first", async () => {
  const label = row(spanned("Act one", 3));
  assert.deepEqual(words(await rowsOf(table(row("Scene", "Visual", "Audio"), label, row("1", "Wide shot", "Welcome back.")))),
    [["Act one", ""], ["Wide shot", "Welcome back."]]);
  assert.deepEqual(words(await rowsOf(table(row("Time", "Audio", "Visual"), label, row("0:05", "Welcome back.", "Wide shot")))),
    [["", "Act one"], ["Wide shot", "Welcome back."]]);
});

test("Word keeps both halves of a split cell with the column they were split from", async () => {
  const normal = row(spanned("Wide shot", 2), "Welcome back.");
  const split = row("Close up", "Insert", "Second line.");
  const expected = [["Wide shot", "Welcome back."], ["Close up<br>Insert", "Second line."]];
  assert.deepEqual(words(await rowsOf(table(row(spanned("Visual", 2), "Audio"), normal, split))), expected);
  assert.deepEqual(words(await rowsOf(table(normal, split, normal))), [...expected, expected[0]]);
});

test("Word keeps opening beats that start with column words", async () => {
  for (const first of [
    ["Camera stays on the sign.", "Audio matters more than you think."],
    ["Camera: hold here", "Audio: wait for the cue"],
    ["B-roll, skyline at dawn", "Narrator (V.O.): The city wakes."],
    ["Shot – wide of the park", "VO - Welcome to the park."]
  ]) {
    assert.deepEqual(words(await rowsOf(table(row(...first), row("Wide shot", "Welcome back.")))), [first, ["Wide shot", "Welcome back."]]);
  }
});

test("Word still reads a header that names its column twice, with the columns swapped", async () => {
  for (const [audio, visual] of [
    ["Audio Voiceover", "Video Visuals"], ["Audio Voice Over", "Visual Graphics"], ["Audio VO", "Visual and graphics"],
    ["Audio Dialogue", "Visuals on screen"], ["Audio SFX", "Video B-roll"], ["Audio: what we hear", "Visual: what we see"],
    ["Audio Transcript", "Shot #"], ["Audio Copy", "Screen capture"]
  ]) {
    assert.deepEqual(words(await rowsOf(table(row(audio, visual), row("Welcome back.", "Wide shot")))), [["Wide shot", "Welcome back."]], audio + ", " + visual);
  }
});

const HEADER_LABELS = {
  visual: ["Visual", "Visuals", "Visual descriptions", "Visual details", "Visual reference", "Visual effects", "Visual notes",
    "Visual Aids", "Visual Graphics", "Visual (what we see)", "Visual: what we see", "Visual - on screen", "Visual / B-roll",
    "Visual and graphics", "Visual elements", "Visuals on screen", "Video", "Video Visuals", "Video footage", "Video B-roll",
    "Shot", "Shot #", "Shot no.", "Shot size", "Shot list", "Shot type", "Shot description", "Camera", "Camera setup", "Camera angle",
    "Camera movement", "Picture", "Image/Video", "B-roll footage", "Screen text", "Screen capture", "Screen Action",
    "Action description", "Graphics on screen"],
  audio: ["Audio", "Audio: narration", "Audio: what we hear", "Audio instructions", "Audio + Music", "Audio [VO]", "Audio (VO)",
    "Audio / V.O.", "Audio Voiceover", "Audio Voice Over", "Audio VO", "Audio Dialogue", "Audio Narration", "Audio SFX",
    "Audio Transcript", "Audio Copy", "Audio and Sound Effects", "Audio - Music", "Audio & SFX", "Audio notes", "Script",
    "Script section", "Script (spoken)", "Script Copy", "Voice Over", "Voice-over", "VO Script", "Voiceover Script",
    "Narration Text", "Narration or dialogue", "Narrator Lines", "Dialogue / VO", "Speech", "Lines", "Copy Deck"]
};

test("Word skips a header row of labels and keeps its columns, Audio first or beside Scene and Time", async () => {
  const pairs = [...HEADER_LABELS.visual.map(label => [label, "Audio"]), ...HEADER_LABELS.audio.map(label => ["Visual", label])];
  for (const [visual, audio] of pairs.map(pair => pair.map(label => label.replace("&", "&amp;")))) {
    const two = table(row(audio, visual), row("Welcome back.", "Wide shot"));
    const four = table(row("Scene", visual, audio, "Time"), row("1", "Wide shot", "Welcome back.", "0:05"));
    for (const body of [two, four]) assert.deepEqual(words(await rowsOf(body)), [["Wide shot", "Welcome back."]], audio + ", " + visual);
  }
});

test("Word brings in a longer header row as a beat and still keeps its columns", async () => {
  for (const [visual, audio] of [["Visual", "Narration or dialogue and more"], ["Visual: what the viewer sees", "Audio"]]) {
    assert.deepEqual(words(await rowsOf(table(row("Scene", audio, visual), row("1", "Welcome back.", "Wide shot")))),
      [[visual, audio], ["Wide shot", "Welcome back."]]);
  }
});

test("Word still maps qualified headers and colons in a reordered table with a vertical merge", async () => {
  const start = cell('<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + para("Wide shot"));
  const continuation = cell('<w:tcPr><w:vMerge/></w:tcPr>' + para(""));
  assert.deepEqual(words(await rowsOf(table(
    row("Audio:", "Shot description (optional)", "Notes"),
    row("Welcome back.", start, "Tripod"),
    row("Second line.", continuation, "Tripod")
  ))), [["Wide shot", "Welcome back."], ["", "Second line."]]);
});

test("Word headings keep their pictures, including the document title and a picture-only heading", async () => {
  const heading = (text, ...ids) => para(text, '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>')
    .replace(/<\/w:p>$/, ids.map(picture).join("") + "</w:p>");
  const { title, rows } = await handMade(heading("Workshop", "p1") + para("Welcome.") +
    heading("The bench", "p2", "p3", "p2") + heading("", "p1") + para("Start here."));
  assert.equal(title, "Workshop");
  assert.deepEqual(words(rows), [["", ""], ["", "Welcome."], ["<strong>The bench</strong>", ""], ["", ""], ["", "Start here."]]);
  assert.deepEqual(rows.map((r) => r.pics.length), [1, 0, 2, 1, 0]);
  assert.deepEqual(rows[0].pics, rows[3].pics);
});

test("a table inside a Word cell reads across each nested row between the surrounding paragraphs", async () => {
  const inner = table(row("First", "Second"), row(cell(para("Third") + table(row("Fourth")) + para("Fifth")), "Sixth"));
  const visual = cell(para("Before") + control(inner) + para("After"));
  const audio = cell(table(row("Spoken", "in order")) + para("Then this."));
  assert.deepEqual(words(await rowsOf(table(row("Visual", "Audio"), row(visual, audio)))), [
    ["Before<br>First<br>Second<br>Third<br>Fourth<br>Fifth<br>Sixth<br>After", "Spoken<br>in order<br>Then this."]
  ]);
});

test("nested Word cells do not displace the outer columns that already hold the script", async () => {
  const index = (n) => cell(table(row(n)) + para(""));
  const script = table(row(index("1"), "Host", "Welcome"), row(index("2"), "Room", "Hi"));
  assert.deepEqual(words(await rowsOf(script)), [["Host", "Welcome"], ["Room", "Hi"]]);
});

test("words in a nested Word table do not make the outer row a heading", async () => {
  const nested = cell(table(row("Camera"), row("Host")) + para(""));
  const script = table(row(nested, "Script"), row("Host", "Welcome"));
  assert.deepEqual(words(await rowsOf(script)), [["Camera<br>Host", "Script"], ["Host", "Welcome"]]);
});

test("an outer Word heading row with a nested caption keeps that row and still maps the columns", async () => {
  const visual = cell(para("Visual") + table(row("Opening frame")) + para(""));
  const script = table(row("Audio", visual), row("Welcome", "Host"));
  assert.deepEqual(words(await rowsOf(script)), [["Visual<br>Opening frame", "Audio"], ["Host", "Welcome"]]);
});

test("Word keeps the first row's captions and pictures even when the captions name the columns", async () => {
  const caption = (text, id) => cell(para(text) + "<w:p>" + picture(id) + "</w:p>");
  const rows = await rowsOf(table(row(caption("Script", "p1"), caption("Camera", "p2")), row("Welcome.", "Shelf")));
  assert.deepEqual(words(rows), [["Camera", "Script"], ["Shelf", "Welcome."]]);
  assert.deepEqual(rows.map((r) => r.pics.length), [2, 0]);
  const withNote = await rowsOf(table(row("Audio", "Visual", caption("Opening frame", "p3")), row("Welcome.", "Shelf", "Notes")));
  assert.deepEqual(words(withNote), [["Visual<br>Opening frame", "Audio"], ["Shelf", "Welcome."]]);
  assert.deepEqual(withNote.map((r) => r.pics.length), [1, 0]);
  assert.deepEqual(words(await rowsOf(table(row("Visual", "Audio"), row("Shelf", "Welcome.")))), [["Shelf", "Welcome."]]);
});

test("someone else's Word file keeps its words when its own styles share a name with ours", async () => {
  const style = (type, id, name) => '<w:style w:type="' + type + '" w:styleId="' + id + '"><w:name w:val="' + name + '"/></w:style>';
  const styles = "<w:styles " + W + ">" + style("paragraph", "Documentdetails", "Document details") + style("character", "Beatnumber", "Beat number") + "</w:styles>";
  const body = para("Kept line.", '<w:pPr><w:pStyle w:val="Documentdetails"/></w:pPr>') +
    '<w:p><w:r><w:rPr><w:rStyle w:val="Beatnumber"/></w:rPr><w:t>Four</w:t></w:r><w:r><w:t xml:space="preserve"> to the floor.</w:t></w:r></w:p>';
  const { rows } = await handMade(body, [{ name: "word/styles.xml", data: strBytes(styles) }]);
  assert.deepEqual(words(rows), [["", "Kept line."], ["", "Four to the floor."]]);
});

test("a paragraph and a table cell in a content control are read where they stand, without Word's own prompts", async () => {
  const { rows } = await fromWord("word-controls-tables-pictures.docx");
  const spoken = rows.map((r) => r.a);
  assert.equal(spoken[1], "This block came from a template form.");
  assert.deepEqual(spoken.slice(2, 4), ["Before the empty control.", "After the empty control."]);
  assert.deepEqual(words(rows.slice(-2)), [["", "Hello."], ["Shelf", "Tools."]]);
  assert.doesNotMatch(JSON.stringify(rows), /Click or tap/);
  const pictureControl = (sdtPr) => control("<w:p>" + picture("p1") + "</w:p>", sdtPr + "<w:picture/>");
  assert.deepEqual((await rowsOf(pictureControl("") + para("Hello."))).map((r) => r.pics.length), [1]);
  assert.deepEqual((await rowsOf(pictureControl("<w:showingPlcHdr/>") + para("Hello."))).map((r) => r.pics.length), [0]);
});

test("a table, a row, a cell or a paragraph inside a control or custom XML is read, however deep it sits", async () => {
  const custom = (inner) => '<w:customXml w:element="part"><w:customXmlPr/>' + inner + "</w:customXml>";
  const head = row("Visual", "Audio");
  assert.deepEqual(words(await rowsOf(control(table(head, row("Shot", "Line."))) + custom(para("Then this.")))), [["Shot", "Line."], ["", "Then this."]]);
  assert.deepEqual(words(await rowsOf(table(head, control(control(row("One", "First.")) + control(row("Two", "Second."))), custom(row("Three", "Third."))))),
    [["One", "First."], ["Two", "Second."], ["Three", "Third."]]);
  assert.deepEqual(words(await rowsOf(table(head, row(custom(cell(control(para("Shot")) + para("wide"))), "Line.")))), [["Shot<br>wide", "Line."]]);
});

test("Word's own table of contents stays out, and a control that holds one keeps the rest", async () => {
  const toc = control(para("Contents") + para("Opening 1"), "<w:docPartObj><w:docPartGallery w:val=\"Table of Contents\"/></w:docPartObj>");
  assert.deepEqual(words(await rowsOf(toc + para("Hello."))), [["", "Hello."]]);
  assert.deepEqual(words(await rowsOf(control(toc + para("Hello.")))), [["", "Hello."]]);
});

test("a one-column table, a boxed note and a picture storyboard from Word are read", async () => {
  const { rows } = await fromWord("word-controls-tables-pictures.docx");
  assert.deepEqual(rows.slice(5, -3), [
    beat("", "Welcome back."), beat("", "Today we drill."),
    beat("", "A boxed note follows."), beat("", "Remember the safety line."),
    beat("", "A storyboard follows."), beat("", "We open on the bench.", THREE), beat("", "Then the drill.", FOUR)
  ]);
});

for (const [head, v, a] of [
  ["Visuals", "Line one", ""], ["B-roll:", "Line one", ""], ["Narration", "", "Line one"], ["Voice over", "", "Line one"],
  ["VO", "", "Line one"], ["Audio (VO)", "", "Line one"]
]) {
  test("a one-column table headed " + head + " fills that column", async () => {
    assert.deepEqual(words(await rowsOf(table(row(head), row("Line one")))), [[v, a]]);
  });
}

test("a one-column table that starts with a sentence, and a box that holds one word, lose nothing", async () => {
  for (const first of ["Action! We roll.", "Lines are open.", "Script - read it slowly", "Copy that.", "Camera, lights"]) {
    assert.deepEqual(words(await rowsOf(table(row(first), row("Line one")))), [["", first], ["", "Line one"]]);
  }
  assert.deepEqual((await rowsOf(table(row("Speech")))).length, 1);
});

test("a table that holds only pictures keeps them, a row at a time, and an empty table adds nothing", async () => {
  const pics = (...ids) => row(...ids.map((id) => cell("<w:p>" + picture(id) + "</w:p>")));
  const rows = await rowsOf(table(pics("p1", "p2"), pics("p3")) + table(row("", "")));
  assert.deepEqual(rows.map((r) => [r.v, r.a, r.pics.length]), [["", "", 2], ["", "", 1]]);
  assert.equal(new Set(rows.flatMap((r) => r.pics)).size, 3);
});

test("a storyboard whose first caption is a column word keeps that picture and caption", async () => {
  const frame = (id, caption) => row(cell("<w:p>" + picture(id) + "</w:p>"), caption);
  const beats = async (...tableRows) => (await rowsOf(table(...tableRows))).map((r) => [r.v, r.a, r.pics.length]);
  assert.deepEqual(await beats(frame("p1", "Camera"), frame("p2", "Lens"), frame("p3", "Script")), [["", "Camera", 1], ["", "Lens", 1], ["", "Script", 1]]);
  assert.deepEqual(await beats(row(cell("<w:p>" + picture("p1") + "</w:p>" + para("Screen"))), row("Then the drill.")), [["", "Screen", 1], ["", "Then the drill.", 0]]);
  assert.deepEqual(await beats(row("", "Visual"), frame("p1", "Lens")), [["Lens", "", 1]], "a heading above the pictures is still a heading");
});

test("a picture that Track Changes deleted, replaced or moved away stays out, in a paragraph and in a table cell", async () => {
  const [kept] = await rowsOf("<w:p>" + picture("p1") + "</w:p>");
  assert.equal(kept.pics.length, 1);
  for (const tag of ["w:del", "w:moveFrom"]) {
    const gone = "<" + tag + ' w:id="1">' + picture("p2") + "</" + tag + ">";
    const second = "<w:p>" + picture("p1") + gone + "</w:p>";
    const replaced = "<w:p>" + gone + '<w:ins w:id="2">' + picture("p1") + "</w:ins></w:p>";
    for (const paragraph of [second, replaced]) {
      assert.deepEqual(await rowsOf(paragraph), [kept]);
      assert.deepEqual((await rowsOf(table(row(cell(paragraph), "Line.")))).map((r) => r.pics), [kept.pics]);
    }
    assert.deepEqual(await rowsOf("<w:p>" + gone + "</w:p>"), []);
  }
});

test("a non-breaking hyphen from Word is read as a hyphen", async () => {
  const { rows } = await fromWord("word-controls-tables-pictures.docx");
  assert.equal(rows[0].a, "A full-frame T-shirt.");
});

test("every picture in one Word paragraph comes in, once each", async () => {
  const { rows } = await fromWord("word-controls-tables-pictures.docx");
  assert.deepEqual(rows[4], beat("", "Spoken over both pictures.", ONE, TWO));
  const shared = await rowsOf("<w:p>" + picture("p1") + picture("p2") + picture("p1") + picture("p3") + "</w:p>");
  assert.deepEqual(shared.map((r) => new Set(r.pics).size + "/" + r.pics.length), ["3/3"]);
  const onBeat = await rowsOf(para("[Bench]") + "<w:p>" + picture("p1") + picture("p2") + "</w:p>" + para("Hello."));
  assert.deepEqual(onBeat.map((r) => [r.v, r.a, r.pics.length]), [["[Bench]", "Hello.", 2]]);
});

test("a link saved in Word keeps the part after its #, in the words and in the gallery", async () => {
  const { rows } = await fromWord("splitpage-saved-in-word.docx");
  assert.equal(rows.at(-1).a, SAID);
  const card = rows.at(-3);
  assert.deepEqual([card.v, card.pics], ["Title card over the montage.", [ONE, "https://vimeo.com/76979871#t=30s"]]);
  const link = (attrs) => "<w:p><w:hyperlink " + attrs + "><w:r><w:t>here</w:t></w:r></w:hyperlink></w:p>";
  assert.deepEqual(words(await rowsOf(link('r:id="l1" w:anchor="part"') + link('r:id="l2" w:anchor="part"') + link('w:anchor="part"'))), [
    ["", A("https://example.com/page#part", "here")], ["", A("https://example.com/page#top", "here")], ["", "here"]
  ]);
});
