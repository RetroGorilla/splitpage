import { annotateGallerySlot, fixedGalleryCover, galleryAtAddLimit, galleryItemKey, galleryLimitNotice, isOtherFileLink, locatedVideoKey, moveGallerySlot, removeGallerySlot, rowSlots, setVideoThumbnail, slotOriginal, videoLinkKey, videoLinkLabel } from "../../core/document/gallery.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { cssAttr } from "../common/dom.ts";
import { localFileLabel, LOCAL_FILE_BROWSER_GUIDANCE, sharedMediaLink, slotPoster } from "../common/gallery.ts";
import { formatVideoLength, plural } from "../../../shared/text.ts";
import { embeddableVideo } from "../../../shared/video-embed.ts";

import type { UndoHold } from "../../application/editing/undo-control.ts";
import { sameScript } from "../../application/session/operation.ts";
import { handleDialogKey } from "../common/dialog-focus.ts";
import { setShown, whenFaded } from "../common/motion.ts";
import { createGalleryZoom } from "./overlay-zoom.ts";
import type { GalleryZoom } from "./overlay-zoom.ts";
import type { GalleryOverlayMount, GalleryOverlayPorts } from "./ports.ts";
import type { Slot, VideoLink } from "../../core/document/gallery.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { SharedMediaOperation } from "../../../shared/shared-media.d.ts";

type OverlayDocument = Pick<DocumentView, "rows">;
interface GalleryView {
  rowId: string;
  sel: number;
  selectedKey?: string | undefined;
  slotKeys: string[];
  videos: boolean;
  playing: string | null;
  refused: string | null;
  fetching?: string | null;
  mediaBusy?: boolean;
}
interface GalleryPlay {
  note?: string;
  can?: boolean;
  embed?: NonNullable<ReturnType<typeof embeddableVideo>>;
  file?: boolean;
}
interface SelectedView {
  slots: Slot[];
  shown: number[];
  sel: number;
  slot: Slot;
  poster: VideoLink | null;
  still: boolean;
  length: string;
  play: GalleryPlay | null;
  playing: string | null;
}

let ports: GalleryOverlayPorts | null = null;
let view: GalleryView | null = null;
let returnFocus: HTMLElement | SVGElement | null = null;
let dragFrom: string | null = null;
let hold: UndoHold | null = null;
// why: a co-writer's letter redraws the window, and replacing an unchanged button loses the press on it
let painted = "";
let paintedSummary = "";
const fileStatuses = new WeakMap<Element, string>();
const newestStatus = new WeakMap<Element, number>();
let statusRequest = 0;

let zoom: GalleryZoom | null = null;

function itemKey(slot: Slot): string {
  return galleryItemKey({ imageRef: slot.ref, links: slot.links }) || slot.dataUrl || videoLinkKey(slot.links[0]);
}

function modal() { return document.getElementById("gallery-modal") as HTMLElement; }

function hasMedia(slot: Slot): boolean {
  return !!(slot.ref || slot.dataUrl || slotPoster(slot));
}

function focusSelection() {
  const target = modal().querySelector<HTMLElement>(".scene-gallery-grid-tile.is-selected") ?? document.getElementById("gallery-close");
  target?.focus({ preventScroll: true });
}

function rowOf(rowId: string | null) {
  const idx = (ports as GalleryOverlayPorts).document.read(function (doc) { return rowIndexOf(doc, rowId); });
  return idx === -1 ? null : { row: ((ports as GalleryOverlayPorts).document.current() as OverlayDocument).rows[idx], index: idx };
}

function shownSlots(slots: Slot[]) {
  const out: number[] = [];
  slots.forEach(function (s, i) { if (!(view as GalleryView).videos || s.links.length) out.push(i); });
  return out;
}

export function openGalleryOverlay(rowId: string | null, slot?: number, videosOnly?: boolean) {
  const got = rowOf(rowId);
  if (!got || !rowSlots(got.row).length) return;
  returnFocus = document.activeElement as HTMLElement | SVGElement | null;
  dragFrom = null;
  view = { rowId: rowId as string, sel: slot || 0, slotKeys: [], videos: !!videosOnly, playing: null, refused: null };
  const slots = rowSlots(got.row);
  const shown = shownSlots(slots);
  if (shown.indexOf((view as GalleryView).sel) === -1) (view as GalleryView).sel = shown.length ? shown[0] as number : 0;
  (document.getElementById("gallery-body") as HTMLElement).innerHTML = painted = paintedSummary = "";
  setShown(modal(), true);
  hold?.release();
  hold = (ports as GalleryOverlayPorts).undo.hold();
  paint();
  focusSelection();
}

// why: under the gallery the script is covered, so Undo may only take back what was changed since it opened
export function galleryAllowsStep(direction: "undo" | "redo"): boolean {
  if (!view || document.querySelectorAll(".modal-backdrop:not([hidden])").length !== 1) return false;
  return hold?.allows(direction) === true;
}

