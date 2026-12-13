import type { DocumentView } from "../../application/session/document-session.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { registryCompletion } from "../../core/production/records.ts";
import { projection } from "../../core/text/runs.ts";
import { domToPos, posToDom, readSelection } from "../common/cell-dom.ts";
import { cellSelection } from "../common/cell-selection.ts";
import { hidePlainTagHint, showPlainTagHint, updatePlainTagHint } from "./plain-tag-hint.ts";
import { existingPlainTagEnd, matchPlainTagKeyword, plainTagKeywordAtCaret, plainTagPhrase, ZWSP_RE } from "./plain-tag-text.ts";
import type { SharedTagDraftPorts } from "./ports.ts";
import { createTagDraft } from "./tag-draft.ts";

function candidatesFor(doc: Pick<DocumentView, "productionTags"> | null, cat: TagCategoryId) {
  return { productionTags: doc?.productionTags.filter(tag => tag?.cat === cat) ?? [] };
}

export function startSharedTagDraft<Anchor, Before>(ports: SharedTagDraftPorts<Anchor, Before>) {
  const { document: reader, surface, text } = ports;
  const keywordText = () => text;
  const draft = createTagDraft<{
    readonly beat: string;
    readonly cat: TagCategoryId;
    readonly keyword: string;
    readonly length: number;
    readonly anchor: Anchor;
    readonly peerSelection: ReturnType<typeof ports.trackPeerSelection>;
    candidates: ReturnType<typeof candidatesFor>;
    cell: Element;
    start: number;
    typed: string;
  }>({
    candidates: opened => opened.candidates,
    resetDismissalOnChange: false,
    onEnd: opened => {
      if (!opened) return;
      opened.peerSelection.dispose();
      hidePlainTagHint();
    }
  });

  function start(beat: string): void {
    if (draft.current()) return;
    const cell = surface.cell(beat), at = cell && plainTagKeywordAtCaret(cell, keywordText);
    if (!cell || !at) return;
    const from = domToPos(cell, at.node, at.kwStart);
    if (from === null) return;
    const start = from + at.kw.length;
    const anchor = ports.anchorKeyword(beat, from, start);
    if (anchor === null) return;
    const candidates = candidatesFor(reader.current(), at.kw.cat);
    const peerSelection = ports.trackPeerSelection(beat, () => {
      const active = draft.current()?.cell;
      return active && document.activeElement === active ? readSelection(active, document.getSelection()) : null;
    });
    draft.start({ ...at.kw, beat, anchor, cell, start, peerSelection, candidates, typed: "" });
    showPlainTagHint(cell, from, at.kw.cat, "");
  }

  function proposalAt(cell: Element, offset: number, html: string) {
    const opened = draft.current();
    if (!opened || opened.beat !== cell.getAttribute("data-id")) return null;
    const source = ports.resolveKeyword(opened.anchor);
    if (!source || source.to > offset) return null;
    const { from, to: start } = source;
    const model = text.scriptCellOf(html), words = projection(model);
    if (start - from !== opened.length ||
      matchPlainTagKeyword(words.slice(Math.max(0, from - 1), start))?.keyword !== opened.keyword) return null;
    const limit = existingPlainTagEnd(model, start);
    if (offset > limit) return null;
    const end = offset === start ? limit : offset;
    return { opened, from, start, end, words, typed: words.slice(start, end) };
  }

  function refresh(beat: string): void {
    const opened = draft.current();
    if (!opened || opened.beat !== beat) return;
    const caret = document.getSelection(), node = caret?.anchorNode;
    const { cell, start, cat } = opened;
    if (!cell.isConnected || !caret || !node || !caret.rangeCount || !caret.isCollapsed || !cell.contains(node)) { draft.end(); return; }
    const at = domToPos(cell, node, caret.anchorOffset);
    if (at === null || at < start) { draft.end(); return; }
    const point = posToDom(cell, start), range = caret.getRangeAt(0).cloneRange();
    range.setStart(point.node, point.offset);
    opened.typed = range.toString().replace(ZWSP_RE, "");
    const previous = opened.suggestion?.name;
    const name = draft.update(opened, opened.typed)?.name;
    if (name !== previous) updatePlainTagHint(cat, name ?? "");
  }

  function accept(cell: Element): boolean {
    const current = draft.current();
    if (!current || current.beat !== cell.getAttribute("data-id")) return false;
    const selection = cellSelection(cell);
    if (!selection || selection.from !== selection.to) { draft.end(); return false; }
    const selected = ports.prepareEdit(cell);
    if (!selected) { draft.end(); return true; }
    const { beat, offset, before, html } = selected;
    const proposal = proposalAt(cell, offset, html ?? "");
    if (!proposal) { draft.end(); return false; }
    const { opened, from, start, end, words, typed } = proposal;
    const phrase = plainTagPhrase(typed);
    if (!phrase) { draft.end(); return true; }
    const doc = reader.current(), { cat } = opened;
    draft.accept(opened, {
      typed,
      fallbackName: phrase.name,
      shown: opened.suggestion,
      readRegistry: () => doc,
      refreshStale: () => {
        opened.suggestion = registryCompletion(doc, cat, opened.typed);
        updatePlainTagHint(cat, opened.suggestion?.name ?? "");
      },
      commit: (name, completion) => {
        const prefix = words.slice(from, start + phrase.lead);
        ports.onAccepted(beat, from, end - phrase.trail, { cat, name, words: phrase.text, prefix, completion },
          from + (completion ?? phrase.text).length + phrase.trail, before);
      }
    });
    return true;
  }

  function acceptHint(): void {
    const opened = draft.current();
    const cell = opened && surface.cell(opened.beat);
    if (cell) accept(cell);
  }

  function dismiss(): void {
    const opened = draft.current();
    if (!opened?.suggestion) { draft.end(); return; }
    draft.dismiss(opened, opened.typed);
    refresh(opened.beat);
  }

  function restorePeerPaint(opened: NonNullable<ReturnType<typeof draft.current>>, active: Element | null,
    doc: Pick<DocumentView, "rows" | "productionTags">): void {
    if (draft.current() !== opened) return;
    const { beat } = opened;
    const cell = surface.cell(beat), html = doc.rows.find(row => row.id === beat)?.visualText;
    const selection = opened.peerSelection.take();
    if (!cell || !selection || active !== opened.cell ||
      !surface.mayRestore(opened.cell, cell)) { draft.end(); return; }
    const repainted = cell !== opened.cell;
    const live = repainted ? null : readSelection(cell, document.getSelection());
    if (live?.anchor !== selection.anchor || live.head !== selection.head) surface.place(cell, beat, selection.anchor, selection.head, false);
    const proposal = selection.anchor === selection.head && typeof html === "string" && proposalAt(cell, selection.head, html);
    if (!proposal) { draft.end(); return; }
    opened.candidates = candidatesFor(doc, opened.cat);
    if (repainted || opened.start !== proposal.start) {
      opened.cell = cell;
      opened.start = proposal.start;
      showPlainTagHint(cell, proposal.from, opened.cat, opened.suggestion?.name ?? "");
    }
    refresh(beat);
  }

  return { start, refresh, accept, acceptHint, dismiss, capturePeerDraft: draft.current, restorePeerPaint,
    cancel: () => draft.end(), isOpen: () => !!draft.current() };
}
