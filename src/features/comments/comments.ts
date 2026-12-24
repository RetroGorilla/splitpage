import { numberHtml } from "../common/number-html.ts";
import { commentAnchorQuotes } from "./anchor-quotes.ts";
import { groupItemsByScene } from "../../core/document/scene-items.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { DocumentComment } from "../../core/document/validated.ts";
import type { CommentStatePorts } from "./ports.ts";
import type { Command, DocumentView } from "../../application/session/document-session.ts";
import type { OperationContext } from "../../application/session/operation.ts";
import type { SessionChange } from "../../application/session/change-set.ts";
import type { CommentFilter } from "../../application/preferences/preferences.ts";
import { commentBeat, conflictBlocked, conflictValueOf } from "./conflict-value.ts";
import type { CellRewrite, RewritePlanner } from "../../application/commands/document-edit.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { createTypedDrafts, heldWrite, typedOrphansHtml } from "../common/typed-drafts.ts";
import { bodyDraftExists, bodyDraftKey } from "./body-draft-record.ts";
import type { TypedDraft, TypedDrafts, TypedSave } from "../common/typed-drafts.ts";

type CommentRenderReply = NonNullable<DocumentView["comments"][number]["replies"]>[number] & {
  readonly author: string; readonly body: string; readonly createdAt?: string | null | undefined;
};
type CommentRenderRecord = {
  readonly id: string; readonly createdAt?: string | null | undefined; readonly resolvedAt?: string | null | undefined;
  readonly resolved?: unknown; readonly kind?: unknown; readonly imageValue?: unknown; readonly emptyValue?: unknown;
  readonly rowId: string; readonly field: string; readonly anchorId: string;
  readonly author: string; readonly body: string; readonly quotedText: string;
  readonly resolvedBy?: string; readonly assignee?: string; readonly conflictField?: string; readonly titleValue?: string;
  readonly replies: readonly CommentRenderReply[];
};
type CommentsReadDocument = {
  readonly comments: readonly CommentRenderRecord[];
  readonly rows: DocumentView["rows"];
  readonly people: readonly { readonly name?: string | null | undefined }[];
};
type CommentsRuntimePorts = CommentStatePorts;
type PendingCommentContext = { id: string; rowId: string; field: string; quotedText: string };
type ReplyDraft = { body?: string; name?: string };
type CommentMenuEvent = KeyboardEvent & { readonly target: HTMLElement };

import { RECORD_CONFLICT_FIELD, conflictRecordPlace } from "../../core/document/record-conflict.ts";
import { codePointPrefix, escapeHtml, typedText, safeId as safeIdFrom } from "../../core/document/text-policy.ts";
import { editableCellHtml } from "../common/editable-cell.ts";
import { formatTimestampAbsolute } from "../../../shared/clock.ts";

import { rowIndexOf } from "../../core/document/rows.ts";
import {
  addCommentCommand,
  addReplyCommand,
  deleteCommentCommand,
  NAMED_PICTURE_GONE, restoreConflictCommand,
  setCommentAssigneeCommand,
  toggleResolveCommand,
  unwrapCommentAnchorCommand
} from "../../application/commands/comments.ts";
import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { domToPos, placeSelection, posToDom, readSelection } from "../common/cell-dom.ts";
import { cssAttr } from "../common/dom.ts";
import {
  commentMatchesFilterMode,
  commentMatchesAssigneeFilter as matchesAssignee,
  commentRecentOrder,
  compareCommentPositions
} from "../../core/document/comments.ts";
import { idMap } from "../../core/document/id-map.ts";
import { normalizeTagName } from "../../core/document/tags.ts";
import { EDITOR_NAME_MAX } from "../../core/document/fields.ts";
import { jumpBehavior, setShown } from "../common/motion.ts";
import { cleanAuthorName } from "../../core/document/people.ts";
import { getSavedAuthorName, saveAuthorName } from "../../application/comment-author.ts";
import { closeFieldPopovers, giveSplitCaretBack, keepSplitCaret } from "./composer-caret.ts";
import { cellSelection } from "../common/cell-selection.ts";

let ports: CommentStatePorts | null = null;
const commentDisposers: (() => void)[] = [];
let pointer: number | null = null;
let paintHeld = false;
let heldPaintTimer = 0;

export function startCommentListPress(event: PointerEvent): void {
  if (event.isPrimary && event.button === 0) pointer = event.pointerId;
}

export function endCommentListPress(event: Event): void {
  if (pointer === null || ("pointerId" in event && event.pointerId !== pointer)) return;
  pointer = null;
  if (!paintHeld || heldPaintTimer) return;
  heldPaintTimer = window.setTimeout(() => {
    heldPaintTimer = 0;
    if (paintHeld) renderComments();
  }, 0);
}

function listen(target: EventTarget, type: string, handler: (event: CommentMenuEvent) => void, options?: boolean | AddEventListenerOptions) {
  target.addEventListener(type, handler as EventListener, options);
  commentDisposers.push(function () { target.removeEventListener(type, handler as EventListener, options); });
}

function safeId(id: unknown, prefix: string) {
  return safeIdFrom(id, prefix, (ports as CommentsRuntimePorts).ids as IdSource);
}

let commentFilter: CommentFilter | undefined;

let taggingHelpReturn: { el: HTMLElement; range: Range | null } | null = null;

export function showTaggingHelp() {
  const card = document.getElementById("tagging-help");
  if (!card) return;
  const active = document.activeElement as HTMLElement | null;
  if (card.hidden && active && active !== document.body && !card.contains(active)) {
    let range = null;
    try {
      const sel = window.getSelection() as Selection;
      if (sel.rangeCount && active.contains(sel.anchorNode)) range = sel.getRangeAt(0).cloneRange();
    } catch (e) {}
    taggingHelpReturn = { el: active, range: range };
  }
  setShown(card, true);
  (ports as CommentsRuntimePorts).preferences.taggingHelpShown();
  card.focus({ preventScroll: true });
  updateTaggingHelpCover();
}

function hideTaggingHelp() {
  const card = document.getElementById("tagging-help");
  if (!card || card.hidden) return;
  const hadFocus = card.contains(document.activeElement);
  setShown(card, false);
  card.classList.remove("is-covering");
  (ports as CommentsRuntimePorts).preferences.taggingHelpDismissed();
  const back = taggingHelpReturn;
  taggingHelpReturn = null;
  if (!hadFocus || !back || !document.contains(back.el)) return;
  try { back.el.focus({ preventScroll: true }); } catch (e) { return; }
  if (back.range) {
    try {
      const sel = window.getSelection() as Selection;
      sel.removeAllRanges();
      sel.addRange(back.range);
    } catch (e) { }
  }
}

let taggingHelpCoverFrame = 0;

function caretRectForCover() {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !active.isContentEditable) return null;
  const sel = window.getSelection() as Selection;
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!active.contains(range.endContainer)) return null;
  const r = range.getClientRects();
  if (r.length && (r[r.length - 1] as DOMRect).height) return r[r.length - 1];
  let node: Node | undefined = range.endContainer; let at = range.endOffset;
  if (node.nodeType === 1 && at > 0) {
    node = node.childNodes[at - 1];
    while (node && node.nodeType === 1 && node.lastChild) node = node.lastChild;
    at = node && node.nodeType === 3 ? (node as Text).data.length : 0;
  }
  if (node && node.nodeType === 3 && at > 0) {
    const ch = document.createRange();
    ch.setStart(node, at - 1);
    ch.setEnd(node, at);
    const cr = ch.getClientRects();
    if (cr.length) {
      const last = cr[cr.length - 1] as DOMRect;
      return { left: last.right, right: last.right + 1, top: last.top, bottom: last.bottom };
    }
  }
  const el = (range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentNode) as Element | null;
  const box = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
  return box ? { left: box.left, right: box.left + 2, top: box.top, bottom: Math.min(box.bottom, box.top + 24) } : null;
}

function fitTaggingHelp(card: HTMLElement) {
  const bar = document.querySelector<HTMLElement>(".topbar");
  const bottom = bar ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) : 52;
  card.style.setProperty("--header-bottom", bottom + "px");
}

function updateTaggingHelpCover() {
  const card = document.getElementById("tagging-help");
  if (!card) return;
  if (card.hidden) { card.classList.remove("is-covering"); return; }
  fitTaggingHelp(card);
  const caret = caretRectForCover();
  let covering = false;
  if (caret) {
    const box = card.getBoundingClientRect();
    const pad = 8;
    covering = caret.right > box.left - pad && caret.left < box.right + pad &&
               caret.bottom > box.top - pad && caret.top < box.bottom + pad;
  }
  card.classList.toggle("is-covering", covering);
}

