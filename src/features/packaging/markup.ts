import { MAX_MARKS } from "../../core/document/gallery.ts";
import type { Mark } from "../../core/document/gallery.ts";
import { sameScript } from "../../application/session/operation.ts";
import { THUMBNAIL_NOTE_MAX, layerKey } from "../../core/document/packaging.ts";
import type { PackagingThumbnail } from "../../core/document/packaging.ts";
import { createMarkEditor, drawMarks } from "../common/mark-editor.ts";
import type { MarkEditor, MarkToolMemory } from "../common/mark-editor.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { boxName, showStored, startTyping, touched } from "../common/open-boxes.ts";
import { loadMarkupPicture } from "./markup-picture.ts";
import { combineMarks, sameMarks } from "./markup-layer.ts";
import { markupWindow } from "./markup-window.ts";
import { forgetNote, noteToSave, unwrittenNote } from "../common/same-box.ts";
import { letterFor } from "./parts.ts";
import { shownLayers } from "./board.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingMarkup {
  readonly open: (id: string) => void;
  readonly isOpen: () => boolean;
  readonly unwritten: () => string | null;
  readonly check: () => void;
  readonly replaced: () => void;
  readonly checkRestore: () => void;
  readonly dispose: () => void;
}

interface MarkupSession {
  readonly id: string;
  readonly owner: ReturnType<PackagingContext["ports"]["ownership"]["capture"]>;
  readonly restoredAt: number | null;
  readonly person: string;
  baseMarks: readonly Mark[];
  armed: boolean;
  armTimer: ReturnType<typeof setTimeout> | null;
  stopPicture: (() => void) | null;
  readonly returnFocus: Element | null;
}

const ARM_MS = 2800;

export function markupBoxes(markup: () => PackagingMarkup | null): OpenBoxGroup {
  const names = (): string[] => {
    const name = markup()?.unwritten();
    return name ? [name] : [];
  };
  return { open: () => names().length > 0, names, commit: () => {} };
}

