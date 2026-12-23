import type { Notice, NoticePort } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { cloneState } from "../../core/document/clone.ts";
import { draftMigrate } from "./draft-restore.ts";
import type { KeyValueStorage } from "./conflict-stash.ts";
import type { HistoryOwner, HistoryWriteResult } from "./history-ports.ts";
import { undoPointTicket } from "../session/apply-merge.ts";
import type { UndoPointTicket } from "../session/apply-merge.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { HistoryPort, KeptOnLeaving, LeavingPort } from "../transitions/ports.ts";
import { hasWriting, sameWriting, writingName } from "./kept-writing.ts";

export const NOT_SAVED_COPY_PREFIX = "splitpage-not-saved-copy:";

const OPEN_AS_NEW = "Open as a new script";
const BEFORE_ANOTHER = "Before opening another script";

export type NotSavedReason = "open" | "changed" | "not-downloaded" | { readonly failed: string };

export interface NotSavedCopyStorage extends KeyValueStorage {
  readonly length: number;
  readonly key: (index: number) => string | null;
}

export interface NotSavedCopiesPorts {
  readonly history: HistoryPort & Pick<HistoryOwner, "getHistorySnapshot" | "listDocHistory">;
  readonly storage: () => NotSavedCopyStorage | null | undefined;
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly script: {
    readonly openId: () => string | null;
    readonly lostFile?: (docId: string, reloaded: boolean) => Promise<string | null> | null;
    readonly neverSaved: () => boolean;
    readonly unsaved: () => boolean;
    readonly base: () => DocumentView | null;
    readonly changes: () => number;
  };
  readonly claims: {
    readonly take: (key: string) => Promise<boolean>;
    readonly drop: (key: string) => void;
  };
  readonly migrate: (raw: unknown) => ValidatedDocument;
  readonly open: (doc: ValidatedDocument, keep: string, notice: string) => boolean;
  readonly now: () => number;
  readonly report: (error: unknown) => void;
}

export interface NotSavedCopies {
  readonly keep: (doc: ValidatedDocument, fileName: string | undefined, why: NotSavedReason) => Promise<void>;
  readonly leaving: LeavingPort;
  readonly joining: (outgoing: DocumentView, stays: boolean) => (arrived: DocumentView | null) => void;
  readonly saved: (docId: string, changes: number) => void;
  readonly offerKept: () => Promise<void>;
  readonly recordsChanged: () => void;
  readonly dispose: () => void;
}

interface NotSavedRecord {
  readonly docId: string;
  readonly versionId: string;
  readonly fileName?: string | undefined;
  readonly at: number;
}

type NotSavedText = ValidatedDocument | "gone" | "unavailable";

interface NotSavedOffer {
  readonly key: string | null;
  readonly fileName: string | undefined;
  readonly message: string;
  readonly read: () => Promise<NotSavedText>;
  readonly shown?: (notice: Notice) => void;
  readonly done?: () => void;
}

interface LeftText {
  readonly doc: ValidatedDocument;
  readonly changes: number;
  readonly carrier: string | null;
  carried: boolean;
  carrierSaved: boolean;
  quiet: boolean;
  settled: boolean;
  record: NotSavedRecord | null;
  refusal: { readonly fileName: string | undefined; readonly why: NotSavedReason } | null;
  notice: Notice | null;
}

