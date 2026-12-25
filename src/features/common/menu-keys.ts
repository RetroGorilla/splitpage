export function stepMenuFocus(e: KeyboardEvent, items: readonly HTMLElement[]): boolean {
  let next: number;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    next = (items.indexOf(e.target as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  } else if (e.key === "Home" || e.key === "End") {
    next = e.key === "Home" ? 0 : items.length - 1;
  } else return false;
  e.preventDefault();
  items[next]?.focus();
  return true;
}

export function menuKeydown(e: KeyboardEvent, items: readonly HTMLElement[], close: (refocus: boolean) => void): void {
  if (stepMenuFocus(e, items)) e.stopPropagation();
  else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    close(true);
  } else if (e.key === "Tab") close(false);
}
