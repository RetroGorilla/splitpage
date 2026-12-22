import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativePackagingChange } from "../../adapters/collab/native/packaging.ts";
import type { NativeRecordOutcome } from "../../adapters/collab/native/record-values.ts";
import { nativeGalleryOf, sameNativeValue } from "../../adapters/collab/native/values.ts";
import type { GalleryEdit } from "../../application/commands/gallery.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { RECORD_REFUSED } from "../../application/commands/shared-records.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { addGalleryPicture, galleryFullText, replaceGalleryPicture, rowSlots } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import { compressImageFile } from "../../features/common/image-compress.ts";
import { offerGalleryUndo } from "../../features/gallery/overlay.ts";
import { imageRefOf, inertBody } from "../richtext.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { pictures } from "./ports/pictures.ts";

type NativeMediaSession = ReturnType<typeof openNativeSession>;
type MediaAdmission = Pick<SharedDocumentSession, "admit" | "refuse">;
type MediaRun = (
  permission: "edit" | "comment",
  write: () => NativeRecordOutcome | { readonly kind: "refused"; readonly reason: string },
  done?: () => void,
  beat?: boolean,
  flush?: () => string | null,
  saveNow?: boolean
) => RecordCommandRun;

export interface NativeEditorMediaPorts {
  readonly native: NativeMediaSession;
  readonly session: () => MediaAdmission | null;
  readonly run: MediaRun;
  readonly refuse: (reason: string, owner: MediaAdmission | null, beat?: boolean) => RecordCommandRun;
}

