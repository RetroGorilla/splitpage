import type { DocumentReader } from "../../../application/session/document-reader.ts";
import type { CommonDocumentSession, StandaloneDocumentSession } from "../../../application/session/document-session.ts";
import type { SharedDocumentSession } from "../../../application/session/shared-session.ts";
import { cancelRefresh, currentDocument, documentNumbering, liveSession, noteSessionEdit, onBeatsRemoving, onDocumentReplaced, onRefresh, onSessionChange, readSession, requestRefresh, sharedPeerProjection, stampDocument } from "../session-owner.ts";

export const documentReader: DocumentReader = {
  numbering: documentNumbering,
  current: currentDocument,
  read: readSession,
  onChange: onSessionChange,
  onBeatsRemoving,
  onReplaced: onDocumentReplaced,
  onRefresh: onRefresh
};

export const fileDocumentReader: DocumentReader = {
  ...documentReader,
  onReplaced: listener => onDocumentReplaced(listener, "document")
};

export const refresh: { readonly request: CommonDocumentSession["refresh"]; readonly cancel: CommonDocumentSession["cancelRefresh"] } = { request: requestRefresh, cancel: cancelRefresh };

export const documentLifetime: Pick<CommonDocumentSession, "epoch"> = { epoch: () => liveSession().epoch() };

export const peerProjection: Pick<SharedDocumentSession, "isPeerProjection"> = { isPeerProjection: sharedPeerProjection };

export const stamping: Pick<StandaloneDocumentSession, "stamp"> = { stamp: stampDocument };

export const legacyEdit: Pick<StandaloneDocumentSession, "noteEdit"> = { noteEdit: noteSessionEdit };
