import "../../../../src/test/_dom.mjs";
import "../../../../src/test/_preferences-started.mjs";
import "../../../../src/test/_export-services-started.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { currentDocument } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { parseImportRows } from "../../../../src/adapters/formats/import-text.ts";
import { sanitizeHtml } from "../../../../src/bootstrap/richtext.ts";
import { normalizeImportedRows } from "../../../../src/adapters/formats/import-rows.ts";
import { toMarkdownDoc } from "../../../../src/adapters/formats/export-text.ts";
import { exportDocumentOf } from "../../../../src/bootstrap/wiring/export-capture.ts";
import { loadTestDocument } from "../../../../src/test/_document.mjs";
import { EDITED_DOCUMENT, NEAR_MISS_BASE, nearMissPastes, oneCharacterEdits, readingDigest } from "./stacked-edits.mjs";

const [mode, file, source] = process.argv.slice(2);
const digest = (text) => readingDigest(normalizeImportedRows(parseImportRows(text, "twocolumn"), sanitizeHtml).map((r) => [r.visualText, r.audioText]));
if (mode === "export") {
  const { signStackedMarkdown } = await import("../../../../src/adapters/formats/stacked-markdown.ts");
  loadTestDocument(migrateRows(JSON.parse(JSON.stringify(EDITED_DOCUMENT))));
  const markdown = toMarkdownDoc(exportDocumentOf(currentDocument()));
  const lines = NEAR_MISS_BASE.split("\n");
  const nearMissBase = signStackedMarkdown(lines, lines.findIndex((l) => l.startsWith("_")));
  writeFileSync(file, JSON.stringify({ seed: 1903, markdown, nearMissBase }, null, 1) + "\n");
} else {
  const fixture = JSON.parse(readFileSync(file, "utf8"));
  const read = oneCharacterEdits(fixture.markdown, fixture.seed).map((e) => digest(e.text));
  const nearMissRead = nearMissPastes(fixture.nearMissBase).map(digest);
  writeFileSync(file, JSON.stringify({ source, seed: fixture.seed, markdown: fixture.markdown, read, nearMissBase: fixture.nearMissBase, nearMissRead }, null, 1) + "\n");
}
