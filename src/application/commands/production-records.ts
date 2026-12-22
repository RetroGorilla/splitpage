import type { IdSource } from "../../core/document/ports.ts";
import { dropUnmergedEdits, nextTagStatus } from "../../core/document/tags.ts";
import { PATH_MAX, cappedText } from "../../core/document/text-policy.ts";
import type { DocumentShape } from "../../core/document/validated.ts";
import {
  addPerson,
  addRegistryTag,
  personById,
  personNamed,
  registryEntryOf,
  removePerson,
  removeRegistryTag,
  renameRegistryTag
} from "../../core/production/records.ts";
import type { QuickAddPlan } from "../../core/production/tags.ts";
import { changeSet } from "../session/change-set.ts";
import type { ChangeSet } from "../session/change-set.ts";
import type { Command, CommandRefusal, DocumentView, Plan } from "../session/document-session.ts";
import type { StampPorts } from "../session/ports.ts";
import { applyRewrites, planByTrial, realRewrites, rewriteChanges, withFields } from "./document-edit.ts";
import type { RewritePlanner } from "./document-edit.ts";
import type { TagRenamePlanner } from "./tag-rewrites.ts";
import { sharedRecordEdit, sharedRecordTrial, withSharedRecords } from "./shared-records.ts";
import type { SharedRecordPorts } from "./shared-records.ts";

export interface TagRef {
  readonly cat: string;
  readonly name: string;
}

export type OwnerChoice = { readonly id: string } | { readonly name: string };

export interface TagChange {
  readonly status?: string | { readonly next: true } | undefined;
  readonly owner?: OwnerChoice | undefined;
  readonly notes?: string | undefined;
  readonly path?: string;
}

export interface DeletedTag extends TagRef {
  readonly unlabel: boolean;
}

function registryChange(): ChangeSet {
  return changeSet({ docFields: ["productionTags"], saveNow: true });
}

function peopleChange(): ChangeSet {
  return changeSet({ docFields: ["people", "productionTags", "brollShots"], saveNow: true });
}

const TAGGED_FIELDS: readonly string[] = Object.freeze(["productionTags", "people"]);

export function chosenOwner(live: DocumentShape, owner: OwnerChoice, ids: IdSource): string {
  if ("name" in owner) return addPerson(live, owner.name, ids);
  return personById(live, owner.id) ? owner.id : "";
}

export function tagCellsCommand(name: string, planner: RewritePlanner, tag: TagRef | null, stamps: StampPorts, registerAlone = false): Command {
  return {
    name: name,
    needs: "edit",
    plan: function (doc): Plan | null {
      const rewrites = realRewrites(doc, planner(doc));
      if (!rewrites.length && !(tag && registerAlone)) return null;
      return planByTrial(name, doc, withFields(rewriteChanges(rewrites, true), tag ? ["productionTags"] : [], true), function (live) {
        const relabelled = applyRewrites(live, rewrites, stamps);
        const registered = !!tag && !!addRegistryTag(live, tag.cat, tag.name);
        return relabelled || registered;
      });
    }
  };
}

export function registerTagCommand(tag: TagRef, shared?: SharedRecordPorts): Command {
  return {
    name: "register-tag",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      return planByTrial("register-tag", doc, registryChange(), function (live) { return !!addRegistryTag(live, tag.cat, tag.name); }, sharedRecordTrial(doc, shared));
    }
  };
}

export function addPersonCommand(name: string, ids: IdSource, shared?: SharedRecordPorts): Command {
  return {
    name: "add-person",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      if (personNamed(doc, name)) return null;
      return planByTrial("add-person", doc, changeSet({ docFields: ["people"], saveNow: true }), function (live) { return !!addPerson(live, name, ids); },
        sharedRecordTrial(doc, shared));
    }
  };
}

export function retagCommand(planner: RewritePlanner, stamps: StampPorts): Command {
  return {
    name: "remove-tag",
    needs: "edit",
    plan: function (doc): Plan | null {
      const rewrites = realRewrites(doc, planner(doc));
      return planByTrial("retag", doc, withFields(rewriteChanges(rewrites, true), [], true), function (live) {
        return applyRewrites(live, rewrites, stamps);
      });
    }
  };
}

export const TAG_RENAME_BLOCKED = "tag-rename-blocked";

