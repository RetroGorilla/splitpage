import type { DocumentView } from "../../application/session/document-session.ts";

import { idMap } from "../../core/document/id-map.ts";

export function syncAnchorResolvedClasses(doc: { readonly comments: DocumentView["comments"] } | null, page: Document) {
  if (!doc) return;
  const open = idMap<boolean>();
  doc.comments.forEach(function (c) { const at = c.anchorId || c.id; open[at] = open[at] || !c.resolved; });
  doc.comments.forEach(function (c) { open[c.id] ??= !c.resolved; });
  // why: finding each script area by its id first keeps the anchor search out of the rest of the page
  page.querySelectorAll("#rows, #writer-doc, #prompter-content").forEach(function (area) {
    area.querySelectorAll(".cmt-anchor").forEach(function (el) {
      const state = open[el.getAttribute("data-cmt") as string];
      el.classList.toggle("resolved", state === false);
      // why: Undo of a comment leaves its mark on words a co-writer moved meanwhile
      el.classList.toggle("stray", state === undefined);
    });
  });
}
