const drawn = new WeakMap<HTMLElement, string>();

export function drawRows(list: HTMLElement, html: string): void {
  if (drawn.get(list) === html && list.innerHTML) return;
  const focused = document.activeElement;
  const row = focused && list.contains(focused) ? focused.getAttribute("data-row") : null;
  list.innerHTML = html;
  drawn.set(list, html);
  if (row !== null) Array.from(list.querySelectorAll<HTMLElement>("[data-row]")).find(item => item.getAttribute("data-row") === row)?.focus();
}
