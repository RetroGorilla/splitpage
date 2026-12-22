import type { RowStatusId } from "../../core/document/timing.ts";
import type { DocumentSetting } from "./document-settings.ts";
import type { RecordCommandRun } from "./shared-records.ts";

export type SharedDocumentSetting = (setting: DocumentSetting) => RecordCommandRun | null;

export type SharedBeatField =(rowId: string, field: "status" | "lengthSeconds", value: RowStatusId | number | null) => RecordCommandRun | null;
