import type { DocumentView } from "../../../src/application/session/document-session.ts";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import type { BrollEntry } from "../../../src/core/production/broll.ts";
import type { PresentedProductionEntry } from "../../../src/core/production/index.ts";
import { tagCategory } from "../../../src/core/production/looks.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

export function sidekickDocument(): DocumentView {
  return migrateRows({
    title: "Sidekick",
    rows: [
      { id: "a", audioText: "Forty dollars at a flea market.", visualText: "Wide on the camera" },
      { id: "b", audioText: "Let's fix it." },
      { id: "c", audioText: "" }
    ],
    people: [{ id: "p1", name: "Sam" }],
    comments: [
      { id: "c1", rowId: "a", field: "audioText", quotedText: "Forty dollars", author: "Ada", body: "<b>Too</b> fast", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "c2", rowId: "a", field: "audioText", quotedText: "flea market", author: "Ada", body: "Done", resolved: true, createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "c3", rowId: "b", field: "audioText", quotedText: "fix", author: "Jo", body: "Shorter", createdAt: "2026-01-01T00:00:00.000Z" }
    ]
  }, fakeMigration().ports);
}

function entry(key: string, cat: string, name: string, rows: readonly string[], status: string, owner = ""): PresentedProductionEntry {
  const look = tagCategory(cat);
  if (!look) throw new Error("no category " + cat);
  return {
    key, id: null, cat: look, name, orphaned: false, owner, notes: name === "Pentax" ? "Borrow from Jo" : "", status,
    mentions: rows.map((rowId, rowIndex) => ({ rowId, rowIndex, field: "visualText", text: name }))
  } as unknown as PresentedProductionEntry;
}

export const SIDEKICK_ENTRIES: readonly PresentedProductionEntry[] = [
  entry("prop:pentax", "prop", "Pentax", ["a", "b"], "needed", "p1"),
  entry("location:market", "location", "Flea market", ["a"], "have"),
  entry("vfx:price", "vfx", "Price counter", ["a"], "sourcing"),
  entry("sound:bell", "sound", "Shop bell", ["b"], "needed")
];

export const SIDEKICK_SHOTS: readonly BrollEntry[] = [
  { id: "s1", rowId: "a", shotNumber: "A.1.1", desc: "Hands on the strap", name: undefined, status: "unshot", reshoot: false, location: "Market", owner: "p1", notes: "", audioRef: "Forty dollars" },
  { id: "s2", rowId: "a", shotNumber: "A.1.2", desc: "Price tag", name: undefined, status: "shot", reshoot: true, location: "", owner: "", notes: "Out of focus", audioRef: "" },
  { id: "s3", rowId: "b", shotNumber: "A.2.1", desc: "Toolkit", name: undefined, status: "shot", reshoot: false, location: "", owner: "", notes: "", audioRef: "" }
] as unknown as readonly BrollEntry[];

export function plainText(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

export function numberingOf(doc: DocumentView) {
  return deriveDocumentNumbering(doc);
}
