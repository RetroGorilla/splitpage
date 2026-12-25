import { isRuledTagCategory, registryKey } from "../../core/document/tags.ts";
import { occurrenceNameEdit } from "../../core/production/tag-rename.ts";
import { registryEntryOf } from "../../core/production/records.ts";
import { deleteRange, insertCell, sliceCell } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { namedTagId, normalizeCell, projection, withTagStack } from "../../core/text/runs.ts";
import { domToPos } from "../common/cell-dom.ts";
import { isAudioBeat } from "./occurrence-dom.ts";
import { ZWSP_RE } from "./plain-tag-text.ts";
import { inheritOpenedTags } from "../common/clipboard-tags.ts";
import { clipboardContent, clipboardEndsInBlock, layoutClipboardBlocks } from "../common/clipboard-blocks.ts";
import { tidyClipboardHtml } from "../common/clipboard-html.ts";
import type { PlainTagPorts } from "./ports.ts";

const MEDIA = "img, .video-embed-card";

function editedHtml(tag: HTMLElement, cell: HTMLElement): string {
  const fragment = tag.ownerDocument.createDocumentFragment();
  fragment.append(...tag.cloneNode(true).childNodes);
  let element: Node = fragment;
  for (let parent = tag.parentElement; parent && parent !== cell; parent = parent.parentElement) {
    if (parent.matches(".tag-anchor")) continue;
    const wrapper = parent.cloneNode(false) as HTMLElement;
    wrapper.append(element);
    element = wrapper;
  }
  return element === fragment ? tag.innerHTML : (element as HTMLElement).outerHTML;
}

export function editOccurrenceClipboard(ports: PlainTagPorts, cell: HTMLElement, data: DataTransfer, kind: "copy" | "cut" | "paste"): void {
  ports.cells.edit(cell, (runs, sel) => {
    if (!sel) return null;
    const rest = deleteRange(runs, sel.from, sel.to);
    if (kind !== "paste") {
      if (sel.from === sel.to) return null;
      const copied = normalizeCell(sliceCell(runs, sel.from, sel.to), { hasComment: () => false });
      data.setData("text/html", toHtml(copied));
      data.setData("text/plain", projection(copied));
      return kind === "cut" ? { cell: rest, sel: { from: sel.from, to: sel.from } } : null;
    }
    const holder = ports.text.inertBody(data.getData("text/html"));
    const wordComments = tidyClipboardHtml(holder);
    layoutClipboardBlocks(holder);
    const endsInBlock = clipboardEndsInBlock(holder);
    const html = ports.text.fromHtml(holder.innerHTML, { hasComment: () => false });
    const pasted = clipboardContent(ports.text.cleanPastedCell(html), endsInBlock, () => wordComments ? "" : data.getData("text/plain"));
    if (!pasted.cell.length) return null;
    const result = insertCell(rest, sel.from, inheritOpenedTags(cell, sel, pasted.cell));
    return { cell: result.cell, sel: { from: result.end, to: result.end } };
  });
}

