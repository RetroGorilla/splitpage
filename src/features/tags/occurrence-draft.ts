import { tagKey } from "../../core/document/tags.ts";
import { keepEditedInnerLabels, occurrenceNameEdit } from "../../core/production/tag-rename.ts";
import { registryEntryOf } from "../../core/production/records.ts";
import { deleteRange, insertCell, sliceCell } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { normalizeCell, projection } from "../../core/text/runs.ts";
import { inheritOpenedTags } from "../common/clipboard-tags.ts";
import { clipboardContent, clipboardEndsInBlock, layoutClipboardBlocks } from "../common/clipboard-blocks.ts";
import { tidyClipboardHtml } from "../common/clipboard-html.ts";
import type { PlainTagPorts } from "./ports.ts";

const MEDIA = "img, .video-embed-card";

export function editOccurrenceClipboard(ports: PlainTagPorts, cell: HTMLElement, data: DataTransfer, cut: boolean): void {
  ports.cells.edit(cell, (runs, sel) => {
    if (!sel) return null;
    const rest = deleteRange(runs, sel.from, sel.to);
    if (cut) {
      if (sel.from === sel.to) return null;
      const copied = normalizeCell(sliceCell(runs, sel.from, sel.to), { hasComment: () => false });
      data.setData("text/html", toHtml(copied));
      data.setData("text/plain", projection(copied));
      return { cell: rest, sel: { from: sel.from, to: sel.from } };
    }
    const holder = ports.text.inertBody(data.getData("text/html"));
    tidyClipboardHtml(holder);
    layoutClipboardBlocks(holder);
    const endsInBlock = clipboardEndsInBlock(holder);
    const html = ports.text.fromHtml(holder.innerHTML, { hasComment: () => false });
    const pasted = clipboardContent(ports.text.cleanPastedCell(html), endsInBlock, () => data.getData("text/plain"));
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
  const row = doc.rows.find(row => row.id === rowId);
  if (!row) return null;
  const original = row[field];
  const before = ports.text.fromHtml(tag.innerHTML);
  const key = tagKey(cat, name);
  const ordinal = [...cell.querySelectorAll<HTMLElement>(".tag-anchor")]
    .filter(t => t.dataset.tagCat && tagKey(t.dataset.tagCat, t.dataset.tagName) === key).indexOf(tag);
  const hadMedia = !!tag.querySelector(MEDIA);
  const { rename, commit, repaint, notices } = ports.occurrence;

  return (edited: HTMLElement | null, html: string): void => {
    const current = ports.document.current();
    if (current !== doc || current.rows.find(row => row.id === rowId)?.[field] !== original) return;
    const inner = edited ? ports.text.fromHtml(edited.innerHTML) : [];
    const words = projection(inner);
    if (hadMedia || edited?.querySelector(MEDIA)) {
      notices.show("A tag's name cannot cross a picture or video.", "warn");
      return;
    }
    const entry = registryEntryOf(doc, cat, name);
    const edit = occurrenceNameEdit(projection(before), words, entry?.name ?? name);
    if ("refused" in edit) {
      notices.show(edit.refused === "long" ? "That is too long to be a tag's name." : "Give the label a name first.", "warn");
      return;
    }
    if (edit.name) {
      const taken = registryEntryOf(doc, cat, edit.name);
      if (taken && taken !== entry) {
        notices.show("Not renamed: " + taken.name + " is already a tag in this category.", "warn");
        return;
      }
      const next = edit.name;
      if (rename(key, next, plan => {
        const at = plan.rewrites.findIndex(rewrite => rewrite.rowId === rowId && rewrite.field === field);
        const rewrite = plan.rewrites[at];
        if (!rewrite) return plan;
        const cell = ports.text.fromHtml(rewrite.html, { media: true });
        const retained = keepEditedInnerLabels(cell, cat, next, ordinal, before, inner);
        if ("blocked" in retained) {
          return { ...plan, blocked: { why: "inner", label: retained.blocked, other: { cat, name }, to: next } };
        }
        if (retained.cell === cell) return plan;
        const rewrites = plan.rewrites.slice();
        rewrites[at] = { ...rewrite, html: toHtml(retained.cell) };
        return { ...plan, rewrites };
      })) repaint();
      return;
    }
    const runs = ports.text.fromHtml(ports.text.storedHtmlFromDom(html), { media: true });
    const outcome = commit(rowId, field, runs);
    if (outcome.kind === "failed") throw outcome.error;
    if (outcome.kind === "applied" || outcome.kind === "committed") {
      ports.undo.breakCoalescing();
      repaint();
    }
  };
}
