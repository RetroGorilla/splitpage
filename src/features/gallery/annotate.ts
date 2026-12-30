import { rowIndexOf } from "../../core/document/rows.ts";
import { sameScript } from "../../application/session/operation.ts";
import { slotPoster } from "../common/gallery.ts";
import { ANNOTATION_COLORS, annotateGallerySlot, normalizeMarks, rowSlots, slotOriginal } from "../../core/document/gallery.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { createMarkEditor, drawMarks } from "../common/mark-editor.ts";

import type { GalleryMount, GalleryPorts } from "./ports.ts";
import type { Mark, Slot } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { MarkEditor, MarkToolMemory } from "../common/mark-editor.ts";

type AnnotatorDocument = Pick<DocumentView, "rows">;

interface AnnotatorState {
  rowId: string;
  at: number;
  sha: string;
  original: ImageRef;
  name: string;
  committing: boolean;
  armed: boolean;
  armTimer: ReturnType<typeof setTimeout> | null;
  returnFocus: HTMLElement | SVGElement | null;
}

let ports: GalleryPorts | null = null;
let editor: MarkEditor | null = null;

const ARM_MS = 2800;

const memory: MarkToolMemory = { tool: "pen", color: {}, size: { pen: 1, highlight: 1, text: 1 } };

let ed: AnnotatorState | null = null;

function modal() { return (document.getElementById("annotate-modal") as HTMLElement); }
function frameEl() { return (document.getElementById("annotate-frame") as HTMLElement); }
function imgEl() { return document.getElementById("annotate-img") as HTMLImageElement; }
function ink() { return editor as MarkEditor; }

export function annotatorOpen() { return !!ed; }

export function openAnnotator(rowId: string, at: number) {
  if (ed || !(ports as GalleryPorts).document.current()) return false;
  const idx = (ports as GalleryPorts).document.read(function (doc) { return rowIndexOf(doc, rowId); });
  if (idx === -1) return false;
  const slot = rowSlots(((ports as GalleryPorts).document.current() as AnnotatorDocument).rows[idx])[at];
  if (!slot || !slot.ref || slotPoster(slot)) return false;
  const original = slotOriginal(slot);
  const marks = slot.annotation ? normalizeMarks(slot.annotation.marks) : [];
  ed = {
    rowId: rowId,
    at: at,
    sha: slot.ref.sha256,
    original: (original as ImageRef),
    name: slot.name || "",
    committing: false,
    armed: false,
    armTimer: null,
    returnFocus: document.activeElement as HTMLElement | SVGElement | null
  };
  ink().open(marks);
  const m = modal();
  m.hidden = false;
  (document.getElementById("annotate-title") as HTMLElement).textContent = slot.annotation ? "Edit annotations" : "Annotate picture";
  const img = imgEl();
  img.alt = ed.name || "Picture " + (at + 1);
  img.removeAttribute("src");
  frameEl().style.visibility = "hidden";
  ink().paint();
  ink().setStatus("Loading the picture…");
  ink().focusTool();
  loadOriginal();
  return true;
}

function loadOriginal() {
  const sha = (ed as AnnotatorState).original.sha256;
  const mine = ed;
  (ports as GalleryPorts).pictures.ensureBytes([sha]).then(function (missing) {
    if (ed !== mine) return;
    const url = missing.length ? null : (ports as GalleryPorts).pictures.urlFor(sha);
    if (!url) {
      closeAnnotator();
      (ports as GalleryPorts).notices.show("The original of this picture isn’t available here, so it can’t be annotated right now.", "warn");
      return;
    }
    const img = imgEl();
    img.onload = function () {
      img.onload = img.onerror = null;
      if (ed !== mine) return;
      frameEl().style.visibility = "";
      ink().setStatus("");
      ink().ready();
      ink().fontsReady().then(function () { if (ed === mine) ink().redraw(); });
    };
    img.onerror = function () {
      img.onload = img.onerror = null;
      if (ed !== mine) return;
      closeAnnotator();
      (ports as GalleryPorts).notices.show("This picture couldn’t be opened for annotating.", "warn");
    };
    img.src = url;
  });
}

export function closeAnnotator() {
  if (!ed) return;
  clearTimeout((ed.armTimer as ReturnType<typeof setTimeout>));
  const back = ed.returnFocus;
  ed = null;
  ink().close();
  modal().hidden = true;
  disarmCancel();
  const img = imgEl();
  img.onload = img.onerror = null;
  img.removeAttribute("src");
  const g = document.getElementById("gallery-modal");
  let btn = g && !g.hidden ? g.querySelector<HTMLElement>('[data-gact="annotate"]') : null;
  if (!btn && g && !g.hidden) btn = g.querySelector<HTMLElement>(".scene-gallery-grid-tile.is-selected");
  const to = btn || (back && back.isConnected && back !== document.body ? back : null);
  if (to) to.focus({ preventScroll: true });
}

