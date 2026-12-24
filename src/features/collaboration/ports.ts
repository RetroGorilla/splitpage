import type { SharingChange, SharingPeople } from "../../../shared/collaboration-sharing.ts";
import type { TransferOffer, TransferRefusal } from "../../../shared/collaboration-ownership.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { CollaborationReads, CollaborationState } from "../../application/collaboration/state.ts";
import type { FileCopyReads } from "../../application/collaboration/file-copy.ts";
import type { OfflineBeatReading, OfflineClashEntry } from "../../application/collaboration/offline-clashes.ts";
import type { ShareAttemptResult } from "../../application/collaboration/share.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { PresenceCaret, PresenceLocation, PresencePeer, PresenceProfile, PresenceReads } from "../../application/collaboration/presence.ts";
import type { CellEnds } from "../../core/text/selection.ts";
import type { ClipboardPort, NoticePort } from "../../application/effects/ports.ts";
import type { SharedBeatTarget, SharedScriptIdentity } from "../../../shared/shared-script.ts";
import type { IdentityChannel } from "../../application/identity/ports.ts";

export interface CollaborationAnnouncementsPorts {
  readonly collaboration: CollaborationReads;
}

export interface PresenceViewPorts {
  readonly collaboration: CollaborationReads;
  readonly document: Pick<DocumentReader, "onBeatsRemoving">;
  readonly presence: PresenceReads;
  readonly identity: () => Pick<PresenceProfile, "name" | "color">;
  readonly onIdentityChange: (listener: () => void) => () => void;
  readonly setLocal: (profile: PresenceProfile) => void;
  readonly caret: (location: PresenceLocation, cell: Element, ends: CellEnds) => PresenceCaret | null;
}

export interface PresenceCaretsPorts {
  readonly collaboration: CollaborationReads;
  readonly presence: PresenceReads;
  readonly resolve: (peer: PresencePeer, cell: Element, local: number | null) => CellEnds | null;
}

export interface OfflineReviewPorts {
  readonly collaboration: Pick<CollaborationState, "snapshot" | "onChange" | "dismissOfflineClashes">;
  readonly document: Pick<DocumentReader, "onChange" | "numbering">;
  readonly readBeat: (id: string) => OfflineBeatReading | null;
  readonly readWords: (id: string, text: string) => string | null;
  readonly sanitize: (html: string) => string;
  readonly revealBeat: (id: string) => void;
  readonly putBack: (entry: OfflineClashEntry) => boolean;
}

export interface ShareDialogPorts {
  readonly address: () => Promise<string | null>;
  readonly share: (address: string, signal: AbortSignal, switching: () => void, password?: string) => Promise<ShareAttemptResult>;
  readonly copy: (text: string) => Promise<void>;
  readonly settings: () => void;
}

export type JoinApprovalSubmission = { readonly token: string; readonly displayName: string; readonly waiting: () => void };

export type SharingOperation =
  "promote" | "reset" | "stop" | "check-link" | "check-naming" | "set-password" | "remove-password" | "allow-naming" | "forbid-naming";

export type OwnershipAction =
  | readonly ["claim"]
  | readonly ["cancel"]
  | readonly ["offer", accountId: string]
  | readonly ["restore-permission", allowed: boolean]
  | readonly ["accept" | "decline" | "open", offer: TransferOffer];

export interface SharingOwnershipView {
  readonly script: { readonly id: string; readonly title: string } | null;
  readonly owner: {
    readonly canClaim: boolean;
    readonly canOffer: boolean;
    readonly editorsCanRestore: boolean | null;
    readonly outgoing: TransferOffer | null;
  } | null;
  readonly incoming: readonly TransferOffer[] | null;
  readonly signedOut?: boolean;
}

export type OwnershipActionResult = "claimed" | "offered" | "cancelled" | "no-offer" | "declined" |
  "opened" | "reopen" | "accepted" | "permission-updated" |
  { readonly reason: TransferRefusal | "claimed" | "unavailable" };

