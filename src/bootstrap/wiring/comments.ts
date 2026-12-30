import { commentsPanelActions as panelDefinitions, commentsHelpActions as helpDefinitions, commentsOpenActions as openDefinitions } from "../../features/comments/actions.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { edits as portEdits, selection as portSelection } from "./ports/editing.ts";
import { notices as portNotices } from "./ports/effects.ts";
import { changes, commentSorting, preferenceValues as portPreferences } from "./ports/preferences.ts";
import { panelControl as portSidePanels, sidePanels } from "./ports/panels.ts";
import { text as portText } from "./ports/text.ts";
import { ids as portIds, clock as portClock } from "./ports/identity.ts";
import { saves as portSaves, ownership as portOwnership } from "./ports/saving.ts";
import { deletion as portDeletion } from "./ports/production.ts";
import { pictures as portPictures } from "./ports/pictures.ts";
import { screen as portScreen } from "./ports/screen.ts";
import { startComments as mountCommentState } from "../../features/comments/comments.ts";
import { projection } from "../../core/text/runs.ts";
import { scriptCellOf } from "../richtext.ts";
import { forgetCommentDrafts, renderComments } from "../../features/comments/comments.ts";
import { onDocumentReplaced, onSessionChange, saveDocumentLifetime } from "./session-owner.ts";
import type { CommentStatePorts } from "../../features/comments/ports.ts";

import { keepSnapshot } from "./transition-owners.ts";
import { personColors as portPersonColors } from "./ports/person-colors.ts";
import { shotHiding } from "./ports/shot-hiding.ts";
import { resetDraftHistory } from "../../features/editing/draft-edit.ts";
import type { CommentsPorts } from "../../features/comments/mount.ts";
import { owned } from "../../features/routing/owned.ts";
import { writerControls } from "./writer.ts";
import { runFromButton } from "./ports/actions.ts";
import { nativeEditorRecords } from "./shared-session.ts";
import { mountComments } from "../../features/comments/mount.ts";
import { releaseScriptPlace } from "./side-panels.ts";
import { internDataUrl, persist } from "../../adapters/storage/02c-blobs.ts";
import { storedImageHtml } from "../../core/document/text-policy.ts";
import { typePendingMarks } from "../../features/rows/render.ts";
import {
  appendDraftMedia,
  draftRedo,
  draftUndo,
  noteDraftBeforeInput,
  noteDraftComposition,
  noteDraftFocus,
  pasteIntoDraft
} from "../../features/editing/draft-edit.ts";
import { isDraftBox } from "../../features/editing/cell-page.ts";
import { compressImageFile } from "../../adapters/images/image-compress.ts";
import {
  AUTHOR_NAME_FIELDS,
  armDeleteComment,
  captureReplyDrafts,
  captureCommentComposer,
  closeCommentComposer,
  commentComposerHasContent,
  dismissUnsavedComment,
  editCommentBody,
  endCommentListPress,
  jumpToAnchor,
  limitAuthorNameField,
  postComment,
  postReply,
  restoreConflictValue,
  resetCommentBindings,
  setCommentAssignee,
  setCommentAssigneeFilter,
  setCommentFilterMode,
  setCommentSortMode,
  startCommentListPress,
  toggleCommentMenu,
  toggleReplyComposer,
  toggleResolve
} from "../../features/comments/comments.ts";
import { showToast } from "./effects-owner.ts";
import {
  onRootClick,
  onRootFocusOut,
  onRootInput,
  onRootKeydown,
  onRootMouseDown,
  onRootPaste,
  routeRootClick
} from "./editor.ts";

const comments = owned<ReturnType<typeof mountComments>>();

