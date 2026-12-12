import { BROLL_MARKER_RE, brollMarkerOffset } from "../../core/document/broll.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { anchorBrollCell, brollAnchorTodo, planBrollAnchorsInState } from "../../core/production/broll.ts";
import type { BrollState } from "../../core/production/broll.ts";
import { toHtml } from "../../core/text/html.ts";
import { holdsMedia } from "../../core/text/runs.ts";

import type { IdSource } from "../../core/document/ports.ts";
import type { DocumentRow, ValidatedDocument } from "../../core/document/validated.ts";
import type { FieldHtml, ProductionReaders } from "../../core/production/ports.ts";
import type { Frozen } from "../../core/document/freeze.ts";
import type { Run } from "../../core/text/runs.ts";

interface HtmlLine {
  nodes: Node[];
  br: Node | null;
}

interface BrollAnchorPorts {
  readers: ProductionReaders;
  ids: IdSource;
  cellOf: (html: FieldHtml) => Frozen<Run[]>;
  scriptCellOf: (html: FieldHtml) => Frozen<Run[]>;
  inertBody: (html: FieldHtml) => HTMLElement;
  sanitize: (html: string) => string;
  declined: (id: string) => boolean;
}
export function brollHtmlLines(body: HTMLElement): HtmlLine[] {
  hoistNestedBrs(body);
  const kids: Node[] = Array.from(body.childNodes);
  const lines: HtmlLine[] = [];
  let start = 0;
  kids.forEach(function (n, i) {
    if (n.nodeType === 1 && (n as Element).tagName === "BR") {
      lines.push({ nodes: kids.slice(start, i), br: n });
      start = i + 1;
    }
  });
  lines.push({ nodes: kids.slice(start), br: null });
  for (const line of lines) line.nodes = shotNodes(body, line.nodes);
  return lines;
}

function hoistNestedBrs(body: HTMLElement): void {
  let guard = 0;
  while (guard++ < 1000) {
    const brs = body.getElementsByTagName("br");
    let br: HTMLBRElement | null = null;
    for (let i = 0; i < brs.length; i++) {
      const candidate = brs[i];
      if (candidate && candidate.parentNode !== body) { br = candidate; break; }
    }
    if (!br) return;
    const parent = br.parentNode as Node;
    const grand = parent.parentNode;
    if (!grand) return;
    const tail = parent.cloneNode(false);
    while (br.nextSibling) tail.appendChild(br.nextSibling);
    parent.removeChild(br);
    const ref = parent.nextSibling;
    grand.insertBefore(br, ref);
    if (tail.childNodes.length) grand.insertBefore(tail, ref);
  }
}

function brollHtmlLineText(nodes: readonly Node[]): string {
  return brollLineTextNodes(nodes).map(node => node.data).join("");
}

export function brollKeyHtml(id: string, text: string): string {
  return '<span class="broll-key" data-broll-id="' + escapeHtml(id) +
    '" contenteditable="false">' + escapeHtml(text) + '</span>';
}

function brollLineTextNodes(nodes: readonly Node[], atomAt?: (index: number) => void): Text[] {
  const out: Text[] = [];
  (function walk(list: ArrayLike<Node>): void {
    for (let i = 0; i < list.length; i++) {
      const n = list[i] as Node;
      if (n.nodeType === 3) out.push(n as Text);
      else if (n.nodeType === 1) {
        if ((n as Element).matches("img, .video-embed-card, .who-anchor")) atomAt?.(out.length);
        else walk(n.childNodes);
      }
    }
  })(nodes);
  return out;
}