export function closeGalleryOverlay() {
  if (!view) return;
  zoom?.close(true);
  const rowId = (view as GalleryView).rowId;
  view = null;
  hold?.release();
  hold = null;
  painted = "";
  const layer = modal();
  const body = document.getElementById("gallery-body") as HTMLElement;
  body.querySelectorAll("video").forEach(video => { video.pause(); video.remove(); });
  body.querySelectorAll("iframe").forEach(player => { player.remove(); });
  setShown(layer, false);
  whenFaded(layer, () => { if (layer.hidden) body.innerHTML = ""; });
  const back = returnFocus && returnFocus.isConnected && returnFocus !== document.body ? returnFocus
    : document.querySelector<HTMLElement>('#rows .scene-gallery[data-id="' + cssAttr(rowId) + '"] .scene-gallery-tile');
  if (back) back.focus({ preventScroll: true });
  returnFocus = null;
}

export function refreshGalleryOverlay() {
  if (!view) return;
  const got = rowOf((view as GalleryView).rowId);
  if (!got || !rowSlots(got.row).length) { closeGalleryOverlay(); return; }
  const hadFocus = modal().contains(document.activeElement);
  paint(true);
  if (zoom?.isOpen()) {
    zoom.refresh();
    return;
  }
  if (hadFocus && !modal().contains(document.activeElement)) focusSelection();
}

function shownAtOrBefore(shown: readonly number[], sel: number): number {
  let at = shown[0] ?? 0;
  for (const i of shown) if (i <= sel) at = i;
  return at;
}

function settleSelection(active: GalleryView, slots: Slot[], followSelection: boolean): number[] {
  active.slotKeys = slots.map(itemKey);
  let shown = shownSlots(slots);
  if (!shown.length) { active.videos = false; shown = shownSlots(slots); }
  if (followSelection) {
    const selected = shown.find(i => active.slotKeys[i] === active.selectedKey);
    if (selected !== undefined) active.sel = selected;
  }
  if (!shown.includes(active.sel)) active.sel = shownAtOrBefore(shown, active.sel);
  active.selectedKey = active.slotKeys[active.sel];
  if (slots.length === 1 && !hasMedia(slots[0] as Slot)) active.videos = false;
  return shown;
}

function selectedView(active: GalleryView, slots: Slot[], shown: number[]): SelectedView {
  const slot = slots[active.sel] as Slot;
  const poster = slotPoster(slot);
  const play = playState(poster, slot);
  const playKey = play && play.can ? playingKey(poster, slot) : null;
  if (active.playing && active.playing !== playKey) active.playing = null;
  return {
    slots, shown, slot, poster, play,
    sel: active.sel,
    playing: active.playing,
    still: !!(slot.ref || slot.dataUrl),
    length: poster ? formatVideoLength(poster.duration) : ""
  };
}

function summaryHtml(slots: Slot[], videosOnly: boolean, limitNotice: string): string {
  const pictures = slots.filter(function (s) { return (s.ref || s.dataUrl) && !slotPoster(s); }).length;
  let videos = 0, files = 0;
  for (const slot of slots) for (const link of slot.links) {
    if (isOtherFileLink(link)) files++;
    else videos++;
  }
  const summary = [];
  if (pictures) summary.push(plural(pictures, "picture"));
  if (videos) summary.push(plural(videos, "video"));
  if (files) summary.push(plural(files, "file"));
  return escapeHtml(summary.join(" · ")) +
    (videosOnly ? ' — ' + (files ? 'links' : 'videos') + ' only <button type="button" class="scene-gallery-show-all" data-gact="all">Show all</button>' : '') +
    (limitNotice ? '<span class="scene-gallery-limit">' + escapeHtml(limitNotice) + '</span>' : '');
}

function stillKindOf(poster: VideoLink | null): string {
  return poster && poster.href ? "thumbnail" : "first frame";
}

function aboutSelected({ slots, sel, slot, poster, still, length, play }: SelectedView): string {
  const stillKind = stillKindOf(poster);
  return (poster ? "Video " : "Picture ") + (sel + 1) + " of " + slots.length +
    (poster ? ": " + videoLinkLabel(poster) + (length ? ", " + length : "") +
      (still ? ". " + stillKind.charAt(0).toUpperCase() + stillKind.slice(1) + " shown; " : ". No picture of it; ") +
      (play && play.can ? "Play plays it here; " : "") +
      (poster.href ? "Open link opens it in your browser" : sharedFile(poster) ? "Local video file" : "Open file plays it in your video player")
      : slot.name ? ": " + slot.name : "");
}

