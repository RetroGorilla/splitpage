import { newBrollShot } from "../../core/document/broll.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { DocumentShot } from "../../core/document/validated.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import { addShotCommand, removeShotPropCommand } from "./broll-records.ts";
import { renameTagCommand, retagCommand } from "./production-records.ts";
import type { TagRef } from "./production-records.ts";
import type { TagRenamePlanner } from "./tag-rewrites.ts";
import type { ShotFields } from "./broll-records.ts";
import type { SharedRecordPorts } from "./shared-records.ts";
import type { RewritePlanner } from "./document-edit.ts";
import type { Command, CommonDocumentSession, DocumentView } from "../session/document-session.ts";
import type { StampPorts } from "../session/ports.ts";

export interface ProductionActionPorts {
  readonly run: (command: Command) => boolean;
  readonly edit?: (build: (shared?: SharedRecordPorts) => Command) => boolean;
}

function runRecord(ports: ProductionActionPorts, build: (shared?: SharedRecordPorts) => Command): boolean {
  return ports.edit ? ports.edit(build) : ports.run(build());
}

interface TagEditPorts extends ProductionActionPorts {
  readonly stamps: StampPorts;
}

export interface RenameTagPorts extends TagEditPorts {
  readonly renames: (tag: TagRef, name: string) => TagRenamePlanner;
}

export interface RemoveTagPorts extends TagEditPorts, Readonly<Pick<CommonDocumentSession, "read">> {
  readonly rewrites: (tags: readonly TagRef[], name: string | null) => RewritePlanner;
  readonly mentions: (doc: DocumentView | null, tags: readonly TagRef[]) => number;
}

export interface NewBrollPorts extends ProductionActionPorts {
  readonly ids: IdSource;
}

export function renameTag(cat: string, oldName: string, newName: unknown, ports: RenameTagPorts): boolean {
  const clean = cappedText(newName, 80);
  if (!clean) return false;
  const tag = { cat: cat, name: oldName };
  return ports.run(renameTagCommand(tag, clean, ports.renames(tag, clean), ports.stamps));
}

export function removeTag(cat: string, name: string, ports: RemoveTagPorts): number {
  const tag = { cat: cat, name: name };
  const n = ports.read(function (doc) { return ports.mentions(doc, [tag]); });
  if (!n) return 0;
  return ports.run(retagCommand(tag, null, ports.rewrites([tag], null), ports.stamps)) ? n : 0;
}

export function newBrollRecord(fields: ShotFields | null | undefined, ports: NewBrollPorts): DocumentShot | null {
  const rec = newBrollShot(ports.ids.id("bs"), fields || {});
  return runRecord(ports, shared => addShotCommand(rec, shared)) ? rec : null;
}

export function removeBrollProp(shotId: string, ref: string, ports: ProductionActionPorts): boolean {
  return runRecord(ports, shared => removeShotPropCommand(shotId, ref, shared));
}
