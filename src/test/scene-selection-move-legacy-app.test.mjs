import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { sceneSelectionMoveTests } from "./_scene-selection-move.mjs";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { breakUndoGroup, undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
const { deleteBeatCommand } = await import("../application/commands/rows.ts");

let opened = 0;
async function open(doc) {
  window.__sceneSelectTest.clear();
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "scene-move-legacy-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  undoOwner().flush();
}

function removeBeat(id) {
  assert.equal(liveSession().run(deleteBeatCommand(id)).kind, "applied");
}

sceneSelectionMoveTests("Legacy solo", { open, removeBeat, currentDocument, cellEditing, breakUndoGroup });
