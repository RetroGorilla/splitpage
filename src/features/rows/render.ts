import type { RowsRenderPorts } from "./render-ports.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { ChangeSet, SessionChange } from "../../application/session/change-set.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import type { ShotRowEntry, ShotStrip } from "../../application/shot-hiding.ts";
import type { ViewFlagChange } from "../../application/preferences/view-flags.ts";
import type { Slot, VideoLink } from "../../core/document/gallery.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { isOtherFileLink, rowSlots, videoLinkKey } from "../../core/document/gallery.ts";
import { linkInputHref, replaceKeepingLinkBox, showLinkPopover } from "../common/link-popover.ts";
import { closeOnDemand } from "../common/on-demand.ts";
import { editableCellHtml } from "../common/editable-cell.ts";
import { showStored } from "../common/open-boxes.ts";
import { armDeleteButton, disarmDeleteButton } from "./delete-button.ts";
import { hasSetLength } from "../../core/document/timing.ts";
import type { LengthHolder } from "../../core/document/timing.ts";
import { ROW_STATUSES, rowStatus } from "../../core/production/looks.ts";
import { hiddenShotStripHtml } from "./hide-shot.ts";
import { sceneHeaderHtml, sceneRowEntries } from "./scene-rows.ts";
import { sceneGroups } from "../../core/document/scenes.ts";
import { videoLinkLabel } from "../../core/document/gallery.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { writerCaretBeat, writerFocusTarget } from "../common/writer-focus.ts";
import { safeHref } from "../../core/document/text-policy.ts";
import { cssAttr } from "../common/dom.ts";
import { localFileLabel, LOCAL_FILE_BROWSER_GUIDANCE, slotPoster } from "../common/gallery.ts";
import { rowMotionKey, withRowMotion } from "./row-motion.ts";
import { formatEditAge } from "../common/comment-time.ts";
import { formatTimestampAbsolute } from "../../../shared/clock.ts";
import { idMap } from "../../core/document/id-map.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { estimatedSeconds, formatDuration, formatTimecode, rowSeconds } from "../../core/production/timing.ts";
import { cueShortcut } from "../../core/text/cues.ts";
import { autoLinkBefore, endsWithTypedUrl } from "../../core/text/links.ts";
import { directionRangeAt, directionShortcut, directionToggleRange, toggleDirection } from "../../core/text/directions.ts";
import {
  breakLine, breakDraftLine,
  clamp,
  insertText,
  insideDirection,
  markThroughout,
  setMark,
  toggleMark,
  typingMarks
} from "../../core/text/edits.ts";
import { cellLength, projection } from "../../core/text/runs.ts";
import { domKeys } from "../common/cell-dom.ts";
import { caretOutOfLinkEnd } from "../common/caret.ts";
import { cellSelection, placeEditorSelection, rememberCellSelection } from "../common/cell-selection.ts";
import { formatVideoLength } from "../../../shared/text.ts";

type Ports = RowsRenderPorts;
type Row = DocumentView["rows"][number];
type TextField = "visualText" | "audioText";
type PatchedPart = "gutter" | TextField | "media";
type FormatMark = "b" | "i" | "u" | "s" | "hl";
type DraftMedia = ReturnType<Ports["draft"]["model"]>["media"];
type ModelEdit = (cell: Run[], sel: CellRange | null, media?: DraftMedia) => { cell: Run[]; sel?: CellRange } | null;

interface RowParts {
  readonly cls: string;
  readonly gutter: ReturnType<typeof gutterParts>;
  readonly media: string;
  visualText: string;
  audioText: string;
}

interface SignedRow extends Element {
  __splitpageRowSig?: RowParts;
  __splitpageSceneSig?: string;
}

interface RowPatch {
  readonly p: RowParts;
  readonly renumber: (() => void) | null;
  readonly parts: { readonly key: PatchedPart; readonly el: Element; readonly fresh: Element }[];
}

interface RowsStep {
  readonly node: Element;
  readonly patch?: RowPatch;
  readonly scene?: { readonly fresh: SignedRow; readonly name: string };
  readonly added?: true;
}

type RowsPlan = { readonly empty: true } | { readonly empty?: undefined; readonly steps: RowsStep[]; readonly drop: Element[] };

interface RenderFocus {
  cell: HTMLElement | null;
  id: string | null;
  field: string | null;
  rowEl: Element | null;
  sel: { sc: Node; so: number; ec: Node; eo: number } | null;
}

interface StalePlace {
  readonly id?: string;
  readonly row?: string | null;
  readonly field?: string | null;
}

interface RedrawToast extends HTMLElement {
  dismiss: () => void;
}

type PendingMarks = { cell: Element; pos: number; marks: Partial<Record<FormatMark, boolean>> };

type ScreenChange = Pick<SessionChange, "kind" | "changes">;

type PaintKind = "row" | "rows" | "screen" | "tags";

interface RenderCounts {
  render: number;
  rowsPainted: number;
  cellsPainted: number;
  productionDerived: number;
  idleFlushes: number;
}

interface RenderTest {
  rowMediaHtml: typeof rowMediaHtml;
  render: () => void;
  counts: () => RenderCounts | null;
  reset: () => void;
}

interface ScreenListeners {
  readonly session: (change: ScreenChange) => void;
  readonly stamped: (changes: ChangeSet) => void;
  readonly refresh: (jobs: ReadonlySet<string>) => void;
  readonly hiding: () => void;
  readonly preference: (name: string) => void;
  readonly location: () => void;
  readonly flag: (change: ViewFlagChange) => void;
}

interface RenderState {
  redrawToast: RedrawToast | null;
  screenStale: boolean;
  staleFocus: StalePlace | null;
  pendingMarks: PendingMarks | null;
  partTemplate: HTMLTemplateElement | null;
  paintBroke: boolean;
  heldTitle: string | null;
  screen: { drawn: boolean; edit: boolean };
  renderCalls: number;
  rowsPainted: number;
  cellsPainted: number;
}

let ports: Ports;
let state = freshState();

function freshState(): RenderState {
  return {
    redrawToast: null,
    screenStale: false,
    staleFocus: null,
    pendingMarks: null,
    partTemplate: null,
    paintBroke: false,
    heldTitle: null,
    screen: { drawn: false, edit: true },
    renderCalls: 0,
    rowsPainted: 0,
    cellsPainted: 0
  };
}
let activeRender: object | null = null;

const FIELD_PLACEHOLDERS: Record<TextField, string> = {
  visualText: "Describe what is on screen…",
  audioText: "Write what gets said…"
};

function rowFieldHtml(row: Row, field: TextField): string {
  return editableCellHtml({
    rowId: row.id,
    field: field,
    value: row[field],
    readOnly: !state.screen.edit,
    placeholder: FIELD_PLACEHOLDERS[field],
    toolbar: field === "audioText" ? "scriptAudio" : "script"
  });
}

const STATUS_CHECK_SVG =
  '<svg class="status-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function gutterParts(row: Row) {
  const st = (rowStatus(row.status) || ROW_STATUSES[0]) as NonNullable<ReturnType<typeof rowStatus>>;
  const beat = ports.document.numbering().beats[row.id];
  const num = beat?.full ?? "";
  const meta = (row.updatedBy
    ? '<div class="row-meta" title="' + escapeHtml(rowMetaTitle(row.updatedBy, row.updatedAt)) + '">' +
        '<span class="row-meta-who"><span class="person-dot" style="--person:' + ports.personColors.personColor(row.updatedBy) +
          '" aria-hidden="true"></span>' + escapeHtml(formatEditAge(row.updatedAt, ports.preferences().clock())) + '</span></div>'
    : '');
  return { st, num, short: beat ? beat.scene.letter + beat.number : "", meta };
}

function rowGutterHtml(row: Row, { st, num, short, meta }: RowParts["gutter"]): string {
  const lamp ='<span class="status-dot ' + st.cls + '" aria-hidden="true">' +
    (st.id === "shot" ? STATUS_CHECK_SVG : '') + '</span><span class="status-word">' + escapeHtml(st.label) + '</span>';
  const head = '<div class="row-head" data-action="drag-grip" data-id="' + row.id + '" title="Drag to reorder">' +
        '<span class="row-num">' + short + '</span><span class="row-start"></span>' +
      '</div>';
  const controls = '<button class="status-btn" type="button" data-action="cycle-status" data-id="' + row.id +
        '" title="' + escapeHtml(st.label) + ' — click to change" aria-label="Beat ' + num + ' status: ' +
        escapeHtml(st.label) + '. Change status">' + lamp + '</button>' +
      '<div class="row-tools">' +
        '<span class="row-grip" data-action="drag-grip" data-id="' + row.id + '" title="Drag to move this beat" aria-hidden="true">' +
          '<svg aria-hidden="true"><use href="#i-grip"/></svg></span>' +
        '<div class="row-menu-wrap">' +
          '<button class="row-more" type="button" data-action="row-menu" data-id="' + row.id +
            '" aria-haspopup="menu" aria-expanded="false" aria-label="Beat ' + num + ' actions" title="Move, insert or delete this beat">' +
            '<svg aria-hidden="true"><use href="#i-more"/></svg></button>' +
          '<div class="row-menu" role="menu" aria-label="Beat ' + num + '" hidden></div>' +
        '</div>' +
      '</div>';
  return (
    '<div class="gutter">' +
      head +
      '<div class="row-controls">' + controls + '</div>' +
      meta +
    '</div>'
  );
}