function locate() {
  const idx = (ports as GalleryPorts).document.read(function (doc) { return rowIndexOf(doc, (ed as AnnotatorState).rowId); });
  if (idx === -1) return -1;
  const slots = rowSlots(((ports as GalleryPorts).document.current() as AnnotatorDocument).rows[idx]);
  const s = slots[(ed as AnnotatorState).at];
  if (s && s.ref && s.ref.sha256 === (ed as AnnotatorState).sha && !slotPoster(s)) return (ed as AnnotatorState).at;
  for (let i = 0; i < slots.length; i++) {
    if ((slots[i] as Slot).ref && ((slots[i] as Slot).ref as ImageRef).sha256 === (ed as AnnotatorState).sha && !slotPoster((slots[i] as Slot))) { (ed as AnnotatorState).at = i; return i; }
  }
  return -1;
}

export function refreshAnnotator() {
  if (!ed || ed.committing) return;
  if (locate() === -1) lost();
}

function lost() {
  closeAnnotator();
  (ports as GalleryPorts).notices.show("This picture was changed or removed while you were drawing on it, so your marks weren’t saved.", "warn");
}

function paintDone(state: { readonly ready: boolean; readonly saving: boolean }) {
  (document.getElementById("annotate-done") as HTMLButtonElement).disabled = !state.ready || state.saving;
}

function cancel(fromKey: boolean) {
  ink().commitText();
  if (!ink().changed() || (ed as AnnotatorState).armed) { closeAnnotator(); return; }
  const btn = (document.getElementById("annotate-cancel") as HTMLElement);
  (ed as AnnotatorState).armed = true;
  btn.textContent = "Discard changes?";
  btn.classList.add("armed");
  if (fromKey) btn.focus({ preventScroll: true });
  clearTimeout(((ed as AnnotatorState).armTimer as ReturnType<typeof setTimeout>));
  (ed as AnnotatorState).armTimer = setTimeout(function () {
    if (ed) ed.armed = false;
    disarmCancel();
  }, ARM_MS);
}

function disarmCancel() {
  const btn = (document.getElementById("annotate-cancel") as HTMLElement);
  btn.textContent = "Cancel";
  btn.classList.remove("armed");
}

function scriptChanged() {
  closeAnnotator();
  (ports as GalleryPorts).notices.show("The annotations were not saved because the script changed.", "warn");
}

function done() {
  const pen = ink();
  pen.commitText();
  if (!pen.isReady() || pen.isSaving()) return;
  pen.finishGesture();
  const marks = pen.marks();
  if (!pen.changed()) { closeAnnotator(); return; }
  if (locate() === -1) { lost(); return; }
  if (!marks.length) { save(null, marks); return; }
  const mine = ed;
  const ctx = (ports as GalleryPorts).ownership.capture();
  pen.setSaving(true);
  pen.setStatus("Saving…");
  pen.paint();
  flatten(marks).then(function (rec) {
    if (ed !== mine) return;
    pen.setSaving(false);
    if (!sameScript((ports as GalleryPorts).ownership, ctx)) {
      scriptChanged();
      return;
    }
    pen.paint();
    if (!rec) { (ports as GalleryPorts).notices.show("Could not save the annotated picture — it may be too large for this browser.", "warn"); return; }
    save(rec, marks);
  });
}

function save(rec: ImageRef | null, marks: Mark[]) {
  const at = locate();
  if (at === -1) { lost(); return; }
  const original = (ed as AnnotatorState).original;
  (ed as AnnotatorState).committing = true;
  const run = (ports as GalleryPorts).cells.editGallery((ed as AnnotatorState).rowId, marks.length ? "Picture annotated" : "Annotations removed", function (row) {
    return annotateGallerySlot(row, at, rec, original, marks);
  });
  if (!ed) return;
  ed.committing = false;
  if (run.held) return;
  if (!run.changed) {
    (ports as GalleryPorts).notices.show("Could not save the annotations to this picture.", "warn");
    return;
  }
  closeAnnotator();
}

