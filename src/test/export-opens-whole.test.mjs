import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import markdownit from "markdown-it";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { loadTestDocument } from "./_document.mjs";
import { zipRead } from "../adapters/formats/zip.ts";
import { buildDocx } from "../adapters/formats/docx.ts";
import { buildBreakdownXlsx, buildScriptXlsx } from "../adapters/formats/xlsx.ts";
import { toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { buildScriptPrintPage } from "../adapters/formats/script-print.ts";
import { parseImportRows } from "../adapters/formats/import-text.ts";
import { exportServices } from "../application/export/services.ts";

const { intern } = await import("../adapters/storage/02c-blobs.ts");
const { captureExportDocument } = await import("../bootstrap/wiring/export-capture.ts");
const { exportAssetsNow } = await import("../adapters/formats/export-assets.ts");
const liveDoc = () => captureExportDocument();
const liveWithAssets = () => { const doc = liveDoc(); return [doc, exportAssetsNow(doc)]; };

const SCRIPT = {
  schema: 5, title: "Whole", docId: "d" + "7".repeat(32),
  rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }],
  comments: []
};

before(() => bootApp(JSON.stringify(SCRIPT)), { timeout: 5000 });
after(closeApp);

function load(change) {
  loadTestDocument(migrateRows(Object.assign(structuredClone(SCRIPT), change)));
}

async function parts(bytes) {
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const out = {};
  for (const name of zip.names) {
    if (/\.(xml|rels)$/.test(name)) out[name] = new TextDecoder().decode(await zip.get(name));
  }
  return out;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function png(width, height) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4);
    data.copy(out, 8);
    let c = 0xffffffff;
    for (const x of out.subarray(4, 8 + data.length)) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
    out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk("IEND", Buffer.alloc(0))]));
}

test("no XML part of a Word or Excel file holds a character XML forbids", async () => {
  const text = "a\uFFFEb\uFFFFc";
  load({ title: text, rows: [{ id: "r1", visualText: text, audioText: text, status: "todo" }] });
  for (const bytes of [buildDocx(...liveWithAssets()), buildScriptXlsx(liveDoc())]) {
    const all = await parts(bytes);
    for (const [name, xml] of Object.entries(all)) assert.doesNotMatch(xml, /[\uFFFE\uFFFF]/, name);
    assert.ok(Object.values(all).some((xml) => xml.includes("abc")), "the text around them stays");
  }
});

test("Word keeps every beat picture inside the page, in its own shape", async () => {
  const sizes = [[300, 2400], [200, 3000]];
  const [first, second] = sizes.map(([w, h]) => intern(png(w, h)));
  load({ rows: [{ id: "r1", visualText: "Tall", audioText: "One.", status: "todo", imageRef: first, moreImages: [{ imageRef: second }] }] });
  const xml = (await parts(buildDocx(...liveWithAssets())))["word/document.xml"];
  const drawn = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(drawn.length, 2);
  const pageBody = (15840 - 2 * 1260) * 635;
  drawn.forEach(([cx, cy], i) => {
    assert.ok(cy < pageBody * 0.9, "picture " + (i + 1) + " is " + cy + " EMU high");
    assert.ok(Math.abs(cy / cx - sizes[i][1] / sizes[i][0]) < 0.01, "picture " + (i + 1) + " keeps its shape");
  });
});

test("Markdown comment text stays text to a CommonMark reader, in both shapes", () => {
  const said = ["<old intro> and <b-cam>", "[ref]: https://example.com", "# not a heading", "```js hidden", "a *star* <!-- hides",
    "`*.mp4` `<b>` `_draft_`", "- - -", "![image](shot.png)"];
  const comment = (id, body, quotedText, replies = []) =>
    ({ id, rowId: "r1", field: "audioText", author: "Ann", body, quotedText, createdAt: "2026-10-31T00:00:00Z", replies });
  load({
    rows: [{ id: "r1", visualText: "Wide", audioText: '<span class="cmt-anchor" data-cmt="c1">One.</span>', status: "todo" }],
    comments: [comment("c1", said.map((s) => s.replace(/</g, "&lt;")).join("<br>"), "&lt;quoted> words `*.mov`",
      [{ id: "p1", author: "Bo", body: "[why]: because &lt;reply&gt; `*.wav`", createdAt: "2026-10-31T01:00:00Z" }]),
      comment("c2", "SECOND COMMENT", "")]
  });
  const [doc, assets] = liveWithAssets();
  const reader = markdownit({ html: true });
  for (const md of [toMarkdownDoc(doc, { assets }), toMarkdownTableDoc(doc, { export: true, assets })]) {
    const page = new window.DOMParser().parseFromString(reader.render(md), "text/html");
    page.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
    const seen = page.body.textContent.replace(/\s+/g, " ");
    for (const words of [...said, "<quoted> words `*.mov`", "[why]: because <reply> `*.wav`", "SECOND COMMENT"]) assert.ok(seen.includes(words), words);
    const rows = parseImportRows(md, "twocolumn");
    assert.equal(rows.length, 1);
    assert.match(rows[0].audioText, /One\./);
  }
});

function footerOf(page) {
  const css = /@bottom-left \{ content: "([^"]*)"/.exec(page)[1];
  return css.replace(/\\([0-9a-f]+) /g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

test("a long title is shortened in the PDF footer by whole characters", () => {
  const long = "How we filmed the harbour at night and what went wrong on the way there ".repeat(4).trim();
  load({ title: long });
  const [doc, assets] = liveWithAssets();
  const footer = footerOf(buildScriptPrintPage({ doc, assets, services: exportServices() }));
  assert.ok(footer.length <= 90, footer);
  assert.ok(footer.endsWith("…") && long.startsWith(footer.slice(0, -1)), footer);
  load({ title: "港".repeat(120) });
  const [wide, pictures] = liveWithAssets();
  assert.equal(footerOf(buildScriptPrintPage({ doc: wide, assets: pictures, services: exportServices() })), "港".repeat(44) + "…");
});

test("a cell longer than Excel allows is cut and the export says so", { timeout: 5000 }, async () => {
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  load({ rows: [{ id: "r1", visualText: "Wide", audioText: "word ".repeat(7000), status: "todo" }] });
  const files = localFileMenuControls();
  const made = await files.buildFileData("xlsx", files.exportBaseName());
  assert.equal(made.warnings.length, 1);
  assert.match(made.warnings[0], /^1 cell was longer than Excel allows \(32,767 characters\) and cut short in .*\.xlsx\.$/);
  load({});
  assert.deepEqual((await files.buildFileData("xlsx", files.exportBaseName())).warnings, []);
});

test("Excel reads an underscore escape in a script as the characters typed", async () => {
  const typed = "_x0041_ _x005F_ _x0041_x0042_ snake_case";
  load({
    rows: [{ id: "r1", visualText: typed, audioText: "One.", status: "todo" }],
    productionTags: [{ id: "t1", category: "props", name: typed, status: "needed", notes: typed }]
  });
  for (const build of [buildScriptXlsx, buildBreakdownXlsx]) {
    const xml = (await parts(build(liveDoc())))["xl/sharedStrings.xml"];
    const strings = [...new window.DOMParser().parseFromString(xml, "application/xml").getElementsByTagName("t")]
      .map((t) => t.textContent.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
    assert.ok(strings.includes(typed), strings.join(" | "));
  }
});