function rowMetaTitle(who: unknown, at: unknown) {
  const when = formatTimestampAbsolute(at, ports.preferences().clock());
  return "Edited by " + String(who) + (when ? " on " + when : "");
}

export function paintRowTimes() {
  const rowsEl = document.getElementById("rows");
  const doc = ports.document.current();
  if (!rowsEl || !doc) return;
  const byId = idMap<Element>();
  for (let c = rowsEl.firstElementChild; c; c = c.nextElementSibling) {
    if (c.classList.contains("row")) byId[c.getAttribute("data-id") as string] = c;
  }
  const seconds = doc.rows.map(row => rowSeconds(row, doc, ports.text.productionReaders));
  let t = 0;
  doc.rows.forEach(function (row, i) {
    const secs = seconds[i] as number;
    const el = byId[row.id];
    if (el) {
      setTextIfChanged(el.querySelector(".row-start"), formatTimecode(t));
      paintReadTime(el.querySelector<HTMLElement>(".row-read"), row, secs, doc);
    }
    t += secs;
  });
  if (Array.isArray(doc.sections) && doc.sections.length) {
    const totals = new Map<string | null, string>();
    for (const group of sceneGroups(doc)) {
      let total = 0;
      for (let i = group.start; i < group.end; i++) total += seconds[i] as number;
      totals.set(group.scene.id, formatDuration(total));
    }
    document.querySelectorAll("[data-section-total]").forEach(function (el) {
      const total = totals.get(el.getAttribute("data-section-total"));
      if (total !== undefined) setTextIfChanged(el, total);
    });
  }
}

function paintReadTime(btn: HTMLElement | null, row: Row, secs: number, doc: DocumentView): void {
  if (!btn) return;
  const set = hasSetLength(row as LengthHolder);
  const est = set ? estimatedSeconds(row, doc, ports.text.productionReaders) : secs;
  const over = set && Math.round(est) > Math.round(secs);
  setTextIfChanged(btn, set || secs >= 0.5 ? formatDuration(secs) : "");
  btn.classList.toggle("is-set", set);
  btn.classList.toggle("is-over", over);
  const title = set
    ? "Set by hand · estimate " + formatDuration(est) +
      (over ? " — the Audio now reads longer than this" : "") +
      ". Click to change; clear it to use the estimate"
    : "Estimated read time — click to set this beat’s length";
  if (btn.title !== title) btn.title = title;
}

function setTextIfChanged(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

const GALLERY_CELL_MAX = 4;
const GALLERY_CAPTION_MAX = 3;

export function gallerySlotPictureHtml(slot: Slot): string {
  if (slot.ref) return ports.pictures.imgHtml(slot.ref);
  if (slot.dataUrl) return '<img src="' + escapeHtml(slot.dataUrl) + '" alt="">';
  return '<span class="scene-gallery-placeholder" aria-hidden="true"></span>';
}

export function galleryBadgeHtml(big: boolean): string {
  return '<span class="scene-gallery-play' + (big ? ' is-big' : '') + '" aria-hidden="true"></span>';
}

function galleryTileHtml(row: Row, slots: readonly Slot[], i: number, kind: "cover" | "small" | "more"): string {
  const slot = slots[i] as Slot;
  const poster = slotPoster(slot);
  const n = slots.length;
  const inner = gallerySlotPictureHtml(slot);
  if (kind === "more") {
    const rest = n - (GALLERY_CELL_MAX - 1);
    return '<button type="button" class="scene-gallery-tile is-more" data-action="gallery-open" data-id="' + row.id +
      '" data-slot="' + i + '" aria-label="Show all ' + n + ' pictures and videos">' + inner +
      (poster ? galleryBadgeHtml(false) : '') + '<span class="scene-gallery-more-count">+' + rest + '</span></button>';
  }
  const what = (poster ? "Video " : "Picture ") + (i + 1) + " of " + n +
    (poster ? ": " + videoLinkLabel(poster) : slot.name ? ": " + slot.name : "");
  const cover = kind === "cover";
  const length = cover && poster ? formatVideoLength(poster.duration) : "";
  return '<button type="button" class="scene-gallery-tile' + (cover ? ' is-cover' : '') + (poster ? ' is-video' : '') +
    '" data-action="gallery-open" data-id="' + row.id + '" data-slot="' + i + '" aria-label="' + escapeHtml(what) + '">' +
    inner + (poster ? galleryBadgeHtml(cover) : '') +
    (length ? '<span class="scene-gallery-length">' + length + '</span>' : '') + '</button>';
}

function galleryLinkHtml(row: Row, slotIdx: number, l: VideoLink): string {
  const key = escapeHtml(videoLinkKey(l));
  const label = escapeHtml(videoLinkLabel(l));
  const full = escapeHtml(l.href ? l.href : l.name);
  const remove = '<button type="button" class="scene-gallery-link-remove" data-action="gallery-link-remove" data-id="' + row.id +
    '" data-slot="' + slotIdx + '" data-key="' + key + '" title="Take this link off" aria-label="Take ' + label + ' off">×</button>';
  if (!l.href && ports.sharedMedia.active()) {
    const file = escapeHtml(localFileLabel(l));
    const content = ports.sharedMedia.desktop()
      ? '<button type="button" class="scene-gallery-link is-file" data-action="gallery-link" data-id="' + row.id +
        '" data-slot="' + slotIdx + '" data-key="' + key + '" title="Locate or open this file">' + file + '</button>'
      : '<span>' + file + LOCAL_FILE_BROWSER_GUIDANCE + '</span>';
    return '<div class="scene-gallery-line is-local-file">' + content + remove + '</div>';
  }
  const attrs = ' data-action="gallery-link" data-id="' + row.id + '" data-slot="' + slotIdx + '" data-key="' + key + '" title="' + full + '"';
  const href = l.href ? safeHref(l.href) : null;
  const link = href
    ? '<a class="scene-gallery-link" href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer"' + attrs + '>' + label + '</a>'
    : '<button type="button" class="scene-gallery-link is-file"' + attrs + '>' + label + '</button>';
  const icon = isOtherFileLink(l) ? '<svg class="scene-gallery-file-icon" aria-hidden="true"><use href="#i-file"/></svg>' : '';
  return '<div class="scene-gallery-line"><span class="scene-gallery-host">' + icon + escapeHtml(ports.video.hostLabel(l)) + '</span>' + link + remove + '</div>';
}

export function galleryVideoLinks(slots: readonly Slot[]): { slot: number; link: VideoLink }[] {
  const out: { slot: number; link: VideoLink }[] = [];
  slots.forEach(function (s, i) { s.links.forEach(function (l) { out.push({ slot: i, link: l }); }); });
  return out;
}

function galleryCaptionHtml(row: Row, slots: readonly Slot[]): string {
  const videos = galleryVideoLinks(slots);
  let caption = videos.slice(0, GALLERY_CAPTION_MAX).map(function (v) { return galleryLinkHtml(row, v.slot, v.link); }).join("");
  if (videos.length > GALLERY_CAPTION_MAX) {
    const rest = videos.slice(GALLERY_CAPTION_MAX);
    const noun = rest.some(function (v) { return isOtherFileLink(v.link); }) ? ' more link' : ' more video';
    caption += '<button type="button" class="scene-gallery-more-videos" data-action="gallery-open-videos" data-id="' + row.id + '">+' +
      rest.length + noun + (rest.length === 1 ? '' : 's') + '</button>';
  }
  return caption ? '<div class="scene-gallery-caption">' + caption + '</div>' : '';
}

function rowGalleryHtml(row: Row, slots: readonly Slot[]): string {
  const n = slots.length;
  let tiles = galleryTileHtml(row, slots, 0, "cover");
  for (let i = 1; i < Math.min(n, GALLERY_CELL_MAX); i++) {
    tiles += galleryTileHtml(row, slots, i, n > GALLERY_CELL_MAX && i === GALLERY_CELL_MAX - 1 ? "more" : "small");
  }
  const single = n === 1;
  return '<div class="image-thumb-wrap scene-gallery ' + (single ? 'is-single' : 'is-mosaic') + '" data-id="' + row.id + '" data-count="' + n + '">' +
      tiles +
      '<div class="image-thumb-actions">' +
        '<button type="button" data-action="image-add-more" data-id="' + row.id + '" title="Attach another picture or file to this beat">Add</button>' +
        (single
          ? '<button type="button" data-action="image-replace" data-id="' + row.id + '" data-slot="0">Replace</button>' +
            '<button type="button" data-action="image-remove" data-id="' + row.id + '" data-slot="0">Remove</button>'
          : '') +
      '</div>' +
    '</div>' +
    galleryCaptionHtml(row, slots);
}

function rowMediaHtml(row: Row): string {
  let imageBlock: string;
  const all = rowSlots(row);
  const linksOnly = all.length === 1 && !(all[0] as Slot).ref && !(all[0] as Slot).dataUrl && !slotPoster(all[0] as Slot);
  const slots = linksOnly ? [] : all;
  const img = slots.length ? slots[0] : null;
  if (img) {
    imageBlock = rowGalleryHtml(row, slots);
  } else {
    imageBlock =
      '<button type="button" class="image-clip" data-action="image-add" data-id="' + row.id +
        '" title="Attach a picture or file — or drag one anywhere onto this beat’s visual column">' +
        '<svg class="clip-icon" aria-hidden="true"><use href="#i-file-plus"/></svg>Attach</button>' +
      (linksOnly ? galleryCaptionHtml(row, all) : '');
  }
  return '<div class="visual-media' + (img ? '' : ' is-empty') + '" data-id="' +
    row.id + '">' + imageBlock + '</div>';
}

function rowParts(row: Row): RowParts {
  return {
    cls: "row" + (row.status === "shot" ? " is-shot" : ""),
    gutter: gutterParts(row),
    media: rowMediaHtml(row),
    visualText: rowFieldHtml(row, "visualText"),
    audioText: rowFieldHtml(row, "audioText")
  };
}

function rowHtmlFromParts(row: Row, p: RowParts): string {
  return (
    '<div class="' + p.cls + '" data-id="' + row.id + '">' +
      rowGutterHtml(row, p.gutter) +
      '<div class="cell visual-cell">' + p.visualText + p.media + '</div>' +
      '<div class="cell audio-cell">' + p.audioText + '</div>' +
      '<div class="row-rail"><button type="button" class="row-read" data-id="' + row.id + '"></button></div>' +
    '</div>'
  );
}

const ROW_SIG = "__splitpageRowSig";
const PATCHED_PARTS: readonly PatchedPart[] = ["gutter", "media", "visualText", "audioText"];

function childWithClass(el: Element | null, cls: string): Element | null {
  if (!el) return null;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.classList.contains(cls)) return c;
  }
  return null;
}

