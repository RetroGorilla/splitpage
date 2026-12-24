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
  const holders = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const html of [row.visualText, row.audioText]) {
      if (typeof html !== "string" || !html.includes("cmt-anchor")) continue;
      for (const span of inertBody(html).querySelectorAll(".cmt-anchor[data-cmt]")) {
        const id = span.getAttribute("data-cmt");
        if (!id || span.parentElement?.closest('.cmt-anchor[data-cmt="' + cssAttr(id) + '"]')) continue;
        const pieces = quotes.get(id) ?? [];
        pieces.push(span.textContent ?? "");
        quotes.set(id, pieces);
        holders.set(id, (holders.get(id) ?? new Set()).add(row.id));
      }
    }
  }
  // why: a split in Format 4 leaves the record naming the beat the words were in, so the marks say where they are now
  function place(anchorId: string, rowId: string) {
    const held = [...holders.get(anchorId) ?? [rowId]];
    const live = held.filter(id => !archived.has(id));
    const at = (live.includes(rowId) ? rowId : live[0]) ?? held[0] ?? rowId;
    return { rowId: at, archived: archived.has(at) };
  }
  return { quotes, place };
}
