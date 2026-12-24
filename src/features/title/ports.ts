import type { SharedDocumentSetting } from "../../application/commands/shared-values.ts";
import type { CollaborationReads } from "../../application/collaboration/state.ts";
import type { SessionListener } from "../../application/session/document-session.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { PersonColorLookup } from "../../core/document/person-colors.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { DocumentPlace } from "../../application/location/document-place.ts";
import type { PreferenceChange, Preferences } from "../../application/preferences/preferences.ts";
import type { DraftsMount } from "../../application/recovery/drafts-ports.ts";
import type { OpenBoxes } from "../../application/editing/open-boxes.ts";
import type { AutoSavePolicy } from "../../application/save/autosave.ts";
import type { SaveChange, SaveState } from "../../application/save/save-state.ts";
import type { AutoSaveTarget } from "../../application/save/status.ts";
import type { LocationChange } from "../../application/location/document-location.ts";

interface SaveStatusAutoSave {
  readonly policy: () => Pick<AutoSavePolicy, "halted" | "enabled">;
  readonly target: () => AutoSaveTarget;
}

export interface DocumentIdentitySync {
  readonly sync: () => void;
}

export interface SaveStatusPorts {
  readonly saves: Pick<SaveState, "busyHere" | "unsaved">;
  readonly openBoxes: Pick<OpenBoxes, "open">;
  readonly autoSave: SaveStatusAutoSave;
  readonly place: Pick<DocumentPlace, "home">;
  readonly preferences: Pick<Preferences, "clock" | "nameOf">;
  readonly notices: Pick<NoticePort, "show">;
  readonly drafts: Pick<DraftsMount, "noteChange">;
  readonly identity: DocumentIdentitySync;
  readonly collaboration: Pick<CollaborationReads, "snapshot">;
}

export interface SaveStatusListeners {
  readonly paint: () => void;
  readonly save: (change: SaveChange) => void;
  readonly location: (change: LocationChange) => void;
  readonly preference: (change: PreferenceChange) => void;
  readonly collaboration: () => void;
}

export interface SharedBannersPorts {
  readonly isDesktop: boolean;
  readonly reload: () => void;
  readonly collaboration: Pick<CollaborationReads, "snapshot">;
  readonly exportCopy: () => void;
  readonly leave: () => void;
  readonly reenterPassword?: (() => void) | undefined;
  readonly retryPasswordRecovery?: (() => void) | undefined;
}

export interface SharedBannersMount {
  readonly sync: () => void;
  readonly openRecovery: () => void;
  readonly dispose: () => void;
}

export interface SaveStatusMount {
  readonly refresh: () => void;
  readonly downloaded: () => void;
  readonly listeners: () => SaveStatusListeners;
  readonly dispose: () => void;
}

export interface DocumentChromePorts {
  readonly document: Pick<DocumentReader, "current" | "onReplaced">;
  readonly preferences: Pick<Preferences, "commentAuthor" | "myColor" | "nameOf" | "setCommentAuthor" | "setMyColor">;
  readonly personColors: PersonColorLookup;
  readonly edits: Pick<DocumentEdits, "edit" | "run">;
  readonly notices: Pick<NoticePort, "show">;
  readonly documentSetting: SharedDocumentSetting;
}

export interface DocumentChromeControl {
  readonly updateIdentityChip: () => void;
  readonly identityChipListeners: () => {
    readonly session: SessionListener;
    readonly preference: (change: PreferenceChange) => void;
  };
  readonly personSwatchesHtml: (name: string, radioName?: string, legendClass?: string) => string;
  readonly promptForName: () => void;
  readonly promptForWpm: () => void;
  readonly promptForTarget: () => void;
  readonly dispose: () => void;
}
