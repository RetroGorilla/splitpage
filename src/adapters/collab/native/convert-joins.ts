import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import type { NativeDeltaItem } from "./inline.ts";
import {
  NATIVE_JOIN, nativeJoinOf, nativeSeparatorOf, nativeSeparatorRetained, nativeSeparatorTags, retainNativeSeparator, tagNativeSeparator, writeNativeSeparator
} from "./join-separators.ts";
import { writeBeatStart, writeInlineJoin } from "./joined-text.ts";
import { nativeHistoryOutline } from "./pending-edits.ts";
import { nativeSegmentSpans, readNativeOnce } from "./reader.ts";
import { declareNativeRoots, NATIVE_JOIN_FORMAT } from "./roots.ts";
import type { NativeRoots } from "./roots.ts";
import { mintNativeId, sameNativeValue } from "./values.ts";

function project(roots: NativeRoots) {
  const format = roots.meta.get("format");
  if ((format !== 1 && format !== 2 && format !== NATIVE_JOIN_FORMAT) || !roots.births.size ||
      !(roots.meta.get("title") instanceof Y.Text)) throw new Error("Incomplete or unexpected script format");
  return readNativeOnce(roots, reader => {
    const document = reader.document();
    if (!document.docId) throw new Error("Missing script identity");
    const problems = reader.problems();
    if (problems.some(({ kind }) => ["bad-value", "bad-key", "no-text", "no-segment", "no-order", "unknown-embed",
      "missing-beat-record", "missing-visual", "missing-heading-record", "missing-name"].includes(kind))) {
      throw new Error("Incomplete or malformed script records");
    }
    return { document, rows: reader.rows(), outline: nativeHistoryOutline(reader), pictures: reader.pictureReferences(), problems };
  });
}

export function validateJoinUpgradeSource(roots: NativeRoots) {
  return project(roots).problems;
}

function load(doc: Y.Doc, bytes: Uint8Array) {
  const roots = declareNativeRoots(doc);
  Y.applyUpdate(doc, bytes);
  if (!Y.snapshotContainsUpdate(Y.snapshot(doc), bytes)) throw new Error("Incomplete script");
  return roots;
}

function atCut<T>(source: Y.Doc, marker: Y.Snapshot, read: (doc: Y.Doc, roots: NativeRoots) => T): T {
  const head = Y.snapshot(source);
  if ([...marker.sv].some(([id, clock]) => clock > (head.sv.get(id) ?? 0)) ||
      !Y.equalSnapshots(head, Y.createSnapshot(Y.mergeDeleteSets([head.ds, marker.ds]), head.sv))) {
    throw new Error("Version is outside the script history");
  }
  const cut = new Y.Doc({ gc: false });
  try {
    const roots = declareNativeRoots(cut);
    Y.createDocFromSnapshot(source, marker, cut);
    if (!Y.equalSnapshots(Y.snapshot(cut), marker)) throw new Error("Incomplete script history");
    return read(cut, roots);
  } finally { cut.destroy(); }
}

export function upgradeNativeJoins(doc: Y.Doc, baseline = Y.encodeSnapshotV2(Y.snapshot(doc)), generation: string = crypto.randomUUID()) {
  const roots = declareNativeRoots(doc), format = roots.meta.get("format");
  if ((format !== 1 && format !== 2) || roots.meta.has("joinBaseline") || roots.meta.has("joinSourceFormat") ||
      roots.meta.has("joinGeneration") || !joinGeneration(generation)) {
    throw new Error("Expected a previous script format");
  }
  const before = project(roots);
  const deferred = new Map<string, string>(), marked = new Map<string, NativeDeltaItem["attributes"]>();
  const visible = readNativeOnce(roots, reader => {
    const separators = new Map<string, string>();
    for (const row of reader.rows()) {
      for (const member of row.members.slice(1)) separators.set(member, "");
      for (const seam of reader.projectedSeams(row.id, false)) {
        separators.set(seam.member, seam.glue);
        if (seam.attributes) marked.set(seam.member, seam.attributes);
      }
    }
    for (const [id, record] of roots.beats) {
      const join = nativeJoinOf(record);
      if (!join || separators.get(id) || nativeSeparatorRetained(record, join, false)) continue;
      const lower = reader.noticeBeat(id);
      let upper = reader.noticeBeat(join.into);
      if (!lower?.narration.length || !upper) {
        separators.set(id, "");
        continue;
      }
      // why: a split can temporarily interrupt a chain of empty members above this separator.
      const seen = new Set([id]);
      while (upper && !seen.has(upper.id) && !upper.narration.length) {
        seen.add(upper.id);
        upper = upper.joined && reader.noticeBeat(upper.joined.into);
      }
      if (!upper || seen.has(upper.id)) separators.set(id, "");
      else if (upper.row !== lower.row) {
        deferred.set(id, upper.id);
        separators.delete(id);
      }
    }
    return separators;
  });
  const seen = new Set<string>(), plans: (() => void)[] = [];
  for (const segment of roots.segments.values()) {
    const text = segment.get("text"), spans = nativeSegmentSpans(segment);
    if (!(text instanceof Y.Text) || !spans) throw new Error("Invalid segment");
    // why: right-to-left insertion keeps the old offsets valid for every beat in a shared segment.
    for (const span of spans.reverse()) {
      if (span.items.some(({ insert }) => typeof insert !== "string" && ("beatStart" in insert || "joinUnit" in insert))) {
        throw new Error("Mixed join formats");
      }
      if (!span.key?.startsWith("b:")) continue;
      const beat = span.key.slice(2), member = roots.beats.get(beat), join = nativeJoinOf(member);
      const raw = member?.get(NATIVE_JOIN);
      if (seen.has(beat) || !(member instanceof Y.Map) || (member.has(NATIVE_JOIN) && !join) ||
          (raw && typeof raw === "object" && "inline" in raw)) {
        throw new Error("Ambiguous beat or join");
      }
      seen.add(beat);
      plans.push(() => {
        writeBeatStart(text, span.start, beat);
        if (!join) return;
        const occurrence = join.occurrence ?? mintNativeId(doc, "j");
        const glue = nativeSeparatorOf(member, join, false);
        if (!join.occurrence) {
          if (glue !== join.glue) writeNativeSeparator(member, { ...join, occurrence }, false, glue);
          const fresh = { ...join, occurrence }, visual = nativeSeparatorOf(member, join, true);
          if (visual !== "\n") writeNativeSeparator(member, fresh, true, visual);
          if (nativeSeparatorRetained(member, join, true)) retainNativeSeparator(member, fresh, true, "left");
          for (const application of nativeSeparatorTags(member, join, true)) tagNativeSeparator(member, fresh, true, application);
        }
        writeInlineJoin(member, text, span.start, beat, join.into, join.glue, occurrence, visible.get(beat) ?? glue, deferred.get(beat), marked.get(beat));
      });
    }
  }
  doc.transact(() => {
    roots.meta.set("joinBaseline", baseline);
    roots.meta.set("joinGeneration", generation);
    roots.meta.set("joinSourceFormat", format);
    roots.meta.set("format", NATIVE_JOIN_FORMAT);
    for (const apply of plans) apply();
  });
  if (!sameNativeValue(before, project(roots))) throw new Error("Script changed during join upgrade");
  return before;
}