function shotNodes(body: HTMLElement, nodes: Node[]): Node[] {
  let firstAtom = Infinity;
  const texts = brollLineTextNodes(nodes, index => { firstAtom = Math.min(firstAtom, index); });
  let text = "", key = -1;
  for (const node of texts) {
    if (key < 0 && node.parentElement?.closest(".broll-key")) key = text.length;
    text += node.data;
  }
  let offset = brollMarkerOffset(text, key);
  if (offset < 0) return nodes;
  if (offset === 0) {
    if (firstAtom > texts.findIndex(node => node.data.trim())) return nodes;
    offset = text.length - text.trimStart().length;
  }
  for (const node of texts) {
    if (offset >= node.length) { offset -= node.length; continue; }
    let first: Node = node;
    if (offset) {
      node.before(body.ownerDocument.createTextNode(node.data.slice(0, offset)));
      node.data = node.data.slice(offset);
    }
    while (first.parentNode && first.parentNode !== body) {
      const parent = first.parentNode;
      if (first.previousSibling) {
        const prefix = parent.cloneNode(false);
        while (parent.firstChild && parent.firstChild !== first) prefix.appendChild(parent.firstChild);
        parent.parentNode?.insertBefore(prefix, parent);
      }
      first = parent;
    }
    return nodes.slice(nodes.indexOf(first));
  }
  return nodes;
}

function brollPruneEmpty(el: Node | null, body: HTMLElement): void {
  while (el && el !== body && el.parentNode && !el.childNodes.length) {
    const parent: ParentNode = el.parentNode;
    parent.removeChild(el);
    el = parent;
  }
}

function brollWrapHtmlLine(body: HTMLElement, line: HtmlLine, id: string): boolean {
  const m = BROLL_MARKER_RE.exec(brollHtmlLineText(line.nodes));
  if (!m) return false;
  let left = m[0].length;
  brollLineTextNodes(line.nodes).forEach(function (t) {
    if (left <= 0) return;
    const val = t.nodeValue || "";
    if (val.length > left) { t.nodeValue = val.slice(left); left = 0; return; }
    left -= val.length;
    const parent = t.parentNode;
    if (!parent) return;
    parent.removeChild(t);
    brollPruneEmpty(parent, body);
  });

  let ref: Node | null = null;
  for (let i = 0; i < line.nodes.length && !ref; i++) {
    const node = line.nodes[i];
    if (node && node.parentNode === body) ref = node;
  }
  if (!ref) ref = line.br;
  const holder = body.ownerDocument.createElement("div");
  holder.innerHTML = brollKeyHtml(id, (m[1] as string) + (m[2] as string)) + " ";
  Array.from(holder.childNodes).forEach(function (n) {
    body.insertBefore(n, ref);
  });
  return true;
}

function brollRekeyHtmlLine(line: HtmlLine, id: string): boolean {
  for (let i = 0; i < line.nodes.length; i++) {
    const n = line.nodes[i] as Node;
    if (n.nodeType !== 1) continue;
    const element = n as Element;
    const key = element.classList.contains("broll-key") ? element : element.querySelector(".broll-key");
    if (key) { key.setAttribute("data-broll-id", id); return true; }
  }
  return false;
}

export function anchorBrollInRows(doc: ValidatedDocument | null | undefined, only: readonly DocumentRow[] | null | undefined, ports: BrollAnchorPorts): number {
  const rows = only || (doc && doc.rows);
  if (!doc || !rows) return 0;
  return anchorBrollInGivenRows(doc, rows, ports);
}

export function anchorBrollInGivenRows(state: Pick<BrollState, "rows" | "brollShots"> | null, rows: readonly DocumentRow[], ports: BrollAnchorPorts): number {
  if (!state || !rows.length) return 0;
  const plan = planBrollAnchorsInState(state, ports.readers, ports.ids);
  let total = 0;
  rows.forEach(function (row) {
    if (ports.declined(row.id)) return;
    const html = row.visualText;
    const cell = ports.cellOf(html);
    const todo = brollAnchorTodo(cell, row.id, plan);
    if (!todo.length) return;
    let n = 0;
    if (holdsMedia(ports.scriptCellOf(html))) {
      const body = ports.inertBody(html);
      const htmlLines = brollHtmlLines(body);
      todo.forEach(function (t) {
        const line = htmlLines[t.found.index];
        if (!line) return;
        if (t.found.marker.key ? brollRekeyHtmlLine(line, t.id) : brollWrapHtmlLine(body, line, t.id)) n++;
      });
      if (n) row.visualText = ports.sanitize(body.innerHTML);
    } else {
      const anchored = anchorBrollCell(cell, todo);
      n = anchored.anchored;
      if (n) row.visualText = toHtml(anchored.cell);
    }
    total += n;
  });
  return total;
}
