import type { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";

type JournalRow = { seq: number; payload: Uint8Array; editor: string | null; returning_sync: number };
type QuarantineReason = "apply-failed" | "uncovered" | "uncovered-suffix";

export function containsUpdate(cut: Y.Snapshot, update: Uint8Array): boolean {
  try {
    return Y.snapshotContainsUpdate(cut, update);
  } catch {
    return false;
  }
}

function containsBatch(cut: Y.Snapshot, rows: readonly Pick<JournalRow, "payload">[]): boolean {
  try {
    return rows.length === 0 || Y.snapshotContainsUpdate(cut, Y.mergeUpdates(rows.map(row => row.payload)));
  } catch {
    return false;
  }
}

export function hasPendingUpdates(doc: Y.Doc): boolean {
  return doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
}

export function pendingHeadUpdate(doc: Y.Doc): Uint8Array | undefined {
  if (hasPendingUpdates(doc)) return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc));
}

export function encodeJournalHead(doc: Y.Doc, cut: Y.Snapshot, pendingHead?: Uint8Array, state?: Uint8Array): Uint8Array {
  if (hasPendingUpdates(doc)) {
    // why: journal-owned pending bytes must stay out of the head so replay can quarantine them.
    const integrated = new Y.Doc({ gc: false });
    try {
      Y.createDocFromSnapshot(doc, cut, integrated);
      state = Y.encodeStateAsUpdate(integrated);
    } finally {
      integrated.destroy();
    }
  }
  state ??= Y.encodeStateAsUpdate(doc);
  // why: pending bytes loaded from older heads may have no corresponding journal row.
  return pendingHead && !containsUpdate(cut, pendingHead) ? Y.mergeUpdates([state, pendingHead]) : state;
}

export function updateJournal(db: DatabaseSync) {
  const highest = db.prepare(`SELECT max(?, coalesce((SELECT max(seq) FROM update_journal WHERE script = ?), 0),
    coalesce((SELECT max(seq) FROM update_quarantine WHERE script = ?), 0)) AS seq`);
  const insert = db.prepare("INSERT INTO update_journal VALUES (?, ?, ?, ?, ?, ?)");
  const select = db.prepare(`SELECT seq, payload, editor, returning_sync FROM update_journal
    WHERE script = ? AND seq > ? AND seq <= ? ORDER BY seq`);
  const returningRows = db.prepare(`SELECT payload FROM update_journal
    WHERE script = ? AND seq <= ? AND returning_sync = 1 ORDER BY seq`);
  const remove = db.prepare("DELETE FROM update_journal WHERE script = ? AND seq = ?");
  const removeThrough = db.prepare("DELETE FROM update_journal WHERE script = ? AND seq <= ?");
  const quarantineRow = db.prepare(`INSERT INTO update_quarantine
    SELECT *, ?, ?, NULL FROM update_journal WHERE script = ? AND seq = ?`);
  const quarantineExists = db.prepare("SELECT 1 FROM update_quarantine WHERE script = ? AND verified_at IS NULL LIMIT 1");
  const unverified = db.prepare("SELECT seq, payload FROM update_quarantine WHERE script = ? AND verified_at IS NULL");
  const verifyRow = db.prepare("UPDATE update_quarantine SET verified_at = ? WHERE script = ? AND seq = ?");
  function rows(script: string, after = 0, through = Number.MAX_SAFE_INTEGER): JournalRow[] {
    return select.all(script, after, through) as JournalRow[];
  }

  return {
    append(script: string, payload: Uint8Array, editor: string | null, returning: boolean, appliedThrough: number): number {
      const seq = Number(highest.get(appliedThrough, script, script)?.seq) + 1;
      insert.run(script, seq, payload, Date.now(), editor, Number(returning));
      return seq;
    },
    quarantined(script: string): boolean {
      return quarantineExists.get(script) !== undefined;
    },
    covers(script: string, cut: Y.Snapshot, after: number, through: number): boolean {
      return containsBatch(cut, rows(script, after, through));
    },
    verifyReturningRecovery(
      script: string, head: Uint8Array | null, stored: Y.Snapshot | undefined, through: number
    ): void {
      const candidates = unverified.all(script) as Pick<JournalRow, "seq" | "payload">[];
      if (!candidates.length) return;
      const returning = returningRows.all(script, through) as Pick<JournalRow, "payload">[];
      if (!returning.length) return;
      const recovered = new Y.Doc({ gc: false });
      try {
        try {
          if (head) Y.applyUpdate(recovered, head);
          stored ??= Y.snapshot(recovered);
          for (const row of returning) Y.applyUpdate(recovered, row.payload);
        } catch {
          return;
        }
        const proof = Y.snapshot(recovered);
        if (hasPendingUpdates(recovered) || !containsBatch(proof, returning)) return;
        const now = Date.now();
        for (const row of candidates) {
          if (containsUpdate(proof, row.payload) && containsUpdate(stored, row.payload)) verifyRow.run(now, script, row.seq);
        }
      } finally {
        recovered.destroy();
      }
    },
    settle(script: string, cut: Y.Snapshot, through: number, quarantine?: ReadonlyMap<number, QuarantineReason>): void {
      if (through === 0) return;
      const now = Date.now();
      for (const [seq, reason] of quarantine ?? []) {
        quarantineRow.run(reason, now, script, seq);
        remove.run(script, seq);
      }
      // why: replay has already checked all remaining rows against the folded snapshot.
      if (quarantine) {
        removeThrough.run(script, through);
        return;
      }
      const candidates = rows(script, 0, through);
      if (candidates.length === 0) return;
      if (containsBatch(cut, candidates)) {
        removeThrough.run(script, through);
      } else {
        for (const row of candidates) {
          if (containsUpdate(cut, row.payload)) remove.run(script, row.seq);
        }
      }
    },
    replay(script: string, head: Uint8Array | null, store: (
      document: Y.Doc, state: Uint8Array, editors: ReadonlySet<string>, returning: boolean,
      through: number, quarantine: ReadonlyMap<number, QuarantineReason>
    ) => void): Uint8Array | null {
      const backlog = rows(script);
      const last = backlog.at(-1);
      if (!last) return head;
      let folded = new Y.Doc({ gc: false });
      try {
        if (head) Y.applyUpdate(folded, head);
        const pendingHead = pendingHeadUpdate(folded);
        let failed = -1;
        for (const [index, row] of backlog.entries()) {
          try {
            Y.applyUpdate(folded, row.payload);
          } catch {
            failed = index;
            // why: applying a row can throw after changing part of the document.
            folded.destroy();
            folded = new Y.Doc({ gc: false });
            if (head) Y.applyUpdate(folded, head);
            for (const good of backlog.slice(0, index)) Y.applyUpdate(folded, good.payload);
            break;
          }
        }
        const cut = Y.snapshot(folded);
        const quarantine = new Map<number, QuarantineReason>();
        const allCovered = failed < 0 && containsBatch(cut, backlog);
        const editors = new Set<string>();
        let returning = false;
        for (const [index, row] of backlog.entries()) {
          if (index === failed) quarantine.set(row.seq, "apply-failed");
          else if (!allCovered && !containsUpdate(cut, row.payload)) {
            quarantine.set(row.seq, failed >= 0 && index > failed ? "uncovered-suffix" : "uncovered");
          } else {
            if (row.editor) editors.add(row.editor);
            returning ||= row.returning_sync === 1;
          }
        }
        const state = encodeJournalHead(folded, cut, pendingHead);
        store(folded, state, editors, returning, last.seq, quarantine);
        return state;
      } finally {
        folded.destroy();
      }
    }
  };
}
