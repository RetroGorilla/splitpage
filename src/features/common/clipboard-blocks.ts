import { sliceCell } from "../../core/text/edits.ts";
import { cellLength, normalizeCell, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

function isDocsPadding(node: Node): boolean {
  return node.nodeType === 8 || (node.nodeType === 3 && /^[\t\n\f\r ]*$/.test(node.nodeValue ?? ""));
}

function beforeTrailingBreaks(node: ChildNode | null): Element | null {
  while (node && (isDocsPadding(node) || (node as Element).tagName === "BR")) node = node.previousSibling;
  return node?.nodeType === 1 ? node as Element : null;
}

function removeTrailingPadding(element: Element): void {
  for (let node = element.nextSibling; node;) {
    const next = node.nextSibling;
    if (isDocsPadding(node)) node.remove();
    node = next;
  }
}

export function clipboardEndsInBlock(body: Element): boolean {
  const wrapper = beforeTrailingBreaks(body.lastChild);
  if (wrapper?.matches('b[id^="docs-internal-guid-"]')) {
    const lastParagraph = beforeTrailingBreaks(wrapper.lastChild);
    if (lastParagraph?.matches("p, div")) {
      removeTrailingPadding(lastParagraph);
      removeTrailingPadding(wrapper);
      return true;
    }
  }
  let last = body.lastChild;
  while (last && (last.nodeType === 8 || (last.nodeType === 3 && !/\S/.test(last.nodeValue as string)))) {
    body.removeChild(last);
    last = body.lastChild;
  }
  return !!(last && last.nodeType === 1 && ((last as Element).tagName === "P" || (last as Element).tagName === "DIV"));
}

export function clipboardContent(cell: Run[], endsInBlock: boolean, fallback: () => string): { cell: Run[]; text: string | null } {
  const trimmed = endsInBlock && projection(cell).slice(-1) === "\n" ? sliceCell(cell, 0, cellLength(cell) - 1) : cell;
  if (cellLength(trimmed)) return { cell: trimmed, text: null };
  const text = fallback();
  return { cell: normalizeCell([{ text: text, marks: {} }]), text: text };
}
