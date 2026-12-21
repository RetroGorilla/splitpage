import type { Notice, NoticePort } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { cloneState } from "../../core/document/clone.ts";
import { draftMigrate } from "./draft-restore.ts";
import type { KeyValueStorage } from "./conflict-stash.ts";
import type { HistoryOwner, HistoryWriteResult } from "./history-ports.ts";
import { undoPointTicket } from "../session/apply-merge.ts";
import type { HistoryPort } from "../transitions/ports.ts";

export const NOT_SAVED_COPY_PREFIX = "splitpage-not-saved-copy:";

const OPEN_AS_NEW = "Open as a new script";

export type NotSavedReason = "open" | "changed";

export interface NotSavedCopyStorage extends KeyValueStorage {
  readonly length: number;
  readonly key: (index: number) => string | null;
}

export interface NotSavedCopiesPorts {
  readonly history: HistoryPort & Pick<HistoryOwner, "getHistorySnapshot" | "listDocHistory">;
  readonly storage: () => NotSavedCopyStorage | null | undefined;
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly migrate: (raw: unknown) => ValidatedDocument;
  readonly open: (doc: ValidatedDocument, keep: string, notice: string) => boolean;
  readonly now: () => number;
  readonly report: (error: unknown) => void;
}

export interface NotSavedCopies {
  readonly keep: (doc: ValidatedDocument, fileName: string, why: NotSavedReason) => Promise<void>;
  readonly offerKept: () => Promise<void>;
  readonly recordsChanged: () => void;
  readonly dispose: () => void;
}

interface NotSavedRecord {
  readonly docId: string;
  readonly versionId: string;
  readonly fileName: string;
  readonly at: number;
}

type NotSavedText = ValidatedDocument | "gone" | "unavailable";

interface NotSavedOffer {
  readonly key: string | null;
  readonly fileName: string;
  readonly message: string;
  readonly read: () => Promise<NotSavedText>;
}

function recordKey(record: NotSavedRecord): string {
  return NOT_SAVED_COPY_PREFIX + record.docId + "/" + record.versionId;
}

function parseRecord(raw: string | null): NotSavedRecord | null {
  if (raw === null) return null;
  let value: Partial<NotSavedRecord> | null;
  try { value = JSON.parse(raw) as Partial<NotSavedRecord> | null; } catch (e) { return null; }
  if (!value || typeof value.docId !== "string" || typeof value.versionId !== "string" || typeof value.fileName !== "string") return null;
  return { docId: value.docId, versionId: value.versionId, fileName: value.fileName, at: Number(value.at) || 0 };
}

export function createNotSavedCopies(ports: NotSavedCopiesPorts): NotSavedCopies {
  let active = true;
  const offered = new Map<string, Notice>();

  function storage(): NotSavedCopyStorage {
    const found = ports.storage();
    if (!found) throw new Error("no local storage");
    return found;
  }

  function writeRecord(record: NotSavedRecord): string | null {
    const key = recordKey(record);
    try {
      storage().setItem(key, JSON.stringify(record));
      return key;
    } catch (e) { return null; }
  }

  function forget(key: string): void {
    offered.delete(key);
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

  async function store(doc: ValidatedDocument, fileName: string): Promise<string | null> {
    try {
      const ticket = undoPointTicket(ports.history.keep("Not saved to " + fileName, cloneState(doc)));
      const result = await ticket?.done as HistoryWriteResult | undefined;
      if (!ticket || !result?.stored) return null;
      // why: a history kept only in memory also answers stored, and is gone at the next start
      if (!(await ports.history.listDocHistory(ticket.docId)).persistent) return null;
      return writeRecord({ docId: ticket.docId, versionId: ticket.id, fileName, at: ports.now() });
    } catch (error) {
      ports.report(error);
      return null;
    }
  }

  async function readStored(record: NotSavedRecord): Promise<NotSavedText> {
    const stored = await ports.history.getHistorySnapshot({ docId: record.docId, id: record.versionId });
    let doc: ValidatedDocument | null = null;
    try { doc = stored ? draftMigrate(stored.stateJson, ports.migrate) : null; } catch (error) { ports.report(error); }
    if (doc) return doc;
    // why: a failed read also answers null, and dropping the record of a text still stored would put it out of reach,
    // so only a working history that no longer lists the version can say it is gone
    const listed = await ports.history.listDocHistory(record.docId);
    if (!listed.persistent || !listed.usage) return "unavailable";
    if (stored) return "gone";
    return listed.damaged || listed.entries.some(function (entry) { return entry.id === record.versionId; }) ? "unavailable" : "gone";
  }

  function dropGone(key: string | null, fileName: string): void {
    if (key !== null) forget(key);
    ports.notices.show("The script that was not saved to " + fileName + " is no longer in Version history, so it cannot be opened.", "warn", true);
  }

  function offer(given: NotSavedOffer): void {
    const { key } = given;
    const discard = key === null ? undefined : { label: "Discard", run: function () { forget(key); } };
    const notice = ports.notices.showAction(given.message, "warn", OPEN_AS_NEW, function () { void open(given); }, true, discard);
    if (key !== null) offered.set(key, notice);
  }

  async function open(given: NotSavedOffer): Promise<void> {
    const { key, fileName } = given;
    if (key !== null) offered.delete(key);
    const elsewhere = function (): boolean {
      if (!settledElsewhere(key)) return false;
      ports.notices.show("The script that was not saved to " + fileName + " was already opened or discarded in another window.", "warn");
      return true;
    };
    if (elsewhere()) return;
    const doc = await given.read();
    if (!active || elsewhere()) return;
    if (doc === "gone") { dropGone(key, fileName); return; }
    if (doc === "unavailable") {
      ports.notices.show("Version history is not available right now. The script that was not saved to " + fileName + " will be offered again at the next start.", "warn", true);
      return;
    }
    let opened = false;
    try {
      opened = ports.open(doc, "Before opening the script not saved to " + fileName,
        "The script that was not saved to " + fileName + " is open here as an unsaved copy — save it somewhere to keep it.");
    } catch (error) {
      ports.report(error);
      ports.notices.show("Could not open the script that was not saved to " + fileName + ".", "error");
    }
    if (!opened) offer(given);
    else if (key !== null) forget(key);
  }

  return Object.freeze({
    keep: async function (doc: ValidatedDocument, fileName: string, why: NotSavedReason): Promise<void> {
      const kept = cloneState(doc);
      const key = await store(kept, fileName);
      if (!active) return;
      const because = why === "open" ? " because that file is open now." : " because that file changed after it was chosen.";
      offer({
        key,
        fileName,
        message: "The previous script was not saved to " + fileName + because + (key === null
          ? " Its text could not be kept, so open it as a new script before closing this notice."
          : " Its text is kept as a script of its own."),
        read: function () { return Promise.resolve(cloneState(kept)); }
      });
    },
    offerKept: async function (): Promise<void> {
      for (const record of records()) {
        const key = recordKey(record);
        const found = await readStored(record);
        if (!active) return;
        if (found === "unavailable" || offered.has(key) || settledElsewhere(key)) continue;
        if (found === "gone") { dropGone(key, record.fileName); continue; }
        offer({
          key,
          fileName: record.fileName,
          message: "A script that was not saved to " + record.fileName + " is still kept as a script of its own.",
          read: function () { return readStored(record); }
        });
      }
    },
    recordsChanged: function (): void {
      for (const [key, notice] of [...offered]) {
        if (!settledElsewhere(key)) continue;
        offered.delete(key);
        notice.dismiss();
      }
    },
    dispose: function (): void { active = false; }
  });
}
