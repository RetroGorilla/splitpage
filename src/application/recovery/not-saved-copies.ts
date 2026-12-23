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
const NOT_CARRIED = Promise.resolve(false);

export type NotSavedReason = "open" | "changed" | "not-downloaded" | { readonly failed: string };

export interface NotSavedCopyStorage extends KeyValueStorage {
  readonly length: number;
  readonly key: (index: number) => string | null;
}

export interface LeftFile {
  readonly name: string;
  readonly written: () => Promise<unknown>;
}

export interface NotSavedCopiesPorts {
  readonly history: HistoryPort & Pick<HistoryOwner, "getHistorySnapshot" | "listDocHistory">;
  readonly storage: () => NotSavedCopyStorage | null | undefined;
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly script: {
    readonly openId: () => string | null;
    readonly lostFile?: (docId: string, reloaded: boolean) => Promise<string | null> | null;
    readonly file?: () => LeftFile | null;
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
  readonly historyChanged: () => void;
  readonly unstored: () => boolean;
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
  readonly unsaved: boolean;
  readonly changes: number;
  readonly carrier: string | null;
  carried: boolean;
  carrierSaved: boolean;
  quiet: boolean;
  settled: boolean;
  ticket: UndoPointTicket | null;
  record: NotSavedRecord | null;
  refusal: { readonly fileName: string | undefined; readonly why: NotSavedReason } | null;
  notice: Notice | null;
}

interface UnstoredWords {
  readonly doc: ValidatedDocument;
  readonly changes: number;
  readonly file: LeftFile | null;
  readonly ticket: UndoPointTicket | null;
  lost: { readonly fileName: string | undefined; readonly sentence: string } | null;
  settled: boolean;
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

function changesNotSaved(doc: DocumentView, file: LeftFile | null): string {
  return named(doc) + " has changes that were not saved" + (file ? " to " + file.name : "") + ".";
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
  const unstored = new Set<UnstoredWords>();
  let joiningText: LeftText | null = null;
  let joiningWords: UnstoredWords | null = null;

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

  async function storedLater(ticket: UndoPointTicket | null): Promise<UndoPointTicket | null> {
    if (!ticket) return null;
    const { persistent, entries } = await ports.history.listDocHistory(ticket.docId);
    return persistent && entries.some(function (entry) { return entry.id === ticket.id && entry.status === "stored"; }) ? ticket : null;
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
      doc: cloneState(outgoing) as ValidatedDocument, unsaved: ports.script.unsaved(), changes: ports.script.changes(), carrier, carried: false, carrierSaved: false,
      quiet: carrier !== null, settled: false, ticket: null, record: null, refusal: null, notice: null
    };
  }

  function liveWords(doc: ValidatedDocument, ticket: unknown): UnstoredWords {
    return { doc, changes: ports.script.changes(), file: ports.script.file?.() ?? null, ticket: undoPointTicket(ticket), lost: null, settled: false, notice: null };
  }

  function offerWords(words: UnstoredWords, record: NotSavedRecord | null): void {
    const { doc, file, lost } = words;
    offer({
      key: record && recordKey(record), fileName: lost ? lost.fileName : file?.name,
      message: offerText(lost?.sentence ?? changesNotSaved(doc, file), record !== null),
      read: function () { return Promise.resolve(cloneState(doc)); },
      shown: function (notice) { words.notice = notice; },
      done: function () { unstored.delete(words); }
    });
  }

  function settleLost(words: UnstoredWords, version: UndoPointTicket | null): void {
    const record = version && recordOf(version, words.lost?.fileName);
    words.settled = true;
    if (record) unstored.delete(words);
    if (active) offerWords(words, record);
  }

  async function settleWords(words: UnstoredWords, stored: Promise<UndoPointTicket | null>, carried: Promise<boolean>, lost: Promise<string | null> | null): Promise<void> {
    const fileName = await lost;
    const version = await stored;
    if (fileName) {
      words.lost = { fileName, sentence: wasNotSaved(words.doc, fileName) + "." };
      settleLost(words, version);
      return;
    }
    if (version || await carried) { unstored.delete(words); return; }
    // why: a save under way may still write these words, and the notice must not call them lost before it answers
    await words.file?.written();
    words.settled = true;
    if (await storedLater(words.ticket)) { unstored.delete(words); return; }
    if (active && unstored.has(words)) offerWords(words, null);
  }

  function leaveWords(words: UnstoredWords, stored: Promise<UndoPointTicket | null>, carried: Promise<boolean>, lost: Promise<string | null> | null): void {
    unstored.add(words);
    settleWords(words, stored, carried, lost).catch(ports.report);
  }

