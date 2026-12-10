import { projection } from "../../core/text/runs.ts";
import type { TextServices } from "../../application/text/services.ts";

type StoredTextServices = Pick<TextServices<HTMLElement>, "fromHtml" | "storedHtmlFromDom">;

const SELECTION_START = String.fromCharCode(0xe000);
const SELECTION_END = String.fromCharCode(0xe001);

function storedCellText(text: StoredTextServices, html: string): string {
  return projection(text.fromHtml(text.storedHtmlFromDom(html), { media: true }));
}

function cellPartHtml(cellEl: Element, bound: (range: Range) => void): string {
  const range = cellEl.ownerDocument.createRange();
  range.selectNodeContents(cellEl);
  bound(range);
  const box = cellEl.ownerDocument.createElement("div");
  box.appendChild(range.cloneContents());
  return box.innerHTML;
}

export function storedSelection(text: StoredTextServices, cellEl: Element, selected: Range): { text: string; from: number; to: number } {
  const stored = storedCellText(text, cellEl.innerHTML);
  const before = cellPartHtml(cellEl, function (r) { r.setEnd(selected.startContainer, selected.startOffset); });
  const inside = cellPartHtml(cellEl, function (r) {
    r.setStart(selected.startContainer, selected.startOffset);
    r.setEnd(selected.endContainer, selected.endOffset);
  });
  const after = cellPartHtml(cellEl, function (r) { r.setStart(selected.endContainer, selected.endOffset); });
  const marked = storedCellText(text, before + SELECTION_START + inside + SELECTION_END + after);
  const from = marked.indexOf(SELECTION_START);
  const to = marked.indexOf(SELECTION_END) - 1;
  const mapped = from !== -1 && to >= from && stored.indexOf(SELECTION_START) === -1 && stored.indexOf(SELECTION_END) === -1 &&
    marked.replace(SELECTION_START, "").replace(SELECTION_END, "") === stored;
  // why: a selection that does not land on one range of the text the cell stores gets an empty range, which tags nothing
  return mapped ? { text: stored, from: from, to: to } : { text: stored, from: 0, to: 0 };
}