export function createPackagingMarkup(ctx: PackagingContext): PackagingMarkup {
  const document = ctx.document;
  const window = ctx.ports.window;
  const ports = ctx.ports;
  const memory: MarkToolMemory = { tool: "pen", color: {}, size: { pen: 1, highlight: 1, text: 1 } };

  const { modal, title, swatches, cancelButton, doneButton, stage, frame, img, under, canvas, status, note, othersLine } = markupWindow(document);

  const ink: MarkEditor = createMarkEditor({ toolbar: modal, swatches, stage, frame, canvas, img, status }, {
    memory,
    onPaint: function (state) { doneButton.disabled = !state.ready || state.saving; }
  });
  let ed: MarkupSession | null = null;
  const pointers = new Set<number>();
  const pointerEnds = ["pointerup", "pointercancel", "lostpointercapture"] as const;
  let labelsPending = false;

  function thumbnail(id: string): PackagingThumbnail | null {
    return ctx.packaging()?.thumbnails.find(function (t) { return t.id === id; }) ?? null;
  }

  function paintOthers(): void {
    const thumb = ed ? thumbnail(ed.id) : null;
    const rect = frame.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    under.width = Math.max(1, Math.round(rect.width * dpr));
    under.height = Math.max(1, Math.round(rect.height * dpr));
    const draw = under.getContext("2d");
    if (!draw) return;
    draw.clearRect(0, 0, under.width, under.height);
    if (!thumb || !ed) return;
    drawMarks(draw, shownLayers(thumb, layerKey(ed.person)).marks, under.width, under.height, ink.fontFamily());
  }

  function layout(): void {
    if (!ed) return;
    ink.layout();
    paintOthers();
  }

  function disarm(): void {
    cancelButton.textContent = "Cancel";
    cancelButton.classList.remove("armed");
  }

  function close(): void {
    if (!ed) return;
    const back = ed.returnFocus;
    if (ed.armTimer) clearTimeout(ed.armTimer);
    ed.stopPicture?.();
    ed = null;
    pointers.clear();
    labelsPending = false;
    ink.close();
    modal.hidden = true;
    disarm();
    img.removeAttribute("src");
    if (back instanceof window.HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
  }

  function closeUnsaved(why: string): void {
    const what = touched(note) ? "your marks and your note" : "your marks";
    close();
    ports.notices.show(why + " while you were marking it up, so " + what + " weren’t saved.", "warn");
  }

  function lost(): void {
    closeUnsaved("This thumbnail was removed");
  }

  function replaced(): void {
    if (ed) closeUnsaved("The script was replaced");
  }

  function restoredSince(session: MarkupSession): boolean {
    const now = ports.collaboration.snapshot().restoredSequence;
    return now !== null && now !== session.restoredAt;
  }

  function checkRestore(): void {
    if (!ed || !restoredSince(ed)) return;
    closeUnsaved("The shared script was restored to an earlier version");
  }

  function showLabels(thumb: PackagingThumbnail, index: number, person: string): void {
    // why: the title and byline can take height from the drawing area
    labelsPending = pointers.size > 0;
    if (labelsPending) return;
    const letter = letterFor(index);
    const heading = "Mark up thumbnail " + letter;
    if (title.textContent !== heading) title.textContent = heading;
    img.alt = thumb.name || "Thumbnail " + letter;
    const names = shownLayers(thumb, layerKey(person)).names;
    const byline = names.length ? "Also showing marks by " + names.join(", ") + "." : "";
    if (othersLine.textContent !== byline) othersLine.textContent = byline;
    othersLine.hidden = !names.length;
  }

  function check(): void {
    if (!ed) return;
    const { id, person } = ed;
    const thumbnails = ctx.packaging()?.thumbnails ?? [];
    const index = thumbnails.findIndex(t => t.id === id);
    const thumb = thumbnails[index];
    if (!thumb) { lost(); return; }
    showLabels(thumb, index, person);
    showStored(note, thumb.note);
    const latest = thumb.layers[layerKey(person)]?.marks ?? [];
    if (!pointers.size && !ink.editingText() && !sameMarks(ed.baseMarks, latest) && !ink.changed()) {
      const ready = ink.isReady();
      ed.baseMarks = latest;
      ink.open(latest);
      if (ready) ink.ready();
      else ink.paint();
    }
    paintOthers();
  }

  function trackPointer(event: PointerEvent): void {
    if (ed) pointers.add(event.pointerId);
  }

  function releasePointer(event: PointerEvent): void {
    if (pointers.delete(event.pointerId) && !pointers.size && labelsPending) check();
  }

  function releaseAllPointers(): void {
    pointers.clear();
    if (labelsPending) check();
  }

  function open(id: string): void {
    const packaging = ctx.packaging();
    const index = packaging ? packaging.thumbnails.findIndex(function (t) { return t.id === id; }) : -1;
    const thumb = packaging && index >= 0 ? packaging.thumbnails[index] : undefined;
    if (ed || !thumb) return;
    const person = ports.person();
    const baseMarks = thumb.layers[layerKey(person)]?.marks ?? [];
    ed = { id, owner: ports.ownership.capture(), restoredAt: ports.collaboration.snapshot().restoredSequence, person,
      baseMarks, armed: false, armTimer: null, stopPicture: null, returnFocus: document.activeElement };
    ink.open(baseMarks);
    showLabels(thumb, index, person);
    note.defaultValue = note.value = thumb.note;
    forgetNote(note);
    startTyping(note);
    img.removeAttribute("src");
    frame.style.visibility = "hidden";
    modal.hidden = false;
    ink.paint();
    ink.setStatus("Loading the picture…");
    ink.focusTool();
    const session = ed;
    const sha = thumb.imageRef.sha256;
    session.stopPicture = loadMarkupPicture(ports, sha, {
      img,
      note,
      loaded: function () {
        frame.style.visibility = "";
        ink.setStatus("");
        ink.ready();
        paintOthers();
        ink.fontsReady().then(function () { if (ed === session) { ink.redraw(); paintOthers(); } });
      },
      failed: function (why) {
        close();
        ports.notices.show(why, "warn");
      }
    });
  }

  function cancel(fromKey: boolean): void {
    if (!ed) return;
    ink.commitText();
    const edited = ink.changed() || touched(note);
    if (!edited || ed.armed) { close(); return; }
    ed.armed = true;
    cancelButton.textContent = "Discard changes?";
    cancelButton.classList.add("armed");
    if (fromKey) cancelButton.focus({ preventScroll: true });
    if (ed.armTimer) clearTimeout(ed.armTimer);
    const session = ed;
    ed.armTimer = setTimeout(function () {
      session.armed = false;
      if (ed === session) disarm();
    }, ARM_MS);
  }

  function done(): void {
    if (!ed) return;
    ink.commitText();
    if (!ink.isReady()) return;
    ink.finishGesture();
    const session = ed;
    if (!sameScript(ports.ownership, session.owner)) { replaced(); return; }
    if (restoredSince(session)) { checkRestore(); return; }
    const thumb = thumbnail(session.id);
    if (!thumb) { lost(); return; }
    const latest = thumb.layers[layerKey(session.person)]?.marks ?? [];
    let marks = ink.changed() ? ink.marks() : null;
    const stale = marks !== null && !sameMarks(session.baseMarks, latest);
    if (marks && stale) {
      marks = combineMarks(session.baseMarks, marks, latest);
      if (marks.length > MAX_MARKS) {
        ports.notices.show("A co-writer’s marks and yours exceed the " + MAX_MARKS + "-mark limit. Erase some marks and try again.", "warn");
        return;
      }
      if (sameMarks(marks, latest)) marks = null;
    }
    const typed = touched(note);
    const saved = typed ? noteToSave(note, thumb.note, THUMBNAIL_NOTE_MAX, ports.notices) : null;
    if (typed && !saved) return;
    const text = saved && saved.text !== thumb.note ? saved.text : null;
    if ((marks || text !== null) && !ports.writers.saveMarkup(session.id, session.person, marks, text)) return;
    if (stale) ports.notices.show("A co-writer changed marks under the same name. Your changes were combined with theirs.", "warn");
    saved?.wrote();
    close();
  }

  function onClick(event: MouseEvent): void {
    if (!ed) return;
    const target = event.target instanceof window.Element ? event.target.closest<HTMLButtonElement>("[data-aact]") : null;
    if (!target || target.disabled) return;
    if (target.dataset.aact === "cancel") cancel(false);
    else if (target.dataset.aact === "done") done();
  }

  function keepFocusIn(event: KeyboardEvent): void {
    const list = Array.from(modal.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button, textarea")).filter(function (el) {
      return !el.disabled && el.offsetParent !== null;
    });
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    let to: HTMLElement | undefined;
    if (event.shiftKey && i <= 0) to = list[list.length - 1];
    else if (!event.shiftKey && (i === -1 || i === list.length - 1)) to = list[0];
    if (!to) return;
    event.preventDefault();
    event.stopPropagation();
    to.focus({ preventScroll: true });
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!ed) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (ink.editingText()) { ink.commitText(); ink.focusTool(); return; }
      cancel(true);
      return;
    }
    if (event.key === "Tab") { keepFocusIn(event); return; }
    if (event.target === note) return;
    ink.handleKey(event);
  }

  const observer = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(layout) : null;
  if (observer) observer.observe(stage);
  else window.addEventListener("resize", layout);
  modal.addEventListener("click", onClick);
  modal.addEventListener("pointerdown", trackPointer);
  for (const event of pointerEnds) window.addEventListener(event, releasePointer);
  window.addEventListener("blur", releaseAllPointers);
  window.addEventListener("keydown", onKeyDown, true);

  return {
    open,
    isOpen: function () { return !!ed; },
    unwritten: function () {
      if (!ed || !unwrittenNote(note)) return null;
      const id = ed.id, at = ctx.packaging()?.thumbnails.findIndex(function (t) { return t.id === id; }) ?? -1;
      return boxName("the notes on thumbnail " + (at < 0 ? "you were marking up" : letterFor(at)), "", "Packaging");
    },
    check,
    replaced,
    checkRestore,
    dispose: function () {
      close();
      modal.removeEventListener("click", onClick);
      modal.removeEventListener("pointerdown", trackPointer);
      for (const event of pointerEnds) window.removeEventListener(event, releasePointer);
      window.removeEventListener("blur", releaseAllPointers);
      window.removeEventListener("keydown", onKeyDown, true);
      if (observer) observer.disconnect();
      else window.removeEventListener("resize", layout);
      ink.dispose();
      modal.remove();
    }
  };
}
