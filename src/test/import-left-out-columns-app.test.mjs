import { bootApp, closeApp, rewireRunningApp, untilSettled as until } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

await bootApp();

const { exportAssetsNow } = await import("../adapters/formats/export-assets.ts");

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildCsv, csvToRows } = await import("../adapters/formats/csv.ts");
const { buildDocx, docxToRows } = await import("../adapters/formats/docx.ts");
const { toMarkdownTableDoc } = await import("../adapters/formats/export-text.ts");
const { parseImportRows } = await import("../adapters/formats/import-text.ts");
const { zipWrite } = await import("../adapters/formats/zip.ts");
const { strBytes } = await import("../adapters/formats/bytes.ts");
const { leftOutNotice } = await import("../application/effects/left-out-columns.ts");
const { useDesktopForTest, restoreDesktop } = await import("../adapters/desktop/desktop-port.ts");
const { makeFakeDesktopBackend } = await import("../adapters/desktop/fake-desktop.ts");
const { localFilesOwner } = await import("../bootstrap/wiring/local-files.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { loadTestDocument } = await import("./_document.mjs");

after(() => { restoreDesktop(); closeApp(); });

const cell = (text) => '<w:tc><w:p><w:r><w:t xml:space="preserve">' + text + "</w:t></w:r></w:p></w:tc>";
const wordFile = (rows) => new File([zipWrite([{ name: "word/document.xml", data: strBytes(
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr/>' +
  rows.map((row) => "<w:tr>" + row.map(cell).join("") + "</w:tr>").join("") + "</w:tbl></w:body></w:document>") }])], "table.docx");

const tabbed = (rows) => rows.map((row) => row.join("\t")).join("\n");
const piped = ([head, ...body]) => [head, head.map(() => "---"), ...body].map((row) => "| " + row.join(" | ") + " |").join("\n");
const commaed = (rows) => rows.map((row) => row.join(",")).join("\n");

const readers = {
  sheet: (rows, note) => parseImportRows(tabbed(rows), "twocolumn", note),
  markdown: (rows, note) => parseImportRows(piped(rows), "twocolumn", note),
  csv: (rows, note) => csvToRows(commaed(rows), note),
  word: (rows, note) => docxToRows(wordFile(rows), undefined, note)
};

async function namedBy(read, rows) {
  const names = [];
  await read(rows, (found) => names.push(...found));
  return names;
}

test("every table reader names the headed columns whose words it left out", async () => {
  const rows = [
    ["#", "Visual", "Audio", "Actor", "Music", "Notes", "Props"],
    ["1", "Wide shot", "Hello.", "Sam", "Strings", "", "-"],
    ["2", "Close up", "Goodbye.", "Ann", "", "", "N/A"]
  ];
  for (const [name, read] of Object.entries(readers)) {
    assert.deepEqual(await namedBy(read, rows), ["Actor", "Music"], name);
  }
});

test("no column is named when nothing with content was left out", async () => {
  for (const rows of [
    [["Visual", "Audio"], ["Wide shot", "Hello."]],
    [["Visual", "Audio", "Notes"], ["Wide shot", "Hello.", ""]],
    [["Shot", "Visual", "Audio"], ["A.1", "Wide shot", "Hello."]]
  ]) {
    for (const [name, read] of Object.entries(readers)) assert.deepEqual(await namedBy(read, rows), [], name + " " + rows[0].join("|"));
  }
});

test("a table with no heading row names nothing", async () => {
  const rows = [["Wide shot", "Hello.", "Sam"], ["Close up", "Goodbye.", "Ann"]];
  for (const name of ["sheet", "csv", "word"]) assert.deepEqual(await namedBy(readers[name], rows), [], name);
});

test("Splitpage's own table exports come back with nothing to name", async () => {
  loadTestDocument(migrateRows({ title: "Own", docId: "d" + "7".repeat(32), rows: [
    { id: "r1", visualText: "Wide shot", audioText: "Hello.", status: "todo" },
    { id: "r2", visualText: "Close up", audioText: "Goodbye.", status: "todo" }
  ] }));
  const names = [], note = (found) => names.push(...found);
  const doc = () => exportDocumentOf(currentDocument());
  csvToRows(buildCsv(doc()), note);
  parseImportRows(toMarkdownTableDoc(doc(), { export: true, beats: 7 }), "twocolumn", note);
  await docxToRows(new File([buildDocx(doc(), exportAssetsNow(doc()))], "own.docx"), undefined, note);
  assert.deepEqual(names, []);
});

test("the notice shortens a long list and a long heading", () => {
  assert.equal(leftOutNotice([]), "");
  assert.equal(leftOutNotice(["Actor"]), "Left out column: “Actor”.");
  assert.equal(leftOutNotice(["Actor", "Music", "Actor"]), "Left out columns: “Actor”, “Music”.");
  assert.equal(leftOutNotice(["A", "B", "C", "D", "E", "F"]), "Left out columns: “A”, “B”, “C”, “D” and 2 more.");
  assert.ok(leftOutNotice(["Everything the second unit asked us to remember"]).length < 60);
});

const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].map((t) => t.textContent);
const clearToasts = () => { document.getElementById("toast-host").textContent = ""; };
const CSV = "Visual,Audio,Actor,Music\nWide shot,Hello.,Sam,Strings";

async function importControls() {
  return (await import("../bootstrap/wiring/imports.ts")).importControls();
}

test("the Import window says which columns a pasted sheet left out, and nothing for a sheet it takes whole", async () => {
  const controls = await importControls();
  for (const [text, expected] of [
    [tabbed([["Visual", "Audio", "Actor"], ["Wide shot", "Hello.", "Sam"]]), "Imported 1 beat. Left out column: “Actor”."],
    [tabbed([["Visual", "Audio"], ["Wide shot", "Hello."]]), "Imported 1 beat."]
  ]) {
    clearToasts();
    controls.openImportModal();
    document.getElementById("import-textarea").value = text;
    document.querySelector('input[name="import-split"][value="twocolumn"]').checked = true;
    document.getElementById("import-confirm").click();
    assert.ok(toasts().some((said) => said.includes(expected) && said.includes("Left out") === expected.includes("Left out")),
      "told: " + toasts().join(" | "));
  }
});

test("the Import window says which columns a chosen CSV file left out", async () => {
  const controls = await importControls();
  clearToasts();
  controls.openImportModal();
  await controls.importDocumentSource().open({ kind: "import", file: new File([CSV], "table.csv") });
  document.getElementById("import-confirm").click();
  assert.ok(toasts().some((said) => said.includes("Imported 1 beat. Left out columns: “Actor”, “Music”.")), "told: " + toasts().join(" | "));
});

test("opening a CSV file says which columns it left out", async () => {
  const fake = makeFakeDesktopBackend({ history: true });
  const id = fake._addFile("table.csv", CSV);
  useDesktopForTest(fake);
  await rewireRunningApp({});
  fake.openFileDialog = () => Promise.resolve({ id, name: "table.csv" });
  clearToasts();
  await localFilesOwner().openLocalFile();
  await until(() => toasts().some((said) => said.includes("Opened table.csv")));
  assert.ok(toasts().some((said) => said.includes("as a new document. Left out columns: “Actor”, “Music”.")), "told: " + toasts().join(" | "));
});