function rowPartEl(rowEl: Element, part: PatchedPart): Element | null {
  if (part === "gutter") return childWithClass(rowEl, "gutter");
  if (part === "media") return childWithClass(childWithClass(rowEl, "visual-cell"), "visual-media");
  if (part === "visualText") return childWithClass(childWithClass(rowEl, "visual-cell"), "field-wrap");
  return childWithClass(childWithClass(rowEl, "audio-cell"), "field-wrap");
}

function nodeFromHtml(html: string): Element {
  if (!state.partTemplate) state.partTemplate = document.createElement("template");
  state.partTemplate.innerHTML = html;
  return state.partTemplate.content.firstElementChild as Element;
}

function newRowEl(row: Row): SignedRow {
  const p = rowParts(row);
  const el: SignedRow = nodeFromHtml(rowHtmlFromParts(row, p));
  el[ROW_SIG] = p;
  el.querySelectorAll(".cell-editable").forEach(cell => { ensureCaretSpots(cell); });
  return el;
}

function resetRowShell(rowEl: Element, cls: string): void {
  if (rowEl.classList.contains("is-setting-length") && rowEl.querySelector(".row-read-input")) cls += " is-setting-length";
  if (rowEl.className !== cls) rowEl.className = cls;
  for (let i = rowEl.attributes.length - 1; i >= 0; i--) {
    const name = (rowEl.attributes[i] as Attr).name;
    if (name !== "class" && name !== "data-id") rowEl.removeAttribute(name);
  }
  const vc = childWithClass(rowEl, "visual-cell");
  if (vc && vc.className !== "cell visual-cell") vc.className = "cell visual-cell";
  const ac = childWithClass(rowEl, "audio-cell");
  if (ac && ac.className !== "cell audio-cell") ac.className = "cell audio-cell";
}

function planRowPatch(rowEl: SignedRow, row: Row): RowPatch | null {
  const sig = rowEl[ROW_SIG];
  if (!sig) return null;
  const p = rowParts(row);
  let renumber: RowPatch["renumber"] = null;
  const parts: RowPatch["parts"][number][] = [];
  for (let i = 0; i < PATCHED_PARTS.length; i++) {
    const k = PATCHED_PARTS[i] as PatchedPart;
    if (k === "gutter" && sig.gutter.st === p.gutter.st && sig.gutter.meta === p.gutter.meta) {
      if (sig.gutter.num === p.gutter.num && sig.gutter.short === p.gutter.short) continue;
      const gutter = childWithClass(rowEl, "gutter");
      const label = gutter?.querySelector(".row-num");
      const status = gutter?.querySelector(".status-btn");
      const more = gutter?.querySelector(".row-more");
      const menu = gutter?.querySelector(".row-menu");
      // why: rendering resets the row's open-menu styling, so an open menu must close through a full replacement.
      if (label && status && more && menu?.hasAttribute("hidden")) {
        const { short, num, st } = p.gutter;
        renumber = () => {
          setTextIfChanged(label, short);
          status.setAttribute("aria-label", "Beat " + num + " status: " + st.label + ". Change status");
          more.setAttribute("aria-label", "Beat " + num + " actions");
          menu.setAttribute("aria-label", "Beat " + num);
        };
        continue;
      }
    }
    if (sig[k] === p[k]) continue;
    const old = rowPartEl(rowEl, k);
    if (!old) return null;
    const fresh = nodeFromHtml(k === "gutter" ? rowGutterHtml(row, p.gutter) : p[k]);
    if (k === "visualText" || k === "audioText") ensureCaretSpots(fresh.querySelector(".cell-editable"));
    parts.push({ key: k, el: old, fresh: fresh });
  }
  return { p, parts, renumber };
}

function commitRowPatch(rowEl: SignedRow, patch: RowPatch): boolean {
  resetRowShell(rowEl, patch.p.cls);
  patch.renumber?.();
  patch.parts.forEach(function (part) {
    const active = document.activeElement;
    const action = active && active !== part.el && part.el.contains(active) &&
      active.getAttribute && active.getAttribute("data-action");
    replaceKeepingLinkBox(part.el, part.fresh);
    if (part.key === "visualText" || part.key === "audioText") {
      state.cellsPainted++;
    } else if (action && !ports.view().writerOpen()) {
      const target = '[data-action="' + cssAttr(action) + '"]';
      const slot = active?.getAttribute("data-slot");
      const sameSlot = slot && part.fresh.querySelector(target + '[data-slot="' + cssAttr(slot) + '"]');
      const again = sameSlot || part.fresh.querySelector(target);
      if (again) (again as HTMLElement).focus({ preventScroll: true });
    }
  });
  rowEl[ROW_SIG] = patch.p;
  const touched = !!patch.renumber || patch.parts.length > 0;
  if (touched) state.rowsPainted++;
  return touched;
}

export function renderRow(rowId: string | null): boolean {
  return ports.editing.paint().whilePainting(function () { return paintOneRow(rowId, null); });
}

function paintOneRow(rowId: string | null, peer: ChangeSet | null): boolean {
  const doc = ports.document.current();
  if (!doc) return false;
  const idx = ports.document.read(function (held) { return rowIndexOf(held, rowId); });
  const rowsEl = document.getElementById("rows");
  if (idx === -1 || !rowsEl) return false;
  const rowEl = rowsEl.querySelector(':scope > .row[data-id="' + cssAttr(rowId) + '"]');
  if (!rowEl) return false;
  const shown = doc.rows[idx] as Row;
  const patch = planRowPatch(rowEl, shown);
  const whole = patch ? null : newRowEl(shown);
  const active = document.activeElement;
  const heldCell = active && active.classList && active.classList.contains("cell-editable") && rowEl.contains(active) &&
    rememberCellSelection(ports.editing.selection(), active) ? active : null;
  let touched = true;
  if (patch) touched = commitRowPatch(rowEl, patch);
  else {
    rowsEl.replaceChild(whole as SignedRow, rowEl);
    state.rowsPainted++;
    state.cellsPainted += 2;
  }
  if (heldCell && !heldCell.isConnected) placeEditorSelection(ports.editing.selection(), rowsEl);
  if (touched && rowId !== null && ports.deletes().armedId("row") === rowId) followArmedRow(rowsEl, peer);
  if (touched) {
    paintRowTimes();
    announcePainted("row");
  }
  return true;
}

export function noteFieldPainted(cellEl: Element, field: string, row: Row): void {
  const rowEl: SignedRow | null = cellEl.closest(".row");
  const sig = rowEl ? rowEl[ROW_SIG] : undefined;
  if (!rowEl || !sig || !rowEl.parentNode || (rowEl.parentNode as Element).id !== "rows") return;
  if (rowEl.getAttribute("data-id") !== row.id) return;
  sig[field as TextField] = rowFieldHtml(row, field as TextField);
}

export function invalidateRowPaint(cellEl: Element): void {
  const rowEl: SignedRow | null = cellEl.closest(".row");
  if (rowEl) delete rowEl.__splitpageRowSig;
}

