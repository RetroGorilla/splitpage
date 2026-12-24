import type { Notice, NoticePort } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { cloneState } from "../../core/document/clone.ts";
import { draftMigrate } from "./draft-restore.ts";
import type { HistoryOwner, HistoryWriteResult } from "./history-ports.ts";
import { undoPointTicket } from "../session/apply-merge.ts";
import type { UndoPointTicket } from "../session/apply-merge.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { HistoryPort, KeptOnLeaving, LeavingPort } from "../transitions/ports.ts";
import { hasWriting, sameWriting } from "./kept-writing.ts";
import { offerText, refused, scriptNotSaved, wasNotSaved, writingNamed } from "./not-saved-offer.ts";
import type { NotSavedOffer, NotSavedReason, NotSavedRefusal, NotSavedText } from "./not-saved-offer.ts";
import { createNotSavedRecords, recordKey } from "./not-saved-records.ts";
import type { NotSavedCopyStorage, NotSavedRecord } from "./not-saved-records.ts";
import { createUnstoredWords, writtenBy } from "./unstored-words.ts";
import type { LeftFile, UnstoredWords } from "./unstored-words.ts";

const OPEN_AS_NEW = "Open as a new script";
const BEFORE_ANOTHER = "Before opening another script";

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
    readonly epoch: () => number;
  };
  readonly claims: {
    readonly take: (key: string) => Promise<boolean>;
    readonly drop: (key: string) => void;
  };
  readonly migrate: (raw: unknown) => ValidatedDocument;
  readonly open: (doc: ValidatedDocument, keep: string, notice: string) => boolean;
  readonly now: () => number;
  readonly report: (error: unknown) => void;
  readonly unstoredChanged?: () => void;
}

export interface NotSavedCopies {
  readonly keep: (doc: ValidatedDocument, fileName: string | undefined, why: NotSavedReason, epoch: number) => Promise<void>;
  readonly leaving: LeavingPort;
  readonly nothingToLose: (outgoing: DocumentView) => boolean;
  readonly joining: (outgoing: DocumentView, stays: boolean) => (arrived: DocumentView | null) => void;
  readonly saved: (docId: string, changes: number, epoch: number) => void;
  readonly offerKept: () => Promise<void>;
  readonly recordsChanged: () => void;
  readonly historyChanged: () => void;
  readonly unstored: () => boolean;
  readonly dispose: () => void;
}

interface LeftText {
  readonly doc: ValidatedDocument;
  readonly unsaved: boolean;
  readonly changes: number;
  readonly epoch: number;
  readonly carrier: string | null;
  carried: boolean;
  carrierSaved: boolean;
  quiet: boolean;
  settled: boolean;
  ticket: UndoPointTicket | null;
  record: NotSavedRecord | null;
  refusal: NotSavedRefusal | null;
  notice: Notice | null;
}

