import type { NativeVisualLabel } from "../../adapters/collab/native/format-commands.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeTextRange, NativeUndoSelectionInput } from "../../adapters/collab/native/text-commands.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { isRuledTagCategory, isTagPlaceName } from "../../core/document/tags.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";
import { registryEntryOf } from "../../core/production/records.ts";
import { tagPickOutcome } from "../../core/production/tag-field.ts";
import { endAfterTaggingAll, nameRunAround, tagWordAtCaret } from "../../core/production/tag-word.ts";
import { isBlankTagName, tagOccurrences } from "../../core/production/tags.ts";
import { sliceCell } from "../../core/text/edits.ts";
import { holdsMedia, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { cellRange } from "../../features/common/cell-dom.ts";
import { setCellSelection } from "../../features/common/cell-selection.ts";
import { plainTagPhrase } from "../../features/tags/plain-tag-text.ts";
import { showTagFieldOpen, TAG_REFUSAL_NOTICE, tagPickMemory } from "../../features/tags/plain-tags.ts";
import { tagEveryMention, tagOneOccurrence } from "../../features/tags/production-tags.ts";
import { openTagField } from "../../features/tags/tag-field.ts";
import type { TagFieldHandle, TagFieldPick } from "../../features/tags/tag-field.ts";
import { scriptCellOf } from "../richtext.ts";
import { nativeAnchors } from "./native-anchors.ts";
import type { NativeAnchorReads } from "./native-anchors.ts";
import { visualTextSurface } from "./native-narration-surfaces.ts";
import { UNSUPPORTED } from "./native-refusals.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { productionOwner } from "./ports/production.ts";

interface VisualSelection {
  readonly beat: string;
  readonly offset: number;
  readonly endOffset: number;
  readonly before: NativeTextRange;
  readonly html: string | null | undefined;
  readonly range: NativeTextRange | null;
  readonly backward: NativeUndoSelectionInput | null;
  readonly joined?: NativeUndoSelectionInput;
}

interface VisualTagFieldPorts {
  readonly native: NativeAnchorReads & Pick<ReturnType<typeof openNativeSession>, "document" | "captureJoinedRange" | "captureTagMentions" | "captureTextIdentity" | "resolveTextSelection">;
  readonly session: Pick<SharedDocumentSession, "refuse">;
  readonly now: () => number;
  readonly leaveTypedTag: () => boolean;
  readonly selectedText: (cell: HTMLElement) => VisualSelection | null;
  readonly admissionRefusal: () => string | null;
  readonly refuse: (reason: string) => void;
  readonly publish: () => void;
}

export function createVisualTagField({ native, session, now, leaveTypedTag, selectedText, admissionRefusal, refuse, publish }: VisualTagFieldPorts) {
  const { nativeRange, shownVisualSelection } = nativeAnchors(native);
  let tagField: {
    readonly beat: string;
    readonly cell: HTMLElement;
    readonly handle: TagFieldHandle;
    readonly restore: () => void;
    readonly repaint: () => void;
  } | null = null;

  function labelVisual(beat: string, from: number, to: number, label: NativeVisualLabel, landing: number, before: NativeUndoSelectionInput): boolean {
    const range = nativeRange("visual", beat, from, to);
    if (!range) { refuse(UNSUPPORTED); return false; }
    const step = native.commands.labelVisual.withSelection(before, range, label);
    if (step.result.kind === "refused") { refuse(step.result.reason); return false; }
    const after = nativeRange("visual", beat, landing);
    if (after) step.recordAfter(after);
    publish();
    const updated = visualTextSurface.cell(beat);
    if (updated) visualTextSurface.place(updated, beat, landing, landing, false);
    return true;
  }

  function closeTagField(restore: boolean): void {
    const open = tagField;
    if (!open) return;
    tagField = null;
    open.handle.close(false);
    showTagFieldOpen(visualTextSurface.cell(open.beat) ?? open.cell, null);
    if (restore) open.restore();
  }

  function otherMentions(model: readonly Run[], words: string, from: number, to: number): number {
    const media = holdsMedia(model);
    const counted = tagOccurrences(model, words).some(span => span.from >= from && span.to <= to && (media || span.from === from));
    return Math.max(0, (native.captureTagMentions(native.document().rows, words)?.hits ?? 0) - (counted ? 1 : 0));
  }

  // why: a ruled label's words are its name and names stop at 80 characters, so a cut would drop the rest
  function nameTooLong(cat: TagFieldPick["cat"], words: string, shown: string): boolean {
    if (!isRuledTagCategory(cat) || Array.from(words).length <= 80 || tagPickOutcome(cappedText(words, 80), cat, shown) === "rewrite") return false;
    notices.show("That is too long to be a tag's name.", "warn");
    return true;
  }

  function applyEverywhere(pick: TagFieldPick, name: string, words: string, beat: string, at: number | null): boolean {
    const shown = registryEntryOf(native.document(), pick.cat, name)?.name || name;
    if (nameTooLong(pick.cat, words, shown)) return false;
    closeTagField(false);
    let after = at;
    const hits = tagEveryMention(words, pick.cat, name, at === null ? undefined : {
      rowId: beat, field: "visualText", before: at,
      after: (cell, before) => {
        after = endAfterTaggingAll(cell, words, before, pick.cat, shown);
        return after;
      }
    });
    const fresh = visualTextSurface.cell(beat), caret = hits ? after : at;
    if (fresh && caret !== null) visualTextSurface.place(fresh, beat, caret, caret, false);
    return true;
  }

  function pickVisualTag(cell: HTMLElement): void {
    closeTagField(false);
    if (!leaveTypedTag()) return;
    const change = currentPlainTags()?.openSharedChange(cell);
    if (change !== undefined) {
      if (change) notices.show(TAG_REFUSAL_NOTICE[change], "warn");
      return;
    }
    const caret = selectedText(cell);
    if (!caret) return;
    let selected = caret;
    const collapsed = caret.offset === caret.endOffset;
    if (collapsed) {
      const word = tagWordAtCaret(scriptCellOf(caret.html ?? ""), caret.offset);
      if (word === "link") { notices.show(TAG_REFUSAL_NOTICE.link, "warn"); return; }
      if (!word || word === "tagged") { session.refuse(UNSUPPORTED); return; }
      setCellSelection(cell, word.from, word.to);
      const picked = selectedText(cell);
      if (!picked?.range && !picked?.joined) {
        const fresh = visualTextSurface.cell(caret.beat);
        if (fresh) visualTextSurface.place(fresh, caret.beat, caret.offset, caret.offset, false);
        return;
      }
      selected = picked;
    }
    const { beat, offset, endOffset, html, range, backward } = selected;
    // why: words across joined members are tagged as one through the joined-range write, as Tag all mentions does
    const across = !range && selected.joined ? native.captureJoinedRange(beat, true, offset, endOffset) : null;
    if (!range && !across) { session.refuse(UNSUPPORTED); return; }
    const model = scriptCellOf(html ?? "");
    const phrase = plainTagPhrase(projection(model).slice(offset, endOffset));
    if (!phrase || sliceCell(model, offset, endOffset).some(run => run.atom || run.marks.href)) {
      session.refuse(UNSUPPORTED);
      return;
    }
    const unchanged = range && native.captureTextIdentity(range);
    const liveSelection = () => {
      const at = across?.locate();
      if (across) return at ? { from: at.start, to: at.end } : null;
      return range && unchanged?.() ? shownVisualSelection(native.resolveTextSelection(range), beat) : null;
    };
    const back = collapsed ? caret.before : null;
    const from = offset + phrase.lead, to = endOffset - phrase.trail;
    if (sliceCell(model, from, to).some(run => run.marks.tag)) { notices.show(TAG_REFUSAL_NOTICE["tag-selection"], "warn"); return; }
    const runs = new Map<string, string>();
    const wordsFor = (name: string): string => {
      const known = runs.get(name);
      if (known !== undefined) return known;
      const run = nameRunAround(model, from, to, name);
      const shown = run ? projection(model).slice(run.from, run.to) : phrase.text;
      runs.set(name, shown);
      return shown;
    };
    const marked = () => {
      const fresh = visualTextSurface.cell(beat), live = liveSelection();
      return fresh && live ? cellRange(fresh, Math.min(live.from, live.to), Math.max(live.from, live.to)) : null;
    };
    const saved = cellRange(cell, offset, endOffset);
    const caretAtWords = (): void => {
      const fresh = visualTextSurface.cell(beat), at = range && shownVisualSelection(native.resolveTextSelection(range), beat);
      const end = at ? Math.max(at.from, at.to) : endOffset;
      if (fresh) visualTextSurface.place(fresh, beat, end, end, false);
    };
    const restore = (): void => {
      const fresh = visualTextSurface.cell(beat);
      if (!fresh) return;
      if (back) {
        const point = shownVisualSelection(native.resolveTextSelection(back), beat);
        if (point) visualTextSurface.place(fresh, beat, point.from, point.from, false);
        return;
      }
      const live = liveSelection();
      if (live) visualTextSurface.place(fresh, beat, backward ? live.to : live.from, backward ? live.from : live.to, false);
      else caretAtWords();
    };
    const apply = (pick: TagFieldPick, all: boolean): boolean => {
      const name = cappedText(pick.name, 80);
      if (isBlankTagName(name)) { notices.show("Give the label a name first.", "warn"); return false; }
      const refusal = admissionRefusal();
      if (refusal) { closeTagField(false); refuse(refusal); return false; }
      const live = liveSelection();
      if (all) return applyEverywhere(pick, name, phrase.text, beat, live && Math.max(live.from, live.to) - phrase.trail);
      const shownHtml = native.document().rows.find(row => row.id === beat)?.visualText;
      const current = shownHtml === undefined ? null : scriptCellOf(shownHtml);
      const start = live ? Math.min(live.from, live.to) + phrase.lead : 0, end = live ? Math.max(live.from, live.to) - phrase.trail : 0;
      if (!live || !current || projection(current).slice(start, end) !== phrase.text || sliceCell(current, start, end).some(run => run.marks.tag)) {
        closeTagField(false);
        caretAtWords();
        notices.show("Those words changed. Select them again.", "warn");
        return false;
      }
      const shown = registryEntryOf(native.document(), pick.cat, name)?.name || name;
      const run = nameRunAround(current, start, end, shown);
      const labelFrom = run ? run.from : start, labelTo = run ? run.to : end;
      const words = projection(current).slice(labelFrom, labelTo);
      const outcome = tagPickOutcome(words, pick.cat, shown);
      if (nameTooLong(pick.cat, words, shown)) return false;
      closeTagField(false);
      const completion = outcome === "rewrite" ? shown : null;
      const landing = labelFrom + (completion ?? words).length;
      if (range) {
        labelVisual(beat, labelFrom, labelTo, { cat: pick.cat, name: shown, words, completion }, landing, nativeRange("visual", beat, labelTo) ?? range);
        return true;
      }
      if (tagOneOccurrence({ rowId: beat, field: "visualText", words, cellText: projection(current), from: labelFrom, to: labelTo }, pick.cat, name)) {
        const fresh = visualTextSurface.cell(beat), after = native.document().rows.find(row => row.id === beat)?.visualText;
        const end = projection(scriptCellOf(after ?? "")).length;
        if (fresh) visualTextSurface.place(fresh, beat, Math.min(landing, end), Math.min(landing, end), false);
      }
      return true;
    };
    const viewedEntries = productionOwner().entries as (doc: ReturnType<typeof documentReader.current>) => ReturnType<ProductionIndexOwner["entries"]>;
    const handle = openTagField(document, {
      items: () => viewedEntries(documentReader.current()).filter(entry => !isTagPlaceName(entry.name)).map(entry => ({ cat: entry.cat.id, name: entry.name, mentions: entry.mentions.length })),
      apply,
      close: restoreSelection => { if (tagField?.handle === handle) closeTagField(restoreSelection); },
      memory: tagPickMemory(),
      clock: now
    }, {
      words: phrase.text, others: otherMentions(model, phrase.text, from, to), wordsFor,
      anchor: () => (saved.startContainer.isConnected ? saved : marked())?.getBoundingClientRect() ?? null
    });
    if (!handle) return;
    tagField = { beat, cell, handle, restore, repaint: () => {
      const fresh = visualTextSurface.cell(beat);
      if (fresh) showTagFieldOpen(fresh, marked(), true);
      handle.refresh();
    } };
    showTagFieldOpen(cell, saved);
  }

  function beforePeerPaint(): () => void {
    const field = tagField;
    return () => { if (field && tagField === field) field.repaint(); };
  }

  return { labelVisual, closeTagField, pickVisualTag, beforePeerPaint };
}
