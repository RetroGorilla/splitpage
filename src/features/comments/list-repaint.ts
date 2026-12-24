import { domToPos, placeSelection, posToDom, readSelection } from "../common/cell-dom.ts";
import { cssAttr } from "../common/dom.ts";
import { listMotionOK, measureSpots, playListMotion, shiftFrom, slide } from "../common/list-motion.ts";
import type { Spot } from "../common/list-motion.ts";
import type { CommentStatePorts } from "./ports.ts";

const PIECES = ".comment-card, .comments-scene-heading, .comments-hint, .comments-empty";
const HOOKS = ["id", "data-id", "data-action", "data-for", "data-record", "title", "contenteditable", "href"];

interface ListedComment { readonly id: string; readonly resolved?: unknown }

// why: the box itself goes back, not only its text, so its cursor, Undo steps and open link box outlive the redraw
export function keepTypingBox(listEl: HTMLElement, selection: CommentStatePorts["selection"]): (() => void) | null {
  const active = document.activeElement as HTMLElement | null;
  const root = active?.closest<HTMLElement>("#comments-list .reply-composer, #comments-list .comment-body-editor");
  if (!active || !root) return null;
  const selector = root.matches(".reply-composer") ? '.reply-composer[data-for="' + cssAttr(root.dataset.for) + '"]'
    : '.comment-body-editor[data-record="' + cssAttr(root.dataset.record) + '"]';
  const points = readSelection(active, window.getSelection());
  const link = selection.heldLink();
  const linked = link && root.contains(link.cell) ? { cell: link.cell, from: domToPos(link.cell, link.range.startContainer, link.range.startOffset),
    to: domToPos(link.cell, link.range.endContainer, link.range.endOffset) } : null;
  return () => {
    const drawn = listEl.querySelector(selector);
    if (!drawn) return;
    drawn.replaceWith(root);
    if (linked && linked.from !== null && linked.to !== null) {
      const from = posToDom(linked.cell, linked.from), to = posToDom(linked.cell, linked.to), range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      selection.holdLink(range, linked.cell);
    }
    active.focus({ preventScroll: true });
    if (points) placeSelection(active, window.getSelection(), points);
  };
}

function pieceKey(el: Element): string {
  const id = (el as HTMLElement).dataset.id;
  if (id) return "card:" + id;
  return el.className + ":" + (el.matches(".comments-scene-heading") ? el.textContent : "");
}

function fadeAway(window: Window, listEl: HTMLElement, card: HTMLElement, spot: Spot): void {
  card.classList.replace("comment-card", "comment-leaving");
  card.classList.remove("is-jumpable", "flash");
  for (const el of [card, ...card.querySelectorAll("*")]) {
    el.classList.remove("reply-composer", "comment-body-editor");
    for (const hook of HOOKS) el.removeAttribute(hook);
  }
  card.inert = true;
  card.setAttribute("aria-hidden", "true");
  Object.assign(card.style, { position: "absolute", left: "0px", top: "0px", width: spot.width + "px", height: spot.height + "px",
    boxSizing: "border-box", margin: "0", opacity: "0", pointerEvents: "none" });
  listEl.append(card);
  const at = card.getBoundingClientRect();
  card.style.left = spot.left - at.left + "px";
  card.style.top = spot.top - at.top + "px";
  const gone = () => card.remove();
  const animation = playListMotion(window, card, [{ opacity: 1, clipPath: "inset(0 0 0 0)" }, { opacity: 0, clipPath: "inset(0 0 100% 0)" }]);
  animation.onfinish = gone;
  animation.oncancel = gone;
}

interface Held {
  readonly before: Map<string, Spot>;
  readonly cards: readonly { readonly el: HTMLElement; readonly id: string | undefined; readonly resolved: boolean }[];
  comments: readonly ListedComment[];
}

const waiting = new WeakMap<HTMLElement, Held>();

function snapshot(listEl: HTMLElement): Held {
  const pieces = Array.from(listEl.querySelectorAll<HTMLElement>(PIECES));
  const cards = pieces.filter(el => el.matches(".comment-card"))
    .map(el => ({ el, id: el.dataset.id, resolved: el.classList.contains("is-resolved") }));
  return { before: measureSpots(pieces, pieceKey), cards, comments: [] };
}

function move(window: Window, listEl: HTMLElement, { before, cards, comments }: Held): void {
  const now = Array.from(listEl.querySelectorAll<HTMLElement>(PIECES));
  const shown = new Set(now.map(el => el.dataset.id));
  // why: a card a filter hides is unchanged in the script, and only a resolved or deleted one is seen to leave
  const leaving = cards.filter(card => {
    if (shown.has(card.id)) return false;
    const comment = comments.find(item => item.id === card.id);
    return !comment || !!comment.resolved !== card.resolved;
  });
  if (!leaving.length) return;
  for (const piece of now) {
    const shift = shiftFrom(before.get(pieceKey(piece)), piece);
    if (shift) slide(window, piece, shift);
  }
  for (const card of leaving) {
    const spot = before.get(pieceKey(card.el));
    if (spot?.height) fadeAway(window, listEl, card.el, spot);
  }
}

export function holdCards(window: Window, listEl: HTMLElement): (comments: readonly ListedComment[]) => void {
  if (!listMotionOK(window) || listEl.closest("[hidden]")) return () => {};
  const earlier = waiting.get(listEl);
  const held = earlier ?? snapshot(listEl);
  return comments => {
    held.comments = comments;
    if (waiting.has(listEl)) return;
    waiting.set(listEl, held);
    // why: a shared script scrolls the list back to the reader's place after this redraw, so positions are read later
    window.requestAnimationFrame(() => {
      waiting.delete(listEl);
      move(window, listEl, held);
    });
  };
}
