import { scrollBackBy } from "../common/keep-place.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";

const PHONE_WIDTH = 760;
const EDGE = 32;
const CARET_HEIGHT = 40;
const SCRIPT_TEXT = ".cell-editable, #writer-doc, .wr-flow-visual-text";

type Spot = Range | Element;
type Put = () => boolean;

interface Reading {
  readonly item: Element;
  readonly frac: number;
  readonly offset: number;
}

interface PhoneTurnPorts {
  readonly hold: (put: Put, done: () => void) => void;
}

const nodeOf = (spot: Spot): Node => "startContainer" in spot ? spot.startContainer : spot;

export function mountPhoneTurn(win: Window, ports: PhoneTurnPorts): { dispose: () => void } {
  const window = win as Window & typeof globalThis;
  const document = window.document;
  const life = createViewLifetime(window);
  const touch = window.matchMedia?.("(pointer: coarse)");
  let width = 0;
  let seen: Put | null = null;
  let edited: Range | null = null;
  let turning = false;
  let frame = 0;

  // why: pinching in changes innerWidth on some phones; this width changes only when the page is laid out again
  function pageWidth(): number { return document.documentElement.clientWidth; }

  function openWriter(): HTMLElement | null {
    return document.getElementById("writer")?.hidden === false ? document.getElementById("writer-scroll") : null;
  }

  function view(writer: HTMLElement | null): { top: number; room: number } {
    const shown = window.visualViewport;
    const seenTop = shown && shown.scale <= 1.01 ? shown.offsetTop : 0;
    const seenBottom = shown && shown.scale <= 1.01 ? shown.offsetTop + shown.height : window.innerHeight;
    const box = writer?.getBoundingClientRect();
    const tabs = writer ? null : document.querySelector(".phone-bar")?.getBoundingClientRect();
    const top = Math.max(seenTop, box?.top ?? document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0);
    const bottom = Math.min(seenBottom, box?.bottom ?? Infinity, tabs?.height ? tabs.top : Infinity);
    return { top, room: Math.max(0, bottom - top) };
  }

  function caret(cell: Element): Spot {
    const selection = window.getSelection();
    const node = selection?.focusNode;
    if (!selection || !node || !cell.contains(node)) return cell;
    edited = document.createRange();
    edited.setStart(node, selection.focusOffset);
    if (edited.getBoundingClientRect().height) return edited;
    // why: an empty box gives its caret no rectangle of its own
    const around = node instanceof window.Element ? node : node.parentElement;
    return around?.closest(".wr-beat, .wr-heading, .cell-editable") ?? cell;
  }

  function worked(): Spot | null {
    const active = document.activeElement;
    if (active?.closest("#findbar")) {
      const [match] = window.CSS?.highlights?.get("splitpage-find-match") ?? [];
      return match instanceof window.Range ? match : null;
    }
    // why: a tag field or a box in Write's bar takes the focus from the words it is about
    if (active?.closest(".tag-field, .writer-bar")) return edited;
    const cell = active?.closest(SCRIPT_TEXT);
    return cell ? caret(cell) : active?.closest("#rows > .row") ? active : null;
  }

  function readingAt(items: string, top: number, room: number): Reading | null {
    const item = Array.from(document.querySelectorAll(items)).find(each => each.getBoundingClientRect().bottom > top + 1);
    if (!item) return null;
    const box = item.getBoundingClientRect();
    if (box.top >= top) return { item, frac: 0, offset: box.top - top };
    const next = item.nextElementSibling;
    const after = next?.matches(items) ? next.getBoundingClientRect() : null;
    if (next && after?.height && after.top < top + room / 3) return { item: next, frac: 0, offset: after.top - top };
    return { item, frac: (top - box.top) / box.height, offset: 0 };
  }

  function look(): Put | null {
    const writer = openWriter();
    const list = writer ?? document.getElementById("rows");
    const items = writer ? "#writer-doc :is(.wr-beat, .wr-heading)" : "#rows > .row";
    const { top, room } = view(writer);
    const spot = worked();
    const box = spot && list?.contains(nodeOf(spot)) ? spot.getBoundingClientRect() : null;
    const line = box?.height && box.bottom > top && box.top < top + room ? { spot: spot as Spot, offset: box.top - top } : null;
    const reading = line || (writer ? writer.scrollTop : window.scrollY) > 0 ? readingAt(items, top, room) : null;
    if (!line && !reading) return null;
    const id = reading?.item.getAttribute("data-id");

    function drift(): number | null {
      const now = view(writer);
      const at = line?.spot.getBoundingClientRect();
      if (line && at?.height) {
        const height = Math.min(at.height, CARET_HEIGHT);
        const edge = Math.min(EDGE, Math.max(0, (now.room - height) / 2));
        // why: an open tag field hangs below its words and needs the room there on a low screen
        const field = document.querySelector(".tag-field")?.getBoundingClientRect().height ?? 0;
        return at.top - now.top - Math.max(edge, Math.min(line.offset, now.room - height - Math.max(edge, field)));
      }
      if (!reading) return null;
      const item = reading.item.isConnected ? reading.item
        : Array.from(document.querySelectorAll(items)).find(each => each.getAttribute("data-id") === id);
      const rect = item?.getBoundingClientRect();
      return rect?.height ? rect.top + reading.frac * rect.height - now.top - Math.min(reading.offset, now.room / 3) : null;
    }

    return () => {
      const by = openWriter() === writer ? drift() : null;
      if (by !== null) scrollBackBy(writer ?? window, by);
      return by !== null;
    };
  }

  function note(): void {
    if (frame || turning || !touch?.matches) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (pageWidth() !== width) resized();
      else if (!turning) seen = look();
    });
  }

  // why: the page is laid out at the new width before this event, so the place has to be known from before.
  // Bars and the keyboard change only the height, and then the page stays where the finger put it.
  function resized(): void {
    if (!touch?.matches) { seen = null; return; }
    const was = width;
    width = pageWidth();
    if (width === was) return;
    if (!seen || Math.min(width, was) > PHONE_WIDTH) { seen = null; note(); return; }
    turning = true;
    ports.hold(seen, () => { turning = false; note(); });
  }

  life.listen(window, "resize", resized);
  life.listen(document, "scroll", note, { capture: true, passive: true });
  life.listen(document, "selectionchange", note);
  life.listen(document, "focusin", note);
  const Observer = (window as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (Observer) {
    // why: folding a scene or a co-writer's edit moves the words without a scroll
    const observer = new Observer(note);
    for (const id of ["rows", "writer-doc"]) {
      const list = document.getElementById(id);
      if (list) observer.observe(list);
    }
    life.release(() => { observer.disconnect(); });
  }
  life.release(() => { if (frame) window.cancelAnimationFrame(frame); });
  return { dispose: life.dispose };
}
