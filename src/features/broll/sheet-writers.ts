import { deleteShotCommand, setShotsCommand } from "../../application/commands/broll-records.ts";
import type { ShotFields } from "../../application/commands/broll-records.ts";
import { newBrollRecord, removeBrollProp } from "../../application/commands/production-actions.ts";
import type { OwnerChoice } from "../../application/commands/production-records.ts";
import { NOTHING_RAN, recordCommandRun } from "../../application/commands/shared-records.ts";
import type { RecordCommandRun, SharedRecordBuild } from "../../application/commands/shared-records.ts";
import { BROLL_NAME_MAX, BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { cappedLongText, cappedText, plainText } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { brollRecord } from "../../core/production/records.ts";
import type { BrollSheetPorts } from "./ports.ts";

export interface BrollShotWriters {
  readonly entries: () => readonly BrollEntry[];
  readonly entry: (id: string) => BrollEntry | null;
  readonly has: (id: string, field: "name" | "notes", text: string) => boolean;
  readonly setShots: (ids: readonly string[], fields: ShotFields, owner?: OwnerChoice, quiet?: boolean) => RecordCommandRun;
  readonly setNotes: (id: string, text: string, quiet?: boolean) => RecordCommandRun | "gone";
  readonly rename: (id: string, text: string, quiet: boolean, target: BrollEntry | null) => RecordCommandRun | "gone";
  readonly addProp: (id: string, name: string) => RecordCommandRun;
  readonly removeProp: (id: string, ref: string) => RecordCommandRun;
  readonly remove: (id: string) => RecordCommandRun;
  readonly add: (name: string, quiet?: boolean) => { readonly run: RecordCommandRun; readonly id: string | null };
  readonly deletable: (entry: BrollEntry) => boolean;
}

function noteText(text: string): string {
  return cappedLongText(plainText(text), BROLL_TEXT_MAX);
}

export function createBrollShotWriters(ports: BrollSheetPorts): BrollShotWriters {
  function editShots(build: SharedRecordBuild, quiet = false): RecordCommandRun {
    const records = quiet ? { ports: ports.shared.ports, refused: () => {} } : ports.shared;
    return recordCommandRun(ports.edits, records, build);
  }

  function stored(id: string) {
    return ports.document.read(function (doc) { return doc ? brollRecord(doc, id) : null; });
  }

  function entry(id: string): BrollEntry | null {
    return ports.records.brollEntries().find(e => e.id === id) ?? null;
  }

  function setShots(ids: readonly string[], fields: ShotFields, owner?: OwnerChoice, quiet = false): RecordCommandRun {
    if (!ids.length) return NOTHING_RAN;
    ports.undo.breakCoalescing();
    return ports.shared.native?.()?.setShots(ids, fields, owner)
      ?? editShots(shared => setShotsCommand(ids, fields, owner, ports.ids, shared), quiet);
  }

  return {
    entries: () => ports.records.brollEntries(),
    entry,
    setShots,
    has: (id, field, text) => field === "name" ? entry(id)?.name === cappedText(text, BROLL_NAME_MAX) : (stored(id)?.notes ?? "") === noteText(text),
    setNotes(id, text, quiet = false) {
      const native = ports.shared.native?.();
      const rec = stored(id) ?? (native ? entry(id)?.rec : null);
      if (!rec) return "gone";
      const next = noteText(text);
      if ((rec.notes ?? "") === next) return NOTHING_RAN;
      return native?.setShots([id], { notes: next })
        ?? editShots(shared => setShotsCommand([id], { notes: next }, undefined, ports.ids, shared), quiet);
    },
    rename(id, text, quiet, target) {
      const e = target?.id === id && target.rowId && ports.shared.native?.() ? target : entry(id);
      if (!e) return "gone";
      const next = cappedText(text, BROLL_NAME_MAX);
      if (!next || next === e.name) return NOTHING_RAN;
      ports.undo.breakCoalescing();
      return e.rowId ? ports.records.renameBrollInScript(e, next, quiet) : setShots([id], { name: next }, undefined, quiet);
    },
    addProp(id, name) {
      if (!plainText(name).trim() || !(stored(id) ?? (ports.shared.native?.() ? entry(id) : null))) return NOTHING_RAN;
      return ports.records.addBrollProp(id, name);
    },
    removeProp(id, ref) {
      const native = ports.shared.native?.()?.removeShotProp(id, ref);
      if (native) return native;
      let run: RecordCommandRun = NOTHING_RAN;
      removeBrollProp(id, ref, { run: () => false, edit: build => { run = editShots(build); return run.changed; } });
      return run;
    },
    remove(id) {
      const e = entry(id);
      if (!e || e.rowId) return NOTHING_RAN;
      return ports.shared.native?.()?.removeShot(id) ?? editShots(shared => deleteShotCommand(id, shared));
    },
    add(name, quiet = false) {
      const clean = cappedText(name, BROLL_NAME_MAX);
      if (!clean) return { run: NOTHING_RAN, id: null };
      const native = ports.shared.native?.()?.addShot(clean);
      if (native) return { run: native.run, id: native.run.held ? null : native.id };
      let run: RecordCommandRun = NOTHING_RAN;
      const rec = newBrollRecord({ name: clean, origin: "list" }, {
        run: () => false,
        edit: build => { run = editShots(build, quiet); return run.changed; },
        ids: ports.ids
      });
      return { run, id: rec?.id ?? null };
    },
    deletable: e => !e.rowId
  };
}