export function createNativeEditorMedia({ native, session, run, refuse }: NativeEditorMediaPorts) {
  const commands = native.commands;
  const localAppends = new Map<string, { before: ReturnType<typeof nativeGalleryOf>; after: ReturnType<typeof nativeGalleryOf> }>();

  function gallery(rowId: string, message: string, edit: GalleryEdit, append?: readonly string[]): RecordCommandRun {
    return run("edit", () => {
      if (native.isClosingOrClosed()) return { kind: "refused", reason: "closed" };
      const shown = documentReader.current()?.rows.find(row => row.id === rowId);
      const latest = native.document().rows.find(row => row.id === rowId);
      if (!shown || !latest) return { kind: "refused", reason: "missing" };
      const before = nativeGalleryOf(shown), current = nativeGalleryOf(latest);
      if (!sameNativeValue(before, current)) {
        const local = localAppends.get(rowId);
        if (append && local && sameNativeValue(local.before, before) && sameNativeValue(local.after, current)
          && append.every(sha => rowSlots(latest).some(slot => slot.ref?.sha256 === sha))) return { kind: "unchanged" };
        return { kind: "refused", reason: "value" };
      }
      const row = JSON.parse(JSON.stringify(latest)) as DocumentRow;
      if (!edit(row)) return { kind: "unchanged" };
      const after = nativeGalleryOf(row);
      const result = commands.setField({ kind: "gallery", id: rowId }, after);
      if (append && result.kind === "written") {
        const local = { before, after };
        localAppends.set(rowId, local);
        queueMicrotask(() => { if (localAppends.get(rowId) === local) localAppends.delete(rowId); });
      }
      return result;
    }, () => {
      // why: read without settling, so words still being typed don't become the step this notice undoes
      const entry = native.latestUndoEntry();
      if (message && entry !== null) offerGalleryUndo(message, entry);
      else if (message) notices.show(message, "ok");
    }, true, undefined, false);
  }

  async function storePictures(shas: readonly string[]): Promise<boolean> {
    // why: cleanup can fail after a gallery reference commits, so its bytes must already be durable
    const missing = await pictures.persist(shas);
    return !missing.length && shas.every(sha => pictures.isDurable(sha));
  }

  async function preparePictures(files: readonly File[], html = "") {
    try {
      const urls = await Promise.all(files.map(file => compressImageFile(file, 1000, 0.78)));
      const refs = urls.map((url, index) => {
        const ref = pictures.internDataUrl(url);
        if (!ref) throw new Error("not a picture the registry takes");
        return { ref, name: files[index]?.name ?? "" };
      });
      if (!files.length && html) {
        const hashes = new Set<string>();
        let linkOnly = false;
        for (const image of inertBody(html).querySelectorAll("img")) {
          const ref = imageRefOf(image);
          if (ref) hashes.add(ref.sha256);
          else linkOnly = true;
        }
        if (linkOnly) notices.show("A picture couldn't be added because only a link was copied. Save it, then paste or drop the file.", "warn");
        await pictures.ensureBytes([...hashes]);
        for (const sha of hashes) {
          const ref = pictures.recordFor(sha);
          if (ref && pictures.has(sha)) refs.push({ ref, name: "" });
        }
        if (refs.length < hashes.size) notices.show("A picture couldn't be added because the image data is unavailable.", "warn");
      }
      const shas = refs.map(({ ref }) => ref.sha256);
      if (shas.length && !await storePictures(shas)) {
        notices.show("Could not store the picture, so it was not added.", "warn");
        return;
      }
      return { refs, shas };
    } catch {
      notices.show("Could not use that image.", "error");
      return;
    }
  }

  async function addPictures(rowId: string, files: readonly File[], slot?: number): Promise<void> {
    const shown = documentReader.current()?.rows.find(row => row.id === rowId);
    if (!shown) { refuse("missing", session(), true); return; }
    try {
      const prepared = await preparePictures(files);
      if (!prepared) return;
      const { refs, shas } = prepared;
      const latest = documentReader.current()?.rows.find(row => row.id === rowId);
      if (!session() || latest && slot !== undefined && !sameNativeValue(nativeGalleryOf(shown), nativeGalleryOf(latest))) {
        notices.show("The picture finished loading after the script changed, so it was not added.", "warn");
        return;
      }
      const number = documentReader.numbering().beats[rowId]?.full ?? "";
      const message = (refs.length === 1 ? "Picture" : "Pictures") + (slot === undefined ? " added to" : " replaced in") + " beat " + number;
      let full = 0;
      gallery(rowId, message, row => {
        if (slot !== undefined && refs[0]) return replaceGalleryPicture(row, slot, refs[0].ref, refs[0].name);
        full = refs.filter(({ ref, name }) => addGalleryPicture(row, ref, name) === -1).length;
        return full < refs.length;
      }, slot === undefined ? shas : undefined);
      if (full) notices.show(galleryFullText(number, documentReader.current()?.rows.find(row => row.id === rowId)), "warn");
    } catch {
      notices.show("Could not use that image.", "error");
    }
  }

  function changePackaging(change: NativePackagingChange): RecordCommandRun {
    return run("edit", () => commands.changePackaging(change), undefined, false, undefined, false);
  }

  function createPackaging(change: NativePackagingChange): { readonly run: RecordCommandRun; readonly id: string } {
    let id = "";
    const result = run("edit", () => {
      const outcome = commands.changePackaging(change);
      if ("created" in outcome) id = outcome.created;
      return outcome;
    }, undefined, false, undefined, false);
    return { run: result, id };
  }

  async function addThumbnails(files: readonly File[]): Promise<readonly string[]> {
    const owner = session();
    if (!owner) { refuse("closed", owner); return []; }
    try {
      const urls = await Promise.all(files.map(file => compressImageFile(file, 1280, 0.78)));
      const refs = urls.map((url, index) => {
        const ref = pictures.internDataUrl(url);
        if (!ref) throw new Error("not a picture the registry takes");
        return { ref, name: files[index]?.name ?? "" };
      });
      if (!await storePictures(refs.map(({ ref }) => ref.sha256))) {
        notices.show("Could not store the picture, so it was not added.", "warn");
        return [];
      }
      if (session() !== owner) {
        notices.show("The picture finished loading after the script changed, so it was not added.", "warn");
        return [];
      }
      const ids: string[] = [];
      for (const { ref, name } of refs) {
        const added = createPackaging({ kind: "addThumbnail", imageRef: ref, name });
        if (!added.id) break;
        ids.push(added.id);
      }
      return ids;
    } catch {
      notices.show("Could not use that image.", "error");
      return [];
    }
  }

  function addThumbnail(imageRef: ImageRef, name: string): RecordCommandRun {
    if (!pictures.isDurable(imageRef.sha256)) {
      notices.show("Could not store the picture, so it was not added.", "warn");
      return RECORD_REFUSED;
    }
    return createPackaging({ kind: "addThumbnail", imageRef, name }).run;
  }

  const packaging = {
    addThumbnails,
    addThumbnail,
    removeThumbnail: (id: string) => changePackaging({ kind: "removeThumbnail", id }),
    moveThumbnail: (id: string, to: number) => changePackaging({ kind: "moveThumbnail", id, to }),
    renameThumbnail: (id: string, name: string) => changePackaging({ kind: "renameThumbnail", id, name }),
    setThumbnailNote: (id: string, note: string) => changePackaging({ kind: "thumbnailNote", id, note }),
    setFavourite: (id: string, on: boolean) => changePackaging({ kind: "favourite", id, on }),
    setLayerMarks: (id: string, person: string, marks: unknown) => changePackaging({ kind: "layerMarks", id, person, marks }),
    saveMarkup: (id: string, person: string, marks: unknown, note: string | null) =>
      changePackaging({ kind: "markup", id, person, ...(marks === null ? {} : { marks }), ...(note === null ? {} : { note }) }),
    clearLayer: (id: string, person: string) => changePackaging({ kind: "clearLayer", id, person }),
    unclearLayer: (id: string, person: string) => changePackaging({ kind: "unclearLayer", id, person }),
    addTitle: (text: string) => createPackaging({ kind: "addTitle", text }),
    editTitle: (id: string, text: string) => changePackaging({ kind: "editTitle", id, text }),
    removeTitle: (id: string) => changePackaging({ kind: "removeTitle", id }),
    moveTitle: (id: string, to: number) => changePackaging({ kind: "moveTitle", id, to }),
    addPair: (thumb: string, title: string) => createPackaging({ kind: "addPair", thumb, title }),
    removePair: (id: string) => changePackaging({ kind: "removePair", id }),
    setPairReady: (id: string, on: boolean) => changePackaging({ kind: "pairReady", id, on })
  };

  return {
    gallery: (rowId: string, message: string, edit: GalleryEdit) => gallery(rowId, message, edit),
    storePicture: async (picture: ImageRef) => await storePictures([picture.sha256]) ? picture : null,
    preparePictures,
    addPictures,
    packaging
  };
}