function scheduleTaggingHelpCover() {
  if (taggingHelpCoverFrame) return;
  const card = document.getElementById("tagging-help");
  if (!card || (card.hidden && !card.classList.contains("is-covering"))) return;
  taggingHelpCoverFrame = requestAnimationFrame(function () {
    taggingHelpCoverFrame = 0;
    updateTaggingHelpCover();
  });
}

function initTaggingHelp() {
  const card = document.getElementById("tagging-help");
  if (!card) return;
  listen(document.getElementById("tagging-help-dismiss") as HTMLElement, "click", hideTaggingHelp);
  listen(card, "keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    hideTaggingHelp();
  });
  listen(document, "selectionchange", scheduleTaggingHelpCover);
  listen(document, "input", scheduleTaggingHelpCover, true);
  listen(window, "scroll", scheduleTaggingHelpCover, true);
  listen(window, "resize", scheduleTaggingHelpCover);
  const bar = document.querySelector<HTMLElement>(".topbar");
  if (bar && typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(scheduleTaggingHelpCover);
    observer.observe(bar);
    commentDisposers.push(function () { observer.disconnect(); });
  }
}

let pendingComment: PendingCommentContext | null = null;
let composerVersion = 0;
let bindingsVersion = 0;
const commentTimers = new Set<ReturnType<typeof setTimeout>>();

function ownsDocument(operation: OperationContext) {
  return (ports as CommentsRuntimePorts).ownership.stillOwns(operation);
}

function commentTimer(fn: () => void, delay: number) {
  const version = bindingsVersion;
  const operation = (ports as CommentsRuntimePorts).ownership.capture();
  const timer = setTimeout(function () {
    if (version !== bindingsVersion) return;
    commentTimers.delete(timer);
    if (ownsDocument(operation)) fn();
  }, delay);
  commentTimers.add(timer);
  return timer;
}

export function captureCommentComposer() {
  const operation = (ports as CommentsRuntimePorts).ownership.capture();
  const version = composerVersion;
  const modal = (document.getElementById("comment-modal") as HTMLElement);
  const body = (document.getElementById("comment-body-editable") as HTMLElement);
  return function () {
    if (!ports || version !== composerVersion || !ownsDocument(operation)) return null;
    const liveModal = (document.getElementById("comment-modal") as HTMLElement);
    const liveBody = (document.getElementById("comment-body-editable") as HTMLElement);
    return liveModal === modal && liveBody === body && liveModal && !liveModal.hidden ? liveBody : null;
  };
}

export function resetCommentBindings() {
  window.clearTimeout(heldPaintTimer);
  heldPaintTimer = 0;
  pointer = null;
  paintHeld = false;
  bindingsVersion++;
  commentTimers.forEach(function (timer) { clearTimeout(timer); });
  commentTimers.clear();
  (ports as CommentsRuntimePorts).deletion.disarm("comment");
  closeCommentMenu(false);
  forgetCommentDrafts();
  (ports as CommentsRuntimePorts).sidePanels.close("comments-panel");
  closeFieldPopovers((document.getElementById("comment-modal") as HTMLElement));
}

let expandedReplyIds = idMap<boolean>();
let replyDrafts = idMap<ReplyDraft>();

export const AUTHOR_NAME_FIELDS = "#settings-name, #comment-name, .reply-name-input, #identity-input";
const EMOJI_PART = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u;
function wholeEmojiCut(value: string, at: number) {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return at;
  const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value).containing(at);
  return seg && seg.index < at && EMOJI_PART.test(seg.segment) ? seg.index : at;
}
export function limitAuthorNameField(field: HTMLElement) {
  const value = (field as HTMLInputElement).value;
  const excess = Array.from(value).length - EDITOR_NAME_MAX;
  if (excess <= 0) return;
  const caret = (field as HTMLInputElement).selectionStart;
  const head = typeof caret === "number" && caret === (field as HTMLInputElement).selectionEnd ? Array.from(value.slice(0, caret)) : [];
  if (head.length < excess) {
    (field as HTMLInputElement).value = value.slice(0, wholeEmojiCut(value, codePointPrefix(value, EDITOR_NAME_MAX).length));
    return;
  }
  const cut = wholeEmojiCut(value, head.slice(0, head.length - excess).join("").length);
  (field as HTMLInputElement).value = value.slice(0, cut) + value.slice(caret as number);
  (field as HTMLInputElement).setSelectionRange(cut, cut);
}
export function setCommentSortMode(mode: string) {
  const chosen = (ports as CommentsRuntimePorts).sort.choose(mode);
  (ports as CommentsRuntimePorts).preferences.setCommentsSort(chosen);
  captureReplyDrafts();
  renderComments();
}

const COMMENT_FILTER_MODES: Record<string, boolean> = { open: true, resolved: true, all: true };

export function setCommentFilterMode(mode: string | null) {
  (commentFilter as CommentFilter).mode = COMMENT_FILTER_MODES[mode as string] ? mode as string : "open";
  (ports as CommentsRuntimePorts).preferences.setCommentFilter(commentFilter as CommentFilter);
  captureReplyDrafts();
  renderComments();
}
export function setCommentAssigneeFilter(value: string | null) {
  (commentFilter as CommentFilter).assignee = value || "";
  (ports as CommentsRuntimePorts).preferences.setCommentFilter(commentFilter as CommentFilter);
  captureReplyDrafts();
  renderComments();
}
function commentMatchesAssigneeFilter(c: CommentRenderRecord, assignee: string) {
  return matchesAssignee(c, assignee, function () { return getSavedAuthorName((ports as CommentsRuntimePorts).preferences); });
}

function commentAssigneeCandidates() {
  const seen = idMap<boolean>(); const out: string[] = [];
  function add(name: string | null | undefined) {
    const clean = typedText(name || "").trim();
    if (!clean || clean === "Anonymous") return;
    const norm = normalizeTagName(clean);
    if (seen[norm]) return;
    seen[norm] = true;
    out.push(clean);
  }
  (((ports as CommentsRuntimePorts).document.current() as CommentsReadDocument | null)?.people || []).forEach(function (p) { add(p.name); });
  (((ports as CommentsRuntimePorts).document.current() as CommentsReadDocument | null)?.comments || []).forEach(function (c) {
    add(c.author);
    (c.replies || []).forEach(function (r) { add(r.author); });
  });
  out.sort(function (a, b) { return a.localeCompare(b); });
  return out;
}

export function setCommentAssignee(id: string | null, name: string | null) {
  const idx = findCommentIndex(id);
  if (idx === -1) return;
  const native = nativeComments();
  if (native) {
    if (!native.assign(id as string, name).changed) renderComments();
    return;
  }
  editComment(setCommentAssigneeCommand(id as string, name, (ports as CommentsRuntimePorts).edits.stamps.clock));
}

function commentAssigneeOptionsHtml(current: string | undefined) {
  const candidates = commentAssigneeCandidates();
  let found = false;
  let html = '<option value=""' + (current ? "" : " selected") + '>' +
    (current ? "Unassigned" : "Assign…") + '</option>';
  candidates.forEach(function (name) {
    const sel = normalizeTagName(name) === normalizeTagName(current || "");
    if (sel) found = true;
    html += '<option value="' + escapeHtml(name) + '"' + (sel ? " selected" : "") + '>' + escapeHtml(name) + '</option>';
  });
  if (current && !found) {
    html += '<option value="' + escapeHtml(current) + '" selected>' + escapeHtml(current) + '</option>';
  }
  return html;
}

