import { layerKey, layerShown } from "../../core/document/packaging.ts";
import type { PackagingThumbnail } from "../../core/document/packaging.ts";
import type { Mark } from "../../core/document/gallery.ts";
import { createMarkEditor, drawMarks } from "../common/mark-editor.ts";
import type { MarkEditor, MarkToolMemory } from "../common/mark-editor.ts";
import { showStored, startTyping, touched } from "../common/open-boxes.ts";
import { element, letterFor, noteToSave } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingMarkup {
  readonly open: (id: string) => void;
  readonly isOpen: () => boolean;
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
  armed: boolean;
  armTimer: ReturnType<typeof setTimeout> | null;
  readonly returnFocus: Element | null;
}

const ARM_MS = 2800;

const TOOLS: readonly [string, string, string, string][] = [
  ["pen", "i-pen", "Pen", "P"],
  ["highlight", "i-highlight", "Highlighter", "H"],
  ["text", "i-text", "Text", "T"],
  ["eraser", "i-eraser", "Eraser", "E"]
];

function svgUse(document: Document, id: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#" + id);
  svg.append(use);
  return svg;
}

function toolButton(document: Document, act: string, label: string, extra: Record<string, string>, content: Node | string): HTMLButtonElement {
  const button = element(document, "button", "annotate-btn");
  button.type = "button";
  button.dataset.aact = act;
  Object.keys(extra).forEach(function (key) { button.setAttribute(key, extra[key] as string); });
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(content);
  return button;
}

function group(document: Document, label: string, className = "annotate-group"): HTMLElement {
  const g = element(document, "div", className);
  g.setAttribute("role", "group");
  g.setAttribute("aria-label", label);
  return g;
}

function others(thumb: PackagingThumbnail, mine: string): { readonly names: string[]; readonly marks: Mark[] } {
  const names: string[] = [], marks: Mark[] = [];
  Object.keys(thumb.layers).forEach(function (key) {
    const layer = thumb.layers[key];
    if (!layer || key === mine || !layerShown(thumb, key)) return;
    names.push(layer.by);
    marks.push(...layer.marks);
  });
  return { names, marks };
}

