import type { DocumentView } from "../../application/session/document-session.ts";
import { syncAnchorResolvedClasses } from "../common/comment-anchors.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { hiddenShotStripHtml } from "./hide-shot.ts";
import { createRowsReconciler } from "./reconcile-rows.ts";
import { rowMotionKey } from "./row-motion.ts";
import { sceneHeaderHtml, type SceneRowEntry } from "./scene-rows.ts";

type Row = DocumentView["rows"][number];
type Cell = { readonly id: string | null; readonly field: string | null };

export interface RowsReferenceDifference {
  readonly entry: string;
  readonly part: string;
  readonly expected: string;
  readonly actual: string;
}

interface RowsReferenceParts {
  readonly doc: DocumentView;
  readonly editable: boolean;
  readonly readEntries: () => readonly SceneRowEntry<Row>[];
  readonly rowHtml: (row: Row) => string;
  readonly paintTimes: (root: Element) => void;
}

const TRANSIENTS: Record<string, ((root: Element, composing: Cell | null) => void) | null> = {
  focusAndSelection: root => {
    root.querySelectorAll<HTMLElement>(".mini-toolbar[data-controls]").forEach(el => {
      el.removeAttribute("data-caret-below");
      el.removeAttribute("data-caret-placed");
      el.removeAttribute("data-caret-pending");
      el.removeAttribute("data-typing");
      el.style.removeProperty("--caret-x");
      el.style.removeProperty("--caret-y");
      if (!el.getAttribute("style")) el.removeAttribute("style");
    });
  },
  openMenusAndFields: root => {
    classes(root, ["has-menu-open", "opens-up", "is-setting-length", "is-tagging"]);
    root.querySelectorAll(".row-menu").forEach(el => { el.removeAttribute("hidden"); el.replaceChildren(); });
    root.querySelectorAll(".row-more").forEach(el => el.removeAttribute("aria-expanded"));
    root.querySelectorAll(".section-more[open]").forEach(el => el.removeAttribute("open"));
    root.querySelectorAll(".row-read-input").forEach(el => {
      el.parentElement?.querySelector(".row-read")?.removeAttribute("hidden");
      el.remove();
    });
    root.querySelectorAll(".section-rename, .link-popover, .video-popover").forEach(el => el.remove());
    root.querySelectorAll(".mini-toolbar[data-controls]").forEach(el => {
      el.removeAttribute("data-tags-open");
      el.removeAttribute("data-tags-below");
      el.replaceChildren();
    });
  },
  caretSpots: root => {
    for (const cell of root.querySelectorAll(".cell-editable")) {
      const walker = root.ownerDocument.createTreeWalker(cell, 4);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeValue?.includes("\u200b")) node.nodeValue = node.nodeValue.replaceAll("\u200b", "");
      }
      cell.normalize();
    }
  },
  dragAndHover: root => {
    classes(root, ["is-dragging", "drop-before", "drop-after", "section-drop-before", "section-drop-after"]);
    root.querySelectorAll(".row[draggable]").forEach(el => el.removeAttribute("draggable"));
    root.querySelectorAll(".section-hint").forEach(el => { el.setAttribute("hidden", ""); el.replaceChildren(); });
  },
  runningAnimation: root => classes(root, ["just-merged"]),
  searchPaint: null,
  pictureLoadState: root => {
    root.querySelectorAll("img[data-blob]").forEach(el => {
      if (el.getAttribute("src")?.startsWith("blob:")) el.removeAttribute("src");
      if (el.getAttribute("data-blob-state") === "missing") {
        const title = el.getAttribute("title");
        if (title === "Image unavailable" || title === "Picture not uploaded yet") {
          if (el.getAttribute("alt") === title) el.setAttribute("alt", "");
          el.removeAttribute("title");
        }
      }
      el.removeAttribute("data-blob-state");
    });
  },
  composingCell: (root, composing) => {
    if (!composing) return;
    const cell = [...root.querySelectorAll(".cell-editable")].find(el =>
      el.getAttribute("data-id") === composing.id && el.getAttribute("data-field") === composing.field);
    cell?.replaceChildren();
  }
};

function classes(root: Element, names: readonly string[]): void {
  root.querySelectorAll(names.map(name => "." + name).join(",")).forEach(el => {
    el.classList.remove(...names);
    if (!el.className) el.removeAttribute("class");
  });
}

const ROW_PARTS = [
  ["number", ".row-num"], ["start time", ".row-start"], ["status", ".status-btn"], ["actions and labels", ".row-tools"],
  ["stamp", ".row-meta"], ["Visual", ".visual-cell .field-wrap"], ["Audio", ".audio-cell .field-wrap"],
  ["media", ".visual-media"], ["read time", ".row-rail"]
] as const;