function previewHtml(item: SelectedView, about: string): string {
  const { shown, slot, poster, still, length, play, playing } = item;
  if (!hasMedia(slot)) return "";
  const stillKind = stillKindOf(poster);
  let inner;
  if (playing) {
    inner = playerHtml(poster as VideoLink, play as GalleryPlay, slot);
  } else {
    inner = (ports as GalleryOverlayPorts).render.slotPictureHtml(slot) +
      (poster && !still && !(play && (play.note || play.can)) ? '<svg class="scene-gallery-preview-none" aria-hidden="true"><use href="#i-camera"/></svg>' : '') +
      '<span class="scene-gallery-position">' + (shown.indexOf(item.sel) + 1) + ' / ' + shown.length + '</span>' +
      (poster ? '<span class="scene-gallery-kind"><svg aria-hidden="true"><use href="#i-play"/></svg>' +
        (still ? 'Video · ' + stillKind : 'Video') + '</span>' : '') +
      (length ? '<span class="scene-gallery-length">' + length + '</span>' : '') +
      (play && play.can ? playButtonHtml(poster as VideoLink, play) : '') +
      (play && play.note ? noteHtml(poster as VideoLink, play.note) : '');
  }
  const group = playing || (play && (play.can || play.note));
  const zoomable = !poster && still;
  const picHtml =
      '<div class="scene-gallery-preview-pic' + (poster ? ' is-video' : '') + (playing ? ' is-playing' : '') +
        (play && play.note ? ' has-note' : '') + (zoomable ? ' is-zoomable' : '') + '"' +
        (playing ? ' data-play="' + escapeHtml(playing) + '"' : '') +
        (zoomable
          ? ' data-gact="zoom" role="button" tabindex="0" title="Show at full size" aria-label="' +
            escapeHtml(about + ". Shows it at full size") + '">'
          : ' role="' + (group ? 'group' : 'img') + '" aria-label="' + escapeHtml(about) + '">') +
        inner +
      '</div>';
  return '<div class="scene-gallery-preview">' +
      '<button type="button" class="scene-gallery-step" data-gact="prev" aria-label="Previous"' + (shown.length < 2 ? ' disabled' : '') + '>' +
        '<svg class="is-flipped" aria-hidden="true"><use href="#i-chevron"/></svg></button>' +
      picHtml +
      '<button type="button" class="scene-gallery-step" data-gact="next" aria-label="Next"' + (shown.length < 2 ? ' disabled' : '') + '>' +
        '<svg aria-hidden="true"><use href="#i-chevron"/></svg></button>' +
    '</div>';
}

function captionHtml({ sel, slot, poster }: SelectedView): string {
  return slot.links.length
    ? slot.links.map(function (l) {
        if (sharedFile(l)) return sharedFileHtml(l);
        return '<div class="scene-gallery-line"><span class="scene-gallery-host">' + escapeHtml((ports as GalleryOverlayPorts).video.hostLabel(l)) + '</span>' +
          '<button type="button" class="scene-gallery-link' + (l.href ? '' : ' is-file') + '" data-gact="link" data-key="' +
          escapeHtml(videoLinkKey(l)) + '" title="' + escapeHtml(l.href || l.name) + '">' + escapeHtml(videoLinkLabel(l)) + '</button></div>';
      }).join("")
    : '<div class="scene-gallery-line is-name">' + escapeHtml(slot.name || (poster ? "" : "Picture " + (sel + 1))) + '</div>';
}

function actionsHtml({ slots, shown, sel, slot, poster, still }: SelectedView, fetching: string | null | undefined): string {
  const openLink = poster || slot.links[0] || null;
  const retry = poster && !still && !galleryAtAddLimit(slots) && (ports as GalleryOverlayPorts).video.canFetchThumbnail(poster.href) && (ports as GalleryOverlayPorts).video.thumbnailsAllowed()
    ? '<button type="button" class="btn-outline" data-gact="retry-thumb" data-key="' + escapeHtml(videoLinkKey(poster)) + '"' +
      (fetching === videoLinkKey(poster) ? ' disabled aria-busy="true"' : '') + '>Retry thumbnail</button>'
    : '';
  const annotate = poster || !slot.ref ? '' :
    '<button type="button" class="btn-outline" data-gact="annotate">' + PEN_ICON +
      (slot.annotation ? 'Edit annotations' : 'Annotate') + '</button>' +
    (slot.annotation ? '<button type="button" class="btn-outline" data-gact="unannotate" title="Go back to the picture as it was">Remove annotations</button>' : '');
  const fixed = fixedGalleryCover(slots[0]);
  const mediaButtons = !hasMedia(slot) ? "" :
    '<button type="button" class="btn-outline" data-gact="cover"' + (sel === 0 || fixed ? ' disabled' : '') + '>' + COVER_ICON + 'Make cover</button>' +
    '<button type="button" class="scene-gallery-remove" data-gact="remove">Remove</button>';
  const buttons =
    (openLink && !sharedFile(openLink) ? openButtonHtml(openLink) : '') +
    (slot.links.some(link => sharedFile(link) && sharedMediaLink(link)) && (ports as GalleryOverlayPorts).sharedMedia.request()
      ? '<button type="button" class="btn-outline" data-gact="media-folder">Choose media folder…</button>' : '') + retry + annotate + mediaButtons;
  const hint = shown.filter(i => i || !fixed).length < 2 ? '' :
    '<p class="scene-gallery-hint"><svg aria-hidden="true"><use href="#i-grip"/></svg>Drag to reorder</p>';
  return hint || buttons
    ? '<div class="scene-gallery-actions">' + hint + '<div class="scene-gallery-buttons">' + buttons + '</div></div>'
    : '';
}

