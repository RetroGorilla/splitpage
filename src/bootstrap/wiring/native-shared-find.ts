import { beforeOutsideChange } from "../../adapters/collab/native/script.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeEditStamp, NativeTextRange, NativeTextTarget, NativeUndoPoint, NativeUndoSelectionInput } from "../../adapters/collab/native/text-commands.ts";
import type { NativeReplaceAllRange } from "../../adapters/collab/native/replace-all-input.ts";
import { REWRITE_CELL_CHANGED } from "../../application/commands/document-edit.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { normalizeScenes, storedSceneName } from "../../core/document/scenes.ts";
import { replacementInsert } from "../../core/text/edits.ts";
import { projection } from "../../core/text/runs.ts";
import { searchablePieces } from "../../core/text/search.ts";
import type { FindNativeAccess } from "../../features/find/ports.ts";
import type { WriterSearchMatch } from "../../features/common/writer-find.ts";
import { scriptCellOf } from "../richtext.ts";
import { headingReplacementReason, skippedHeadingMatches } from "./native-find-headings.ts";
import type { mountNativeSharedInput } from "./native-shared-input.ts";
import { documentReader } from "./ports/document.ts";
import { flags } from "./ports/preferences.ts";
import { editAllowed } from "./session-owner.ts";

interface NativeFindPorts {
  readonly native: ReturnType<typeof openNativeSession>;
  readonly session: () => SharedDocumentSession | null;
  readonly input: () => ReturnType<typeof mountNativeSharedInput> | null;
  readonly editAttribution: () => NativeEditStamp;
  readonly publish: () => void;
  readonly report: ReportPort;
}

const UNAVAILABLE = "native-command-unavailable";
type FindTextTarget = Omit<NativeTextTarget, "cell"> & { readonly cell: "name" | "narration" | "visual" };
type MatchRange = { readonly target: FindTextTarget; readonly start: number; readonly end: number };
type LocatedMatch = {
  readonly start: number;
  readonly end: number;
  readonly before: () => NativeUndoSelectionInput | null;
  readonly edit: NativeReplaceAllRange;
  readonly range?: NativeTextRange;
};
type AnchoredMatch = { readonly target: FindTextTarget; readonly text: string; readonly locate: () => LocatedMatch | null };
type FoundMatch = AnchoredMatch | "unsupported" | null;
type SeenPiece = (MatchRange & { readonly html: string }) | "unsupported" | null;
type NativeRows = { readonly doc: ReturnType<NativeFindPorts["native"]["document"]>; readonly rows: ReturnType<typeof rowsById> };
type MatchSource = {
  text: string;
  cell: ReturnType<typeof scriptCellOf>;
  free: ReturnType<typeof searchablePieces>["free"];
};

function matchRange(match: WriterSearchMatch): MatchRange | null {
  if (match.kind === "visual") return { target: { beat: match.rowId, cell: "visual" }, start: match.from, end: match.to };
  const { anchor, head } = match.range;
  if (anchor.kind === "heading" && head.kind === "heading" && anchor.sceneId === head.sceneId) {
    return { target: { beat: anchor.sceneId, cell: "name" }, start: anchor.offset, end: head.offset };
  }
  return anchor.kind === "beat" && head.kind === "beat" && anchor.rowId === head.rowId
    ? { target: { beat: anchor.rowId, cell: "narration" }, start: anchor.offset, end: head.offset } : null;
}

function rowsById(doc: ReturnType<NativeFindPorts["native"]["document"]>) {
  return new Map(doc.rows.map(row => [row.id, row]));
}

function cellText(doc: ReturnType<NativeFindPorts["native"]["document"]> | NonNullable<ReturnType<typeof documentReader.current>>,
  rows: ReadonlyMap<string, typeof doc.rows[number]>, { beat, cell }: NativeTextTarget) {
  if (cell === "name") return storedSceneName(doc, beat);
  const row = rows.get(beat);
  return cell === "visual" ? row?.visualText : row?.audioText;
}

