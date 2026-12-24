import { layerShown } from "../../core/document/packaging.ts";
import type { PackagingThumbnail } from "../../core/document/packaging.ts";
import type { Mark } from "../../core/document/gallery.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { drawMarks } from "../common/mark-editor.ts";
import { boxName, openBoxGroup, showStored, touched } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { carriesFiles, dataTransferFiles, element, icon, iconButton, keepFieldFocus, letterFor, reconcile, targetIndex } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingBoard {
  readonly root: HTMLElement;
  readonly render: () => void;
  readonly paintMarks: () => void;
  readonly redrawAll: () => void;
  readonly boxes: OpenBoxGroup;
  readonly clear: () => void;
  readonly dispose: () => void;
}

const FONT_FALLBACK = "sans-serif";

export function shownLayers(thumb: PackagingThumbnail): { readonly names: string[]; readonly marks: Mark[] } {
  const names: string[] = [], marks: Mark[] = [];
  Object.keys(thumb.layers).forEach(function (key) {
    const layer = thumb.layers[key];
    if (!layer || !layerShown(thumb, key)) return;
    names.push(layer.by);
    marks.push(...layer.marks);
  });
  return { names, marks };
}

function coverBox(width: number, height: number, natural: number, naturalHeight: number): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
  if (!(natural > 0) || !(naturalHeight > 0)) return { x: 0, y: 0, w: width, h: height };
  const scale = Math.max(width / natural, height / naturalHeight);
  const w = natural * scale, h = naturalHeight * scale;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

function label(el: Element | null, text: string): void {
  if (!el) return;
  el.setAttribute("aria-label", text);
  if (el.hasAttribute("title")) el.setAttribute("title", text);
}

