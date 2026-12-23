export function mountScriptPlace(window: Window) {
  const document = window.document;
  const performance = window.performance;
  const requestAnimationFrame = (run: FrameRequestCallback) => window.requestAnimationFrame(run);
  let disposed = false;
  let placeHold: { el: Element; y: number; frac: number; until: number; frames: number } | null = null;
  let placeFrame = 0;

  function scriptTopY() {
    const bar = document.querySelector(".topbar");
    const y = bar ? bar.getBoundingClientRect().bottom : 0;
    return Math.max(0, y) + 1;
  }

  function scriptRows(): Element[] {
    return Array.from(document.querySelectorAll("#rows > .row"));
  }

  function readPlace(): { el: Element; y: number; frac: number } | null {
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
    const dy = rect.top + frac * rect.height - y;
    if (Math.abs(dy) >= 0.5) window.scrollBy(0, dy);
  }

  function holdScriptPlace() {
    if (placeHold) { placeHold.until = performance.now() + 1000; return; }
    const place = readPlace();
    if (!place) return;
    placeHold = { ...place, until: performance.now() + 1000, frames: 0 };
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
    if (!h || !h.el.isConnected) { placeHold = null; return; }
    scrollTo(h.el, h.y, h.frac);
    h.frames++;
    const root = document.getElementById("root");
    const row = document.querySelector(".topbar-row");
    const moving = (root && root.getAnimations().length) || (row && row.getAnimations().length);
    if (moving) h.frames = Math.min(h.frames, 1);
    if ((h.frames > 3 && !moving) || performance.now() > h.until) { placeHold = null; return; }
    placeFrame = requestAnimationFrame(stepScriptPlace);
  }

  function letGoOfScriptPlace() { placeHold = null; }

  function sidePanelOpening(open: boolean) {
    const html = document.documentElement;
    if (open) html.style.setProperty("--page-gutter", Math.max(0, window.innerWidth - html.clientWidth) + "px");
    holdScriptPlace();
  }


  window.addEventListener("wheel", letGoOfScriptPlace, { passive: true });
  window.addEventListener("touchmove", letGoOfScriptPlace, { passive: true });
  window.addEventListener("keydown", letGoOfScriptPlace, true);
  return { holdScriptPlace, keepScriptPlace, sidePanelOpening,releaseScriptPlace: letGoOfScriptPlace, dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("wheel", letGoOfScriptPlace);
    window.removeEventListener("touchmove", letGoOfScriptPlace);
    window.removeEventListener("keydown", letGoOfScriptPlace, true);
    letGoOfScriptPlace();
    if (placeFrame) window.cancelAnimationFrame(placeFrame);
    placeFrame = 0;
  } };
}
