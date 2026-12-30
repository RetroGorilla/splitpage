import type { CellClipboardPorts } from "./ports.ts";
import { htmlWithoutSpots } from "../common/dom.ts";
import type { Attachment, AttachedCount, BrollScope, ClipboardPorts, OtherFileAttachment, PasteRequest, Pasted, VideoFileAttachment } from "../../application/commands/clipboard.ts";
import { ATTACHABLE_FILE, VIDEO_FILE_EXT } from "../../../shared/video-path.ts";
import type { CellInput, NormalizeOptions, Run } from "../../core/text/runs.ts";
import type { VideoFiles, VideoPosterFrame } from "../../application/media/video-files.ts";
import type { VideoLink } from "../../core/document/gallery.ts";
import type { StoredImageRef } from "../../core/document/text-policy.ts";

type ClipboardOptions = NormalizeOptions & {
  extractMedia?: boolean;
  keepComments?: boolean | undefined;
  nonce?: string | null | undefined;
  skipImages?: boolean | undefined;
  cleanLinks?: boolean | undefined;
  original?: string | undefined;
  listLabels?: boolean | undefined;
};
export interface ClipboardMediaInput {
  attach?: Attachment[] | undefined;
  skipImages?: boolean | undefined;
  lost?: number | undefined;
}
export interface ClipboardMediaReader {
  frame?: ((file: File) => Promise<VideoPosterFrame | null>) | undefined;
  grant?: VideoFiles["grant"] | undefined;
  record?: ((file: File, link: VideoLink, posterSha?: string) => void) | undefined;
  path?: ((file: File) => string | null) | undefined;
}
interface CellPasteResult {
  done: boolean;
  cellEl: Element;
  media: number;
  lost: number;
  attached: AttachedCount | null;
  rowIndex: number;
  field: string | null;
  movedComments: boolean;
  untagged?: string | null;
}
type PasteTarget = Pick<PasteRequest, "rowId" | "field"> & { rest: readonly Run[] };

import { rowIndexOf } from "../../core/document/rows.ts";
import { cellLength, commentIds, normalizeCell } from "../../core/text/runs.ts";
import { sliceCell } from "../../core/text/edits.ts";
import type { PasteLines } from "../../core/text/edits.ts";
import { clipboardContent, clipboardEndsInBlock, clipboardInlineSpaces, layoutClipboardBlocks } from "../common/clipboard-blocks.ts";
import { emojiPicturesToText, tidyClipboardHtml } from "../common/clipboard-html.ts";
import { inheritOpenedTags } from "../common/clipboard-tags.ts";
import { givesAddresses, holdsCellWords, losesSplitWords, visibleLinks } from "./plain-words.ts";
import { pastedTagRemovalNotice, pastedTagWords } from "../../core/production/tag-rename.ts";
import type { PastedTagRemoval } from "../../core/production/tag-rename.ts";
import { flattenDirections } from "../../core/text/directions.ts";
import { isSelectionField } from "../../core/text/selection.ts";
import { autoLinkCell } from "../../core/text/links.ts";
import { toHtml } from "../../core/text/html.ts";
import {
  cutCommand,
  freshBrollIds as freshIds,
  pasteCommand,
  takenBrollIds
} from "../../application/commands/clipboard.ts";
import { safeHref } from "../../core/document/text-policy.ts";
import { normalizeVideoLink } from "../../core/document/gallery.ts";

const CUT_ATTR = "data-splitpage-cut";
const OWN_HTML = /data-splitpage-(?:cut|scenes|flow)\s*=/i;

let ports: CellClipboardPorts | null = null;

function never() { return false; }
function always() { return true; }

export function stripComments(cell: CellInput) {
  return normalizeCell(cell, { hasComment: never });
}