function gridHtml({ slots, shown, sel }: SelectedView, videosOnly: boolean, limitNotice: string): string {
  const n = slots.length;
  const fixed = fixedGalleryCover(slots[0]);
  let grid = '<ol class="scene-gallery-grid" aria-label="All pictures and videos">';
  shown.forEach(function (i, k) {
    const s = slots[i] as Slot;
    if (n === 1 && !hasMedia(s)) return;
    const p = slotPoster(s);
    const kind = p ? "Video " : s.ref || s.dataUrl ? "Picture " : "Links ";
    grid += '<li><button type="button" class="scene-gallery-grid-tile' + (i === sel ? ' is-selected' : '') + (p ? ' is-video' : '') +
      '" data-gact="pick" data-slot="' + i + '" draggable="' + !!(i || !fixed) + '"' +
      ' aria-label="' + escapeHtml(kind + (i + 1) + (p ? ": " + videoLinkLabel(p) : s.name ? ": " + s.name : "")) + '"' +
      (i === sel ? ' aria-current="true"' : '') + '>' +
      (ports as GalleryOverlayPorts).render.slotPictureHtml(s) + (p ? (ports as GalleryOverlayPorts).render.badgeHtml(false) : '') + '<span class="scene-gallery-num">' + (i + 1) + '</span></button></li>';
    if (!videosOnly && n > 4 && k === 2) {
      grid += '<li class="scene-gallery-divider" aria-hidden="true"><span>behind</span> ' +
        '<span class="scene-gallery-divider-count">+' + (n - 3) + '</span></li>';
    }
  });
  if (!videosOnly) {
    grid += '<li><button type="button" class="scene-gallery-grid-tile is-add" data-gact="add" aria-label="Add a picture"' +
      (limitNotice ? ' disabled' : '') + '>' +
      '<svg aria-hidden="true"><use href="#i-plus"/></svg></button></li>';
  }
  return grid + '</ol>';
}

function paint(followSelection = false) {
  const active = view as GalleryView;
  const slots = rowSlots((rowOf(active.rowId) as { row: unknown; index: number; }).row);
  const shown = settleSelection(active, slots, followSelection);

  const beat = (ports as GalleryOverlayPorts).document.numbering().beats[active.rowId]?.full ?? "";
  const limitNotice = galleryLimitNotice(beat, slots);
  (document.getElementById("gallery-title") as HTMLElement).textContent = "Beat " + beat + " · Visual";
  const summary = summaryHtml(slots, active.videos, limitNotice);
  if (summary !== paintedSummary) (document.getElementById("gallery-summary") as HTMLElement).innerHTML = paintedSummary = summary;

  const item = selectedView(active, slots, shown);
  const { slot, playing } = item;
  const about = aboutSelected(item);
  const preview = previewHtml(item, about);
  const rest = '<div class="scene-gallery-preview-caption">' + captionHtml(item) + '</div>' +
    actionsHtml(item, active.fetching) + gridHtml(item, active.videos, limitNotice);
  if (preview + rest === painted) { checkSharedFiles(slot.links); return; }
  painted = preview + rest;
  const before = modal().querySelector<HTMLElement>(".scene-gallery-grid");
  const scrolled = before ? before.scrollTop : 0;
  const body = document.getElementById("gallery-body");
  const livePic = playing ? (body as HTMLElement).querySelector<HTMLElement>(".scene-gallery-preview-pic.is-playing") : null;
  const livePreview = livePic && livePic.getAttribute("data-play") === playing ? livePic.parentNode as HTMLElement | null : null;
  if (livePreview && livePreview.parentNode === body) {
    while (livePreview.previousSibling) (body as HTMLElement).removeChild(livePreview.previousSibling);
    while (livePreview.nextSibling) (body as HTMLElement).removeChild(livePreview.nextSibling);
    livePreview.insertAdjacentHTML("afterend", rest);
    Array.prototype.forEach.call(livePreview.querySelectorAll(".scene-gallery-step"), function (b: HTMLButtonElement) { b.disabled = shown.length < 2; });
    (livePic as HTMLElement).setAttribute("aria-label", about);
  } else {
    (body as HTMLElement).innerHTML = preview + rest;
  }
  const after = modal().querySelector<HTMLElement>(".scene-gallery-grid");
  (after as HTMLElement).scrollTop = scrolled;
  revealPicked(after);
  checkSharedFiles(slot.links);
}

function sharedFile(link: VideoLink): boolean {
  return !link.href && !!ports?.sharedMedia.active();
}

function sharedFileHtml(link: VideoLink): string {
  const label = escapeHtml(localFileLabel(link));
  const request = (ports as GalleryOverlayPorts).sharedMedia.request();
  const status = !request ? LOCAL_FILE_BROWSER_GUIDANCE
    : sharedMediaLink(link) ? '<span data-media-status>Checking this device…</span>' : " — local file details unavailable.";
  return '<div class="scene-gallery-line is-local-file"><span>' + label + '</span>' + status + '</div>';
}

function checkSharedFiles(links: readonly VideoLink[]): void {
  const request = ports?.sharedMedia.request();
  if (!request || !view) return;
  const files = links.filter(sharedFile).map(sharedMediaLink).filter(file => file !== null);
  if (!files.length) return;
  const statuses = modal().querySelectorAll<HTMLElement>("[data-media-status]");
  const asked = ++statusRequest;
  statuses.forEach(status => { newestStatus.set(status, asked); });
  function show(available?: readonly boolean[]): void {
    statuses.forEach((status, index) => {
      const file = files[index];
      if (!status.isConnected || !file || newestStatus.get(status) !== asked) return;
      const found = available?.[index];
      const label = found === undefined ? "Could not check this device " : found ? "" : "Not on this device ";
      const html = label +
        '<button type="button" class="btn-outline" data-gact="media-' + (found ? "open" : "locate") + '" data-key="' +
        escapeHtml(videoLinkKey(file)) + '">' + (found ? "Open file" : "Locate…") + '</button>' +
        (found ? ' <button type="button" class="btn-outline" data-gact="media-locate" data-key="' +
          escapeHtml(videoLinkKey(file)) + '">Relink…</button>' : '');
      if (fileStatuses.get(status) === html) return;
      fileStatuses.set(status, html);
      status.innerHTML = html;
    });
  }
  void request("status", files).then(result => show(result.outcome === "ok" ? result.available : undefined), () => show());
}

