export function linkInputHref(input: string): string {
  const url = input.trim();
  return !url || /^https?:\/\//i.test(url) || url.startsWith("mailto:") ? url : "https://" + url;
}

export function openLinkPopover(popover: HTMLElement, finish: (href: string | null) => void): () => void {
  const foundInput = popover.querySelector<HTMLInputElement>("input");
  if (!foundInput) return () => {};
  const input: HTMLInputElement = foundInput;
  function close(): void {
    popover.hidden = true;
    popover.removeEventListener("keydown", handle);
    popover.removeEventListener("click", handle);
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
  popover.hidden = false;
  input.value = "";
  popover.addEventListener("keydown", handle);
  popover.addEventListener("click", handle);
  input.focus();
  return close;
}
