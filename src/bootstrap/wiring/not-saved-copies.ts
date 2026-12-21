import { NOT_SAVED_COPY_PREFIX, createNotSavedCopies } from "../../application/recovery/not-saved-copies.ts";
import type { NotSavedCopies, NotSavedCopiesPorts } from "../../application/recovery/not-saved-copies.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { owned } from "../../features/routing/owned.ts";
import { migrateRows } from "../document-ports.ts";
import { openUnsavedCopy } from "./drafts.ts";
import { historyOwner } from "./history.ts";
import { notices } from "./ports/effects.ts";
import { history } from "./ports/transitions.ts";

const notSavedCopies = owned<NotSavedCopies>();

function notSavedCopiesPorts(): NotSavedCopiesPorts {
  return {
    history: {
      keep: history.keep,
      getHistorySnapshot: (...args) => historyOwner().getHistorySnapshot(...args),
      listDocHistory: (...args) => historyOwner().listDocHistory(...args)
    },
    storage: () => window.localStorage,
    notices,
    migrate: (raw) => migrateRows(raw),
    open: openUnsavedCopy,
    now: () => Date.now(),
    report: (error) => { console.error(error); }
  };
}

export function mountNotSavedCopiesFeature(): void {
  const mounted = notSavedCopies.replace(() => createNotSavedCopies(notSavedCopiesPorts()), (owner) => [() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key.startsWith(NOT_SAVED_COPY_PREFIX)) owner.recordsChanged();
    };
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener("storage", onStorage); };
  }]);
  void startupReady()?.then(() => mounted.offerKept()).catch((error: unknown) => { console.error(error); });
}

export const stopNotSavedCopiesFeature = notSavedCopies.stop;

export const keepNotSavedCopy: NotSavedCopies["keep"] = async (doc, fileName, why) => {
  const mounted = notSavedCopies.owner();
  if (!mounted) throw new Error("The copies of refused saves are not started yet");
  await mounted.keep(doc, fileName, why);
};
