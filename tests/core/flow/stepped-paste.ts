import { beatPos, caretAt, comparePos, FLOW_REFUSALS, flowOf, headingPos, insertBeats, orderedRange, SCENE_NAME_MAX, withinOneBeat } from "../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowEdit, FlowOutcome, FlowPorts, FlowPos, FlowRange, FlowRow } from "../../../src/core/flow/flow.ts";
import { describeFlow, flowIdentity } from "../../../src/core/flow/operations.ts";
import { scenesInOrder, withSceneFirstBeat } from "../../../src/core/document/scenes.ts";
import type { DocumentScene } from "../../../src/core/document/scenes.ts";
import { clamp, deleteRange, insertCell, splitCell } from "../../../src/core/text/edits.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { autoLinkCell } from "../../../src/core/text/links.ts";
import { cellLength, commentIds, normalizeCell, projection } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";

function scenesOf(doc: Pick<FlowDoc, "rows" | "sections">): readonly DocumentScene[] {
  const originals = Array.isArray(doc.sections) ? doc.sections as readonly DocumentScene[] : [];
  return (scenesInOrder(doc) ?? []).map(scene => {
    const original = originals.find(item => item?.id === scene.id && item.firstSceneId === scene.firstSceneId);
    return typeof original?.name === "string" ? { ...scene, name: original.name } : scene;
  });
}

function indexOfRow(doc: FlowDoc, rowId: string): number {
  return doc.rows.findIndex(row => row.id === rowId);
}

function writeCell(row: FlowRow, cell: readonly Run[]): FlowRow {
  return { ...row, audioText: toHtml(cell) };
}

function withoutFlag(row: FlowRow): FlowRow {
  const next: Record<string, unknown> = { ...row };
  delete next.paragraphStart;
  return next as FlowRow;
}

function withFlag(row: FlowRow): FlowRow {
  return { ...row, paragraphStart: true };
}

function blankRow(id: string, flag: boolean): FlowRow {
  const row: FlowRow = { id, visualText: "", imageRef: null, audioText: "", status: "todo" };
  return flag ? withFlag(row) : row;
}

function edit(doc: FlowDoc, rows: readonly FlowRow[], selection: FlowRange, more?: { sections?: readonly DocumentScene[] | undefined; removedComments?: readonly string[]; notice?: string }): FlowEdit {
  const hasSections = !!more && "sections" in more;
  const sections = hasSections ? more?.sections : scenesOf({ rows, sections: doc.sections });
  return {
    rows,
    sections: hasSections ? sections : sections?.length ? sections : undefined,
    removedComments: more?.removedComments ?? [],
    selection,
    notice: more?.notice
  };
}

function commentsLeftBehind(doc: FlowDoc, removed: ReadonlySet<string>, survivors: readonly FlowRow[], ports: FlowPorts): string[] {
  const gone = new Set(doc.rows.filter(row => removed.has(row.id)).flatMap(row =>
    commentIds(ports.cells(row.audioText)).concat(commentIds(ports.cells(row.visualText)))));
  const kept = new Set(survivors.flatMap(row =>
    commentIds(ports.cells(row.audioText)).concat(commentIds(ports.cells(row.visualText)))));
  return doc.comments.filter(comment => {
    const anchor = comment.anchorId || comment.id;
    return !kept.has(anchor) && (gone.has(anchor) || !!comment.rowId && removed.has(comment.rowId));
  }).map(comment => comment.id);
}

function plural(count: number, word: string): string {
  return count + " " + word + (count === 1 ? "" : "s");
}

function removalNotice(removed: readonly FlowRow[], ports: FlowPorts): string | undefined {
  if (!removed.length) return undefined;
  const visuals = removed.filter(row => ports.hasVisual(row)).length;
  const filmed = removed.filter(row => row.status === "shot").length;
  const details = [visuals ? visuals + " with " + (visuals === 1 ? "a visual" : "visuals") : "", filmed ? filmed + " filmed" : ""].filter(Boolean);
  return "Removed " + plural(removed.length, "beat") + (details.length ? ": " + details.join(", ") : "");
}

function splitBeat(doc: FlowDoc, index: number, offset: number, flag: boolean, ports: FlowPorts): FlowEdit {
  const row = doc.rows[index] as FlowRow;
  const halves = splitCell(ports.cells(row.audioText), offset);
  const fresh = writeCell(blankRow(ports.newId(), flag), halves[1]);
  const rows = doc.rows.slice();
  rows[index] = writeCell(row, halves[0]);
  rows.splice(index + 1, 0, fresh);
  ports.trace?.split(row.id, clamp(ports.cells(row.audioText), offset), fresh);
  return edit(doc, rows, caretAt(beatPos(fresh.id, 0)));
}

function isEdit(outcome: FlowOutcome): outcome is FlowEdit {
  return !!outcome && "rows" in outcome;
}

