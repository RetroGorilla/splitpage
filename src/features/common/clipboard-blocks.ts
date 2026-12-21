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

function lastContent(element: Element, preserved: boolean): ChildNode | undefined {
  return Array.from(element.childNodes).filter(node => node.nodeType !== 8 && (preserved || !isFormattingSpace(node))).pop();
}

const layoutBreaks = new WeakSet<Node>();

function endsInLine(element: Element): boolean {
  if (/^(P|DIV)$/.test(element.tagName)) return true;
  if (!/^(H[1-6]|LI|UL|OL)$/.test(element.tagName)) return false;
  const last = lastContent(element, false);
  return !!last && (layoutBreaks.has(last) || (last.nodeType === 1 && endsInLine(last as Element)));
}

export function clipboardInlineSpaces(body: Element, plain: () => string): string {
  let last = body.lastChild;
  while (last?.nodeType === 8) last = last.previousSibling;
  const spaces = last?.nodeType === 3 ? last.nodeValue : null;
  const inline = last?.previousSibling;
  return spaces && /^ +$/.test(spaces) && inline?.nodeType === 1 && !isBlock(inline) && plain().endsWith(spaces) ? spaces : "";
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

const WRAPPERS = "blockquote, pre, article, section, header, footer, main, aside, nav, figure";
const BLOCKS = "div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, table, colgroup, thead, tbody, tfoot, tr, td, th, " + WRAPPERS;
const BLOCK_TAG = /^(DIV|P|H[1-6]|UL|OL|LI|TABLE|COLGROUP|THEAD|TBODY|TFOOT|TR|TD|TH|BLOCKQUOTE|PRE|ARTICLE|SECTION|HEADER|FOOTER|MAIN|ASIDE|NAV|FIGURE)$/;
const PARAGRAPH_TAG = /^(DIV|P)$/;
const LINE_TAG = /^(DIV|P|H[1-6]|LI)$/;
const HEADING_OR_ITEM = /^(H[1-6]|LI)$/;
const CELL_TAG = /^(TD|TH)$/;
const PRESERVED_TAG = /^(PRE|TEXTAREA|LISTING|XMP|PLAINTEXT)$/;
const PRESERVED_STYLE = /white-space(?:-collapse)?\s*:\s*(?:pre|break-spaces|preserve)/i;

function isFormattingSpace(node: Node): boolean {
  return node.nodeType === 3 && /^[\t\n\f\r ]+$/.test(node.nodeValue ?? "");
}

function dropTableIndentation(table: HTMLTableElement, scenes: boolean): void {
  [table, ...Array.from(table.querySelectorAll("colgroup, thead, tbody, tfoot, tr"))].forEach(part => {
    Array.from(part.childNodes).forEach(node => { if (isFormattingSpace(node)) node.remove(); });
  });
  if (scenes) return;
  table.querySelectorAll("td br, th br").forEach(br => {
    const next = br.nextSibling;
    if (next?.nodeType === 3 && !preservesSpace(next)) (next as Text).data = (next as Text).data.replace(/^[\t\n\f\r ]+/, "");
  });
}

function isBlock(node: Node | undefined): boolean {
  return node?.nodeType === 1 && BLOCK_TAG.test((node as Element).tagName);
}

function isLaidOutTable(node: Node): node is HTMLTableElement {
  return node.nodeType === 1 && (node as Element).tagName === "TABLE" && !(node as Element).closest("a");
}

function preservesSpace(node: Node): boolean {
  for (let element = node.nodeType === 1 ? node as Element : node.parentElement; element; element = element.parentElement) {
    if (PRESERVED_TAG.test(element.tagName) || PRESERVED_STYLE.test(element.getAttribute("style") ?? "")) return true;
  }
  return false;
}

function leafBeside(node: Node, root: Element, forward: boolean): Node | null {
  let current = node;
  for (let sibling = forward ? current.nextSibling : current.previousSibling; !sibling;
    sibling = forward ? current.nextSibling : current.previousSibling) {
    const parent = current.parentElement;
    if (!parent || parent === root || CELL_TAG.test(parent.tagName)) return null;
    current = parent;
  }
  current = (forward ? current.nextSibling : current.previousSibling) as Node;
  for (let inner = forward ? current.firstChild : current.lastChild; inner && !isBlock(current);
    inner = forward ? current.firstChild : current.lastChild) current = inner;
  return current;
}

function trimSpaceBeside(separator: Node, root: Element, forward: boolean): void {
  for (let node = leafBeside(separator, root, forward); node && node.nodeType !== 1; node = leafBeside(node, root, forward)) {
    if (node.nodeType !== 3) continue;
    if (preservesSpace(node)) return;
    const text = node as Text;
    const kept = forward ? text.data.replace(/^[\t\n\f\r ]+/, "") : text.data.replace(/[\t\n\f\r ]+$/, "");
    if (kept !== text.data) text.data = kept;
    if (kept) return;
  }
}

function dropFormattingSpace(parent: Element, preserved: boolean): void {
  const kids = Array.from(parent.childNodes);
  const firstContent = kids.findIndex(node => node.nodeType === 1 || (node.nodeType === 3 && !isFormattingSpace(node)));
  const startsWithBlock = isBlock(kids[firstContent]);
  let afterBlock = false;
  kids.forEach((node, index) => {
    if (node.nodeType === 3) {
      if (preserved || !isFormattingSpace(node)) afterBlock = false;
      else if (afterBlock || (startsWithBlock && index < firstContent)) node.remove();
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
  if (element.matches("table[data-splitpage-scenes]")) return false;
  if (HEADING_OR_ITEM.test(element.tagName) || isLaidOutTable(element)) return true;
  return !/^(BR|IMG)$/.test(element.tagName) && edgeOnOwnLine(element, last);
}

function breakPreservedLines(body: Element): void {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (/[\n\r]/.test(node.nodeValue ?? "") && preservesSpace(node)) texts.push(node as Text);
  }
  texts.forEach(text => {
    const pieces: (string | Element)[] = [];
    text.data.split(/\r\n|[\n\r]/).forEach((line, index) => {
      if (index > 0) pieces.push(body.ownerDocument.createElement("br"));
      if (line) pieces.push(line);
    });
    text.replaceWith(...pieces);
  });
}

function hasContentBefore(node: Node, block: Element): boolean {
  for (let current = node; current !== block; current = current.parentNode as Node) {
    for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) if (hasContent(sibling)) return true;
  }
  return false;
}

function textBeforeBreaks(br: Node, block: Element): boolean {
  let node = br;
  for (;;) {
    let previous = node.previousSibling;
    while (!previous) {
      const parent = node.parentNode;
      if (!parent || parent === block || isBlock(parent)) return false;
      node = parent;
      previous = node.previousSibling;
    }
    for (node = previous; node.nodeType === 1 && (node as Element).tagName !== "BR" && !isBlock(node) && node.lastChild;) {
      node = node.lastChild;
    }
    if (node.nodeType === 3 && node.nodeValue && (!isFormattingSpace(node) || preservesSpace(node))) return true;
    if (node.nodeType === 1 && ((node as Element).tagName === "IMG")) return true;
    if (isBlock(node)) return false;
  }
}

function dropClosingBreaks(body: Element): void {
  body.querySelectorAll("div, p").forEach(block => {
    let last = lastContent(block, preservesSpace(block));
    while (last?.nodeType === 1 && !isBlock(last) && (last as Element).tagName !== "BR") {
      last = lastContent(last as Element, preservesSpace(last));
    }
    // why: a browser draws no empty line for the break that closes a paragraph's text; a block of breaks alone
    // keeps them all, since the sanitizer gives it no break of its own before it
    if (last?.nodeType === 1 && (last as Element).tagName === "BR" && textBeforeBreaks(last, block)) last.remove();
  });
}

function renameWrappers(body: Element): Element[] {
  return Array.from(body.querySelectorAll(WRAPPERS), element => {
    const div = body.ownerDocument.createElement("div");
    const style = element.getAttribute("style");
    if (element.tagName === "PRE") div.setAttribute("style", (style ? style + ";" : "") + "white-space: pre");
    else if (style !== null) div.setAttribute("style", style);
    div.append(...Array.from(element.childNodes));
    element.replaceWith(div);
    return div;
  });
}

function unwrapLastParagraphs(body: Element): void {
  Array.from(body.querySelectorAll("div, p")).reverse().forEach(element => {
    const last = lastContent(element, preservesSpace(element));
    if (last?.nodeType === 1 && PARAGRAPH_TAG.test((last as Element).tagName) && !PRESERVED_STYLE.test((last as Element).getAttribute("style") ?? "")) {
      last.replaceWith(...Array.from(last.childNodes));
    }
  });
}

export function layoutClipboardBlocks(body: Element): PasteLines | null {
  if (!body.querySelector(BLOCKS)) return null;
  dropFormattingSpace(body, false);
  breakPreservedLines(body);
  const doc = body.ownerDocument;
  const separators: { node: Node; forward: boolean }[] = [];
  function lead(element: Element): void {
    const br = doc.createElement("br");
    element.prepend(br);
    separators.push({ node: br, forward: false });
  }
  // why: The sanitizer ends only div and p with a break, so these wrappers take that shape to get their own line,
  // and a paragraph that ends in another paragraph gives its break to the one around it.
  const wrappers = renameWrappers(body);
  dropClosingBreaks(body);
  const wrapperEdges = lineEdges(body);
  const led = new Set<Element>();
  wrappers.forEach(wrapper => {
    const parent = wrapper.parentElement;
    if (parent && led.has(parent) && !hasContentBefore(wrapper, parent)) return;
    if (wrapperEdges.before(wrapper) === "text") led.add(wrapper);
  });
  led.forEach(lead);
  unwrapLastParagraphs(body);
  const pasted = { startsLine: edgeOnOwnLine(body, false), endsLine: edgeOnOwnLine(body, true) };
  const edges = lineEdges(body);
  const lines = Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6, li"), element => {
    const next = edges.after(element);
    return { element, lead: edges.before(element) === "text", trail: edges.contentEnd(element) !== "break" && next !== "empty" && next !== "closed" };
  });
  const tables = Array.from(body.querySelectorAll("table")).filter(isLaidOutTable).map(table => ({
    table, filled: edges.endOf(table) !== "empty", lead: edges.before(table) === "text", trail: edges.after(table) === "text"
  }));
  lines.forEach(({ element, lead: leads, trail }) => {
    if (leads) lead(element);
    if (trail) {
      const br = doc.createElement("br");
      element.append(br);
      layoutBreaks.add(br);
      separators.push({ node: br, forward: true });
    }
  });
  tables.forEach(({ table, filled, lead: leads, trail }) => {
    if (leads && filled) {
      const br = doc.createElement("br");
      table.before(br);
      separators.push({ node: br, forward: false });
    }
    if (trail && filled) {
      const br = doc.createElement("br");
      table.after(br);
      separators.push({ node: br, forward: true });
    }
    // why: Splitpage's own scene copy keeps what the writer typed: spaces after a line break and the tab before an
    // empty column.
    const scenes = table.hasAttribute("data-splitpage-scenes");
    dropTableIndentation(table, scenes);
    Array.from(table.rows).forEach((row, index) => {
      const cells = Array.from(row.cells);
      const lastFilled = cells.map(cell => trimCellEnd(cell)).lastIndexOf(true);
      const lastTab = scenes ? cells.length - 1 : lastFilled;
      cells.forEach((cell, column) => {
        if (column > 0 && column <= lastTab) cell.prepend("\t");
        else if (column === 0 && index > 0) cell.prepend(doc.createElement("br"));
      });
    });
  });
  body.querySelectorAll("div, p").forEach(paragraph => separators.push({ node: paragraph, forward: true }));
  separators.forEach(({ node, forward }) => trimSpaceBeside(node, body, forward));
  return pasted;
}

export function withoutBlockEnd(cell: Run[], endsInBlock: boolean): Run[] {
  return endsInBlock && projection(cell).slice(-1) === "\n" ? sliceCell(cell, 0, cellLength(cell) - 1) : cell;
}

export function clipboardContent(cell: Run[], endsInBlock: boolean, fallback: () => string, spaces = ""): { cell: Run[]; text: string | null } {
  const trimmed = withoutBlockEnd(cell, endsInBlock);
  // why: clipboard padding must not mask the plain fallback when decoding removes all the inline text.
  if (spaces && !endsInBlock && /\S/.test(projection(trimmed))) {
    return { cell: normalizeCell([...trimmed, { text: spaces, marks: {} }]), text: null };
  }
  if (cellLength(trimmed)) return { cell: trimmed, text: null };
  const text = fallback();
  return { cell: normalizeCell([{ text: text, marks: {} }]), text: text };
}