export interface SharingOwnershipPorts {
  readonly accountScopeAvailable: () => boolean;
  readonly read: (people: SharingPeople | null) => Promise<SharingOwnershipView>;
  readonly change: (action: OwnershipAction) => Promise<OwnershipActionResult>;
}

export interface SharedPopoverPorts {
  readonly collaboration: CollaborationReads;
  readonly presence: PresenceReads;
  readonly document: Pick<DocumentReader, "numbering" | "onChange">;
  readonly revealBeat: (id: string, side: "audioText" | "visualText") => HTMLElement | null;
  readonly membership: () => {
    readonly localOnlyEdits?: boolean;
    readonly accountEditor?: boolean;
    readonly role: "guest" | "owner" | "viewer"; readonly link: string | null; readonly passwordRequired?: boolean; readonly editorsCanName?: boolean;
  } | null;
  readonly desktopHandoff: () => string | null;
  readonly inviteLink: () => Promise<string | null>;
  readonly canManage: () => Promise<boolean>;
  readonly manage: (operation: SharingOperation, password?: string) => Promise<void>;
  readonly people: (change?: SharingChange) => Promise<SharingPeople | null>;
  readonly ownership: SharingOwnershipPorts;
  readonly saveCopy: () => void;
  readonly copy: (link: Promise<string>) => Promise<void>;
  readonly leave: () => Promise<void>;
  readonly open: () => void;
  readonly stopped: () => void;
  readonly confirm: (message: string) => boolean;
}

export interface BeatLinkCopyPorts {
  readonly link: (beat: string) => string | null;
  readonly clipboard: ClipboardPort;
  readonly notices: Pick<NoticePort, "show">;
}

export interface BeatLinkSession extends SharedScriptIdentity {
  readonly paintIsCurrent: () => boolean;
}

export interface BeatLinkOpenPorts {
  readonly collaboration: CollaborationReads;
  readonly document: Pick<DocumentReader, "numbering" | "onChange">;
  readonly current: () => BeatLinkSession | null;
  readonly onCurrentChange: (listener: () => void) => () => void;
  readonly reveal: (beat: string, stillCurrent: () => boolean) => void;
  readonly top: () => void;
  readonly notices: Pick<NoticePort, "show">;
  readonly later: (run: () => void, ms: number) => () => void;
}

export interface BeatLinkRelayPorts {
  readonly channel: IdentityChannel | null;
  readonly current: () => SharedScriptIdentity | null;
  readonly open: (target: SharedBeatTarget) => void;
  readonly id: () => string;
  readonly later: (run: () => void, ms: number) => () => void;
}

export interface ShareActionPorts {
  readonly screen: () => ScreenState;
  readonly visible: () => boolean;
  readonly open: () => void;
}

export type JoinRequest = { readonly kind: "paste"; readonly link: string } |
  { readonly kind: "browser"; readonly invitation: { readonly script: string; readonly token: string } | false } |
  { readonly kind: "account"; readonly deployment: string; readonly script: string };

export type JoinPreview = {
  readonly kind: "ready";
  readonly title: string;
  readonly join: (signal: AbortSignal, progress: (remaining: number) => void) => Promise<string | null>;
} & (
  { readonly role: "owner" | "editor" | "viewer" } |
  { readonly beats: number; readonly pictures: number }
);

export interface JoinDialogPorts {
  readonly identity: Pick<Preferences, "myColor" | "setCommentAuthor" | "setMyColor">;
  readonly editor: () => string;
  readonly check: (request: JoinRequest, signal: AbortSignal, password?: string, approval?: JoinApprovalSubmission) => Promise<
    JoinPreview | { readonly kind: "failed"; readonly reason: string } | { readonly kind: "focused" }
  >;
  readonly settled: () => void;
}

export interface LeaveDialogPorts {
  readonly owner?: boolean;
  readonly collaboration: CollaborationReads;
  readonly saveCopy: () => Promise<boolean>;
  readonly leave: () => Promise<boolean | "cancelled">;
}

export interface FileCopyBannerPorts extends FileCopyReads {
  readonly retry: () => Promise<void>;
  readonly overwrite: () => Promise<void>;
  readonly saveAs: () => Promise<void>;
  readonly stop: () => Promise<void>;
}