function afterEdit(doc: FlowDoc, result: FlowEdit): FlowDoc {
  const removed = new Set(result.removedComments);
  return { rows: result.rows, sections: result.sections, comments: doc.comments.filter(comment => !removed.has(comment.id)) };
}

function pastedRuns(pasted: string | readonly Run[], at: FlowPos): readonly Run[] {
  if (typeof pasted !== "string") return pasted;
  const runs = pasted ? [{ text: pasted, marks: {} }] : [];
  return at.kind === "beat" ? autoLinkCell(runs) : runs;
}

type RangeFlowPart =
  | { readonly kind: "heading"; readonly scene: DocumentScene; readonly origin: FlowPos }
  | { readonly kind: "beat"; readonly row: FlowRow; readonly origin: FlowPos };

export function steppedReplaceRange(doc: FlowDoc, range: FlowRange, insert: readonly Run[], ports: FlowPorts, removeWholeStart = false): FlowOutcome {
  if (ports.operations) return describeFlow(doc, ports, traced => steppedReplaceRange(doc, range, insert, traced, removeWholeStart));
  const operationStart = ports.trace?.ops.length ?? 0;
  insert = normalizeCell(insert);
  const { from, to } = orderedRange(doc, range);
  const insertLength = cellLength(insert), insertedName = projection(insert);
  const scenes = scenesOf(doc);
  const headings = new Map(scenes.map(scene => [scene.firstSceneId, scene]));
  const source: RangeFlowPart[] = [];
  for (const row of doc.rows) {
    const scene = headings.get(row.id);
    if (scene) source.push({ kind: "heading", scene, origin: headingPos(scene.id, 0) });
    source.push({ kind: "beat", row, origin: beatPos(row.id, 0) });
  }
  const parts: RangeFlowPart[] = [];
  const removed: FlowRow[] = [];
  const removedHeaders = new Set<string>();
  let replacementRow: FlowRow | undefined;
  for (const part of source) {
    const start = part.origin;
    const length = part.kind === "heading" ? part.scene.name.length : cellLength(ports.cells(part.row.audioText));
    const end = { ...start, offset: length };
    const isFrom = start.kind === from.kind && comparePos(doc, start, { ...from, offset: 0 }) === 0;
    const isTo = start.kind === to.kind && comparePos(doc, start, { ...to, offset: 0 }) === 0;
    const touches = comparePos(doc, from, end) <= 0 && comparePos(doc, start, to) <= 0;
    const exclusiveEmptyEndpoint = part.kind === "beat" && !length && isTo && !isFrom
      && to.offset === 0 && part.row.id !== doc.rows[doc.rows.length - 1]?.id;
    if (!touches || exclusiveEmptyEndpoint) { parts.push(part); continue; }
    const a = isFrom ? from.offset : 0, b = isTo ? to.offset : length;
    const whole = a === 0 && b === length;
    if (part.kind === "heading") {
      const name = part.scene.name.slice(0, a) + (isFrom ? insertedName : "") + part.scene.name.slice(b);
      if (Array.from(name).length > SCENE_NAME_MAX) return { refused: FLOW_REFUSALS.sceneName };
      if (!name.trim()) {
        removedHeaders.add(part.scene.id);
        ports.trace?.emit({ kind: "heading-remove", heading: flowIdentity(part.scene.id),
          observed: ports.trace.span(part.scene.id, 0, length, "heading"), newBeat: null, nextBeat: null });
      } else {
        ports.trace?.replace(part.scene.id, [{ text: part.scene.name, marks: {} }], a, b, isFrom ? insert : [], "heading");
        parts.push({ ...part, scene: { ...part.scene, name } });
      }
    } else if (whole && !withinOneBeat(range) && (removeWholeStart || !(isFrom && insertLength))) {
      removed.push(part.row);
      ports.trace?.remove(doc, part.row, "range");
      if (isFrom && insertLength) {
        replacementRow = writeCell(blankRow(ports.newId(), !!part.row.paragraphStart), insert);
        parts.push({ ...part, row: replacementRow });
      }
    } else {
      const cell = ports.cells(part.row.audioText);
      const left = a < b ? deleteRange(cell, a, b) : cell;
      const next = isFrom && insertLength ? insertCell(left, a, insert).cell : left;
      ports.trace?.replace(part.row.id, cell, a, b, isFrom ? insert : [], "audioText", clamp(left, a));
      parts.push({ ...part, row: a < b || isFrom && insertLength ? writeCell(part.row, next) : part.row });
    }
  }
  const kept = new Map(parts.flatMap(part => part.kind === "beat" ? [[part.row.id, part.row] as const] : []));
  for (const block of flowOf(doc)) {
    if (block.kind !== "paragraph") continue;
    const first = block.beats[0] as FlowRow;
    const survivor = block.beats.find(row => kept.has(row.id) || replacementRow && from.kind === "beat" && row.id === from.rowId);
    if (survivor && first.id !== survivor.id && [...kept.keys()].indexOf(survivor.id) > 0) {
      kept.set(survivor.id, withFlag(kept.get(survivor.id) as FlowRow));
    }
  }
  const protectedBreaks = new Set<string>();
  scenes.forEach(function (scene, index) {
    if (!removedHeaders.has(scene.id)) return;
    const first = indexOfRow(doc, scene.firstSceneId);
    const last = scenes[index + 1] ? indexOfRow(doc, (scenes[index + 1] as DocumentScene).firstSceneId) : doc.rows.length;
    const survivor = doc.rows.slice(first, last).find(row => kept.has(row.id));
    if (survivor) {
      kept.set(survivor.id, withFlag(kept.get(survivor.id) as FlowRow));
      protectedBreaks.add(survivor.id);
    }
  });
  if (from.kind === "beat" && to.kind === "beat" && from.rowId !== to.rowId && (kept.has(from.rowId) || replacementRow)) {
    const tail = kept.get(to.rowId);
    const scene = headings.get(to.rowId);
    if (tail && !protectedBreaks.has(tail.id) && (!scene || removedHeaders.has(scene.id))) kept.set(tail.id, withoutFlag(tail));
  }
  const repaired: RangeFlowPart[] = [];
  parts.forEach(function (part, index) {
    repaired.push(part.kind === "beat" ? { ...part, row: kept.get(part.row.id) as FlowRow } : part);
    if (part.kind === "heading" && parts[index + 1]?.kind !== "beat") {
      repaired.push({ kind: "beat", row: blankRow(ports.newId(), false), origin: beatPos(part.scene.firstSceneId, 0) });
    }
  });
  if (!repaired.some(part => part.kind === "beat")) {
    repaired.push({ kind: "beat", row: blankRow(ports.newId(), false), origin: source[0]?.origin ?? from });
  }
  const rows = repaired.flatMap(part => part.kind === "beat" ? [part.row] : []);
  const sections = repaired.flatMap((part, index) => part.kind === "heading"
    ? [withSceneFirstBeat(part.scene, (repaired[index + 1] as { row: FlowRow }).row.id)] : []);
  if (ports.trace) rows.forEach((row, index) => { if (!doc.rows.some(item => item.id === row.id)) ports.trace?.create(row, rows, index, sections); });
  let caret: FlowPos;
  const firstRow = from.kind === "beat" ? kept.get(from.rowId) ?? replacementRow : undefined;
  const firstHeading = from.kind === "heading" ? sections.find(scene => scene.id === from.sceneId) : undefined;
  if (firstHeading) caret = headingPos(firstHeading.id, from.offset + insertedName.length);
  else if (firstRow) caret = beatPos(firstRow.id, from.offset + insertLength);
  else {
    const next = repaired.find(part => comparePos(doc, part.origin, from) >= 0);
    const last = rows[rows.length - 1] as FlowRow;
    caret = next ? next.kind === "heading" ? headingPos(next.scene.id, 0) : beatPos(next.row.id, 0)
      : beatPos(last.id, cellLength(ports.cells(last.audioText)));
  }
  const notice = removalNotice(removed, ports);
  const removedComments = commentsLeftBehind(doc, new Set(removed.map(row => row.id)), rows, ports);
  ports.trace?.removedComments(operationStart, removedComments);
  return edit(doc, rows, caretAt(caret), {
    sections: sections.length ? sections : undefined,
    removedComments,
    ...(notice ? { notice } : {})
  });
}

export function steppedPasteText(doc: FlowDoc, range: FlowRange, paragraphs: readonly (string | readonly Run[])[], ports: FlowPorts): FlowOutcome {
  if (ports.operations) return describeFlow(doc, ports, traced => steppedPasteText(doc, range, paragraphs, traced));
  const first = paragraphs[0] ?? "";
  let result = steppedReplaceRange(doc, range, pastedRuns(first, orderedRange(doc, range).from), ports);
  if (!isEdit(result)) return result;
  let current = afterEdit(doc, result);
  const removedComments = result.removedComments;
  const notice = result.notice;
  for (const piece of paragraphs.slice(1)) {
    const pos = result.selection.head;
    const broke = pos.kind === "beat" ? splitBeat(current, indexOfRow(current, pos.rowId), pos.offset, true, ports)
      : insertBeats(current, pos, [blankRow(ports.newId(), true)], ports);
    if (!isEdit(broke)) return result;
    const placed = steppedReplaceRange(afterEdit(current, broke), broke.selection, pastedRuns(piece, broke.selection.head), ports);
    if (!isEdit(placed)) return broke;
    result = placed;
    current = afterEdit(current, placed);
  }
  return { ...result, removedComments, notice };
}
