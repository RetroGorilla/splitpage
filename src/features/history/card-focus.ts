export function retainHistoryCardFocus(panel: HTMLElement): (() => void) | undefined {
  const selector = ".history-snap > summary, [data-action=restore-snapshot]";
  const cards = () => [...panel.querySelectorAll<HTMLElement>(selector)];
  const focused = panel.ownerDocument.activeElement;
  if (!focused || !cards().some(control => control === focused)) return;
  const card = focused.closest(".history-card");
  const index = [...panel.querySelectorAll(".history-card")].findIndex(row => row === card);
  const identity = (control: Element) => [
    control.tagName, control.getAttribute("data-id"), control.closest("details")?.dataset.snap, control.getAttribute("data-bucket")
  ].join("/");
  const key = identity(focused);
  return () => {
    const match = cards().find(control => identity(control) === key);
    const details = match?.closest("details");
    if (details && match?.matches("button")) details.open = true;
    const summaries = panel.querySelectorAll<HTMLElement>(".history-snap > summary");
    const nearest = summaries[Math.min(Math.max(index, 0), summaries.length - 1)];
    (match ?? nearest ?? panel.querySelector<HTMLElement>("#history-close"))?.focus({ preventScroll: true });
  };
}