export function clipboardOfCell(cell: CellInput, opts?: ClipboardOptions) {
  opts = opts || {};
  const c = opts.keepComments ? normalizeCell(cell) : stripComments(cell);
  let html = toHtml(c);
  if (opts.nonce) html = "<span " + CUT_ATTR + '="' + String(opts.nonce).replace(/[^A-Za-z0-9]/g, "") + '">' + html + "</span>";
  let text = "";
  flattenDirections(c).forEach(function (r) { text += r.text; });
  return { html: html, text: text.replace(/\u00a0/g, " ") };
}

export function cutNonceIn(html: unknown) {
  const m = new RegExp(CUT_ATTR + "\\s*=\\s*[\"']?([A-Za-z0-9]+)").exec(String(html == null ? "" : html));
  return m ? m[1] as string : null;
}

const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|loom\.com|dailymotion\.com|dai\.ly|wistia\.com|wistia\.net|wi\.st|twitch\.tv|tiktok\.com|streamable\.com|frame\.io|f\.io|vidyard\.com)$/i;
const VIDEO_FILE_PATH = /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i;
const URL_RE = /https?:\/\/[^\s<>"]+/gi;

export function videoLink(href: unknown) {
  const safe = safeHref(String(href == null ? "" : href));
  if (!safe || !/^https?:\/\//i.test(safe)) return null;
  try {
    const u = new URL(safe);
    return (VIDEO_HOSTS.test(u.hostname) || VIDEO_FILE_PATH.test(u.pathname)) && normalizeVideoLink({ href: safe }) ? safe : null;
  } catch (e) { return null; }
}

function urlInText(u: string) {
  return videoLink(u.replace(/[.,;:!?)\]]+$/, ""));
}

function bareUrl(u: string) {
  return String(u).trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "").toLowerCase();
}

function attachKey(item: Attachment) {
  if (item.kind === "image") return "img:" + item.ref.sha256;
  if (item.kind === "video") return "video:" + item.href;
  return "file:" + item.name + ":" + item.size;
}

function addAttachment(list: Attachment[], item: Attachment) {
  const key = attachKey(item);
  if (!list.some(function (x) { return attachKey(x) === key; })) list.push(item);
  return list;
}

export function videoLinksInText(text: unknown) {
  const t = String(text == null ? "" : text);
  const links: string[] = [];
  (t.match(URL_RE) || []).forEach(function (u) {
    const v = urlInText(u);
    if (v && links.indexOf(v) === -1) links.push(v);
  });
  if (!links.length) return { text: t, links: links };
  const rest = t.replace(URL_RE, function (u) { return urlInText(u) ? "" : u; });
  return { text: /\S/.test(rest) ? t : "", links: links };
}

function prepareHtml(html: string, plain: unknown, opts?: ClipboardOptions) {
  opts = opts || {};
  const body = (ports as CellClipboardPorts).text.inertBody(html);
  emojiPicturesToText(body);
  if (opts.extractMedia === false) body.querySelectorAll("img, .video-embed-card").forEach(element => element.remove());
  const attachments = opts.extractMedia === false ? { media: 0, lost: 0, attach: [] } : collectClipboardMedia(body, opts);
  const wordComments = tidyClipboardHtml(body, opts.listLabels);
  const lines = layoutClipboardBlocks(body);
  const spaces = clipboardInlineSpaces(body, () => String(plain ?? ""));
  const endsInBlock = clipboardEndsInBlock(body);
  return { html: body.innerHTML, ...attachments, endsInBlock, lines, spaces, wordComments };
}

