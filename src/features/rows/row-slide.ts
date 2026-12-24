import { cssAttr } from "../common/dom.ts";
import { cssDurationMs } from "../common/css-duration.ts";
import { ROW_SLIDE_ID } from "../common/glide.ts";
import { beatsPicture, copyBeats, type PicturedBeat } from "./beats-picture.ts";

interface SlideStep {
  readonly node: Element;
  readonly frames: Keyframe[];
}

interface FoldView {
  readonly list: readonly Element[];
  readonly at: number;
  readonly end: number;
  readonly head: DOMRect;
  readonly beats: readonly PicturedBeat[];
}

const TOP_BAR_SHIFT_PX = 40;

let stopRunning:(() => void) | null = null;

export function endRowSlide(): void {
  const stop = stopRunning;
  stopRunning = null;
  stop?.();
}

const slideY = (y: number): Keyframe => ({ transform: `translateY(${y}px)` });

function play(rowsEl: Element, steps: readonly SlideStep[], picture?: HTMLElement): void {
  const options: KeyframeAnimationOptions = {
    id: ROW_SLIDE_ID,
    duration: cssDurationMs(window, "--dur-move", 180),
    easing: window.getComputedStyle(document.documentElement).getPropertyValue("--ease-standard").trim() || "ease",
    fill: "both"
  };
  const place = rowsEl.getBoundingClientRect().top, playing: Animation[] = [], listening = new window.AbortController();
  const stop = (): void => {
    listening.abort();
    for (const animation of playing) animation.cancel();
    picture?.remove();
  };
  stopRunning = stop;
  if (picture) (rowsEl.parentElement ?? document.body).append(picture);
  for (const { node, frames } of steps) playing.push(node.animate(frames, options));
  const last = playing.at(-1);
  if (last) last.onfinish = () => { if (stopRunning === stop) endRowSlide(); };
  const heard = { signal: listening.signal, capture: true, passive: true };
  for (const type of ["pointerdown", "keydown", "beforeinput", "wheel", "touchmove", "resize"]) window.addEventListener(type, endRowSlide, heard);
  window.addEventListener("focusin", event => {
    if (event.target instanceof Element && event.target.closest(".cell-editable")) endRowSlide();
  }, heard);
  // why: the top bar folds or unfolds near the top of the page and shifts the rows a little, which only a picture shows
  const allowed = picture ? 1 : TOP_BAR_SHIFT_PX;
  window.addEventListener("scroll", () => { if (Math.abs(rowsEl.getBoundingClientRect().top - place) > allowed) endRowSlide(); }, heard);
}

function pageRows(rowsEl: Element): Element[] {
  const page = rowsEl.parentElement;
  const head = page?.querySelector(":scope > .col-head"), bar = page?.querySelector<HTMLElement>(":scope > .add-row-bar");
  return [...(head ? [head] : []), ...rowsEl.children, ...(bar && !bar.hidden ? [bar] : [])];
}

// why: the rows stand in page order, so a script of any length costs only the rows on the screen
function onScreen(list: readonly Element[]): Map<number, DOMRect> {
  const rect = (index: number): DOMRect => (list[index] as Element).getBoundingClientRect();
  let low = 0, high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rect(middle).bottom > 0) high = middle; else low = middle + 1;
  }
  const seen = new Map<number, DOMRect>();
  for (let index = low; index < list.length; index++) {
    const box = rect(index);
    if (box.top >= window.innerHeight) break;
    seen.set(index, box);
  }
  return seen;
}

function readFold(rowsEl: Element, id: string): FoldView | null {
  const header = rowsEl.querySelector(`:scope > .section-header[data-section-id="${cssAttr(id)}"]`);
  if (!header) return null;
  const head = header.getBoundingClientRect(), edge = window.innerHeight;
  if (head.bottom <= 0 || head.top >= edge) return null;
  const list = pageRows(rowsEl), at = list.indexOf(header);
  let end = at + 1;
  while (list[end]?.matches(".row, .hidden-shot-strip")) end++;
  const beats: PicturedBeat[] = [];
  for (let index = at + 1; index < end; index++) {
    const node = list[index] as Element, box = node.getBoundingClientRect();
    if (box.top >= edge) break;
    beats.push({ node, box });
  }
  return { list, at, end, head, beats };
}

export function slideFold(rowsEl: Element, id: string, paint: () => void): void {
  let before: FoldView | null, closing: HTMLElement | null = null;
  try {
    before = readFold(rowsEl, id);
    if (before?.beats.length) closing = copyBeats(before.beats, before.head.bottom, rowsEl);
  } catch { before = null; }
  paint();
  if (!before) return;
  try {
    const after = readFold(rowsEl, id);
    if (!after || !closing === !after.beats.length) return;
    slideFolded(rowsEl, before, after, closing);
  } catch {
    endRowSlide();
  }
}