function renderCommentFilterBar() {
  const doc = (ports as CommentsRuntimePorts).document.current() as CommentsReadDocument | null;
  if (!doc) return;
  const seg = document.getElementById("comments-filter-seg");
  if (seg) {
    const modeCounts = { open: 0, resolved: 0, all: 0 };
    doc.comments.forEach(function (c) {
      if (!commentMatchesAssigneeFilter(c, (commentFilter as CommentFilter).assignee)) return;
      modeCounts.all++;
      modeCounts[c.resolved ? "resolved" : "open"]++;
    });
    (["open", "resolved", "all"] as const).forEach(function (mode) {
      const btn = seg.querySelector('[data-filter="' + mode + '"]');
      if (!btn) return;
      const on = (commentFilter as CommentFilter).mode === mode;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
      const countEl = btn.querySelector(".filter-count");
      if (countEl) countEl.textContent = String(modeCounts[mode]);
    });
  }

  const select = (document.getElementById("comments-assignee-filter") as HTMLSelectElement | null);
  if (!select) return;
  const mode = (commentFilter as CommentFilter).mode;
  function countFor(matcher: (comment: CommentRenderRecord) => boolean) {
    let n = 0;
    (doc as CommentsReadDocument).comments.forEach(function (c) { if (commentMatchesFilterMode(c, mode) && matcher(c)) n++; });
    return n;
  }
  const meNorm = normalizeTagName(getSavedAuthorName((ports as CommentsRuntimePorts).preferences));
  const candidates = commentAssigneeCandidates();
  const current = (commentFilter as CommentFilter).assignee;
  const currentIsSpecial = current === "" || current === "me" || current === "__unassigned__";
  let currentFound = false;
  let html = '<option value="">Everyone (' + countFor(function () { return true; }) + ')</option>' +
    '<option value="me">Assigned to me (' + (meNorm ? countFor(function (c) { return normalizeTagName(c.assignee || "") === meNorm; }) : 0) + ')</option>' +
    '<option value="__unassigned__">Unassigned (' + countFor(function (c) { return !c.assignee; }) + ')</option>' +
    candidates.map(function (name) {
      if (!currentIsSpecial && normalizeTagName(name) === normalizeTagName(current)) currentFound = true;
      const norm = normalizeTagName(name);
      return '<option value="' + escapeHtml(name) + '">' + escapeHtml(name) + ' (' +
        countFor(function (c) { return normalizeTagName(c.assignee || "") === norm; }) + ')</option>';
    }).join("");
  if (!currentIsSpecial && current && !currentFound) {
    html += '<option value="' + escapeHtml(current) + '">' + escapeHtml(current) + ' (' +
      countFor(function (c) { return normalizeTagName(c.assignee || "") === normalizeTagName(current); }) + ')</option>';
  }
  select.innerHTML = html;
  select.value = current;
}

function formatRelativeTime(iso: string | null | undefined) {
  try {
    const d = new Date(iso as string);
    if (isNaN(d.getTime())) return "";
    const sec = Math.round((Date.parse((ports as CommentsRuntimePorts).clock.nowIso()) - d.getTime()) / 1000);
    if (sec < 60) return "just now";
    const min = Math.round(sec / 60);
    if (min < 60) return min + (min === 1 ? " minute ago" : " minutes ago");
    const hr = Math.round(min / 60);
    if (hr < 24) return hr + (hr === 1 ? " hour ago" : " hours ago");
    const day = Math.round(hr / 24);
    if (day < 30) return day + (day === 1 ? " day ago" : " days ago");
    const mon = Math.round(day / 30);
    if (mon < 12) return mon + (mon === 1 ? " month ago" : " months ago");
    const yr = Math.round(mon / 12);
    return yr + (yr === 1 ? " year ago" : " years ago");
  } catch (e) { return ""; }
}

function commentLocationHtml(rowId: string, field: string, archived = false) {
  if (field === "title") return "Document title";
  const idx = (ports as CommentsRuntimePorts).document.read(function (doc) { return rowIndexOf(doc, rowId); });
  const fieldLabel = field === "audioText" ? "Audio" : field === RECORD_CONFLICT_FIELD ? "Comments" : "Visual";
  if (idx === -1) return (archived ? "Archived beat · " : "Deleted beat · ") + fieldLabel;
  return 'Beat <span class="comment-loc-num">' + numberHtml((ports as CommentsRuntimePorts).document.numbering().beats[rowId]?.full ?? "") + '</span> · ' + fieldLabel;
}

