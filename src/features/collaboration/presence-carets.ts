import type { PresencePeer } from "../../application/collaboration/presence.ts";
import type { CellEnds } from "../../core/text/selection.ts";
import { domKeys, posToDom } from "../common/cell-dom.ts";
import { FLOW_STAGE_ID, rowsSliding } from "../common/glide.ts";
import type { PresenceCaretsPorts } from "./ports.ts";
import { createPresenceFlags, typedAtCaret } from "./presence-flags.ts";
import type { CaretReading } from "./presence-flags.ts";
import { locate, selectionEnds } from "./presence.ts";

type ShownView = "split" | "writer";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PeerCaretMark {
  readonly clientId: number;
  readonly name: string;
  readonly color: string;
  readonly caret: Box;
  readonly selection: readonly Box[];
  readonly away: boolean;
}

interface ShownMark extends PeerCaretMark {
  readonly below: boolean;
}

interface MeasuredMark extends PeerCaretMark {
  readonly cell: HTMLElement;
  readonly head: number;
  readonly local: number | null;
}

const FLAG_HEIGHT = 16;
const LINE_TOUCH = 3;
const HOVER_REACH = 8;

const PAINTED = "#rows, #writer";

// why: a selector list with a descendant part matches every element of the page, on every keystroke's frame
function measuredRoots(document: Document): Element[] {
  const roots = ["rows", "writer-doc"].map(id => document.getElementById(id)).filter(root => root !== null);
  return [...roots, ...document.getElementById("writer")?.querySelectorAll(".wr-flow-visual-text") ?? []];
}
const SHOWN_TEXT = { split: "#rows", writer: "#writer-doc, .wr-flow-visual-box" } as const;

function paintsShownText(document: Document, records: readonly MutationRecord[]): boolean {
  const view = shownView(document);
  if (!view) return false;
  return records.some(record => {
    const node = record.target;
    const element = node.nodeType === 1 ? node as Element : node.parentElement;
    return !!element?.closest(SHOWN_TEXT[view]);
  });
}
const VIEWS = ["writer", "prompter"];

export function shownView(document: Document): ShownView | null {
  if (document.querySelector("#prompter:not([hidden])")) return null;
  return document.querySelector("#writer:not([hidden])") ? "writer" : "split";
}

export function peerCell(document: Document, view: ShownView, peer: PresencePeer): HTMLElement | null {
  if (!peer.beat || !peer.side || peer.view === "present") return null;
  const id = '[data-id="' + CSS.escape(peer.beat) + '"]';
  const selector = view === "split" ? '#rows .cell-editable[data-field="' + peer.side + '"]' + id
    : peer.side === "audioText" ? "#writer-doc .wr-beat" + id : '.wr-flow-visual-text[data-field="visualText"]' + id;
  const cell = document.querySelector<HTMLElement>(selector);
  return cell && !cell.closest("[hidden]") ? cell : null;
}

function box(rect: DOMRect, x = rect.left, width = rect.width): Box {
  return { x, y: rect.top, width, height: rect.height };
}

function measure(document: Document, node: Node, from: number, to: number): DOMRect[] {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  return [...range.getClientRects()];
}

function textPoint(cell: HTMLElement, offset: number): { node: Node; offset: number } {
  const point = posToDom(cell, offset), previous = point.node.childNodes[point.offset - 1];
  return point.node.nodeType === 1 && previous?.nodeType === 3 ? { node: previous, offset: previous.nodeValue?.length ?? 0 } : point;
}