function collectClipboardMedia(body: Element, opts: ClipboardOptions) {
  let media = 0, lost = 0;
  const attach: Attachment[] = [];
  const available = new Map<string, StoredImageRef | null>();
  const images = Array.from(body.querySelectorAll("img"), function (el) {
    const ref = opts.skipImages ? null : (ports as CellClipboardPorts).imageRefOf(el);
    if (ref) available.set(ref.sha256, ref);
    return { el: el, ref: ref };
  });
  available.forEach(function (ref, sha) {
    available.set(sha, (ports as CellClipboardPorts).pictures.has(sha) ? ref : null);
  });
  images.forEach(function (image) {
    const el = image.el;
    media++;
    if (!opts.skipImages) {
      const ref = image.ref && available.get(image.ref.sha256);
      if (ref) addAttachment(attach, { kind: "image", ref: ref });
      else lost++;
    }
    if (el.parentNode) el.parentNode.removeChild(el);
  });
  Array.prototype.forEach.call(body.querySelectorAll("a[href]"), function (el: HTMLAnchorElement) {
    if (!el.parentNode) return;
    const card = el.classList.contains("video-embed-card");
    let href = card ? safeHref(el.getAttribute("href") || "") : videoLink(el.getAttribute("href"));
    if (href && !/^https?:/i.test(href)) href = null;
    if (!href && !card) return;
    if (card && href && !normalizeVideoLink({ href: href })) {
      el.removeAttribute("class");
      if (!(el.textContent || "").trim()) el.textContent = href;
      return;
    }
    media++;
    if (href) addAttachment(attach, { kind: "video", href: href });
    const words = (el.textContent || "").trim();
    if (card || !href || !words || bareUrl(words) === bareUrl(href)) el.parentNode.removeChild(el);
  });
  Array.prototype.forEach.call(body.querySelectorAll("video"), function (el: HTMLVideoElement) {
    if (!el.parentNode) return;
    const source = el.querySelector("source[src]");
    const href = safeHref(el.getAttribute("src") || (source ? source.getAttribute("src") : "") || "");
    if (href && /^https?:/i.test(href)) {
      if (!normalizeVideoLink({ href: href })) {
        const link = el.ownerDocument.createElement("a");
        link.setAttribute("href", href);
        link.textContent = href;
        el.parentNode.replaceChild(link, el);
        return;
      }
      addAttachment(attach, { kind: "video", href: href });
    }
    media++;
    el.parentNode.removeChild(el);
  });
  Array.prototype.forEach.call(body.querySelectorAll("picture"), function (el: HTMLPictureElement) {
    if (el.parentNode) el.parentNode.removeChild(el);
  });
  return { media, lost, attach };
}

function decodeHtml(raw: string, text: unknown, opts: ClipboardOptions, fromCut: boolean) {
  const prep = prepareHtml(raw, text, opts);
  const textPort = (ports as CellClipboardPorts).text;
  let cell = textPort.fromHtml(prep.html, { hasComment: fromCut ? (opts.hasComment || always) : never });
  if (!fromCut) cell = autoLinkCell(cell);
  const linked: readonly Run[] = cell;
  if (opts.cleanLinks !== false) cell = textPort.cleanPastedCell(cell);
  return { ...prep, cell, linked };
}

// why: a list number the app writes is no word of either side; plain text must not stand in for an empty cell
export function unnumberedCell(html: string, text: unknown, opts: ClipboardOptions, cell: readonly Run[]): readonly Run[] {
  return /<li[\s>]/i.test(html) ? decodeHtml(html, text, { ...opts, listLabels: false }, false).cell : cell;
}

