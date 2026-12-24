import { archivedBeats } from "../../core/document/archive.ts";
import { shiftBeatsTarget } from "../../application/commands/rows.ts";
import { cloneState } from "../../core/document/clone.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeMoveBlock } from "../../adapters/collab/native/move-commands.ts";
import type { NativeUndoSelectionInput } from "../../adapters/collab/native/text-commands.ts";
import type { CommandOutcome, DocumentStructureIntent } from "../../application/session/document-session.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import { changesBetween } from "../../application/session/projection-changes.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { sceneBeforeBeat, sceneFirstBeatId, sceneGroups, scenesInOrder, storedSceneName } from "../../core/document/scenes.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import { beatPos, joinWithPrevious } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowPos, FlowRange } from "../../core/flow/flow.ts";
import { cellLength, projection } from "../../core/text/runs.ts";
import { scriptCellOf } from "../richtext.ts";
import { documentReader } from "./ports/document.ts";
import { sceneView } from "./editor-owners.ts";
import { notices } from "./ports/effects.ts";
import { editAllowed, sessionStamps } from "./session-owner.ts";
import { sameNativeInsertPlacement } from "./native-shared-input.ts";
import type { mountNativeSharedInput } from "./native-shared-input.ts";
import { sharedPastedRecords } from "./native-shared-clipboard.ts";
import { writerEditPlan } from "./native-writer-edit.ts";
import { writerFlowPorts } from "./writer.ts";

interface NativeStructurePorts {
  readonly native: ReturnType<typeof openNativeSession>;
  readonly session: () => SharedDocumentSession | null;
  readonly input: () => ReturnType<typeof mountNativeSharedInput> | null;
  readonly paintedMembers: (id: string) => readonly string[];
  readonly publish: (saveNow: boolean) => void;
  readonly report: ReportPort;
}

const UNAVAILABLE = "native-command-unavailable";
const DEBOUNCED_SAVES: ReadonlySet<DocumentStructureIntent["kind"]> = new Set(["insert-beat", "remove-beat", "join-beats"]);

type MoveIntent = Extract<DocumentStructureIntent, { kind: "move-beat" | "swap-beats" }>;
function movePlacement(doc: SceneDocument, intent: MoveIntent) {
  const source = doc.rows.findIndex(row => row.id === intent.id);
  if (source < 0) return null;
  const target = intent.kind === "move-beat" ? intent.target : doc.rows[source + intent.direction]?.id;
  if (!target || target === intent.id) return { target: null, previous: null, drop: null };
  const rows = doc.rows.filter(row => row.id !== intent.id);
  const at = rows.findIndex(row => row.id === target);
  if (at < 0) return null;
  const after = intent.kind === "move-beat" ? intent.after : intent.direction > 0;
  const index = at + (after ? 1 : 0), next = rows[index];
  const heading = next && !(intent.kind === "move-beat" && intent.intoScene && !after) ? sceneBeforeBeat(doc, next.id) : undefined;
  const drop: NativeMoveBlock | null = heading ? { kind: "heading", id: heading.id } : next ? { kind: "beat", id: next.id } : null;
  return { target, previous: rows[index - 1]?.id ?? null, drop };
}

type MultiMoveIntent = Extract<DocumentStructureIntent, { kind: "move-beats" | "shift-beats" }>;
function multiMovePlacement(doc: SceneDocument, intent: MultiMoveIntent) {
  const wanted = new Set(intent.ids);
  if (!wanted.size) return { ordered: [] as readonly string[], target: null, previous: null, drop: null };
  let ordered: readonly string[];
  let target: string;
  let after: boolean;
  if (intent.kind === "move-beats") {
    if (wanted.has(intent.target)) return { ordered: [] as readonly string[], target: null, previous: null, drop: null };
    ordered = doc.rows.filter(row => wanted.has(row.id)).map(row => row.id);
    if (ordered.length !== wanted.size) return null;
    target = intent.target;
    after = intent.after;
  } else {
    const present = doc.rows.filter(row => wanted.has(row.id)).length;
    if (present !== wanted.size) return null;
    const shifted = shiftBeatsTarget(doc.rows, intent.ids, intent.direction);
    if (!shifted) return { ordered: [] as readonly string[], target: null, previous: null, drop: null };
    ordered = shifted.ordered;
    target = shifted.target;
    after = shifted.after;
  }
  const rows = doc.rows.filter(row => !wanted.has(row.id));
  const at = rows.findIndex(row => row.id === target);
  if (at < 0) return null;
  const index = at + (after ? 1 : 0), next = rows[index];
  const heading = next && !(intent.kind === "move-beats" && intent.intoScene && !after) ? sceneBeforeBeat(doc, next.id) : undefined;
  const drop: NativeMoveBlock | null = heading ? { kind: "heading", id: heading.id } : next ? { kind: "beat", id: next.id } : null;
  return { ordered, target, previous: rows[index - 1]?.id ?? null, drop };
}

