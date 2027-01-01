import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativePackagingChange } from "../../adapters/collab/native/packaging.ts";
import type { PublishPatch } from "../../core/document/publish.ts";
import type { NativeRecordOutcome } from "../../adapters/collab/native/record-values.ts";
import { nativeGalleryOf, sameNativeValue } from "../../adapters/collab/native/values.ts";
import type { GalleryEdit } from "../../application/commands/gallery.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { RECORD_REFUSED } from "../../application/commands/shared-records.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { addGalleryPicture, galleryFullText, replaceGalleryPicture, rowSlots } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import { compressBeatPicture } from "../../adapters/images/image-compress.ts";
import { offerGalleryUndo } from "../../features/gallery/overlay.ts";
import { imageRefOf, inertBody } from "../richtext.ts";
import { collaborationState } from "./collaboration-owner.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { pictures } from "./ports/pictures.ts";

type NativeMediaSession = ReturnType<typeof openNativeSession>;
const PICTURE_NOT_STORED = "Could not store the picture, so it was not added.";
function pictureFileNames(files: readonly File[]): string[] {
  return files.flatMap(file => file.name ? ["“" + file.name + "”"] : []);
}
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

  async function preparePictures(files: readonly File[], html = "", allowPartialStorage = false) {
    try {
      const read = await Promise.all(files.map(async file => {
        const url = await compressBeatPicture(file).catch(() => null);
        const ref = url ? pictures.internDataUrl(url) : null;
        return { ref, name: file.name };
      }));
      const refs = read.flatMap(({ ref, name }) => ref ? [{ ref, name }] : []);
      const failed = read.filter(({ ref }) => !ref);
      if (failed.length && !refs.length) {
        const names = pictureFileNames(files);
        const kind = names.length === 1 ? "this picture" : "these pictures";
        notices.show(names.length ? "Could not use " + kind + ": " + names.join(", ") + "." : "Could not use that image.", "error");
        return;
      }
      let unreadable = !failed.length ? "" : failed.length === 1 && failed[0]?.name
        ? "Could not use “" + failed[0].name + "”, so it was not added."
        : "Could not use " + failed.length + " of the images, so " + (failed.length === 1 ? "it was" : "they were") + " not added.";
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
      if (shas.length) {
        const missing = new Set(await pictures.persist(shas));
        const stored = refs.filter(({ ref }) => !missing.has(ref.sha256) && pictures.isDurable(ref.sha256));
        if (stored.length !== refs.length) {
          const count = refs.length - stored.length;
          const notStored = count === 1 ? PICTURE_NOT_STORED : "Could not store " + count + " of the pictures, so they were not added.";
          if (!allowPartialStorage || !stored.length) {
            const names = pictureFileNames(files);
            const message = names.length > 1 ? "Could not add these pictures: " + names.join(", ") + "."
              : [notStored, unreadable].filter(Boolean).join(" ");
            notices.show(message, "warn");
            return;
          }
          unreadable = unreadable ? unreadable + " " + notStored : notStored;
          return { refs: stored, shas: stored.map(({ ref }) => ref.sha256), unreadable };
        }
      }
      return { refs, shas, unreadable };
    } catch {
      notices.show("Could not use that image.", "error");
      return;
    }
  }

  async function addPictures(rowId: string, files: readonly File[], slot?: number): Promise<void> {
    const shown = documentReader.current()?.rows.find(row => row.id === rowId);
    if (!shown) { refuse("missing", session(), true); return; }
    try {
      const restoredThrough = collaborationState().restoredThrough();
      const prepared = await preparePictures(files, "", true);
      if (!prepared) return;
      const { refs, shas, unreadable } = prepared;
      const latest = documentReader.current()?.rows.find(row => row.id === rowId);
      if (!session() || collaborationState().restoredThrough() !== restoredThrough
        || latest && slot !== undefined && !sameNativeValue(nativeGalleryOf(shown), nativeGalleryOf(latest))) {
        notices.show("The picture finished loading after the script changed, so it was not added.", "warn");
        return;
      }
      const number = documentReader.numbering().beats[rowId]?.full ?? "";
      const added = (refs.length === 1 ? "Picture" : "Pictures") + (slot === undefined ? " added to" : " replaced in") + " beat " + number;
      const message = unreadable ? added + ". " + unreadable : added;
      let full = 0;
      const result = gallery(rowId, message, row => {
        if (slot !== undefined && refs[0]) return replaceGalleryPicture(row, slot, refs[0].ref, refs[0].name);
        full = refs.filter(({ ref, name }) => addGalleryPicture(row, ref, name) === -1).length;
        return full < refs.length;
      }, slot === undefined ? shas : undefined);
      const fullText = full ? galleryFullText(number, documentReader.current()?.rows.find(row => row.id === rowId)) : "";
      if (full) notices.show(unreadable ? fullText + " " + unreadable : fullText, "warn");
      else if (!result.changed && result !== RECORD_REFUSED && unreadable) notices.show(unreadable, "warn");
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

  function addThumbnail(imageRef: ImageRef, name: string): RecordCommandRun {
    if (!pictures.isDurable(imageRef.sha256)) {
      notices.show(PICTURE_NOT_STORED, "warn");
      return RECORD_REFUSED;
    }
    return createPackaging({ kind: "addThumbnail", imageRef, name }).run;
  }

  const packaging = {
    addThumbnail,
    removeThumbnail: (id: string) => changePackaging({ kind: "removeThumbnail", id }),
    moveThumbnail: (id: string, to: number) => changePackaging({ kind: "moveThumbnail", id, to }),
    renameThumbnail: (id: string, name: string) => changePackaging({ kind: "renameThumbnail", id, name }),
    setThumbnailNote: (id: string, note: string) => changePackaging({ kind: "thumbnailNote", id, note }),
    setFavourite: (id: string, on: boolean) => changePackaging({ kind: "favourite", id, on }),
    saveMarkup: (id: string, person: string, marks: unknown, note: string | null) =>
      changePackaging({ kind: "markup", id, person, ...(marks === null ? {} : { marks }), ...(note === null ? {} : { note }) }),
    addTitle: (text: string) => createPackaging({ kind: "addTitle", text }),
    editTitle: (id: string, text: string) => changePackaging({ kind: "editTitle", id, text }),
    removeTitle: (id: string) => changePackaging({ kind: "removeTitle", id }),
    moveTitle: (id: string, to: number) => changePackaging({ kind: "moveTitle", id, to }),
    addPair: (thumb: string, title: string) => createPackaging({ kind: "addPair", thumb, title }),
    removePair: (id: string) => changePackaging({ kind: "removePair", id }),
    setPairReady: (id: string, on: boolean) => changePackaging({ kind: "pairReady", id, on }),
    setPublish: (patch: PublishPatch) => changePackaging({ kind: "publish", patch })
  };

  return {
    gallery: (rowId: string, message: string, edit: GalleryEdit) => gallery(rowId, message, edit),
    storePicture: async (picture: ImageRef) => await storePictures([picture.sha256]) ? picture : null,
    preparePictures,
    addPictures,
    packaging
  };
}
