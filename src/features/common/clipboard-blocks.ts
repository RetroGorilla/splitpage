import { sliceCell } from "../../core/text/edits.ts";
import type { PasteLines } from "../../core/text/edits.ts";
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

function endsInLine(element: Element): boolean {
  return /^(P|DIV|H[1-6]|LI)$/.test(element.tagName) ||
    ((element.tagName === "UL" || element.tagName === "OL") && element.lastElementChild?.tagName === "LI");
}

export function clipboardEndsInBlock(body: Element): boolean {
  const wrapper = beforeTrailingBreaks(body.lastChild);
  if (wrapper?.matches('b[id^="docs-internal-guid-"]')) {
    const lastParagraph = beforeTrailingBreaks(wrapper.lastChild);
    if (lastParagraph && endsInLine(lastParagraph)) {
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
  return last?.nodeType === 1 && endsInLine(last as Element);
}

type LineEdge = "empty" | "break" | "text";

const BLOCKS = "div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, table, colgroup, thead, tbody, tfoot, tr, td, th, " +
  "blockquote, pre, article, section";
const BLOCK_TAG = /^(DIV|P|H[1-6]|UL|OL|LI|TABLE|COLGROUP|THEAD|TBODY|TFOOT|TR|TD|TH|BLOCKQUOTE|PRE|ARTICLE|SECTION)$/;
const PARAGRAPH_TAG = /^(DIV|P)$/;
const LINE_TAG = /^(DIV|P|H[1-6]|LI)$/;
const HEADING_OR_ITEM = /^(H[1-6]|LI)$/;
const CELL_TAG = /^(TD|TH)$/;
const PRESERVED_TAG = /^(PRE|TEXTAREA|LISTING|XMP|PLAINTEXT)$/;
const PRESERVED_STYLE = /white-space(?:-collapse)?\s*:\s*(?:pre|break-spaces|preserve)/i;

function isFormattingSpace(node: Node): boolean {
  return node.nodeType === 3 && /^[\t\n\f\r ]+$/.test(node.nodeValue ?? "");
}

function isBlock(node: Node | undefined): boolean {
  return node?.nodeType === 1 && BLOCK_TAG.test((node as Element).tagName);
}

function isLaidOutTable(node: Node): node is HTMLTableElement {
  return node.nodeType === 1 && (node as Element).tagName === "TABLE" && !(node as Element).closest("a");
}

function trimBesideBlocks(text: Text, afterBlock: boolean, beforeBlock: boolean): void {
  let value = text.data;
  if (afterBlock) value = value.replace(/^[\t\n\f\r ]+/, "");
  if (beforeBlock) value = value.replace(/[\t\n\f\r ]+$/, "");
  if (value !== text.data) text.data = value;
}

function dropFormattingSpace(parent: Element, preserved: boolean): void {
  const kids = Array.from(parent.childNodes);
  const firstContent = kids.findIndex(node => node.nodeType === 1 || (node.nodeType === 3 && !isFormattingSpace(node)));
  const startsWithBlock = isBlock(kids[firstContent]);
  let afterBlock = false;
  kids.forEach((node, index) => {
    if (node.nodeType === 3) {
      const beforeBlock = isBlock(node.nextSibling ?? undefined);
      if (preserved) {
        afterBlock = false;
      } else if (isFormattingSpace(node)) {
        if (afterBlock || beforeBlock || (startsWithBlock && index < firstContent)) node.remove();
      } else {
        trimBesideBlocks(node as Text, afterBlock, beforeBlock);
        afterBlock = false;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    afterBlock = isBlock(element);
    dropFormattingSpace(element, preserved || PRESERVED_TAG.test(element.tagName) ||
      PRESERVED_STYLE.test(element.getAttribute("style") ?? ""));
  });
}

function lineEdges(root: Element) {
  const ends = new Map<Node, LineEdge>();
  const starts = new Map<Node, LineEdge>();
  function leaf(node: Node): LineEdge | null {
    if (node.nodeType === 3) return node.nodeValue && !isFormattingSpace(node) ? "text" : "empty";
    if (node.nodeType !== 1) return "empty";
    const tag = (node as Element).tagName;
    if (tag === "BR") return "break";
    return tag === "IMG" ? "text" : null;
  }
  function contentEnd(parent: Node): LineEdge {
    for (let node = parent.lastChild; node; node = node.previousSibling) {
      const edge = endOf(node);
      if (edge !== "empty") return edge;
    }
    return "empty";
  }
  function contentStart(parent: Node): LineEdge {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      const edge = startOf(node);
      if (edge !== "empty") return edge;
    }
    return "empty";
  }
  function elementEnd(element: Element): LineEdge {
    if (LINE_TAG.test(element.tagName)) return "break";
    const inner = contentEnd(element);
    return isLaidOutTable(element) && inner !== "empty" ? "text" : inner;
  }
  function elementStart(element: Element): LineEdge {
    if (HEADING_OR_ITEM.test(element.tagName)) return "break";
    const inner = contentStart(element);
    if (isLaidOutTable(element)) return inner === "empty" ? "empty" : "break";
    return LINE_TAG.test(element.tagName) && inner === "empty" ? "break" : inner;
  }
  function endOf(node: Node): LineEdge {
    let edge = ends.get(node);
    if (edge === undefined) {
      edge = leaf(node) ?? elementEnd(node as Element);
      ends.set(node, edge);
    }
    return edge;
  }
  function startOf(node: Node): LineEdge {
    let edge = starts.get(node);
    if (edge === undefined) {
      edge = leaf(node) ?? elementStart(node as Element);
      starts.set(node, edge);
    }
    return edge;
  }
  function before(node: Node): LineEdge {
    for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
      const edge = endOf(sibling);
      if (edge !== "empty") return edge;
    }
    const parent = node.parentElement;
    if (!parent || parent === root || CELL_TAG.test(parent.tagName)) return "empty";
    const outer = before(parent);
    return HEADING_OR_ITEM.test(parent.tagName) && outer === "text" ? "break" : outer;
  }
  function after(node: Node): LineEdge | "closed" {
    for (let sibling = node.nextSibling; sibling; sibling = sibling.nextSibling) {
      const edge = startOf(sibling);
      if (edge !== "empty") return edge;
    }
    const parent = node.parentElement;
    if (!parent || parent === root || CELL_TAG.test(parent.tagName)) return "empty";
    if (PARAGRAPH_TAG.test(parent.tagName)) return "closed";
    return LINE_TAG.test(parent.tagName) ? "break" : after(parent);
  }
  return { before, after, contentEnd, endOf };
}

function trimCellEnd(parent: Element): boolean {
  for (let node = parent.lastChild; node;) {
    const previous: ChildNode | null = node.previousSibling;
    if (node.nodeType === 3 && !isFormattingSpace(node) && node.nodeValue) return true;
    if (node.nodeType === 1) {
      const element = node as Element;
      const tag = element.tagName;
      if (tag === "IMG" || tag === "TABLE") return true;
      if (tag === "BR") {
        element.remove();
      } else if (tag === "P" || tag === "DIV") {
        if (!trimCellEnd(element)) {
          element.remove();
        } else {
          element.replaceWith(...Array.from(element.childNodes));
          return true;
        }
      } else if (trimCellEnd(element)) {
        return true;
      }
    }
    node = previous;
  }
  return false;
}

function hasContent(node: Node): boolean {
  if (node.nodeType === 3) return !!node.nodeValue && !isFormattingSpace(node);
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return /^(BR|IMG)$/.test(element.tagName) || /[^\t\n\f\r ]/.test(element.textContent ?? "") || !!element.querySelector("br, img");
}

function edgeOnOwnLine(parent: Element, last: boolean): boolean {
  const kids = Array.from(parent.childNodes).filter(hasContent);
  const node = last ? kids[kids.length - 1] : kids[0];
  if (node?.nodeType !== 1) return false;
  const element = node as Element;
  if (HEADING_OR_ITEM.test(element.tagName) || isLaidOutTable(element)) return true;
  return !/^(BR|IMG)$/.test(element.tagName) && edgeOnOwnLine(element, last);
}

function renameWrappers(body: Element): void {
  body.querySelectorAll("blockquote, pre, article, section").forEach(element => {
    const div = body.ownerDocument.createElement("div");
    div.append(...Array.from(element.childNodes));
    element.replaceWith(div);
  });
}

function unwrapNestedParagraphs(body: Element): void {
  body.querySelectorAll("div, p").forEach(element => {
    const last = Array.from(element.childNodes).filter(node => node.nodeType !== 8 && !isFormattingSpace(node)).pop();
    if (last?.nodeType === 1 && PARAGRAPH_TAG.test((last as Element).tagName)) element.replaceWith(...Array.from(element.childNodes));
  });
}

export function layoutClipboardBlocks(body: Element): PasteLines | null {
  if (!body.querySelector(BLOCKS)) return null;
  dropFormattingSpace(body, false);
  // why: The sanitizer ends only div and p with a break, so these wrappers take that shape to get their own line,
  // and a paragraph that ends in another paragraph leaves the one break to it.
  renameWrappers(body);
  unwrapNestedParagraphs(body);
  const pasted = { startsLine: edgeOnOwnLine(body, false), endsLine: edgeOnOwnLine(body, true) };
  const edges = lineEdges(body);
  const lines = Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6, li"), element => {
    const next = edges.after(element);
    return { element, lead: edges.before(element) === "text", trail: edges.contentEnd(element) !== "break" && next !== "empty" && next !== "closed" };
  });
  const tables = Array.from(body.querySelectorAll("table")).filter(isLaidOutTable).map(table => ({
    table, filled: edges.endOf(table) !== "empty", lead: edges.before(table) === "text", trail: edges.after(table) === "text"
  }));
  const doc = body.ownerDocument;
  lines.forEach(({ element, lead, trail }) => {
    if (lead) element.prepend(doc.createElement("br"));
    if (trail) element.append(doc.createElement("br"));
  });
  tables.forEach(({ table, filled, lead, trail }) => {
    if (lead && filled) table.before(doc.createElement("br"));
    if (trail && filled) table.after(doc.createElement("br"));
    Array.from(table.rows).forEach((row, index) => {
      const cells = Array.from(row.cells);
      cells.forEach(cell => trimCellEnd(cell));
      cells.forEach((cell, column) => {
        if (column > 0) cell.prepend("\t");
        else if (index > 0) cell.prepend(doc.createElement("br"));
      });
    });
  });
  return pasted;
}

export function withoutBlockEnd(cell: Run[], endsInBlock: boolean): Run[] {
  return endsInBlock && projection(cell).slice(-1) === "\n" ? sliceCell(cell, 0, cellLength(cell) - 1) : cell;
}

export function clipboardContent(cell: Run[], endsInBlock: boolean, fallback: () => string): { cell: Run[]; text: string | null } {
  const trimmed = withoutBlockEnd(cell, endsInBlock);
  if (cellLength(trimmed)) return { cell: trimmed, text: null };
  const text = fallback();
  return { cell: normalizeCell([{ text: text, marks: {} }]), text: text };
}