export function paintedFromRow(cellEl: Element, field: string, row: Row): boolean {
  const rowEl: SignedRow | null = cellEl.closest(".row");
  const sig = rowEl ? rowEl[ROW_SIG] : undefined;
  return !!rowEl && !!sig && rowEl.getAttribute("data-id") === row.id && sig[field as TextField] === rowFieldHtml(row, field as TextField);
}

function markLongestIncreasing(positions: readonly number[], from: number, to: number, lo: number, hi: number, keep: boolean[]): void {
  const tails: number[] = [], tailAt: number[] = [], prev: Record<number, number> = {};
  for (let i = from; i < to; i++) {
    const p = positions[i] as number;
    if (p < 0 || p <= lo || p >= hi) continue;
    let a = 0, b = tails.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if ((tails[m] as number) < p) a = m + 1; else b = m;
    }
    prev[i] = a > 0 ? tailAt[a - 1] as number : -1;
    tails[a] = p;
    tailAt[a] = i;
  }
  let k = tails.length ? tailAt[tails.length - 1] as number : -1;
  while (k !== -1) { keep[k] = true; k = prev[k] as number; }
}

const EMPTY_ROWS_HTML =
  '<div class="empty-state">' +
    '<div>No rows yet. Each row pairs what is on screen with what gets said.</div>' +
    '<button class="btn btn-accent" type="button" data-action="add-row">+ Add your first row</button>' +
  '</div>';

function planRows(rowsEl: Element, doc: DocumentView): RowsPlan {
  if (!doc.rows.length) return { empty: true };
  const existing = new Map<string, SignedRow>();
  const naming = new Map<string, Element>();
  const drop: Element[] = [];
  Array.prototype.slice.call(rowsEl.children).forEach(function (el: SignedRow) {
    const key: string | null = rowMotionKey(el);
    const reusable = key && !existing.has(key) && (el[ROW_SIG] || key.indexOf("strip:") === 0 || key.indexOf("section:") === 0);
    const beat = el.classList.contains("section-rename") ? el.nextElementSibling : null;
    if (reusable) existing.set(key as string, el);
    else if (beat && beat.classList.contains("row")) naming.set(beat.getAttribute("data-id") as string, el);
    else drop.push(el);
  });

  function planBeat(item: ShotRowEntry<Row> | ShotStrip): RowsStep {
    const strip = (item as Partial<ShotStrip>).strip;
    const entry = item as ShotRowEntry<Row>;
    const key = strip ? "strip:" + strip.join(",") : "row:" + entry.row.id;
    const el = existing.get(key);
    if (el) {
      existing.delete(key);
      if (strip) return { node: el };
      const patch = planRowPatch(el, entry.row);
      if (patch) return { node: el, patch: patch };
      drop.push(el);
    }
    if (strip) return { node: nodeFromHtml(hiddenShotStripHtml(strip)) };
    return { node: newRowEl(entry.row), added: true };
  }
  const steps: RowsStep[] = [];
  sceneRowEntries(doc, ports.hiding(), { folded: id => ports.scenes().folded(id) }, ports.document.numbering()).forEach(function (item) {
    if (!("scene" in item)) {
      const named = "row" in item ? naming.get(item.row.id) : undefined;
      if (named) {
        naming.delete((item as ShotRowEntry<Row>).row.id);
        steps.push({ node: named });
      }
      steps.push(planBeat(item));
      return;
    }
    const key = "section:" + item.scene.id;
    const html = sceneHeaderHtml(item, !ports.edits.allowed());
    const old = existing.get(key);
    existing.delete(key);
    if (old?.__splitpageSceneSig === html) { steps.push({ node: old }); return; }
    const node = nodeFromHtml(html) as SignedRow;
    node.__splitpageSceneSig = html;
    if (old?.querySelector(".section-rename:not([inert])")) {
      steps.push({ node: old, scene: { fresh: node, name: item.scene.name } });
      return;
    }
    if (old) drop.push(old);
    steps.push({ node });
  });
  existing.forEach(function (el) { drop.push(el); });
  naming.forEach(function (el) { drop.push(el); });
  return { steps: steps, drop: drop };
}

function patchSceneHeader(node: SignedRow, fresh: SignedRow, name: string): void {
  const form = node.querySelector<HTMLFormElement>(".section-rename");
  const heading = form?.parentElement;
  const nextHeading = fresh.querySelector('[role="heading"]');
  if (!form || !heading || !nextHeading) return;
  for (const child of [...heading.childNodes]) if (child !== form) child.remove();
  form.before(...nextHeading.childNodes);
  for (const child of [...node.children]) if (child !== heading) child.remove();
  const after: Element[] = [];
  for (const child of [...fresh.children]) {
    if (child === nextHeading) break;
    heading.before(child);
  }
  for (let child = nextHeading.nextElementSibling; child; child = child.nextElementSibling) after.push(child);
  heading.after(...after);
  const input = form.querySelector("input");
  if (input) showStored(input, name);
  node.__splitpageSceneSig = fresh.__splitpageSceneSig as string;
}

function commitRows(rowsEl: Element, plan: RowsPlan, pinned: Element | null | undefined): void {
  if (plan.empty) {
    rowsEl.innerHTML = EMPTY_ROWS_HTML;
    return;
  }
  plan.drop.forEach(function (el) { if (el.parentNode === rowsEl) rowsEl.removeChild(el); });
  const nodes = plan.steps.map(function (step) {
    if (step.patch) commitRowPatch(step.node as SignedRow, step.patch);
    if (step.scene) patchSceneHeader(step.node, step.scene.fresh, step.scene.name);
    if (step.added) {
      state.rowsPainted++;
      state.cellsPainted += 2;
    }
    return step.node;
  });

  const at = new Map<Element, number>();
  for (let c = 0; c < rowsEl.children.length; c++) at.set(rowsEl.children[c] as Element, c);
  const positions = nodes.map(function (n) { return at.has(n) ? at.get(n) as number : -1; });
  const keep: boolean[] = [];
  const pin = pinned ? nodes.indexOf(pinned) : -1;
  const pinAt = pin !== -1 ? positions[pin] as number : -1;
  if (pin !== -1 && pinAt >= 0) {
    markLongestIncreasing(positions, 0, pin, -1, pinAt, keep);
    keep[pin] = true;
    markLongestIncreasing(positions, pin + 1, nodes.length, pinAt, Infinity, keep);
  } else {
    markLongestIncreasing(positions, 0, nodes.length, -1, Infinity, keep);
  }
  let next: Element | null = null;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i] as Element;
    if (!keep[i]) rowsEl.insertBefore(node, next);
    next = node;
  }

  let inOrder = rowsEl.children.length === nodes.length;
  for (let j = 0; inOrder && j < nodes.length; j++) inOrder = rowsEl.children[j] === nodes[j];
  if (!inOrder) nodes.forEach(function (n) { rowsEl.appendChild(n); });

  rowsEl.querySelectorAll(".cell-editable").forEach(cell => { ensureCaretSpots(cell); });
}

function captureRenderFocus(rowsEl: Element | null): RenderFocus | null {
  const active = document.activeElement;
  if (!active || !active.classList || !rowsEl || !rowsEl.contains(active)) return null;
  const out: RenderFocus = { cell: null, id: null, field: null, rowEl: null, sel: null };
  if (active.classList.contains("cell-editable")) {
    out.cell = active as HTMLElement;
    out.id = active.getAttribute("data-id");
    out.field = active.getAttribute("data-field");
  }
  const rowEl = active.closest(".row");
  if (rowEl && rowEl.parentNode === rowsEl) out.rowEl = rowEl;
  const sel = window.getSelection();
  if (out.cell && sel && sel.rangeCount) {
    const r = sel.getRangeAt(0);
    if (active.contains(r.startContainer) && active.contains(r.endContainer)) {
      out.sel = { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset };
    }
  }
  return (out.cell || out.rowEl) ? out : null;
}

function restoreRenderFocus(rowsEl: Element, f: RenderFocus | null, peer: ChangeSet | null): void {
  if (!f || !f.cell) return;
  if (f.rowEl && rowsEl.contains(f.cell)) {
    if (document.activeElement === f.cell) return;
    f.cell.focus({ preventScroll: true });
    if (f.sel && f.cell.contains(f.sel.sc) && f.cell.contains(f.sel.ec)) {
      try {
        const keepRange = document.createRange();
        keepRange.setStart(f.sel.sc, f.sel.so);
        keepRange.setEnd(f.sel.ec, f.sel.eo);
        const keepSel = window.getSelection() as Selection;
        keepSel.removeAllRanges();
        keepSel.addRange(keepRange);
      } catch (e) {}
    }
    return;
  }
  const fresh = placeEditorSelection(ports.editing.selection(), rowsEl);
  const pending = state.pendingMarks;
  if (!peer || !fresh || pending?.cell !== f.cell || fresh.dataset.id !== f.id || fresh.dataset.field !== f.field) return;
  const sel = cellSelection(fresh);
  if (!sel || sel.from !== sel.to) return;
  const before = domKeys(f.cell), after = domKeys(fresh);
  // why: a peer can shift the caret without changing the gap where the shortcut was pressed.
  if (before[pending.pos - 1] !== after[sel.from - 1] || before[pending.pos] !== after[sel.from]) return;
  pending.cell = fresh;
  pending.pos = sel.from;
}