function flatten(marks: Mark[]): Promise<ImageRef | null> {
  const img = imgEl();
  const pictures = (ports as GalleryPorts).pictures;
  const pen = ink();
  return pen.fontsReady().then(function () {
    const w = img.naturalWidth, h = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    drawMarks(ctx, marks, w, h, pen.fontFamily());
    const jpeg = ed && ed.original.mime === "image/jpeg";
    return new Promise<Blob | null>(function (resolve) {
      try { c.toBlob(resolve, jpeg ? "image/jpeg" : "image/png", 0.9); } catch (e) { resolve(null); }
    });
  }).then(function (blob) {
    return blob ? blob.arrayBuffer() : null;
  }).then(function (buf) {
    const rec = buf ? pictures.intern(new Uint8Array(buf)) : null;
    return rec ? pictures.store(rec) : null;
  }).then(null, function () { return null; });
}

function onWindowKeydown(e: KeyboardEvent) {
  if (!ed) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    if (ink().editingText()) { ink().commitText(); ink().focusTool(); return; }
    cancel(true);
    return;
  }
  if (e.key === "Tab") { keepFocusIn(e); return; }
  ink().handleKey(e);
}

function keepFocusIn(e: KeyboardEvent) {
  const list = Array.prototype.filter.call(modal().querySelectorAll("button, textarea"), function (el: HTMLButtonElement | HTMLTextAreaElement) {
    return !el.disabled && el.offsetParent !== null;
  }) as (HTMLButtonElement | HTMLTextAreaElement)[];
  if (!list.length) return;
  const i = list.indexOf(document.activeElement as HTMLButtonElement | HTMLTextAreaElement);
  let to: HTMLButtonElement | HTMLTextAreaElement | null | undefined = null;
  if (e.shiftKey && i <= 0) to = list[list.length - 1];
  else if (!e.shiftKey && (i === -1 || i === list.length - 1)) to = list[0];
  if (!to) return;
  e.preventDefault();
  e.stopPropagation();
  to.focus({ preventScroll: true });
}

function onClick(e: MouseEvent) {
  if (!ed) return;
  const b = (e.target as Element).closest && (e.target as Element).closest<HTMLButtonElement>("[data-aact]");
  if (!b || b.disabled) return;
  const act = b.getAttribute("data-aact");
  if (act === "cancel") cancel(false);
  else if (act === "done") done();
}

export function startAnnotate(given: GalleryPorts): GalleryMount {
  ports = given;
  memory.color = { pen: (ANNOTATION_COLORS[0] as string), highlight: (ANNOTATION_COLORS[1] as string), text: (ANNOTATION_COLORS[0] as string) };
  const m = modal();
  let observer: ResizeObserver | null = null;
  const resize = function () { if (ed) ink().layout(); };
  let withdrawHook: (() => void) | null = null;
  let mine: MarkEditor | null = null;
  if (m) {
    m.addEventListener("click", onClick);
    mine = createMarkEditor({
      toolbar: m,
      swatches: (document.getElementById("annotate-colors") as HTMLElement),
      stage: (document.getElementById("annotate-stage") as HTMLElement),
      frame: frameEl(),
      canvas: document.getElementById("annotate-canvas") as HTMLCanvasElement,
      img: imgEl(),
      status: (document.getElementById("annotate-status") as HTMLElement)
    }, { memory: memory, onPaint: paintDone });
    editor = mine;
    window.addEventListener("keydown", onWindowKeydown, true);
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(resize);
      observer.observe((document.getElementById("annotate-stage") as HTMLElement));
    } else {
      window.addEventListener("resize", resize);
    }
  }
  if (m) exposeTestHook("__annotateTest", function () { return {
    state: function () {
      const s = ed && editor ? editor.snapshot() : null;
      return ed && s ? { tool: s.tool, marks: s.marks, undo: s.undo, redo: s.redo,
        text: s.text, ready: s.ready, at: ed.at, w: s.w, h: s.h } : null;
    }
  }; }, function (withdraw) { withdrawHook = withdraw; });
  let lastRestore = given.collaboration.snapshot().restoredSequence;
  const offRestore = given.collaboration.onChange(({ restoredSequence }) => {
    const restored = restoredSequence !== null && restoredSequence !== lastRestore;
    lastRestore = restoredSequence;
    if (restored && mine?.isSaving()) scriptChanged();
  });
  let disposed = false;
  return {
    openAnnotator: openAnnotator,
    refreshAnnotator: refreshAnnotator,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      offRestore();
      closeAnnotator();
      if (m) {
        m.removeEventListener("click", onClick);
        window.removeEventListener("keydown", onWindowKeydown, true);
        if (observer) observer.disconnect();
        else window.removeEventListener("resize", resize);
      }
      if (mine) mine.dispose();
      if (editor === mine) editor = null;
      if (withdrawHook) withdrawHook();
      ports = null;
    }
  };
}
