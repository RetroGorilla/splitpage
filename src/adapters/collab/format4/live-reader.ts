import * as Y from "yjs";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { nativeBrollClaims } from "../native/broll-claims.ts";
import { nativeCellView } from "../native/inline.ts";
import type { NativeReadRow, NativeOutlineEntry } from "../native/reader.ts";
import { projectNativeRegistries } from "../native/registry-projection.ts";
import type { StrandEditingScript } from "../native/script.ts";
import { deepFrozen } from "../native/values.ts";
import { format4ToDocument, projectBeat } from "./convert.ts";
import { beatKey, headingKey } from "./order.ts";
import { commentAnchor, readSingleBeat, runs, visible } from "./reader.ts";
import type { Format4Session } from "./session.ts";
import { readNativeOnce } from "../native/reader.ts";
import { withNativeSource } from "./upgrade.ts";
import { locate, size } from "./strand-spans.ts";

export function liveReader(s: Format4Session, isClosed: () => boolean) {
  const { roots, spans } = s;
  const hasBeatMarker = (id: string) => visible(s, beatKey(id));
  const showsHeading = (id: string) => visible(s, headingKey(id));
  const visualItems = (id: string) => runs(s, id, "visual");
  const strandCells: StrandEditingScript["strandCells"] = (id, cell) => {
    if (cell === "name" ? !showsHeading(id) : !hasBeatMarker(id)) return [];
    if (cell === "narration") return spans.get(id).map(({ text, start, end, delta }) => ({ text, start, end, items: delta }));
    const text = (cell === "name" ? roots.headings : roots.visuals).get(id);
    if (!text) return [];
    const items = cell === "name" ? [{ insert: text.toString() }] : visualItems(id);
    return [{ text, start: 0, end: text.length, items }];
  };
  function row(id: string): NativeReadRow | null {
    const block = readSingleBeat(s, id);
    if (!block) return null;
    const { id: rowId, audioText, visualText, ...values } = projectBeat(s, block);
    return deepFrozen({ id: rowId, members: [id], narration: block.audioRuns, visual: block.visualRuns, audioText: audioText ?? "", visualText: visualText ?? "", fields: values });
  }
  function outline(): NativeOutlineEntry[] {
    const result: NativeOutlineEntry[] = [];
    for (const key of s.order.ids()) {
      if (!visible(s, key)) continue;
      const id = key.slice(2);
      result.push(key.startsWith("h:") ? { kind: "heading", id, name: String(roots.headings.get(id)) } : { kind: "row", id });
    }
    return result;
  }
  const rows = () => outline().flatMap(entry => entry.kind === "row" ? row(entry.id) ?? [] : []);
  function noticeBeat(id: string) {
    const r = row(id);
    return r && { id, row: id, narration: r.narration, visual: r.visual, fields: r.fields, joined: null };
  }
  function projection() {
    const state = format4ToDocument(s);
    const projected = projectNativeRegistries(state, roots, rows);
    return { ...projected, document: deepFrozen(state) };
  }
  let cache: ReturnType<typeof projection> | undefined;
  const read = () => cache ??= projection();
  let prior = new Set<string>(), layout = true;
  const changed = new Set<string>();
  const reshape = () => { layout = true; };
  roots.order.observe(reshape);
  roots.fields.observe(reshape);
  roots.headings.observeDeep(reshape);
  roots.shots.observeDeep(reshape);
  roots.edited.observe(event => {
    for (const id of event.changes.keys.keys()) changed.add(id);
  });
  roots.narration.observeDeep(events => {
    for (const { target } of events) {
      if (!(target instanceof Y.Text)) return reshape();
      for (const id of spans.members(target)) changed.add(id);
    }
  });
  roots.visuals.observeDeep(events => {
    for (const { target } of events) {
      const id = target instanceof Y.Text && s.visualId(target);
      if (!id) return reshape();
      changed.add(id);
    }
  });
  s.doc.on("afterTransaction", transaction => {
    if (transaction.changed.size) cache = undefined;
  });
  function projectedCaret(beat: string, offset: number, visual: boolean) {
    if (!hasBeatMarker(beat) || offset < 0 || !Number.isSafeInteger(offset)) return null;
    const length = visual ? nativeCellView(visualItems(beat)).length : size(spans.get(beat));
    return offset <= length ? { beat, offset } : null;
  }
  const reader: StrandEditingScript["reader"] = {
    isClosed, row, rows, outline, hasBeatMarker, showsHeading, visualItems, noticeBeat, historyBeat: noticeBeat,
    document(joined) {
      joined?.(new Map());
      return read().document;
    },
    tagGroup: id => read().groups.get(id),
    shotAlternatives: () => read().shotAlternatives,
    brollClaims: () => nativeBrollClaims(roots.shots),
    pictureReferences() {
      const required = refsIn(read().document);
      const baseline = roots.meta.get("sourceBaseline");
      const tracked = new Set(required);
      if (baseline instanceof Uint8Array) {
        for (const sha of originalPictures(baseline)) tracked.add(sha);
      }
      return { required: [...required], tracked: [...tracked] };
    },
    beatBoundary: hasBeatMarker,
    rowMembers: id => hasBeatMarker(id) ? [{ id, glue: "", visualGlue: "" }] : [],
    visualCells: id => strandCells(id, "visual"),
    projectedSeams: () => [],
    joinedNarrationNeighbor: () => null,
    projectedCaret,
    narrationCaret: (id, offset) => projectedCaret(id, offset, false),
    visualCaret: (id, offset) => projectedCaret(id, offset, true),
    visualPoint: (id, offset) => projectedCaret(id, offset, true) && { row: id, offset },
    visualOwner(type, index, assoc) {
      const beat = type instanceof Y.Text && s.visualId(type);
      return beat && hasBeatMarker(beat) ? { beat, inside: assoc < 0 ? index > 0 : index < type.length } : null;
    },
    narrationOwner(type, index, assoc) {
      const point = type instanceof Y.Text && spans.position(type, index);
      return point && hasBeatMarker(point.id) ? { beat: point.id,
        inside: assoc < 0 ? point.offset > 0 : point.offset < size(spans.get(point.id)) } : null;
    },
    narrationOffset(id, point) {
      const at = point.type instanceof Y.Text && spans.position(point.type, point.index);
      return at && at.id === id && hasBeatMarker(id) ? at.offset : null;
    },
    narrationPieces(id, from, to) {
      let offset = 0;
      return spans.get(id).flatMap(({ text, start, end, delta }) => {
        const base = offset;
        offset += end - start;
        const left = Math.max(from, base), right = Math.min(to, offset);
        return left >= right ? [] : [{ member: id, text, start, items: delta, from: start + left - base,
          until: start + right - base, projectedFrom: left, projectedTo: right }];
      });
    },
    narrationPaint(id, retain) {
      const cells = spans.get(id), length = size(cells);
      const point = (offset: number, assoc: 0 | -1) => {
        if (!cells.length || !Number.isSafeInteger(offset) || offset < 0 || offset > length) return null;
        const { text, at } = locate(cells, offset);
        return Y.createRelativePositionFromTypeIndex(text, at, offset === length ? -1 : assoc);
      };
      if (!retain) return point;
      const saved = Array.from({ length: length + 1 }, (_, i) => [point(i, 0), point(i, -1)]);
      return (offset, assoc) => saved[offset]?.[-assoc] ?? null;
    },
    commentAnchor(id) {
      const at = commentAnchor(s, id);
      return at && { rowId: at.id, field: at.field === "visual" ? "visualText" : "audioText" };
    },
    rankedOrder: () => outline().map(({ id, kind }, i) => ({ id, kind: kind === "row" ? "beat" : "heading",
      rank: String(i), head: kind === "row" ? id : null, bound: null })),
    refreshNotice() {
      if (!layout) for (const id of changed) if (prior.has(id) !== hasBeatMarker(id)) reshape();
      if (layout) {
        const current = new Set([...roots.visuals.keys()].filter(hasBeatMarker));
        for (const id of prior) changed.add(id);
        for (const id of current) changed.add(id);
        prior = current;
      }
      const result = { beats: [...changed], layout };
      layout = false;
      changed.clear();
      return result;
    }
  };
  let originals: readonly string[] | undefined;
  function originalPictures(bytes: Uint8Array) {
    return originals ??= withNativeSource(bytes, (_, roots) => readNativeOnce(roots, reader => reader.pictureReferences().tracked));
  }
  return { reader, strandCells };
}
