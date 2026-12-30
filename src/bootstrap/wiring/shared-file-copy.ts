import type { NativeReplicaInvoke } from "../../../shared/native-replica.d.ts";
import type { FileCopyProblem, SharedFileInfo } from "../../../shared/shared-file-copy.d.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { projectRecord } from "../../../shared/video-embed.ts";
import { cloneState } from "../../core/document/clone.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import { putVideoPlaces, videoPlacesOf } from "../../core/document/video-places.ts";
import type { VideoPlaces } from "../../core/document/video-places.ts";
import { createFileCopy } from "../../application/collaboration/file-copy.ts";
import type { FileCopyWritten } from "../../application/collaboration/file-copy.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { buildMarkdownProject, buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { makeDesktopHandle } from "../../adapters/desktop/desktop-handle.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { captureExportDocument } from "./export-capture.ts";
import { documentLocation, setHome } from "./location-owner.ts";
import { pictures } from "./ports/pictures.ts";
import { confirmSavedNow } from "./save-owners.ts";
import { documentReader } from "./ports/document.ts";

let active: ReturnType<typeof createFileCopy> | undefined;
let view: { file: SharedFileInfo | null; problem: FileCopyProblem | null } = { file: null, problem: null };
const listeners = new Set<() => void>();

function publish(file: SharedFileInfo | null, problem: FileCopyProblem | null) {
  view = { file, problem };
  for (const listener of listeners) listener();
}

export const sharedFileCopy = {
  read: () => view,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  async retry() { await active?.flush(false); },
  async overwrite() { await active?.flush(false, "overwrite"); },
  async saveAs() { await active?.flush(false, "new"); },
  async stop() {
    if (active && !await active.stop()) throw new Error("Could not stop keeping the file copy.");
  }
};

export type DepartedFile = FileCopyWritten & { readonly places?: VideoPlaces };

function withPlaces(captured: ExportDocument, places: VideoPlaces): ExportDocument {
  const document = cloneState(captured.document);
  putVideoPlaces(document, places);
  return { ...captured, document };
}

export function openSharedFileCopy(invoke: NativeReplicaInvoke, key: string, session: SharedDocumentSession, freshRevision?: number) {
  let closed = false;
  let owner: typeof active;
  let checked = false;
  let places: VideoPlaces | undefined;
  async function readPlaces() {
    const read = await invoke(["file-copy-read", key]).catch(() => null);
    return read?.kind === "file-copy-read" ? videoPlacesOf(projectRecord(new TextDecoder().decode(read.bytes ?? undefined))) : undefined;
  }
  const readRevision = () => session.readAt((_document, revision) => revision);
  const ready = invoke(["file-copy-status", key]).then(result => {
    if (closed || result.kind !== "file-copy") return;
    checked = true;
    if (!result.file) return;
    owner = createFileCopy(result.file, {
      now: () => Date.now(),
      startTimer(run, delay) {
        const timer = setTimeout(run, delay);
        return () => clearTimeout(timer);
      },
      async capture(file, mode) {
        const newFile = mode === "new" || mode === "export";
        const docId = newFile ? mintDocId() : file.docId;
        if (!newFile) places ??= await readPlaces();
        const shared = session.readAt(() => captureExportDocument({ docId }));
        const captured = newFile || !places?.size ? shared : withPlaces(shared, places);
        await pictures.ensureBytes(fileImagesMissing(captured));
        const missing = fileImagesMissing(captured).length;
        const body = !newFile && fileKindFromName(file.name) === "md"
          ? buildMarkdownProject(captured) : buildSplitpageFile(captured);
        return { bytes: new TextEncoder().encode(body), missing, docId };
      },
      async write(bytes, missing, mode, docId) {
        const result = await invoke(["file-copy-write", key, bytes, missing, mode, docId]);
        // why: after a refused write or a new destination, the next write goes over a file whose places are not known yet
        if (result.kind !== "file-copy-written" || mode === "new") places = undefined;
        return result.kind === "file-copy-written" || result.kind === "file-copy-problem" || result.kind === "file-copy"
          ? result : { kind: "file-copy-problem", problem: "unavailable" };
      },
      async forget() {
        const result = await invoke(["file-copy-stop", key]);
        return result.kind === "file-copy" && !result.file;
      },
      publish
    }, freshRevision);
    active = owner;
    owner.changed(readRevision());
  }).catch(() => {});
  const unsubscribe = session.subscribe(() => { owner?.changed(readRevision()); });
  return {
    picturesChanged() { owner?.picturesChanged(); },
    async flushOnClose(mode: "check" | "new" = "check") {
      await ready;
      if (!checked) return "unavailable";
      if (mode === "check" && !owner?.pending()) return null;
      const revision = readRevision();
      const result = await owner?.flush(true, mode === "new" ? "export" : "check");
      return typeof result === "string" ? result : owner?.info() && revision !== readRevision() ? "unavailable" : null;
    },
    async beforeDeparture(reason: "leave" | "stop"): Promise<DepartedFile | null | false> {
      await ready;
      if (!checked) {
        const chosen = await invoke(["file-copy-choice", key, "unavailable", reason]);
        return chosen.kind === "file-copy-choice" && chosen.choice === "continue" ? null : false;
      }
      const original = owner?.info()?.docId;
      const written = await owner?.beforeDeparture(async problem => {
        const chosen = await invoke(["file-copy-choice", key, problem, reason]);
        return chosen.kind === "file-copy-choice" ? chosen.choice : "cancel";
      }) ?? null;
      return written && places && written.file.docId === original ? { ...written, places } : written;
    },
    dispose() {
      closed = true;
      unsubscribe();
      owner?.dispose();
      if (active === owner && active) {
        active = undefined;
        publish(null, null);
      }
    }
  };
}

export function keepLandedFile(written: FileCopyWritten) {
  const document = documentReader.current();
  if (!document) return;
  setHome("file", {
    handle: makeDesktopHandle({ id: written.id, name: written.file.name }),
    name: written.file.name,
    format: fileKindFromName(written.file.name),
    diskBase: cloneState(document),
    lastModified: written.lastModified ?? null
  });
  documentLocation().markWrittenOut(true);
  confirmSavedNow();
}