function commentThreadNumbers() {
  const spans: HTMLElement[] = Array.prototype.slice.call(document.querySelectorAll("#rows .cmt-anchor:not(.resolved)"));
  spans.sort(function (a, b) {
    if (a.contains(b)) return 1;
    if (b.contains(a)) return -1;
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
  const nums: Record<string, number> = Object.create(null);
  spans.forEach(function (el, i) {
    const id = el.getAttribute("data-cmt");
    if (id && !nums[id]) nums[id] = i + 1;
  });
  return nums;
}

function commentAvatarHtml(name: string) {
  const first = Array.from(String(name || "").trim())[0] || "?";
  return '<span class="person-avatar comment-avatar" style="--size:28px;--presence:' + (ports as CommentsRuntimePorts).personColors.personColor(name) +
    '" aria-hidden="true">' + escapeHtml(first.toUpperCase()) + '</span>';
}

function commentTimeHtml(iso: string | null | undefined, cls: string) {
  return '<time class="' + cls + '" datetime="' + escapeHtml(iso || "") + '" title="' +
    escapeHtml(formatTimestampAbsolute(iso, (ports as CommentsRuntimePorts).preferences.clock())) + '">' + escapeHtml(formatRelativeTime(iso)) + '</time>';
}

function commentPositionCompare(a: CommentRenderRecord, b: CommentRenderRecord) {
  return compareCommentPositions(a, b, function (id) { return (ports as CommentsRuntimePorts).document.read(function (doc) { return rowIndexOf(doc, id); }); });
}

function editComment(command: Command): RecordCommandRun {
  return { changed: (ports as CommentsRuntimePorts).edits.edit(command), held: false };
}

const COMMENT_BOXES = ["comment-body-editable", "reply-composer", "comment-body-editor"];

let drafts: TypedDrafts | null = null;
let pendingAt: { session: object | null; readonly words: string; readonly from: number | null } | null = null;
let commentRows: Record<string, string | null> = {};
let bodyEdit: { id: string; reply: string | undefined; record: string; original: string } | null = null;

function nativeComments() { return ports?.nativeComments?.() ?? null; }

function commentLife() { return nativeComments(); }

function startsOf(words: string, quote: string): number[] {
  const starts: number[] = [];
  for (let at = words.indexOf(quote); at !== -1; at = words.indexOf(quote, at + 1)) starts.push(at);
  return starts;
}

function selectedStart(): number | null {
  const node = window.getSelection()?.anchorNode;
  const cell = (node instanceof Element ? node : node?.parentElement)?.closest(".cell-editable[data-id][data-field]");
  return cell ? cellSelection(cell)?.from ?? null : null;
}

// why: a merge or a switch to sharing builds a new script session, which has lost the words picked for an open comment
function movedWords(): { from: number | null } | null {
  const pending = pendingComment, at = pendingAt;
  if (!pending?.quotedText || !at || at.session === nativeComments() || pending.field === "title") return null;
  const before = startsOf(at.words, pending.quotedText);
  const after = startsOf((ports as CommentsRuntimePorts).anchors.words(pending.rowId, pending.field) ?? "", pending.quotedText);
  if (before.length === 1 && after.length === 1) return { from: after[0] as number };
  return { from: before.length === after.length ? after[before.indexOf(at.from as number)] ?? null : null };
}

function paintQuote(): void {
  const moved = movedWords();
  (document.getElementById("comment-modal-quote") as HTMLElement).innerHTML =
    '“<span class="comment-quote-words">' + escapeHtml(pendingComment?.quotedText) + '</span>”' +
    (moved && moved.from === null ? ' <span class="comment-state-tag">No longer in script</span>' : '');
}

function wordsStillThere(): boolean {
  const moved = movedWords(), pending = pendingComment;
  if (!moved || !pending) return true;
  if (moved.from === null) return false;
  const session = nativeComments();
  if (session && (ports as CommentsRuntimePorts).anchors.put(pending.id, pending.rowId, pending.field, moved.from,
    moved.from + pending.quotedText.length)) (pendingAt as NonNullable<typeof pendingAt>).session = session;
  return true;
}

export function forgetCommentDrafts(): void {
  if (!ports) return;
  drafts?.clear();
  commentRows = {};
  bodyEdit = null;
  pendingComment = null;
  pendingAt = null;
  composerVersion++;
  expandedReplyIds = idMap<boolean>();
  replyDrafts = idMap<ReplyDraft>();
  (document.getElementById("comment-modal") as HTMLElement).hidden = true;
  const body = document.getElementById("comment-body-editable") as HTMLElement;
  body.innerHTML = "";
  ports.clearDraftUndo(body);
  document.getElementById("comments-list")?.replaceChildren();
}

function typed(): TypedDrafts {
  return drafts as TypedDrafts;
}

function plainOf(html: string): string {
  const holder = document.createElement("template");
  holder.innerHTML = html;
  return holder.content.textContent ?? "";
}

function unsavedCommentLabel(draft: TypedDraft): string {
  if (draft.box === "comment-body-editor") {
    const comments = ports?.document.current()?.comments ?? [];
    return bodyDraftExists(draft.record, comments) ? "Unsaved body edit" : "The comment was removed, so your edit was not saved";
  }
  if (draft.box === "reply-composer") {
    const comment = (ports as CommentsRuntimePorts).document.current()?.comments.find(comment => comment.id === draft.record);
    if (comment) return comment.author + ": unsaved reply";
  } else if (commentRows[draft.record] === null) return "The selected words could no longer be found, so your comment was not saved";
  else if (commentRows[draft.record] === "" || (ports as CommentsRuntimePorts).document.current()?.rows.some(row => row.id === commentRows[draft.record])) return "Unsaved comment";
  return draft.box === "reply-composer" ? "The comment was removed, so your reply was not saved" : "The commented text was removed, so your comment was not saved";
}

function goneComment(draft: TypedDraft): void {
  (ports as CommentsRuntimePorts).notices.show(unsavedCommentLabel(draft) + ". The text is kept at the top of the comments list.", "warn");
}

function reviseBodyDraft(box: HTMLElement | null): void {
  if (!bodyEdit || !box || box.dataset.record !== bodyEdit.record) return;
  const html = (ports as CommentsRuntimePorts).text.sanitizeHtml(box.innerHTML);
  typed().revise("comment-body-editor", bodyEdit.record, html, bodyEdit.original);
  box.toggleAttribute("data-unsaved", typed().draft("comment-body-editor", bodyEdit.record) !== null);
}

function reviseCommentDrafts(): void {
  if (bodyEdit) reviseBodyDraft(document.querySelector<HTMLElement>("#comments-list .comment-body-editor"));
  const text = (ports as CommentsRuntimePorts).text;
  for (const draft of typed().held()) {
    if (draft.box === "comment-body-editor") continue;
    let live: string | null = null;
    if (draft.box === "reply-composer") {
      const body = document.querySelector<HTMLElement>('.reply-composer[data-for="' + safeId(draft.record, "c") + '"] .cell-editable');
      live = body ? body.innerHTML : replyDrafts[draft.record]?.body ?? null;
    } else if (pendingComment?.id === draft.record) {
      live = (document.getElementById("comment-body-editable") as HTMLElement).innerHTML;
    }
    if (live === null) continue;
    const clean = text.sanitizeHtml(live);
    const media = draft.box !== "reply-composer" && /<img|video-embed-card/.test(clean);
    typed().revise(draft.box, draft.record, plainOf(clean).trim() || media ? clean : "", "");
  }
}

export function dismissUnsavedComment(box: string | null, record: string | null): void {
  if (!drafts || box === null || record === null) return;
  if (box === "reply-composer") dropCommentState(record, false);
  drafts.dismiss(box, record);
  renderComments();
}

function unsavedCommentsHtml(items: readonly CommentRenderRecord[], comments: readonly CommentRenderRecord[]): string {
  const hidden = typed().hidden(draft => {
    if (draft.box === "comment-body-editor") return !!commentLife() && bodyEdit?.record === draft.record && bodyDraftExists(draft.record, items);
    return draft.box === "reply-composer"
      ? !!expandedReplyIds[draft.record] && items.some(comment => comment.id === draft.record) && !document.getElementById("comments-panel")?.hidden
      : pendingComment?.id === draft.record && !document.getElementById("comment-modal")?.hidden;
  }, draft => {
    if (draft.box === "comment-body-editor") return bodyDraftExists(draft.record, comments);
    return draft.box === "reply-composer" ? findCommentIndex(draft.record) !== -1
      : commentRows[draft.record] === "" || !!(ports as CommentsRuntimePorts).document.current()?.rows.some(row => row.id === commentRows[draft.record]);
  });
  return typedOrphansHtml(hidden.map(draft => ({ ...draft, text: plainOf(draft.text) })), unsavedCommentLabel);
}

function onTypedComment(event: Event): void {
  if (event.target instanceof HTMLElement && event.target.matches(".comment-body-editor")) {
    reviseBodyDraft(event.target);
    return;
  }
  const box = (event.target as HTMLElement)?.closest?.<HTMLElement>("#comment-body-editable, .reply-composer .cell-editable");
  if (!box) return;
  const reply = box.closest(".reply-composer"), record = reply?.getAttribute("data-for") ?? pendingComment?.id;
  if (!record) return;
  const kind = reply ? "reply-composer" : "comment-body-editable";
  const clean = (ports as CommentsRuntimePorts).text.sanitizeHtml(box.innerHTML);
  typed().revise(kind, record, plainOf(clean).trim() || /<img|video-embed-card/.test(clean) ? clean : "", "");
  box.toggleAttribute("data-unsaved", typed().draft(kind, record) !== null);
  if (reply) captureReplyDrafts();
}

const ANCHOR_FIELDS: readonly string[] = ["visualText", "audioText"];

function anchorUnwrapped(cmtId: string): RewritePlanner {
  const selector = '.cmt-anchor[data-cmt="' + safeId(cmtId, "c") + '"]';
  return function (doc) {
    const rewrites: CellRewrite[] = [];
    for (const row of doc.rows) {
      for (const name of ANCHOR_FIELDS) {
        const html = row[name];
        if (typeof html !== "string" || html.indexOf("cmt-anchor") === -1) continue;
        const container = (ports as CommentsRuntimePorts).text.inertBody(html);
        const anchors = container.querySelectorAll(selector);
        if (!anchors.length) continue;
        anchors.forEach(function (anchor) {
          while (anchor.firstChild) (anchor.parentNode as ParentNode).insertBefore(anchor.firstChild, anchor);
          (anchor.parentNode as ParentNode).removeChild(anchor);
        });
        rewrites.push({ rowId: row.id, field: name, html: container.innerHTML });
      }
    }
    return rewrites;
  };
}

const COUNTED_KINDS: Record<string, boolean> = { adopt: true, disk: true, recovery: true, reload: true };

export function commentsChanged(change: SessionChange) {
  if (COUNTED_KINDS[change.kind] || change.changes.whole || change.changes.docFields.indexOf("comments") !== -1) updateCommentsCount();
}

function updateCommentsCount() {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return;
  const open = doc.comments.filter(function (c) { return !c.resolved; }).length;
  const badge = (document.getElementById("comments-badge") as HTMLElement);
  if (open > 0) { badge.hidden = false; badge.textContent = open > 99 ? "99+" : String(open); }
  else badge.hidden = true;
}

export function openCommentComposer(ctx: Readonly<Record<string, unknown>>) {
  if ((document.getElementById("comment-modal") as HTMLElement).hidden) keepSplitCaret();
  composerVersion++;
  pendingComment = ctx as PendingCommentContext;
  pendingAt = { session: nativeComments(), words: (ports as CommentsRuntimePorts).anchors.words(pendingComment.rowId, pendingComment.field) ?? "",
    from: selectedStart() };
  commentRows[pendingComment.id] = pendingComment.field === "title" ? "" : pendingComment.rowId;
  (ports as CommentsRuntimePorts).selection.dropLink();
  closeFieldPopovers((document.getElementById("comment-modal") as HTMLElement));
  paintQuote();
  const nameInput = (document.getElementById("comment-name") as HTMLInputElement);
  const native = nativeComments();
  nameInput.readOnly = !!native && !native.standalone;
  nameInput.value = native && !native.standalone ? native.author : getSavedAuthorName((ports as CommentsRuntimePorts).preferences);
  const bodyEl = (document.getElementById("comment-body-editable") as HTMLElement);
  bodyEl.innerHTML = typed().draft("comment-body-editable", pendingComment.id) ?? "";
  bodyEl.toggleAttribute("data-unsaved", typed().draft("comment-body-editable", pendingComment.id) !== null);
  (ports as CommentsRuntimePorts).clearDraftUndo(bodyEl);
  (document.getElementById("comment-modal") as HTMLElement).hidden = false;
  const resolveComposer = captureCommentComposer();
  commentTimer(function () { const body = resolveComposer(); if (body) body.focus(); }, 0);
}

export function closeCommentComposer(cancelled?: boolean) {
  const native = nativeComments(), standalone = !commentLife();
  if (standalone) { composerVersion++; (document.getElementById("comment-modal") as HTMLElement).hidden = true; }
  if (cancelled && pendingComment) {
    const pending = pendingComment;
    if (native) native.cancel(pending.id);
    else editComment(unwrapCommentAnchorCommand(anchorUnwrapped(pending.id)));
    drafts?.drop("comment-body-editable", pending.id);
  }
  if (!standalone) { composerVersion++; (document.getElementById("comment-modal") as HTMLElement).hidden = true; }
  pendingComment = null;
  (ports as CommentsRuntimePorts).selection.dropLink();
  closeFieldPopovers((document.getElementById("comment-modal") as HTMLElement));
  (document.getElementById("comment-body-editable") as HTMLElement).innerHTML = "";
  (ports as CommentsRuntimePorts).clearDraftUndo((document.getElementById("comment-body-editable") as HTMLElement));
  giveSplitCaretBack();
}

export function commentComposerHasContent(): boolean {
  const bodyEl = document.getElementById("comment-body-editable");
  if (!pendingComment || !bodyEl) return false;
  return !!bodyEl.textContent.replace(/\u200B/g, "").trim() || /<img|video-embed-card/.test(bodyEl.innerHTML);
}

export function postComment() {
  if (!pendingComment) return;
  const nameInput = (document.getElementById("comment-name") as HTMLInputElement);
  const author = cleanAuthorName(nameInput.value) || "Anonymous";
  if (!nativeComments() || nativeComments()?.standalone) saveAuthorName((ports as CommentsRuntimePorts).preferences, author);
  const bodyEl = (document.getElementById("comment-body-editable") as HTMLElement);
  const bodyHtml = (ports as CommentsRuntimePorts).text.sanitizeHtml(bodyEl.innerHTML);
  const hasMedia = /<img|video-embed-card/.test(bodyHtml);
  if (!bodyEl.textContent.trim() && !hasMedia) {
    (ports as CommentsRuntimePorts).notices.show("Write a comment before posting.", "warn");
    return;
  }
  const pending = pendingComment;
  const wrote = typed().submit("comment-body-editable", pending.id, bodyHtml, commentSave(pending, author));
  if (wrote === "gone") {
    const native = nativeComments();
    native?.cancel(pending.id);
    closeCommentComposer();
    if (native) renderComments();
  }
}

function commentSave(pending: PendingCommentContext, author: string): TypedSave {
  return body => {
    const comment: DocumentComment = {
      id: pending.id,
      rowId: pending.rowId,
      field: pending.field,
      anchorId: pending.id,
      quotedText: pending.quotedText,
      author: author,
      body: body,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      assignee: "",
      createdAt: (ports as CommentsRuntimePorts).clock.nowIso(),
      updatedAt: (ports as CommentsRuntimePorts).clock.nowIso(),
      kind: "anchor",
      replies: []
    };
    const native = wordsStillThere() ? nativeComments()?.add(comment) : { changed: false, held: false, anchorGone: true };
    if (native?.anchorGone) {
      commentRows[pending.id] = null;
      return "gone";
    }
    const run = native ?? editComment(addCommentCommand(comment));
    if (run.held) return heldWrite(run);
    if (pendingComment?.id === pending.id) {
      const bodyEl = (document.getElementById("comment-body-editable") as HTMLElement);
      (document.getElementById("comment-modal") as HTMLElement).hidden = true;
      composerVersion++;
      pendingComment = null;
      bodyEl.innerHTML = "";
      (ports as CommentsRuntimePorts).clearDraftUndo(bodyEl);
      giveSplitCaretBack();
    }
    sendNow();
    return "saved";
  };
}

function sendNow() {
  (ports as CommentsRuntimePorts).saves.dueNow();
}

function findCommentIndex(id: string | null) {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return -1;
  for (let i = 0; i < doc.comments.length; i++) if ((doc.comments[i] as CommentRenderRecord).id === id) return i;
  return -1;
}

export function openCommentsPanel() {
  if (!(ports as CommentsRuntimePorts).document.current()) return;
  const current = (ports as CommentsRuntimePorts).preferences.commentsSort();
  const mode = (ports as CommentsRuntimePorts).sort.choose(current);
  const select = document.getElementById("comments-sort") as HTMLSelectElement | null;
  if (select) select.value = mode;
  (ports as CommentsRuntimePorts).sidePanels.open("comments-panel");
  captureReplyDrafts();
  renderComments();
}

export function toggleResolve(id: string | null) {
  const native = nativeComments(), comment = ports?.document.current()?.comments.find(item => item.id === id);
  if (native && id && comment) { native.resolve(id, !comment.resolved); return; }
  editComment(toggleResolveCommand(id as string, (ports as CommentsRuntimePorts).edits.stamps));
}

function deleteComment(id: string | null) {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return;
  const idx = findCommentIndex(id);
  if (idx === -1) return;
  const c = doc.comments[idx] as CommentRenderRecord;
  const native = nativeComments(), standalone = !commentLife();
  if (standalone) dropCommentState(id, true);
  if ((native?.remove(c.id) ?? editComment(deleteCommentCommand(id as string, anchorUnwrapped(c.anchorId)))).held) return;
  if (!standalone) dropCommentState(id, true);
}

function dropCommentState(id: string | null, closeMenu: boolean) {
  const key = id as string;
  Reflect.deleteProperty(expandedReplyIds, key);
  Reflect.deleteProperty(replyDrafts, key);
  if (closeMenu && commentMenuFor === id) commentMenuFor = null;
}

export function armDeleteComment(btn: Element, id: string | null) {
  if ((ports as CommentsRuntimePorts).deletion.armedId("comment") === id) {
    (ports as CommentsRuntimePorts).deletion.disarm("comment");
    deleteComment(id);
    return;
  }
  (ports as CommentsRuntimePorts).deletion.arm("comment", id as string, function () {
    renderComments();
  }, undefined, { start: commentTimer, stop: function (timer) { clearTimeout(timer as ReturnType<typeof setTimeout>); } });
  captureReplyDrafts();
  renderComments();
}

export function toggleReplyComposer(id: string | null) {
  captureReplyDrafts();
  expandedReplyIds[id as string] = !expandedReplyIds[id as string];
  if (!expandedReplyIds[id as string]) {
    Reflect.deleteProperty(replyDrafts, id as string);
    drafts?.drop("reply-composer", id as string);
  }
  renderComments();
  if (expandedReplyIds[id as string]) {
    const input = document.querySelector<HTMLElement>('.reply-composer[data-for="' + safeId(id, "c") + '"] .cell-editable');
    if (input) input.focus();
  }
}

export function postReply(id: string | null) {
  const idx = findCommentIndex(id);
  if (idx === -1) return;
  const card = document.querySelector<HTMLElement>('.reply-composer[data-for="' + safeId(id, "c") + '"]');
  if (!card) return;
  const nameInput = card.querySelector<HTMLInputElement>(".reply-name-input") as HTMLInputElement;
  const bodyEl = card.querySelector<HTMLElement>(".cell-editable") as HTMLElement;
  const author = cleanAuthorName(nameInput.value) || "Anonymous";
  if (!nativeComments() || nativeComments()?.standalone) saveAuthorName((ports as CommentsRuntimePorts).preferences, author);
  const bodyHtml = (ports as CommentsRuntimePorts).text.sanitizeHtml(bodyEl.innerHTML);
  if (!bodyEl.textContent.trim()) {
    (ports as CommentsRuntimePorts).notices.show("Write a reply before posting.", "warn");
    return;
  }
  replyDrafts[id as string] = { body: bodyEl.innerHTML, name: nameInput.value };
  const wrote = typed().submit("reply-composer", id as string, bodyHtml, replySave(id as string, author));
  if (wrote === "saved" && commentLife()) renderComments();
}

function replySave(id: string, author: string): TypedSave {
  return body => {
    if (findCommentIndex(id) === -1) { dropCommentState(id, false); return "gone"; }
    const standalone = !commentLife();
    if (standalone) dropCommentState(id, false);
    const reply = { id: (ports as CommentsRuntimePorts).ids.id("rp"), author: author, body: body, createdAt: (ports as CommentsRuntimePorts).clock.nowIso() };
    const run = nativeComments()?.reply(id, reply) ?? editComment(addReplyCommand(id, reply, (ports as CommentsRuntimePorts).edits.stamps.clock));
    if (run.held) return heldWrite(run);
    if (!standalone) dropCommentState(id, false);
    sendNow();
    return "saved";
  };
}

export function jumpToAnchor(cmtId: string | null) {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return;
  const cIdx = findCommentIndex(cmtId);
  if (cIdx !== -1) {
    const c = doc.comments[cIdx] as CommentRenderRecord;
    const { place } = commentAnchorQuotes(doc, (ports as CommentsRuntimePorts).text.inertBody);
    (ports as CommentsRuntimePorts).shots.reveal(place(c.anchorId || c.id, c.rowId).rowId);
  }
  const el = document.querySelector<HTMLElement>('#rows .cmt-anchor[data-cmt="' + safeId(cmtId, "c") + '"]');
  if (!el) {
    (ports as CommentsRuntimePorts).notices.show("That text is no longer in the script.", "warn");
    return;
  }
  el.scrollIntoView({ behavior: jumpBehavior(window), block: "center" });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
}

export function jumpToComment(cmtId: string | null) {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return;
  const idx = findCommentIndex(cmtId);
  const target = idx === -1 ? null : doc.comments[idx] as CommentRenderRecord | undefined;
  if (target && (!commentMatchesFilterMode(target, (commentFilter as CommentFilter).mode) ||
      !commentMatchesAssigneeFilter(target, (commentFilter as CommentFilter).assignee))) {
    (commentFilter as CommentFilter).mode = "all";
    (commentFilter as CommentFilter).assignee = "";
    (ports as CommentsRuntimePorts).preferences.setCommentFilter(commentFilter as CommentFilter);
    captureReplyDrafts();
    renderComments();
  }
  openCommentsPanel();
  const panel = document.getElementById("comments-panel");
  commentTimer(function () {
    if (document.getElementById("comments-panel") !== panel) return;
    const card = document.querySelector<HTMLElement>('.comment-card[data-id="' + safeId(cmtId, "c") + '"]');
    if (!card) return;
    card.scrollIntoView({ behavior: jumpBehavior(window), block: "center" });
    card.classList.remove("flash");
    void card.offsetWidth;
    card.classList.add("flash");
  }, 30);
}

function replyComposerHtml(commentId: string) {
  const draft = replyDrafts[commentId] || {};
  const native = nativeComments();
  return (
    '<div class="reply-composer" data-for="' + commentId + '">' +
      editableCellHtml({
        value: draft.body,
        placeholder: "Write a reply…",
        toolbar: "reply"
      }) +
      '<div class="reply-composer-foot">' +
        '<label class="reply-name">Your name' +
          '<input type="text" class="reply-name-input ev-field" placeholder="Your name"' + (native && !native.standalone ? ' readonly' : '') + ' value="' +
            escapeHtml(native && !native.standalone ? native.author : draft.name ?? getSavedAuthorName((ports as CommentsRuntimePorts).preferences)) + '" autocomplete="off">' +
        '</label>' +
        '<span class="reply-composer-actions">' +
          '<button type="button" class="reply-cancel" data-action="reply-cancel" data-id="' + commentId + '">Cancel</button>' +
          '<button type="button" class="reply-post" data-action="reply-post" data-id="' + commentId + '">Post reply</button>' +
        '</span>' +
      '</div>' +
    '</div>'
  );
}

function commentReplyHtml(c: CommentRenderRecord) {
  return '<div class="comment-reply">' +
    (expandedReplyIds[c.id] ? replyComposerHtml(c.id) :
      '<button type="button" class="comment-reply-open" data-action="toggle-reply" data-id="' + c.id + '">Write a reply…</button>') +
  '</div>';
}

function commentEntryHtml(author: string, createdAt: string | null | undefined, bodyHtml: string, reply: boolean, controls = "") {
  const p = reply ? "reply" : "comment";
  return '<li class="comment-entry' + (reply ? ' reply-card' : '') + '">' +
    commentAvatarHtml(author) +
    '<div class="comment-entry-main">' +
      '<div class="comment-entry-head">' +
        '<span class="' + p + '-author">' + escapeHtml(author) + '</span>' +
        commentTimeHtml(createdAt, p + "-time") +
      '</div>' +
      '<div class="' + p + '-body">' + bodyHtml + '</div>' +
      controls +
    '</div>' +
  '</li>';
}

function bodyControls(id: string, reply: string | undefined, author: string): string {
  if (!nativeComments()?.owns(author)) return "";
  const editing = bodyEdit;
  if (editing && editing.id === id && editing.reply === reply) {
    const draft = typed().draft("comment-body-editor", editing.record);
    return '<div class="comment-body-editor cell-editable" role="textbox" aria-label="Edit body" contenteditable="true" data-record="' +
      escapeHtml(editing.record) + '"' + (draft === null ? "" : " data-unsaved") + '>' + (draft ?? editing.original) + '</div>' +
      '<button type="button" class="btn-outline" data-action="save-comment-body">Save edit</button> ' +
      '<button type="button" class="btn-outline" data-action="cancel-comment-body">Cancel</button>';
  }
  const attr = reply === undefined ? "" : ' data-reply="' + escapeHtml(reply) + '"';
  return '<button type="button" class="btn-outline" data-action="edit-comment-body"' + attr + '>Edit ' + (reply === undefined ? "comment" : "reply") + '</button>';
}

export function editCommentBody(target: Element): boolean {
  const native = nativeComments();
  const button = target.closest<HTMLButtonElement>("#comments-list button[data-action$='comment-body']");
  if (!native || !button || !ports) return false;
  const editing = bodyEdit;
  if (button.dataset.action === "edit-comment-body") {
    const id = button.closest<HTMLElement>(".comment-card")?.dataset.id, reply = button.dataset.reply;
    const comment = ports.document.current()?.comments.find(item => item.id === id);
    const entry = reply === undefined ? comment : comment?.replies?.find(item => item.id === reply);
    if (!id || !entry || !native.owns(String(entry.author)) || typeof entry.body !== "string") return true;
    reviseBodyDraft(document.querySelector<HTMLElement>("#comments-list .comment-body-editor"));
    bodyEdit = { id, reply, record: bodyDraftKey(id, reply), original: ports.text.sanitizeHtml(entry.body) };
  } else if (editing && button.dataset.action === "save-comment-body") {
    const box = button.parentElement?.querySelector<HTMLElement>(".comment-body-editor");
    if (!box) return true;
    const html = ports.text.sanitizeHtml(box.innerHTML);
    if (!box.textContent?.trim() && !/<img|video-embed-card/.test(html)) {
      ports.notices.show("Write a comment before posting.", "warn");
      return true;
    }
    const wrote = typed().submit("comment-body-editor", editing.record, html,
      text => heldWrite(native.body(editing.id, editing.reply, text)));
    if (wrote === "kept") {
      box.setAttribute("data-unsaved", "");
      return true;
    }
    bodyEdit = null;
  } else if (editing) {
    typed().drop("comment-body-editor", editing.record);
    bodyEdit = null;
  }
  renderComments();
  document.querySelector<HTMLElement>(".comment-body-editor")?.focus();
  return true;
}

let commentMenuFor: string | null = null;

function commentMoreHtml(c: CommentRenderRecord) {
  const open = commentMenuFor === c.id;
  const armed = (ports as CommentsRuntimePorts).deletion.armedId("comment") === c.id;
  return '<span class="comment-more-wrap">' +
    '<button type="button" class="btn-outline is-icon comment-more" data-action="comment-menu" data-id="' + c.id +
      '" aria-haspopup="menu" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="More actions for this thread" title="More">' +
      '<svg aria-hidden="true"><use href="#i-more"/></svg></button>' +
    (open
      ? '<div class="comment-menu" role="menu" aria-label="Actions for this thread">' +
          '<button type="button" role="menuitem" class="comment-menu-item danger' + (armed ? ' armed' : '') +
            '" data-action="delete-comment" data-id="' + c.id + '"' +
            (armed ? ' title="Click again to delete this thread"' : '') + '>' +
            '<svg aria-hidden="true"><use href="#i-trash"/></svg>' +
            '<span class="comment-menu-label">' + (armed ? 'Delete?' : 'Delete') + '</span></button>' +
        '</div>'
      : '') +
  '</span>';
}

function commentMenuEl() {
  return commentMenuFor ? document.querySelector<HTMLElement>('#comments-list .comment-card[data-id="' + safeId(commentMenuFor, "c") + '"] .comment-menu') : null;
}

function focusCommentMenuItem() {
  const menu = commentMenuEl();
  const item = menu && menu.querySelector<HTMLElement>(".comment-menu-item");
  if (item) item.focus();
}

function placeCommentMenu() {
  const menu = commentMenuEl();
  if (!menu) return;
  menu.classList.remove("opens-up");
  const list = (document.getElementById("comments-list") as HTMLElement);
  const box = list.getBoundingClientRect();
  const r = menu.getBoundingClientRect();
  if (r.bottom > box.bottom - 8 && r.top - r.height - 40 > box.top + 8) menu.classList.add("opens-up");
}

function closeCommentMenu(refocus: boolean) {
  const id = commentMenuFor;
  if (!id) return;
  const menu = commentMenuEl();
  commentMenuFor = null;
  if ((ports as CommentsRuntimePorts).deletion.armedId("comment") === id) { (ports as CommentsRuntimePorts).deletion.disarm("comment"); }
  if (!menu) return;
  const btn = (menu.parentNode as ParentNode).querySelector<HTMLElement>(".comment-more");
  (menu.parentNode as ParentNode).removeChild(menu);
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
    if (refocus) btn.focus();
  }
}

export function toggleCommentMenu(id: string | null) {
  if (commentMenuFor === id) { closeCommentMenu(true); return; }
  closeCommentMenu(false);
  commentMenuFor = id;
  captureReplyDrafts();
  renderComments();
  focusCommentMenuItem();
}

function onCommentMenuMouseDown(e: CommentMenuEvent) {
  if (!commentMenuFor) return;
  if (e.target.closest && e.target.closest('.comment-menu, [data-action="comment-menu"]')) return;
  closeCommentMenu(false);
}

function onCommentMenuKeydown(e: CommentMenuEvent) {
  const t = e.target;
  if (!t || !t.closest) return;
  const btn = t.closest('#comments-list [data-action="comment-menu"]');
  if (btn) {
    const id = btn.getAttribute("data-id");
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && commentMenuFor !== id) {
      e.preventDefault();
      e.stopPropagation();
      toggleCommentMenu(id);
    } else if (e.key === "Escape" && commentMenuFor === id) {
      e.preventDefault();
      e.stopPropagation();
      closeCommentMenu(true);
    }
    return;
  }
  const menu = t.closest("#comments-list .comment-menu");
  if (!menu) return;
  const items: HTMLElement[] = Array.prototype.slice.call(menu.querySelectorAll(".comment-menu-item"));
  const i = items.indexOf(t);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    if (items.length) (items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length] as HTMLElement).focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    e.stopPropagation();
    if (items.length) (items[e.key === "Home" ? 0 : items.length - 1] as HTMLElement).focus();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeCommentMenu(true);
  } else if (e.key === "Tab") {
    closeCommentMenu(false);
  }
}

