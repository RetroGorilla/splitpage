import * as Y from "yjs";
import { brollInCell } from "../../../core/production/broll.ts";
import { NATIVE_BROLL_LINE_REMOVED, nativeBrollLineHeld, nativeBrollMembers, nativeRemovedBrollLines } from "./broll-claims.ts";
import type { NativeReadRow } from "./reader.ts";
import { planFields, SHOT_NAME_ORIGIN, stored } from "./registry-commands.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeShotKeptByUndo } from "./shot-undo.ts";
import { nativeFieldKey } from "./values.ts";

const BEFORE = Symbol();

const lineIds = (row: NativeReadRow | null | undefined) => row?.visual.flatMap(run => run.atom === "broll" ? [run.id] : []) ?? [];

export function keepRemovedLineWords(script: NativeEditingScript): void {
  const { doc, reader, roots: { shots } } = script;
  const redoing = ({ origin }: Y.Transaction) => origin instanceof Y.UndoManager && origin.redoing;
  const standalone = () => "strandCells" in script && script.standalone;
  const undoing = ({ origin }: Y.Transaction) => origin instanceof Y.UndoManager && origin.undoing;

  function write(transaction: Y.Transaction, before: readonly NativeReadRow[]): void {
    const now = reader.rows();
    const claims = reader.brollClaims(), removed = nativeRemovedBrollLines(claims), writes: (() => void)[] = [];
    const mark = (id: string, value: boolean) => {
      const record = shots.get(id);
      if (record instanceof Y.Map && (record.get(NATIVE_BROLL_LINE_REMOVED) === true) !== value) writes.push(() => { record.set(NATIVE_BROLL_LINE_REMOVED, value); });
    };
    const lost = before.flatMap((row, at) => {
      if (now[at] === row) return [];
      const kept = lineIds(reader.row(row.id)), gone = lineIds(row).filter(id => !kept.includes(id));
      return gone.length ? [{ row, gone }] : [];
    });
    const touched = new Map<unknown, ReadonlySet<string | null>>(transaction.changed);
    // why: a line that Undo brings back is there again, also when a co-writer deleted it too
    if (undoing(transaction) && removed.size) for (const [id, { source, lineRemoved }] of claims) {
      if (!lineRemoved && touched.get(shots.get(id))?.has(NATIVE_BROLL_LINE_REMOVED)) for (const other of removed.get(source) ?? []) mark(other.id, false);
    }
    const live = new Set(lost.length ? now.flatMap(lineIds) : []), members = nativeBrollMembers(claims);
    if (!undoing(transaction) && !standalone()) for (const { row, gone } of lost) {
      const kept = lineIds(reader.row(row.id));
      for (const id of gone) {
        const source = claims.get(id)?.source;
        // why: with only its label deleted the line is still there, and a co-writer's label for it carries on
        if (!source || live.has(id) || !reader.row(row.id) || nativeBrollLineHeld(reader.rowMembers(row.id).flatMap(member => reader.visualItems(member.id)), source)) continue;
        // why: Redo already put the mark back on the label it deleted, whose record holds the last words
        if (!redoing(transaction) || !removed.has(source)) mark(id, true);
        // why: a co-writer's label for this line shows until the mark is written
        for (const other of kept) if (claims.get(other)?.source === source) live.delete(other);
      }
    }
    const nameOf = (id: string) => {
      const record = shots.get(id), name = record instanceof Y.Map ? stored(record, "name") : undefined;
      return typeof name === "string" ? name : undefined;
    };
    // why: as in the B-roll list, only a shot made from the script takes its name from the line under an empty label
    const splitName = (id: string) => {
      const record = shots.get(id);
      return record instanceof Y.Map && stored(record, "origin") === "script" ? nameOf(id) : undefined;
    };
    for (const { row, gone } of lost) for (const { id, name, desc } of brollInCell(row.visual, splitName)) {
      const targets = name && gone.includes(id) ? members.get(claims.get(id)?.source ?? "") ?? [id] : [];
      if (targets.some(target => live.has(target))) continue;
      for (const target of targets) {
        const record = shots.get(target);
        if (!(record instanceof Y.Map) || record.get("removed") === true) continue;
        if (undoing(transaction) && !nativeShotKeptByUndo(record)) continue;
        // why: a field Redo left alone holds what someone wrote since the removal, which must stay
        const words = Object.entries({ name, desc }).filter(([field]) => !redoing(transaction) || field === "name" && !nameOf(target) || touched.get(record)?.has(nativeFieldKey(field)));
        planFields(writes, record, Object.fromEntries(words));
      }
    }
    // why: on the edit's own origin the words join its open undo step, so one Undo takes back both
    if (writes.length) doc.transact(() => { for (const write of writes) write(); }, transaction.origin === script.origin ? script.origin : SHOT_NAME_ORIGIN);
  }

  doc.on("beforeTransaction", transaction => {
    if (!shots.size || script.closed() || transaction.origin !== script.origin && !redoing(transaction) && !undoing(transaction)) return;
    script.guardSharedCallback(() => { transaction.meta.set(BEFORE, reader.rows()); });
  });
  doc.on("afterTransaction", transaction => {
    const before = transaction.meta.get(BEFORE) as readonly NativeReadRow[] | undefined;
    if (before && !script.closed()) script.guardSharedCallback(() => { write(transaction, before); });
  });
}
