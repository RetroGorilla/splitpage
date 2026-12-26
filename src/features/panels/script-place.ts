import { scrollBackBy, type ScriptPlace } from "../common/keep-place.ts";
import { mountPhoneTurn } from "./phone-turn.ts";

export function mountScriptPlace(window: Window) {
  const document = window.document;
  const requestAnimationFrame = (run: FrameRequestCallback) => window.requestAnimationFrame(run);
  let disposed = false;
  let placeHold: { put: () => boolean; done?: () => void; frames: number; el?: Element } | null = null;
  let placeFrame = 0;

  function scriptTopY() {
    const bar = document.querySelector(".topbar");
    const y = bar ? bar.getBoundingClientRect().bottom : 0;
    return Math.max(0, y) + 1;
  }

  function scriptRows(): Element[] {
    return Array.from(document.querySelectorAll("#rows > .row"));
  }

  function readPlace(): ScriptPlace | null {
    if (window.scrollY <= 0) return null;
    let y = scriptTopY();
    let el = scriptRows().find((row) => row.getBoundingClientRect().bottom > y);
    if (!el) return null;
    let rect = el.getBoundingClientRect();
    const next = el.nextElementSibling;
    if (rect.top < y && next && next.classList.contains("row")) {
      const nextTop = next.getBoundingClientRect().top;
      if (nextTop < y + (window.innerHeight - y) / 3) { el = next; y = nextTop; rect = next.getBoundingClientRect(); }
    }
    return { el: el, y: y, frac: rect.height ? (y - rect.top) / rect.height : 0 };
  }

  function scrollTo(el: Element, y: number, frac: number) {
    const rect = el.getBoundingClientRect();
    scrollBackBy(window, rect.top + frac * rect.height - y);
  }

  function holdScriptPlace(line: ScriptPlace | null = null) {
    if (placeHold && !line) { placeHold.frames = 0; return; }
    const place = line ?? readPlace();
    if (!place) return;
    hold(() => {
      if (!place.el.isConnected) return false;
      const y = place.measureY?.();
      if (typeof y === "number") scrollBackBy(window, y - place.y);
      else scrollTo(place.el, place.y, place.frac);
      return place.el.isConnected;
    });
    if (placeHold) placeHold.el = place.el;
  }

  function putScriptPlace(): Element | null {
    return placeHold?.put() ? placeHold.el ?? null : null;
  }

  function hold(put: () => boolean, done?: () => void) {
    const before = placeHold?.done;
    placeHold = done ? { put, done, frames: 0 } : { put, frames: 0 };
    if (before !== done) before?.();
    if (!placeFrame) placeFrame = requestAnimationFrame(stepScriptPlace);
  }

  function keepScriptPlace(): () => void {
    const place = readPlace();
    const id = place?.el.getAttribute("data-id");
    const index = place ? scriptRows().indexOf(place.el) : -1;
    // why: the top bar is still expanded on the way back and condenses a frame later, taking the rows up with it
    const below = place ? place.y - scriptTopY() : 0;
    return () => {
      letGoOfScriptPlace();
      if (!place) { window.scrollTo(0, 0); return; }
      const rows = scriptRows();
      const el = rows.find((row) => row.getAttribute("data-id") === id) ?? rows[Math.min(index, rows.length - 1)];
      if (el) scrollTo(el, scriptTopY() + below, place.frac);
    };
  }

  function stepScriptPlace() {
    placeFrame = 0;
    const h = placeHold;
    if (!h || !h.put()) { letGoOfScriptPlace(); return; }
    h.frames++;
    const root = document.getElementById("root");
    const row = document.querySelector(".topbar-row");
    const moving = (root && root.getAnimations().length) || (row && row.getAnimations().length);
    if (moving) h.frames = Math.min(h.frames, 1);
    if (h.frames > 3 && !moving) { letGoOfScriptPlace(); return; }
    placeFrame = requestAnimationFrame(stepScriptPlace);
  }

  function letGoOfScriptPlace() {
    const done = placeHold?.done;
    placeHold = null;
    done?.();
  }

  function sidePanelOpening(open: boolean) {
    const html = document.documentElement;
    if (open) html.style.setProperty("--page-gutter", Math.max(0, window.innerWidth - html.clientWidth) + "px");
    holdScriptPlace();
  }


  window.addEventListener("wheel", letGoOfScriptPlace, { passive: true });
  window.addEventListener("touchmove", letGoOfScriptPlace, { passive: true });
  window.addEventListener("keydown", letGoOfScriptPlace, true);
  const turn = mountPhoneTurn(window, { hold });
  return { holdScriptPlace, putScriptPlace, keepScriptPlace, sidePanelOpening,releaseScriptPlace: letGoOfScriptPlace, dispose() {
    if (disposed) return;
    disposed = true;
    turn.dispose();
    window.removeEventListener("wheel", letGoOfScriptPlace);
    window.removeEventListener("touchmove", letGoOfScriptPlace);
    window.removeEventListener("keydown", letGoOfScriptPlace, true);
    letGoOfScriptPlace();
    if (placeFrame) window.cancelAnimationFrame(placeFrame);
    placeFrame = 0;
  } };
}