export function createPackagingMarkup(ctx: PackagingContext): PackagingMarkup {
  const document = ctx.document;
  const window = ctx.ports.window;
  const ports = ctx.ports;
  const memory: MarkToolMemory = { tool: "pen", color: {}, size: { pen: 1, highlight: 1, text: 1 } };

  const modal = element(document, "div", "modal-backdrop annotate-overlay pk-markup");
  modal.hidden = true;
  const panel = element(document, "div", "modal-panel annotate-panel pk-markup-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  const bar = element(document, "div", "annotate-bar");
  const title = element(document, "h2", "annotate-title", "Mark up thumbnail");
  title.id = "pk-markup-title";
  panel.setAttribute("aria-labelledby", title.id);
  const tools = element(document, "div", "annotate-tools");
  const toolGroup = group(document, "Tool");
  TOOLS.forEach(function ([tool, iconId, label, key]) {
    const b = toolButton(document, "tool", label, { "data-tool": tool, "aria-pressed": tool === "pen" ? "true" : "false", "aria-keyshortcuts": key }, svgUse(document, iconId));
    b.title = label + " (" + key + ")";
    toolGroup.append(b);
  });
  const swatches = group(document, "Colour", "annotate-group annotate-swatches");
  const sizes = group(document, "Size");
  ["Small", "Medium", "Large"].forEach(function (label, i) {
    const b = toolButton(document, "size", label, { "data-size": String(i), "aria-pressed": i === 1 ? "true" : "false" }, label.charAt(0));
    b.classList.add("annotate-size");
    sizes.append(b);
  });
  const history = group(document, "History");
  history.append(
    toolButton(document, "undo", "Undo", {}, svgUse(document, "i-undo")),
    toolButton(document, "redo", "Redo", {}, svgUse(document, "i-redo")),
    toolButton(document, "clear", "Take every mark of yours away", {}, "Clear all"));
  history.lastElementChild?.classList.add("annotate-clear");
  tools.append(toolGroup, swatches, sizes, history);
  const end = element(document, "div", "annotate-end");
  const cancelButton = element(document, "button", "btn", "Cancel");
  cancelButton.type = "button";
  cancelButton.dataset.aact = "cancel";
  const doneButton = element(document, "button", "btn btn-accent", "Done");
  doneButton.type = "button";
  doneButton.dataset.aact = "done";
  end.append(cancelButton, doneButton);
  bar.append(title, tools, end);
  const body = element(document, "div", "pk-markup-body");
  const stage = element(document, "div", "annotate-stage");
  const frame = element(document, "div", "annotate-frame");
  frame.dataset.tool = "pen";
  const img = element(document, "img", "annotate-img");
  img.alt = "";
  img.draggable = false;
  const under = element(document, "canvas", "annotate-canvas pk-markup-others");
  under.setAttribute("aria-hidden", "true");
  const canvas = element(document, "canvas", "annotate-canvas");
  frame.append(img, under, canvas);
  const status = element(document, "p", "annotate-status");
  status.setAttribute("role", "status");
  stage.append(frame, status);
  const side = element(document, "div", "pk-markup-side");
  const noteLabel = element(document, "label", "pk-markup-label", "Notes");
  const note = element(document, "textarea", "pk-markup-note");
  note.id = "pk-markup-note";
  note.maxLength = 2000;
  note.rows = 6;
  note.placeholder = "What should change in this thumbnail?";
  noteLabel.htmlFor = note.id;
  const othersLine = element(document, "p", "pk-markup-others-list");
  side.append(noteLabel, note, othersLine);
  body.append(stage, side);
  panel.append(bar, body);
  modal.append(panel);
  document.body.append(modal);

  const ink: MarkEditor = createMarkEditor({ toolbar: modal, swatches, stage, frame, canvas, img, status }, {
    memory,
    onPaint: function (state) { doneButton.disabled = !state.ready || state.saving; }
  });
  let ed: MarkupSession | null = null;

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
    drawMarks(draw, others(thumb, layerKey(ed.person)).marks, under.width, under.height, ink.fontFamily());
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
    ed = null;
    ink.close();
    modal.hidden = true;
    disarm();
    img.onload = img.onerror = null;
    img.removeAttribute("src");
    if (back instanceof window.HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
  }

  function lost(): void {
    close();
    ports.notices.show("This thumbnail was removed while you were marking it up, so your marks weren’t saved.", "warn");
  }

  function replaced(): void {
    if (!ed) return;
    close();
    ports.notices.show("The script was replaced while you were marking it up, so your marks weren’t saved.", "warn");
  }

  function restoredSince(session: MarkupSession): boolean {
    const now = ports.collaboration.snapshot().restoredSequence;
    return now !== null && now !== session.restoredAt;
  }

  function checkRestore(): void {
    if (!ed || !restoredSince(ed)) return;
    close();
    ports.notices.show("The shared script was restored to an earlier version while you were marking it up, so your marks weren’t saved.", "warn");
  }

  function open(id: string): void {
    const packaging = ctx.packaging();
    const index = packaging ? packaging.thumbnails.findIndex(function (t) { return t.id === id; }) : -1;
    const thumb = packaging && index >= 0 ? packaging.thumbnails[index] : undefined;
    if (ed || !thumb) return;
    const person = ports.person();
    const mine = thumb.layers[layerKey(person)];
    ed = { id, owner: ports.ownership.capture(), restoredAt: ports.collaboration.snapshot().restoredSequence, person, armed: false, armTimer: null, returnFocus: document.activeElement };
    ink.open(mine ? mine.marks : []);
    title.textContent = "Mark up thumbnail " + letterFor(index);
    note.defaultValue = note.value = thumb.note;
    startTyping(note);
    const names = others(thumb, layerKey(person)).names;
    othersLine.textContent = names.length ? "Also showing marks by " + names.join(", ") + "." : "";
    othersLine.hidden = !names.length;
    img.alt = thumb.name || "Thumbnail " + letterFor(index);
    img.removeAttribute("src");
    frame.style.visibility = "hidden";
    modal.hidden = false;
    ink.paint();
    ink.setStatus("Loading the picture…");
    ink.focusTool();
    const session = ed;
    const sha = thumb.imageRef.sha256;
    ports.pictures.ensureBytes([sha]).then(function (missing) {
      if (ed !== session) return;
      const url = missing.length ? null : ports.pictures.urlFor(sha);
      if (!url) {
        close();
        ports.notices.show("This thumbnail’s picture isn’t available here, so it can’t be marked up right now.", "warn");
        return;
      }
      img.onload = function () {
        img.onload = img.onerror = null;
        if (ed !== session) return;
        frame.style.visibility = "";
        ink.setStatus("");
        ink.ready();
        paintOthers();
        ink.fontsReady().then(function () { if (ed === session) { ink.redraw(); paintOthers(); } });
      };
      img.onerror = function () {
        img.onload = img.onerror = null;
        if (ed !== session) return;
        close();
        ports.notices.show("This thumbnail’s picture couldn’t be opened for marking up.", "warn");
      };
      img.src = url;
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
    if (!ports.ownership.stillOwns(session.owner)) { replaced(); return; }
    if (restoredSince(session)) { checkRestore(); return; }
    const thumb = thumbnail(session.id);
    if (!thumb) { lost(); return; }
    const marks = ink.changed() ? ink.marks() : null;
    const typed = touched(note);
    const text = typed ? noteToSave(note, thumb.note, ports.notices) : null;
    if (typed && text === null) return;
    if ((marks || text !== null) && !ports.writers.saveMarkup(session.id, session.person, marks, text)) return;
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
  window.addEventListener("keydown", onKeyDown, true);

  return {
    open,
    isOpen: function () { return !!ed; },
    check: function () {
      if (!ed) return;
      const thumb = thumbnail(ed.id);
      if (!thumb) { lost(); return; }
      showStored(note, thumb.note);
      paintOthers();
    },
    replaced,
    checkRestore,
    dispose: function () {
      close();
      modal.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKeyDown, true);
      if (observer) observer.disconnect();
      else window.removeEventListener("resize", layout);
      ink.dispose();
      modal.remove();
    }
  };
}
