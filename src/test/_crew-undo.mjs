import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { loadTestDocument } from "./_document.mjs";

export const clone = (v) => JSON.parse(JSON.stringify(v));
export const person = (id, name) => ({ id, name });
export const tag = (id, name, owner) => ({ id, cat: "prop", name, owner: owner || "", notes: "", status: "needed" });

export function commit() {
  undoOwner().noteEdit();
  undoOwner().flush();
}

export function remote(mutate) {
  const next = clone(currentDocument());
  mutate(next);
  undoOwner().noteRemote(next);
  loadTestDocument(next);
}

export function dangling() {
  const ids = new Set(currentDocument().people.map((p) => p.id));
  return [].concat(currentDocument().productionTags, currentDocument().brollShots)
    .filter((e) => e.owner && !ids.has(e.owner)).map((e) => e.name + ":" + e.owner);
}