function structure(node: Node | null): unknown {
  if (!node) return null;
  if (node.nodeType !== 1) return [node.nodeType, node.nodeValue];
  const el = node as Element;
  const attributes = [...el.attributes].map(attr =>
    [attr.name, attr.name === "class" ? [...el.classList].sort().join(" ") : attr.value]).sort();
  return [el.localName, attributes, [...el.childNodes].map(structure)];
}

function entries(root: Element) {
  const occurrences = new Map<string, number>();
  return [...root.children].map((node, index) => {
    const key = rowMotionKey(node) ?? (node.matches(".empty-state") ? "empty" : "unkeyed:" + index);
    const seen = occurrences.get(key) ?? 0;
    occurrences.set(key, seen + 1);
    return { key: seen ? key + " (duplicate " + (seen + 1) + ")" : key, node };
  });
}

function projection(node: Element): Record<string, string> {
  const parts: Record<string, string> = {};
  const row = node.matches(".row");
  const header = node.matches(".section-header");
  const sections = row ? ROW_PARTS : header ? [["section total", "[data-section-total]"]] as const : [];
  for (const [name, selector] of sections) {
    const part = node.querySelector(selector);
    parts[name] = JSON.stringify(structure(part));
    part?.replaceWith(node.ownerDocument.createComment(name));
  }
  parts[row ? "beat shell" : header ? "header" : "content"] = JSON.stringify(structure(node));
  return parts;
}

export function compareRowsReference(live: Element, parts: RowsReferenceParts, composingCell: Element | null): RowsReferenceDifference[] {
  const inert = live.ownerDocument.implementation.createHTMLDocument();
  const root = inert.createElement("div");
  root.id = "rows";
  inert.body.appendChild(root);
  const template = inert.createElement("template");
  function nodeFromHtml(html: string): Element {
    template.innerHTML = html;
    return template.content.firstElementChild as Element;
  }
  const reconciler = createRowsReconciler({
    hasRowSignature: () => false,
    planRowPatch: () => null,
    commitRowPatch: () => false,
    newRowEl: row => nodeFromHtml(parts.rowHtml(row)),
    nodeFromHtml,
    sceneHeaderHtml: entry => sceneHeaderHtml(entry, !parts.editable),
    hiddenShotStripHtml,
    countNewRow: () => {},
    ensureCaretSpots
  });
  const plan = reconciler.planRows(root, !!parts.doc.rows.length, false, parts.readEntries);
  reconciler.commitRows(root, plan, null, parts.editable);
  parts.paintTimes(root);
  syncAnchorResolvedClasses(parts.doc, inert);

  const shown = inert.importNode(live, true);
  const composing = composingCell?.matches(".cell-editable") && live.contains(composingCell)
    ? { id: composingCell.getAttribute("data-id"), field: composingCell.getAttribute("data-field") } : null;
  for (const normalize of Object.values(TRANSIENTS)) {
    normalize?.(root, composing);
    normalize?.(shown, composing);
  }
  const expected = entries(root);
  const actual = entries(shown);
  const expectedByKey = new Map(expected.map(({ key, node }) => [key, node]));
  const actualByKey = new Map(actual.map(({ key, node }) => [key, node]));
  const differences: RowsReferenceDifference[] = [];
  for (const key of new Set([...expectedByKey.keys(), ...actualByKey.keys()])) {
    const fresh = expectedByKey.get(key);
    const old = actualByKey.get(key);
    if (!fresh || !old) {
      differences.push({ entry: key, part: "membership", expected: fresh ? "present" : "absent", actual: old ? "present" : "absent" });
      continue;
    }
    const want = projection(fresh), have = projection(old);
    for (const part of Object.keys(want)) {
      if (want[part] !== have[part]) differences.push({ entry: key, part, expected: want[part] ?? "", actual: have[part] ?? "" });
    }
  }
  const expectedOrder = expected.map(entry => entry.key).filter(key => actualByKey.has(key));
  const actualOrder = actual.map(entry => entry.key).filter(key => expectedByKey.has(key));
  const firstOutOfOrder = expectedOrder.findIndex((key, index) => actualOrder[index] !== key);
  if (firstOutOfOrder >= 0) differences.push({
    entry: expectedOrder[firstOutOfOrder] ?? "", part: "order",
    expected: expectedOrder.join(", "), actual: actualOrder.join(", ")
  });
  return differences;
}
