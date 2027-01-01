import type { ActionDefinition } from "../../application/actions.ts";
import {
  addPairCommand, addThumbnailCommand, addTitleCommand, editTitleCommand, moveThumbnailCommand, moveTitleCommand, removePairCommand,
  removeThumbnailCommand, removeTitleCommand, renameThumbnailCommand, setFavouriteCommand, setLayerMarksCommand, setPairReadyCommand, setPublishCommand, setThumbnailNoteCommand
} from "../../application/commands/packaging.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import type { Command, DocumentView } from "../../application/session/document-session.ts";
import { compressImageFile } from "../../adapters/images/image-compress.ts";
import { imageDataUrlBytes } from "../../core/document/media.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import { createPublishSources } from "../../core/production/publish-sources.ts";
import type { PublishSources } from "../../core/production/publish-sources.ts";
import { totalSeconds } from "../../core/production/timing.ts";
import { offerGalleryUndo } from "../../features/gallery/overlay.ts";
import { packagingStepActions } from "../../features/packaging/actions.ts";
import { startPackaging } from "../../features/packaging/mount.ts";
import type { PackagingMount, PackagingPorts, PackagingWriters } from "../../features/packaging/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { collaborationState } from "./collaboration-owner.ts";
import { showFlowStep } from "./flow.ts";
import { documentReader } from "./ports/document.ts";
import { edits, notifiedUndo } from "./ports/editing.ts";
import { clipboard, notices } from "./ports/effects.ts";
import { fileDelivery } from "./ports/files.ts";
import { ids } from "./ports/identity.ts";
import { pictureArrivals, pictures } from "./ports/pictures.ts";
import { usualEnding } from "./ports/preferences.ts";
import { production } from "./ports/production.ts";
import { ownership } from "./ports/saving.ts";
import { screen } from "./ports/screen.ts";
import { sharedRecordCommands } from "./ports/shared-commands.ts";
import { openBoxes } from "./save-owners.ts";
import { text } from "./ports/text.ts";
import type { NativeEditorRecords } from "./native-shared-records.ts";
import { nativeEditorRecords } from "./shared-session.ts";

const packaging = owned<PackagingMount>();

function run(command: Command): boolean {
  const outcome = edits.run(command);
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind === "rejected") sharedRecordCommands.refused(outcome);
  return outcome.kind === "applied" || outcome.kind === "committed";
}

type SharedPackaging = NativeEditorRecords["packaging"];

function write(shared: (records: SharedPackaging) => RecordCommandRun, standalone: () => Command): boolean {
  const records = nativeEditorRecords()?.packaging;
  return records ? shared(records).changed : run(standalone());
}

function removing(message: string, remove: () => boolean): boolean {
  notifiedUndo.breakCoalescing();
  if (!remove()) return false;
  notifiedUndo.flush();
  notifiedUndo.breakCoalescing();
  offerGalleryUndo(message, notifiedUndo.last());
  return true;
}

const packagingWriters: PackagingWriters = {
  addThumbnail: (picture, name) => write((p) => p.addThumbnail(picture, name), () => addThumbnailCommand({ imageRef: picture, name }, ids)),
  removeThumbnail: (id) => removing("Thumbnail removed",
    () => write((p) => p.removeThumbnail(id), () => removeThumbnailCommand(id))),
  moveThumbnail: (id, to) => write((p) => p.moveThumbnail(id, to), () => moveThumbnailCommand(id, to)),
  renameThumbnail: (id, name) => write((p) => p.renameThumbnail(id, name), () => renameThumbnailCommand(id, name)),
  setThumbnailNote: (id, note) => write((p) => p.setThumbnailNote(id, note), () => setThumbnailNoteCommand(id, note)),
  setFavourite: (id, on) => write((p) => p.setFavourite(id, on), () => setFavouriteCommand(id, on)),
  saveMarkup: (id, person, marks, note) => {
    const records = nativeEditorRecords()?.packaging;
    if (records) return records.saveMarkup(id, person, marks, note).changed;
    if (marks && !run(setLayerMarksCommand(id, person, marks))) return false;
    return note === null || run(setThumbnailNoteCommand(id, note));
  },
  addTitle: (value) => write((p) => p.addTitle(value).run, () => addTitleCommand(value, ids)),
  editTitle: (id, value) => write((p) => p.editTitle(id, value), () => editTitleCommand(id, value)),
  removeTitle: (id) => removing("Title removed", () => write((p) => p.removeTitle(id), () => removeTitleCommand(id))),
  moveTitle: (id, to) => write((p) => p.moveTitle(id, to), () => moveTitleCommand(id, to)),
  addPair: (thumb, title) => write((p) => p.addPair(thumb, title).run, () => addPairCommand(thumb, title, ids)),
  removePair: (id) => write((p) => p.removePair(id), () => removePairCommand(id)),
  setPairReady: (id, on) => write((p) => p.setPairReady(id, on), () => setPairReadyCommand(id, on)),
  setPublish: (patch, removed) => {
    const change = () => write((p) => p.setPublish(patch), () => setPublishCommand(patch));
    return removed ? removing(removed, change) : change();
  }
};

const packagingPictures: PackagingPorts["pictures"] = {
  internDataUrl: pictures.internDataUrl,
  urlFor: pictures.urlFor,
  ensureBytes: pictures.ensureBytes,
  onArrived: pictureArrivals.subscribe,
  store: (picture) => {
    const native = nativeEditorRecords();
    if (native) return native.storePicture(picture);
    return pictures.persist([picture.sha256]).then((missing) => (missing.length ? null : picture));
  }
};

function readSeconds(): number {
  const doc = documentReader.current();
  return doc ? totalSeconds(doc, text.productionReaders) : 0;
}

async function saveThumbnail(picture: ImageRef, name: string): Promise<boolean> {
  await pictures.ensureBytes([picture.sha256]);
  const bytes = imageDataUrlBytes(pictures.dataUrlFor(picture.sha256));
  if (!bytes) { notices.show("That picture couldn’t be read, so it was not saved.", "warn"); return false; }
  return fileDelivery.deliver(name + "." + (picture.mime.split("/")[1] ?? "jpg").replace("jpeg", "jpg"), bytes, { savedMsg: "Thumbnail saved." });
}

export function mountPackagingFeature(): PackagingMount {
  return packaging.replace(() => {
    const readSources = createPublishSources(text.productionReaders, text.cacheSeal) as unknown as (doc: DocumentView, entries: ReturnType<typeof production.entries>) => PublishSources;
    const entries = production.entries as (doc: DocumentView) => ReturnType<typeof production.entries>;
    const ports: PackagingPorts = {
      window,
      document: documentReader,
      writers: packagingWriters,
      person: () => edits.stamps.editor.name(),
      pictures: packagingPictures,
      compress: compressImageFile,
      ownership,
      collaboration: collaborationState(),
      notices,
      clipboard,
      readSeconds,
      publishSources: (): PublishSources => {
        const doc = documentReader.current();
        return doc ? readSources(doc, entries(doc)) : { scenes: [], total: 0, links: [], credits: [], firstWords: "" };
      },
      usualEnding,
      newId: () => ids.id("pb"),
      saveThumbnail
    };
    return startPackaging(ports);
  }, owner => owner.boxes.map(group => () => openBoxes.add(group)));
}

export const stopPackagingFeature = packaging.stop;

export function packagingViews(): readonly PackagingMount["views"][number][] {
  const owner = packaging.owner();
  return owner ? owner.views : [];
}

export function packagingActions(): ActionDefinition[] {
  return packagingStepActions(() => { showFlowStep("packaging"); }, screen);
}
