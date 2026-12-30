import type { LocalFileData, LocalFileReference } from "../files/local-file-access.ts";
import type { SaveOutcome } from "../save/coordinator.ts";
import { FILE_CHANGED, previousNotSaved } from "../save/file-conflict.ts";
import type { FileWriteInFlight } from "../save/save-state.ts";
import type { LocalFilesOwnerPorts } from "./local-files-ports.ts";
import { projectReadAdmission } from "./opening-ticket.ts";
import type { OpeningProtection } from "./ports.ts";

export interface OpeningAsk {
  readonly permitted: () => boolean;
  readonly notSaved: string | null;
}

interface OpeningTurn extends OpeningAsk {
  readonly waited: boolean;
}

interface OpeningWaitsHost {
  readonly active: () => boolean;
  readonly reading: (label: string) => () => void;
}

type OpeningWaitsPorts = Pick<LocalFilesOwnerPorts, "location" | "notices" | "saves" | "session" | "settleInput" | "timers" | "writes">;

const WRITE_WAIT_MS = 15000;

export const OPENING_ASKED: OpeningAsk = Object.freeze({ permitted: function () { return true; }, notSaved: null });

export function createReadNotices(busy: LocalFilesOwnerPorts["notices"]["busy"]) {
  const reads = new Set<() => void>();
  return {
    begin: function (label: string): () => void {
      const token = busy.begin(label);
      const finish = function () {
        if (reads.delete(finish)) busy.end(token);
      };
      reads.add(finish);
      return finish;
    },
    end: function () {
      reads.forEach(finish => finish());
    }
  };
}

export function createProjectRead({ opening, imports }: Pick<LocalFilesOwnerPorts, "opening" | "imports">, { active, reading }: OpeningWaitsHost, automatic?: boolean, chosen?: OpeningProtection) {
  const admission = projectReadAdmission(() => opening.bytesRead(automatic ? "automatic" : undefined, chosen));
  const current = () => active() && admission.current();
  function admit(permitted: () => boolean, finish: () => void) {
    const ready = admission.admit(permitted);
    if (!ready) return null;
    ready.signal.addEventListener("abort", finish, { once: true });
    return { ready, release: () => { ready.signal.removeEventListener("abort", finish); finish(); } };
  }
  async function parse(file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined,
    writtenSinceRead: () => Promise<boolean> | null, permitted: () => boolean) {
    const finish = reading("Reading script…");
    let again = false;
    let release = finish;
    try {
      const parsed = await imports.parseProjectFileState(file, handle, current, async () => {
        const written = writtenSinceRead();
        if (written) again = await written;
        const admitted = again ? null : admit(permitted, finish);
        if (!admitted) return null;
        release = admitted.release;
        return admitted.ready;
      });
      return { parsed, again };
    } finally { release(); }
  }
  return { current, parse, admit };
}

export function createOpeningWaits(ports: OpeningWaitsPorts, { active, reading }: OpeningWaitsHost) {
  const pending = new Set<() => void>();
  const waitedFor = new WeakMap<object, FileWriteInFlight["settled"]>();
  const showToast = ports.notices.show;
  function openedBesides(handle: object): boolean {
    // why: another opening that waited for the same save already put this file on screen, so nothing was missed
    const open = (ports.location.fileHome() ?? ports.location.importHome())?.handle;
    return !!open && waitedFor.get(open) === waitedFor.get(handle);
  }
  function watchScript(name: string, handle: object) {
    ports.settleInput();
    const epoch = ports.session.epoch();
    let changes = ports.saves.changes(), told = false;
    // why: a first save can name the script after its file, which counts as a change although the file holds it
    const landed = function () { if (ports.session.epoch() === epoch && !ports.saves.unsaved()) changes = ports.saves.changes(); };
    const untouched = function () {
      if (ports.session.epoch() === epoch) {
        if (ports.settleInput() === false) return false;
        if (ports.saves.changes() === changes) return true;
      } else if (openedBesides(handle)) return false;
      if (!told) showToast(name + " was not opened again — the script on screen changed while it was being saved.", "warn");
      told = true;
      return false;
    };
    return { untouched, landed };
  }
  async function writeTo(handle: object): Promise<FileWriteInFlight | null> {
    // why: a write that has not started to close gives way to the file being opened, so waiting for it gains nothing
    for (const write of ports.writes.inFlight()) if (write.committed() && await write.writes(handle)) return write;
    return null;
  }
  async function writtenSince(handle: object | null | undefined, before: readonly FileWriteInFlight[]): Promise<boolean> {
    if (!handle) return false;
    const same: FileWriteInFlight[] = [], checked = new Set<unknown>();
    for (;;) {
      // why: the same write is listed as a new object each time, but its promise stays the same
      const next = [...before, ...ports.writes.inFlight()].find(function (write) { return !checked.has(write.settled); });
      if (!next) return same.some(function (write) { return write.committed(); });
      checked.add(next.settled);
      if (await next.writes(handle)) same.push(next);
      if (!active()) return false;
    }
  }
  async function afterWritesTo(handle: LocalFileReference | null | undefined, asked: OpeningAsk = OPENING_ASKED): Promise<OpeningTurn | null> {
    const { permitted } = asked;
    let { notSaved } = asked;
    if (!handle || !ports.writes.inFlight().length) return { waited: false, permitted, notSaved };
    const name = handle.name || "That file";
    const { untouched, landed } = watchScript(name, handle);
    let write = await writeTo(handle);
    if (!active()) return null;
    if (!write) return { waited: false, permitted, notSaved };
    let giveUp: () => void = () => {};
    const late = new Promise<null>(function (resolve) { giveUp = function () { resolve(null); }; });
    const timer = ports.timers.start(giveUp, WRITE_WAIT_MS);
    const finishRead = reading("Waiting for the save to finish…");
    pending.add(giveUp);
    try {
      while (write) {
        waitedFor.set(handle, write.settled);
        const outcome: SaveOutcome | null = await Promise.race([write.settled, late]);
        if (!active()) return null;
        if (!outcome) {
          showToast(name + " is still being saved, so it was not opened again. Try again in a moment.", "warn");
          return null;
        }
        if (outcome.kind === "saved") landed();
        if (!untouched()) return null;
        if (outcome.kind === "failed" && write.ofLiveScript()) {
          showToast(name + " was not opened again — saving it failed, so the script on screen stays as it is.", "warn");
          return null;
        }
        if (outcome.kind === "saved") notSaved = null;
        // why: a refused autosave opens no dialog, so nothing else says it once the script has been replaced
        if (outcome.kind === "refused" && outcome.reason === FILE_CHANGED && write.ofLiveScript()) notSaved = outcome.conflict ? null : previousNotSaved(name);
        write = await writeTo(handle);
        if (!active()) return null;
      }
    } finally {
      ports.timers.stop(timer);
      pending.delete(giveUp);
      finishRead();
    }
    return { waited: true, notSaved, permitted: function () { return permitted() && untouched(); } };
  }
  function watchRead(handle: LocalFileReference | null | undefined) {
    if (!handle) return { written: () => null, end: () => {} };
    const before = [...ports.writes.inFlight()];
    const unwatch = ports.writes.onWritten(write => { before.push(write); });
    const end = function () { pending.delete(end); unwatch(); before.length = 0; };
    pending.add(end);
    return {
      written: () => before.length || ports.writes.inFlight().length ? writtenSince(handle, before) : null,
      end
    };
  }
  return { afterWritesTo, watchRead, end: function () { pending.forEach(function (giveUp) { giveUp(); }); } };
}
