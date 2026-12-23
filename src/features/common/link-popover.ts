import { closeOnDemand } from "./on-demand.ts";

const LINK_CONTROLS_HTML =
  '<input type="url" aria-label="Link address" placeholder="https://example.com" data-role="link-input">' +
  '<button type="button" data-action="link-confirm">Add</button>' +
  '<button type="button" data-action="link-cancel">Cancel</button>';

export function linkInputHref(input: string): string {
  const url = input.trim();
  return !url || /^https?:\/\//i.test(url) || url.startsWith("mailto:") ? url : "https://" + url;
}

export function showLinkPopover(popover: HTMLElement): HTMLInputElement {
  if (!popover.querySelector("input")) popover.innerHTML = LINK_CONTROLS_HTML;
  const input = popover.querySelector("input") as HTMLInputElement;
  popover.hidden = false;
  input.value = "";
  return input;
}

// why: a co-writer's typing replaces the cell around an open link box, which must keep its address and the keyboard
export function replaceKeepingLinkBox(old: Element, fresh: Element): void {
  const box = old.querySelector(".link-popover:not([hidden])"), slot = fresh.querySelector(".link-popover");
  const focused = old.ownerDocument.activeElement;
  old.parentNode?.replaceChild(fresh, old);
  if (!box || !slot) return;
  slot.replaceWith(box);
  if (focused instanceof HTMLElement && box.contains(focused)) focused.focus({ preventScroll: true });
}
export function openLinkPopover(popover: HTMLElement, finish: (href: string | null) => void): () => void {
  const input = showLinkPopover(popover);
  function close(): void {
    popover.removeEventListener("keydown", handle);
    popover.removeEventListener("click", handle);
    closeOnDemand(popover);
  }
  function handle(event: Event): void {
    const buttonAction = event.target instanceof Element ? event.target.closest("button")?.dataset.action : undefined;
    const action = event instanceof KeyboardEvent && (event.key !== "Enter" || !buttonAction) ? event.key : buttonAction;
    if (!action || !["Enter", "Escape", "link-confirm", "link-cancel"].includes(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
    finish(action === "Enter" || action === "link-confirm" ? linkInputHref(input.value) : null);
  }
  popover.addEventListener("keydown", handle);
  popover.addEventListener("click", handle);
  input.focus();
  return close;
}