export function convertJoinHead(bytes: Uint8Array, markers: Iterable<Uint8Array> = []) {
  const source = new Y.Doc({ gc: false }), next = new Y.Doc({ gc: false }), reopened = new Y.Doc({ gc: false });
  try {
    load(source, bytes);
    load(next, bytes);
    const expected = upgradeNativeJoins(next);
    const state = Y.encodeStateAsUpdate(next), copy = load(reopened, state);
    const baseline = copy.meta.get("joinBaseline");
    if (!(baseline instanceof Uint8Array) || !Y.equalSnapshots(Y.decodeSnapshotV2(baseline), Y.snapshot(source)) ||
        !sameNativeValue(expected, project(copy))) throw new Error("Upgraded script did not reopen intact");
    let cuts = 0;
    const inspect = (_doc: Y.Doc, roots: NativeRoots) => project(roots);
    for (const encoded of [baseline, ...markers]) {
      const marker = Y.decodeSnapshotV2(encoded);
      if (!sameNativeValue(atCut(source, marker, inspect), atCut(reopened, marker, inspect))) {
        throw new Error("Script history changed during upgrade");
      }
      if (encoded !== baseline) cuts++;
    }
    return { state, original: Uint8Array.from(bytes), cuts };
  } finally {
    source.destroy();
    next.destroy();
    reopened.destroy();
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export function validateJoinedSeed(state: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try {
    const roots = load(doc, state);
    if (roots.meta.get("format") !== NATIVE_JOIN_FORMAT || !joinGeneration(roots.meta.get("joinGeneration")) ||
        !(roots.meta.get("joinBaseline") instanceof Uint8Array)) throw new Error("Expected a converted script");
    project(roots);
  } finally { doc.destroy(); }
}

export function returningJoinCopy(converted: Uint8Array, device: Uint8Array) {
  const current = new Y.Doc({ gc: false }), local = new Y.Doc({ gc: false });
  try {
    const roots = load(current, converted), older = load(local, device);
    const baseline = roots.meta.get("joinBaseline"), format = older.meta.get("format");
    if (roots.meta.get("format") !== NATIVE_JOIN_FORMAT || !joinGeneration(roots.meta.get("joinGeneration")) || (format !== 1 && format !== 2)) {
      throw new Error("Expected an upgraded script and an older device");
    }
    if (roots.meta.get("docId") !== older.meta.get("docId") || ![...older.births.keys()].some(id => roots.births.has(id))) {
      throw new Error("Different shared script");
    }
    const saved = project(older);
    // why: matching clocks alone cannot prove a deletion or a conflicting offline edit was included.
    if (baseline instanceof Uint8Array) {
      try {
        const covered = atCut(current, Y.decodeSnapshotV2(baseline), (base, original) =>
          original.meta.get("format") === roots.meta.get("joinSourceFormat") &&
          Y.snapshotContainsUpdate(Y.snapshot(base), device) &&
          atCut(base, Y.snapshot(local), (cut, prior) => sameNativeValue(project(prior), saved) &&
            sameBytes(Y.encodeStateAsUpdate(cut), Y.encodeStateAsUpdate(local))));
        if (covered) return { kind: "covered" as const };
      } catch {
        // why: a missing part of the upgrade history must never discard a readable device copy.
      }
    }
    const copy: Partial<typeof saved.document> = { ...saved.document };
    delete copy.docId;
    return { kind: "recover" as const, original: Uint8Array.from(device), file: JSON.stringify(copy, null, 2) };
  } finally {
    current.destroy();
    local.destroy();
  }
}