export function renameTagCommand(tag: TagRef, newName: string, planner: TagRenamePlanner, stamps: StampPorts): Command {
  return {
    name: "rename-tag",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      const planned = planner(doc);
      if (planned.blocked) return { refused: TAG_RENAME_BLOCKED };
      const rewrites = realRewrites(doc, planned.rewrites);
      const changes = withFields(rewriteChanges(rewrites, true), ["productionTags", "brollShots"], true);
      return planByTrial("retag", doc, changes, function (live) {
        const relabelled = applyRewrites(live, rewrites, stamps);
        let renamed = renameRegistryTag(live, tag.cat, tag.name, newName);
        planned.cascade.forEach(function (step) { if (renameRegistryTag(live, step.cat, step.from, step.to)) renamed = true; });
        return relabelled || renamed;
      });
    }
  };
}

export function deleteTagsCommand(tags: readonly DeletedTag[], planner: RewritePlanner, stamps: StampPorts, shared?: SharedRecordPorts): Command {
  return {
    name: "delete-tags",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      const rewrites = realRewrites(doc, planner(doc));
      const share = sharedRecordTrial(doc, shared);
      return planByTrial("delete-tags", doc, withFields(rewriteChanges(rewrites, true), ["productionTags"], true), function (live) {
        let changed = applyRewrites(live, rewrites, stamps);
        tags.forEach(function (t) { if (removeRegistryTag(live, t.cat, t.name)) changed = true; });
        return changed;
      }, share && function (trial) {
        const out = share(trial);
        // why: a whole-cell rewrite has no range form yet (Stage 2 table, Tagging text); it waits for C5d.
        return out && rewrites.length ? { refused: "tag-text-rewrite" } : out;
      });
    }
  };
}

function quickAdd(live: DocumentShape, plan: QuickAddPlan): void {
  plan.remove.forEach(function (name) { removeRegistryTag(live, "gear", name); });
  plan.register.forEach(function (rec) { live.productionTags.push(Object.assign({}, rec)); });
}

export function gearQuickAddCommand(planner: (doc: DocumentView) => QuickAddPlan, shared?: SharedRecordPorts): Command {
  return {
    name: "quick-add-gear",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      const plan = planner(doc);
      if (!plan.added && !plan.removed) return null;
      const out: Plan = {
        changes: registryChange(),
        apply: function (live) { quickAdd(live, plan); }
      };
      return withSharedRecords(out, sharedRecordEdit(doc, shared, function (live) { quickAdd(live, plan); return true; }));
    }
  };
}

function tagEntry(live: DocumentShape, tag: TagRef): { entry: NonNullable<DocumentShape["productionTags"][number]>; added: boolean } | null {
  const had = registryEntryOf(live, tag.cat, tag.name);
  if (had) return { entry: had, added: false };
  const rec = addRegistryTag(live, tag.cat, tag.name);
  return rec ? { entry: rec, added: true } : null;
}

export function updateTagsCommand(tags: readonly TagRef[], change: TagChange, ids: IdSource, shared?: SharedRecordPorts): Command {
  const path = change.path === undefined ? undefined : cappedText(change.path, PATH_MAX);
  return {
    name: "update-tags",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      // why: notes arrive one letter at a time, so they wait for the autosave pause as typing in the script does
      return planByTrial("update-tags", doc, changeSet({ docFields: TAGGED_FIELDS, saveNow: change.notes === undefined }), function (live) {
        let changed = false;
        const owner = change.owner === undefined ? undefined : chosenOwner(live, change.owner, ids);
        if (change.owner !== undefined && "name" in change.owner && !owner) return false;
        tags.forEach(function (tag) {
          const found = tagEntry(live, tag);
          if (!found) return;
          const entry = found.entry;
          if (found.added) changed = true;
          if (change.status !== undefined) {
            const want = typeof change.status === "string" ? change.status : nextTagStatus(entry.status);
            if (entry.status !== want) { entry.status = want; changed = true; }
          }
          if (owner !== undefined && entry.owner !== owner) { entry.owner = owner; changed = true; }
          if (change.notes !== undefined && entry.notes !== change.notes) { entry.notes = change.notes; changed = true; }
          if (path !== undefined && entry.path !== (path || undefined)) {
            if (path) entry.path = path;
            else delete entry.path;
            changed = true;
          }
          if (dropUnmergedEdits(entry, edit => change[edit.field] !== undefined)) changed = true;
        });
        return changed;
      }, sharedRecordTrial(doc, shared));
    }
  };
}

export function deletePersonCommand(personId: string, shared?: SharedRecordPorts): Command {
  return {
    name: "delete-person",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      if (!personById(doc, personId)) return null;
      const plan: Plan = {
        changes: peopleChange(),
        apply: function (live) { removePerson(live, personId); }
      };
      return withSharedRecords(plan, sharedRecordEdit(doc, shared, function (live) { removePerson(live, personId); return true; }));
    }
  };
}