async function useSharedMedia(operation: Exclude<SharedMediaOperation, "status">, key: string | null): Promise<void> {
  const overlay = view;
  const current = ports;
  const request = current?.sharedMedia.request();
  if (!overlay || !current || !request || overlay.mediaBusy) return;
  const doc = current.document.current();
  const rows = operation === "folder" ? doc?.rows ?? [] : [rowOf(overlay.rowId)?.row];
  const files = rows.flatMap(row => rowSlots(row).flatMap((slot, index) =>
    operation === "folder" || index === overlay.sel ? slot.links.map(sharedMediaLink).filter(file => file !== null) : []));
  const selected = operation === "folder" ? [...new Map(files.filter(file => file.size !== undefined)
    .map(file => [videoLinkKey(file), file])).values()]
    : files.filter(file => videoLinkKey(file) === key);
  if (!selected.length) {
    if (operation === "folder") current.notices.show("No file links have a recorded size.");
    return;
  }
  const ownership = current.ownership.capture();
  overlay.mediaBusy = true;
  try {
    const result = await request(operation, selected).catch(() => ({ outcome: "failed" } as const));
    if (ports !== current || !current.ownership.stillOwns(ownership)) return;
    if (result.outcome === "failed") current.notices.show("Could not " + (operation === "open" ? "open the file." : "link the file on this device."), "warn");
    if (result.outcome === "no-matches") current.notices.show("No missing files matched this folder.");
    if (result.outcome === "missing") current.notices.show("This file is no longer where it was.", "warn");
    if (view === overlay && result.outcome !== "cancelled") refreshGalleryOverlay();
  } finally { overlay.mediaBusy = false; }
}

const OPEN_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4.5h5.5V10M19.5 4.5L11 13M17.5 14v4.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V8.5A1.5 1.5 0 0 1 6 7h4.5"/></svg>';
const COVER_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3.5" y="5" width="10" height="14" rx="1.5"/>' +
  '<rect x="16" y="5" width="4.5" height="6" rx="1"/><rect x="16" y="13" width="4.5" height="6" rx="1"/></svg>';
const PEN_ICON = '<svg aria-hidden="true"><use href="#i-pen"/></svg>';

function openButtonHtml(l: VideoLink) {
  const title = l.href
    ? "Opens " + videoLinkLabel(l) + ((ports as GalleryOverlayPorts).desktop() ? " in your web browser" : " in a new tab")
    : isOtherFileLink(l) ? "Opens " + l.name + " (desktop app)"
    : "Plays " + l.name + " in your computer’s video player (desktop app)";
  return '<button type="button" class="btn-outline" data-gact="open" data-key="' + escapeHtml(videoLinkKey(l)) +
    '" title="' + escapeHtml(title) + '">' + OPEN_ICON + (l.href ? "Open link" : "Open file") + '</button>';
}

function clipScope(slot: Slot) {
  return { rowId: (view as GalleryView).rowId, posterSha: slotOriginal(slot)?.sha256 };
}

function playingKey(poster: VideoLink | null | undefined, slot: Slot) {
  return poster && !poster.href && !poster.location
    ? JSON.stringify([locatedVideoKey(poster), slotOriginal(slot)?.sha256]) : locatedVideoKey(poster);
}

function playState(poster: VideoLink | null | undefined, slot: Slot): GalleryPlay | null {
  if (!poster) return null;
  const key = videoLinkKey(poster);
  if (poster.href) {
    const v = embeddableVideo(poster);
    if (!v) return null;
    const why = (view as GalleryView).refused === key ? "The player couldn’t load here." : (ports as GalleryOverlayPorts).video.embedRefusal(v);
    return why ? { note: why } : { can: true, embed: v };
  }
  if (sharedFile(poster)) return null;
  if ((ports as GalleryOverlayPorts).sessionVideos.has(poster, clipScope(slot))) return { can: true, file: true };
  return { note: "Only this video’s name is kept, so it can’t play here. Drop the file on this beat again to play it." };
}

function hostName(play: GalleryPlay) {
  return play.embed && play.embed.host === "vimeo" ? "Vimeo" : "YouTube";
}

function playButtonHtml(poster: VideoLink, play: GalleryPlay) {
  const label = videoLinkLabel(poster);
  const title = play.file ? "Play it here"
    : "Play it here. This loads " + hostName(play) + "’s player — nothing is asked of " + hostName(play) + " before you press play.";
  return '<button type="button" class="scene-gallery-playbtn" data-gact="play" aria-label="' + escapeHtml("Play " + label + " here") +
    '" title="' + escapeHtml(title) + '"><span aria-hidden="true"></span></button>';
}