export function createPackagingBoard(ctx: PackagingContext): PackagingBoard {
  const document = ctx.document;
  const window = ctx.ports.window;
  const root = element(document, "div", "pk-board");
  const thumbsSection = element(document, "section", "pk-thumbs-section");
  thumbsSection.setAttribute("aria-label", "Thumbnails");
  const head = element(document, "div", "pk-head");
  const heading = element(document, "h2", "", "Thumbnails");
  const count = element(document, "span", "pk-count");
  const spacer = element(document, "span", "pk-spacer");
  const marksSwitch = element(document, "button", "pk-switch pk-marks-switch");
  marksSwitch.type = "button";
  marksSwitch.setAttribute("role", "switch");
  marksSwitch.setAttribute("aria-checked", "true");
  marksSwitch.title = "Show or hide the markup drawn on thumbnails";
  const track = element(document, "span", "pk-switch-track");
  track.setAttribute("aria-hidden", "true");
  track.append(element(document, "span", "pk-switch-thumb"));
  marksSwitch.append(track, document.createTextNode("Show markup"));
  const add = element(document, "button", "btn pk-add");
  add.type = "button";
  add.append(icon(document, "i-image"), document.createTextNode("Add images"));
  const file = element(document, "input", "pk-file");
  file.type = "file";
  file.accept = "image/*";
  file.multiple = true;
  file.hidden = true;
  head.append(heading, count, spacer, marksSwitch, add, file);
  const hint = element(document, "p", "pk-hint",
    "Drag to reorder. Click one to try it in the preview, or drop a title onto it. Use the pen to mark up feedback; the preview always shows the clean picture.");
  const grid = element(document, "div", "pk-grid");
  thumbsSection.append(head, hint, grid);
  root.append(thumbsSection);
  let showMarks = true;
  let listed: unknown = null;
  const observer = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(function () { paintMarks(); }) : null;
  if (observer) observer.observe(grid);

  function family(): string {
    return window.getComputedStyle(document.documentElement).getPropertyValue("--font-body").trim() || FONT_FALLBACK;
  }

  function paintMarks(): void {
    const packaging = ctx.packaging();
    grid.querySelectorAll<HTMLCanvasElement>(".pk-tile-marks").forEach(function (canvas) {
      const id = canvas.closest<HTMLElement>(".pk-tile")?.dataset.id;
      const thumb = packaging?.thumbnails.find(function (t) { return t.id === id; });
      const rect = canvas.getBoundingClientRect();
      if (!thumb || rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      const draw = canvas.getContext("2d");
      if (!draw) return;
      draw.clearRect(0, 0, canvas.width, canvas.height);
      const box = coverBox(canvas.width, canvas.height, thumb.imageRef.width, thumb.imageRef.height);
      draw.save();
      draw.translate(box.x, box.y);
      drawMarks(draw, shownLayers(thumb).marks, box.w, box.h, family());
      draw.restore();
    });
  }

  function makeTile(thumb: PackagingThumbnail): HTMLElement {
    const article = element(document, "article", "pk-tile");
    article.dataset.id = thumb.id;
    const media = element(document, "button", "pk-tile-media");
    media.type = "button";
    media.draggable = true;
    const img = element(document, "img");
    img.alt = "";
    img.draggable = false;
    const marks = element(document, "canvas", "pk-tile-marks");
    marks.setAttribute("aria-hidden", "true");
    media.append(img, marks, element(document, "span", "pk-tile-letter"));
    const bar = element(document, "div", "pk-tile-bar");
    const name = element(document, "input", "pk-tile-name");
    name.placeholder = "Untitled";
    name.maxLength = 200;
    name.spellcheck = false;
    name.dataset.input = "name";
    const remove = iconButton(document, "remove", "i-trash", "", "pk-icon-btn is-danger");
    bar.append(name, iconButton(document, "markup", "i-pen", ""), iconButton(document, "favourite", "i-star", "Favourite"), remove);
    const note = element(document, "textarea", "pk-tile-note");
    note.rows = 2;
    note.maxLength = 2000;
    note.placeholder = "Notes: what’s in the frame, what to reshoot…";
    note.dataset.input = "note";
    article.append(media, bar, note);
    return article;
  }

  function fillTile(article: HTMLElement, thumb: PackagingThumbnail, index: number, kept: number, selected: boolean): void {
    const letter = letterFor(index);
    article.classList.toggle("is-selected", selected);
    const media = article.querySelector<HTMLElement>(".pk-tile-media");
    const img = article.querySelector<HTMLImageElement>(".pk-tile-media img");
    const letterEl = article.querySelector(".pk-tile-letter");
    if (!media || !img || !letterEl) return;
    media.setAttribute("aria-label", "Preview thumbnail " + letter + (thumb.name ? ": " + thumb.name : ""));
    media.setAttribute("aria-pressed", selected ? "true" : "false");
    const url = ctx.ports.pictures.urlFor(thumb.imageRef.sha256);
    if (url && img.getAttribute("src") !== url) img.src = url;
    else if (!url) img.removeAttribute("src");
    media.querySelectorAll(".pk-tile-marked, .pk-tile-kept").forEach(function (el) { el.remove(); });
    const layers = shownLayers(thumb);
    if (layers.names.length) {
      const marked = element(document, "span", "pk-tile-marked");
      marked.title = "Marked up by " + layers.names.join(", ");
      marked.append(icon(document, "i-pen"), document.createTextNode(String(layers.names.length)));
      media.insertBefore(marked, letterEl);
    }
    letterEl.textContent = letter;
    if (kept) media.append(element(document, "span", "pk-tile-kept", kept + " kept"));
    const name = article.querySelector<HTMLInputElement>(".pk-tile-name");
    const note = article.querySelector<HTMLTextAreaElement>(".pk-tile-note");
    if (name) { showStored(name, thumb.name); label(name, "Name of thumbnail " + letter); }
    if (note) { showStored(note, thumb.note); label(note, "Notes for thumbnail " + letter); }
    label(article.querySelector('[data-act="markup"]'), "Mark up thumbnail " + letter);
    label(article.querySelector('[data-act="remove"]'), "Remove thumbnail " + letter);
    article.querySelector('[data-act="favourite"]')?.setAttribute("aria-pressed", thumb.favourite ? "true" : "false");
  }

  const addTile = element(document, "button", "pk-add-tile");
  addTile.type = "button";
  addTile.append(icon(document, "i-image"), element(document, "strong", "", "Add thumbnail images"),
    element(document, "span", "", "Drop files here, paste with Ctrl+V, or click to browse"));

  function render(): void {
    const packaging = ctx.packaging();
    const thumbs = packaging ? packaging.thumbnails : [];
    const selected = ctx.selected().thumb;
    if (listed === packaging && listed) {
      grid.querySelectorAll<HTMLElement>(".pk-tile").forEach(function (el) {
        el.classList.toggle("is-selected", el.dataset.id === selected);
        el.querySelector(".pk-tile-media")?.setAttribute("aria-pressed", el.dataset.id === selected ? "true" : "false");
      });
      return;
    }
    listed = packaging;
    count.textContent = thumbs.length ? String(thumbs.length) : "";
    keepFieldFocus(grid, function () {
      reconcile(grid, thumbs, makeTile, function (el, thumb, i) {
        const kept = packaging ? packaging.pairs.filter(function (p) { return p.thumb === thumb.id; }).length : 0;
        fillTile(el, thumb, i, kept, thumb.id === selected);
      }, [addTile]);
    });
    paintMarks();
  }

  function thumbOf(target: EventTarget | null): PackagingThumbnail | null {
    const id = target instanceof window.Element ? target.closest<HTMLElement>(".pk-tile")?.dataset.id : undefined;
    return ctx.packaging()?.thumbnails.find(function (t) { return t.id === id; }) ?? null;
  }

  function clearDropMarks(): void {
    grid.querySelectorAll(".is-drop-target, .is-title-over").forEach(function (el) { el.classList.remove("is-drop-target", "is-title-over"); });
    root.classList.remove("is-files-over");
  }

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof window.Element ? event.target : null;
    if (!target) return;
    if (target.closest(".pk-add-tile")) { file.click(); return; }
    const thumb = thumbOf(target);
    if (!thumb) return;
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "markup") ctx.openMarkup(thumb.id);
    else if (act === "favourite") ctx.ports.writers.setFavourite(thumb.id, !thumb.favourite);
    else if (act === "remove") ctx.ports.writers.removeThumbnail(thumb.id);
    else if (target.closest(".pk-tile-media")) ctx.select({ thumb: thumb.id });
  }

  function commitField(field: TextBox): void {
    const thumb = thumbOf(field), value = field.value;
    if (!thumb || !touched(field)) return;
    const named = field.matches(".pk-tile-name"), { renameThumbnail, setThumbnailNote } = ctx.ports.writers;
    if (value === (named ? thumb.name : thumb.note) || (named ? renameThumbnail : setThumbnailNote)(thumb.id, value)) field.defaultValue = value;
  }

  function fieldName(what: string, box: TextBox): string {
    const thumb = thumbOf(box), at = ctx.packaging()?.thumbnails.findIndex(other => other.id === thumb?.id) ?? -1;
    return boxName("the " + what + " of thumbnail" + (at < 0 ? "" : " " + letterFor(at)), thumb?.name, "Packaging");
  }

  const boxes = openBoxGroup<TextBox>(
    { boxes: () => grid.querySelectorAll<TextBox>(".pk-tile-name"), name: box => fieldName("name", box), commit: commitField },
    { boxes: () => grid.querySelectorAll<TextBox>(".pk-tile-note"), name: box => fieldName("notes", box), notes: true, commit: commitField }
  );

  function onLeave(event: Event): void {
    if (event.target instanceof window.Element && event.target.matches(".pk-tile-name, .pk-tile-note")) commitField(event.target as TextBox);
  }

  function onKeyDown(event: KeyboardEvent): void {
    const field = event.target instanceof window.HTMLInputElement && event.target.matches(".pk-tile-name") ? event.target : null;
    if (!field || event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); field.blur(); }
    else if (event.key === "Escape") {
      const thumb = thumbOf(field);
      field.value = thumb ? thumb.name : field.value;
      field.blur();
    }
  }

  function onDragStart(event: DragEvent): void {
    const media = event.target instanceof window.Element ? event.target.closest(".pk-tile-media") : null;
    const thumb = media ? thumbOf(media) : null;
    if (!thumb) return;
    ctx.setDrag({ kind: "thumb", id: thumb.id });
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", "thumbnail");
    }
    media?.closest(".pk-tile")?.classList.add("is-dragging");
  }

  function onDragOver(event: DragEvent): void {
    const drag = ctx.drag();
    if (!drag && carriesFiles(event.dataTransfer)) {
      event.preventDefault();
      root.classList.add("is-files-over");
      return;
    }
    if (!drag) return;
    const target = event.target instanceof window.Element ? event.target : null;
    const over = target ? target.closest<HTMLElement>(".pk-tile") : null;
    if (drag.kind === "title" && !over) return;
    if (drag.kind === "thumb" && target?.closest(".pk-titles-section")) { clearDropMarks(); return; }
    event.preventDefault();
    clearDropMarks();
    if (over && over.dataset.id !== drag.id) over.classList.add(drag.kind === "title" ? "is-title-over" : "is-drop-target");
  }

  function onDragLeave(event: DragEvent): void {
    const to = event.relatedTarget;
    if (!(to instanceof window.Node) || !root.contains(to)) clearDropMarks();
  }

  function onDrop(event: DragEvent): void {
    const drag = ctx.drag();
    clearDropMarks();
    const target = event.target instanceof window.Element ? event.target : null;
    const over = target ? target.closest<HTMLElement>(".pk-tile") : null;
    if (!drag) {
      const files = dataTransferFiles(event.dataTransfer);
      if (!files.length) return;
      event.preventDefault();
      ctx.addFiles(files);
      return;
    }
    if (drag.kind === "thumb" && target?.closest(".pk-titles-section")) { ctx.setDrag(null); return; }
    event.preventDefault();
    ctx.setDrag(null);
    if (drag.kind === "title") {
      if (over?.dataset.id) ctx.select({ thumb: over.dataset.id, title: drag.id });
      return;
    }
    const ids = (ctx.packaging()?.thumbnails ?? []).map(function (t) { return t.id; });
    const to = targetIndex(ids, drag.id, over?.dataset.id ?? null);
    if (to >= 0) ctx.ports.writers.moveThumbnail(drag.id, to);
  }

  function onDragEnd(): void {
    ctx.setDrag(null);
    clearDropMarks();
    grid.querySelectorAll(".is-dragging").forEach(function (el) { el.classList.remove("is-dragging"); });
  }

  const listeners: [EventTarget, string, EventListener][] = [
    [grid, "click", onClick as EventListener],
    [grid, "change", onLeave],
    [grid, "focusout", onLeave],
    [grid, "keydown", onKeyDown as EventListener],
    [grid, "dragstart", onDragStart as EventListener],
    [grid, "dragend", onDragEnd],
    [root, "dragover", onDragOver as EventListener],
    [root, "dragleave", onDragLeave as EventListener],
    [root, "drop", onDrop as EventListener],
    [add, "click", function () { file.click(); }],
    [file, "change", function () {
      const files = Array.from(file.files || []);
      file.value = "";
      if (files.length) ctx.addFiles(files);
    }],
    [marksSwitch, "click", function () {
      showMarks = !showMarks;
      marksSwitch.setAttribute("aria-checked", showMarks ? "true" : "false");
      root.classList.toggle("is-marks-hidden", !showMarks);
    }]
  ];
  listeners.forEach(function ([target, type, listener]) { target.addEventListener(type, listener); });

  return {
    root,
    render,
    paintMarks,
    redrawAll: function () { listed = null; render(); },
    boxes,
    clear: function () { for (const box of grid.querySelectorAll<TextBox>("input, textarea")) box.value = box.defaultValue; },
    dispose: function () {
      listeners.forEach(function ([target, type, listener]) { target.removeEventListener(type, listener); });
      if (observer) observer.disconnect();
      root.remove();
    }
  };
}
