import { sliceCell } from "../../core/text/edits.ts";
import { cellLength, normalizeCell, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

export function clipboardEndsInBlock(body: Element): boolean {
  let last = body.lastChild;
  while (last && (last.nodeType === 8 || (last.nodeType === 3 && !/\S/.test(last.nodeValue as string)))) {
    body.removeChild(last);
    last = body.lastChild;
  }
  if (last?.nodeType !== 1) return false;
  const element = last as Element;
  return /^(P|DIV|H[1-6]|LI)$/.test(element.tagName) ||
    ((element.tagName === "UL" || element.tagName === "OL") && element.lastElementChild?.tagName === "LI");
}

export function clipboardContent(cell: Run[], endsInBlock: boolean, fallback: () => string): { cell: Run[]; text: string | null } {
  const trimmed = endsInBlock && projection(cell).slice(-1) === "\n" ? sliceCell(cell, 0, cellLength(cell) - 1) : cell;
  if (cellLength(trimmed)) return { cell: trimmed, text: null };
  const text = fallback();
  return { cell: normalizeCell([{ text: text, marks: {} }]), text: text };
}
