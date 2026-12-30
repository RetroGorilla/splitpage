import { deleteShotCommand, setShotsCommand } from "../../application/commands/broll-records.ts";
import type { ShotFields } from "../../application/commands/broll-records.ts";
import { newBrollRecord, removeBrollProp } from "../../application/commands/production-actions.ts";
import type { OwnerChoice } from "../../application/commands/production-records.ts";
import { NOTHING_RAN, recordCommandRun } from "../../application/commands/shared-records.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { BROLL_NAME_MAX, BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { cappedLongText, cappedText, typedText } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { brollRecord } from "../../core/production/records.ts";
import { heldWrite } from "../common/typed-drafts.ts";
import type { TypedSave } from "../common/typed-drafts.ts";
import type { BrollSheetPorts } from "./ports.ts";

export interface BrollShotWriters {
  readonly entries: () => readonly BrollEntry[];
  readonly entry: (id: string) => BrollEntry | null;
  readonly has: (id: string, field: "name" | "notes", text: string) => boolean;
  readonly setShots: (ids: readonly string[], fields: ShotFields, owner?: OwnerChoice) => RecordCommandRun;
  readonly noteSave: (id: string) => TypedSave;
  readonly nameFits: (entry: BrollEntry) => boolean;
  readonly rename: (id: string, text: string, quiet: boolean, target: BrollEntry | null) => RecordCommandRun | "gone";
  readonly addProp: (id: string, name: string) => RecordCommandRun;
  readonly removeProp: (id: string, ref: string) => RecordCommandRun;
  readonly remove: (id: string) => RecordCommandRun;
  readonly add: (name: string) => { readonly run: RecordCommandRun; readonly id: string | null };
  readonly deletable: (entry: BrollEntry) => boolean;
}

function noteText(text: string): string {
  return cappedLongText(typedText(text), BROLL_TEXT_MAX);
}

export function createBrollShotWriters(ports: BrollSheetPorts): BrollShotWriters {
  function stored(id: string) {
    return ports.document.read(function (doc) { return doc ? brollRecord(doc, id) : null; });
  }

  function entry(id: string): BrollEntry | null {
    return ports.records.brollEntries().find(e => e.id === id) ?? null;
  }

  function setShots(ids: readonly string[], fields: ShotFields, owner?: OwnerChoice): RecordCommandRun {
    if (!ids.length) return NOTHING_RAN;
    ports.undo.breakCoalescing();
    return ports.shared.native?.()?.setShots(ids, fields, owner)
      ?? recordCommandRun(ports.edits, setShotsCommand(ids, fields, owner, ports.ids));
  }

  return {
    entries: () => ports.records.brollEntries(),
    entry,
    setShots,
    has: (id, field, text) => field === "name" ? entry(id)?.name === cappedText(text, BROLL_NAME_MAX) : (stored(id)?.notes ?? "") === noteText(text),
    noteSave: id => text => {
      const native = ports.shared.native?.();
      const rec = stored(id) ?? (native ? entry(id)?.rec : null);
      if (!rec) return typedText(text).trim() ? "gone" : "saved";
      const next = noteText(text);
      if ((rec.notes ?? "") === next) return "saved";
      return heldWrite(native?.setShots([id], { notes: next })
        ?? recordCommandRun(ports.edits, setShotsCommand([id], { notes: next }, undefined, ports.ids)));
    },
    nameFits: e => ports.records.brollNameFits(e),
    rename(id, text, quiet, target) {
      const now = entry(id), e = now && target?.id === id && target.rowId && ports.shared.native?.() ? target : now;
      if (!e) return "gone";
      const next = cappedText(text, BROLL_NAME_MAX);
      if (!next || next === e.name) return NOTHING_RAN;
      ports.undo.breakCoalescing();
      return e.rowId ? ports.records.renameBrollInScript(e, next, quiet) : setShots([id], { name: next });
    },
    addProp(id, name) {
      if (!typedText(name).trim() || !(stored(id) ?? (ports.shared.native?.() ? entry(id) : null))) return NOTHING_RAN;
      return ports.records.addBrollProp(id, name);
    },
    removeProp(id, ref) {
      const native = ports.shared.native?.()?.removeShotProp(id, ref);
      if (native) return native;
      let run: RecordCommandRun = NOTHING_RAN;
      removeBrollProp(id, ref, { run: command => { run = recordCommandRun(ports.edits, command); return run.changed; } });
      return run;
    },
    remove(id) {
      const e = entry(id);
      if (!e || e.rowId) return NOTHING_RAN;
      return ports.shared.native?.()?.removeShot(id) ?? recordCommandRun(ports.edits, deleteShotCommand(id));
    },
    add(name) {
      const clean = cappedText(name, BROLL_NAME_MAX);
      if (!clean) return { run: NOTHING_RAN, id: null };
      const native = ports.shared.native?.()?.addShot(clean);
      if (native) return { run: native.run, id: native.run.held ? null : native.id };
      let run: RecordCommandRun = NOTHING_RAN;
      const rec = newBrollRecord({ name: clean, origin: "list" }, {
        run: command => { run = recordCommandRun(ports.edits, command); return run.changed; },
        ids: ports.ids
      });
      return { run, id: rec?.id ?? null };
    },
    deletable: e => !e.rowId
  };
}