function resetTransientUiState(keep: boolean): void {
  if (!keep) {
    ports.deletes().disarm("row");
    document.querySelectorAll("#rows .gutter-btn.danger.armed").forEach(disarmDeleteButton);
    ports.deletes().disarm("comment");
    ports.deletes().disarm("tag");
    ports.tagPanel.setTagAddingPerson(null);
  }
}

function followArmedRow(rowsEl: Element, peer: ChangeSet | null): void {
  const deletes = ports.deletes();
  const armed = deletes.armedId("row");
  if (armed === null) return;
  const row = rowsEl.querySelector(':scope > .row[data-id="' + cssAttr(armed) + '"]');
  const textTouched = !!peer && (peer.whole || peer.cells.some(function (cell) { return cell.rowId === armed && TEXT_FIELDS[cell.field as string]; }));
  if (row && peer && !textTouched) {
    const button = row.querySelector('.gutter-btn.danger[data-action="delete-row"]');
    if (button && !button.classList.contains("armed")) armDeleteButton(button);
    return;
  }
  deletes.disarm("row");
  rowsEl.querySelectorAll(".gutter-btn.danger.armed").forEach(disarmDeleteButton);
}

function disarmGoneConfirmations(rowsEl: Element, doc: DocumentView, peer: ChangeSet): void {
  followArmedRow(rowsEl, peer);
  const deletes = ports.deletes();
  const comment = deletes.armedId("comment");
  if (comment !== null && !(doc.comments || []).some(function (c) { return c.id === comment; })) deletes.disarm("comment");
}

export function syncPageTitle(): void {
  const name = (ports.document.current()?.title || "").trim();
  document.title = !name || name === "Untitled Script" ? "Splitpage" : name + " — Splitpage";
}

export function render(): void {
  paintScreen(null);
}

function paintScreen(peer: ChangeSet | null): void {
  try {
    ports.editing.paint().whilePainting(function () {
      try {
        paintAll(peer);
      } catch (e) {
        state.paintBroke = true;
        throw e;
      }
    });
  } finally {
    state.paintBroke = false;
  }
}

const paintedListeners: ((kind: PaintKind) => void)[] = [];

export function onPainted(listener: (kind: PaintKind) => void): () => void {
  const listeners = paintedListeners;
  let removed = false;
  listeners.push(listener);
  return function () {
    if (removed) return;
    removed = true;
    const at = listeners.indexOf(listener);
    if (at !== -1) listeners.splice(at, 1);
  };
}

const paintChecks: (() => void)[] = [];

export function onBeforePaint(check: () => void): () => void {
  paintChecks.push(check);
  return function () {
    const at = paintChecks.indexOf(check);
    if (at !== -1) paintChecks.splice(at, 1);
  };
}

function announcePainted(kind: PaintKind): void {
  paintedListeners.slice().forEach(function (listener) { listener(kind); });
}

export function paintingScreen(): boolean {
  return ports.editing.paint().painting();
}

function paintAll(peer: ChangeSet | null): void {
  ports.undo.track();
  const doc = ports.document.current();
  if (!doc) return;
  state.renderCalls++;
  const rowsEl = document.getElementById("rows") as HTMLElement;
  state.screen.edit = ports.edits.allowed();
  const plan = planRows(rowsEl, doc);
  const title = doc.title || "";
  state.heldTitle = title;

  resetTransientUiState(peer !== null);
  const focus = captureRenderFocus(rowsEl);
  if (peer && state.pendingMarks && focus?.cell === state.pendingMarks.cell) forgetStalePendingMarks();
  if (focus && focus.cell) rememberCellSelection(ports.editing.selection(), focus.cell);
  const naming = document.activeElement?.closest(".section-rename");
  const pinnedName = naming?.closest(".section-header") ?? naming;
  const paint = (): void => {
    commitRows(rowsEl, plan, focus?.rowEl ?? pinnedName);
    announcePainted("rows");
  };
  const anchor = peer && (focus?.cell ?? pinnedName);
  const top = anchor ? anchor.getBoundingClientRect().top : -1;
  // why: a peer's row animation can disable the browser's scroll anchoring during the next repaint
  if (peer) paint(); else withRowMotion(rowsEl, paint);
  if (peer) disarmGoneConfirmations(rowsEl, doc, peer);
  ports.editing.selection().notePainted(rowsEl);
  if (!ports.view().writerOpen()) restoreRenderFocus(rowsEl, focus, peer);
  if (anchor?.isConnected && top >= 0 && top < window.innerHeight) {
    const delta = anchor.getBoundingClientRect().top - top;
    if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
  }

  const titleInput = document.getElementById("doc-title") as HTMLInputElement;
  titleInput.readOnly = !state.screen.edit;
  if (document.activeElement !== titleInput || titleInput.readOnly) titleInput.value = title;
  const version = typeof doc.titleVersion === "string" ? doc.titleVersion : "";
  ["doc-version"].forEach(function (id) {
    const tag = document.getElementById(id);
    if (!tag) return;
    tag.textContent = version;
    tag.hidden = !version;
    tag.title = version ? "Version " + version : "";
  });
  syncPageTitle();
  paintRowTimes();
  announcePainted("screen");
  ports.production.scan();
  const link = ports.editing.selection().heldLink();
  if (link && !link.cell.isConnected) ports.editing.selection().dropLink();
  state.screen.drawn = true;
}

const REDRAW_FAILED = "Could not redraw the script after the update. Nothing was lost — press Redraw before you keep editing.";
const FIRST_DRAW_FAILED = "Could not draw the script. Nothing was lost — press Redraw before you start editing.";
const STALE_PARTS = "#rows, .add-row-bar, #doc-title, #writer-title, #writer-doc, #writer .wr-fmt, " +
  "#replace-input, #find-replace, #find-replace-all, #find-tag-go, #tag-ghost, #tag-suggest";
const STALE_EVENTS: readonly string[] = ["keydown", "beforeinput", "input", "paste", "cut", "drop", "dragstart",
  "compositionstart", "pointerdown", "mousedown", "click"];

function offerRedraw(failed: string): void {
  if (state.redrawToast && state.redrawToast.isConnected && !state.redrawToast.classList.contains("is-leaving")) return;
  const lifetime = activeRender;
  const toast = ports.notices.showAction(failed, "error", "Redraw", function () { if (activeRender === lifetime) absorbRender(failed); }, true) as RedrawToast;
  state.redrawToast = toast;
  toast.removeEventListener("click", toast.dismiss);
  toast.removeAttribute("title");
  toast.classList.add("is-held");
}

function focusPlace(el: Element): StalePlace | null {
  if (el.id === "writer-doc") {
    const row = writerCaretBeat(document);
    if (row) return { row, field: "audioText" };
  }
  const cellEl = el.closest(".cell-editable[data-id][data-field]");
  if (!cellEl) return el.id ? { id: el.id } : null;
  return { row: cellEl.getAttribute("data-id"), field: cellEl.getAttribute("data-field") };
}

function markStaleParts(on: boolean): void {
  document.querySelectorAll(STALE_PARTS).forEach(function (el) {
    el.toggleAttribute("inert", on);
    el.classList.toggle("is-stale-part", on);
  });
}

function holdStaleScreen(failed: string): void {
  const active = document.activeElement;
  const inPart = !!(active && active.closest && active.closest(STALE_PARTS));
  const onRedraw = !!(state.redrawToast && active && state.redrawToast.contains(active));
  if (!state.screenStale && inPart) state.staleFocus = focusPlace(active as Element);
  state.screenStale = true;
  document.body.classList.add("is-stale-screen");
  markStaleParts(true);
  offerRedraw(failed);
  if (inPart || onRedraw) ((state.redrawToast as RedrawToast).querySelector(".toast-action") as HTMLElement).focus();
}

function releaseStaleScreen(): void {
  if (!state.screenStale) return;
  state.screenStale = false;
  document.body.classList.remove("is-stale-screen");
  markStaleParts(false);
  const place = state.staleFocus;
  state.staleFocus = null;
  const active = document.activeElement;
  if (active && active !== document.body && !(state.redrawToast && state.redrawToast.contains(active))) return;
  if (ports.view().writerOpen()) {
    writerFocusTarget(document)?.focus({ preventScroll: true });
    return;
  }
  if (!place) return;
  const target = place.id ? document.getElementById(place.id) : document.querySelector<HTMLElement>(
    '#rows .cell-editable[data-id="' + cssAttr(place.row) + '"][data-field="' + cssAttr(place.field) + '"]');
  if (!target) return;
  target.focus();
  if (place.id || document.activeElement !== target) return;
  const end = window.getSelection() as Selection;
  const caret = document.createRange();
  caret.selectNodeContents(target);
  caret.collapse(false);
  end.removeAllRanges();
  end.addRange(caret);
}