export function createNativeEditorFind({ native, session, input, editAttribution, publish, report }: NativeFindPorts): FindNativeAccess {
  let anchorSeen: (() => void) | null = null;
  beforeOutsideChange(native.ydoc, () => { if (flags.findOpen()) anchorSeen?.(); });
  return {
    cells: scriptCellOf,
    captureBulkTags(rows, needle, matchCase) {
      const captured = native.captureBulkTags(rows, needle, matchCase);
      return Object.assign((category: string) => {
        const owner = session(), typing = input();
        if (!owner || !typing || native.isClosingOrClosed()) return null;
        try {
          const admission = owner.admit();
          if (admission?.kind === "failed") throw admission.error;
          if (admission) { if (!admission.notified) typing.refuseCommand(admission.reason); return null; }
          if (!editAllowed()) { owner.refuse(UNAVAILABLE); return null; }
          if (typing.beforePress()) return null;
          const result = captured && native.commands.bulkTagVisual(captured, category, editAttribution());
          if (result?.kind === "refused") { typing.refuseCommand(result.reason); return null; }
          publish();
          return result?.kind === "written" ? result.hits : 0;
        } catch (error) {
          report(error);
          owner.refuse(UNAVAILABLE);
          return null;
        }
      }, { hits: captured?.hits ?? 0 });
    },
    capture(matches) {
      if (native.isClosingOrClosed()) return () => null;
      const shown = documentReader.current(), current = native.document();
      const shownRows = new Map(shown?.rows.map(row => [row.id, row]));
      const currentRows = rowsById(current);
      const see = (hit: MatchRange): SeenPiece => {
        const html = shown && cellText(shown, shownRows, hit.target);
        return typeof html === "string" && html === cellText(current, currentRows, hit.target) ? { ...hit, html } : null;
      };
      const projected = new Map<string, string>();
      const capturePiece = (piece: SeenPiece, live: NativeRows, immediate = false): FoundMatch => {
        if (!piece || piece === "unsupported") return piece;
        const { target, start, end, html } = piece, key = JSON.stringify(target);
        if (html !== cellText(live.doc, live.rows, target)) return null;
        let text = projected.get(key);
        if (text === undefined) {
          text = target.cell === "name" ? html : projection(scriptCellOf(html));
          projected.set(key, text);
        }
        const visual = target.cell === "visual";
        const from = target.cell === "name" ? { beat: target.beat, offset: start } : native.projectedCaret(target.beat, start, visual, true);
        const to = target.cell === "name" ? { beat: target.beat, offset: end } : native.projectedCaret(target.beat, end, visual);
        if (!from || !to) return null;
        const matched = text.slice(start, end);
        const joined = target.cell !== "name" && native.captureJoinedRange(target.beat, visual, start, end);
        if (joined) {
          return { target, text: matched, locate: () => {
            const current = joined.locate();
            return current && { ...current, before: () => joined.before,
              edit: { row: target.beat, cell: target.cell, ...current, projected: true } };
          } };
        }
        if (from.beat !== to.beat) return "unsupported";
        const anchorText = () => native.commands.anchorText({ ...target, beat: from.beat }, from.offset, to.offset);
        if (immediate && from.offset < to.offset) {
          const edit = { row: from.beat, cell: target.cell, start: from.offset, end: to.offset };
          return { target, text: matched, locate: () => ({ start, end, edit, before: () => {
            const anchor = anchorText();
            return anchor.kind === "anchored" ? anchor.range : null;
          } }) };
        }
        const anchor = anchorText();
        if (anchor.kind === "anchored") {
          const { range } = anchor, intact = native.captureTextIdentity(range);
          if (!intact) return null;
          return { target, text: matched, locate: () => {
            if (!intact()) return null;
            const selection = native.resolveTextSelection(range);
            if (!selection || selection.anchor.target.beat !== range.target.beat || selection.head.target.beat !== range.target.beat) return null;
            const visualOffset = (point: NativeUndoPoint) => {
              const shown = native.visualPoint(point.target.beat, point.offset);
              return shown?.row === target.beat ? shown.offset : null;
            };
            const start = target.cell === "narration" ? native.narrationOffset(target.beat, range)
              : target.cell === "visual" ? visualOffset(selection.anchor) : selection.anchor.offset;
            const end = target.cell === "narration" ? native.narrationOffset(target.beat, { from: range.to }, -1)
              : target.cell === "visual" ? visualOffset(selection.head) : selection.head.offset;
            if (start === null || end === null || end <= start) return null;
            return { start, end, before: () => range, range,
              edit: { row: range.target.beat, cell: target.cell, start: selection.anchor.offset, end: selection.head.offset } };
          } };
        }
        return target.cell === "visual" && anchor.reason === "range" ? "unsupported" : null;
      };
      let positions: Map<string, number> | undefined;
      const seen = matches.map((match): SeenPiece[] => {
        const single = matchRange(match);
        if (single) return [see(single)];
        if (match.kind !== "narration") return ["unsupported"];
        const { anchor, head } = match.range;
        if (anchor.kind !== "beat" || head.kind !== "beat") return ["unsupported"];
        positions ??= new Map(current.rows.map((row, i) => [row.id, i]));
        const first = positions.get(anchor.rowId), last = positions.get(head.rowId);
        if (first === undefined || last === undefined || first >= last) return [null];
        const span = current.rows.slice(first, last + 1);
        if (span.some(row => shownRows.get(row.id)?.audioText !== row.audioText)) return [null];
        return span.filter(row => row.audioText).map(row => see({
          target: { cell: "narration", beat: row.id },
          start: row.id === anchor.rowId ? anchor.offset : 0,
          end: row.id === head.rowId ? head.offset : projection(scriptCellOf(row.audioText)).length
        }));
      });
      // why: anchoring every match costs seconds on a long script; it waits for a press or an outside change
      const found: FoundMatch[][] = [];
      const liveRows = (): NativeRows => {
        const doc = native.document();
        return { doc, rows: rowsById(doc) };
      };
      const anchored = (index: number, live: NativeRows) =>
        found[index] ??= (seen[index] ?? []).map(piece => capturePiece(piece, live));
      anchorSeen = () => {
        if (native.isClosingOrClosed()) return;
        const live = liveRows();
        seen.forEach((_, i) => anchored(i, live));
      };
      function hold(index: number) {
        if (seen[index] && !found[index] && !native.isClosingOrClosed()) anchored(index, liveRows());
      }
      function indexIn(index: number, next: readonly WriterSearchMatch[]) {
        if (native.isClosingOrClosed()) return -1;
        const group = found[index];
        const hit = group?.[0];
        if (!hit || hit === "unsupported") return -1;
        const position = hit.locate();
        if (!position) return -1;
        if (group && group.length > 1) {
          const tail = group.at(-1);
          if (!tail || tail === "unsupported") return -1;
          const last = tail.locate();
          if (!last) return -1;
          return next.findIndex(match => match.kind === "narration" && match.range.anchor.kind === "beat" &&
            match.range.head.kind === "beat" && match.range.anchor.rowId === hit.target.beat &&
            match.range.head.rowId === tail.target.beat && match.range.anchor.offset === position.start && match.range.head.offset === last.end);
        }
        return next.findIndex(match => {
          const at = matchRange(match);
          return at?.target.beat === hit.target.beat && at.target.cell === hit.target.cell &&
            at.start === position.start && at.end === position.end;
        });
      }
      return Object.assign((index: number | null, text: string) => {
        const owner = session(), typing = input();
        if (!owner || !typing || native.isClosingOrClosed()) return null;
        try {
          // why: admission can finish an open tag before Find can recover the offsets it showed
          let anchoredHits: FoundMatch[][] | null = null;
          if (index !== null) anchoredHits = [anchored(index, liveRows())];
          else if (typing.buffered() || typing.emptied() || document.querySelector("[data-tag-editing]")) {
            const live = liveRows();
            anchoredHits = seen.map((_, i) => anchored(i, live));
          }
          const admission = owner.admit();
          if (admission?.kind === "failed") throw admission.error;
          if (admission) { if (!admission.notified) typing.refuseCommand(admission.reason); return null; }
          if (!editAllowed()) { owner.refuse(UNAVAILABLE); return null; }
          if (typing.beforePress()) return null;
          const current = liveRows();
          const hits = anchoredHits ?? seen.map((group, i) => found[i] ?? group.map(piece => capturePiece(piece, current, true)));
          if (index !== null && hits[0]?.includes("unsupported")) {
            owner.refuse(UNAVAILABLE);
            return null;
          }

          const { doc, rows } = current;
          const read = new Map<string, MatchSource>();
          const locate = (hit: FoundMatch) => {
            if (!hit || hit === "unsupported") return [];
            const current = hit.locate();
            if (!current) return [];
            const { target } = hit, { start, end } = current;
            const key = JSON.stringify(target);
            let source = read.get(key);
            if (!source) {
              const html = cellText(doc, rows, target);
              if (typeof html !== "string") return [];
              const cell = target.cell === "name" ? [] : scriptCellOf(html);
              source = {
                text: target.cell === "name" ? html : projection(cell),
                cell,
                free: searchablePieces(cell).free,
              };
              read.set(key, source);
            }
            if (source.text.slice(start, end) !== hit.text ||
              target.cell !== "name" && !source.free.some(piece => piece.start <= start && end <= piece.start + piece.text.length)) return [];
            return [{ target, source, ...current }];
          };
          const order = hits.some(group => group.length > 1) ? new Map(doc.rows.map((row, i) => [row.id, i])) : null;
          const headings = new Set(order ? normalizeScenes(doc.sections)?.map(scene => scene.firstSceneId) : []);
          let groups = hits.flatMap(group => {
            const parts = group.flatMap(locate);
            if (!parts[0] || parts.length !== group.length) return [];
            if (!order || parts.length === 1) return [parts];
            let at = order.get(parts[0].target.beat);
            if (at === undefined) return [];
            for (const [i, { target, start, end, source }] of parts.entries()) {
              if (i < parts.length - 1 && end !== source.text.length) return [];
              if (!i) continue;
              if (start !== 0) return [];
              for (;;) {
                const row = doc.rows[++at];
                if (!row || row.paragraphStart || headings.has(row.id)) return [];
                if (row.id === target.beat) break;
                if (row.audioText) return [];
              }
            }
            return [parts];
          });
          const headingsSkipped = index === null ? skippedHeadingMatches(groups, text) : null;
          if (headingsSkipped?.skipped.size) groups = groups.filter(([hit]) => hit && !headingsSkipped.skipped.has(hit));
          const reason = headingsSkipped?.reason ?? "";
          const left = (headingsSkipped?.skipped.size ?? 0) + hits.filter(group => group.includes("unsupported")).length;
          const leading = groups[0], first = leading?.[0];
          if (!leading || !first) {
            if (index !== null) owner.refuse(REWRITE_CELL_CHANGED);
            publish();
            return { changed: 0, left, reason };
          }
          const { target, start, end, source, range, before, edit } = first;
          let length = text.length;
          let step;
          if (index === null || !range || leading.length > 1) {
            if (edit.projected) length = replacementInsert(source.cell, start, end, text).length;
            let selection;
            if (leading.length > 1) {
              const last = leading.at(-1) ?? first;
              const anchor = native.anchorProjectedCaret(target.beat, false, start);
              const head = native.anchorProjectedCaret(last.target.beat, false, last.end);
              if (!anchor || !head) { owner.refuse(REWRITE_CELL_CHANGED); return null; }
              selection = { anchor, head };
            } else selection = before();
            if (!selection) { owner.refuse(REWRITE_CELL_CHANGED); return null; }
            const edits = groups.flatMap(group => group.map(({ edit }, i) => i ? { ...edit, continuation: true as const } : edit));
            step = native.commands.replaceAll.withSelection(selection, edits, text,
              index === null ? undefined : editAttribution());
          } else if (target.cell === "name") {
            const name = source.text.slice(0, start) + text + source.text.slice(end);
            const reason = headingReplacementReason(name);
            if (reason) { owner.refuse(reason); return null; }
            step = native.commands.renameHeading.withSelection(range, range, text);
          } else {
            const insert = replacementInsert(source.cell, start, end, text);
            length = insert.length;
            step = native.commands.replaceText.withSelection(range, range, insert.runs, editAttribution(), undefined, true);
          }
          if (step.result.kind === "refused" || step.result.kind === "recovery") { typing.refuseCommand(step.result.reason); return null; }
          if (step.result.kind === "unchanged") {
            const alreadyMatched = index !== null && target.cell === "name" && source.text.slice(start, end) === text;
            return { changed: 0, left, reason, alreadyMatched };
          }
          const landing = start + length;
          let after: NativeTextRange | null = null;
          if (target.cell === "narration" || edit.projected) {
            after = native.anchorProjectedCaret(target.beat, target.cell === "visual", landing);
          } else {
            const anchor = target.cell === "visual" ? native.commands.anchorText({ ...target, beat: edit.row }, edit.start + length)
              : native.commands.anchorText(target, landing);
            if (anchor.kind === "anchored") after = anchor.range;
          }
          if (after) step.recordAfter(after);
          publish();
          if (after) {
            const selection = native.resolveTextSelection(after);
            const active = document.activeElement;
            if (selection) typing.show(selection);
            if (active instanceof HTMLElement && active.closest("#findbar")) active.focus({ preventScroll: true });
          }
          return { changed: groups.length, left, reason };
        } catch (error) {
          report(error);
          owner.refuse(UNAVAILABLE);
          return null;
        }
      }, { hold, indexIn });
    }
  };
}
