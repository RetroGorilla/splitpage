export function setTagsOpen(toolbar: HTMLElement, open: boolean): void {
  toolbar.setAttribute("data-tags-open", String(open));
  markEditButton(toolbar.ownerDocument);
}

export function markEditButton(doc: Document): void {
  doc.getElementById("tag-edit-action")?.toggleAttribute("data-tags-over", doc.querySelector('.mini-toolbar[data-tags-open="true"]') !== null);
}
