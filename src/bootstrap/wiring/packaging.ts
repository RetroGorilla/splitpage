import type { ActionDefinition } from "../../application/actions.ts";
import {
  addPairCommand, addThumbnailCommand, addTitleCommand, editTitleCommand, moveThumbnailCommand, moveTitleCommand, removePairCommand,
  removeThumbnailCommand, removeTitleCommand, renameThumbnailCommand, setFavouriteCommand, setLayerMarksCommand, setThumbnailNoteCommand
} from "../../application/commands/packaging.ts";
import type { Command } from "../../application/session/document-session.ts";
import { compressImageFile } from "../../features/common/image-compress.ts";
import { totalSeconds } from "../../core/production/timing.ts";
import { packagingStepActions } from "../../features/packaging/actions.ts";
import { startPackaging } from "../../features/packaging/mount.ts";
import type { PackagingMount, PackagingPorts, PackagingWriters } from "../../features/packaging/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { showFlowStep } from "./flow.ts";
import { documentReader } from "./ports/document.ts";
import { edits } from "./ports/editing.ts";
import { notices } from "./ports/effects.ts";
import { ids } from "./ports/identity.ts";
import { pictures } from "./ports/pictures.ts";
import { ownership } from "./ports/saving.ts";
import { screen } from "./ports/screen.ts";
import { sharedRecordCommands } from "./ports/shared-commands.ts";
import { text } from "./ports/text.ts";
import { nativeEditorRecords } from "./shared-session.ts";

const packaging = owned<PackagingMount>();

function run(command: Command): boolean {
  const outcome = edits.run(command);
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind === "rejected") sharedRecordCommands.refused(outcome);
  return outcome.kind === "applied" || outcome.kind === "committed";
}

const standaloneWriters: PackagingWriters = {
  addThumbnail: (picture, name) => run(addThumbnailCommand({ imageRef: picture, name }, ids)),
  removeThumbnail: (id) => run(removeThumbnailCommand(id)),
  moveThumbnail: (id, to) => run(moveThumbnailCommand(id, to)),
  renameThumbnail: (id, name) => run(renameThumbnailCommand(id, name)),
  setThumbnailNote: (id, note) => run(setThumbnailNoteCommand(id, note)),
  setFavourite: (id, on) => run(setFavouriteCommand(id, on)),
  setLayerMarks: (id, person, marks) => run(setLayerMarksCommand(id, person, marks)),
  addTitle: (value) => run(addTitleCommand(value, ids)),
  editTitle: (id, value) => run(editTitleCommand(id, value)),
  removeTitle: (id) => run(removeTitleCommand(id)),
  moveTitle: (id, to) => run(moveTitleCommand(id, to)),
  addPair: (thumb, title) => run(addPairCommand(thumb, title, ids)),
  removePair: (id) => run(removePairCommand(id))
};

const packagingPictures: PackagingPorts["pictures"] = {
  internDataUrl: pictures.internDataUrl,
  urlFor: pictures.urlFor,
  ensureBytes: pictures.ensureBytes,
  store: (picture) => {
    const native = nativeEditorRecords();
    if (native) return native.storePicture(picture);
    void pictures.persist([picture.sha256]);
    return picture;
  }
};

function readSeconds(): number {
  const doc = documentReader.current();
  return doc ? totalSeconds(doc, text.productionReaders) : 0;
}

export function mountPackagingFeature(): PackagingMount {
  return packaging.replace(() => {
    const ports: PackagingPorts = {
      window,
      document: documentReader,
      writers: standaloneWriters,
      person: () => edits.stamps.editor.name(),
      pictures: packagingPictures,
      compress: compressImageFile,
      ownership,
      notices,
      readSeconds
    };
    return startPackaging(ports);
  });
}

export const stopPackagingFeature = packaging.stop;

export function packagingViews(): readonly PackagingMount["view"][] {
  const owner = packaging.owner();
  return owner ? [owner.view] : [];
}

export function packagingShown(): boolean {
  return packaging.owner()?.shown() ?? false;
}

export function packagingActions(): ActionDefinition[] {
  return packagingStepActions(() => { showFlowStep("packaging"); }, screen);
}
