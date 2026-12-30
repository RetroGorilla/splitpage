import * as Y from "yjs";
import { brollInCell } from "../../../core/production/broll.ts";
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
  const undoing = ({ origin }: Y.Transaction) => origin instanceof Y.UndoManager && origin.undoing;

  function write(transaction: Y.Transaction, before: readonly NativeReadRow[]): void {
    const now = reader.rows();
    const lost = before.flatMap((row, at) => {
      if (now[at] === row) return [];
      const kept = lineIds(reader.row(row.id)), gone = lineIds(row).filter(id => !kept.includes(id));
      return gone.length ? [{ row, gone }] : [];
    });
    if (!lost.length) return;
    const live = new Set(now.flatMap(lineIds)), writes: (() => void)[] = [];
    const claims = reader.brollClaims(), named = new Map<string, string[]>(), touched = new Map<unknown, ReadonlySet<string | null>>(transaction.changed);
    for (const [id, { source, state }] of claims) if (state === "named") named.set(source, [...named.get(source) ?? [], id]);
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
      const targets = name && gone.includes(id) ? named.get(claims.get(id)?.source ?? "") ?? [id] : [];
      if (targets.some(target => live.has(target))) continue;
      for (const target of targets) {
        const record = shots.get(target);
        if (!(record instanceof Y.Map) || record.get("removed") === true || !nameOf(target)) continue;
        if (undoing(transaction) && !nativeShotKeptByUndo(record)) continue;
        // why: a field Redo left alone holds what someone wrote since the removal, which must stay
        const words = Object.entries({ name, desc }).filter(([field]) => !redoing(transaction) || touched.get(record)?.has(nativeFieldKey(field)));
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
