import { posToDom } from "../common/cell-dom.ts";
import { visibleView } from "../common/visible-view.ts";
import { fileConflictTarget, onFileConflictChoice } from "../common/dialog-focus.ts";

export interface FlowBeatMenuActions {
  readonly canJoin: (rowId: string) => { readonly back: boolean; readonly next: boolean };
  readonly joinBack: (rowId: string) => void;
  readonly joinNext: (rowId: string) => void;
  readonly addVisual: (rowId: string) => void;
  readonly beatLink?: { readonly available: (rowId: string) => boolean; readonly copy: (rowId: string) => void };
}

export const PLACE_KEPT = "splitpage:place-kept";

export function createFlowBeatMenu(root: HTMLElement, actions: FlowBeatMenuActions) {
  const doc = root.ownerDocument;
  const menu = doc.createElement("div");
  menu.className = "wr-flow-beat-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Beat");
  menu.hidden = true;
  let rowId: string | null = null;

  function item(action: string, label: string, title: string, run: (id: string) => void): HTMLButtonElement {
    const button = doc.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.dataset.action = action;
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", () => {
      const id = rowId;
      hide();
      if (id) run(id);
    });
    menu.append(button);
    return button;
  }

  const back = item("back", "Join Back", "Join with the previous beat (Alt+Backspace)", actions.joinBack);
  const next = item("next", "Join Next", "Join with the next beat", actions.joinNext);
  item("visual", "Add Visual", "Edit this beat's visual", actions.addVisual);
  const beatLink = actions.beatLink;
  const link = beatLink ? item("copy-beat-link", "Copy link to beat", "Copy a link that opens this beat", beatLink.copy) : null;
  link?.remove();
  // why: The Writer scroll area's entry glide changes the containing block of fixed descendants.
  (root.closest("#writer") ?? root.parentElement)?.appendChild(menu);

  function hide(): void {
    menu.hidden = true;
    rowId = null;
  }

  function outside(event: Event): void {
    if (fileConflictTarget(event.target)) return;
    if (!(event.target instanceof Node) || !menu.contains(event.target)) hide();
  }

  function keepSelection(event: Event): void { event.preventDefault(); }

  // why: a co-writer's repaint keeps the menu where the pointer is, as long as its beat is still there
  function repainted(): void {
    if (menu.hidden) return;
    if (!rowId || !root.querySelector('.wr-beat[data-id="' + CSS.escape(rowId) + '"]')) { hide(); return; }
    const can = actions.canJoin(rowId);
    back.disabled = !can.back;
    next.disabled = !can.next;
  }

  // why: Escape would otherwise close the whole writer behind the menu
  function escape(event: KeyboardEvent): void {
    if (menu.hidden || fileConflictTarget(event.target)) return;
    if (event.key !== "Escape") { outside(event); return; }
    event.preventDefault();
    event.stopPropagation();
    hide();
  }

  function placeAt(rect: DOMRect): void {
    const view = visibleView(window);
    menu.style.maxHeight = (view.bottom - view.top) + "px";
    menu.style.left = Math.max(0, Math.min(rect.left, window.innerWidth - menu.offsetWidth)) + "px";
    const height = menu.offsetHeight;
    const beside = rect.bottom + height <= view.bottom ? rect.bottom : rect.top - height;
    menu.style.top = Math.max(view.top, Math.min(beside, view.bottom - height)) + "px";
  }

  let keptTop: number | null = null;

  // why: the Writer's own scroll putting the reader's place back is not the person scrolling away from the menu
  function placeKept(): void {
    keptTop = root.parentElement?.scrollTop ?? null;
    fit();
  }

  function fit(): void {
    if (menu.hidden || !rowId) return;
    const rect = root.querySelector('.wr-beat[data-id="' + CSS.escape(rowId) + '"]')?.getClientRects()[0];
    if (rect) placeAt(rect);
  }

  function scrolled(): void {
    const own = keptTop !== null && root.parentElement?.scrollTop === keptTop;
    keptTop = null;
    if (!own) hide();
  }

  menu.addEventListener("mousedown", keepSelection);
  doc.addEventListener("mousedown", outside, true);
  doc.addEventListener("keydown", escape, true);
  root.parentElement?.addEventListener("scroll", scrolled);
  root.parentElement?.addEventListener(PLACE_KEPT, placeKept);
  window.visualViewport?.addEventListener("resize", fit);
  const stopConflictChoice = onFileConflictChoice(menu, hide);

  return {
    openAtTick(event: MouseEvent): boolean {
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
      const target = event.target;
      const beat = target instanceof Element ? target.closest<HTMLElement>(".wr-beat") : null;
      if (!beat || !root.contains(beat)) return false;
      const rect = beat.getClientRects()[0];
      const point = posToDom(beat, 0);
      const caret = doc.createRange();
      caret.setStart(point.node, point.offset);
      caret.collapse(true);
      const edge = caret.getBoundingClientRect();
      if (!rect || event.clientY < rect.top || event.clientY > rect.bottom || event.clientX < rect.left || event.clientX >= edge.left) return false;
      event.preventDefault();
      rowId = beat.dataset.id ?? null;
      const can = actions.canJoin(rowId ?? "");
      back.disabled = !can.back;
      next.disabled = !can.next;
      if (link && beatLink?.available(rowId ?? "")) menu.append(link);
      else link?.remove();
      menu.hidden = false;
      placeAt(rect);
      return true;
    },
    hide,
    repainted,
    dispose(): void {
      stopConflictChoice();
      menu.removeEventListener("mousedown", keepSelection);
      doc.removeEventListener("mousedown", outside, true);
      doc.removeEventListener("keydown", escape, true);
      root.parentElement?.removeEventListener("scroll", scrolled);
      root.parentElement?.removeEventListener(PLACE_KEPT, placeKept);
      window.visualViewport?.removeEventListener("resize", fit);
      menu.remove();
    }
  };
}