function playerHtml(poster: VideoLink, play: GalleryPlay, slot: Slot) {
  if (play.file) {
    const url = (ports as GalleryOverlayPorts).sessionVideos.url(poster, clipScope(slot));
    return url ? '<video class="scene-gallery-player" src="' + escapeHtml(url) + '" controls autoplay playsinline></video>'
      : noteHtml(poster, "This video couldn’t be read here.");
  }
  const p = (ports as GalleryOverlayPorts).video.playerSrc(play.embed);
  if (!p) return noteHtml(poster, "The player couldn’t load here.");
  return '<iframe class="scene-gallery-player" src="' + escapeHtml(p.src) + '" data-src="' + escapeHtml(p.real) + '"' +
    ' title="' + escapeHtml(hostName(play) + " player: " + videoLinkLabel(poster)) + '"' +
    ' allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerpolicy="strict-origin-when-cross-origin"' +
    ' sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"></iframe>';
}

function noteHtml(poster: VideoLink, text: string) {
  return '<div class="scene-gallery-note"><p>' + escapeHtml(text) + '</p>' +
    '<button type="button" class="btn-outline is-small" data-gact="open" data-key="' + escapeHtml(videoLinkKey(poster)) + '">' +
    OPEN_ICON + (poster.href ? "Open link" : "Open file") + '</button></div>';
}

function startPlaying() {
  const slot = rowSlots((rowOf((view as GalleryView).rowId) as { row: unknown; index: number; }).row)[(view as GalleryView).sel];
  if (!slot) return;
  const poster = slotPoster(slot);
  const play = playState(poster, slot);
  if (!play || !play.can) return;
  (view as GalleryView).playing = playingKey(poster, slot);
  paint();
  const player = modal().querySelector<HTMLElement>(".scene-gallery-player");
  if (player) { try { player.focus({ preventScroll: true }); } catch (e) { } }
}

function hasThumbnail(rowId: string, key: string) {
  const got = rowOf(rowId);
  return !!got && rowSlots(got.row).some(function (s) {
    return !!s.ref && s.links.some(function (l) { return !!l.poster && videoLinkKey(l) === key; });
  });
}

function retryThumbnail() {
  const rowId = (view as GalleryView).rowId;
  const slot = rowSlots((rowOf(rowId) as { row: unknown; index: number; }).row)[(view as GalleryView).sel];
  const poster = slot && slotPoster(slot as Slot);
  if (!poster || !poster.href) return;
  const key = videoLinkKey(poster);
  const ctx = (ports as GalleryOverlayPorts).ownership.capture();
  (view as GalleryView).fetching = key;
  paint();
  (ports as GalleryOverlayPorts).video.fetchThumbnail(poster.href).then(function (rec) {
    if (view && (view as GalleryView).fetching === key) (view as GalleryView).fetching = null;
    if (!sameScript((ports as GalleryOverlayPorts).ownership, ctx)) {
      if (view) refreshGalleryOverlay();
      return;
    }
    const run = rec && rowOf(rowId) ? (ports as GalleryOverlayPorts).cells.editGallery(rowId, "Thumbnail added", function (row) { return setVideoThumbnail(row, key, rec); }) : null;
    if (!run?.held && !run?.changed && !hasThumbnail(rowId, key)) (ports as GalleryOverlayPorts).notices.show("Could not get this video’s thumbnail — you may be offline, or the video is private or gone.", "warn");
    if (view && (view as GalleryView).rowId === rowId) refreshGalleryOverlay();
  });
}

function revealPicked(grid: Element | null) {
  const tile = grid && grid.querySelector<HTMLElement>(".scene-gallery-grid-tile.is-selected");
  if (!tile) return;
  const g = grid.getBoundingClientRect();
  const t = tile.getBoundingClientRect();
  const room = 4;
  if (t.top - room < g.top) grid.scrollTop -= g.top - t.top + room;
  else if (t.bottom + room > g.bottom) grid.scrollTop += t.bottom - g.bottom + room;
}

export function announceGalleryEdit(msg: string, before: unknown) {
  const entry = (ports as GalleryOverlayPorts).undo.last();
  (ports as GalleryOverlayPorts).undo.breakCoalescing();
  if (!entry || entry === before) (ports as GalleryOverlayPorts).notices.show(msg, "ok");
  else offerGalleryUndo(msg, entry);
}

export function offerGalleryUndo(msg: string, entry: unknown) {
  const edited = view ? { rowId: view.rowId, sel: view.sel } : null;
  (ports as GalleryOverlayPorts).notices.showAction(msg, "ok", "Undo", function () {
    const undone = (ports as GalleryOverlayPorts).undo.last() === entry;
    if (undone) (ports as GalleryOverlayPorts).undo.undo();
    else (ports as GalleryOverlayPorts).notices.show("Something else has changed since — Ctrl+Z undoes one step at a time.", "warn");
    focusAfterToast(undone ? edited : null);
  });
}

function focusAfterToast(edited: { rowId: string; sel: number } | null) {
  if (!view) return;
  const got = rowOf(view.rowId);
  if (!zoom?.isOpen() && got && edited && edited.rowId === view.rowId) {
    const slots = rowSlots(got.row);
    const slot = slots[edited.sel];
    if (slot && shownSlots(slots).includes(edited.sel)) view.selectedKey = itemKey(slot);
  }
  refreshGalleryOverlay();
  if (!view) return;
  if (zoom?.isOpen()) zoom.element().focus({ preventScroll: true });
  else focusSelection();
}

