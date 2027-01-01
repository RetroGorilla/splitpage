import { MAX_THUMBNAILS, normalizePackaging } from "../../core/document/packaging.ts";
import { sameScript } from "../../application/session/operation.ts";
import type { Packaging } from "../../core/document/packaging.ts";
import { createPackagingBoard } from "./board.ts";
import { createLostWords } from "./lost-words.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { createPackagingMarkup, markupBoxes } from "./markup.ts";
import type { PackagingMarkup } from "./markup.ts";
import { createPackagingPublish } from "./publish.ts";
import { createPackagingRail } from "./rail.ts";
import { createPackagingTitles } from "./titles.ts";
import { element } from "./parts.ts";
import type { PackagingContext, PackagingDrag } from "./parts.ts";
import type { PackagingMount, PackagingPorts } from "./ports.ts";
import type { ImageRef } from "../../core/document/ports.ts";

const FULL = "A script holds up to " + MAX_THUMBNAILS + " thumbnails. Remove one to add another.";
const LATE = "The picture finished loading after the script changed, so it was not added.";
const UNREADABLE = "That picture couldn’t be read, so it was not added.";
const UNSTORED = "Could not store the picture, so it was not added.";

function baseName(name: string): string {
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : name).trim();
}

function isTextTarget(target: EventTarget | null, window: Window & typeof globalThis): boolean {
  if (!(target instanceof window.Element)) return false;
  return !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}

