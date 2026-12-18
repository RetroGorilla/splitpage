import { settleBeforeCapture } from "./settle-document-input.ts";
import { createExportKit } from "../../application/save/export-kit.ts";
import type { ExportKit, ExportAnchorBody } from "../../application/save/export-kit.ts";
import type { DocumentEntry } from "../../application/session/ports.ts";
import { exportServices } from "../../application/export/services.ts";
import type { ExportServices } from "../../application/export/services.ts";
import { randomIds, systemClock } from "../../adapters/identity/ids.ts";
import { assetPorts } from "../../adapters/formats/export-assets.ts";
import { startExportKit } from "./export-capture.ts";
import { documentReader } from "./ports/document.ts";
import { preferenceValues } from "./ports/preferences.ts";
import { loadSharedExportPictures } from "./shared-picture-session.ts";

export function wireExportKit(entry: DocumentEntry): { readonly owner: ExportKit; readonly stop: () => void } {
  const made = createExportKit({
    read: select => { settleBeforeCapture(); return documentReader.read(select); },
    preferences: preferenceValues,
    clock: systemClock,
    ids: randomIds,
    services: () => exportServices() as ExportServices<ExportAnchorBody>,
    entry,
    assets: { ...assetPorts, load: hashes => loadSharedExportPictures(hashes) ?? assetPorts.load(hashes) },
    following: Node.DOCUMENT_POSITION_FOLLOWING
  });
  return { owner: made, stop: startExportKit(made) };
}