function refuseOnStaleScreen(e: Event): void {
  if (!state.screenStale) return;
  if (!state.redrawToast?.isConnected || state.redrawToast.classList.contains("is-leaving")) {
    offerRedraw(state.redrawToast?.firstChild?.textContent || REDRAW_FAILED);
    state.redrawToast?.querySelector<HTMLElement>(".toast-action")?.focus();
  }
  const t = e.target as Element | null;
  if (!(t && t.closest && t.closest(STALE_PARTS))) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

export function screenIsStale(): boolean {
  return state.screenStale;
}

function absorbRender(failed: string): boolean {
  try {
    render();
    releaseStaleScreen();
    if (state.redrawToast && state.redrawToast.isConnected) state.redrawToast.dismiss();
    return true;
  } catch (e) {
    if (window.console) console.error(e);
    holdStaleScreen(failed);
    return false;
  }
}

export function renderAbsorbed(): boolean {
  return absorbRender(REDRAW_FAILED);
}

export function renderFirstDraw(): boolean {
  state.screen.drawn = true;
  return absorbRender(FIRST_DRAW_FAILED);
}

const ABSORBED: Readonly<Record<string, true>> = { adopt: true, disk: true, recovery: true, reload: true };

const ON_SCREEN_ALREADY: Readonly<Record<string, true>> = { visualText: true, audioText: true, updatedAt: true, updatedBy: true, paragraphStart: true };

const ONE_ROW: Readonly<Record<string, true>> = { status: true, lengthSeconds: true, updatedAt: true, updatedBy: true };

const SHOWN_DOC_FIELDS: Readonly<Record<string, true>> = { title: true, titleVersion: true, wordsPerMinute: true, comments: true, sections: true };

const TEXT_FIELDS: Readonly<Record<string, true>> = { visualText: true, audioText: true };

const SHOWN_PREFERENCES: Readonly<Record<string, true>> = { clock: true, commentAuthor: true, personColor: true };

function rowsTouched(cells: ChangeSet["cells"], skip: Readonly<Record<string, true>> | null): (string | null)[] {
  const ids: (string | null)[] = [];
  cells.forEach(function (cell) {
    if (skip && skip[cell.field as string]) return;
    if (ids.indexOf(cell.rowId) === -1) ids.push(cell.rowId);
  });
  return ids;
}

function paintRows(ids: readonly (string | null)[], peer: ChangeSet | null): void {
  let all = true;
  ids.forEach(function (id) { if (!ports.editing.paint().whilePainting(function () { return paintOneRow(id, peer); })) all = false; });
  if (!all) render();
}

function paintsWhole(change: ScreenChange): boolean {
  const c = change.changes;
  if (change.kind === "replay" || c.whole || c.rowsInserted.length || c.rowsRemoved.length || c.rowsMoved) return true;
  if (c.docFields.some(function (field) { return SHOWN_DOC_FIELDS[field]; })) return true;
  return change.kind !== "amend" && c.cells.some(function (cell) { return !ONE_ROW[cell.field as string]; });
}

function showTitle(): void {
  const title = ports.document.current()?.title || "";
  ["doc-title", "writer-title"].forEach(function (id) {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (input) input.value = title;
  });
}

function paintSessionChange(change: ScreenChange): void {
  if (!state.screen.drawn) return;
  const before = state.heldTitle;
  state.heldTitle = ports.document.current()?.title || "";
  // why: entering or leaving a shared session adopts the same script again; only a new title replaces the box
  if (ABSORBED[change.kind]) { if (absorbRender(REDRAW_FAILED) && state.heldTitle !== before) showTitle(); return; }
  if (state.screenStale || state.paintBroke) return;
  const c = change.changes;
  // why: a shared script publishes the user's own commands and undo as remote too;
  // only the co-writer's changes keep what the user has open
  const peer = change.kind === "remote" && ports.peer.isPeerProjection() ? c : null;
  if (c.docFields.includes("title") && (c.docFields.includes("titleVersion") || change.kind === "replay")) showTitle();
  if (ports.editing.paint().shown()) {
    const left = rowsTouched(c.cells, ON_SCREEN_ALREADY);
    if (left.length) {
      const lifetime = activeRender;
      ports.editing.paint().afterShown(function () { if (activeRender === lifetime) paintRows(left, peer); });
    }
    return;
  }
  for (const check of paintChecks.slice()) check();
  if (change.kind === "replay") { ports.editing.undo().whileApplying(render); return; }
  if (!peer && (c.docFields.includes("productionTags") || c.docFields.includes("people")) && ports.deletes().armedId("tag") !== null) {
    ports.deletes().disarm("tag");
    paintProductionViews();
  }
  if (paintsWhole(change)) { paintScreen(peer); return; }
  const rows = rowsTouched(c.cells, null);
  if (rows.length) paintRows(rows, peer);
  if (c.docFields.indexOf("productionTags") !== -1) paintProductionViews();
}

function paintProductionViews(): void {
  announcePainted("tags");
}

export function screenListeners(): ScreenListeners {
  state.screen.drawn = false;
  return {
    session: paintSessionChange,
    stamped: function (changes: ChangeSet) {
      if (!state.screen.drawn || state.screenStale || state.paintBroke) return;
      if (changes.docFields.indexOf("comments") !== -1 || changes.cells.some(function (cell) { return TEXT_FIELDS[cell.field as string]; })) render();
    },
    refresh: function (jobs: ReadonlySet<string>) {
      if (state.screen.drawn && jobs.has("production")) paintRowTimes();
    },
    hiding: function () {
      if (state.screen.drawn) render();
    },
    preference: function (name: string) {
      if (state.screen.drawn && SHOWN_PREFERENCES[name]) render();
    },
    location: function () {
      if (state.screen.drawn && ports.edits.allowed() !== state.screen.edit) render();
    },
    flag: function (change: ViewFlagChange) {
      if (state.screen.drawn && change.flag === "writerOpen" && !change.value) absorbRender(REDRAW_FAILED);
    }
  };
}

const FORMAT_MARKS: Readonly<Record<string, FormatMark>> = { bold: "b", italic: "i", underline: "u", strikeThrough: "s", highlight: "hl" };

function throughModel(cellEl: Element, fn: ModelEdit): Element | null {
  let ran = false;
  function run(cell: Run[], sel: CellRange | null, media?: DraftMedia) {
    ran = true;
    return fn(cell, sel, media);
  }
  const fresh = ports.draft.isScript(cellEl) ? ports.editing.cells().edit(cellEl, run) : ports.draft.isDraft(cellEl) ? ports.draft.edit(cellEl, run) : null;
  return ran ? (fresh || cellEl) : null;
}

function pendingAt(cellEl: Element, pos: number): PendingMarks["marks"] | null {
  return state.pendingMarks && state.pendingMarks.cell === cellEl && state.pendingMarks.pos === pos ? state.pendingMarks.marks : null;
}

export function marksForTyping(cellEl: Element, cell: readonly Run[], pos: number, visual?: "split" | "writer"): Marks {
  const p = pendingAt(cellEl, pos);
  // why: standalone Split applies a pending shortcut to the break. Writer toggles the next word's style.
  const m = typingMarks(cell, pos, visual === "writer" || visual === "split" && !p);
  if (p) (Object.keys(p) as FormatMark[]).forEach(function (k) { if (p[k]) m[k] = true; else Reflect.deleteProperty(m, k); });
  return m;
}

export function togglePendingMark(cellEl: Element, cell: readonly Run[], pos: number, mark: FormatMark, writerVisual = false): void {
  const p = pendingAt(cellEl, pos) || {};
  const base = typingMarks(cell, pos, writerVisual);
  const on = !(p[mark] ?? base[mark]);
  if (on === !!base[mark]) Reflect.deleteProperty(p, mark); else p[mark] = on;
  state.pendingMarks = Object.keys(p).length ? { cell: cellEl, pos: pos, marks: p } : null;
}

export function forgetStalePendingMarks(): void {
  if (!state.pendingMarks) return;
  const c = state.pendingMarks.cell;
  const sel = c.isConnected && document.activeElement === c ? cellSelection(c) : null;
  if (!sel || sel.from !== sel.to || sel.from !== state.pendingMarks.pos) state.pendingMarks = null;
}

export function typePendingMarks(cellEl: Element, text: string): Element | null {
  if (!state.pendingMarks || state.pendingMarks.cell !== cellEl || !text) return null;
  let typed = false;
  const fresh = throughModel(cellEl, function (cell, sel) {
    if (!sel || sel.from !== sel.to || !pendingAt(cellEl, sel.from)) return null;
    const from = clamp(cell, sel.from);
    const after = projection(cell).charAt(from);
    const t = / $/.test(text) && (after === "" || after === "\n") ? text.slice(0, -1) + " " : text;
    const next = insertText(cell, from, t, marksForTyping(cellEl, cell, from));
    const at = from + cellLength(next) - cellLength(cell);
    typed = true;
    return { cell: next, sel: { from: at, to: at } };
  });
  state.pendingMarks = null;
  return typed ? fresh : null;
}

export function toggleCellFormat(cellEl: Element, cmd: string): Element | null {
  const mark = FORMAT_MARKS[cmd];
  if (!mark) return null;
  return throughModel(cellEl, function (cell, sel, media) {
    if (!sel) return null;
    if (sel.from === sel.to) {
      togglePendingMark(cellEl, cell, sel.from, mark);
      return null;
    }
    state.pendingMarks = null;
    const next = media ? media.toggleMark(cell, sel.from, sel.to, mark) : toggleMark(cell, sel.from, sel.to, mark);
    return { cell: next, sel: sel };
  });
}

export function isDirectionCell(cellEl: Element): boolean {
  return ports.draft.isScript(cellEl) && cellEl.getAttribute("data-field") === "audioText";
}

export function toggleCellDirection(cellEl: Element): Element | null {
  if (!isDirectionCell(cellEl)) return null;
  let said = false;
  const fresh = throughModel(cellEl, function (cell, sel) {
    if (!sel) return null;
    if (sel.from === sel.to) {
      const r = directionRangeAt(cell, sel.from);
      if (!r) { said = true; return null; }
      return { cell: setMark(cell, r.from, r.to, "dir", false), sel: sel };
    }
    state.pendingMarks = null;
    const span = directionToggleRange(cell, sel.from, sel.to);
    return { cell: toggleDirection(cell, sel.from, sel.to), sel: span.off || span.from === span.to ? sel : span };
  });
  if (said || !fresh) {
    ports.notices.show(DIRECTION_HINT, "warn");
    return null;
  }
  return fresh;
}

export const DIRECTION_HINT = "Select the words of a stage direction first — or type ((like this)).";

export function maybeDirectionShortcut(e: InputEvent, cellEl: Element): void {
  if (e.inputType !== "insertText" || !e.data || e.data.charAt(e.data.length - 1) !== ")") return;
  if (!isDirectionCell(cellEl)) return;
  const s = window.getSelection();
  if (!s || !s.rangeCount || !s.isCollapsed) return;
  const r = s.getRangeAt(0);
  const node = r.startContainer, offset = r.startOffset;
  if (node.nodeType !== 3 || offset < 2 || (node as Text).data.slice(offset - 2, offset) !== "))") return;
  if ((cellEl.textContent as string).indexOf("((") === -1) return;
  ports.editing.cells().edit(cellEl, function (cell, sel) {
    if (!sel || sel.from !== sel.to) return null;
    const got = directionShortcut(cell, sel.from);
    return got ? { cell: got.cell, sel: { from: got.end, to: got.end } } : null;
  });
}

const CUE_HINT_RE = /(sfx|music)[ \t\u00a0]*:$/i;

export function cueShortcutHint(node: Node, offset: number): boolean {
  return node.nodeType === 3 && CUE_HINT_RE.test((node as Text).data.slice(0, offset).replace(/\u200B/g, ""));
}

export function maybeCueShortcut(e: InputEvent, cellEl: Element): void {
  if (e.inputType !== "insertText" || !e.data || e.data.charAt(e.data.length - 1) !== ":") return;
  if (!isDirectionCell(cellEl)) return;
  const s = window.getSelection();
  if (!s || !s.rangeCount || !s.isCollapsed) return;
  const r = s.getRangeAt(0);
  const node = r.startContainer, offset = r.startOffset;
  if (!cueShortcutHint(node, offset)) return;
  ports.editing.cells().edit(cellEl, function (cell, sel) {
    if (!sel || sel.from !== sel.to) return null;
    const next = cueShortcut(cell, sel.from);
    return next ? { cell: next, sel: sel } : null;
  });
}

export function linkShortcutHint(cellEl: Element, node: Node, offset: number): boolean {
  if (node.nodeType !== 3) return false;
  const walker = document.createTreeWalker(cellEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  let before = (node as Text).data.slice(0, offset).replace(/\u200B/g, "");
  if (!/[\s\u00a0]$/.test(before)) return false;
  while (!/[\s\u00a0]/.test(before.slice(0, -1))) {
    const prior = walker.previousNode();
    if (!prior || prior === cellEl || prior.nodeName === "BR") break;
    if (prior.nodeType === 3) before = (prior as Text).data.replace(/\u200B/g, "") + before;
  }
  return endsWithTypedUrl(before);
}

export function maybeLinkShortcut(e: InputEvent, cellEl: Element): void {
  if (e.inputType !== "insertText" || !e.data || !/[\s\u00a0]/.test(e.data)) return;
  if (!ports.draft.isScript(cellEl)) return;
  const s = window.getSelection();
  if (!s || !s.rangeCount || !s.isCollapsed) return;
  const r = s.getRangeAt(0);
  if (!linkShortcutHint(cellEl, r.startContainer, r.startOffset)) return;
  ports.editing.cells().edit(cellEl, function (cell, sel) {
    if (!sel || sel.from !== sel.to) return null;
    const span = autoLinkBefore(cell, sel.from);
    if (!span) return null;
    return { cell: setMark(cell, span.from, span.to, "href", span.href), sel };
  });
}

function holdsAnnotation(n: Node | undefined, selector: string): boolean {
  return !!(n && n.nodeType === 1 && ((n as Element).matches(selector) || (n as Element).querySelector(selector)));
}

export function typeAtAnnotationEdge(cellEl: Element, text: string): Element | null {
  if (!text || !ports.draft.isScript(cellEl)) return null;
  const s = window.getSelection();
  if (!s || !s.rangeCount || !s.isCollapsed) return null;
  const range = s.getRangeAt(0);
  const node = range.startContainer, offset = range.startOffset;
  if (!cellEl.contains(node)) return null;
  if (node.nodeType === 3 && offset > 0 && offset < (node.nodeValue?.length ?? 0)) return null;
  const el = node.nodeType === 1 ? node as Element : node.parentElement;
  function touches(selector: string): boolean {
    return !!el?.closest(selector) || node.nodeType === 1 &&
      (holdsAnnotation(node.childNodes[offset - 1], selector) || holdsAnnotation(node.childNodes[offset], selector));
  }
  const comment = touches(".cmt-anchor");
  if (!comment && !(isDirectionCell(cellEl) && touches(".stage-dir"))) return null;
  const at0 = cellSelection(cellEl);
  if (!at0 || at0.from !== at0.to) return null;
  if (!comment && insideDirection(ports.text.fromHtml(ports.text.storedHtmlFromDom(cellEl.innerHTML)), at0.from)) return null;
  let typed = false;
  const fresh = throughModel(cellEl, function (cell, sel) {
    if (!sel || sel.from !== sel.to || !comment && insideDirection(cell, sel.from)) return null;
    const from = clamp(cell, sel.from);
    const after = projection(cell).charAt(from);
    const t = / $/.test(text) && (after === "" || after === "\n") ? text.slice(0, -1) + " " : text;
    const next = insertText(cell, from, t, marksForTyping(cellEl, cell, from));
    const at = from + cellLength(next) - cellLength(cell);
    typed = true;
    return { cell: next, sel: { from: at, to: at } };
  });
  state.pendingMarks = null;
  return typed ? fresh : null;
}

export function cellFormatState(cellEl: Element): Record<string, boolean> | null {
  let read: () => { cell: Run[]; media: DraftMedia | null };
  if (ports.draft.isScript(cellEl)) {
    const html = ports.text.storedHtmlFromDom(cellEl.innerHTML);
    if (/<img|video-embed-card/.test(html)) return null;
    read = function () { return { cell: ports.text.fromHtml(html), media: null }; };
  } else if (ports.draft.isDraft(cellEl)) {
    read = function () { return ports.draft.model(cellEl); };
  } else {
    return null;
  }
  const out: Record<string, boolean> = {};
  const sel = cellSelection(cellEl);
  if (!sel) return out;
  const m = read();
  const typing = sel.from === sel.to ? marksForTyping(cellEl, m.cell, sel.from) : null;
  Object.keys(FORMAT_MARKS).forEach(function (cmd) {
    const k = FORMAT_MARKS[cmd] as FormatMark;
    if (typing) out[cmd] = !!typing[k];
    else out[cmd] = m.media ? m.media.markThroughout(m.cell, sel.from, sel.to, k) : markThroughout(m.cell, sel.from, sel.to, k);
  });
  if (!m.media) {
    out.direction = sel.from === sel.to ? !!directionRangeAt(m.cell, sel.from)
      : markThroughout(m.cell, sel.from, sel.to, "dir");
  }
  return out;
}

export function insertLineBreak(cellEl: Element): Element {
  return throughModel(cellEl, function (cell, sel) {
    if (!sel) return null;
    const b = (ports.draft.isScript(cellEl) ? breakLine : breakDraftLine)(cell, sel.from, sel.to);
    return { cell: b.cell, sel: { from: b.pos, to: b.pos } };
  }) || cellEl;
}

export function updateToolbarState(cellEl: Element): void {
  const wrap = cellEl.closest(".field-wrap");
  if (!wrap) return;
  const toolbar = wrap.querySelector(".mini-toolbar");
  if (!toolbar) return;
  const model = toolbar.querySelector('[data-cmd="bold"]') ? cellFormatState(cellEl) : null;
  ["bold", "italic", "underline", "strikeThrough"].forEach(function (cmd) {
    const btn = toolbar.querySelector('[data-cmd="' + cmd + '"]');
    if (btn) btn.classList.toggle("is-active", !!(model && model[cmd]));
  });
  const hiBtn = toolbar.querySelector('[data-cmd="highlight"]');
  if (hiBtn) hiBtn.classList.toggle("is-active", !!(model && model.highlight));
  const dirBtn = toolbar.querySelector('[data-cmd="direction"]');
  if (dirBtn) dirBtn.classList.toggle("is-active", !!(model && model.direction));
}

export function handleToolbarCmd(btn: Element, cellOverride?: HTMLElement, wrapOverride?: Element): void {
  const wrap = wrapOverride ?? btn.closest(".field-wrap") as Element;
  const cellEl = cellOverride ?? wrap.querySelector(".cell-editable") as HTMLElement;
  const cmd = btn.getAttribute("data-cmd") as string;
  cellEl.focus();
  if (FORMAT_MARKS[cmd]) {
    updateToolbarState(toggleCellFormat(cellEl, cmd) || cellEl);
    return;
  }
  if (cmd === "direction") {
    updateToolbarState(toggleCellDirection(cellEl) || cellEl);
    return;
  }
  if (cmd === "link") {
    const sel = window.getSelection() as Selection;
    if (!sel.rangeCount || sel.isCollapsed || !rangeInside(sel.getRangeAt(0), cellEl)) {
      ports.notices.show("Select some text inside one cell, then add a link.", "warn");
      return;
    }
    ports.editing.selection().holdLink(sel.getRangeAt(0).cloneRange(), cellEl);
    showLinkPopover(wrap.querySelector(".link-popover") as HTMLElement).focus();
    return;
  }
  if (cmd === "comment") {
    const csel = window.getSelection() as Selection;
    if (!csel.rangeCount || csel.isCollapsed || !rangeInside(csel.getRangeAt(0), cellEl)) {
      ports.notices.show("Select some text inside one cell, then add a comment.", "warn");
      return;
    }
    const quotedText = csel.toString();
    const cRange = csel.getRangeAt(0);
    const cmtId = ports.ids.id("c");
    let anchorSpanEl: HTMLElement;
    try {
      anchorSpanEl = wrapRangeInComment(cRange, cmtId);
    } catch (e) {
      ports.notices.show("Could not anchor a comment to that selection.", "error");
      return;
    }
    csel.removeAllRanges();
    const afterC = document.createRange();
    afterC.setStartAfter(anchorSpanEl);
    afterC.collapse(true);
    csel.addRange(afterC);
    ports.editing.cells().sync(cellEl);
    ports.actions.invoke("comment-on-selection", "button", {
      id: cmtId,
      rowId: cellEl.getAttribute("data-id"),
      field: cellEl.getAttribute("data-field"),
      quotedText: quotedText
    });
    return;
  }
  if (cmd === "tag") {
    const tsel = window.getSelection() as Selection;
    if (tsel.rangeCount && tsel.isCollapsed && rangeInside(tsel.getRangeAt(0), cellEl)) {
      const selection = cellSelection(cellEl);
      const cell = ports.text.fromHtml(ports.text.storedHtmlFromDom(cellEl.innerHTML));
      ports.actions.invoke("tag-selection", "button", {
        caret: cellEl,
        marks: selection ? marksForTyping(cellEl, cell, selection.from) : {}
      });
      return;
    }
    if (!tsel.rangeCount || tsel.isCollapsed) {
      ports.notices.show("Select the words you want to label first.", "warn");
      return;
    }
    ports.actions.invoke("tag-selection", "button", { cell: cellEl });
    return;
  }
  if (cmd === "image") {
    (document.getElementById("comment-image-input") as HTMLElement).click();
    return;
  }
  if (cmd === "video") {
    const vpopover = wrap.querySelector<HTMLElement>(".video-popover");
    if (vpopover) {
      vpopover.hidden = false;
      const vinput = vpopover.querySelector("input") as HTMLInputElement;
      vinput.value = "";
      vinput.focus();
    }
    return;
  }
}

function rangeInside(range: Range | null, el: Element | null): boolean {
  if (!range || !el) return false;
  return el.contains(range.startContainer) && el.contains(range.endContainer) &&
         el.contains(range.commonAncestorContainer);
}

export function confirmLink(wrap: Element | null, cellOverride?: Element | null): void {
  if (!wrap) return;
  const popover = wrap.querySelector(".link-popover") as HTMLElement;
  const url = linkInputHref(popover.querySelector("input")?.value ?? "");
  const owner = cellOverride ?? wrap.querySelector(".cell-editable");
  const link = ports.editing.selection().heldLink();
  if (!url || !link || link.cell !== owner || !document.contains(link.cell)) {
    closeOnDemand(popover);
    ports.editing.selection().dropLink();
    return;
  }
  const cellEl = link.cell as HTMLElement;
  const saved = link.range;
  closeOnDemand(popover);
  ports.editing.selection().dropLink();
  cellEl.focus();
  const sel = window.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(saved);
  const linked = throughModel(cellEl, function (cell, s) {
    if (!s || s.from === s.to) return null;
    return { cell: setMark(cell, s.from, s.to, "href", url), sel: { from: s.to, to: s.to } };
  });
  if (linked) caretOutOfLinkEnd(linked);
}

export function cancelLink(wrap: Element | null): void {
  if (!wrap) return;
  closeOnDemand(wrap.querySelector(".link-popover") as HTMLElement);
  ports.editing.selection().dropLink();
}

function wrapRangeInComment(range: Range, cmtId: string): HTMLElement {
  const frag = range.extractContents();
  const span = document.createElement("span");
  span.className = "cmt-anchor";
  span.setAttribute("data-cmt", cmtId);
  span.appendChild(frag);
  range.insertNode(span);
  return span;
}

export function confirmVideo(wrap: Element | null): void {
  if (!wrap) return;
  const popover = wrap.querySelector(".video-popover") as HTMLElement;
  const input = popover.querySelector("input") as HTMLInputElement;
  let url = (input.value || "").trim();
  popover.hidden = true;
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  const card = ports.text.sanitizeHtml(ports.video.card(url).outerHTML);
  if (card) ports.draft.appendMedia(wrap.querySelector(".cell-editable") as Element, card);
}

export function cancelVideo(wrap: Element | null): void {
  if (!wrap) return;
  (wrap.querySelector(".video-popover") as HTMLElement).hidden = true;
}

export function startRowsRender(given: Ports) {
  ports = given;
  let disposed = false;
  const mine = {};
  activeRender = mine;
  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__renderTest", (): RenderTest => ({
    rowMediaHtml,
    render: function () { if (!disposed) render(); },
    counts: function () {
      if (disposed) return null;
      const p = ports.production.stats();
      return { render: state.renderCalls, rowsPainted: state.rowsPainted, cellsPainted: state.cellsPainted,
               productionDerived: p.derived, idleFlushes: p.flushes };
    },
    reset: function () {
      if (disposed) return;
      state.renderCalls = 0;
      state.rowsPainted = 0;
      state.cellsPainted = 0;
      ports.production.resetStats();
    }
  }), (withdraw) => { withdrawHook = withdraw; });
  STALE_EVENTS.forEach(function (type) { window.addEventListener(type, refuseOnStaleScreen, true); });
  return {
    paintRowTimes: paintRowTimes,
    gallerySlotPictureHtml: gallerySlotPictureHtml,
    galleryBadgeHtml: galleryBadgeHtml,
    galleryVideoLinks: galleryVideoLinks,
    renderRow: renderRow,
    noteFieldPainted: noteFieldPainted,
    syncPageTitle: syncPageTitle,
    render: render,
    onPainted: onPainted,
    paintingScreen: paintingScreen,
    screenIsStale: screenIsStale,
    renderAbsorbed: renderAbsorbed,
    renderFirstDraw: renderFirstDraw,
    screenListeners: screenListeners,
    forgetStalePendingMarks: forgetStalePendingMarks,
    typePendingMarks: typePendingMarks,
    toggleCellFormat: toggleCellFormat,
    isDirectionCell: isDirectionCell,
    toggleCellDirection: toggleCellDirection,
    maybeDirectionShortcut: maybeDirectionShortcut,
    maybeCueShortcut: maybeCueShortcut,
    maybeLinkShortcut: maybeLinkShortcut,
    typeAtAnnotationEdge: typeAtAnnotationEdge,
    cellFormatState: cellFormatState,
    insertLineBreak: insertLineBreak,
    updateToolbarState: updateToolbarState,
    handleToolbarCmd: handleToolbarCmd,
    confirmLink: confirmLink,
    cancelLink: cancelLink,
    confirmVideo: confirmVideo,
    cancelVideo: cancelVideo,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      if (activeRender !== mine) return;
      activeRender = null;
      STALE_EVENTS.forEach(function (type) { window.removeEventListener(type, refuseOnStaleScreen, true); });
      if (state.redrawToast) state.redrawToast.dismiss();
      state = freshState();
      document.body.classList.remove("is-stale-screen");
      markStaleParts(false);
      if (withdrawHook) withdrawHook();
      (ports as unknown) = null;
    }
  };
}