export function startPackaging(ports: PackagingPorts): PackagingMount {
  const window = ports.window;
  const document = window.document;
  const root = element(document, "div", "pk");
  let chosen: { thumb: string | null; title: string | null } = { thumb: null, title: null };
  let drag: PackagingDrag | null = null;
  let drawn: { raw: unknown; duration: number } | null = null;
  let disposed = false;
  let arrivedUnseen = false;
  const requested = new Set<string>();

  function raw(): unknown {
    const doc = ports.document.current() as unknown as { readonly packaging?: unknown } | null | undefined;
    return doc ? doc.packaging : undefined;
  }

  let cache: { raw: unknown; value: Packaging | undefined } = { raw: {}, value: undefined };
  function packaging(): Packaging | undefined {
    const now = raw();
    if (cache.raw !== now) cache = { raw: now, value: normalizePackaging(now) };
    return cache.value;
  }

  function selected(): { readonly thumb: string | null; readonly title: string | null } {
    const p = packaging();
    if (!p) return { thumb: null, title: null };
    const thumb = p.thumbnails.some(function (t) { return t.id === chosen.thumb; }) ? chosen.thumb : p.thumbnails[0]?.id ?? null;
    const title = p.titles.some(function (t) { return t.id === chosen.title; }) ? chosen.title : p.titles[0]?.id ?? null;
    return { thumb, title };
  }

  function shown(): boolean {
    return !disposed && root.isConnected && !root.closest("[hidden]");
  }

  function render(): void {
    if (disposed) return;
    drawn = { raw: raw(), duration: ports.readSeconds() };
    lost.rescue();
    const redraw = arrivedUnseen;
    arrivedUnseen = false;
    if (redraw) board.redrawAll();
    else board.render();
    titles.render();
    if (redraw) rail.redrawAll();
    else rail.render();
    fetchMissing();
  }

  function fetchMissing(): void {
    const missing = (packaging()?.thumbnails ?? []).map(function (t) { return t.imageRef.sha256; })
      .filter(function (sha) { return !requested.has(sha) && !ports.pictures.urlFor(sha); });
    if (!missing.length) return;
    missing.forEach(function (sha) { requested.add(sha); });
    ports.pictures.ensureBytes(missing).then(showArrived, function () {});
  }

  function showArrived(): void {
    if (disposed) return;
    const found = Array.from(requested).filter(function (sha) { return !!ports.pictures.urlFor(sha); });
    if (!found.length) return;
    found.forEach(function (sha) { requested.delete(sha); });
    if (!shown()) { arrivedUnseen = true; return; }
    board.redrawAll();
    rail.redrawAll();
  }

  function refresh(): void {
    if (!shown()) { drawn = null; lost.rescue(); return; }
    if (drawn && drawn.raw === raw() && drawn.duration === ports.readSeconds()) return;
    render();
  }

  function notice(message: string): void {
    ports.notices.show(message, "warn");
  }

  function addFiles(files: readonly File[]): void {
    const images = files.filter(function (file) { return /^image\//.test(file.type); });
    if (!images.length) return;
    const room = MAX_THUMBNAILS - (packaging()?.thumbnails.length ?? 0);
    if (room <= 0) { notice(FULL); return; }
    const take = images.slice(0, room);
    const owner = ports.ownership.capture();
    const restoredAt = ports.collaboration.restoredThrough();
    function canAdd(): boolean {
      if (!sameScript(ports.ownership, owner)) { notice(LATE); return false; }
      if (ports.collaboration.restoredThrough() !== restoredAt) {
        notice("The shared script was restored, so we stopped adding pictures.");
        return false;
      }
      return true;
    }
    let chain: Promise<boolean> = Promise.resolve(true);
    take.forEach(function (file) {
      chain = chain.then(function (going) { return going && !disposed && canAdd() ? addOne(file, canAdd) : false; });
    });
    if (images.length > room) notice(FULL);
  }

  async function addOne(file: File, canAdd: () => boolean): Promise<boolean> {
    let dataUrl: string | null;
    try { dataUrl = await ports.compress(file, 1280, 0.78); } catch { dataUrl = null; }
    if (!canAdd()) return false;
    if (dataUrl === null) { notice(UNREADABLE); return true; }
    const ref = ports.pictures.internDataUrl(dataUrl);
    if (!ref) { notice(UNREADABLE); return true; }
    let stored: ImageRef | null;
    try { stored = await ports.pictures.store(ref); } catch { stored = null; }
    if (!canAdd()) return false;
    if (!stored) { notice(UNSTORED); return false; }
    if ((packaging()?.thumbnails.length ?? 0) >= MAX_THUMBNAILS) { notice(FULL); return false; }
    return ports.writers.addThumbnail(stored, baseName(file.name));
  }

  function select(choice: { readonly thumb?: string | null; readonly title?: string | null }): void {
    const now = selected();
    chosen = {
      thumb: choice.thumb !== undefined ? choice.thumb : now.thumb,
      title: choice.title !== undefined ? choice.title : now.title
    };
    if (shown()) render();
  }

  const ctx: PackagingContext = {
    ports,
    document,
    packaging,
    selected,
    select,
    refresh,
    openMarkup: function (id) {
      if (!markup) markup = createPackagingMarkup(ctx);
      markup.open(id);
    },
    addFiles,
    drag: function () { return drag; },
    setDrag: function (next) { drag = next; }
  };
  const board = createPackagingBoard(ctx);
  const titles = createPackagingTitles(ctx);
  const rail = createPackagingRail(ctx);
  const publish = createPackagingPublish(ctx);
  let markup: PackagingMarkup | null = null;
  const lost = createLostWords(document, ports, function (id) {
    const now = packaging();
    return !!now && (now.titles.some(function (t) { return t.id === id; }) || now.thumbnails.some(function (t) { return t.id === id; }));
  }, function () { return board.root.querySelectorAll<TextBox>(".pk-title-text, .pk-tile-name, .pk-tile-note"); });
  board.root.prepend(lost.root, titles.root);
  root.append(board.root, rail.root);

  function markupOpen(): boolean {
    return !!markup && markup.isOpen();
  }

  function onPaste(event: ClipboardEvent): void {
    if (!shown() || markupOpen() || event.defaultPrevented || isTextTarget(event.target, window)) return;
    const data = event.clipboardData;
    const files = data && data.files ? Array.from(data.files).filter(function (file) { return /^image\//.test(file.type); }) : [];
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  }

  const offChange = ports.document.onChange(function () {
    markup?.check();
    refresh();
    publish.refresh();
  });
  const offReplaced = ports.document.onReplaced(function () {
    markup?.replaced();
    chosen = { thumb: null, title: null };
    titles.clear();
    board.clear();
    lost.clear();
    publish.clear();
    drawn = null;
    refresh();
    publish.refresh();
  });
  const offRestore = ports.collaboration.onChange(function () { markup?.checkRestore(); });
  const offArrived = ports.pictures.onArrived(showArrived);
  document.addEventListener("paste", onPaste);

  return {
    views: [{
      id: "board",
      label: "Thumbnails & titles",
      ownsScreen: true,
      render: function (host) {
        if (disposed) return;
        if (root.parentNode !== host) host.append(root);
        drawn = null;
        refresh();
      }
    }, {
      id: "publish",
      label: "Publish kit",
      ownsScreen: true,
      render: function (host) {
        if (disposed) return;
        if (publish.root.parentNode !== host) host.append(publish.root);
        publish.render();
      }
    }],
    shown,
    markupOpen,
    boxes: [titles.boxes, board.boxes, publish.boxes, markupBoxes(() => markup)],
    dispose: function () {
      if (disposed) return;
      disposed = true;
      offChange();
      offReplaced();
      offRestore();
      offArrived();
      document.removeEventListener("paste", onPaste);
      markup?.dispose();
      markup = null;
      titles.dispose();
      board.dispose();
      rail.dispose();
      publish.dispose();
      root.remove();
    }
  };
}