type SceneMoveIntent = Extract<DocumentStructureIntent, { kind: "move-heading" }>;
function scenePlacement(doc: SceneDocument, intent: SceneMoveIntent) {
  const groups = sceneGroups(doc);
  const moving = groups.find(group => group.scene.id === intent.id), target = groups.find(group => group.scene.id === intent.target);
  if (intent.opening && moving && !intent.target && !intent.after && groups[0]?.start && doc.rows[0]?.id === intent.opening.beat) {
    return { first: sceneFirstBeatId(moving.scene), previous: null, drop: intent.opening.beat, same: false };
  }
  if (!moving || !target) return null;
  const first = sceneFirstBeatId(moving.scene);
  if (moving === target || (intent.after ? moving.start === target.end : moving.end === target.start)) {
    return { first, previous: null, drop: null, same: true };
  }
  const moved = new Set(doc.rows.slice(moving.start, moving.end).map(row => row.id));
  const rows = doc.rows.filter(row => !moved.has(row.id));
  const anchor = doc.rows[intent.after ? target.end - 1 : target.start]?.id;
  const at = rows.findIndex(row => row.id === anchor);
  if (at < 0) return null;
  const index = at + (intent.after ? 1 : 0), next = rows[index];
  const heading = next ? sceneBeforeBeat(doc, next.id) : undefined;
  if (next && !heading) return null;
  return { first, previous: rows[index - 1]?.id ?? null, drop: heading?.id ?? null, same: false };
}

function upperOf<Row extends { readonly id: string }>(rows: readonly Row[], id: string): Row | undefined {
  const at = rows.findIndex(row => row.id === id);
  return at > 0 ? rows[at - 1] : undefined;
}

function beatsAlreadyBefore(doc: SceneDocument, ids: readonly string[], drop: NativeMoveBlock | null): boolean {
  const first = doc.rows.findIndex(row => row.id === ids[0]);
  if (first < 0 || ids.some((id, i) => doc.rows[first + i]?.id !== id)) return false;
  const next = doc.rows[first + ids.length];
  const heading = next && sceneBeforeBeat(doc, next.id);
  return heading ? drop?.kind === "heading" && drop.id === heading.id
    : next ? drop?.kind === "beat" && drop.id === next.id : drop === null;
}