function slideFolded(rowsEl: Element, before: FoldView, after: FoldView, closing: HTMLElement | null): void {
  const edge = window.innerHeight;
  const shown = closing ? before.beats : after.beats;
  const was = before.head.bottom, now = after.head.bottom, moved = now - was;
  const top = closing ? was : now;
  const bottom = Math.min(edge, (shown.at(-1) as PicturedBeat).box.bottom);
  if (bottom - top < 1) return;
  const last = after.end - 1 > after.at ? (after.list[after.end - 1] as Element).getBoundingClientRect().bottom : now;
  // why: what follows runs only between its place on the screen and the screen's edge, however long the scene is
  const from = (closing ? bottom : was) - last, to = closing ? 0 : bottom - last;
  const steps: SlideStep[] = [];
  for (let index = after.end; index < after.list.length; index++) {
    const node = after.list[index] as Element;
    if (node.getBoundingClientRect().top + Math.min(from, to) >= edge) break;
    steps.push({ node, frames: [slideY(from), slideY(to)] });
  }
  if (Math.abs(moved) >= 1) {
    for (let index = after.at; index >= 0; index--) {
      const node = after.list[index] as Element, below = node.getBoundingClientRect().bottom;
      if (Math.max(below, below - moved) <= 0) break;
      steps.push({ node, frames: [slideY(-moved), slideY(0)] });
    }
  }
  const { frame, content } = beatsPicture(rowsEl, top, bottom - top);
  if (closing) content.append(closing);
  else {
    // why: the picture stands in for the real beats, since a clip on them could run a frame apart from the slide
    for (const { node } of after.beats) steps.push({ node, frames: [{ opacity: 0 }, { opacity: 0 }] });
    // why: the paint writes the times into the beats after this call and before the next frame
    queueMicrotask(() => { if (frame.isConnected) content.append(copyBeats(after.beats, top, rowsEl)); });
  }
  const first = (closing ? bottom : was) - bottom, final = (closing ? now : bottom) - bottom;
  steps.push(
    { node: frame, frames: [slideY(first), slideY(final)] },
    { node: content, frames: [slideY((closing ? 0 : -moved) - first), slideY((closing ? moved : 0) - final)] }
  );
  play(rowsEl, steps, frame);
}

export function slideBeats(rowsEl: Element, change: () => Element | null): void {
  let list: Element[], before: Map<number, DOMRect> | null;
  try {
    list = pageRows(rowsEl);
    before = onScreen(list);
  } catch { list = []; before = null; }
  const held = change();
  if (!before?.size) return;
  try {
    slideAround(rowsEl, list, before, held);
  } catch {
    endRowSlide();
  }
}

function slideAround(rowsEl: Element, list:readonly Element[], before: ReadonlyMap<number, DOMRect>, held: Element | null): void {
  const after = onScreen(list), known = [...before.keys()].filter(index => after.has(index));
  if (!known.length) return;
  const lowest = Math.min(...before.keys(), ...after.keys()), highest = Math.max(...before.keys(), ...after.keys());
  const boxes = new Map<number, DOMRect>();
  for (let index = lowest; index <= highest + 1 && index < list.length; index++) {
    boxes.set(index, after.get(index) ?? (list[index] as Element).getBoundingClientRect());
  }
  const box = (index: number): DOMRect => boxes.get(index) as DOMRect;
  const shift = new Map<number, number>();
  for (const [index, was] of before) shift.set(index, was.top - box(index).top);
  const anchor = held ? list.findIndex(node => node.contains(held)) : -1;
  // why: the held beat's own box is read again to keep the page in place, so it must not carry a transform
  if (shift.has(anchor)) shift.set(anchor, 0);
  // why: a beat that was off the screen has no old place read, so it moves with its neighbour
  for (let index = Math.min(...before.keys()) - 1; index >= lowest; index--) shift.set(index, shift.get(index + 1) as number);
  for (let index = Math.max(...before.keys()) + 1; index <= highest + 1; index++) shift.set(index, shift.get(index - 1) as number);
  if ([...shift.values()].every(y => Math.abs(y) < 1)) return;
  const covered = (index: number): number => {
    if (!boxes.has(index + 1)) return 0;
    const next = box(index + 1).top + (shift.get(index + 1) as number);
    return Math.max(0, box(index).bottom + (shift.get(index) as number) - next);
  };
  const steps: SlideStep[] = [];
  const cut = (bottom: number): Keyframe => ({ clipPath: `inset(-100vh -100vw ${bottom > 0 ? bottom + "px" : "-100vh"} -100vw)` });
  const clips = Array.from({ length: highest - lowest + 1 }, (_, n) => covered(lowest + n));
  const clipped = clips.some(bottom => bottom >= 1);
  for (let index = lowest; index <= highest; index++) {
    const y = shift.get(index) as number, bottom = clips[index - lowest] as number;
    const moves = Math.abs(y) >= 1;
    if (!moves && bottom < 1) continue;
    // why: every beat carries the clip when one does, so that the browser draws them all in the same frame
    const start = { ...(moves ? slideY(y) : {}), ...(clipped ? cut(bottom) : {}) };
    const end = { ...(moves ? slideY(0) : {}), ...(clipped ? { clipPath: `inset(-100vh -100vw ${bottom > 0 ? "0px" : "-100vh"} -100vw)` } : {}) };
    steps.push({ node: list[index] as Element, frames: [start, end] });
  }
  if (steps.length) play(rowsEl, steps);
}
