import { archivedBeats, expandArchived } from "../../core/document/archive.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { cssAttr } from "../common/dom.ts";
import type { CommentStatePorts } from "./ports.ts";

export function commentAnchorQuotes(doc: Pick<DocumentView, "rows"> & Readonly<Record<string, unknown>>,
  inertBody: CommentStatePorts["text"]["inertBody"]) {
  const archived = new Set<string>();
  let rows = doc.rows;
  const archive = archivedBeats(doc);
  if (archive.length) {
    const active = new Set(rows.map(row => row.id));
    const distinct = archive.filter(row => {
      if (archived.has(row.id) || active.has(row.id)) return false;
      archived.add(row.id);
      return true;
    });
    rows = expandArchived({ ...doc, archivedBeats: distinct }).rows;
  }
  const quotes = new Map<string, string[]>();
  for (const row of rows) {
    for (const html of [row.visualText, row.audioText]) {
      if (typeof html !== "string" || !html.includes("cmt-anchor")) continue;
      for (const span of inertBody(html).querySelectorAll(".cmt-anchor[data-cmt]")) {
        const id = span.getAttribute("data-cmt");
        if (!id || span.parentElement?.closest('.cmt-anchor[data-cmt="' + cssAttr(id) + '"]')) continue;
        const pieces = quotes.get(id) ?? [];
        pieces.push(span.textContent ?? "");
        quotes.set(id, pieces);
      }
    }
  }
  return { archived, quotes };
}
