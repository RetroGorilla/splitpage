import assert from "node:assert/strict";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { currentHome, documentLocation, setHome } from "../bootstrap/wiring/location-owner.ts";
import { requestSave } from "../bootstrap/wiring/save-owners.ts";

export const SAVES = [["save", "a first Save"], ["saveAs", "a Save As"]];

// why: the returned call finishes the write, which is when the script gets the file it did not have before
export async function holdSaveToNewFile(t, kind) {
  setHome("none");
  documentLocation().markWrittenOut(kind === "saveAs");
  const file = createHeldFileHandle({ name: "Pilot.splitpage" });
  file.holdOp("close");
  window.showSaveFilePicker = async () => file.handle;
  t.after(() => { file.gates.releaseAll("file.close"); delete window.showSaveFilePicker; });
  const save = requestSave({ kind });
  await file.arrivedAt("close");
  return async () => {
    file.gates.releaseAll("file.close");
    assert.equal((await save).kind, "saved");
    assert.equal(currentHome().handle, file.handle, "setup: the script now has its new file");
  };
}
