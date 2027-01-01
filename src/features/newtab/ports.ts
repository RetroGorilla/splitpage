import type { ImportIntoNewDocument } from "../../application/formats/import-formats.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import type { CollaborationReads } from "../../application/collaboration/state.ts";
import type { LaunchFacts } from "../../application/desktop-presence.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { LastFile } from "../../application/files/last-file.ts";
import type { RecentFileData, RecentFiles } from "../../application/files/recent-files.ts";
import type { DocumentPlace } from "../../application/location/document-place.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { SeedCheck } from "../../application/preferences/seed-check.ts";
import type { DraftResume } from "../../application/recovery/draft-resume.ts";
import type { SaveConfirmation } from "../../application/save/save-state.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { StartupSignal } from "../../application/startup-signal.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { DocumentOpening } from "../../application/transitions/sources.ts";
import type { DocumentDestination, DocumentEntryAdmission, DocumentOpeningActivity } from "../../application/transitions/ports.ts";
import type { Transitions } from "../../application/transitions/transitions.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { createSharedScriptCatalogue } from "../../application/collaboration/shared-script-catalogue.ts";

export interface AccountScriptRow {
  readonly key: string;
  readonly title: string;
  readonly level: "owner" | "editor" | "viewer" | null;
  readonly at: number | null;
  readonly openId: string | null;
}

export interface AccountScriptsView {
  readonly scripts: readonly AccountScriptRow[];
  readonly offline: boolean;
}

export interface AccountScriptCopy {
  readonly sent: boolean;
  readonly remove: () => Promise<boolean>;
}

export interface AccountScriptsPort {
  readonly load: (show: (view: AccountScriptsView | null) => void) => Promise<void>;
  readonly join: (key: string) => void;
  readonly checkCopy: (key: string) => Promise<AccountScriptCopy | "open" | "failed">;
  readonly standing: (key: string) => Promise<"listed" | "gone" | "unknown">;
  readonly leave: (key: string) => Promise<"left" | "offline" | "failed">;
  readonly onAccountChange: (listener: () => void) => () => void;
}

export interface NewTabMount {
  readonly openOverScript: () => void;
  readonly closeNewTabPage: () => void;
  readonly dispose: () => void;
}

interface StarterChoice {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly state: { readonly title: string; readonly rows: readonly unknown[] };
}

export interface NewTabPorts {
  readonly entry: DocumentEntryAdmission;
  readonly openingActivity: Pick<DocumentOpeningActivity, "track" | "protect">;
  readonly screen: () => ScreenState;
  readonly collaboration: Pick<CollaborationReads, "snapshot">;
  readonly document: Pick<DocumentReader, "current">;
  readonly place: Pick<DocumentPlace, "home">;
  readonly desktop: () => boolean;
  readonly recents: RecentFiles;
  readonly browserSharedScripts?: Pick<ReturnType<typeof createSharedScriptCatalogue>, "list"> & {
    readonly heading: string;
    readonly storageNotice: string;
    readonly open: (id: string) => Promise<void>;
  };
  readonly accountScripts?: AccountScriptsPort;
  readonly launch: Pick<LaunchFacts, "launchIntent" | "hasDraftToRestore">;
  readonly lastFile: LastFile;
  readonly seedCheck: SeedCheck;
  readonly draftResume: Pick<DraftResume, "restorePending">;
  readonly startup: StartupSignal;
  readonly transitions: Pick<Transitions<DocumentDestination>, "startNew">;
  readonly opening: DocumentOpening;
  readonly text: { readonly productionReaders: Pick<TextServices<HTMLElement>["productionReaders"], "wordCount"> };
  readonly notices: Pick<NoticePort, "show">;
  readonly confirm: (message: string) => boolean;
  readonly actions: Pick<ActionRegistry, "invoke">;
  readonly preferences: Pick<Preferences, "defaultWpm" | "usualEnding">;
  readonly saving: SaveConfirmation;
  readonly resetProductionPanel: () => void;
  readonly ids: Pick<IdSource, "id">;
  readonly prepareDocument: (raw: unknown) => ValidatedDocument;
  readonly syncIdentity: () => void;
  readonly importText: (options: { readonly intoNewDocument: ImportIntoNewDocument }) => void;
  readonly joinItem?: { readonly id: string; readonly label: string } | undefined;
  readonly openFile: () => Promise<unknown>;
  readonly openDroppedFile: (file: File) => Promise<boolean>;
  readonly desktopDownload: { readonly url: () => string; readonly offered: () => boolean };
  readonly starters: readonly StarterChoice[];
  readonly findStarter: (id: string) => StarterChoice | null | undefined;
  readonly recentHandle: (entry: RecentFileData) => { readonly getFile: () => Promise<File> };
}