  async function recheck(): Promise<void> {
    for (const [docId, text] of left) {
      if (!text.settled || text.record || text.carried) continue;
      const version = await storedLater(text.ticket);
      if (!version || !active || left.get(docId) !== text || text.record) continue;
      text.record = recordOf(version, text.refusal?.fileName);
      if (!text.record) continue;
      text.notice?.dismiss();
      if (!text.quiet) offerLeft(docId, text);
    }
    for (const words of unstored) {
      const version = words.settled ? await storedLater(words.ticket) : null;
      if (!version || !active || !unstored.has(words)) continue;
      const record = words.lost && recordOf(version, words.lost.fileName);
      if (words.lost && !record) continue;
      unstored.delete(words);
      words.notice?.dismiss();
      if (record) offerWords(words, record);
    }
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

  function leave(text: LeftText, version: Promise<UndoPointTicket | null>, carried: Promise<boolean>): void {
    left.set(text.doc.docId, text);
    settleLeft(text.doc.docId, text, version, carried).catch(ports.report);
  }

  async function settleLeft(docId: string, text: LeftText, own: Promise<UndoPointTicket | null>, carried: Promise<boolean>): Promise<void> {
    const version = await own;
    text.carried = await carried;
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
      const words: UnstoredWords = {
        doc: kept, changes: NaN, file: null, ticket: undoPointTicket(version), lost: { fileName, sentence: refused(refusal, kept) }, settled: false, notice: null
      };
      unstored.add(words);
      settleLost(words, await storedVersion(version));
    },
    leaving: function (outgoing: DocumentView, kept: KeptOnLeaving): Promise<boolean> {
      if (!kept.sameId) makeDue(outgoing.docId);
      const text = kept.sameId ? null : departing(outgoing, kept.carried?.docId ?? null);
      const unsaved = !text && ports.script.unsaved() && !(ports.script.neverSaved() && !hasWriting(outgoing));
      const lost = unsaved && !kept.sameId ? ports.script.lostFile?.(outgoing.docId, !!kept.reloaded) ?? null : null;
      const doc = text?.doc ?? (unsaved && (kept.ticket || lost) ? cloneState(outgoing) as ValidatedDocument : null);
      const ticket = kept.ticket ?? (doc && keepVersion(BEFORE_ANOTHER, doc));
      const version = storedVersion(ticket);
      const own = version.then(function (found) { return !!kept.ticket && found !== null; });
      const carried = kept.carried ? storedVersion(kept.carried.ticket).then(function (found) { return found !== null; }) : null;
      if (text) {
        text.ticket = undoPointTicket(ticket);
        leave(text, version, carried ?? NOT_CARRIED);
      } else if (doc) leaveWords(liveWords(doc, ticket), version, carried ?? NOT_CARRIED, lost);
      return carried ?? own;
    },
    joining: function (outgoing: DocumentView, stays: boolean): (arrived: DocumentView | null) => void {
      const text = stays ? null : departing(outgoing, null);
      joiningText = text;
      // why: nothing can be stored once the shared session runs, so unsaved changes to a file are kept here too
      const ticket = text || (!stays && ports.script.unsaved()) ? keepVersion(BEFORE_ANOTHER, text?.doc ?? outgoing) : null;
      const version = storedVersion(ticket);
      const words = !text && ticket && hasWriting(outgoing) ? liveWords(cloneState(outgoing) as ValidatedDocument, ticket) : null;
      joiningWords = words;
      if (text) text.ticket = undoPointTicket(ticket);
      return function (arrived) {
        const landed = joiningText !== text || joiningWords !== words;
        joiningText = joiningWords = null;
        makeDue(outgoing.docId);
        if (landed || sameWriting(outgoing, arrived, ports.migrate)) return;
        if (text) leave(text, version, NOT_CARRIED);
        else if (words) leaveWords(words, version, NOT_CARRIED, null);
      };
    },
    saved: function (docId: string, changes: number): void {
      if (joiningText?.doc.docId === docId && joiningText.changes === changes) joiningText = null;
      if (joiningWords?.doc.docId === docId && joiningWords.changes === changes) joiningWords = null;
      for (const words of unstored) {
        if (words.doc.docId !== docId || words.changes !== changes) continue;
        unstored.delete(words);
        words.notice?.dismiss();
      }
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
    historyChanged: function (): void {
      if (active && (unstored.size || left.size)) void recheck().catch(ports.report);
    },
    unstored: function (): boolean {
      return unstored.size > 0 || [...left.values()].some(function (text) { return text.unsaved && !text.record && !text.carried; });
    },
    dispose: function (): void { active = false; }
  });
}