export function cellFromClipboard(html: unknown, text: unknown, opts?: ClipboardOptions) {
  opts = opts || {};
  let media = 0, lost = 0;
  let attach: Attachment[] = [];
  let cell: Run[] = [], linked: readonly Run[] = [];
  let endsInBlock = false, spaces = "", wordComments = false;
  let lines: PasteLines | null = null;
  let fromCut = false;
  if (html) {
    const raw = String(html);
    fromCut = !!(opts.nonce && cutNonceIn(raw) === opts.nonce);
    const prep = decodeHtml(raw, text, opts, fromCut);
    media = prep.media;
    lost = prep.lost;
    attach = prep.attach;
    cell = prep.cell;
    linked = prep.linked;
    endsInBlock = prep.endsInBlock;
    spaces = prep.spaces;
    lines = prep.lines;
    wordComments = prep.wordComments;
  }
  const plainWords = function () {
    // why: Word's plain text for a selection of review comments alone is the comment text, which the page never showed
    if (wordComments) return "";
    if (opts.extractMedia === false) return String(text ?? "");
    const vt = videoLinksInText(text);
    vt.links.forEach(function (href) { addAttachment(attach, { kind: "video", href: href }); });
    return vt.text;
  };
  let content = clipboardContent(cell, endsInBlock, plainWords, spaces);
  const original = opts.original;
  // why: words that only the plain text holds must reach the script, even without their formatting
  if (original && content.text === null && !wordComments && !OWN_HTML.test(original)) {
    const videos = attach.flatMap(item => item.kind === "video" ? item.href : []);
    const compared = unnumberedCell(String(html), text, opts, content.cell), links = visibleLinks(linked);
    // why: a label or a repeated address may not bring in a plain text that would lose a titled link's address
    const exact = givesAddresses(String(text ?? ""), links), always = exact ? videos : [...videos, ...linked.flatMap(run => run.marks.href ?? [])];
    if (losesSplitWords(() => (ports as CellClipboardPorts).text.inertBody(original), String(text ?? ""), compared, links, always, exact)) {
      const words = plainWords();
      // why: some apps put a placeholder or a file name in the plain text, and it must not replace the HTML's words
      if (words && holdsCellWords(words, compared)) content = clipboardContent([], false, () => words);
    }
  }
  const keptCut = content.text === null && fromCut;
  let pasted = content.cell;
  if (content.text !== null) {
    pasted = autoLinkCell(pasted);
    if (opts.cleanLinks !== false) pasted = (ports as CellClipboardPorts).text.cleanPastedCell(pasted);
  }
  return { ...content, cell: pasted, linked, lines: content.text === null ? lines : null, media: media, lost: lost, attach: attach, fromCut: keptCut, comments: keptCut ? commentIds(pasted) : [] };
}

export function brollIdsTaken(state: BrollScope | null, rowId: PasteRequest["rowId"], field: PasteRequest["field"], rest: readonly Run[] | null, fromCut: boolean) {
  return takenBrollIds(state, rowId, field, rest, fromCut, (ports as CellClipboardPorts).text.cellOf);
}

export function freshBrollIds(cell: readonly Run[], taken: Readonly<Record<string, true>>, mint?: (() => string) | undefined) {
  return freshIds(cell, taken, mint || function () { return (ports as CellClipboardPorts).ids.id("bs"); });
}

function clipboardPorts(): ClipboardPorts {
  return {
    clock: (ports as CellClipboardPorts).edits.text.clock,
    editor: (ports as CellClipboardPorts).edits.text.editor,
    cells: (ports as CellClipboardPorts).edits.text.cells,
    ids: (ports as CellClipboardPorts).ids,
    brollSeed: (ports as CellClipboardPorts).brollSeed
  };
}

let cutNonce: string | null = null;

function holdsDocument() {
  return (ports as CellClipboardPorts).document.read(function (doc) { return !!doc; });
}

function commentAnchoredAs(id: string) {
  return (ports as CellClipboardPorts).document.read(function (doc) {
    return !!doc && (doc.comments || []).some(function (c) {
      return c.kind !== "conflict" && (c.anchorId || c.id) === id;
    });
  });
}

function anchoredInText(id: string, target: PasteTarget) {
  return (ports as CellClipboardPorts).document.read(function (doc) {
    return !!doc && doc.rows.some(function (row) {
      return ["visualText", "audioText"].some(function (field) {
        const cell = target.rowId === row.id && target.field === field ? target.rest : (ports as CellClipboardPorts).text.cellOf(typeof row[field as string] === "string" ? row[field as string] : "");
        return commentIds(cell).indexOf(id) !== -1;
      });
    });
  });
}

