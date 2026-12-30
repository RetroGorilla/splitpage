import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { scenesInOrder, storedSceneName } from "../../core/document/scenes.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";
import { beatPos, FLOW_REFUSALS, headingPos, SCENE_NAME_MAX } from "../../core/flow/flow.ts";
import type { FlowRange } from "../../core/flow/flow.ts";
import { cellLength, cleanText } from "../../core/text/runs.ts";
import { cellSelection } from "../../features/common/cell-selection.ts";
import { scriptCellOf } from "../richtext.ts";
import { nativeAnchors } from "./native-anchors.ts";
import type { NativeAnchorReads } from "./native-anchors.ts";
import { UNSUPPORTED } from "./native-refusals.ts";
import { writerControls } from "./writer.ts";

type Native = ReturnType<typeof openNativeSession>;

interface EmptiedHeadingPorts {
  readonly native: NativeAnchorReads & Pick<Native, "document" | "endTypingGroup" | "isClosingOrClosed" | "resolveTextSelection">;
  readonly session: Pick<SharedDocumentSession, "refuse">;
  readonly refuse: (reason: string) => void;
  readonly admissionRefusal: () => string | null;
  readonly publish: () => void;
  readonly stopped: () => boolean;
  readonly gestureOpen: () => boolean;
}