function commentResolvedNoteHtml(c: CommentRenderRecord) {
  if (!c.resolved || !c.resolvedBy) return "";
  return '<div class="comment-resolved-note"><svg aria-hidden="true"><use href="#i-check-circle"/></svg>Resolved by ' + escapeHtml(c.resolvedBy) +
    (c.resolvedAt ? ' · ' + escapeHtml(formatRelativeTime(c.resolvedAt)) : '') + '</div>';
}

function commentCardHtml(c: CommentRenderRecord, num: number, liveText: string, place: { rowId: string; archived: boolean }) {
  if (c.kind === "conflict") return conflictCardHtml(c);
  const orphaned = !liveText;
  const jumpable = !orphaned && !place.archived;
  const changed = !!liveText && liveText !== c.quotedText;
  const entries = commentEntryHtml(c.author, c.createdAt, c.body, false, bodyControls(c.id, undefined, c.author)) +
    c.replies.map(function (r) { return commentEntryHtml(r.author, r.createdAt, r.body, true, bodyControls(c.id, r.id, r.author)); }).join("");
  return (
    '<div class="comment-card' + (c.resolved ? ' is-resolved' : '') + (jumpable ? ' is-jumpable' : '') +
      '" data-id="' + c.id + '"' + (jumpable ? ' title="Click to jump to this text in the script"' : '') + '>' +
      '<div class="comment-card-head">' +
        '<div class="comment-card-where">' +
          (num ? '<span class="comment-num" role="img" aria-label="Thread ' + num + '">' + num + '</span>' : '') +
          (!jumpable
            ? '<span class="comment-loc">' + commentLocationHtml(place.rowId, c.field, place.archived) + '</span>'
            : '<button type="button" class="jump-link comment-loc" title="Go to these words in the script"><span>' +
                commentLocationHtml(place.rowId, c.field) + '</span><svg aria-hidden="true"><use href="#i-arrow-right"/></svg></button>') +
        '</div>' +
        (orphaned ?
          '<div class="comment-quote orphaned">' +
            (c.quotedText ? '“<span class="comment-quote-words">' + escapeHtml(c.quotedText) + '</span>” ' : '') +
            '<span class="comment-state-tag" title="Text no longer found in the script">No longer in script</span>' +
          '</div>' :
        changed ?
          '<div class="comment-quote changed" title="Originally: “' + escapeHtml(c.quotedText) + '”">' +
            '“<span class="comment-quote-words">' + escapeHtml(liveText) + '</span>” ' +
            '<span class="comment-state-tag" title="Text changed. Originally: “' + escapeHtml(c.quotedText) + '”">Changed</span>' +
          '</div>' :
          '<div class="comment-quote">“<span class="comment-quote-words">' + escapeHtml(c.quotedText) + '</span>”</div>'
        ) +
        commentResolvedNoteHtml(c) +
      '</div>' +
      '<ol class="comment-thread" aria-label="Comments in this thread">' + entries + '</ol>' +
      commentReplyHtml(c) +
      '<div class="comment-actions comment-foot">' +
        '<button type="button" class="btn-outline comment-resolve" data-action="toggle-resolve" data-id="' + c.id + '">' +
          (c.resolved
            ? '<svg aria-hidden="true"><use href="#i-return"/></svg>Unresolve'
            : '<svg class="comment-resolve-tick" aria-hidden="true"><use href="#i-check-circle"/></svg>Resolve') +
        '</button>' +
        '<span class="ev-field comment-assign">' +
          '<svg class="comment-assign-icon" aria-hidden="true"><use href="#i-person"/></svg>' +
          '<select class="comment-assignee-select" id="comment-assignee-' + c.id + '" data-id="' + c.id + '" aria-label="Assign this thread to">' +
            commentAssigneeOptionsHtml(c.assignee) +
          '</select>' +
          '<svg class="ev-chevron" aria-hidden="true"><use href="#i-chevron-down"/></svg>' +
        '</span>' +
        commentMoreHtml(c) +
      '</div>' +
    '</div>'
  );
}

