import type { LocalFileData, LocalFileHandle } from "../../application/files/local-file-access.ts";
import type { DesktopDocumentStateOwner } from "../../application/desktop/document-state.ts";
import type { DesktopDraftFlushRequest, DesktopHandOff, DesktopOpenedFile, DesktopShell } from "../../application/desktop/shell.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { DocumentPlace } from "../../application/location/document-place.ts";
import type { SaveState } from "../../application/save/save-state.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { StartupSignal } from "../../application/startup-signal.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { DocumentEntryAdmission, DocumentOpeningActivity, OpeningProtection } from "../../application/transitions/ports.ts";

export type DesktopOpening = {
  readonly kind: "file";
  readonly read: () => Promise<LocalFileData | null>;
  readonly handle: unknown;
  readonly protection: OpeningProtection;
};

type DesktopFileSource = Pick<LocalFileHandle, "getFile">;

export interface DesktopMount extends DesktopHandOff {
  readonly initDesktop: () => void;
  readonly runMenuCommand: (command: string) => void;
  readonly wireReassignDocId: () => void;
  readonly dispose: () => void;
}

export interface DesktopPorts {
  readonly entry: DocumentEntryAdmission;
  readonly opening: Pick<DocumentOpeningActivity, "track" | "chosen" | "protect">;
  readonly running: () => boolean;
  readonly shell: () => DesktopShell | null;
  readonly canOpenPrompterInBrowser: () => boolean;
  readonly sharedScript: () => boolean;
  readonly makeHandle: (entry: DesktopOpenedFile) => DesktopFileSource;
  readonly wireBlobs: () => void;
  readonly document: Pick<DocumentReader, "current">;
  readonly place: Pick<DocumentPlace, "fileHome">;
  readonly notices: Pick<NoticePort, "show">;
  readonly documents: { readonly open: (opening: DesktopOpening) => Promise<unknown> };
  readonly saves: Pick<SaveState, "unsaved"> & { readonly save: () => Promise<unknown> };
  readonly startup: StartupSignal;
  readonly flushDraft: (request: DesktopDraftFlushRequest) => unknown;
  readonly reassignDocId: (toId: string, message: unknown) => boolean;
  readonly documentState: Pick<DesktopDocumentStateOwner, "notify" | "settled" | "awaitHanded">;
  readonly menuCommands: { readonly run: (command: string) => boolean };
}

export interface DesktopActionPorts {
  readonly screen: () => ScreenState;
  readonly running: () => boolean;
  readonly canOpenPrompterInBrowser: DesktopPorts["canOpenPrompterInBrowser"];
  readonly sharedScript: DesktopPorts["sharedScript"];
}
