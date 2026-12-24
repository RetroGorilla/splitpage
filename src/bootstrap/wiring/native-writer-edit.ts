import type { NativeWriterEdit } from "../../adapters/collab/native/writer-edit.ts";
import { readFlowBaseReference } from "../../core/collab/base-reference.ts";
import { addGalleryPicture } from "../../core/document/gallery.ts";
import { sceneFirstBeatId, scenesInOrder } from "../../core/document/scenes.ts";
import { orderedRange } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowEdit, FlowPorts, FlowPos, FlowRange } from "../../core/flow/flow.ts";
import { explode, sliceCell } from "../../core/text/edits.ts";
import { cellLength, sameCell } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

function isTarget(pos: FlowPos, id: string, heading: boolean): boolean {
  return pos.kind === "heading" ? heading && pos.sceneId === id : !heading && pos.rowId === id;
}

export function withPastedPictures(plan: NativeWriterEdit, beat: string, pictures: NonNullable<NativeWriterEdit["pastedPictures"]>): NativeWriterEdit | null {
  if (!plan.removeBeats.includes(beat)) return { ...plan, pastedPictures: pictures, pastedInto: beat };
  const at = plan.create.findIndex(row => row.name === undefined), row = plan.create[at];
  if (!row) return null;
  const fields = { ...row.fields };
  if (pictures.some(({ ref, name }) => addGalleryPicture(fields, ref, name) === -1)) return null;
  return { ...plan, create: plan.create.with(at, { ...row, fields }) };
}