export function openOccurrenceDraft(ports: PlainTagPorts, cell: HTMLElement, tag: HTMLElement) {
  const { rowId, field, cat, name } = {
    rowId: cell.dataset.id, field: cell.dataset.field, cat: tag.dataset.tagCat, name: tag.dataset.tagName
  };
  const doc = ports.document.current();
  if (!doc || !rowId || (field !== "visualText" && field !== "audioText") || !cat || !name) return null;
  const index = doc.rows.findIndex(row => row.id === rowId);
  const row = doc.rows[index];
  if (!row) return null;
  const offset = domToPos(cell, tag, 0);
  const original = row[field];
  const before = ports.text.fromHtml(tag.innerHTML);
  const key = registryKey(cat, name);
  const ordinal = [...cell.querySelectorAll<HTMLElement>(".tag-anchor")]
    .filter(t => t.dataset.tagCat && registryKey(t.dataset.tagCat, t.dataset.tagName) === key).indexOf(tag);
  const hadMedia = !!tag.querySelector(MEDIA);
  const stack: string[] = [];
  let inRuled = false;
  for (let at: Element | null = tag; at && at !== cell; at = at.parentElement) {
    if (!at.matches(".tag-anchor")) continue;
    stack.unshift(namedTagId(at.getAttribute("data-tag-cat") || "", at.getAttribute("data-tag-name") || ""));
    if (at !== tag && isRuledTagCategory(at.getAttribute("data-tag-cat"))) inRuled = true;
  }
  const { rename, keepShared, follow, commit, repaint, notices, session } = ports.occurrence;
  const epoch = session.epoch();
  const end = domToPos(cell, tag, tag.childNodes.length);
  const words = offset !== null && end !== null && offset < end ? follow(rowId, field, offset, end) : null;

  const apply = (current: NonNullable<typeof doc>, inner: ReturnType<typeof ports.text.fromHtml>, crossedMedia: boolean, html: string): void => {
    const words = projection(inner);
    if (crossedMedia) {
      notices.show("A tag's name cannot cross a picture or video.", "warn");
      return;
    }
    // why: removing the words of a label inside a ruled label would leave the outer reading other than its name
    if (!words && inRuled) {
      notices.show("Give the label a name first.", "warn");
      return;
    }
    const entry = registryEntryOf(current, cat, name);
    const edit = isRuledTagCategory(cat) ? occurrenceNameEdit(projection(before), words, entry?.name ?? name) : { name: null };
    if ("refused" in edit) {
      notices.show(edit.refused === "long" ? "That is too long to be a tag's name." : "Give the label a name first.", "warn");
      return;
    }
    const occurrence = { rowId, field, ordinal, ...(offset !== null && { offset }), before, edited: inner, original: original ?? "" } as const;
    if (edit.name) {
      const taken = registryEntryOf(current, cat, edit.name);
      if (taken && taken !== entry) {
        notices.show("Not renamed: " + taken.name + " is already a tag in this category.", "warn");
        return;
      }
      if (rename(key, edit.name, occurrence)) repaint();
      return;
    }
    const kept = keepShared({ cat, name }, occurrence);
    if (kept) {
      if (kept.changed) {
        ports.undo.breakCoalescing();
        if (ports.shared?.() || isRuledTagCategory(cat)) repaint();
      }
      return;
    }
    const runs = ports.text.fromHtml(ports.text.storedHtmlFromDom(html.replace(ZWSP_RE, "")), { media: true });
    const outcome = commit(rowId, field, runs);
    if (outcome.kind === "failed") throw outcome.error;
    if (outcome.kind === "applied" || outcome.kind === "committed") {
      ports.undo.breakCoalescing();
      repaint();
    }
  };

  return {
    // why: the older engine cannot store one tag by itself, so the Writer stores the whole edit there when it ends
    live: !ports.shared?.() && !isRuledTagCategory(cat) && (!isAudioBeat(cell) || !!ports.nativeChange?.()),
    onChange: session.subscribe,
    storedHtml: () => ports.document.current()?.rows.find(row => row.id === rowId)?.[field],
    changedHtml(): string | null | undefined {
      const current = ports.document.current();
      if (!current || session.epoch() !== epoch || current.docId !== doc.docId) return null;
      const latest = current.rows[index]?.id === rowId ? current.rows[index] : current.rows.find(row => row.id === rowId);
      return latest ? latest[field] === original ? undefined : latest[field] ?? "" : null;
    },
    repaint,
    wordsNow: () => words?.() ?? null,
    noticeChanged: () => { notices.show("Tag edit wasn't applied because the text changed.", "warn"); },
    emptied(target: HTMLElement, at: number): string {
      const now = ports.text.fromHtml(ports.text.storedHtmlFromDom(target.innerHTML.replace(ZWSP_RE, "")), { media: true });
      return toHtml(insertCell(now, at, [{ text: " ", marks: withTagStack({}, stack) }]).cell);
    },
    prepare(edited: HTMLElement | null, html: string): () => void {
      const inner = edited ? ports.text.fromHtml(editedHtml(edited, cell)) : [];
      const crossedMedia = hadMedia || !!edited?.querySelector(MEDIA);
      return () => {
        const current = ports.document.current();
        if (current) apply(current, inner, crossedMedia, html);
      };
    }
  };
}