export function readCellPaste(html: unknown, text: unknown, nonce: string | null, outside: () => PasteTarget,
  options: Pick<ClipboardOptions, "skipImages" | "cleanLinks" | "extractMedia" | "original"> = {}) {
  let target: PasteTarget | null = null;
  const hasComment = (id: string) => commentAnchoredAs(id) && !anchoredInText(id, target ??= outside());
  return cellFromClipboard(html, text, { ...options, nonce, hasComment });
}

export function visualPasteComments(html: string, runs: readonly Run[], rowId: string | null, rest: readonly Run[]) {
  if (!commentIds(runs).length) return { runs };
  const nonce = cutNonce;
  if (!nonce || cutNonceIn(html) !== nonce) return { runs: stripComments(runs) };
  const target = { rowId, field: "visualText", rest };
  return {
    runs: normalizeCell(runs, { hasComment: id => commentAnchoredAs(id) && !anchoredInText(id, target) }),
    consume: () => { if (cutNonce === nonce) cutNonce = null; }
  };
}

function liveCellHtml(cellEl: Element) {
  return (ports as CellClipboardPorts).text.storedHtmlFromDom(htmlWithoutSpots(cellEl));
}

function outsideSelection(cellEl: Element) {
  const cell = (ports as CellClipboardPorts).text.fromHtml(liveCellHtml(cellEl));
  const sel = (ports as CellClipboardPorts).selection(cellEl);
  if (!sel) return cell;
  const len = cellLength(cell);
  return sliceCell(cell, 0, Math.min(sel.from, len)).concat(sliceCell(cell, Math.min(sel.to, len), len));
}

export function copyFromCell(e: Pick<ClipboardEvent, "clipboardData" | "preventDefault">, cellEl: Element, cut: boolean) {
  const cd = e.clipboardData;
  const field = cellEl.getAttribute("data-field");
  if (!cd || !holdsDocument() || !isSelectionField(field) || (ports as CellClipboardPorts).document.read(function (doc) { return rowIndexOf(doc, cellEl.getAttribute("data-id")); }) === -1) return false;
  const html = liveCellHtml(cellEl);
  if (/<img|video-embed-card/.test(html)) return false;
  const sel = (ports as CellClipboardPorts).selection(cellEl);
  if (!sel || sel.from === sel.to) return false;
  const moving = cut;
  const nonce = moving ? (ports as CellClipboardPorts).nonce() : null;
  const out = clipboardOfCell(sliceCell((ports as CellClipboardPorts).text.fromHtml(html), sel.from, sel.to), { keepComments: moving, nonce: nonce });
  cd.setData("text/html", out.html);
  cd.setData("text/plain", out.text);
  e.preventDefault();
  if (!moving) return true;
  cutSelection(cellEl);
  cutNonce = nonce;
  return true;
}

function storedField(rowId: PasteRequest["rowId"], field: PasteRequest["field"]) {
  return (ports as CellClipboardPorts).document.read(function (doc) {
    const row = doc && doc.rows.find(function (r) { return r.id === rowId; });
    return row && row[field as string] ? row[field as string] : "";
  });
}

function caretOf(caret: number | null) {
  return caret === null ? null : { from: caret, to: caret };
}

function cutSelection(cellEl: Element) {
  (ports as CellClipboardPorts).paintGuard.whileShown(function () { cutShown(cellEl); });
}

function cutShown(cellEl: Element) {
  const open = (ports as CellClipboardPorts).cells.open(cellEl);
  if (!open || !open.sel || open.sel.from === open.sel.to) return;
  const cut = cutCommand(open.rowId, open.field, open.sel, clipboardPorts());
  const outcome = (ports as CellClipboardPorts).edits.run(cut.command);
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind === "rejected") return;
  (ports as CellClipboardPorts).cells.close(cellEl, storedField(open.rowId, open.field), caretOf(cut.report().caret));
}

export function pasteIntoCell(cellEl: Element, html: unknown, text: unknown, extra?: ClipboardMediaInput | null, cleanLinks = true) {
  return (ports as CellClipboardPorts).paintGuard.whileShown(function () { return pasteShown(cellEl, html, text, extra, cleanLinks); });
}