function conflictBodyHtml(c: CommentRenderRecord) {
  if (c.field === "visualImage") {
    const ref = normalizeImageRef(c.imageValue);
    return ref ? (ports as CommentsRuntimePorts).pictures.imgHtml(ref, "comment-img") : "";
  }
  return c.body;
}

const CONFLICT_ICON_SVG =
  '<svg class="conflict-flag-icon" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M10.3 4.3L2.8 17.5a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4M12 17h.01"/>' +
  '</svg>';

function conflictCardHtml(c: CommentRenderRecord) {
  const beat = commentBeat(c, (ports as CommentsRuntimePorts).document.current()?.comments);
  const location = c.field === RECORD_CONFLICT_FIELD && !beat ? conflictRecordPlace(c) : commentLocationHtml(beat || "", c.field);
  return (
    '<div class="comment-card is-conflict' + (c.resolved ? ' is-resolved' : '') + '" data-id="' + c.id + '">' +
      '<div class="comment-card-head">' +
        '<div class="conflict-flag">' + CONFLICT_ICON_SVG + 'Unmerged edit · ' + escapeHtml(c.conflictField || "Field") + '</div>' +
        '<div class="comment-card-where"><span class="comment-loc">' + location + '</span></div>' +
        '<div class="conflict-note">Someone else changed this at the same time. Their version is live; yours is below.</div>' +
        commentResolvedNoteHtml(c) +
      '</div>' +
      '<ol class="comment-thread" aria-label="Your version">' +
        commentEntryHtml(c.author, c.createdAt,
          '<div class="conflict-body">' + (c.emptyValue ? "<em>(you had cleared this)</em>" : conflictBodyHtml(c)) + '</div>', false) +
      '</ol>' +
      '<div class="comment-actions comment-foot">' +
        '<button type="button" class="btn-outline" data-action="restore-conflict" data-id="' + c.id + '"' +
          (nativeComments() && !nativeComments()?.restoresImages && c.field === "visualImage" ? ' disabled' : '') + '>Use my version</button>' +
        '<button type="button" class="btn-outline" data-action="toggle-resolve" data-id="' + c.id + '">' +
          (c.resolved ? "Unresolve" : "Keep theirs") + '</button>' +
        commentMoreHtml(c) +
      '</div>' +
    '</div>'
  );
}