export function createEmptiedHeadings({ native, session, refuse, admissionRefusal, publish, stopped, gestureOpen }: EmptiedHeadingPorts) {
  const { writerSelection } = nativeAnchors(native);
  const emptiedHeadings = new Map<string, { readonly stored: string; readonly first: string; readonly above: string | null; readonly range: NativeTextRange }>();

  function emptiedEntry(id: string) {
    const entry = emptiedHeadings.get(id), shown = writerControls()?.writerFlowControl()?.heldEmptyHeadings().get(id);
    if (entry && shown !== undefined) return { ...entry, shown };
    if (entry) emptiedHeadings.delete(id);
    return null;
  }

  function emptiedStillShown(doc: SceneDocument, id: string, entry: { readonly stored: string; readonly first: string; readonly above: string | null }) {
    const scene = scenesInOrder(doc)?.find(item => item.id === id);
    const index = scene ? doc.rows.findIndex(row => row.id === scene.firstSceneId) : -1;
    return !!scene && scene.name === entry.stored && scene.firstSceneId === entry.first && (doc.rows[index - 1]?.id ?? null) === entry.above;
  }

  function forgetEmptiedHeadings(): boolean {
    if (!emptiedHeadings.size) return false;
    const control = writerControls()?.writerFlowControl();
    for (const id of emptiedHeadings.keys()) control?.holdEmptyHeading(id, null);
    emptiedHeadings.clear();
    return true;
  }

  function dropEmptiedHeadings(): void {
    if (forgetEmptiedHeadings()) writerControls()?.restoreWriterPaint();
  }

  function settleEmptiedHeadings(): void {
    if (!emptiedHeadings.size) return;
    const doc = native.document(), control = writerControls()?.writerFlowControl();
    for (const [id, entry] of [...emptiedHeadings]) {
      if (emptiedEntry(id) && emptiedStillShown(doc, id, entry)) continue;
      emptiedHeadings.delete(id);
      const range = control?.selection();
      control?.holdEmptyHeading(id, null);
      writerControls()?.restoreWriterPaint();
      const live = native.resolveTextSelection(entry.range);
      if (range?.head.kind !== "heading" || range.head.sceneId !== id || !live || storedSceneName(doc, id) === null) continue;
      const at = headingPos(id, live.head.offset);
      control?.place({ anchor: at, head: at });
    }
  }

  function emptiedDelete(heading: Element): string | null {
    const id = heading.getAttribute("data-scene") ?? "", entry = emptiedEntry(id);
    if (!entry) return null;
    const selected = cellSelection(heading);
    return selected && selected.from === selected.to && selected.to >= entry.shown.length ? id : null;
  }

  function removeEmptiedIn(target: Pick<Native, "document" | "commands">): void {
    const doc = target.document();
    for (const [id, entry] of emptiedHeadings) {
      if (emptiedStillShown(doc, id, entry)) target.commands.removeHeading(id);
    }
  }

  function removeEmptiedHeading(id: string, landing: "above" | "below" | "keep"): void {
    const control = writerControls()?.writerFlowControl();
    const range = control?.selection() ?? null;
    emptiedHeadings.delete(id);
    control?.holdEmptyHeading(id, null);
    const refusal = admissionRefusal();
    if (refusal) { refuse(refusal); writerControls()?.restoreWriterPaint(); return; }
    const doc = native.document(), scene = scenesInOrder(doc)?.find(item => item.id === id);
    const before = native.commands.anchorText({ beat: id, cell: "name" }, 0);
    if (!scene || before.kind === "refused") { writerControls()?.restoreWriterPaint(); return; }
    const previous = doc.rows[doc.rows.findIndex(row => row.id === scene.firstSceneId) - 1];
    const keep = landing === "keep" && range && [range.anchor, range.head].every(pos => pos.kind !== "heading" || pos.sceneId !== id);
    const point = landing === "above" && previous ? beatPos(previous.id, cellLength(scriptCellOf(previous.audioText))) : beatPos(scene.firstSceneId, 0);
    const after = keep && range ? range : { anchor: point, head: point };
    const step = native.commands.removeHeading.withSelection(before.range, id);
    if (step.result.kind === "refused") { refuse(step.result.reason); writerControls()?.restoreWriterPaint(); return; }
    if (step.result.kind === "unchanged") return;
    step.recordAfter(writerSelection(after));
    native.endTypingGroup();
    publish();
    if (document.activeElement?.id === "writer-doc") control?.place(after, true);
  }

  function leaveEmptiedHeadings(force = false): void {
    if (!emptiedHeadings.size) return;
    const control = writerControls()?.writerFlowControl();
    if (!control || stopped() || native.isClosingOrClosed()) { dropEmptiedHeadings(); return; }
    if (gestureOpen()) return;
    const range = control.selection();
    if (!force && (!range || document.activeElement?.id !== "writer-doc")) return;
    for (const id of [...emptiedHeadings.keys()]) {
      if (!emptiedEntry(id) || !force && range?.head.kind === "heading" && range.head.sceneId === id) continue;
      removeEmptiedHeading(id, "keep");
    }
  }

  function emptyHeading(id: string, stored: string, name: string, offset: number): boolean {
    const control = writerControls()?.writerFlowControl(), doc = native.document(), at = headingPos(id, offset);
    const scene = scenesInOrder(doc)?.find(item => item.id === id);
    if (!control || !scene) return false;
    if (!emptiedEntry(id)) {
      const whole = native.commands.anchorText({ beat: id, cell: "name" }, 0, stored.length);
      if (whole.kind === "refused") { session.refuse(whole.reason); return true; }
      const above = doc.rows[doc.rows.findIndex(row => row.id === scene.firstSceneId) - 1]?.id ?? null;
      emptiedHeadings.set(id, { stored, first: scene.firstSceneId, above, range: whole.range });
    }
    control.holdEmptyHeading(id, name);
    writerControls()?.restoreWriterPaint();
    control.place({ anchor: at, head: at });
    return true;
  }

  function pasteIntoEmptied(id: string, emptied: { readonly shown: string; readonly range: NativeTextRange }, range: FlowRange, text: string): void {
    const refusal = admissionRefusal();
    if (refusal) { refuse(refusal); return; }
    const stored = storedSceneName(native.document(), id);
    const from = Math.min(range.anchor.offset, range.head.offset), to = Math.max(range.anchor.offset, range.head.offset);
    const name = emptied.shown.slice(0, from) + text + emptied.shown.slice(to), at = headingPos(id, from + text.length);
    if (!text) return;
    if ([...name].length > SCENE_NAME_MAX) { session.refuse(FLOW_REFUSALS.sceneName); return; }
    if (stored === null || /[\r\n]/.test(text) || cleanText(text) !== text) { session.refuse(UNSUPPORTED); return; }
    if (name.trim()) { nameEmptiedHeading(id, emptied.range, name, from + text.length, stored.length); return; }
    writerControls()?.writerFlowControl()?.holdEmptyHeading(id, name);
    writerControls()?.restoreWriterPaint();
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  function nameEmptiedHeading(id: string, emptied: NativeTextRange, name: string, offset: number, stored: number): void {
    const target = { beat: id, cell: "name" } as const, at = headingPos(id, offset);
    const typed = native.commands.anchorText(target, Math.min(offset, stored));
    if (typed.kind === "refused") { session.refuse(typed.reason); return; }
    const step = native.commands.renameHeading.withSelection(typed.range, emptied, name);
    if (step.result.kind === "refused") { refuse(step.result.reason); return; }
    const written = step.result.kind === "written";
    if (written) {
      const after = native.commands.anchorText(target, offset);
      if (after.kind === "anchored") step.recordAfter(after.range);
    }
    emptiedHeadings.delete(id);
    writerControls()?.writerFlowControl()?.holdEmptyHeading(id, null);
    if (written) publish();
    else writerControls()?.restoreWriterPaint();
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  return { hasEmptied: () => emptiedHeadings.size > 0, emptiedEntry, emptiedDelete, emptyHeading, pasteIntoEmptied, nameEmptiedHeading, removeEmptiedHeading, removeEmptiedIn,
    leaveEmptiedHeadings, settleEmptiedHeadings, dropEmptiedHeadings, forgetEmptiedHeadings };
}