function pasteShown(cellEl: Element, html: unknown, text: unknown, extra?: ClipboardMediaInput | null, cleanLinks = true) {
  extra = extra || {};
  const got = readCellPaste(html, text, cutNonce, () => ({ rowId: cellEl.getAttribute("data-id"),
    field: cellEl.getAttribute("data-field"), rest: outsideSelection(cellEl) }), { skipImages: !!extra.skipImages, cleanLinks, original: String(html ?? "") });
  const attach = (extra.attach || []).slice();
  got.attach.forEach(function (item) { addAttachment(attach, item); });
  const rowId = cellEl.getAttribute("data-id");
  const field = cellEl.getAttribute("data-field");
  const result: CellPasteResult = { done: true, cellEl: cellEl, media: got.media, lost: got.lost, attached: null,
                 rowIndex: (ports as CellClipboardPorts).document.read(function (doc) { return rowIndexOf(doc, rowId); }), field: field, movedComments: false };
  if (!cellLength(got.cell)) {
    if (!attach.length || result.rowIndex === -1) return result;
    (ports as CellClipboardPorts).undo.breakCoalescing();
    const gallery = pasteCommand({ rowId: rowId, field: field, range: null, pasted: null, fromCut: got.fromCut, comments: got.comments, attach: attach }, clipboardPorts());
    const galleryOutcome = (ports as CellClipboardPorts).edits.run(gallery.command);
    if (galleryOutcome.kind === "failed") throw galleryOutcome.error;
    result.attached = gallery.report().attached;
    (ports as CellClipboardPorts).undo.flush();
    (ports as CellClipboardPorts).undo.breakCoalescing();
    return result;
  }
  const open = (ports as CellClipboardPorts).cells.open(cellEl);
  if (!open) {
    result.done = false;
    return result;
  }
  const taken: PastedTagRemoval[] = [];
  const named = (ports as CellClipboardPorts).document.read(function (doc) { return doc ? pastedTagWords(got.cell, doc.productionTags, taken) : got.cell; });
  const piece = inheritOpenedTags(cellEl, open.sel, named);
  const pasted: Pasted = got.text !== null && piece === got.cell ? { kind: "text", text: got.text, runs: piece.some(run => run.marks.href) ? piece : undefined } : { kind: "cell", runs: piece, lines: got.lines ?? undefined };
  const paste = pasteCommand({ rowId: rowId, field: field, range: open.sel, pasted: pasted, fromCut: got.fromCut, comments: got.comments, attach: attach }, clipboardPorts());
  const outcome = (ports as CellClipboardPorts).edits.run(paste.command);
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind === "rejected") {
    result.done = false;
    return result;
  }
  if (got.fromCut) {
    cutNonce = null;
    result.movedComments = got.comments.length > 0;
  }
  const untagged = pastedTagRemovalNotice(taken);
  if (untagged) result.untagged = untagged;
  const report = paste.report();
  result.attached = report.attached;
  result.cellEl = (ports as CellClipboardPorts).cells.close(cellEl, storedField(rowId, field), caretOf(report.caret));
  return result;
}

