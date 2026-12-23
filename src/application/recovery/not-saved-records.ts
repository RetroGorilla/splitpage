import type { KeyValueStorage } from "./conflict-stash.ts";
import type { UndoPointTicket } from "../session/apply-merge.ts";

export const NOT_SAVED_COPY_PREFIX = "splitpage-not-saved-copy:";

export interface NotSavedCopyStorage extends KeyValueStorage {
  readonly length: number;
  readonly key: (index: number) => string | null;
}

export interface NotSavedRecordPorts {
  readonly storage: () => NotSavedCopyStorage | null | undefined;
  readonly claims: { readonly take: (key: string) => Promise<boolean> };
  readonly now: () => number;
}

export interface NotSavedRecord {
  readonly docId: string;
  readonly versionId: string;
  readonly fileName?: string | undefined;
  readonly at: number;
}

export function recordKey(record: NotSavedRecord): string {
  return NOT_SAVED_COPY_PREFIX + record.docId + "/" + record.versionId;
}

function parseRecord(raw: string | null): NotSavedRecord | null {
  if (raw === null) return null;
  let value: Partial<NotSavedRecord> | null;
  try { value = JSON.parse(raw) as Partial<NotSavedRecord> | null; } catch (e) { return null; }
  if (!value || typeof value.docId !== "string" || typeof value.versionId !== "string") return null;
  return {
    docId: value.docId, versionId: value.versionId, at: Number(value.at) || 0,
    fileName: typeof value.fileName === "string" ? value.fileName : undefined
  };
}

export function createNotSavedRecords(ports: NotSavedRecordPorts) {
  function storage(): NotSavedCopyStorage {
    const found = ports.storage();
    if (!found) throw new Error("no local storage");
    return found;
  }

  function writeRecord(record: NotSavedRecord): NotSavedRecord | null {
    try {
      storage().setItem(recordKey(record), JSON.stringify(record));
      return record;
    } catch (e) { return null; }
  }

  function remove(key: string): void {
    try { storage().removeItem(key); } catch (e) {}
  }

  function settledElsewhere(key: string | null): boolean {
    if (key === null) return false;
    try { return storage().getItem(key) === null; } catch (e) { return false; }
  }

  function records(): NotSavedRecord[] {
    const found: NotSavedRecord[] = [];
    try {
      const from = storage();
      for (let i = 0; i < from.length; i++) {
        const key = from.key(i);
        const record = key?.startsWith(NOT_SAVED_COPY_PREFIX) ? parseRecord(from.getItem(key)) : null;
        if (record && recordKey(record) === key) found.push(record);
      }
    } catch (e) { return []; }
    return found.sort(function (a, b) { return a.at - b.at; });
  }

  function recordOf(version: UndoPointTicket, fileName: string | undefined): NotSavedRecord | null {
    const record = { docId: version.docId, versionId: version.id, fileName, at: ports.now() };
    // why: claimed before it can be read, so a window starting right now leaves the offer to this one
    void ports.claims.take(recordKey(record));
    return writeRecord(record);
  }

  return Object.freeze({ write: writeRecord, remove, settledElsewhere, list: records, of: recordOf });
}
