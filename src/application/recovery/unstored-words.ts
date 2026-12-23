import type { Notice } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { cloneState } from "../../core/document/clone.ts";
import type { UndoPointTicket } from "../session/apply-merge.ts";
import { changesNotSaved, offerText, refused, wasNotSaved } from "./not-saved-offer.ts";
import type { NotSavedOffer, NotSavedRefusal } from "./not-saved-offer.ts";
import { recordKey } from "./not-saved-records.ts";
import type { NotSavedRecord } from "./not-saved-records.ts";

export interface LeftFile {
  readonly name: string;
  readonly written: () => Promise<unknown>;
}

export interface UnstoredWords {
  readonly doc: ValidatedDocument;
  readonly changes: number;
  readonly file: LeftFile | null;
  readonly ticket: UndoPointTicket | null;
  lost: { readonly fileName: string | undefined; readonly sentence: string } | null;
  settled: boolean;
  notice: Notice | null;
}

export interface UnstoredWordsPorts {
  readonly active: () => boolean;
  readonly offer: (given: NotSavedOffer) => void;
  readonly record: (version: UndoPointTicket, fileName: string | undefined) => NotSavedRecord | null;
  readonly storedLater: (ticket: UndoPointTicket | null) => Promise<UndoPointTicket | null>;
  readonly report: (error: unknown) => void;
}

// why: these words are in no file and in no stored version, so closing the window would lose them
export function createUnstoredWords(ports: UnstoredWordsPorts) {
  const unstored = new Set<UnstoredWords>();

  function offerWords(words: UnstoredWords, record: NotSavedRecord | null): void {
    const { doc, file, lost } = words;
    ports.offer({
      key: record && recordKey(record), fileName: lost ? lost.fileName : file?.name,
      message: offerText(lost?.sentence ?? changesNotSaved(doc, file?.name), record !== null),
      read: function () { return Promise.resolve(cloneState(doc)); },
      shown: function (notice) { words.notice = notice; },
      done: function () { unstored.delete(words); }
    });
  }

  function settleLost(words: UnstoredWords, version: UndoPointTicket | null): void {
    const record = version && ports.record(version, words.lost?.fileName);
    words.settled = true;
    if (record) unstored.delete(words);
    if (ports.active()) offerWords(words, record);
  }

  async function settle(words: UnstoredWords, stored: Promise<UndoPointTicket | null>, carried: Promise<boolean>, lost: Promise<string | null> | null): Promise<void> {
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
    if (await ports.storedLater(words.ticket)) { unstored.delete(words); return; }
    if (ports.active() && unstored.has(words)) offerWords(words, null);
  }

  return Object.freeze({
    any: function (): boolean { return unstored.size > 0; },
    left: function (words: UnstoredWords, stored: Promise<UndoPointTicket | null>, carried: Promise<boolean>, lost: Promise<string | null> | null): void {
      unstored.add(words);
      settle(words, stored, carried, lost).catch(ports.report);
    },
    refused: async function (doc: ValidatedDocument, refusal: NotSavedRefusal, ticket: UndoPointTicket | null, stored: Promise<UndoPointTicket | null>): Promise<void> {
      const words: UnstoredWords = {
        doc, changes: NaN, file: null, ticket, lost: { fileName: refusal.fileName, sentence: refused(refusal, doc) }, settled: false, notice: null
      };
      unstored.add(words);
      settleLost(words, await stored);
    },
    saved: function (docId: string, changes: number): void {
      for (const words of unstored) {
        if (words.doc.docId !== docId || words.changes !== changes) continue;
        unstored.delete(words);
        words.notice?.dismiss();
      }
    },
    recheck: async function (): Promise<void> {
      for (const words of unstored) {
        const version = words.settled ? await ports.storedLater(words.ticket) : null;
        if (!version || !ports.active() || !unstored.has(words)) continue;
        const record = words.lost && ports.record(version, words.lost.fileName);
        if (words.lost && !record) continue;
        unstored.delete(words);
        words.notice?.dismiss();
        if (record) offerWords(words, record);
      }
    }
  });
}