function pick(i: number) {
  (view as GalleryView).sel = i;
  paint();
  focusSelection();
}

function step(by: number) {
  const slots = rowSlots((rowOf((view as GalleryView).rowId) as { row: unknown; index: number; }).row);
  const shown = shownSlots(slots);
  const k = shown.indexOf((view as GalleryView).sel);
  pick(shown[(k + by + shown.length) % shown.length] as number);
}

function moveTo(from: number, to: number) {
  if (from === to) return;
  const rowId = (view as GalleryView).rowId;
  const slot = rowSlots(rowOf(rowId)?.row)[from];
  if (slot && (ports as GalleryOverlayPorts).cells.editGallery(rowId, "Moved to " + (to + 1), function (row) { return moveGallerySlot(row, from, to); }).changed) {
    (view as GalleryView).selectedKey = itemKey(slot);
    refreshGalleryOverlay();
  }
}

// why: the script can change before the window redraws, so an edit finds the selected item by its key, not its place
function selectedItem({ rowId, selectedKey }: GalleryView) {
  const slots = rowSlots(rowOf(rowId)?.row);
  const at = slots.findIndex(slot => itemKey(slot) === selectedKey);
  return { rowId, slots, at, slot: slots[at] };
}

function makeCover() {
  const { rowId, at } = selectedItem(view as GalleryView);
  if (at <= 0) return;
  if ((ports as GalleryOverlayPorts).cells.editGallery(rowId, "Made the cover", function (row) { return moveGallerySlot(row, at, 0); }).changed) {
    refreshGalleryOverlay();
  }
}

function removeSelected() {
  const { rowId, at, slot } = selectedItem(view as GalleryView);
  if (!slot || !hasMedia(slot)) { refreshGalleryOverlay(); return; }
  const what = slotPoster(slot) ? "Video" : "Picture";
  if ((ports as GalleryOverlayPorts).cells.editGallery(rowId, what + " removed", function (row) { return removeGallerySlot(row, at); }).held) return;
  if (view) {
    const slots = rowSlots(rowOf(rowId)?.row);
    const neighbour = slots[shownAtOrBefore(shownSlots(slots), Math.max(0, at - 1))];
    view.sel = Math.max(0, at - 1);
    view.selectedKey = neighbour && itemKey(neighbour);
    refreshGalleryOverlay();
  }
}

function removeAnnotations() {
  const { rowId, at, slot } = selectedItem(view as GalleryView);
  if (!slot || !slot.annotation) { refreshGalleryOverlay(); return; }
  const original = slot.annotation.imageRef;
  const run = (ports as GalleryOverlayPorts).cells.editGallery(rowId, "Annotations removed", function (row) { return annotateGallerySlot(row, at, null, original, []); });
  if (run.held) return;
  if (!run.changed) {
    (ports as GalleryOverlayPorts).notices.show("Could not go back to the original — the gallery already shows that picture.", "warn");
    refreshGalleryOverlay();
    return;
  }
  if (view && view.rowId === rowId) {
    view.sel = at;
    view.selectedKey = itemKey({ ...slot, ref: original, annotation: null });
    refreshGalleryOverlay();
  }
  const btn = modal().querySelector<HTMLElement>('[data-gact="annotate"]');
  if (btn) btn.focus({ preventScroll: true });
}

function onClick(e: MouseEvent) {
  if ((e.target as Element) === modal()) { closeGalleryOverlay(); return; }
  const el = (e.target as Element).closest<HTMLButtonElement>("[data-gact]");
  if (!el || !view || el.disabled) return;
  const act = el.getAttribute("data-gact");
  if (act === "prev") step(-1);
  else if (act === "next") step(1);
  else if (act === "pick") pick(Number(el.getAttribute("data-slot")));
  else if (act === "cover") makeCover();
  else if (act === "remove") removeSelected();
  else if (act === "annotate") (ports as GalleryOverlayPorts).actions.invoke("annotate-picture", "button", { rowId: (view as GalleryView).rowId, slot: (view as GalleryView).sel });
  else if (act === "unannotate") removeAnnotations();
  else if (act === "all") { (view as GalleryView).videos = false; paint(); }
  else if (act === "play") startPlaying();
  else if (act === "zoom") zoom?.open();
  else if (act === "retry-thumb") retryThumbnail();
  else if (act === "media-open" || act === "media-locate" || act === "media-folder")
    void useSharedMedia(act === "media-open" ? "open" : act === "media-locate" ? "locate" : "folder", el.getAttribute("data-key"));
  else if (act === "open" || act === "link") (ports as GalleryOverlayPorts).actions.invoke("open-picture-link", "button", { rowId: (view as GalleryView).rowId, slot: (view as GalleryView).sel, key: el.getAttribute("data-key") });
  else if (act === "add") (ports as GalleryOverlayPorts).pickPicture((view as GalleryView).rowId);
}