function caretBox(document: Document, cell: HTMLElement, offset: number): Box | null {
  const { node, offset: at } = textPoint(cell, offset);
  const here = measure(document, node, at, at)[0];
  if (here) return box(here, here.left, 0);
  if (node.nodeType === 3) {
    const length = node.nodeValue?.length ?? 0;
    const before = at > 0 ? measure(document, node, at - 1, at).at(-1) : undefined;
    if (before) return box(before, before.right, 0);
    const after = at < length ? measure(document, node, at, at + 1)[0] : undefined;
    if (after) return box(after, after.left, 0);
  } else {
    const next = node.childNodes[at], previous = node.childNodes[at - 1];
    const following = next && measure(document, node, at, at + 1)[0];
    if (following) return box(following, following.left, 0);
    const preceding = previous && measure(document, node, at - 1, at).at(-1);
    if (preceding && previous?.nodeName !== "BR") return box(preceding, preceding.right, 0);
  }
  const shell = cell.getBoundingClientRect();
  if (!shell.width && !shell.height) return null;
  const style = document.defaultView?.getComputedStyle(cell);
  const line = Number.parseFloat(style?.lineHeight ?? "") || (Number.parseFloat(style?.fontSize ?? "") || 16) * 1.3;
  return {
    x: shell.left + (Number.parseFloat(style?.paddingLeft ?? "") || 0),
    y: shell.top + (Number.parseFloat(style?.paddingTop ?? "") || 0),
    width: 0, height: Math.min(line, shell.height || line)
  };
}

function selectionBoxes(document: Document, cell: HTMLElement, ends: CellEnds): Box[] {
  if (ends.anchor === ends.head) return [];
  const from = posToDom(cell, Math.min(ends.anchor, ends.head)), to = posToDom(cell, Math.max(ends.anchor, ends.head));
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0).map(rect => box(rect));
}

function visible(target: Box, clip: Box): boolean {
  return target.x <= clip.x + clip.width && target.x + target.width >= clip.x &&
    target.y + target.height >= clip.y && target.y <= clip.y + clip.height;
}

export function viewClip(document: Document, view: ShownView): Box {
  const scroller = view === "writer" ? document.getElementById("writer-scroll") : null;
  if (scroller) return box(scroller.getBoundingClientRect());
  const window = document.defaultView;
  return { x: 0, y: 0, width: window?.innerWidth ?? 0, height: window?.innerHeight ?? 0 };
}

export function peerMarks(document: Document, view: ShownView, peers: readonly PresencePeer[],
  resolve: PresenceCaretsPorts["resolve"], clip: Box): MeasuredMark[] {
  const marks: MeasuredMark[] = [];
  for (const peer of peers) {
    if (!peer.caret) continue;
    const cell = peerCell(document, view, peer);
    const local = cell && (selectionEnds(document, cell)?.head ?? null);
    const ends = cell && resolve(peer, cell, local);
    if (!cell || !ends) continue;
    const caret = caretBox(document, cell, ends.head);
    if (!caret) continue;
    const selection = selectionBoxes(document, cell, ends).filter(part => visible(part, clip));
    if (!visible(caret, clip) && !selection.length) continue;
    marks.push({ clientId: peer.clientId, name: peer.name, color: peer.color, caret, selection, away: !!peer.away, cell, head: ends.head, local });
  }
  return marks;
}

function typingLine(document: Document): Box | null {
  const { cell } = locate(document);
  const ends = cell && selectionEnds(document, cell);
  return ends ? caretBox(document, cell, ends.head) : null;
}

export function flagGoesBelow(caret: Box, line: Box | null): boolean {
  return !!line && caret.y - FLAG_HEIGHT < line.y + line.height && caret.y > line.y + LINE_TOUCH;
}

function place(element: HTMLElement, { x, y, width, height }: Box): void {
  element.style.left = x + "px";
  element.style.top = y + "px";
  element.style.height = height + "px";
  if (width) element.style.width = width + "px";
}

function drawSelection(document: Document, mark: PeerCaretMark): HTMLElement[] {
  return mark.selection.map(part => {
    const element = document.createElement("div");
    element.className = "presence-selection";
    element.dataset.client = String(mark.clientId);
    element.toggleAttribute("data-away", mark.away);
    element.style.setProperty("--presence-caret-color", mark.color);
    place(element, part);
    return element;
  });
}

function makeCaret(document: Document, clientId: number): HTMLElement {
  const caret = document.createElement("div");
  caret.className = "presence-caret";
  caret.dataset.client = String(clientId);
  const flag = document.createElement("span");
  flag.className = "presence-caret-flag";
  caret.append(flag);
  return caret;
}