export function createNotSavedCopies(ports: NotSavedCopiesPorts): NotSavedCopies {
  let active = true;
  const offered = new Map<string, Notice>();
  const left = new Map<string, LeftText>();
  const dealtWith = new Set<string>();
  const kept = createNotSavedRecords(ports);
  const changed = () => { if (active) ports.unstoredChanged?.(); };
  const words = createUnstoredWords({ active: function () { return active; }, offer, record: kept.of, storedLater, changed,
    sameWords: function (a, b) { return sameWriting(a, b, ports.migrate); }, report: ports.report });
  let joiningText: LeftText | null = null;
  let joiningWords: UnstoredWords | null = null;

  function forget(key: string): void {
    offered.delete(key);
    kept.remove(key);
    ports.claims.drop(key);
  }

  function finish(docId: string): void {
    left.delete(docId);
    // why: a Save of this text may still be running, and must not offer it again when it fails
    dealtWith.add(docId);
    changed();
  }

  async function storedVersion(given: unknown): Promise<UndoPointTicket | null> {
    try {
      const ticket = undoPointTicket(given);
      const result = await ticket?.done as HistoryWriteResult | undefined;
      if (!ticket || !result?.stored) return null;
      // why: a history kept only in memory also answers stored, and is gone at the next start
      return (await ports.history.listDocHistory(ticket.docId)).persistent ? ticket : null;
    } catch (error) {
      // why: Version history stops with the app, so a version still being stored then has nothing left to ask
      if (active) ports.report(error);
      return null;
    }
  }

  async function storedLater(ticket: UndoPointTicket | null): Promise<UndoPointTicket | null> {
    if (!active || !ticket) return null;
    const { persistent, entries } = await ports.history.listDocHistory(ticket.docId);
    return persistent && entries.some(function (entry) { return entry.id === ticket.id && entry.status === "stored"; }) ? ticket : null;
  }

  function keepVersion(label: string, doc: DocumentView): unknown {
    try { return ports.history.keep(label, doc); } catch (error) { ports.report(error); return null; }
  }

  async function readStored(record: NotSavedRecord): Promise<NotSavedText> {
    const stored = await ports.history.getHistorySnapshot({ docId: record.docId, id: record.versionId });
    if (stored === "unreadable") return "unavailable";
    let doc: ValidatedDocument | null = null;
    try { doc = stored ? draftMigrate(stored.stateJson, ports.migrate) : null; } catch (error) { ports.report(error); }
    if (doc) return doc;
    // why: dropping the record of a text still stored would put it out of reach,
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
    const notice = ports.notices.showAction(given.message, "warn", OPEN_AS_NEW, function () { void open(given); }, true, discard, key === null ? given.done : undefined);
    if (key !== null) offered.set(key, notice);
    given.shown?.(notice);
  }

  async function open(given: NotSavedOffer): Promise<void> {
    const { key, fileName } = given;
    if (key !== null) offered.delete(key);
    const script = scriptNotSaved(fileName);
    const elsewhere = function (): boolean {
      if (!kept.settledElsewhere(key)) return false;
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
    if (kept.settledElsewhere(key)) { finish(docId); return; }
    offer({
      key, fileName: refusal?.fileName, message: offerText(refusal ? refused(refusal, doc) : wasNotSaved(doc) + ".", record !== null),
      read: function () { return Promise.resolve(cloneState(doc)); },
      shown: function (notice) { text.notice = notice; },
      done: function () { if (left.get(docId) === text) finish(docId); }
    });
  }

  function nothingToLose(outgoing: DocumentView): boolean {
    // why: an import counts as unsaved from the start, but until it is changed its words are still in its own file
    return ports.script.neverSaved() && (!hasWriting(outgoing) || sameWriting(outgoing, ports.script.base(), ports.migrate));
  }

  function departing(outgoing: DocumentView, carrier: string | null): LeftText | null {
    if (!ports.script.neverSaved() || nothingToLose(outgoing)) return null;
    return {
      doc: cloneState(outgoing) as ValidatedDocument, unsaved: ports.script.unsaved(), changes: ports.script.changes(), epoch: ports.script.epoch(), carrier, carried: false,
      carrierSaved: false, quiet: carrier !== null, settled: false, ticket: null, record: null, refusal: null, notice: null
    };
  }

  function liveWords(doc: ValidatedDocument, ticket: unknown): UnstoredWords {
    return { doc, changes: ports.script.changes(), epoch: ports.script.epoch(), file: ports.script.file?.() ?? null, ticket: undoPointTicket(ticket), lost: null, settled: false, notice: null };
  }

  async function recheck(): Promise<void> {
    for (const [docId, text] of left) {
      if (!text.settled || text.record || text.carried) continue;
      const version = await storedLater(text.ticket);
      if (!version || !active || left.get(docId) !== text || text.record) continue;
      text.record = kept.of(version, text.refusal?.fileName);
      if (!text.record) continue;
      changed();
      text.notice?.dismiss();
      if (!text.quiet) offerLeft(docId, text);
    }
    await words.recheck();
  }

  function makeDue(outgoingId: string): void {
    for (const [docId, text] of left) {
      if (!text.quiet) continue;
      text.quiet = false;
      if (text.settled) offerLeft(docId, text);
    }
    // why: a refused Save of this departure must not take over the offer of an earlier one
    if (left.get(outgoingId)?.settled) { left.delete(outgoingId); changed(); }
    dealtWith.delete(outgoingId);
  }

  function leave(text: LeftText, version: Promise<UndoPointTicket | null>, carried: Promise<boolean>): void {
    left.set(text.doc.docId, text);
    changed();
    settleLeft(text.doc.docId, text, version, carried).catch(ports.report);
  }

  async function settleLeft(docId: string, text: LeftText, own: Promise<UndoPointTicket | null>, carried: Promise<boolean>): Promise<void> {
    const version = await own;
    text.carried = await carried;
    // why: a save that landed, or a later text of the same script, has already settled what becomes of this one
    if (left.get(docId) !== text) return;
    if (text.carried && text.carrierSaved) { drop(docId, text); return; }
    text.record = version && kept.of(version, text.refusal?.fileName);
    text.settled = true;
    changed();
    if (text.record) for (const older of kept.list()) {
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
    nothingToLose,
    keep: async function (doc: ValidatedDocument, fileName: string | undefined, why: NotSavedReason, epoch: number): Promise<void> {
      const refusal = { fileName, why };
      const text = left.get(doc.docId);
      if (dealtWith.has(doc.docId) || words.answered(doc, epoch) || (text && kept.settledElsewhere(text.record && recordKey(text.record)))) {
        if (active) ports.notices.show(refused(refusal, doc, writingNamed(doc)), "warn");
        return;
      }
      const copy = cloneState(doc);
      const version = keepVersion("Not saved to " + (fileName ?? "a file"), copy);
      if (text) {
        // why: the script was kept again as it was replaced, and that later text is the one worth opening
        text.refusal = refusal;
        text.quiet = false;
        if (!text.settled) return;
        text.record = text.record && (kept.write({ ...text.record, fileName }) ?? text.record);
        text.notice?.dismiss();
        if (active) offerLeft(doc.docId, text);
        return;
      }
      await words.refused(copy, epoch, refusal, undoPointTicket(version), storedVersion(version));
    },
    leaving: function (outgoing: DocumentView, taken: KeptOnLeaving): Promise<boolean> {
      if (!taken.sameId) makeDue(outgoing.docId);
      const text = taken.sameId ? null : departing(outgoing, taken.carried?.docId ?? null);
      const unsaved = !text && ports.script.unsaved() && !nothingToLose(outgoing);
      const lost = unsaved && !taken.sameId ? ports.script.lostFile?.(outgoing.docId, !!taken.reloaded) ?? null : null;
      const doc = text?.doc ?? (unsaved && (taken.ticket || lost) ? cloneState(outgoing) as ValidatedDocument : null);
      const ticket = taken.ticket ?? (doc && keepVersion(BEFORE_ANOTHER, doc));
      const version = storedVersion(ticket);
      const own = version.then(function (found) { return !!taken.ticket && found !== null; });
      const carried = taken.carried ? storedVersion(taken.carried.ticket).then(function (found) { return found !== null; }) : null;
      if (text) {
        text.ticket = undoPointTicket(ticket);
        leave(text, version, carried ?? Promise.resolve(false));
      } else if (doc) words.left(liveWords(doc, ticket), version, carried ?? Promise.resolve(false), lost);
      return carried ?? own;
    },
    joining: function (outgoing: DocumentView, stays: boolean): (arrived: DocumentView | null) => void {
      const text = stays ? null : departing(outgoing, null);
      joiningText = text;
      // why: nothing can be stored once the shared session runs, so unsaved changes to a file are kept here too
      const ticket = text || (!stays && ports.script.unsaved()) ? keepVersion(BEFORE_ANOTHER, text?.doc ?? outgoing) : null;
      const version = storedVersion(ticket);
      const live = !text && ticket && hasWriting(outgoing) && !nothingToLose(outgoing) ? liveWords(cloneState(outgoing) as ValidatedDocument, ticket) : null;
      joiningWords = live;
      if (text) text.ticket = undoPointTicket(ticket);
      return function (arrived) {
        const landed = joiningText !== text || joiningWords !== live;
        joiningText = joiningWords = null;
        makeDue(outgoing.docId);
        if (landed || sameWriting(outgoing, arrived, ports.migrate)) return;
        if (text) leave(text, version, Promise.resolve(false));
        else if (live) words.left(live, version, Promise.resolve(false), null);
      };
    },
    saved: function (docId: string, changes: number, epoch: number): void {
      if (joiningText && writtenBy(joiningText, docId, changes, epoch)) joiningText = null;
      if (joiningWords && writtenBy(joiningWords, docId, changes, epoch)) joiningWords = null;
      words.saved(docId, changes, epoch);
      for (const [id, text] of left) {
        if (text.carrier === docId) text.carrierSaved = true;
        // why: the saved file only stands in for this text once its own history is known to have stored the copy
        if ((text.carried && text.carrierSaved) || writtenBy(text, docId, changes, epoch)) drop(id, text);
      }
    },
    offerKept: async function (): Promise<void> {
      for (const record of kept.list()) {
        const key = recordKey(record);
        if (record.docId === ports.script.openId()) { dismiss(key); continue; }
        if (left.has(record.docId) || !await ports.claims.take(key)) continue;
        const found = await readStored(record);
        if (!active) return;
        if (found === "unavailable") ports.claims.drop(key);
        if (found === "unavailable" || offered.has(key) || kept.settledElsewhere(key)) continue;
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
        if (!kept.settledElsewhere(key)) continue;
        offered.delete(key);
        notice.dismiss();
      }
    },
    historyChanged: function (): void {
      if (active && (words.any() || left.size)) void recheck().catch(ports.report);
    },
    unstored: function (): boolean {
      return words.any() || [...left.values()].some(function (text) { return text.unsaved && !text.record && !text.carried; });
    },
    dispose: function (): void { active = false; }
  });
}
