import type { DocumentView } from "../../application/session/document-session.ts";
import { syncAnchorResolvedClasses } from "../common/comment-anchors.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { hiddenShotStripHtml } from "./hide-shot.ts";
import { createRowsReconciler } from "./reconcile-rows.ts";
import { rowMotionKey } from "./row-motion.ts";
import type { sceneUiForReference } from "./scene-controls.ts";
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

export interface RowsReferenceInteractions {
  readonly draggedBeats: readonly string[];
  readonly lengthBeat: string | null;
  readonly tagDraft: Element | null;
  readonly linkCell: Element | null;
  readonly beatDrop: { readonly node: Element; readonly mark: string } | null;
  readonly scene: ReturnType<typeof sceneUiForReference>;
}

interface ReferenceContext {
  readonly live: Element;
  readonly shown: Element;
  readonly original: ReadonlyMap<Element, Element>;
  readonly interaction: RowsReferenceInteractions | undefined;
  readonly composing: Cell | null;
}

const TRANSIENTS: Record<string, ((root: Element, context: ReferenceContext) => void) | null> = {
  focusAndSelection: (root, { live, original }) => {
    const caret = live.ownerDocument.getSelection()?.focusNode ?? null;
    root.querySelectorAll<HTMLElement>(".mini-toolbar[data-controls]").forEach(el => {
      el.removeAttribute("data-caret-pending");
      const cell = original.get(el)?.parentElement?.querySelector(".cell-editable");
      if (cell?.contains(caret)) el.removeAttribute("data-typing");
      if (!el.hasAttribute("data-caret-placed")) return;
      el.removeAttribute("data-caret-below");
      el.removeAttribute("data-caret-placed");
      el.style.removeProperty("--caret-x");
      el.style.removeProperty("--caret-y");
      el.removeAttribute("data-caret-scroll");
      el.style.removeProperty("max-width");
      el.style.removeProperty("--caret-max-height");
      if (!el.getAttribute("style")) el.removeAttribute("style");
    });
  },
  openBeatMenu: (root, { live, original }) => {
    for (const menu of root.querySelectorAll(".row-menu")) {
      const row = menu.closest(".row");
      const trigger = menu.parentElement?.querySelector(".row-more");
      if (!menu.querySelector(":scope > .row-menu-item[role=menuitem]")) continue;
      if (!menu.hasAttribute("hidden") && row?.classList.contains("has-menu-open") && trigger?.getAttribute("aria-expanded") === "true") {
        menu.setAttribute("hidden", "");
        trigger.setAttribute("aria-expanded", "false");
        row.classList.remove("has-menu-open");
        menu.replaceChildren();
      } else if (menu.hasAttribute("hidden") && original.get(menu)?.contains(live.ownerDocument.activeElement)) {
        menu.replaceChildren();
      }
    }
    root.querySelectorAll(".row-menu[hidden].opens-up").forEach(el => el.classList.remove("opens-up"));
  },
  openSceneMenu: (root, { original, interaction }) => {
    root.querySelectorAll(".section-more[open]").forEach(el => {
      const menu = original.get(el);
      if (menu && interaction?.scene?.menus.has(menu)) el.removeAttribute("open");
    });
  },
  openLengthEditor: (root, { interaction }) => {
    const row = [...root.querySelectorAll(".row.is-setting-length")].find(el => el.getAttribute("data-id") === interaction?.lengthBeat);
    const field = row?.querySelector(".row-read-input"), button = row?.querySelector(".row-read[hidden]");
    if (!row || !field || !button) return;
    row.classList.remove("is-setting-length");
    button.removeAttribute("hidden");
    field.remove();
  },
  openSceneName: (root, { live, original }) => {
    for (const form of root.querySelectorAll("form.section-rename")) {
      const real = original.get(form);
      if (real?.contains(live.ownerDocument.activeElement) || isAnimating(real)) form.remove();
    }
  },
  openLinkPopover: (root, { live, original, interaction }) => {
    for (const box of root.querySelectorAll(".link-popover")) {
      const real = original.get(box);
      if (!real || !box.querySelector('input[data-role="link-input"]')) continue;
      const ownsLink = interaction?.linkCell?.closest(".field-wrap") === real.parentElement;
      const active = real.contains(live.ownerDocument.activeElement);
      if (box.hasAttribute("hidden") ? active : (ownsLink || active)) {
        box.setAttribute("hidden", "");
        box.replaceChildren();
      }
    }
  },
  onDemandToolbar: (root, { live, original }) => {
    root.querySelectorAll(".mini-toolbar[data-controls]").forEach(el => {
      const picker = el.querySelector(":scope > .tag-toolbar-picker");
      const tagging = original.has(el) && el.parentElement?.classList.contains("is-tagging") &&
        live.ownerDocument.querySelector("body > .tag-field");
      if (tagging) el.parentElement?.classList.remove("is-tagging");
      if (el.getAttribute("data-tags-open") === "false" || tagging || picker?.getAttribute("aria-hidden") === "false") {
        el.removeAttribute("data-tags-open");
        if (picker) el.removeAttribute("data-tags-below");
      }
      el.querySelector(":scope > .mini-toolbar-controls")?.remove();
      picker?.remove();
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
  activeDrag: (root, { live, shown, interaction }) => {
    const ids = interaction?.draggedBeats;
    if (root === shown) {
      for (const row of root.querySelectorAll(".row.is-dragging")) {
        if (!ids?.includes(row.getAttribute("data-id") ?? "")) continue;
        row.classList.remove("is-dragging");
        if (row.getAttribute("draggable") === "true") row.removeAttribute("draggable");
      }
    } else {
      for (const drop of [ids?.length ? interaction?.beatDrop : null, interaction?.scene?.drop]) {
        if (!drop || !live.contains(drop.node)) continue;
        const key = rowMotionKey(drop.node);
        if (key) [...root.children].find(el => rowMotionKey(el) === key)?.classList.add(drop.mark);
      }
    }
  },
  sceneHint: (root, { live, original, interaction }) => {
    const message = live.ownerDocument.getElementById("section-hint-live")?.textContent;
    if (!message) return;
    for (const hint of root.querySelectorAll(".section-hint:not([hidden])")) {
      if (!interaction?.scene?.hint || original.get(hint)?.closest(".section-header") !== interaction.scene.hint ||
        hint.textContent !== message) continue;
      hint.setAttribute("hidden", "");
      hint.replaceChildren();
    }
  },
  runningAnimation: (root, { original }) => {
    for (const row of root.querySelectorAll(".row.just-merged")) {
      if (isAnimating(original.get(row), "row-merged")) row.classList.remove("just-merged");
    }
  },
  searchPaint: null,
  pictureLoadState: root => {
    root.querySelectorAll("img[data-blob]").forEach(el => {
      if (el.getAttribute("src")?.startsWith("blob:")) el.removeAttribute("src");
      if (el.getAttribute("data-blob-state") === "missing") {
        const title = el.getAttribute("title");
        if ((title === "Image unavailable" || title === "Picture not uploaded yet") && el.getAttribute("alt") === title) {
          el.setAttribute("alt", "");
          el.removeAttribute("title");
          el.removeAttribute("data-blob-state");
        }
      }
    });
  },
  composingCell: (root, { composing }) => {
    if (composing) cellIn(root, composing)?.replaceChildren();
  },
  editingTag: (root, { live, original, interaction }) => {
    const draft = interaction?.tagDraft;
    const cell = draft?.closest(".cell-editable");
    if (!cell || !draft?.matches('.tag-anchor[data-tag-editing][contenteditable="true"]') || !live.contains(cell)) return;
    const field = cellIn(root, cellKey(cell));
    const anchorIndex = [...cell.querySelectorAll(".tag-anchor")].indexOf(draft);
    const tag = field?.querySelectorAll(".tag-anchor")[anchorIndex];
    if (!tag || (original.has(tag) && original.get(tag) !== draft)) return;
    tag.removeAttribute("data-tag-editing");
    tag.setAttribute("contenteditable", "false");
    tag.replaceChildren();
  }
};

function cellKey(cell: Element): Cell {
  return { id: cell.getAttribute("data-id"), field: cell.getAttribute("data-field") };
}

function cellIn(root: Element, key: Cell): Element | undefined {
  return [...root.querySelectorAll(".cell-editable")].find(el =>
    el.getAttribute("data-id") === key.id && el.getAttribute("data-field") === key.field);
}

function isAnimating(el: Element | undefined, name?: string): boolean {
  return el?.getAnimations?.().some(anim =>
    (anim.playState === "running" || anim.pending) && (!name || (anim as CSSAnimation).animationName === name)) ?? false;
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

export function compareRowsReference(live: Element, parts: RowsReferenceParts, composingCell: Element | null, interaction?: RowsReferenceInteractions): RowsReferenceDifference[] {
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
  const composing = composingCell?.matches(".cell-editable") && live.contains(composingCell) ? cellKey(composingCell) : null;
  const originals = [...live.querySelectorAll("*")];
  const original = new Map([...shown.querySelectorAll("*")].map((el, i) => [el, originals[i] as Element]));
  const context = { live, shown, original, interaction, composing };
  for (const normalize of Object.values(TRANSIENTS)) {
    normalize?.(root, context);
    normalize?.(shown, context);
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