export function mountPresenceCarets(ports: PresenceCaretsPorts): () => void {
  let layer: HTMLElement | undefined;
  let tracking: AbortController | undefined;
  let views: MutationObserver | undefined;
  let painted: MutationObserver | undefined;
  let resized: ResizeObserver | undefined;
  let sized = new WeakSet<Element>();
  let frame: number | undefined;
  let checkMotion = true;
  let checkSlide = false;
  let drawn = "";
  let showing = false;
  let placed: readonly ShownMark[] = [];
  let pointer: { readonly x: number; readonly y: number } | null = null;
  const carets = new Map<number, HTMLElement>();
  const readings = new Map<number, CaretReading>();
  const flags = createPresenceFlags(syncFlag);

  function syncFlag(clientId: number): void {
    carets.get(clientId)?.toggleAttribute("data-quiet", !flags.shown(clientId));
  }

  function nearPointer({ caret }: ShownMark): boolean {
    return !!pointer && Math.abs(pointer.x - caret.x) <= HOVER_REACH &&
      pointer.y >= caret.y - HOVER_REACH && pointer.y <= caret.y + caret.height + HOVER_REACH;
  }

  function syncHover(): void {
    for (const mark of placed) carets.get(mark.clientId)?.toggleAttribute("data-hover", nearPointer(mark));
  }

  function clear(): void {
    drawn = "";
    placed = [];
    carets.clear();
    layer?.replaceChildren();
  }

  function noticeTyping(marks: readonly MeasuredMark[]): void {
    for (const { clientId, cell, head, local } of marks) {
      const before = readings.get(clientId);
      const at = cell.dataset.id + " " + cell.dataset.field, text = cell.textContent ?? "";
      if (before?.cell === at && before.text === text && before.head === head) continue;
      const keys = before?.cell === at && before.text === text ? before.keys : domKeys(cell);
      const reading = { cell: at, text, keys, head: Math.min(head, keys.length) };
      readings.set(clientId, reading);
      if (before && typedAtCaret(before, reading, local)) flags.wake(clientId);
    }
  }

  function render(target: HTMLElement, marks: readonly ShownMark[]): void {
    const here = new Set(marks.map(mark => mark.clientId));
    for (const [id, caret] of carets) {
      if (here.has(id)) continue;
      caret.remove();
      carets.delete(id);
    }
    for (const old of target.querySelectorAll(".presence-selection")) old.remove();
    target.prepend(...marks.flatMap(mark => drawSelection(document, mark)));
    for (const mark of marks) {
      let caret = carets.get(mark.clientId);
      if (!caret) {
        caret = makeCaret(document, mark.clientId);
        carets.set(mark.clientId, caret);
        syncFlag(mark.clientId);
      }
      place(caret, mark.caret);
      caret.style.setProperty("--presence-caret-color", mark.color);
      caret.toggleAttribute("data-away", mark.away);
      caret.toggleAttribute("data-below", mark.below);
      const flag = caret.firstElementChild;
      if (flag && flag.textContent !== mark.name) flag.textContent = mark.name;
      // why: re-attaching a caret already in the page would cut its running fade short
      if (!caret.isConnected) target.append(caret);
    }
    placed = marks;
    syncHover();
  }

  function watchSizes(): void {
    if (!resized) return;
    for (const root of measuredRoots(document)) {
      if (sized.has(root)) continue;
      sized.add(root);
      resized.observe(root);
    }
  }

  function draw(): void {
    frame = undefined;
    watchSizes();
    const view = shownView(document);
    const peers = ports.presence.peers();
    if (!view || !peers.some(peer => peer.caret)) { clear(); return; }
    // why: switching views translates the text without resizing it. The caret overlay lives outside that transform.
    if (checkMotion) {
      const stage = document.getElementById(view === "writer" ? "writer-scroll" : "rows");
      checkMotion = stage?.getAnimations?.().some(a => a.id === FLOW_STAGE_ID && a.playState === "running") ?? false;
      if (checkMotion) schedule();
    }
    if (checkSlide) {
      const rows = document.getElementById("rows");
      checkSlide = !!rows && rowsSliding(rows);
      if (checkSlide) schedule();
    }
    const clip = viewClip(document, view);
    const measured = peerMarks(document, view, peers, ports.resolve, clip);
    noticeTyping(measured);
    const line = measured.length ? typingLine(document) : null;
    const marks = measured.map(({ clientId, name, color, caret, selection, away }) =>
      ({ clientId, name, color, caret, selection, away, below: flagGoesBelow(caret, line) }));
    const signature = JSON.stringify([clip, marks]);
    if (signature === drawn) return;
    drawn = signature;
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "presence-carets";
      layer.setAttribute("aria-hidden", "true");
      document.body.append(layer);
    }
    const right = Math.max(0, (document.defaultView?.innerWidth ?? 0) - clip.x - clip.width);
    const bottom = Math.max(0, (document.defaultView?.innerHeight ?? 0) - clip.y - clip.height);
    layer.style.clipPath = "inset(" + Math.max(0, clip.y) + "px " + right + "px " + bottom + "px " + Math.max(0, clip.x) + "px)";
    render(layer, marks);
  }

  function schedule(): void {
    frame ??= window.requestAnimationFrame(draw);
  }

  function watchPaint(): void {
    const wanted = showing && ports.presence.peers().some(peer => peer.caret);
    if (wanted === !!painted) return;
    painted?.disconnect();
    painted = undefined;
    resized?.disconnect();
    resized = undefined;
    if (!wanted) return;
    const rowsChanged = (): void => { checkSlide = true; schedule(); };
    painted = new window.MutationObserver(records => { if (paintsShownText(document, records)) rowsChanged(); });
    resized = new window.ResizeObserver(rowsChanged);
    for (const root of document.querySelectorAll(PAINTED)) {
      painted.observe(root, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    }
    sized = new WeakSet();
    watchSizes();
  }

  function track(): void {
    tracking = new window.AbortController();
    const { signal } = tracking;
    window.addEventListener("scroll", schedule, { signal, capture: true, passive: true });
    window.addEventListener("resize", schedule, { signal, passive: true });
    document.addEventListener("focusin", schedule, { signal });
    document.addEventListener("selectionchange", () => { if (placed.length) schedule(); }, { signal });
    for (const kind of ["pointermove", "pointerdown"] as const) {
      document.addEventListener(kind, event => {
        pointer = { x: event.clientX, y: event.clientY };
        if (placed.length) syncHover();
        // why: a lifted finger leaves the page, which ends the hover before the name can be read
        if (kind === "pointerdown") for (const mark of placed) if (nearPointer(mark)) flags.wake(mark.clientId);
      }, { signal, capture: true, passive: true });
    }
    document.documentElement.addEventListener("pointerleave", () => { pointer = null; syncHover(); }, { signal });
    checkMotion = true;
    views = new window.MutationObserver(() => { checkMotion = true; schedule(); });
    for (const id of VIEWS) {
      const view = document.getElementById(id);
      if (view) views.observe(view, { attributes: true, attributeFilter: ["hidden"] });
    }
  }

  function stop(): void {
    tracking?.abort();
    tracking = undefined;
    views?.disconnect();
    views = undefined;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    watchPaint();
    flags.clear();
    readings.clear();
    clear();
    pointer = null;
    layer?.remove();
    layer = undefined;
  }

  function peersChanged(): void {
    if (!showing) return;
    const peers = ports.presence.peers();
    flags.moved(peers);
    for (const id of readings.keys()) if (!peers.some(peer => peer.clientId === id && peer.caret)) readings.delete(id);
    watchPaint();
    schedule();
  }

  function sync(): void {
    const { active, relay, refusal, mergeTooLarge } = ports.collaboration.snapshot();
    const online = active && relay.connected && relay.firstSyncDone && !refusal && !mergeTooLarge;
    if (showing === online) return;
    showing = online;
    if (online) {
      track();
      peersChanged();
    } else stop();
  }

  const unlisten = ports.collaboration.onChange(sync);
  const unpeers = ports.presence.onChange(peersChanged);
  sync();
  return () => { unlisten(); unpeers(); showing = false; stop(); };
}