export function mountCommentsFeature(): ReturnType<typeof mountComments> {
  return comments.replace(function () {
    const ports: CommentsPorts = {
      rootClick: onRootClick,
      rootMouseDown: onRootMouseDown,
      rootInput: onRootInput,
      rootFocusOut: onRootFocusOut,
      rootPaste: onRootPaste,
      rootKeydown: onRootKeydown,
      startListPress: startCommentListPress,
      endListPress: endCommentListPress,
      authorFields: AUTHOR_NAME_FIELDS,
      limitAuthor: limitAuthorNameField,
      isDraft: isDraftBox,
      draftUndo: draftUndo,
      draftRedo: draftRedo,
      typeMarks: typePendingMarks,
      beforeInput: noteDraftBeforeInput,
      focusDraft: noteDraftFocus,
      composeDraft: noteDraftComposition,
      pasteDraft: pasteIntoDraft,
      toggleResolve: toggleResolve,
      editBody: editCommentBody,
      filter: setCommentFilterMode,
      toggleReply: toggleReplyComposer,
      postReply: postReply,
      deleteComment: armDeleteComment,
      restoreConflict: restoreConflictValue,
      dismissUnsaved: dismissUnsavedComment,
      menu: toggleCommentMenu,
      jump: (id, fromPlaceLink) => {
        if (fromPlaceLink) {
          sidePanels().closeIfOverlayingScript("comments-panel");
          // why: closing a panel holds the script's place for some frames, which would scroll back over the jump
          releaseScriptPlace();
        }
        const flow = writerControls()?.writerFlowControl();
        if (!flow) { jumpToAnchor(id); return; }
        const comment = portDocument.current()?.comments.find(item => item.id === id);
        if (comment) flow.jumpComment(comment.id, comment.rowId, comment.field);
      },
      openPanel: function () { runFromButton("panel-comments"); },
      closePanel: () => { sidePanels().close("comments-panel"); },
      assigneeFilter: setCommentAssigneeFilter,
      assignee: setCommentAssignee,
      sortMode: function () { return commentSorting.current(); },
      captureReplies: captureReplyDrafts,
      sort: setCommentSortMode,
      closeComposer: closeCommentComposer,
      composerHasContent: commentComposerHasContent,
      post: postComment,
      captureComposer: captureCommentComposer,
      compressImage: compressImageFile,
      appendImage: function (box, dataUrl) {
        const rec = internDataUrl(dataUrl);
        if (!rec) throw new Error("not a picture the registry takes");
        persist([rec.sha256]);
        appendDraftMedia(box, storedImageHtml(rec));
      },
      imageError: function () { showToast("Could not use that image.", "error"); },
      reset: resetCommentBindings
    };
    return mountComments({ window: window, ports: ports });
  }, function (owner) {
    return [
      function () { return routeRootClick("comments", function (e) { return owner.click(e); }); },
      function () { return routeRootClick("comments-jump", function (e) { return owner.jumpClick(e); }); }
    ];
  });
}

export const stopCommentsFeature = comments.stop;

const state = owned<ReturnType<typeof mountCommentState>>();

// why: a merge, sharing or leaving keeps the script on screen; an opening that brings another id does not
function followScript(): () => void {
  let id: string | undefined, lifetime: object | null = null;
  const note = (): void => { id = portDocument.current()?.docId; lifetime = saveDocumentLifetime(); };
  const stops = [
    // why: a new session is announced before it is filled, so its first adopt is what brings the id
    onSessionChange(change => { if (change.kind !== "adopt" || id === undefined) note(); }),
    onDocumentReplaced(note, "session"),
    onDocumentReplaced(() => {
      if (saveDocumentLifetime() !== lifetime && portDocument.current()?.docId !== id) {
        forgetCommentDrafts();
        renderComments();
      }
      note();
    }, "document")
  ];
  return () => { stops.forEach(stop => stop()); };
}

export function mountCommentsLogicFeature(): ReturnType<typeof mountCommentState> {
  return state.replace(() => {
    const ports: CommentStatePorts = {
      sort: commentSorting,
      document: portDocument,
      edits: portEdits,
      notices: portNotices,
      preferences: portPreferences,
      changes,
      sidePanels: portSidePanels,
      text: portText,
      ids: portIds,
      clock: portClock,
      saves: portSaves,
      selection: portSelection,
      deletion: portDeletion,
      ownership: portOwnership,
      history: { keep: keepSnapshot },
      personColors: portPersonColors,
      shots: shotHiding,
      pictures: portPictures,
      clearDraftUndo: resetDraftHistory,
      anchors: {
        words: (rowId, field) => {
          const row = portDocument.current()?.rows.find(item => item.id === rowId);
          return row && (field === "audioText" || field === "visualText") ? projection(scriptCellOf(row[field])) : null;
        },
        put: (id, rowId, field, from, to) => {
          const row = portDocument.current()?.rows.find(item => item.id === rowId);
          if (!row || field !== "audioText" && field !== "visualText") return false;
          return nativeEditorRecords()?.anchor(id, rowId, field, from, to, row[field] ?? "") ?? false;
        }
      },
      nativeComments: () => nativeEditorRecords()?.comments ?? null
    };
    const owner = mountCommentState(ports), unfollow = followScript();
    return { dispose: () => { unfollow(); owner.dispose(); } };
  });
}

export const stopCommentsLogicFeature = state.stop;

export function commentsPanelActions() {
  return panelDefinitions(portScreen, portSidePanels);
}

export function commentsHelpActions() {
  return helpDefinitions(portScreen);
}

export function commentsOpenActions() {
  return openDefinitions();
}
