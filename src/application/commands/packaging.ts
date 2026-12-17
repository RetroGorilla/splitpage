import {
  addPair, addThumbnail, addTitle, clearLayer, editPackaging, editTitle, moveThumbnail, moveTitle, removePair,
  removeThumbnail, removeTitle, renameThumbnail, setFavourite, setLayerMarks, setPairReady, setThumbnailNote, unclearLayer
} from "../../core/document/packaging.ts";
import type { NewThumbnail, Packaging, PackagingEdit } from "../../core/document/packaging.ts";
import type { IdSource } from "../../core/document/ports.ts";
import { changeSet } from "../session/change-set.ts";
import type { Command, Plan } from "../session/document-session.ts";

type Ids = Pick<IdSource, "id">;

function packagingCommand(name: string, edit: PackagingEdit): Command {
  return {
    name: name,
    needs: "edit",
    plan: function (doc): Plan | null {
      const next = editPackaging(doc["packaging"], edit);
      if (!next) return null;
      return {
        changes: changeSet({ docFields: ["packaging"] }),
        apply: function (live) {
          if (next.value === undefined) Reflect.deleteProperty(live, "packaging");
          else live["packaging"] = JSON.parse(JSON.stringify(next.value)) as Packaging;
        }
      };
    }
  };
}

export function addThumbnailCommand(input: NewThumbnail, ids: Ids): Command {
  return packagingCommand("packaging-add-thumbnail", addThumbnail(ids.id("pk"), input));
}

export function removeThumbnailCommand(id: string): Command {
  return packagingCommand("packaging-remove-thumbnail", removeThumbnail(id));
}

export function moveThumbnailCommand(id: string, to: number): Command {
  return packagingCommand("packaging-move-thumbnail", moveThumbnail(id, to));
}

export function renameThumbnailCommand(id: string, name: string): Command {
  return packagingCommand("packaging-rename-thumbnail", renameThumbnail(id, name));
}

export function setThumbnailNoteCommand(id: string, note: string): Command {
  return packagingCommand("packaging-thumbnail-note", setThumbnailNote(id, note));
}

export function setFavouriteCommand(id: string, on: boolean): Command {
  return packagingCommand("packaging-favourite", setFavourite(id, on));
}

export function setLayerMarksCommand(id: string, person: string, marks: unknown): Command {
  return packagingCommand("packaging-layer-marks", setLayerMarks(id, person, marks));
}

export function clearLayerCommand(id: string, person: string): Command {
  return packagingCommand("packaging-clear-layer", clearLayer(id, person));
}

export function unclearLayerCommand(id: string, person: string): Command {
  return packagingCommand("packaging-unclear-layer", unclearLayer(id, person));
}

export function addTitleCommand(text: string, ids: Ids): Command {
  return packagingCommand("packaging-add-title", addTitle(ids.id("pt"), text));
}

export function editTitleCommand(id: string, text: string): Command {
  return packagingCommand("packaging-edit-title", editTitle(id, text));
}

export function removeTitleCommand(id: string): Command {
  return packagingCommand("packaging-remove-title", removeTitle(id));
}

export function moveTitleCommand(id: string, to: number): Command {
  return packagingCommand("packaging-move-title", moveTitle(id, to));
}

export function addPairCommand(thumb: string, title: string, ids: Ids): Command {
  return packagingCommand("packaging-add-pair", addPair(ids.id("pp"), thumb, title));
}

export function setPairReadyCommand(id: string, on: boolean): Command {
  return packagingCommand("packaging-pair-ready", setPairReady(id, on));
}

export function removePairCommand(id: string): Command {
  return packagingCommand("packaging-remove-pair", removePair(id));
}
