import type { CollaborationReads } from "../../application/collaboration/state.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { ClipboardPort, NoticePort } from "../../application/effects/ports.ts";
import type { PictureStore } from "../../application/media/picture-store.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { Operations } from "../../application/session/operation.ts";
import type { Mark } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import type { PublishPatch } from "../../core/document/publish.ts";
import type { PublishSources } from "../../core/production/publish-sources.ts";

export interface PackagingWriters {
  readonly addThumbnail: (picture: ImageRef, name: string) => boolean;
  readonly removeThumbnail: (id: string) => boolean;
  readonly moveThumbnail: (id: string, to: number) => boolean;
  readonly renameThumbnail: (id: string, name: string) => boolean;
  readonly setThumbnailNote: (id: string, note: string) => boolean;
  readonly setFavourite: (id: string, on: boolean) => boolean;
  readonly saveMarkup: (id: string, person: string, marks: readonly Mark[] | null, note: string | null) => boolean;
  readonly addTitle: (text: string) => boolean;
  readonly editTitle: (id: string, text: string) => boolean;
  readonly removeTitle: (id: string) => boolean;
  readonly moveTitle: (id: string, to: number) => boolean;
  readonly addPair: (thumb: string, title: string) => boolean;
  readonly removePair: (id: string) => boolean;
  readonly setPairReady: (id: string, on: boolean) => boolean;
  readonly setPublish: (patch: PublishPatch, removed?: string) => boolean;
}

interface PackagingPictures extends Pick<PictureStore, "internDataUrl" | "urlFor" | "ensureBytes"> {
  readonly store: (picture: ImageRef) => Promise<ImageRef | null>;
  readonly onArrived: (listener: () => void) => () => void;
}

interface UsualEnding {
  readonly get: () => string | null;
  readonly set: (ending: string | null) => void;
}

export interface PackagingPorts {
  readonly window: Window & typeof globalThis;
  readonly document: Pick<DocumentReader, "current" | "onChange" | "onReplaced">;
  readonly writers: PackagingWriters;
  readonly person: () => string;
  readonly pictures: PackagingPictures;
  readonly compress: (file: Blob, maxDim: number, quality: number) => Promise<string>;
  readonly ownership: Operations;
  readonly collaboration: Pick<CollaborationReads, "snapshot" | "onChange" | "restoredThrough">;
  readonly notices: Pick<NoticePort, "show">;
  readonly clipboard: ClipboardPort;
  readonly readSeconds: () => number;
  readonly publishSources: () => PublishSources;
  readonly usualEnding: UsualEnding;
  readonly newId: () => string;
  readonly saveThumbnail: (picture: ImageRef, name: string) => Promise<boolean>;
}

export interface PackagingScreenView {
  readonly id: string;
  readonly label: string;
  readonly ownsScreen: true;
  readonly render: (host: HTMLElement) => void;
}

export interface PackagingMount {
  readonly views: readonly PackagingScreenView[];
  readonly shown: () => boolean;
  readonly markupOpen: () => boolean;
  readonly boxes: readonly OpenBoxGroup[];
  readonly dispose: () => void;
}
