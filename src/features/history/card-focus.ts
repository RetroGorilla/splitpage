export function retainHistoryCardFocus(panel: HTMLElement): (() => void) | undefined {
  const selector = ".history-snap > summary, [data-action=restore-snapshot]";
  const cards = () => [...panel.querySelectorAll<HTMLElement>(selector)];
  const focused = panel.ownerDocument.activeElement;
  const index = cards().findIndex(control => control === focused);
  if (index < 0 || !focused) return;
  const identity = (control: Element) => [
    control.tagName, control.getAttribute("data-id"), control.closest("details")?.dataset.snap, control.getAttribute("data-bucket")
  ].join("/");
  const key = identity(focused);
  return () => {
    const controls = cards();
    const next = controls.find(control => identity(control) === key) ?? controls[Math.min(index, controls.length - 1)] ??
      panel.querySelector<HTMLElement>("#history-close");
    const details = next?.closest("details");
    if (details && next?.matches("button")) details.open = true;
    next?.focus({ preventScroll: true });
  };
}
