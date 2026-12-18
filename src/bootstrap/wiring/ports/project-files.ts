import type { ProjectFileOpeningPort, ProjectFileSavePort, ProjectFilesPorts } from "../../../application/save/project-files.ts";
import { captureExportDocument, exportDocumentOf } from "../export-capture.ts";
import { amendHome } from "../location-owner.ts";
import { stashLocalWork } from "../recovery-owners.ts";
import { autoSavePolicy, autoSaveTarget, flushAutoSave, saveDoc, toggleAutoSave } from "../save-owners.ts";
import { enterSharedDocument } from "../../../core/migrate.ts";
import { documentReader } from "./document.ts";
import { heldDocument, projectedSession, sharedSession } from "../session-owner.ts";
import { openDocument } from "../transition-owners.ts";
import { migrateRows } from "../../document-ports.ts";
import { place } from "./location.ts";

export const projectFileLocation: ProjectFilesPorts["location"] = { writtenOut: place.writtenOut, fileHome: place.fileHome, amendHome };
export const projectFileDocument: Pick<ProjectFilesPorts, "heldDocument" | "entry"> = {
  heldDocument: () => {
    if (!projectedSession() || sharedSession()) return heldDocument();
    return documentReader.read(doc => doc ? enterSharedDocument(JSON.parse(JSON.stringify(doc))) : null);
  },
  entry: migrateRows
};
export const projectFileExports: ProjectFilesPorts["exports"] = { captureExportDocument, exportDocumentOf };
export const projectFileRecovery: ProjectFilesPorts["recovery"] = { stash: stashLocalWork };
export const projectFileSaving: ProjectFileSavePort = { save: saveDoc, autoSave: autoSavePolicy, target: autoSaveTarget, toggle: toggleAutoSave, flush: flushAutoSave };
export const projectFileOpening: ProjectFileOpeningPort = { open: openDocument };
