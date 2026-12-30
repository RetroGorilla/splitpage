import type { NativeMembershipRecord, NativeReplicaInvoke } from "../../../shared/native-replica.d.ts";
import type { FileCopyProblem, SharedFileInfo } from "../../../shared/shared-file-copy.d.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { projectRecord } from "../../../shared/video-embed.ts";
import { cloneState } from "../../core/document/clone.ts";
import { holdsVideoPlaces, putVideoPlaces, videoPlacesOf } from "../../core/document/video-places.ts";
import type { VideoPlaces } from "../../core/document/video-places.ts";
import { createFileCopy } from "../../application/collaboration/file-copy.ts";
import type { FileCopyMode, FileCopyWritten } from "../../application/collaboration/file-copy.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { buildMarkdownProject, buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { makeDesktopHandle } from "../../adapters/desktop/desktop-handle.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { captureExportDocument } from "./export-capture.ts";
import { currentHome, documentLocation, setHome } from "./location-owner.ts";
import { pictures } from "./ports/pictures.ts";
import { confirmSavedNow } from "./save-owners.ts";
import { documentReader } from "./ports/document.ts";

let active: ReturnType<typeof createFileCopy> | undefined;
let activePlaces: (() => VideoPlaces | undefined) | undefined;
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

interface OutgoingPlaces { readonly places: VideoPlaces; readonly inFile: boolean }

export interface CreatedShare {
  readonly membership: NativeMembershipRecord;
  readonly state: Uint8Array;
  readonly complete: () => Promise<boolean>;
  readonly outgoing?: OutgoingPlaces;
}

export function outgoingPlaces(): OutgoingPlaces {
  const places = videoPlacesOf(documentReader.current());
  return { places, inFile: holdsVideoPlaces(videoPlacesOf(currentHome().diskBase), places) };
}

function filled<T extends Readonly<Record<string, unknown>>>(source: T, places: VideoPlaces | undefined): T {
  if (!places?.size) return source;
  const document = cloneState(source) as T;
  putVideoPlaces(document, places);
  return document;
}

export function withFilePlaces<T extends Readonly<Record<string, unknown>>>(landing: T, leaving: boolean): T {
  return leaving ? filled(landing, activePlaces?.()) : landing;
}

export function openSharedFileCopy(invoke: NativeReplicaInvoke, key: string, session: SharedDocumentSession, freshRevision?: number, outgoing?: OutgoingPlaces) {
  let closed = false;
  let owner: typeof active;
  let checked = false;
  // why: the script a person shares can hold places they have not saved yet, so its own places come before the file's
  let known = outgoing?.places;
  let places = known;
  let readFrom: string | null | undefined;
  const ownPlaces = () => places;
  function forgetRead() {
    places = known;
    readFrom = undefined;
  }
  async function readPlaces() {
    const read = await invoke(["file-copy-read", key]);
    if (read.kind === "file-copy") return;
    if (read.kind !== "file-copy-read" || read.fingerprint === undefined) throw new Error("The original file could not be read.");
    places = videoPlacesOf(projectRecord(new TextDecoder().decode(read.bytes ?? undefined)));
    readFrom = read.fingerprint;
  }
  async function capture(file: SharedFileInfo, mode: FileCopyMode) {
    const newFile = mode === "new" || mode === "export";
    const docId = newFile ? mintDocId() : file.docId;
    if (!newFile && !places) await readPlaces();
    const shared = session.readAt(() => captureExportDocument({ docId }));
    const captured = newFile ? shared : { ...shared, document: filled(shared.document, places) };
    await pictures.ensureBytes(fileImagesMissing(captured));
    const missing = fileImagesMissing(captured).length;
    const body = !newFile && fileKindFromName(file.name) === "md"
      ? buildMarkdownProject(captured) : buildSplitpageFile(captured);
    return { bytes: new TextEncoder().encode(body), missing, docId };
  }
  function send(bytes: Uint8Array, missing: number, mode: FileCopyMode, docId: string) {
    return invoke(readFrom === undefined
      ? ["file-copy-write", key, bytes, missing, mode, docId]
      : ["file-copy-write", key, bytes, missing, mode, docId, readFrom]);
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
      capture,
      async write(bytes, missing, mode, docId) {
        let result = await send(bytes, missing, mode, docId);
        for (let tries = 0, file = owner?.info(); result.kind === "file-copy-stale" && file && tries < 2; tries++) {
          forgetRead();
          const again = await capture(file, mode);
          if (closed || again.missing > missing) break;
          result = await send(again.bytes, again.missing, mode, again.docId);
        }
        if (result.kind !== "file-copy-written") forgetRead();
        else if (mode === "new") {
          known = undefined;
          forgetRead();
        } else if (mode !== "export") readFrom = undefined;
        return result.kind === "file-copy-written" || result.kind === "file-copy-problem" || result.kind === "file-copy"
          ? result : { kind: "file-copy-problem", problem: "unavailable" };
      },
      async forget() {
        const result = await invoke(["file-copy-stop", key]);
        return result.kind === "file-copy" && !result.file;
      },
      publish
    }, outgoing?.inFile === false ? undefined : freshRevision);
    active = owner;
    activePlaces = ownPlaces;
    owner.changed(readRevision());
    // why: until the file holds these places, opening another script would leave the old ones to be read back
    if (outgoing?.inFile === false) void owner.flush(false);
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
    async beforeDeparture(reason: "leave" | "stop") {
      await ready;
      if (!checked) {
        const chosen = await invoke(["file-copy-choice", key, "unavailable", reason]);
        return chosen.kind === "file-copy-choice" && chosen.choice === "continue" ? null : false;
      }
      return await owner?.beforeDeparture(async problem => {
        const chosen = await invoke(["file-copy-choice", key, problem, reason]);
        return chosen.kind === "file-copy-choice" ? chosen.choice : "cancel";
      }) ?? null;
    },
    dispose() {
      closed = true;
      unsubscribe();
      owner?.dispose();
      if (active === owner && active) {
        active = activePlaces = undefined;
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
