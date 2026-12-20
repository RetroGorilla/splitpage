export function menuItem(id, action) {
  const row = document.querySelector(`#rows .row[data-id="${id}"]`);
  if (row?.querySelector(".row-menu")?.hidden) {
    row.querySelector(".row-more").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  }
  return row?.querySelector(`.row-menu [data-action="${action}"]`) ?? null;
}