export function createNativeEditorStructure({ native, session, input, paintedMembers, publish, report }: NativeStructurePorts) {
  function anchor(beat: string, offset: number, cell: "narration" | "visual" = "narration") {
    const result = native.commands.anchorText({ beat, cell }, offset);
    return result.kind === "anchored" ? result.range : null;
  }

  function flowAnchor(pos: FlowPos) {
    if (pos.kind === "heading") {
      const result = native.commands.anchorText({ beat: pos.sceneId, cell: "name" }, pos.offset);
      return result.kind === "anchored" ? result.range : null;
    }
    const point = native.narrationCaret(pos.rowId, pos.offset);
    return point && anchor(point.beat, point.offset);
  }

  function flowSelection(range: FlowRange | null): NativeUndoSelectionInput | null {
    const from = range && flowAnchor(range.anchor), to = range && flowAnchor(range.head);
    return from && to ? { anchor: from, head: to } : null;
  }

  return (intent: DocumentStructureIntent): CommandOutcome => {
    const owner = session(), typing = input();
    if (!owner || !typing) return { kind: "rejected", reason: "closed" };
    try {
      const moving = intent.kind === "move-beat" || intent.kind === "move-beats" || intent.kind === "swap-beats" || intent.kind === "shift-beats" || intent.kind === "move-heading";
      const inserting = intent.kind === "insert-beat";
      const shown = intent.kind === "move-beat" || intent.kind === "swap-beats" ? documentReader.read(doc => doc && movePlacement(doc, intent)) : null;
      const shownMany = intent.kind === "move-beats" || intent.kind === "shift-beats" ? documentReader.read(doc => doc && multiMovePlacement(doc, intent)) : null;
      const shownScene = intent.kind === "move-heading" ? documentReader.read(doc => doc && scenePlacement(doc, intent)) : null;
      const shownUpper = intent.kind === "join-beats" ? documentReader.read(doc => doc && upperOf(doc.rows, intent.id)?.id) : null;
      const shownInsert = inserting ? documentReader.current() : null;
      const menu = inserting && !intent.focus && intent.id !== null ? typing.takeInsertMenuSelection() : null;
      const pasting = intent.kind === "paste-beats";
      const pasteVisual = pasting ? typing.visualSelection(intent.id) : null;
      const captured = moving || inserting || pasting ? menu?.narration ?? typing.captureMoveSelection() : null;
      const paintedRows = intent.kind === "remove-beats" ? documentReader.current()?.rows : null;
      const selected = intent.kind === "remove-beats"
        ? new Map(intent.ids.map(id => [id, paintedMembers(id)])) : null;
      const pasteRevision = pasting ? native.revision() : null;
      const admission = owner.admit();
      if (admission?.kind === "failed") throw admission.error;
      if (admission) return admission.notified ? admission : owner.refuse(admission.reason);
      if (!editAllowed()) return owner.refuse(UNAVAILABLE);
      if (pasteRevision !== null && (!typing.canPasteBeats() || native.revision() !== pasteRevision)) {
        return owner.refuse("native-selection-stale");
      }
      const movedSelection = captured ? typing.settleMoveSelection(captured) : null;
      const pending = movedSelection ? movedSelection.kind === "refused" && movedSelection.reason : typing.beforePress();
      if (pending) return { kind: "rejected", reason: pending, notified: true };
      const before = native.document();
      const current = moving ? null : typing.currentCaret();
      const visualMove = intent.kind === "swap-beats" ? typing.visualSelection(intent.id) : null;
      let after: NativeUndoSelectionInput | null = (movedSelection?.kind === "ready" ? movedSelection.range : current?.range) ?? null;
      let landing: string | undefined;
      let seam: { readonly beat: string; readonly offset: number } | null = null, notice: string | undefined;
      let step;
      switch (intent.kind) {
        case "insert-beat": {
          const attribution = { by: sessionStamps.editor.name(), at: sessionStamps.clock.nowIso() };
          if (intent.id === null) {
            const target = before.rows.findLast(row => native.hasBeatMarker(row.id))?.id ?? null;
            typing.keyWaitingBroll();
            if (target) {
              after ??= anchor(target, 0);
              step = native.commands.insertAdjacentBeat.withSelection(after, target, "below", attribution);
            } else {
              step = native.commands.createFirstBeat.withSelection(null, "", attribution);
              if (step.result.kind === "written") after = anchor(step.result.created, 0);
            }
            break;
          }
          if (!sameNativeInsertPlacement(shownInsert, before, intent.id, "below")) return owner.refuse(UNAVAILABLE);
          const selection = menu?.visual ?? (intent.focus === "visual" ? typing.visualSelection(intent.id) : after);
          after = selection ?? anchor(intent.id, 0, intent.focus);
          typing.keyWaitingBroll(intent.focus === "visual" ? intent.id : undefined);
          step = native.commands.insertAdjacentBeat.withSelection(after, intent.id, "below", attribution);
          if (step.result.kind === "written" && intent.focus) {
            landing = step.result.created;
            after = anchor(landing, 0, intent.focus);
          }
          break;
        }
        case "paste-beats": {
          const doc = documentReader.current();
          if (!doc || native.revision() !== pasteRevision || !doc.rows.some(row => row.id === intent.id)) {
            return owner.refuse("native-selection-stale");
          }
          const plan = intent.plan(doc, id => native.hasBeatMarker(id));
          if (!plan) return { kind: "noop" };
          const next = cloneState(doc);
          plan.apply(next);
          const records = sharedPastedRecords(doc, next);
          if (!records) return owner.refuse(UNAVAILABLE);
          const at = beatPos(intent.id, 0), range = { anchor: at, head: at };
          const edit = writerEditPlan(doc, {
            rows: next.rows, sections: scenesInOrder(next)?.map(scene => ({ ...scene, name: storedSceneName(doc, scene.id) ?? scene.name })), removedComments: [], selection: range, ops: []
          }, range, writerFlowPorts);
          const first = plan.changes.rowsInserted[0];
          if (!edit || !first || !edit.create.some(row => row.id === first)) return owner.refuse(UNAVAILABLE);
          const attribution = { by: sessionStamps.editor.name(), at: sessionStamps.clock.nowIso() };
          typing.keyWaitingBroll(intent.id);
          step = native.commands.writerEdit.withSelection(pasteVisual ?? after ?? anchor(intent.id, 0), {
            ...edit, ...records, ...(next.title !== doc.title ? { title: next.title } : {})
          }, attribution);
          if (step.result.kind === "written") after = anchor(first, 0);
          break;
        }
        case "archive-beat": {
          const rows = intent.restore ? archivedBeats(before) : before.rows;
          if (!rows.some(row => row.id === intent.id)) return owner.refuse("missing");
          const target = { kind: "editor-beat", id: intent.id, field: "beatArchived" } as const;
          typing.keyWaitingBroll();
          step = intent.restore ? native.commands.clearField.withSelection(after, target)
            : native.commands.setField.withSelection(after, target, true);
          break;
        }
        case "remove-beat": {
          const at = before.rows.findIndex(row => row.id === intent.id);
          if (at < 0) return owner.refuse("missing");
          const selection = current?.range ?? anchor(intent.id, 0);
          typing.keyWaitingBroll();
          step = native.commands.removeRows.withSelection(selection, [intent.id]);
          if (!current || current.row === intent.id) {
            landing = (before.rows[at + 1] ?? before.rows[at - 1])?.id;
            after = landing ? anchor(landing, 0) : null;
          }
          break;
        }
        case "remove-beats": {
          const wanted = new Set(intent.ids);
          const rows = before.rows.filter(row => wanted.has(row.id)), ids = rows.map(row => row.id);
          if (!wanted.size) return { kind: "noop" };
          if (ids.length !== wanted.size) return owner.refuse("missing");
          const currentIds = new Set(before.rows.map(row => row.id));
          // why: a join can absorb an unselected beat into a selected one without changing the surviving row's id
          if (paintedRows?.some((row, index) => {
            const lower = paintedRows[index + 1];
            return wanted.has(row.id) && lower && !currentIds.has(lower.id);
          })) return owner.refuse("native-selection-stale");
          const members: string[] = [];
          for (const id of ids) {
            const seen = selected?.get(id), live = native.readRow(id)?.members;
            if (!seen?.length || !live || seen.length !== live.length || seen.some((member, i) => member !== live[i])) {
              return owner.refuse("native-selection-stale");
            }
            for (const member of live) members.push(member);
          }
          if (intent.stage && !intent.stage(before, ids, Object.freeze(members))) return { kind: "noop" };
          typing.keyWaitingBroll();
          step = native.commands.removeRows.withSelection(current?.range ?? anchor(ids[0] as string, 0), members);
          if (current && ids.includes(current.row)) after = null;
          break;
        }
        case "add-heading": {
          const name = cappedText(intent.name, 200), at = anchor(intent.beat, 0);
          if (!name || sceneBeforeBeat(before, intent.beat)) return { kind: "noop" };
          if (!at) return owner.refuse("missing");
          after ??= at;
          typing.keyWaitingBroll();
          step = native.commands.createHeading.withSelection(after, at, intent.id, name);
          break;
        }
        case "rename-heading":
        case "remove-heading": {
          const scene = scenesInOrder(before)?.find(item => item.id === intent.id);
          if (!scene) return owner.refuse("missing");
          after ??= anchor(sceneFirstBeatId(scene), 0);
          if (intent.kind === "remove-heading") {
            typing.keyWaitingBroll();
            step = native.commands.removeHeading.withSelection(after, intent.id);
          } else {
            const name = cappedText(intent.name, 200);
            const previous = storedSceneName(before, intent.id) ?? scene.name;
            if (!name || name === previous) return { kind: "noop" };
            const length = previous.length;
            const range = native.commands.anchorText({ beat: intent.id, cell: "name" }, 0, length);
            if (range.kind === "refused") return owner.refuse(range.reason);
            typing.keyWaitingBroll();
            step = native.commands.renameHeading.withSelection(after, range.range, name);
          }
          break;
        }
        case "move-beat":
        case "swap-beats": {
          const live = movePlacement(before, intent);
          if (!shown || !live || shown.target !== live.target) return owner.refuse(UNAVAILABLE);
          if (intent.kind === "move-beat" && (shown.previous !== live.previous
            || shown.drop?.kind !== live.drop?.kind || shown.drop?.id !== live.drop?.id)) return owner.refuse(UNAVAILABLE);
          if (!shown.target || beatsAlreadyBefore(before, [intent.id], live.drop)) return { kind: "noop" };
          after ??= visualMove ?? anchor(intent.id, 0);
          typing.keyWaitingBroll();
          step = native.commands.moveBlocks.withSelection(after, [{ kind: "beat", id: intent.id }], live.drop);
          break;
        }
        case "move-beats":
        case "shift-beats": {
          const live = multiMovePlacement(before, intent);
          if (!shownMany || !live || shownMany.target !== live.target
            || shownMany.ordered.length !== live.ordered.length
            || shownMany.ordered.some((id, i) => id !== live.ordered[i])) return owner.refuse(UNAVAILABLE);
          if (intent.kind === "move-beats" && (shownMany.previous !== live.previous
            || shownMany.drop?.kind !== live.drop?.kind || shownMany.drop?.id !== live.drop?.id)) return owner.refuse(UNAVAILABLE);
          if (!shownMany.target || !live.ordered.length || beatsAlreadyBefore(before, live.ordered, live.drop)) return { kind: "noop" };
          after ??= anchor(live.ordered[0] as string, 0);
          typing.keyWaitingBroll();
          step = native.commands.moveBlocks.withSelection(after, live.ordered.map(id => ({ kind: "beat", id })), live.drop);
          break;
        }
        case "move-heading": {
          const live = scenePlacement(before, intent);
          if (!shownScene || !live || shownScene.same !== live.same || shownScene.previous !== live.previous
            || shownScene.drop !== live.drop) return owner.refuse(UNAVAILABLE);
          if (live.same) return { kind: "noop" };
          after ??= anchor(live.first, 0);
          typing.keyWaitingBroll();
          step = intent.opening
            ? native.commands.moveHeading.withSelection(after, intent.id, { kind: "beat", id: intent.opening.beat }, intent.opening.id)
            : native.commands.moveHeading.withSelection(after, intent.id, live.drop === null ? null : { kind: "heading", id: live.drop });
          break;
        }
        case "join-beats": {
          const upper = upperOf(before.rows, intent.id), lower = before.rows.find(row => row.id === intent.id);
          if (!upper || !lower) return owner.refuse("missing");
          if (shownUpper !== upper.id) return owner.refuse(UNAVAILABLE);
          const solo = joinWithPrevious(before as unknown as FlowDoc, lower.id, writerFlowPorts);
          if (!solo || "move" in solo) return { kind: "noop" };
          if ("refused" in solo) {
            notices.show(solo.refused, "warn");
            return { kind: "rejected", reason: solo.refused, notified: true };
          }
          const a = scriptCellOf(upper.audioText), b = scriptCellOf(lower.audioText), length = cellLength(a);
          const end = native.narrationCaret(upper.id, length), into = native.readRow(upper.id)?.members.at(-1) ?? upper.id;
          if (!end) return owner.refuse(UNAVAILABLE);
          const glue = length && cellLength(b) && !/\s$/.test(projection(a)) ? " " : "";
          typing.keyWaitingBroll();
          step = native.commands.joinRow.withSelection(flowSelection(intent.selection) ?? after ?? anchor(lower.id, 0), lower.id, into, glue);
          seam = cellLength(b) ? native.narrationCaret(upper.id, length + glue.length, true) : end;
          after = seam && anchor(seam.beat, seam.offset);
          notice = solo.notice;
          break;
        }
      }
      if (step.result.kind === "refused") return owner.refuse(step.result.reason);
      if (step.result.kind === "unchanged") return { kind: "noop" };
      step.recordAfter(after);
      const changes = changesBetween(before, native.document());
      publish(!DEBOUNCED_SAVES.has(intent.kind));
      if (seam) {
        const point = { target: { beat: seam.beat, cell: "narration" }, offset: seam.offset } as const;
        typing.show({ anchor: point, head: point });
        if (notice) notices.show(notice, "ok");
      } else if (landing) {
        const cell = intent.kind === "insert-beat" ? intent.focus ?? "narration" : "narration";
        const point = { target: { beat: landing, cell }, offset: 0 } as const;
        typing.show({ anchor: point, head: point });
      } else if (!inserting && !pasting && movedSelection?.kind === "ready") {
        typing.show(movedSelection.selection);
      } else if (visualMove && intent.kind === "swap-beats") {
        const anchor = native.resolveTextSelection(visualMove.anchor)?.anchor;
        const head = native.resolveTextSelection(visualMove.head)?.head;
        if (anchor && head) {
          const doc = documentReader.current();
          if (doc) sceneView().reveal(doc, intent.id);
          typing.show({ anchor, head });
        }
      }
      return { kind: "applied", generation: owner.generation(), changes };
    } catch (error) {
      report(error);
      return owner.refuse(UNAVAILABLE);
    }
  };
}