export function restoreConflictValue(commentId: string | null) {
  const doc = (ports as CommentsRuntimePorts).document.current();
  if (!doc) return;
  const ci = findCommentIndex(commentId);
  if (ci === -1) return;
  const c = doc.comments[ci] as CommentRenderRecord;
  const native = nativeComments();
  if (c.field === "title") {
    const title = conflictValueOf(c, (ports as CommentsRuntimePorts).text.sanitizeHtml);
    if (native) {
      if (native.restoresImages) (ports as CommentsRuntimePorts).history.keep("Before using your version of the title");
      native.restore(commentId as string, title, "Restored your version of the title");
      return;
    }
    (ports as CommentsRuntimePorts).history.keep("Before using your version of the title");
    (ports as CommentsRuntimePorts).edits.edit(restoreConflictCommand(commentId as string, title, (ports as CommentsRuntimePorts).edits.stamps));
    (ports as CommentsRuntimePorts).notices.show("Restored your version of the title", "ok");
    return;
  }
  const blocked = conflictBlocked(doc, c, (ports as CommentsRuntimePorts).text.productionReaders, () => (ports as CommentsRuntimePorts).document.read(d => rowIndexOf(d, c.rowId)) === -1);
  if (blocked) { (ports as CommentsRuntimePorts).notices.show(blocked, "warn"); return; }

  const value = conflictValueOf(c, (ports as CommentsRuntimePorts).text.sanitizeHtml);
  const done = "Restored your version of " + (c.conflictField || "the field");
  if (native) {
    if (native.restoresImages) (ports as CommentsRuntimePorts).history.keep("Before using your version of " + (c.conflictField || "a field"));
    native.restore(commentId as string, value, done);
    return;
  }
  (ports as CommentsRuntimePorts).history.keep("Before using your version of " + (c.conflictField || "a field"));
  if ((ports as CommentsRuntimePorts).edits.edit(restoreConflictCommand(commentId as string, value, (ports as CommentsRuntimePorts).edits.stamps))) (ports as CommentsRuntimePorts).notices.show(done, "ok");
  else if (value.kind === "image" && value.name !== undefined) (ports as CommentsRuntimePorts).notices.show(NAMED_PICTURE_GONE, "warn");
}