function recordKey(record: NotSavedRecord): string {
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

function scriptNotSaved(fileName: string | undefined): string {
  return "script that was " + (fileName === undefined ? "never saved to a file" : "not saved to " + fileName);
}

function named(doc: DocumentView): string {
  return "“" + writingName(doc) + "”";
}

function wasNotSaved(doc: DocumentView, fileName?: string): string {
  return named(doc) + " was " + (fileName === undefined ? "never saved to a file" : "not saved to " + fileName);
}

function refused({ fileName, why }: NonNullable<LeftText["refusal"]>, doc: DocumentView, who = "The previous script"): string {
  if (why === "not-downloaded") return named(doc) + " was replaced before it could be downloaded.";
  if (typeof why === "object") {
    return (fileName === undefined ? named(doc) + " could not be saved" : who + " could not be saved to " + fileName) + " — " + why.failed + ".";
  }
  return who + " was not saved to " + fileName +
    (why === "open" ? " because that file is open now." : " because that file changed after it was chosen.");
}

function offerText(sentence: string, stored: boolean): string {
  return sentence + (stored
    ? " Its text is kept as a script of its own."
    : " Its text could not be kept, so open it as a new script before closing this notice.");
}

export function createNotSavedCopies(ports: NotSavedCopiesPorts): NotSavedCopies {
  let active = true;
  const offered = new Map<string, Notice>();
  const left = new Map<string, LeftText>();
  const dealtWith = new Set<string>();
  let joiningText: LeftText | null = null;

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

  function forget(key: string): void {
    offered.delete(key);
    try { storage().removeItem(key); } catch (e) {}
    ports.claims.drop(key);
  }

  function finish(docId: string): void {
    left.delete(docId);
    // why: a Save of this text may still be running, and must not offer it again when it fails
    dealtWith.add(docId);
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

  async function storedVersion(kept: unknown): Promise<UndoPointTicket | null> {
    try {
      const ticket = undoPointTicket(kept);
      const result = await ticket?.done as HistoryWriteResult | undefined;
      if (!ticket || !result?.stored) return null;
      // why: a history kept only in memory also answers stored, and is gone at the next start
      return (await ports.history.listDocHistory(ticket.docId)).persistent ? ticket : null;
    } catch (error) {
      ports.report(error);
      return null;
    }
  }

  function keepVersion(label: string, doc: DocumentView): unknown {
    try { return ports.history.keep(label, doc); } catch (error) { ports.report(error); return null; }
  }

  function recordOf(version: UndoPointTicket, fileName: string | undefined): NotSavedRecord | null {
    const record = { docId: version.docId, versionId: version.id, fileName, at: ports.now() };
    // why: claimed before it can be read, so a window starting right now leaves the offer to this one
    void ports.claims.take(recordKey(record));
    return writeRecord(record);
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

  function dropGone(key: string | null, fileName: string | undefined): void {
    if (key !== null) forget(key);
    ports.notices.show("The " + scriptNotSaved(fileName) + " is no longer in Version history, so it cannot be opened.", "warn", true);
  }

  function offer(given: NotSavedOffer): void {
    const { key } = given;
    const discard = key === null ? undefined : { label: "Discard", run: function () { given.done?.(); forget(key); } };
    const notice = ports.notices.showAction(given.message, "warn", OPEN_AS_NEW, function () { void open(given); }, true, discard);
    if (key !== null) offered.set(key, notice);
    given.shown?.(notice);
  }

  async function open(given: NotSavedOffer): Promise<void> {
    const { key, fileName } = given;
    if (key !== null) offered.delete(key);
    const script = scriptNotSaved(fileName);
    const elsewhere = function (): boolean {
      if (!settledElsewhere(key)) return false;
      ports.notices.show("The " + script + " was already opened or discarded in another window.", "warn");
      return true;
    };
    if (elsewhere()) return;
    const doc = await given.read();
    if (!active || elsewhere()) return;
    if (doc === "gone") { dropGone(key, fileName); return; }
    if (doc === "unavailable") {
      if (key !== null) ports.claims.drop(key);
      ports.notices.show("Version history is not available right now. The " + script + " will be offered again at the next start.", "warn", true);
      return;
    }
    let opened = false;
    try {
      opened = ports.open(doc, fileName === undefined ? "Before opening the script that was never saved" : "Before opening the script not saved to " + fileName,
        "The " + script + " is open here as an unsaved copy — save it somewhere to keep it.");
    } catch (error) {
      ports.report(error);
      ports.notices.show("Could not open the " + script + ".", "error");
    }
    if (!opened) { offer(given); return; }
    given.done?.();
    if (key !== null) forget(key);
  }

  function offerLeft(docId: string, text: LeftText): void {
    const { record, refusal, doc } = text;
    const key = record && recordKey(record);
    if (settledElsewhere(key)) { finish(docId); return; }
    offer({
      key, fileName: refusal?.fileName, message: offerText(refusal ? refused(refusal, doc) : wasNotSaved(doc) + ".", record !== null),
      read: function () { return Promise.resolve(cloneState(doc)); },
      shown: function (notice) { text.notice = notice; },
      done: function () { if (left.get(docId) === text) finish(docId); }
    });
  }

  function departing(outgoing: DocumentView, carrier: string | null): LeftText | null {
    if (!ports.script.neverSaved() || !hasWriting(outgoing) || sameWriting(outgoing, ports.script.base(), ports.migrate)) return null;
    return {
      doc: cloneState(outgoing) as ValidatedDocument, changes: ports.script.changes(), carrier, carried: false, carrierSaved: false,
      quiet: carrier !== null, settled: false, record: null, refusal: null, notice: null
    };
  }

  async function checkFile(doc: ValidatedDocument, ticket: unknown, lost: Promise<string | null>): Promise<void> {
    const fileName = await lost;
    if (!fileName || !active) return;
    const version = await storedVersion(ticket);
    const record = version && recordOf(version, fileName);
    if (active) offer({
      key: record && recordKey(record), fileName, message: offerText(wasNotSaved(doc, fileName) + ".", record !== null),
      read: () => Promise.resolve(cloneState(doc))
    });
  }

  function makeDue(outgoingId: string): void {
    for (const [docId, text] of left) {
      if (!text.quiet) continue;
      text.quiet = false;
      if (text.settled) offerLeft(docId, text);
    }
    // why: a refused Save of this departure must not take over the offer of an earlier one
    if (left.get(outgoingId)?.settled) left.delete(outgoingId);
    dealtWith.delete(outgoingId);
  }

  function leave(text: LeftText, kept: KeptOnLeaving): void {
    left.set(text.doc.docId, text);
    settleLeft(text.doc.docId, text, kept).catch(ports.report);
  }

  async function settleLeft(docId: string, text: LeftText, kept: KeptOnLeaving): Promise<void> {
    const version = await storedVersion(kept.ticket);
    text.carried = !!kept.carried && await storedVersion(kept.carried.ticket) !== null;
    // why: a save that landed, or a later text of the same script, has already settled what becomes of this one
    if (left.get(docId) !== text) return;
    if (text.carried && text.carrierSaved) { drop(docId, text); return; }
    text.record = version && recordOf(version, text.refusal?.fileName);
    text.settled = true;
    if (text.record) for (const older of records()) {
      if (older.docId === docId && older.versionId !== text.record.versionId) dismiss(recordKey(older));
    }
    if (!text.record || !text.carried) text.quiet = false;
    if (active && !text.quiet) offerLeft(docId, text);
  }

  function dismiss(key: string): void {
    const notice = offered.get(key);
    forget(key);
    notice?.dismiss();
  }

  function drop(docId: string, text: LeftText): void {
    finish(docId);
    if (text.record) dismiss(recordKey(text.record));
    text.notice?.dismiss();
  }

  return Object.freeze({
    keep: async function (doc: ValidatedDocument, fileName: string | undefined, why: NotSavedReason): Promise<void> {
      const refusal = { fileName, why };
      const text = left.get(doc.docId);
      if (dealtWith.has(doc.docId) || (text && settledElsewhere(text.record && recordKey(text.record)))) {
        if (active) ports.notices.show(refused(refusal, doc, named(doc)), "warn");
        return;
      }
      const kept = cloneState(doc);
      const version = keepVersion("Not saved to " + (fileName ?? "a file"), kept);
      if (text) {
        // why: the script was kept again as it was replaced, and that later text is the one worth opening
        text.refusal = refusal;
        text.quiet = false;
        if (!text.settled) return;
        text.record = text.record && (writeRecord({ ...text.record, fileName }) ?? text.record);
        text.notice?.dismiss();
        if (active) offerLeft(doc.docId, text);
        return;
      }
      const stored = await storedVersion(version);
      const record = stored && recordOf(stored, fileName);
      if (!active) return;
      offer({
        key: record && recordKey(record), fileName, message: offerText(refused(refusal, kept), record !== null),
        read: function () { return Promise.resolve(cloneState(kept)); }
      });
    },
    leaving: function (outgoing: DocumentView, kept: KeptOnLeaving): void {
      makeDue(outgoing.docId);
      const text = departing(outgoing, kept.carried?.docId ?? null);
      if (text) leave(text, { ticket: kept.ticket ?? keepVersion(BEFORE_ANOTHER, text.doc), carried: kept.carried });
      else if (ports.script.unsaved()) {
        const lost = ports.script.lostFile?.(outgoing.docId, !!kept.reloaded);
        if (lost) {
          const doc = cloneState(outgoing) as ValidatedDocument;
          void checkFile(doc, kept.ticket ?? keepVersion(BEFORE_ANOTHER, doc), lost).catch(ports.report);
        }
      }
    },
    joining: function (outgoing: DocumentView, stays: boolean): (arrived: DocumentView | null) => void {
      const text = stays ? null : departing(outgoing, null);
      joiningText = text;
      // why: nothing can be stored once the shared session runs, so unsaved changes to a file are kept here too
      const ticket = text || (!stays && ports.script.unsaved()) ? keepVersion(BEFORE_ANOTHER, text?.doc ?? outgoing) : null;
      return function (arrived) {
        const landed = joiningText !== text;
        joiningText = null;
        makeDue(outgoing.docId);
        if (text && !landed && !sameWriting(text.doc, arrived, ports.migrate)) leave(text, { ticket, carried: null });
      };
    },
    saved: function (docId: string, changes: number): void {
      if (joiningText?.doc.docId === docId && joiningText.changes === changes) joiningText = null;
      for (const [id, text] of left) {
        if (text.carrier === docId) text.carrierSaved = true;
        // why: the saved file only stands in for this text once its own history is known to have stored the copy
        if ((text.carried && text.carrierSaved) || (id === docId && text.changes === changes)) drop(id, text);
      }
    },
    offerKept: async function (): Promise<void> {
      for (const record of records()) {
        const key = recordKey(record);
        if (record.docId === ports.script.openId()) { dismiss(key); continue; }
        if (left.has(record.docId) || !await ports.claims.take(key)) continue;
        const found = await readStored(record);
        if (!active) return;
        if (found === "unavailable") ports.claims.drop(key);
        if (found === "unavailable" || offered.has(key) || settledElsewhere(key)) continue;
        if (found === "gone") { dropGone(key, record.fileName); continue; }
        offer({
          key,
          fileName: record.fileName,
          message: wasNotSaved(found, record.fileName) + " and is still kept as a script of its own.",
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