export function writerEditPlan(before: FlowDoc, result: FlowEdit, range: FlowRange, ports: FlowPorts, solo = false): NativeWriterEdit | null {
  // why: moving a suffix out of a heading's text cell would copy characters a peer may have concurrently deleted
  if (!result.ops || !solo && result.ops.some(op => op.kind === "split" && op.target.field === "heading")) return null;
  const original = new Map(before.rows.map(row => [row.id, row])), surviving = new Map(result.rows.map(row => [row.id, row]));
  const scenes = new Map((scenesInOrder(before) ?? []).map(scene => [scene.id, scene])), nextScenes = result.sections ?? [];
  const plan: NativeWriterEdit = { splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [...result.removedComments],
    create: [], order: [], paragraphs: [], stamped: [] };
  const headed = new Map(nextScenes.map(scene => [sceneFirstBeatId(scene), scene]));
  for (const row of result.rows) {
    const heading = headed.get(row.id);
    if (heading) plan.order.push({ kind: "heading", id: heading.id });
    plan.order.push({ kind: "beat", id: row.id });
  }
  const splitFrom = new Map<string, string>();
  const prefixes = new Map<string, string>();
  for (const op of result.ops) {
    if (op.kind === "split-before" && op.target.field === "audioText" && original.has(op.target.owner)) {
      splitFrom.set(op.beat, op.target.owner);
      prefixes.set(op.target.owner, op.beat);
    }
    if (op.kind === "split" && op.target.field === "audioText") {
      const parent = splitFrom.get(op.target.owner) ?? op.target.owner;
      if (original.has(parent) && surviving.has(parent)) splitFrom.set(op.beat, parent);
    }
    if (op.kind === "mark") {
      const mark = op.mark.kind;
      if (mark !== "b" && mark !== "i" && mark !== "u" && mark !== "s" && mark !== "hl" && mark !== "dir" && mark !== "cue") return null;
      for (const ref of op.observed) {
        const span = readFlowBaseReference(ref);
        plan.marks.push({ id: span.owner, from: span.from, to: span.to, mark, on: op.mark.value === true });
      }
    }
  }
  const starts = new Map<string, number>(), ends = new Map<string, number>();
  for (const [index, block] of plan.order.entries()) {
    if (block.kind !== "beat") continue;
    if (original.has(block.id)) starts.set(block.id, index);
    const parent = splitFrom.get(block.id);
    if (parent && prefixes.get(parent) !== block.id) ends.set(parent, index);
  }
  const children = new Map<string, NativeWriterEdit["order"]>(), headingParents = new Map<string, string>();
  for (const [parent, end] of ends) {
    const start = starts.get(parent);
    if (start === undefined || start >= end) return null;
    const blocks = plan.order.slice(start + 1, end + 1);
    for (const block of blocks) {
      if (block.kind === "heading") {
        if (scenes.has(block.id)) return null;
        headingParents.set(block.id, parent);
      } else {
        if (original.has(block.id)) return null;
        splitFrom.set(block.id, parent);
      }
    }
    children.set(parent, blocks);
  }
  const marked = new Set(plan.marks.map(item => item.id)), { from, to } = orderedRange(before, range);
  function splice(id: string, name: boolean, old: readonly Run[], chunks: NativeWriterEdit["splices"][number]["insert"]) {
    const prior = explode(old), first = explode(chunks[0]?.runs ?? []), last = explode(chunks.at(-1)?.runs ?? []);
    let start = 0, tail = 0;
    const prefixLimit = isTarget(from, id, name) ? from.offset : isTarget(to, id, name) ? 0 : prior.length;
    const suffixLimit = isTarget(to, id, name) ? prior.length - to.offset : isTarget(from, id, name) ? 0 : prior.length;
    while (start < Math.min(prefixLimit, first.length) && JSON.stringify(prior[start]) === JSON.stringify(first[start])) start++;
    while (tail < Math.min(suffixLimit, prior.length - start, last.length - (chunks.length === 1 ? start : 0))
      && JSON.stringify(prior[prior.length - 1 - tail]) === JSON.stringify(last[last.length - 1 - tail])) tail++;
    const insert = chunks.map((chunk, i) => ({ ...chunk, runs: sliceCell(chunk.runs, i === 0 ? start : 0,
      cellLength(chunk.runs) - (i === chunks.length - 1 ? tail : 0)) }));
    plan.splices.push({ id, name, from: start, to: prior.length - tail, insert });
  }
  for (const [id, row] of original) {
    const next = surviving.get(id);
    if (!next) { plan.removeBeats.push(id); continue; }
    if (row.visualText !== next.visualText) {
      const beforeVisual = ports.cells(row.visualText);
      plan.splices.push({ id, name: false, visual: true, from: 0, to: cellLength(beforeVisual),
        insert: [{ runs: ports.cells(next.visualText) }] });
      plan.stamped.push(id);
    }
    if (!!row.paragraphStart !== !!next.paragraphStart) plan.paragraphs.push({ id, start: !!next.paragraphStart });
    const blocks = children.get(id) ?? [];
    const prefix = prefixes.get(id);
    if (prefix) {
      const text = ports.cells(surviving.get(prefix)?.audioText);
      if (blocks.length || !sameCell([...text, ...ports.cells(next.audioText)], ports.cells(row.audioText))) return null;
      const offset = cellLength(text);
      plan.splices.push({ id, name: false, from: offset, to: offset, insert: [{ boundary: prefix, before: true, runs: [] }] });
      plan.stamped.push(id);
      continue;
    }
    if (row.audioText === next.audioText && !blocks.length) continue;
    plan.stamped.push(id);
    if (marked.has(id)) continue;
    const chunks = [{ runs: ports.cells(next.audioText) }, ...blocks.map(block => block.kind === "heading"
      ? { boundary: block.id, heading: true, runs: [] }
      : { boundary: block.id, runs: ports.cells(surviving.get(block.id)?.audioText) })];
    if (blocks.length && blocks.every(block => block.kind === "beat")
      && sameCell(chunks.flatMap(chunk => [...chunk.runs]), ports.cells(row.audioText))) {
      const boundaries = new Map<number, { boundary: string; runs: Run[] }[]>();
      let offset = cellLength(ports.cells(next.audioText));
      for (const block of blocks) {
        const insert = boundaries.get(offset) ?? [];
        insert.push({ boundary: block.id, runs: [] });
        boundaries.set(offset, insert);
        offset += cellLength(ports.cells(surviving.get(block.id)?.audioText));
      }
      for (const [at, insert] of boundaries) plan.splices.push({ id, name: false, from: at, to: at, insert });
      continue;
    }
    splice(id, false, ports.cells(row.audioText), chunks);
  }
  for (const row of result.rows) {
    if (original.has(row.id)) continue;
    const parent = splitFrom.get(row.id);
    plan.create.push({ id: row.id, ...(parent ? { parent } : {}), narration: parent ? [] : ports.cells(row.audioText),
      visual: ports.cells(row.visualText), fields: Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) });
    plan.stamped.push(row.id);
  }
  for (const scene of nextScenes) {
    const old = scenes.get(scene.id), parent = headingParents.get(scene.id);
    if (!old) plan.create.push({ id: scene.id, name: scene.name, ...(parent ? { parent } : {}), narration: [], visual: [], fields: {} });
    else if (old.name !== scene.name) splice(scene.id, true, [{ text: old.name, marks: {} }], [{ runs: [{ text: scene.name, marks: {} }] }]);
    scenes.delete(scene.id);
  }
  plan.removeHeadings.push(...scenes.keys());
  for (const op of result.ops) {
    const scene = op.kind === "heading-remove" && op.newBeat ? scenes.get(op.heading) : undefined;
    if (scene) plan.splices.push({ id: scene.id, name: true, from: 0, to: scene.name.length, insert: [] });
  }
  return plan;
}
