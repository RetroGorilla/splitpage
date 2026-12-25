import type { DocumentView } from "../../application/session/document-session.ts";

import { idMap } from "../../core/document/id-map.ts";

export function syncAnchorResolvedClasses(doc: { readonly comments: DocumentView["comments"] } | null, page: Document) {
  if (!doc) return;
  const resolvedIds = idMap<boolean>();
  doc.comments.forEach(function (c) { if (c.resolved) resolvedIds[c.id] = true; });
  // why: finding each script area by its id first keeps the anchor search out of the rest of the page
  page.querySelectorAll("#rows, #writer-doc").forEach(function (area) {
    area.querySelectorAll(".cmt-anchor").forEach(function (el) {
      const id = el.getAttribute("data-cmt");
      el.classList.toggle("resolved", !!resolvedIds[id as string]);
    });
  });
}