export function readClipboardFiles(files: FileList | readonly File[] | null | undefined, compress: (file: File, maxDim: number, quality: number) => Promise<string>, video?: ClipboardMediaReader, html: string = "") {
  video = video || {};
  const list: File[] = Array.prototype.slice.call(files || []) as File[];
  const attach: (Attachment | null)[] = [];
  const refused: string[] = [];
  let skipImages = false;
  const jobs = list.map(function (file) {
    const given = String(file && file.type || "");
    const type = given.indexOf("image/") !== 0 && given.indexOf("video/") !== 0 && VIDEO_FILE_EXT.test(String(file && file.name || "")) ? "video/" : given;
    if (type.indexOf("image/") !== 0 && type.indexOf("video/") !== 0) {
      const name = String(file && file.name || "");
      if (!ATTACHABLE_FILE.test(name)) { refused.push(name); return Promise.resolve(); }
      const at = video.path ? video.path(file) : null;
      const item: { -readonly [K in keyof OtherFileAttachment]: OtherFileAttachment[K] } = { kind: "file", name: name, size: file.size || 0 };
      if (at) item.path = at;
      attach.push(item);
      if (video.grant) video.grant(file, { name: name, size: item.size, ...(at ? { location: { kind: "path", path: at } } : {}) });
      return Promise.resolve();
    }
    if (type.indexOf("video/") === 0) {
      const item: { -readonly [K in keyof VideoFileAttachment]: VideoFileAttachment[K] } = { kind: "videoFile", name: String(file.name || ""), size: file.size || 0, poster: null };
      const at = video.path ? video.path(file) : null;
      if (at) item.path = at;
      attach.push(item);
      const link: VideoLink = { name: item.name, size: item.size, poster: true, ...(at ? { location: { kind: "path", path: at } } : {}) };
      video.grant?.(file, link);
      if (!video.frame) { video.record?.(file, link); return Promise.resolve(); }
      return Promise.resolve(video.frame(file)).then(function (got) {
        if (got && got.duration) item.duration = got.duration;
        const rec = got && got.dataUrl ? (ports as CellClipboardPorts).pictures.internDataUrl(got.dataUrl) : null;
        if (!rec) return;
        (ports as CellClipboardPorts).pictures.persist([rec.sha256]);
        item.poster = rec;
      }, function () {}).finally(() => {
        video.record?.(file, item.duration ? { ...link, duration: item.duration } : link, item.poster?.sha256);
      });
    }
    if (type.indexOf("image/") !== 0) return Promise.resolve();
    skipImages = true;
    const slot = attach.length;
    attach.push(null);
    return compress(file, 1000, 0.78).then(function (dataUrl) {
      const rec = (ports as CellClipboardPorts).pictures.internDataUrl(dataUrl);
      if (!rec) return;
      (ports as CellClipboardPorts).pictures.persist([rec.sha256]);
      attach[slot] = { kind: "image", ref: rec, name: String(file.name || "") };
    }, function () {});
  });
  if (!skipImages) {
    const shas = clipboardImageHashes(html);
    if (shas.length) jobs.push((ports as CellClipboardPorts).pictures.ensureBytes(shas).then(function () {}));
  }
  return Promise.all(jobs).then(function () {
    const kept = attach.filter(Boolean) as Attachment[];
    return { attach: kept, skipImages: skipImages, lost: attach.length - kept.length, refused: refused };
  });
}

function clipboardImageHashes(html: string): string[] {
  if (!/data-blob/i.test(html)) return [];
  const shas = new Set<string>();
  (ports as CellClipboardPorts).text.inertBody(html).querySelectorAll("img[data-blob]").forEach(function (el) {
    const ref = (ports as CellClipboardPorts).imageRefOf(el);
    if (ref) shas.add(ref.sha256);
  });
  return Array.from(shas);
}

export function notAttachableText(names: readonly string[]): string {
  const what = names.length > 1 ? names.length + " files weren't attached." : names[0] ? "“" + names[0] + "” wasn't attached." : "That file wasn't attached.";
  return what + " Splitpage doesn't attach programs, scripts, shortcuts or files without an extension.";
}

export function hasMediaFiles(files: FileList | readonly File[] | null | undefined, html: string = "") {
  return Array.prototype.some.call(files || [], function (f: File | null | undefined) {
    return /^(image|video)\//.test(String(f && f.type || "")) || ATTACHABLE_FILE.test(String(f && f.name || ""));
  }) || clipboardImageHashes(html).length > 0;
}

export function startCellClipboard(given: CellClipboardPorts) {
  ports = given;
  cutNonce = null;
  return { dispose: function () { cutNonce = null; } };
}