export function captureReplyDrafts() {
  document.querySelectorAll(".reply-composer").forEach(function (el) {
    const id = el.getAttribute("data-for");
    const body = el.querySelector<HTMLElement>(".cell-editable");
    const name = el.querySelector<HTMLInputElement>(".reply-name-input");
    if (!id) return;
    if (commentLife() && !expandedReplyIds[id]) return;
    replyDrafts[id] = { body: body ? body.innerHTML : "", name: name ? name.value : "" };
  });
}

const COMMENTS_HINT_HTML = '<p class="comments-hint">To start a thread, select words in the script and choose Comment.</p>';

// why: the box itself goes back, not only its text, so its cursor, Undo steps and open link box outlive the redraw
function keepTypingBox(listEl: HTMLElement): (() => void) | null {
  const active = document.activeElement as HTMLElement | null;
  const root = active?.closest<HTMLElement>("#comments-list .reply-composer, #comments-list .comment-body-editor");
  if (!active || !root) return null;
  const selector = root.matches(".reply-composer") ? '.reply-composer[data-for="' + cssAttr(root.dataset.for) + '"]'
    : '.comment-body-editor[data-record="' + cssAttr(root.dataset.record) + '"]';
  const points = readSelection(active, window.getSelection());
  const selection = (ports as CommentsRuntimePorts).selection, link = selection.heldLink();
  const linked = link && root.contains(link.cell) ? { cell: link.cell, from: domToPos(link.cell, link.range.startContainer, link.range.startOffset),
    to: domToPos(link.cell, link.range.endContainer, link.range.endOffset) } : null;
  return () => {
    const drawn = listEl.querySelector(selector);
    if (!drawn) return;
    drawn.replaceWith(root);
    if (linked && linked.from !== null && linked.to !== null) {
      const from = posToDom(linked.cell, linked.from), to = posToDom(linked.cell, linked.to), range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      selection.holdLink(range, linked.cell);
    }
    active.focus({ preventScroll: true });
    if (points) placeSelection(active, window.getSelection(), points);
  };
}

export function renderComments() {
  if (pointer !== null) { paintHeld = true; return; }
  paintHeld = false;
  if (drafts) {
    reviseCommentDrafts();
    if (commentLife()) captureReplyDrafts();
  }
  const doc = (ports as CommentsRuntimePorts).document.current() as CommentsReadDocument | null;
  if (!doc) return;
  if (pendingComment) paintQuote();
  if (bodyEdit && !bodyDraftExists(bodyEdit.record, doc.comments)) bodyEdit = null;
  const listEl = (document.getElementById("comments-list") as HTMLElement);
  if (!listEl) return;
  renderCommentFilterBar();
  let items = doc.comments.filter(function (c) {
    return commentMatchesFilterMode(c, (commentFilter as CommentFilter).mode) && commentMatchesAssigneeFilter(c, (commentFilter as CommentFilter).assignee);
  });
  items = items.slice().sort((ports as CommentsRuntimePorts).sort.current() === "recent" ? commentRecentOrder : commentPositionCompare);
  const unsaved = drafts ? unsavedCommentsHtml(items, doc.comments) : "";
  if (!items.length) {
    listEl.innerHTML = unsaved + '<div class="comments-empty">' + (doc.comments.length ? "No comments match this filter." : "No comments yet.") + '</div>' +
      COMMENTS_HINT_HTML;
    return;
  }
  const a = document.activeElement;
  const focusInMenu = !!(a && a.closest && a.closest("#comments-list .comment-menu"));
  const putBack = keepTypingBox(listEl);
  const nums = commentThreadNumbers();
  const { quotes, place } = commentAnchorQuotes(doc, (ports as CommentsRuntimePorts).text.inertBody);
  const card = function (c: CommentRenderRecord) {
    return commentCardHtml(c, c.resolved ? 0 : nums[c.id] || 0, quotes.get(c.anchorId || c.id)?.join("") ?? "", place(c.anchorId || c.id, c.rowId));
  };
  if ((ports as CommentsRuntimePorts).sort.current() === "by-scene") {
    const current = (ports as CommentsRuntimePorts).document.current();
    const result = groupItemsByScene(current ?? { rows: [] }, items, c => commentBeat(c, current?.comments));
    listEl.innerHTML = unsaved + result.groups.map(({ scene, items: grouped }) =>
      '<section><h3 class="comments-scene-heading">' + escapeHtml("Scene " + scene.letter + (scene.name ? " · " + scene.name : "")) + '</h3>' + grouped.map(card).join("") + '</section>'
    ).join("") + (result.unassigned.length ? '<section><h3 class="comments-scene-heading">No scene</h3>' + result.unassigned.map(card).join("") + '</section>' : '') + COMMENTS_HINT_HTML;
  } else {
    listEl.innerHTML = unsaved + items.map(card).join("") + COMMENTS_HINT_HTML;
  }
  for (const draft of drafts?.held() ?? []) {
    const box = draft.box === "reply-composer" ? listEl.querySelector<HTMLElement>('.reply-composer[data-for="' + safeId(draft.record, "c") + '"] .cell-editable') : null;
    if (box) { box.innerHTML = draft.text; box.setAttribute("data-unsaved", "true"); }
  }
  putBack?.();
  if (commentMenuFor) {
    placeCommentMenu();
    if (focusInMenu) focusCommentMenuItem();
  }
}

export function startComments(nextPorts: CommentStatePorts) {
  ports = nextPorts;
  (ports as CommentsRuntimePorts).sort.choose((ports as CommentsRuntimePorts).preferences.commentsSort());

  const stopPreferenceChanges = nextPorts.changes.onChange(function (change) {
    if (change.name !== "commentsSort") return;
    const mode = nextPorts.preferences.commentsSort();
    if (nextPorts.sort.current() === mode) return;
    nextPorts.sort.choose(mode);
    const select = document.getElementById("comments-sort") as HTMLSelectElement | null;
    if (select) select.value = mode;
    const panel = document.getElementById("comments-panel");
    if (panel && !panel.hidden) { captureReplyDrafts(); renderComments(); }
  });

  commentFilter = (ports as CommentsRuntimePorts).preferences.commentFilter();
  drafts = createTypedDrafts(COMMENT_BOXES, goneComment);

  listen(document, "mousedown", onCommentMenuMouseDown, true);
  listen(document, "keydown", onCommentMenuKeydown, true);
  listen(document, "input", onTypedComment);
  initTaggingHelp();
  let active = true;
  return { dispose: function () {
    if (!active) return;
    active = false;
    stopPreferenceChanges();
    commentDisposers.splice(0).reverse().forEach(function (off) { off(); });
    if (taggingHelpCoverFrame) cancelAnimationFrame(taggingHelpCoverFrame);
    taggingHelpCoverFrame = 0;
    taggingHelpReturn = null;
    resetCommentBindings();
    commentFilter = undefined;
    drafts = null;
    ports = null;
  } };
}