function onKeydown(e: KeyboardEvent) {
  if (!view) return;
  if (zoom?.isOpen()) { zoom.onKeydown(e); return; }
  if ((e.key === "Enter" || e.key === " ") && (e.target as Element) && (e.target as Element).classList &&
      (e.target as Element).classList.contains("is-zoomable") && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    zoom?.open();
    return;
  }
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeGalleryOverlay(); return; }
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if ((e.target as Element) && (e.target as Element).classList && (e.target as Element).classList.contains("scene-gallery-player")) return;
  if (e.key === "Tab") { handleDialogKey(e, modal().querySelector<HTMLElement>(".modal-panel") as HTMLElement, closeGalleryOverlay); return; }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    const by = e.key === "ArrowRight" ? 1 : -1;
    if (e.shiftKey) {
      const { slots, at } = selectedItem(view);
      if (at === -1) { refreshGalleryOverlay(); return; }
      const shown = shownSlots(slots);
      const k = shown.indexOf(at);
      const to = k === -1 ? undefined : shown[k + by];
      if (to !== undefined) moveTo(at, to);
    } else {
      step(by);
    }
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    removeSelected();
  }
}

function onDragStart(e: DragEvent) {
  const tile = (e.target as Element).closest && (e.target as Element).closest('.scene-gallery-grid-tile[data-gact="pick"]');
  if (!tile || !view) return;
  if (tile.getAttribute("draggable") === "false") { e.preventDefault(); return; }
  dragFrom = view.slotKeys[Number(tile.getAttribute("data-slot"))] ?? null;
  try { (e.dataTransfer as DataTransfer).effectAllowed = "move"; (e.dataTransfer as DataTransfer).setData("text/plain", ""); } catch (err) {}
}

function onDragOver(e: DragEvent) {
  if (dragFrom === null) return;
  const tile = (e.target as Element).closest && (e.target as Element).closest('.scene-gallery-grid-tile[data-gact="pick"]');
  if (!tile || tile.getAttribute("draggable") === "false") return;
  e.preventDefault();
  e.stopPropagation();
  try { (e.dataTransfer as DataTransfer).dropEffect = "move"; } catch (err) {}
}

function onDrop(e: DragEvent) {
  if (dragFrom === null) return;
  e.preventDefault();
  e.stopPropagation();
  const tile = (e.target as Element).closest && (e.target as Element).closest('.scene-gallery-grid-tile[data-gact="pick"]');
  const key = dragFrom;
  dragFrom = null;
  if (!tile || !view) return;
  const target = view.slotKeys[Number(tile.getAttribute("data-slot"))];
  const keys = rowSlots(rowOf(view.rowId)?.row).map(itemKey);
  const from = keys.indexOf(key), to = target === undefined ? -1 : keys.indexOf(target);
  if (from !== -1 && to !== -1) moveTo(from, to);
}

export function startGalleryOverlay(given: GalleryOverlayPorts): GalleryOverlayMount {
  ports = given;
  view = null;
  returnFocus = null;
  dragFrom = null;
  zoom = null;
  hold = null;
  painted = paintedSummary = "";
  const offs: (() => void)[] = [];
  let disposed = false;
  const owner = { dispose: function () {
    if (disposed) return;
    disposed = true;
    hold?.release();
    hold = null;
    while (offs.length) (offs.pop() as () => void)();
    ports = null;
  } };
  function listen<K extends keyof GlobalEventHandlersEventMap>(target: HTMLElement | Document | Window, type: K, fn: (event: GlobalEventHandlersEventMap[K]) => void, opts?: AddEventListenerOptions) {
    target.addEventListener(type, fn as EventListener, opts);
    offs.push(function () { target.removeEventListener(type, fn as EventListener, opts); });
  }
  const m = modal();
  if (!m) return owner;
  listen(m, "click", onClick);
  listen(m, "keydown", onKeydown);
  listen(m, "dragstart", onDragStart);
  listen(m, "dragover", onDragOver);
  listen(m, "drop", onDrop);
  listen(m, "dragend", function () { dragFrom = null; });
  listen(document.getElementById("gallery-close") as HTMLElement, "click", closeGalleryOverlay);
  zoom = createGalleryZoom({
    context: () => {
      if (!view) return null;
      const got = rowOf(view.rowId);
      if (!got) return null;
      const slots = rowSlots(got.row);
      return { slots, shown: shownSlots(slots), selected: view.sel };
    },
    pictureHtml: (slot) => (ports as GalleryOverlayPorts).render.slotPictureHtml(slot),
    select: (slotIndex) => {
      (view as GalleryView).sel = slotIndex;
      paint();
    },
    returnFocus: () => {
      const pic = modal().querySelector<HTMLElement>(".scene-gallery-preview-pic.is-zoomable");
      if (pic) pic.focus({ preventScroll: true });
    }
  });
  offs.push(() => { zoom?.dispose(); zoom = null; });
  listen(document, "securitypolicyviolation", function (e: SecurityPolicyViolationEvent) {
    if (!view || !(view as GalleryView).playing) return;
    if (!/^(frame-src|child-src|default-src)/.test(e.effectiveDirective || e.violatedDirective || "")) return;
    (view as GalleryView).refused = (view as GalleryView).playing;
    (view as GalleryView).playing = null;
    paint();
  });
  offs.push((ports as GalleryOverlayPorts).changes.onChange(function (change) {
    if (change.name === "videoThumbs") refreshGalleryOverlay();
  }, { elsewhere: false }));
  return owner;
}
